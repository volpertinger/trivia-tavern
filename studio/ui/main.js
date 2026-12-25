'use strict';
const API = '/studio/api/v1';
const $ = selector => document.querySelector(selector);
const main = $('#main');
const notice = $('#notice');
let state, view = 'overview', selectedTopic = null, selectedCard = null;
let filtersOpen = false, checkedRevision = null;
const filters = { search: '', price: '', difficulty: '', special: '', image: '', status: '', set: '' };
const labels = { easy: 'Лёгкая', medium: 'Средняя', hard: 'Сложная', cat: 'Кот в мешке', auction: 'Аукцион',
  playable: 'Готова', incomplete: 'Не готова к игре', 'pending-media': 'Нужны медиа', draft: 'Черновик' };
function node(tag, content, className) {
  const item = document.createElement(tag);
  if (content !== undefined && content !== null) item.textContent = String(content);
  if (className) item.className = className;
  return item;
}
function append(parent, ...children) { parent.append(...children); return parent; }
function button(text, action, { selected = false, disabled = false } = {}) {
  const item = node('button', text);
  item.type = 'button';
  item.disabled = disabled;
  if (selected) { item.classList.add('selected'); item.setAttribute('aria-pressed', 'true'); }
  item.addEventListener('click', action);
  return item;
}
function field(parent, name, value) {
  const dl = node('dl', null, 'field');
  dl.append(node('dt', name), node('dd', value === undefined || value === null || value === '' ? '—' :
    Array.isArray(value) ? value.join('\n') : typeof value === 'object' ? JSON.stringify(value, null, 2) : value));
  parent.append(dl);
}
function revisionLabel(parent, name, id, suffix = '') {
  const row = node('div', null, 'revision-label');
  row.append(node('span', name, 'muted'));
  if (!id) row.append(node('strong', suffix || '—'));
  else {
    const code = node('code', id.slice(0, 8) + (id.length > 8 ? '…' : ''));
    code.title = id;
    const copy = button('Копировать ID', async () => {
      try { await navigator.clipboard.writeText(id); status('ID ревизии скопирован.'); }
      catch { status('Скопируйте полный ID из раскрытых сведений.'); details.open = true; }
    });
    const details = node('details'); details.append(node('summary', 'Полный ID'), node('code', id));
    row.append(append(node('div', null, 'actions'), code, copy), suffix ? node('p', suffix) : '', details);
  }
  parent.append(row);
}
function releaseSteps(parent) {
  const id = state.revision.id;
  const steps = node('div', null, 'revision-steps');
  revisionLabel(steps, 'Сохранено', id, date(state.revision.createdAt));
  revisionLabel(steps, 'Проверено', checkedRevision?.id === id ? id : null,
    checkedRevision?.id === id ? (checkedRevision.ready ? 'Готово к публикации' : 'Есть блокирующие ошибки') : 'Текущая ревизия ещё не проверена для публикации');
  revisionLabel(steps, 'Применено к следующей игре', state.active?.id,
    !state.active ? 'Поставляемый банк' : state.active.compatible === false ? 'Требуется повторная проверка' : state.active.id === id ? 'Текущая ревизия' : 'Другая ревизия');
  revisionLabel(steps, 'Экспортировано', state.lastExport?.revision,
    !state.lastExport ? 'Ещё не экспортировано' : state.lastExport.revision === id ? 'Текущая ревизия' : 'Другая ревизия');
  steps.id = 'revision-steps'; parent.append(steps);
}
function renderIssueGroups(parent, list) {
  const indexed = entries(), groups = new Map();
  const allSets = sets();
  for (const issue of list) {
    const entry = indexed.find(e => e.topic.id === issue.entityId || e.cards.some(w => w.card.id === issue.entityId));
    const direct = allSets.find(x => x.set.id === issue.entityId);
    const names = entry ? [...new Set(uses(entry.topic.id).filter(u => u.location === 'set').map(u =>
      allSets.find(x => x.pack === u.pack && x.set.id === u.entityId)?.set.name ?? u.entityId))] : [];
    const groupName = direct?.set.name ?? (names.length ? names.join(', ') : 'Другие / без набора');
    const key = [issue.severity, groupName, issue.code].join('\u0000');
    if (!groups.has(key)) groups.set(key, { groupName, severity:issue.severity, code:issue.code, items:[] });
    groups.get(key).items.push({ issue, entry, direct });
  }
  const root = node('div', null, 'issue-list');
  for (const group of [...groups.values()].sort((a,b) => Number(b.severity==='error')-Number(a.severity==='error') ||
      a.groupName.localeCompare(b.groupName,'ru') || a.code.localeCompare(b.code))) {
    const detail = node('details', null, 'issue-group');
    detail.open = group.severity === 'error';
    detail.append(node('summary', (group.severity==='error'?'Ошибка':'Предупреждение')+' · '+group.groupName+' · '+group.code+' ('+group.items.length+')'));
    for (const {issue,entry,direct} of group.items) {
      const item = node('div', null, 'issue '+issue.severity);
      item.append(node('div',[issue.entityId,issue.field,issue.message].filter(Boolean).join(' · ')));
      if (direct) item.append(button('Открыть набор',()=>{selectedSet=direct.pack+':'+direct.set.id;go('sets');}));
      if (entry) item.append(button('Перейти к полю',async()=>{
        const card=entry.cards.find(w=>w.card.id===issue.entityId);
        if(await showQuestion(entry.topic.id,card?.card.id) && view==='topics' && selectedTopic===entry.topic.id) {
          editorForm(card?'question':'topic',entry,card);
          const fieldName=String(issue.field??'').split('.')[0];
          document.getElementById('edit-'+fieldName)?.focus();
        }
      }));
      detail.append(item);
    }
    root.append(detail);
  }
  if (!list.length) root.append(node('p','Замечаний нет.'));
  parent.append(root);
}
function readinessSummary(parent, errors, warnings, label) {
  const summary = node('section', null, 'readiness-summary '+(errors?'error':'ready'));
  summary.append(node('h3',errors?'Блокируют '+errors+' ошибок':label),
    node('p',warnings+' предупреждений · подробности ниже'));
  parent.append(summary);
}
function detailJson(parent, title, value) {
  const details = node('details');
  details.append(node('summary', title), node('pre', JSON.stringify(value, null, 2)));
  parent.append(details);
}
function status(message, error = false) {
  notice.textContent = message;
  notice.classList.toggle('error', error);
}
async function request(route, options) {
  const response = await fetch(API + route, { ...options, credentials: 'same-origin', cache: 'no-store' });
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw Object.assign(new Error(result.message??('HTTP '+response.status)),{status:response.status,details:result.details});
  return result;
}
function date(value) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.valueOf()) ? '—' : parsed.toLocaleString('ru-RU');
}
async function refresh() {
  $('#reload').disabled = true;
  try {
    state = await request('/workspace');
    status((state.recovery ? 'Рабочая область восстановлена. ' : '') +
      (state.revision.baselineId !== state.baseline.id ? 'Доступна новая поставляемая версия; сохранённая ревизия не изменена. ' : '') +
      'Локальная ревизия · ' + date(state.revision.createdAt) + ' · ответы видны только здесь.');
    render();
  } catch (error) {
    status('Банк не загружен. Откройте Studio из Trivia Tavern или повторите попытку. (' + error.message + ')', true);
  } finally { $('#reload').disabled = false; }
}
function panel(title) {
  const root = node('section', null, 'panel');
  root.append(node('h2', title)); main.replaceChildren(root); return root;
}
function entries() {
  const bank = state.data.bank.topics.filter(topic => topic && typeof topic.id === 'string' && Array.isArray(topic.questions)).map(topic => ({ topic, status: 'playable',
    cards: topic.questions.filter(card => card && typeof card.id === 'string').map(card => ({ card })), copies: [] }));
  const byId = new Map(bank.map(entry => [entry.topic.id, entry]));
  for (const draft of state.data.drafts) for (const theme of draft.themes ?? []) {
    if (!theme || typeof theme.id !== 'string') continue;
    const existing = byId.get(theme.id);
    if (existing && theme.status === 'playable') {
      existing.copies.push({ draft, theme });
      const wrappers = new Map((theme.questions ?? []).filter(wrapper=>wrapper?.card?.id).map(wrapper => [wrapper.card.id, wrapper]));
      existing.cards = existing.cards.map(wrapper => ({ ...wrapper, ...wrappers.get(wrapper.card.id), card: wrapper.card }));
    } else if (!existing) {
      const entry = { topic: theme, status: theme.status, cards: (theme.questions ?? []).filter(wrapper=>wrapper?.card?.id), copies: [{ draft, theme }] };
      byId.set(theme.id, entry); bank.push(entry);
    }
  }
  for(const entry of bank)if(entry.status==='playable'&&(state.issues??[]).some(i=>i.severity==='error'&&(i.entityId===entry.topic.id||entry.cards.some(w=>w.card.id===i.entityId))))entry.status='incomplete';
  return bank;
}
const uses = id => Object.hasOwn(state.topicUses, id) ? state.topicUses[id] : [];
const sets = () => Object.entries(state.data.setsByPack).flatMap(([pack, document]) => document.sets.map(set => ({ pack, set })));
function mediaFor(parent, entityId, fieldName, image, location) {
  if (!image) return;
  const match = Object.entries(state.mediaReferences).find(([, refs]) => refs.some(ref =>
    ref.entityId === entityId && ref.field === fieldName && (!location || ref.location === location)));
  const hash = match && state.media[match[0]];
  if (!hash) { parent.append(node('p', 'Файл недоступен: ' + (image.src ?? image), 'muted')); return; }
  const img = node('img', null, 'media-preview');
  img.src = API + '/media/' + hash;
  img.alt = image.alt || 'Иллюстрация';
  img.loading = 'lazy';
  img.addEventListener('error', () => img.replaceWith(node('p', 'Не удалось открыть иллюстрацию.', 'muted')), { once: true });
  parent.append(img);
}
async function showQuestion(topicId, cardId = null) {
  if(!(await guardEditor()))return false;
  Object.keys(filters).forEach(key => filters[key] = '');
  selectedTopic = topicId; selectedCard = cardId;
  await go('topics');
  return true;
}
function overview() {
  const root = panel('Обзор');
  const stats = node('div', null, 'stats');
  const s = state.statistics;
  readinessSummary(root,state.issues.filter(i=>i.severity==='error').length,state.issues.filter(i=>i.severity==='warning').length,
    'Нет блокирующих ошибок банка');
  for (const [name, number] of [['Активные темы', s.activeTopics], ['Карточки', s.activeQuestions], ['Наборы', s.sets],
    ['Готовые наборы', s.playableSets], ['Черновики', s.drafts], ['Связанные темы', s.linkedTopics], ['Архивные вопросы', s.archiveQuestions],
    ['Медиафайлы', Object.keys(state.media).length]]) {
    stats.append(append(node('div', null, 'stat'), node('strong', number), node('span', name)));
  }
  root.append(stats);
  releaseSteps(root);
  revisionLabel(root,'Поставляемая версия',state.baseline.id);
  root.append(node('h3', 'Отчёт проверки'));
  renderIssueGroups(root,state.issues);
}
function cardMatches(entry, wrapper) {
  const q = wrapper.card;
  const image = wrapper.pendingClue || wrapper.pendingAnswer ? 'pending' : q.image === null ? 'none' : q.image ? 'explicit' : 'fallback';
  const text = [entry.topic.name, entry.topic.id, entry.topic.description, q.id, q.question, q.answer, wrapper.source,
    q.tags, metaFor('question',q.id).tags, metaFor('topic',entry.topic.id).tags].flat().filter(Boolean).join(' ').toLocaleLowerCase('ru');
  return (!filters.search || text.includes(filters.search.trim().toLocaleLowerCase('ru'))) &&
    (!filters.price || String(q.value) === filters.price) && (!filters.difficulty || q.difficulty === filters.difficulty) &&
    (!filters.special || (q.special?.type ?? 'none') === filters.special) && (!filters.image || image === filters.image) &&
    (!filters.status || entry.status === filters.status) &&
    (!filters.set || uses(entry.topic.id).some(use => use.location === 'set' && use.pack + ':' + use.entityId === filters.set));
}
function topicView() {
  main.replaceChildren($('#topic-template').content.cloneNode(true));
  const filterPanel = $('#topic-filters');
  filterPanel.open = filtersOpen;
  filterPanel.addEventListener('toggle',()=>{filtersOpen=filterPanel.open;});
  $('#reset-filters').onclick=async()=>{
    if(!(await guardEditor()))return;
    Object.keys(filters).forEach(key=>{filters[key]='';$('#'+key).value='';});
    renderTopicLists();
  };
  const setSelect = $('#set');
  for (const { pack, set } of sets()) {
    const option = node('option', set.name); option.value = pack + ':' + set.id; setSelect.append(option);
  }
  for (const key of Object.keys(filters)) {
    const control = $('#' + key);
    control.value = filters[key];
    control.addEventListener(key === 'search' ? 'input' : 'change', async () => { const next=control.value;if(!(await guardEditor())){control.value=filters[key];return;} filters[key]=next; renderTopicLists(); });
  }
  renderTopicLists();
}
function renderTopicLists(focusId) {
  const all=entries(), topicTools=$('#topic-tools'), cardTools=$('#card-tools');
  const topicMatches=entry=> (!filters.status||entry.status===filters.status)&&(!filters.set||uses(entry.topic.id).some(u=>u.location==='set'&&u.pack+':'+u.entityId===filters.set))&&
    (!filters.search||[entry.topic.name,entry.topic.id,entry.topic.description].join(' ').toLocaleLowerCase('ru').includes(filters.search.trim().toLocaleLowerCase('ru')));
  const cardFilter=filters.price||filters.difficulty||filters.special||filters.image;
  const matched=all.map(entry=>({...entry,matching:entry.cards.filter(wrapper=>cardMatches(entry,wrapper))}))
    .filter(entry=>entry.matching.length||(!cardFilter&&topicMatches(entry)));
  $('#match-count').textContent=matched.length+' тем · '+matched.reduce((sum,entry)=>sum+entry.matching.length,0)+' карточек';
  $('#filter-count').textContent=Object.entries(filters).filter(([key,value])=>key!=='search'&&value).length+' активно';
  const topics=$('#topics-list'), cards=$('#cards-list'), detail=$('#card-detail');
  topics.replaceChildren();cards.replaceChildren();detail.replaceChildren();topicTools.replaceChildren();cardTools.replaceChildren();
  function action(parent,id,title,handler,disabled=false,reason=''){
    const b=button(title,handler,{disabled});b.id=id;if(disabled)b.title=reason;parent.append(b);return b;
  }
  action(topicTools,'new-topic','+ Тема',async()=>{if(await guardEditor())editorForm('topic',null,null,{create:true});});
  const entry=matched.find(x=>x.topic.id===selectedTopic)??matched[0];
  const pending=entry?.status==='pending-media',used=entry&&(uses(entry.topic.id).length||entry.copies.length);
  action(topicTools,'edit-topic','Изменить',async()=>{if(await guardEditor())editorForm('topic',entry);},!entry,'Выберите тему');
  action(topicTools,'duplicate-topic','Копия',()=>runEditorCommand({type:'duplicateTopic',topicId:entry.topic.id},{confirm:true}),!entry,'Выберите тему');
  action(topicTools,'remove-topic','Удалить',()=>runEditorCommand({type:'removeTopic',topicId:entry.topic.id},{confirm:true}),!entry||!!uses(entry?.topic.id??'').length||!pending&&!!used,'Тема используется в наборе или черновике');
  if(!entry){topics.append(node('p','Ничего не найдено.','muted'));for(const [id,name] of [['new-question','+ Вопрос'],['edit-question','Изменить'],['duplicate-question','Копия'],['move-question','Перенос'],['remove-question','Удалить']])action(cardTools,id,name,()=>{},true,'Выберите тему');return;}
  selectedTopic=entry.topic.id;
  for(const item of matched){
    const b=button('',async()=>{if(!(await guardEditor()))return;selectedTopic=item.topic.id;selectedCard=null;renderTopicLists(item.topic.id);},{selected:item===entry});
    b.dataset.entity=item.topic.id;b.classList.add('card-row');b.append(node('strong',item.topic.name||'(Новая тема)'),node('small',item.matching.length+' / '+item.cards.length+' · '+(labels[item.status]??item.status)));
    topics.append(b);
  }
  const wrapper=entry.matching.find(x=>x.card.id===selectedCard)??entry.matching[0];
  selectedCard=wrapper?.card.id??null;
  const lastUsed=wrapper&&uses(entry.topic.id).length&&entry.cards.filter(w=>w.card.value===wrapper.card.value).length===1;
  action(cardTools,'new-question','+ Вопрос',async()=>{if(await guardEditor())editorForm('question',entry,null,{create:true});},false,'');
  action(cardTools,'edit-question','Изменить',async()=>{if(await guardEditor())editorForm('question',entry,wrapper);},!wrapper,'Выберите карточку');
  action(cardTools,'duplicate-question','Копия',()=>runEditorCommand({type:'duplicateQuestion',questionId:wrapper.card.id,topicId:entry.topic.id},{confirm:true}),!wrapper,'Недоступно');
  action(cardTools,'move-question','Перенос',async()=>{if(await guardEditor())editorMove(entry,wrapper);},!wrapper||lastUsed,'Нельзя убрать последнюю карту цены из используемой темы');
  action(cardTools,'remove-question','Удалить',()=>runEditorCommand({type:'removeQuestion',questionId:wrapper.card.id},{confirm:true}),!wrapper||lastUsed,'Нельзя убрать последнюю карту цены из используемой темы');
  for(const value of editorPrices){
    const group=node('section',null,'price-group');
    const items=entry.matching.filter(w=>w.card.value===value);
    group.append(node('h4',value+' · '+items.length+' карточек'));
    for(const item of items){
      const q=item.card,b=button('',async()=>{if(!(await guardEditor()))return;selectedCard=q.id;renderTopicLists(q.id);},{selected:item===wrapper});
      b.dataset.entity=q.id;b.classList.add('card-row');b.append(node('strong',q.question||'Фото-вопрос'),node('small',labels[q.difficulty]+(q.special?' · '+labels[q.special.type]:'')));group.append(b);
    }
    if(!items.length)group.append(node('p','Пустой слот','muted'));
    group.append(button('+ '+value,async()=>{if(await guardEditor())editorForm('question',entry,null,{create:true,value});}));
    cards.append(group);
  }
  detail.append(node('h3',entry.topic.name||'Новая тема'));
  const topicContext=node('section',null,'topic-context');
  topicContext.append(node('h4','Сведения о теме'),node('p',entry.topic.description,'muted'));
  const filled=editorPrices.filter(v=>entry.cards.some(w=>w.card.value===v)).length;
  field(topicContext,'Заполненность',filled+' из 5 цен · '+(entry.status==='incomplete'?'Не готова; в игру не применено':labels[entry.status]));
  const location=pending?'draft':'bank';
  const cover=node('details');cover.append(node('summary','Обложка темы'));
  if(entry.topic.illustration)mediaFor(cover,entry.topic.id,'illustration',{src:entry.topic.illustration,alt:entry.topic.name},location);
  topicContext.append(cover,button('Загрузить / заменить обложку',()=>attachPanel(detail,entry.topic.id,'cover')));
  if(pending)topicContext.append(button('Готова к игре (рабочий банк)',()=>runEditorCommand({type:'promoteTopic',topicId:entry.topic.id},{confirm:true,follow:false})));

  field(topicContext,'Наборы',uses(entry.topic.id).filter(use=>use.location==='set').map(use=>(sets().find(({pack,set})=>pack===use.pack&&set.id===use.entityId)?.set.name??use.entityId)+' · раунд '+(use.roundIndex+1)));
  field(topicContext,'Связанные черновики',entry.copies.map(copy=>copy.draft.name));
  if(wrapper){
    const q=wrapper.card;detail.append(node('h3',q.value+' · '+(labels[q.difficulty]??'')));
    field(detail,'Вопрос',q.question||'(только изображение)');
    if(q.image)mediaFor(detail,q.id,'image.src',q.image,location);
    const answer=node('div',null,'answer');answer.append(node('h4','Ответ · только ведущий'),node('p',q.answer));detail.append(answer);
    if(q.answerImage)mediaFor(detail,q.id,'answerImage.src',q.answerImage,location);
    const preview=node('section',null,'game-preview');
    const previewToggle=button('Превью как в игре',()=>{preview.hidden=!preview.hidden;previewToggle.setAttribute('aria-expanded',String(!preview.hidden));});
    previewToggle.setAttribute('aria-expanded','false');preview.hidden=true;
    const previewBody=node('div',null,'game-preview-body');
    preview.append(append(node('div',null,'actions'),button('До ответа',()=>drawEditorPreview(previewBody,q,false,true)),button('Раскрыть ответ',()=>drawEditorPreview(previewBody,q,true,true))),previewBody);
    drawEditorPreview(previewBody,q,false,true);detail.append(previewToggle,preview);
    field(detail,'Формат',q.presentation==='image'?'Фото-вопрос':'Текст');
    if(!q.image)field(detail,'Изображение вопроса',q.image===null?'Явно отключено':'Legacy fallback — определяется игрой');
    field(detail,'ID',q.id);
    field(detail,'Модификатор',q.special?labels[q.special.type]+(q.special.topic?' · '+q.special.topic:''):'Нет');
    field(detail,'Источник',wrapper.source??q.source);
    const meta=metaFor('question',q.id);field(detail,'Редакторский источник',meta.source);field(detail,'Теги',meta.tags);field(detail,'Примечания',meta.notes);
    if(wrapper.pendingClue)field(detail,'Нужна иллюстрация вопроса',wrapper.pendingClue);
    if(wrapper.pendingAnswer)field(detail,'Нужна иллюстрация ответа',wrapper.pendingAnswer);
    detail.append(append(node('div',null,'actions'),button('Загрузить / заменить фото вопроса',()=>attachPanel(detail,q.id,'clue',q.image?.alt??'')),button('Загрузить / заменить фото ответа',()=>attachPanel(detail,q.id,'answer',q.answerImage?.alt??''))));
    pendingActions(detail,entry,wrapper);
    detail.append(topicContext);
    detailJson(detail,'Исходный JSON карточки',wrapper);
  } else detail.append(topicContext);
  const issues=state.issues.filter(i=>i.entityId===entry.topic.id||entry.cards.some(w=>w.card.id===i.entityId));
  for(const issue of issues.filter(i=>i.severity==='error'))detail.append(node('p',issue.field+' · '+issue.message,'issue error'));
  if(issues.some(i=>i.code==='draft.projectionConflict')){
    detailJson(detail,'Конфликтующие проекции',{bank:entry.topic,drafts:entry.copies.map(c=>({id:c.draft.id,topic:c.theme}))});
    const select=editorControl(detail,'resolve-source','Согласовать по выбранной проекции','bank',{choices:[['bank','Банк'],...entry.copies.map(c=>[c.draft.id,c.draft.name])]});
    const sources=[{id:'bank',topic:entry.topic},...entry.copies.map(c=>({id:c.draft.id,topic:{...c.theme,questions:c.theme.questions.map(w=>w.card)}}))];
    const choices=sources.map(x=>[x.id,x.id]);
    const fields=[];
    const addConflict=(key,values)=>{if(new Set(values.map(x=>JSON.stringify(x))).size>1){const control=editorControl(detail,'resolve-'+fields.length,key+' · выбор значения','',{choices:[['','Как в выбранной проекции'],...choices]});fields.push([key,control]);}};
    for(const k of ['name','description','illustration'])addConflict(k,sources.map(x=>x.topic[k]));
    for(const q of entry.topic.questions){const cards=sources.map(x=>x.topic.questions.find(c=>c.id===q.id));if(cards.every(Boolean))for(const k of new Set(cards.flatMap(Object.keys)))if(k!=='id')addConflict('question:'+q.id+':'+k,cards.map(x=>x[k]));}
    detail.append(button('Подтвердить согласование',()=>runEditorCommand({type:'resolveProjection',topicId:entry.topic.id,source:select.value,selections:Object.fromEntries(fields.filter(([,c])=>c.value).map(([key,c])=>[key,c.value]))},{confirm:true})));
  }
  if(focusId)Array.from(document.querySelectorAll('[data-entity]')).find(x=>x.dataset.entity===focusId)?.focus();
}
function finalView(parent, final) {
  parent.append(node('h3', 'Финал'));
  if (!final) parent.append(node('p', 'Финал пока не задан.', 'muted'));
  else { field(parent, 'Категория', final.category); field(parent, 'Вопрос', final.question); field(parent, 'Ответ', final.answer); if (final.image) field(parent, 'Иллюстрация вопроса', final.image.src); if (final.answerImage) field(parent, 'Иллюстрация ответа', final.answerImage.src); if (final.source) field(parent, 'Источник', final.source); }
}
function roundsView(parent, rounds) {
  for (const [index, round] of (rounds ?? []).entries()) {
    const item = node('div', null, 'entity'); item.append(node('h3', 'Раунд ' + (index + 1)));
    for (const id of round.themeIds ?? []) item.append(button(entries().find(entry => entry.topic.id === id)?.topic.name ?? id, () => showQuestion(id)));
    parent.append(item);
  }
}
function setsView() {
  const root = panel('Наборы');
  for (const { pack, set } of sets()) {
    const item = node('article', null, 'entity');
    item.append(node('h3', set.name), node('p', set.description), node('span', (set.status === 'draft' ? 'Черновой · неигровой' : 'Готовый') + ' · ' + pack, 'badge'));
    roundsView(item, set.rounds); finalView(item, set.final);
    detailJson(item, 'Исходный JSON набора', set); root.append(item);
  }
}
function draftsView() {
  const root = panel('Черновики');
  const name=editorControl(root,'draft-name','Новый черновик','',{max:256});root.append(button('Создать черновик',()=>runEditorCommand({type:'createDraft',name:name.value},{follow:false})));
  for (const draft of state.data.drafts) {
    const item = node('article', null, 'entity');
    item.append(node('h3', draft.name), node('span', labels[draft.status] ?? draft.status, 'badge'));
    if(draft.status==='draft'){
      const title=editorControl(item,'draft-title-'+draft.id,'Название',draft.name,{max:256});item.append(button('Сохранить название',()=>runEditorCommand({type:'updateDraft',draftId:draft.id,name:title.value},{follow:false})));
      const topicName=editorControl(item,'pending-topic-'+draft.id,'Новая незавершённая тема','',{max:256});item.append(button('Добавить тему',()=>runEditorCommand({type:'createPendingTopic',draftId:draft.id,set:{name:topicName.value}},{follow:false})));
    }
    roundsView(item, draft.rounds); finalView(item, draft.final);
    for (const theme of draft.themes ?? []) {
      const row = node('div', null, 'entity');
      row.append(button(theme.name + ' · ' + (labels[theme.status] ?? theme.status), () => showQuestion(theme.id)));
      field(row,'Чеклист',(theme.questions??[]).filter(w=>w.pendingClue||w.pendingAnswer).length+' карточек с недостающими медиа · '+new Set((theme.questions??[]).map(w=>w.card.value)).size+' из 5 цен');
      if(theme.status==='pending-media')row.append(button('Готова к игре (рабочий банк)',()=>runEditorCommand({type:'promoteTopic',topicId:theme.id},{confirm:true,follow:false})));
      for (const wrapper of theme.questions ?? []) {
        if (wrapper.pendingClue || wrapper.pendingAnswer) row.append(button(wrapper.card.id + ' · требуется медиа', () => showQuestion(theme.id, wrapper.card.id)));
      }
      item.append(row);
    }
    detailJson(item, 'Источники и атрибуция медиа', draft.credits ?? []);
    detailJson(item, 'Исходный JSON черновика', draft);
    root.append(item);
  }
}
function archiveView() {
  const root=panel('Архив числовых и списочных вопросов');
  const filter=node('input');filter.type='search';filter.placeholder='Поиск в архиве';filter.setAttribute('aria-label','Поиск в архиве');
  const type=node('select');type.setAttribute('aria-label','Тип архивного вопроса');for(const [value,label] of [['','Все типы'],['number','Число'],['list','Список']]){const o=node('option',label);o.value=value;type.append(o);}
  const grid=node('div',null,'entity-grid'),list=node('div',null,'list'),detail=node('article',null,'details');detail.id='archive-detail';
  grid.append(list,detail);root.append(append(node('div',null,'actions'),filter,type,button('+ Архивный вопрос',async()=>{if(await guardEditor())archiveForm(detail,null);})),grid);
  function select(q){
    selectedArchive=q.id;detail.replaceChildren(node('h3',q.question));
    field(detail,'ID',q.id);field(detail,'Тип',q.type==='number'?'Число':'Список');field(detail,'Ответ',q.answer);field(detail,'Пояснение',q.explanation);field(detail,'Набор-источник',q.sourcePack);
    mediaFor(detail,q.id,'image.src',q.image,'archive');
    detail.append(append(node('div',null,'actions'),button('Изменить',async()=>{if(await guardEditor())archiveForm(detail,q);}),
      button('Копия',()=>runEditorCommand({type:'duplicateArchive',archiveId:q.id},{confirm:true})),
      button('Удалить',()=>runEditorCommand({type:'removeArchive',archiveId:q.id},{confirm:true})),
      button('Загрузить / заменить фото',()=>attachPanel(detail,q.id,'archive',q.image?.alt??''))));
    detailJson(detail,'Исходный JSON',q);
  }
  async function update(){
    if(!(await guardEditor()))return;
    const matched=state.data.archive.questions.filter(q=>(!type.value||type.value===q.type)&&[q.id,q.question,q.answer].flat().join(' ').toLocaleLowerCase('ru').includes(filter.value.toLocaleLowerCase('ru')));
    list.replaceChildren(...matched.map(q=>button(q.question,async()=>{if(await guardEditor())select(q);})));
    if(matched.length)select(matched.find(q=>q.id===selectedArchive)??matched[0]);else detail.replaceChildren(node('p','Ничего не найдено.'));
  }
  filter.addEventListener('input',update);type.addEventListener('change',update);update();
}
async function revisionsView() {
  const root = panel('Локальные ревизии');
  root.append(node('p', 'История хранится локально. Восстановление создаёт новую рабочую ревизию и не меняет игру.'));
  field(root,'Ревизии',state.revisionCount+' / '+state.revisionLimit);
  const limit=editorControl(root,'limit','Лимит ревизий',String(state.revisionLimit));
  root.append(button('Изменить лимит',async()=>{if(window.confirm('Изменить локальный лимит? Старые ревизии не удаляются.'))try{await postEditor('/revision-limit',{limit:Number(limit.value),baseRevision:state.revision.id});await refresh();}catch(error){status(editorError(error),true);}}));
  try {
    const { revisions } = await request('/revisions');
    if (view !== 'revisions') return;
    for (const revision of revisions) {
      const item = node('div', null, 'entity revision');
      item.append(node('h3', date(revision.createdAt)));
      revisionLabel(item,'ID',revision.id);
      if (revision.id === state.revision.id) item.append(node('p', 'Текущая рабочая ревизия', 'badge'));
      else item.append(node('div'), button('Восстановить', async () => {
        if (!window.confirm('Создать новую рабочую ревизию из ' + revision.id + '? Игра не изменится.')) return;
        try {
          await request('/revisions/restore', { method:'POST', headers:{ 'Content-Type':'application/json','X-Studio-CSRF':state.csrf },
            body:JSON.stringify({ id:revision.id, baseRevision:state.revision.id }) });
          await refresh();
        } catch (error) { status('Восстановление не выполнено: ' + error.message, true); }
      }));
      root.append(item);
    }
  } catch (error) { status('История недоступна: ' + error.message, true); }
}
function render() {
  if (!state) return;
  ({ overview, topics: topicView, sets: setBuilderView, drafts: draftsView, media: mediaView, archive: archiveView, revisions: revisionsView, transfer: transferView })[view]();
}
async function go(next) {
  if(!(await guardEditor()))return;
  view = next;
  for (const control of $('#navigation').querySelectorAll('button')) {
    if (control.dataset.view === view) control.setAttribute('aria-current','page'); else control.removeAttribute('aria-current');
  }
  render();
  main.focus();
}
$('#navigation').addEventListener('click', event => {
  const control = event.target.closest('button[data-view]'); if (control) go(control.dataset.view);
});
$('#reload').addEventListener('click',async()=>{if(await guardEditor())await refresh();});
$('#return-game').addEventListener('click', async () => {
  if(!(await guardEditor()))return;
  status('Переключитесь в окно Trivia Tavern или закройте эту вкладку; игровая сессия независима.');
  window.close();
});
refresh().then(recoverEditor);
