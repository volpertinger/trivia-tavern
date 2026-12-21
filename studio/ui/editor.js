'use strict';
// Editor UI uses main.js's local state and DOM primitives; no room/network
// client or game state is imported.
let activeEdit=null, editQueue=Promise.resolve(), journalTimer=null, actionBusy=false;
const editorPrices=[100,200,300,400,500];
const editorDifficulty=value=>value<=200?'easy':value<=400?'medium':'hard';
const newRequestId=()=>crypto.randomUUID();
const metaFor=(kind,id)=>state.data.metadata?.entities?.[kind+':'+id]??{};
function editorError(error){
  const details=error.details;
  const issues=details?.issues?.map(i=>i.message).join('; ');
  const dependencies=details?.uses?.map(u=>u.entityId+' · раунд '+(u.roundIndex+1)).join(', ');
  return [error.message,issues,dependencies,details?.drafts?.join(', '),details?.latestRevision?'Текущая ревизия: '+details.latestRevision:null].filter(Boolean).join(' · ');
}
function postEditor(route,body){
  return request(route,{method:'POST',headers:{'Content-Type':'application/json','X-Studio-CSRF':state.csrf},body:JSON.stringify(body)});
}
function editorControl(root,name,label,value,options={}){
  const wrap=node('label',label), control=node(options.choices?'select':options.long?'textarea':'input');
  control.id='edit-'+name;control.name=name;
  if(options.choices)for(const [v,name] of options.choices){const option=node('option',name);option.value=v;control.append(option);}
  if(!options.choices&&!options.long)control.type='text';
  if(options.long)control.rows=3;
  if(options.max)control.maxLength=options.max;
  if(options.readonly){control.readOnly=true;control.setAttribute('aria-readonly','true');}
  control.value=value??'';
  wrap.append(control);root.append(wrap);return control;
}
function mediaChoices(kind,existing=''){
  const names=Object.keys(state.media).filter(name=>kind==='cover'?name.startsWith('question-bank/media/topics/'):
    kind==='answer'?name.startsWith('question-bank/media/questions/'):
    name.startsWith('question-bank/media/questions/')||name.startsWith('games/polnoch/assets/')||name.startsWith('games/polnoch/media/'));
  const list=names.map(name=>{const key=name.replace(/^question-bank\//,'').replace(/^games\/polnoch\//,'');return [key,key];});
  if(existing&&!list.some(([key])=>key===existing))list.unshift([existing,existing+' · прежняя ссылка']);
  return [['','— не выбрано —'],...list];
}
function previewImage(root,image,role){
  if(!image?.src)return;
  const key=Object.keys(state.media).find(name=>name==='question-bank/'+image.src||name==='games/polnoch/'+image.src);
  if(!key){root.append(node('p','Изображение недоступно','muted'));return;}
  const img=node('img',null,'media-preview');img.src=API+'/media/'+state.media[key];img.alt=image.alt||'Иллюстрация';img.dataset.role=role;root.append(img);
}
function drawEditorPreview(root,card,revealed,showAnswerImages){
  root.replaceChildren(node('h3',revealed?'Ответ раскрыт':'Вопрос до раскрытия'));
  root.append(node('p',card.question||'(только изображение)'));
  if(card.image)previewImage(root,card.image,'clue');
  else if(!Object.hasOwn(card,'image'))root.append(node('p','Legacy fallback определяется игрой; здесь не подменяется другим фото.','muted'));
  if(revealed){
    const block=node('div',null,'answer');block.append(node('h4','Правильный ответ'),node('p',card.answer));root.append(block);
    if(showAnswerImages)previewImage(root,card.answerImage,'answer');
  }
}
function commandBody(edit){return {baseRevision:edit.baseRevision,requestId:edit.id,commands:[edit.build()]};}
function scheduleJournal(edit){
  clearTimeout(journalTimer);edit.dirty=true;edit.message.textContent='Не сохранено';
  journalTimer=setTimeout(()=>{
    // A queued journal write captures only the edit it belongs to.
    editQueue=editQueue.catch(()=>{}).then(async()=>{
      if(activeEdit!==edit||edit.saving)return;
      try{const body=commandBody(edit);await postEditor('/journals/save',{id:edit.id,body});edit.journalSignature=JSON.stringify(body);if(activeEdit===edit&&!edit.saving)edit.message.textContent='Автосохранён черновик';}
      catch(error){if(activeEdit===edit){edit.message.textContent='Автосохранение: '+editorError(error);edit.message.classList.add('error');}}
    });
  },1000);
}
async function saveEdit(){
  const edit=activeEdit;if(!edit||edit.saving)return false;
  edit.saving=true;clearTimeout(journalTimer);edit.save.disabled=true;edit.message.textContent='Сохранение…';
  try{
    await editQueue.catch(()=>{});
    const body=commandBody(edit);
    // Preserve the draft before committing so a disk/transport failure cannot lose the form.
    const signature=JSON.stringify(body);
    if(edit.journalSignature!==signature){await postEditor('/journals/save',{id:edit.id,body});edit.journalSignature=signature;}
    const result=await postEditor('/commands',body);
    await postEditor('/journals/discard',{id:edit.id}).catch(()=>{});
    activeEdit=null;
    const created=result.mappings?.filter(x=>x.index===0).at(-1);
    if(created?.kind==='topic'){selectedTopic=created.id;selectedCard=null;}
    if(created?.kind==='question'){selectedTopic=edit.topicId;selectedCard=created.id;}
    if(created?.kind==='archive')selectedArchive=created.id;
    if(created?.kind==='set')selectedSet=body.commands[0].pack+':'+created.id;
    Object.keys(filters).forEach(k=>filters[k]='');
    await refresh();status('Сохранено в ревизию '+result.revision.id+' · игра не изменена.');
    return true;
  }catch(error){edit.message.textContent='Не сохранено: '+editorError(error);edit.message.classList.add('error');return false;}
  finally{edit.saving=false;edit.save.disabled=false;}
}
async function discardEdit(){
  const edit=activeEdit;if(!edit||edit.saving)return false;
  clearTimeout(journalTimer);await editQueue.catch(()=>{});
  try{await postEditor('/journals/discard',{id:edit.id});activeEdit=null;return true;}
  catch(error){edit.message.textContent=editorError(error);return false;}
}
async function guardEditor(){
  if(actionBusy)return false;
  if(!activeEdit)return true;
  if(activeEdit.saving)return false;
  if(!activeEdit.dirty){activeEdit=null;return true;}
  if(window.confirm('Сохранить изменения перед переходом?'))return saveEdit();
  if(window.confirm('Отбросить несохранённые изменения?'))return discardEdit();
  return false;
}
function editorForm(kind,entry,wrapper,{create=false,value=100,recovered=null}={}){
  const root=$('#card-detail');root.replaceChildren();
  const entity=kind==='topic'?entry?.topic:wrapper?.card;
  const pending=entry?.status==='pending-media';
  const initial=entity??(kind==='topic'?{name:'',description:'',illustration:''}:{value,question:'',answer:'',image:null});
  const topicId=entry?.topic.id, id=entity?.id??null;
  const f=node('form',null,'editor-form');f.addEventListener('submit',e=>{e.preventDefault();saveEdit();});
  root.append(node('h3',create?(kind==='topic'?'Новая тема':'Новый вопрос'):(kind==='topic'?'Изменить тему':'Изменить вопрос')));
  root.append(f);
  editorControl(f,'id','ID',id??'Будет назначен при сохранении',{readonly:true});
  let controls={}, imageControls={};
  if(kind==='topic'){
    controls.name=editorControl(f,'name','Название',initial.name,{max:256});
    controls.description=editorControl(f,'description','Описание',initial.description,{max:256,long:true});
    controls.illustration=editorControl(f,'illustration','Обложка',initial.illustration,{choices:mediaChoices('cover',initial.illustration)});
    if(id)field(f,'Связи',uses(id).map(u=>u.entityId+' · раунд '+(u.roundIndex+1)));
  }else{
    field(f,'Тема',entry?.topic.name);
    controls.value=editorControl(f,'value','Стоимость',String(initial.value),{choices:editorPrices.map(v=>[String(v),String(v)])});
    const diff=editorControl(f,'difficulty','Сложность',labels[editorDifficulty(initial.value)],{readonly:true});
    controls.value.addEventListener('change',()=>{diff.value=labels[editorDifficulty(Number(controls.value.value))];});
    controls.question=editorControl(f,'question','Вопрос',initial.question,{long:true,max:16000});
    controls.answer=editorControl(f,'answer','Правильный ответ',initial.answer,{long:true,max:16000});
    controls.special=editorControl(f,'special','Модификатор',initial.special?.type??'',{choices:[['','Обычный'],['cat','Кот в мешке'],['auction','Аукцион']]});
    controls.specialTopic=editorControl(f,'special-topic','Подпись модификатора',initial.special?.topic??'',{max:256});
    controls.presentation=editorControl(f,'presentation','Формат',initial.presentation??'',{choices:[['','Текст'],['image','Фото-вопрос']]});
    if(!pending){
      imageControls.mode=editorControl(f,'image-mode','Изображение вопроса',Object.hasOwn(initial,'image')?(initial.image===null?'none':'explicit'):'fallback',{choices:[['fallback','Legacy fallback'],['none','Нет изображения'],['explicit','Существующее изображение']]});
      imageControls.src=editorControl(f,'image-src','Файл вопроса',initial.image?.src??'',{choices:mediaChoices('clue',initial.image?.src)});
      imageControls.alt=editorControl(f,'image-alt','Alt вопроса',initial.image?.alt??'',{max:500});
      imageControls.answerSrc=editorControl(f,'answer-src','Файл ответа',initial.answerImage?.src??'',{choices:mediaChoices('answer',initial.answerImage?.src)});
      imageControls.answerAlt=editorControl(f,'answer-alt','Alt ответа',initial.answerImage?.alt??'',{max:500});
    }else{
      field(f,'Ожидается изображение вопроса',wrapper?.pendingClue);
      field(f,'Ожидается изображение ответа',wrapper?.pendingAnswer);
    }
    if(wrapper?.source)field(f,'Исходный источник',wrapper.source);
  }
  const oldMeta=metaFor(kind,id);
  const mc={
    source:editorControl(f,'source','Редакторский источник',oldMeta.source,{max:2048,long:true}),
    notes:editorControl(f,'notes','Заметки',oldMeta.notes,{max:8000,long:true}),
    tags:editorControl(f,'tags','Теги через запятую',(oldMeta.tags??[]).join(', '),{max:2400}),
    reviewStatus:editorControl(f,'review','Проверка',oldMeta.reviewStatus??'unreviewed',{choices:[['unreviewed','Не проверено'],['reviewed','Проверено']]}),
    archived:editorControl(f,'archived','Редакторский статус',oldMeta.archived?'true':'false',{choices:[['false','В работе'],['true','Архивировано (не меняет игру)']]})
  };
  function formValues(){
    const set={},unset=[];
    if(kind==='topic'){for(const k of ['name','description','illustration'])set[k]=controls[k].value;}
    else{
      set.value=Number(controls.value.value);set.question=controls.question.value;set.answer=controls.answer.value;
      if(controls.special.value)set.special={type:controls.special.value,...(controls.specialTopic.value?{topic:controls.specialTopic.value}:{topic:''})};else unset.push('special');
      if(controls.presentation.value)set.presentation='image';else unset.push('presentation');
      if(!pending){
        if(imageControls.mode.value==='fallback')unset.push('image');
        else if(imageControls.mode.value==='none')set.image=null;
        else if(imageControls.src.value)set.image={src:imageControls.src.value,alt:imageControls.alt.value};
        else set.image=null;
        if(imageControls.answerSrc.value)set.answerImage={src:imageControls.answerSrc.value,alt:imageControls.answerAlt.value};else unset.push('answerImage');
      }
    }
    // Only changed fields are transmitted, preserving legacy absent/null and
    // unknown fields (and previously missing media untouched).
    if(!create){for(const k of Object.keys(set))if(JSON.stringify(set[k])===JSON.stringify(initial[k]))delete set[k];
      if(set.special&&initial.special&&set.special.type===initial.special.type&&(set.special.topic??'')===(initial.special.topic??''))delete set.special;
      for(const k of ['image','answerImage'])if(set[k]&&initial[k]&&set[k].src===initial[k].src&&set[k].alt===initial[k].alt)delete set[k];}
    const actualUnset=unset.filter(k=>create||Object.hasOwn(initial,k));
    const metadata={source:mc.source.value,notes:mc.notes.value,tags:mc.tags.value.split(',').map(x=>x.trim()).filter(Boolean),reviewStatus:mc.reviewStatus.value,archived:mc.archived.value==='true'};
    for(const k of Object.keys(metadata))if(JSON.stringify(metadata[k])===JSON.stringify(oldMeta[k]??({source:'',notes:'',tags:[],reviewStatus:'unreviewed',archived:false}[k])))delete metadata[k];
    return {set,unset:actualUnset,metadata};
  }
  function build(){return {type:create?(kind==='topic'?'createTopic':'createQuestion'):(kind==='topic'?'updateTopic':'updateQuestion'),
    ...(kind==='topic'&&!create?{topicId:id}:kind==='question'&&create?{topicId}:kind==='question'?{questionId:id}:{}),...formValues()};}
  const actions=node('div',null,'actions editor-actions'),msg=node('p','Не изменено','muted');msg.id='editor-status';msg.setAttribute('role','status');
  const save=button('Сохранить',()=>saveEdit());save.id='editor-save';
  const cancel=button('Отмена',async()=>{if(await discardEdit())renderTopicLists();});cancel.id='editor-cancel';
  actions.append(save,cancel,msg);root.prepend(actions);
  const preview=node('section',null,'entity game-preview-body');preview.id='editor-preview';
  let revealed= false, showImages=true;
  const updatePreview=()=>{
    if(kind!=='question')return;
    const card={...initial,...formValues().set};for(const k of formValues().unset)delete card[k];
    drawEditorPreview(preview,card,revealed,showImages);
  };
  if(kind==='question'){
    const buttons=node('div',null,'actions');
    const clue=button('До ответа',()=>{revealed=false;updatePreview();});clue.id='preview-clue';
    const answer=button('Раскрыть ответ',()=>{revealed=true;updatePreview();});answer.id='preview-answer';
    const flag=node('input');flag.type='checkbox';flag.checked=true;flag.addEventListener('change',()=>{showImages=flag.checked;updatePreview();});
    buttons.append(clue,answer,append(node('label','Показывать фото ответа','checkbox-row'),flag));root.append(append(node('section',null,'editor-game-preview'),buttons,preview));
    actions.insertBefore(button('Превью',()=>{buttons.scrollIntoView({block:'start'});clue.focus({preventScroll:true});}),msg);updatePreview();
  }
  const edit={id:recovered?.id??newRequestId(),baseRevision:recovered?.body.baseRevision??state.revision.id,build,message:msg,save,topicId,dirty:create,saving:false};
  activeEdit=edit;
  f.addEventListener('input',()=>{updatePreview();scheduleJournal(edit);});
  f.addEventListener('change',()=>{updatePreview();scheduleJournal(edit);});
  if(recovered){
    const cmd=recovered.body.commands[0];const set=cmd.set??{},unset=cmd.unset??[],meta=cmd.metadata??{};
    for(const k of ['name','description','illustration','value','question','answer','presentation'])if(controls[k]&&Object.hasOwn(set,k))controls[k].value=set[k];
    if(controls.presentation&&unset.includes('presentation'))controls.presentation.value='';
    if(controls.special){if(set.special){controls.special.value=set.special.type;controls.specialTopic.value=set.special.topic??'';}else if(unset.includes('special'))controls.special.value='';}
    if(imageControls.mode){if(Object.hasOwn(set,'image')){imageControls.mode.value=set.image===null?'none':'explicit';imageControls.src.value=set.image?.src??'';imageControls.alt.value=set.image?.alt??'';}else if(unset.includes('image'))imageControls.mode.value='fallback';
      if(set.answerImage){imageControls.answerSrc.value=set.answerImage.src;imageControls.answerAlt.value=set.answerImage.alt;}else if(unset.includes('answerImage'))imageControls.answerSrc.value='';}
    for(const k of Object.keys(meta))if(mc[k])mc[k].value=k==='tags'?meta[k].join(', '):String(meta[k]);
    edit.dirty=true;msg.textContent='Автосохранённый черновик восстановлен';updatePreview();
  }else if(create)scheduleJournal(edit);
  (controls.name??controls.question)?.focus();
}
async function runEditorCommand(command,{confirm=false,follow=true}={}){
  if(actionBusy||!(await guardEditor())||actionBusy)return;
  actionBusy=true;main.inert=true;main.setAttribute('aria-busy','true');const body={baseRevision:state.revision.id,requestId:newRequestId(),commands:[command]};
  try{
    const preview=await postEditor('/commands/preview',body);
    if(confirm&&!window.confirm('Подтвердить операцию? '+preview.dependencies.map(d=>d.topicId+' · '+d.uses.map(u=>u.entityId+' / '+(u.roundIndex+1)).join(', ')).join('; ')+'\nПредыдущая ревизия и медиа сохранятся.'))return;
    const result=await postEditor('/commands',body);
    if(follow){
      const created=result.mappings?.filter(x=>x.index===0).at(-1);
      if(created?.kind==='topic'){selectedTopic=created.id;selectedCard=null;}
      if(created?.kind==='question'){selectedTopic=command.topicId??selectedTopic;selectedCard=created.id;}
      if(created?.kind==='archive')selectedArchive=created.id;
      if(command.type==='moveQuestion')selectedTopic=command.topicId;
      if(command.type==='removeQuestion')selectedCard=null;
      if(command.type==='removeTopic'){selectedTopic=null;selectedCard=null;}
      Object.keys(filters).forEach(k=>filters[k]='');
    }
    await refresh();status('Сохранено в ревизию '+result.revision.id+' · игра не изменена.');
  }catch(error){status(editorError(error),true);}
  finally{actionBusy=false;main.inert=false;main.removeAttribute('aria-busy');}
}
function editorMove(entry,wrapper){
  const root=$('#card-detail');root.replaceChildren(node('h3','Переместить или скопировать вопрос'));
  const choices=entries().filter(t=>(t.status==='pending-media')===(entry.status==='pending-media')).map(t=>[t.topic.id,t.topic.name]);
  const target=editorControl(root,'target','Тема назначения',entry.topic.id,{choices});
  root.append(append(node('div',null,'actions'),
    button('Переместить',()=>runEditorCommand({type:'moveQuestion',questionId:wrapper.card.id,topicId:target.value},{confirm:true})),
    button('Дублировать',()=>runEditorCommand({type:'duplicateQuestion',questionId:wrapper.card.id,topicId:target.value},{confirm:true})),
    button('Отмена',()=>renderTopicLists())));
}
async function recoverEditor(){
  try{
    const {journals}=await request('/journals');
    if(!journals.length)return;
    const banner=node('section',null,'panel');banner.id='recovery-journals';banner.append(node('h3','Автосохранённые черновики'));
    for(const journal of journals){
      const cmd=journal.body.commands[0],row=node('div',null,'entity');
      row.append(node('p',cmd.type+' · '+date(journal.updatedAt)));
      detailJson(row,'Содержимое черновика и исходная ревизия',journal.body);
      if(journal.body.baseRevision===state.revision.id){
        row.append(button('Восстановить форму',async()=>{
          if(!(await guardEditor()))return;
          if(['upsertSet','promoteSet'].includes(cmd.type)){view='sets';render();const detail=main.querySelector('.entity-grid .details');openSetForm(detail,cmd.pack,state.data.setsByPack[cmd.pack]?.sets.find(s=>s.id===cmd.setId)??null,state.data.drafts.find(d=>d.id===cmd.draftId)??null,journal);banner.remove();return;}
          if(cmd.type.endsWith('Archive')){view='archive';render();archiveForm($('#archive-detail'),state.data.archive.questions.find(q=>q.id===cmd.archiveId)??null,journal);banner.remove();return;}
          const all=entries(),entry=all.find(t=>t.topic.id===cmd.topicId||t.cards.some(w=>w.card.id===cmd.questionId));
          const wrapper=entry?.cards.find(w=>w.card.id===cmd.questionId);
          selectedTopic=entry?.topic.id??null;selectedCard=wrapper?.card.id??null;
          view='topics';render();editorForm(cmd.type.endsWith('Topic')?'topic':'question',entry,wrapper,{create:cmd.type.startsWith('create'),recovered:journal});
          banner.remove();
        }));
      }else {row.append(node('p','Исходная ревизия устарела. Сравните черновик с актуальной карточкой; автоматическое перезаписывание запрещено.','muted'));
        const current=entries().find(t=>t.topic.id===cmd.topicId||t.cards.some(w=>w.card.id===cmd.questionId));
        detailJson(row,'Актуальное значение',current?.cards.find(w=>w.card.id===cmd.questionId)?.card??current?.topic??null);
      }
      row.append(button('Отбросить черновик',async()=>{if(window.confirm('Удалить только этот автосохранённый черновик?')){await postEditor('/journals/discard',{id:journal.id});row.remove();}}));
      banner.append(row);
    }
    main.prepend(banner);
  }catch(error){status('Не удалось прочитать черновики: '+editorError(error),true);}
}
window.addEventListener('beforeunload',event=>{if(activeEdit?.dirty){event.preventDefault();event.returnValue='';}});
