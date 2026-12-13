'use strict';
const API = '/studio/api/v1';
const $ = selector => document.querySelector(selector);
const main = $('#main');
const notice = $('#notice');
let state, view = 'overview', selectedTopic = null, selectedCard = null;
const filters = { search: '', price: '', difficulty: '', special: '', image: '', status: '', set: '' };
const labels = { easy: 'Лёгкая', medium: 'Средняя', hard: 'Сложная', cat: 'Кот в мешке', auction: 'Аукцион',
  playable: 'Игровая', 'pending-media': 'Нужны медиа', draft: 'Черновик' };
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
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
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
function showQuestion(topicId, cardId = null) {
  Object.keys(filters).forEach(key => filters[key] = '');
  selectedTopic = topicId; selectedCard = cardId;
  go('topics');
}
function overview() {
  const root = panel('Обзор');
  const stats = node('div', null, 'stats');
  const s = state.statistics;
  for (const [name, number] of [['Активные темы', s.activeTopics], ['Карточки', s.activeQuestions], ['Наборы', s.sets],
    ['Готовые наборы', s.playableSets], ['Черновики', s.drafts], ['Связанные темы', s.linkedTopics], ['Архивные вопросы', s.archiveQuestions],
    ['Медиафайлы', Object.keys(state.media).length], ['Ошибки', state.issues.filter(i => i.severity === 'error').length],
    ['Предупреждения', state.issues.filter(i => i.severity === 'warning').length]]) {
    stats.append(append(node('div', null, 'stat'), node('strong', number), node('span', name)));
  }
  root.append(stats);
  field(root, 'Рабочая ревизия', state.revision.id);
  field(root, 'Последнее сохранение', date(state.revision.createdAt));
  field(root, 'Поставляемая версия', state.baseline.id);
  field(root, 'Применение к игре', 'Пока используется поставляемый банк. Studio не меняет игру.');
  root.append(node('h3', 'Отчёт проверки'));
  const issues = node('div', null, 'issue-list');
  const indexedEntries = entries();
  const ordered = state.issues.slice().sort((a,b) => Number(b.severity === 'error') - Number(a.severity === 'error'));
  for (const issue of ordered) {
    const item = node('div', null, 'issue ' + issue.severity);
    item.append(node('strong', (issue.severity === 'error' ? 'Ошибка' : 'Предупреждение') + ' · ' + issue.code),
      node('div', [issue.entityId, issue.field, issue.message].filter(Boolean).join(' · ')));
    const entry = indexedEntries.find(entry => entry.topic.id === issue.entityId || entry.cards.some(w => w.card.id === issue.entityId));
    if (entry) item.append(button('Перейти', () => showQuestion(entry.topic.id, entry.cards.find(w => w.card.id === issue.entityId)?.card.id)));
    issues.append(item);
  }
  if (!ordered.length) issues.append(node('p', 'Замечаний нет.'));
  root.append(issues);
}
function cardMatches(entry, wrapper) {
  const q = wrapper.card;
  const image = wrapper.pendingClue || wrapper.pendingAnswer ? 'pending' : q.image === null ? 'none' : q.image ? 'explicit' : 'fallback';
  const text = [entry.topic.name, entry.topic.id, entry.topic.description, q.id, q.question, q.answer, wrapper.source,
    q.tags, state.data.metadata?.entities?.[q.id]?.tags].flat().filter(Boolean).join(' ').toLocaleLowerCase('ru');
  return (!filters.search || text.includes(filters.search.trim().toLocaleLowerCase('ru'))) &&
    (!filters.price || String(q.value) === filters.price) && (!filters.difficulty || q.difficulty === filters.difficulty) &&
    (!filters.special || (q.special?.type ?? 'none') === filters.special) && (!filters.image || image === filters.image) &&
    (!filters.status || entry.status === filters.status) &&
    (!filters.set || uses(entry.topic.id).some(use => use.location === 'set' && use.pack + ':' + use.entityId === filters.set));
}
function topicView() {
  main.replaceChildren($('#topic-template').content.cloneNode(true));
  const setSelect = $('#set');
  for (const { pack, set } of sets()) {
    const option = node('option', set.name); option.value = pack + ':' + set.id; setSelect.append(option);
  }
  for (const key of Object.keys(filters)) {
    const control = $('#' + key);
    control.value = filters[key];
    control.addEventListener(key === 'search' ? 'input' : 'change', () => { filters[key] = control.value; renderTopicLists(); });
  }
  renderTopicLists();
}
function renderTopicLists() {
  const matched = entries().map(entry => ({ ...entry, matching: entry.cards.filter(wrapper => cardMatches(entry, wrapper)) }))
    .filter(entry => entry.matching.length);
  $('#match-count').textContent = matched.length + ' тем · ' + matched.reduce((sum, entry) => sum + entry.matching.length, 0) + ' карточек';
  const topics = $('#topics-list'), cards = $('#cards-list'), detail = $('#card-detail');
  topics.replaceChildren(); cards.replaceChildren(); detail.replaceChildren();
  if (!matched.length) { topics.append(node('p', 'Ничего не найдено.', 'muted')); return; }
  const entry = matched.find(item => item.topic.id === selectedTopic) ?? matched[0];
  selectedTopic = entry.topic.id;
  for (const item of matched) {
    const b = button('', () => { selectedTopic = item.topic.id; selectedCard = null; renderTopicLists(); }, { selected: item === entry });
    b.classList.add('card-row');
    b.append(node('strong', item.topic.name), node('small', item.matching.length + ' / ' + item.cards.length + ' · ' + (labels[item.status] ?? item.status)));
    topics.append(b);
  }
  const wrapper = entry.matching.find(item => item.card.id === selectedCard) ?? entry.matching[0];
  selectedCard = wrapper.card.id;
  for (const item of entry.matching.slice().sort((a,b) => a.card.value - b.card.value)) {
    const q = item.card;
    const b = button('', () => { selectedCard = q.id; renderTopicLists(); }, { selected: item === wrapper });
    b.classList.add('card-row'); b.append(node('strong', q.value + ' · ' + (q.question || 'Фото-вопрос')), node('small', labels[q.difficulty] + (q.special ? ' · ' + labels[q.special.type] : '')));
    cards.append(b);
  }
  detail.append(node('h3', entry.topic.name), node('p', entry.topic.description, 'muted'));
  const location = entry.status === 'playable' ? 'bank' : 'draft';
  const cover = node('details'); cover.append(node('summary', 'Обложка темы'));
  mediaFor(cover, entry.topic.id, 'illustration', { src: entry.topic.illustration, alt: entry.topic.name }, location);
  detail.append(cover, node('h3', wrapper.card.value + ' · ' + (labels[wrapper.card.difficulty] ?? '')));
  const q = wrapper.card;
  field(detail, 'ID', q.id);
  field(detail, 'Вопрос', q.question || '(только изображение)');
  field(detail, 'Формат', q.presentation === 'image' ? 'Фото-вопрос' : 'Текст');
  if (q.image) mediaFor(detail, q.id, 'image.src', q.image, location);
  else field(detail, 'Изображение вопроса', q.image === null ? 'Явно отключено' : 'Legacy fallback — определяется игрой');
  const answer = node('div', null, 'answer'); answer.append(node('h4', 'Ответ · только ведущий'), node('p', q.answer)); detail.append(answer);
  if (q.answerImage) mediaFor(detail, q.id, 'answerImage.src', q.answerImage, location);
  field(detail, 'Модификатор', q.special ? labels[q.special.type] + (q.special.topic ? ' · ' + q.special.topic : '') : 'Нет');
  field(detail, 'Источник', wrapper.source ?? q.source);
  if (wrapper.pendingClue) field(detail, 'Нужна иллюстрация вопроса', wrapper.pendingClue);
  if (wrapper.pendingAnswer) field(detail, 'Нужна иллюстрация ответа', wrapper.pendingAnswer);
  field(detail, 'Наборы', uses(entry.topic.id).filter(use => use.location === 'set').map(use =>
    (sets().find(({pack,set}) => pack === use.pack && set.id === use.entityId)?.set.name ?? use.entityId) + ' · раунд ' + (use.roundIndex + 1)));
  field(detail, 'Связанные черновики', entry.copies.map(copy => copy.draft.name));
  detailJson(detail, 'Исходный JSON карточки', wrapper);
}
function finalView(parent, final) {
  parent.append(node('h3', 'Финал'));
  if (!final) parent.append(node('p', 'Финал пока не задан.', 'muted'));
  else { field(parent, 'Категория', final.category); field(parent, 'Вопрос', final.question); field(parent, 'Ответ', final.answer); if (final.source) field(parent, 'Источник', final.source); }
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
  for (const draft of state.data.drafts) {
    const item = node('article', null, 'entity');
    item.append(node('h3', draft.name), node('span', labels[draft.status] ?? draft.status, 'badge'));
    roundsView(item, draft.rounds); finalView(item, draft.final);
    for (const theme of draft.themes ?? []) {
      const row = node('div', null, 'entity');
      row.append(button(theme.name + ' · ' + (labels[theme.status] ?? theme.status), () => showQuestion(theme.id)));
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
  const root = panel('Архив числовых и списочных вопросов');
  const filter = node('input'); filter.type = 'search'; filter.placeholder = 'Поиск в архиве'; filter.setAttribute('aria-label', 'Поиск в архиве');
  const type = node('select'); type.setAttribute('aria-label', 'Тип архивного вопроса');
  for (const [value, text] of [['','Все типы'],['number','Число'],['list','Список']]) { const option = node('option', text); option.value = value; type.append(option); }
  const grid = node('div', null, 'entity-grid'), list = node('div', null, 'list'), detail = node('article', null, 'details');
  grid.append(list, detail); root.append(append(node('div', null, 'actions'), filter, type), grid);
  function select(q) {
    detail.replaceChildren(node('h3', q.question));
    field(detail,'ID',q.id); field(detail,'Тип',q.type === 'number' ? 'Число' : 'Список');
    field(detail,'Ответ',q.answer); field(detail,'Пояснение',q.explanation); field(detail,'Набор-источник',q.sourcePack);
    mediaFor(detail,q.id,'image.src',q.image,'archive'); detailJson(detail,'Исходный JSON',q);
  }
  function update() {
    const matched = state.data.archive.questions.filter(q => (!type.value || type.value === q.type) &&
      [q.id,q.question,q.answer].flat().join(' ').toLocaleLowerCase('ru').includes(filter.value.toLocaleLowerCase('ru')));
    list.replaceChildren(...matched.map(q=>button(q.question,()=>select(q))));
    if (matched.length) select(matched[0]); else detail.replaceChildren(node('p','Ничего не найдено.'));
  }
  filter.addEventListener('input',update);type.addEventListener('change',update);update();
}
async function revisionsView() {
  const root = panel('Локальные ревизии');
  root.append(node('p', 'История хранится локально. Восстановление создаёт новую рабочую ревизию и не меняет игру.'));
  try {
    const { revisions } = await request('/revisions');
    if (view !== 'revisions') return;
    for (const revision of revisions) {
      const item = node('div', null, 'entity revision');
      item.append(node('h3', date(revision.createdAt)), node('code', revision.id));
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
  ({ overview, topics: topicView, sets: setsView, drafts: draftsView, archive: archiveView, revisions: revisionsView })[view]();
}
function go(next) {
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
$('#reload').addEventListener('click',refresh);
$('#return-game').addEventListener('click', () => {
  status('Переключитесь в окно Trivia Tavern или закройте эту вкладку; игровая сессия независима.');
  window.close();
});
refresh();
