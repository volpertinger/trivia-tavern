'use strict';
let selectedArchive=null;
function mediaCredit(name){
  const original=state.data.drafts.flatMap(d=>d.credits??[]).filter(c=>'question-bank/'+c.file===name);
  return {original,editor:state.data.metadata?.mediaCredits?.[name]??{}};
}
let creditFormSequence=0;
function knownCredit(name){const {editor,original}=mediaCredit(name);return editor.origin?['original','third-party'].includes(editor.origin)&&Boolean(editor.author&&editor.source&&editor.license&&(editor.origin!=='third-party'||editor.licenseUrl)):original.some(c=>c.author&&c.source&&c.license);}
function creditForm(parent,name){
  const suffix='-'+(++creditFormSequence);
  const current=mediaCredit(name),editor=current.editor;
  if(current.original.length)detailJson(parent,'Исходная атрибуция (не изменяется)',current.original);
  const base=editor.origin?editor:(current.original[0]??{});
  const fields={};
  fields.origin=editorControl(parent,'credit-origin'+suffix,'Происхождение',editor.origin??(current.original.length?'third-party':'unknown'),{choices:[['unknown','Не установлено'],['original','Собственная работа / создано для игры'],['third-party','Сторонний источник']]});
  for(const [k,title] of [['author','Автор'],['source','Источник (текст или ссылка)'],['license','Лицензия / права'],['licenseUrl','Ссылка лицензии'],['changes','Обработка']])fields[k]=editorControl(parent,'credit-'+k+suffix,title,base[k]??'',{max:2048,long:k==='changes'});
  return ()=>Object.fromEntries(Object.entries(fields).map(([k,c])=>[k,c.value]));
}
async function uploadFile(file,kind){
  if(!file||!['image/png','image/jpeg','image/webp'].includes(file.type))throw new Error('Выберите PNG, JPEG или WebP');
  if(file.size>20*1024*1024)throw new Error('Файл превышает 20 MiB');
  const response=await fetch(API+'/media',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{
    'Content-Type':file.type,'X-Studio-CSRF':state.csrf,'X-Studio-Revision':state.revision.id,'X-Studio-Media-Kind':kind},body:file});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.message??('HTTP '+response.status));
  return data;
}
function uploadPicker(parent,kind,onUploaded){
  const box=node('div',null,'upload-box'),picker=node('input'),message=node('p','PNG, JPEG, WebP · до 20 MiB / 40 Мп','muted');
  picker.type='file';picker.accept='image/png,image/jpeg,image/webp';picker.setAttribute('aria-label','Выберите файл изображения');
  box.append(node('p','Выберите или перетащите один файл'),picker,message);
  let busy=false;
  async function stage(files){
    if(busy||!files?.length)return;if(files.length!==1){message.textContent='Выберите один файл';return;}
    busy=true;picker.disabled=true;message.textContent='Проверка изображения…';
    try{const upload=await uploadFile(files[0],typeof kind==='function'?kind():kind);message.textContent='Файл проверен · '+upload.width+'×'+upload.height+' · пока не прикреплён';await onUploaded(upload);}
    catch(error){message.textContent=editorError(error);message.classList.add('error');}
    finally{busy=false;picker.disabled=false;picker.value='';}
  }
  picker.addEventListener('change',()=>stage(picker.files));
  box.addEventListener('dragover',e=>{e.preventDefault();box.classList.add('dragover');});
  box.addEventListener('dragleave',()=>box.classList.remove('dragover'));
  box.addEventListener('drop',e=>{e.preventDefault();box.classList.remove('dragover');stage(e.dataTransfer.files);});
  parent.append(box);
}
function attachChoices(role){
  if(role==='cover')return Object.keys(state.media).filter(p=>p.startsWith('question-bank/media/topics/'));
  if(role==='archive')return Object.keys(state.media).filter(p=>/^question-bank\/media\/(questions|demo|polnoch)\//.test(p));
  if(role==='answer')return Object.keys(state.media).filter(p=>p.startsWith('question-bank/media/questions/'));
  return Object.keys(state.media).filter(p=>p.startsWith('question-bank/media/questions/')||/^games\/polnoch\/(assets|media)\//.test(p));
}
function mediaImage(container,src,alt='Изображение'){
  const img=node('img',null,'media-preview');img.src=src;img.alt=alt;img.loading='lazy';container.append(img);
}
async function attachPanel(parent,entityId,role,initialAlt=''){
  if(!(await guardEditor()))return;
  const box=node('section',null,'entity attach-panel');parent.append(box);
  box.append(node('h3',role==='cover'?'Обложка темы':role==='answer'?'Изображение ответа':'Изображение вопроса'));
  let selectedUpload=null;
  const select=editorControl(box,'attach-path','Существующий файл','',{choices:[['','Выберите'],...attachChoices(role).map(p=>[p,p])]});
  const alt=role==='cover'?null:editorControl(box,'attach-alt','Описание изображения (alt)',initialAlt,{max:500});
  const preview=node('div');box.append(preview);
  select.addEventListener('change',()=>{selectedUpload=null;preview.replaceChildren();if(select.value)mediaImage(preview,API+'/media/'+state.media[select.value],alt?.value);});
  const stagedSelect=editorControl(box,'attach-staged','Незакреплённые загрузки','',{choices:[['','Выберите']]});
  async function showStaged(){
    const {uploads}=await request('/uploads');
    stagedSelect.replaceChildren();
    for(const [id,label] of [['','Выберите'],...uploads.filter(u=>!u.incomplete&&u.kind===(role==='cover'?'cover':'question')).map(u=>[u.id,u.path])]){const option=node('option',label);option.value=id;stagedSelect.append(option);}
  }
  stagedSelect.addEventListener('change',()=>{selectedUpload=stagedSelect.value||null;select.value='';preview.replaceChildren();if(selectedUpload)mediaImage(preview,API+'/uploads/'+selectedUpload,alt?.value);});
  await showStaged();
  uploadPicker(box,role==='cover'?'cover':'question',async upload=>{await showStaged();stagedSelect.value=upload.id;stagedSelect.dispatchEvent(new Event('change'));});
  const attribution=node('details');attribution.append(node('summary','Атрибуция нового файла (необязательно при черновом сохранении)'));
  const credit=creditForm(attribution,'');box.append(attribution);
  const submit=button('Прикрепить / заменить',async()=>{
    const item=selectedUpload?{uploadId:selectedUpload}:select.value?{path:select.value}:null;
    if(!item||alt&&!alt.value.trim()){status('Выберите изображение и заполните alt.',true);return;}
    await runEditorCommand({type:'attachMedia',entityId,role,...item,...(alt?{alt:alt.value}:{}),...(selectedUpload?{credit:credit()}: {})},{follow:false});
  });
  submit.id='attach-submit';box.append(append(node('div',null,'actions'),submit,button('Закрыть',()=>box.remove())));
}
function pendingActions(parent,entry,wrapper){
  if(entry.status!=='pending-media'||!wrapper)return;
  for(const [role,key,title] of [['clue','pendingClue','Вопрос'],['answer','pendingAnswer','Ответ']]){
    const row=node('div',null,'entity');const input=editorControl(row,'pending-'+role,title+' · ожидаемое медиа',wrapper[key]??'',{max:2000,long:true});
    row.append(button('Сохранить описание',()=>runEditorCommand({type:'setPending',questionId:wrapper.card.id,role,description:input.value},{follow:false})),
      button('Подтвердить: без изображения',()=>runEditorCommand({type:'setImageState',questionId:wrapper.card.id,role,mode:'none'},{confirm:true,follow:false}),{disabled:role==='clue'&&wrapper.card.presentation==='image'}));
    if(role==='clue')row.append(button('Legacy fallback',()=>runEditorCommand({type:'setImageState',questionId:wrapper.card.id,role,mode:'fallback'},{confirm:true,follow:false}),{disabled:wrapper.card.presentation==='image'}));parent.append(row);
  }
}
async function mediaView(){
  const root=panel('Медиа');
  const kind=editorControl(root,'upload-kind','Тип загрузки','question',{choices:[['question','Вопрос / ответ / архив'],['cover','Обложка темы']]});
  uploadPicker(root,()=>kind.value,async()=>mediaView());
  const staged=node('section',null,'entity');staged.append(node('h3','Незакреплённые загрузки'));root.append(staged);
  try{
    const {uploads}=await request('/uploads');if(view!=='media')return;
    if(!uploads.length)staged.append(node('p','Нет незакреплённых файлов','muted'));
    for(const upload of uploads){
      const row=node('div',null,'entity');row.append(node('p',upload.path??upload.id));
      if(!upload.incomplete){
        field(row,'Размер',upload.width+'×'+upload.height+' · '+Math.ceil(upload.size/1024)+' KiB');
        mediaImage(row,API+'/uploads/'+upload.id);
        const role=editorControl(row,'role-'+upload.id,'Назначение',upload.kind==='cover'?'cover':'clue',{choices:upload.kind==='cover'?[['cover','Обложка']]:[['clue','Вопрос'],['answer','Ответ'],['archive','Архив']]});
        const target=editorControl(row,'target-'+upload.id,'Куда прикрепить','',{choices:[['','Выберите']]});
        function updateTargets(){
          const items=role.value==='cover'?entries().map(e=>[e.topic.id,e.topic.name]):role.value==='archive'?state.data.archive.questions.map(q=>[q.id,q.question]):
            entries().flatMap(e=>e.cards.map(w=>[w.card.id,e.topic.name+' · '+w.card.value+' · '+w.card.question]));
          target.replaceChildren();for(const [v,label] of [['','Выберите'],...items]){const o=node('option',label);o.value=v;target.append(o);}
        }
        updateTargets();role.addEventListener('change',updateTargets);
        const alt=editorControl(row,'alt-'+upload.id,'Alt (для обложки необязательно)','',{max:500});
        const info=node('details');info.append(node('summary','Атрибуция'));const credit=creditForm(info,'');row.append(info);
        row.append(button('Прикрепить',()=>{if(!target.value){status('Выберите объект',true);return;}
          runEditorCommand({type:'attachMedia',role:role.value,entityId:target.value,uploadId:upload.id,alt:alt.value,credit:credit()},{follow:false});}));
      }
      row.append(button('Удалить незакреплённую загрузку',async()=>{if(window.confirm('Удалить только staging-файл?')){await postEditor('/uploads/discard',{id:upload.id});mediaView();}}));staged.append(row);
    }
  }catch(error){staged.append(node('p',editorError(error),'error'));}
  const search=editorControl(root,'media-search','Найти файл','');
  const filter=editorControl(root,'media-filter','Использование','',{choices:[['','Все'],['used','Используются'],['unused','Не используются'],['unknown','Права не подтверждены']]});
  const grid=node('div',null,'entity-grid'),list=node('div',null,'list'),detail=node('div',null,'details');grid.append(list,detail);root.append(grid);
  const all=Object.keys(state.media).sort();
  function select(name){
    detail.replaceChildren(node('h3',name));mediaImage(detail,API+'/media/'+state.media[name]);
    const refs=state.mediaReferences[name]??[];
    field(detail,'Использования',refs.map(x=>x.location+' · '+x.entityId+' · '+x.field));
    for(const ref of refs.filter(x=>x.entityType==='topic'||x.entityType==='question'))detail.append(button('Перейти: '+ref.entityId,()=>showQuestion(ref.topicId??ref.entityId,ref.entityType==='question'?ref.entityId:null)));
    {
      const credit=creditForm(detail,name);detail.append(button('Сохранить атрибуцию',()=>runEditorCommand({type:'updateMediaCredit',path:name,credit:credit()},{follow:false})));
    }
    detail.append(button('Убрать неиспользуемый файл из рабочей ревизии',()=>runEditorCommand({type:'removeMedia',path:name},{confirm:true,follow:false}),{disabled:refs.length>0}));
    detail.append(node('p','Старые ревизии и физические blob-файлы сохраняются.','muted'));
  }
  function update(){
    const matched=all.filter(name=>name.toLowerCase().includes(search.value.toLowerCase())&&
      (!filter.value||filter.value==='used'&&(state.mediaReferences[name]??[]).some(r=>r.location!=='credit'&&r.entityType!=='credit')||
      filter.value==='unused'&&!(state.mediaReferences[name]??[]).some(r=>r.entityType!=='credit')||
      filter.value==='unknown'&&!knownCredit(name)));
    list.replaceChildren();
    for(const name of matched){const b=button('',()=>select(name));b.classList.add('media-list-row');mediaImage(b,API+'/media/'+state.media[name]);b.append(node('span',name));list.append(b);}
    if(matched.length)select(matched[0]);else detail.replaceChildren(node('p','Ничего не найдено.'));
  }
  search.addEventListener('input',update);filter.addEventListener('change',update);update();
}
function archiveForm(detail,card,recovered=null){
  detail.replaceChildren(node('h3',card?'Изменить архивный вопрос':'Новый архивный вопрос'));
  const type=editorControl(detail,'archive-type','Тип',card?.type??'number',{choices:[['number','Число'],['list','Список']]});
  const question=editorControl(detail,'archive-question','Вопрос',card?.question??'',{long:true,max:16000});
  const answer=editorControl(detail,'archive-answer','Ответ (по одному элементу на строку для списка)',Array.isArray(card?.answer)?card.answer.join('\n'):String(card?.answer??''),{long:true});
  const explanation=editorControl(detail,'archive-explanation','Пояснение / расчёт',card?.explanation??'',{long:true});
  const sourcePack=editorControl(detail,'archive-pack','Исходный набор',card?.sourcePack??'polnoch');
  const without=node('input');without.type='checkbox';detail.append(append(node('label','Убрать текущую иллюстрацию'),without));
  const msg=node('p','Не изменено','muted');msg.id='editor-status';const save=button('Сохранить',()=>saveEdit());save.id='editor-save';
  detail.append(append(node('div',null,'actions'),save,button('Отмена',async()=>{if(await discardEdit())archiveView();})),msg);
  function build(){return {type:card?'updateArchive':'createArchive',...(card?{archiveId:card.id}:{}),set:{type:type.value,question:question.value,answer:type.value==='number'?(answer.value.trim()?Number(answer.value):''):answer.value.split('\n').map(s=>s.trim()).filter(Boolean),explanation:explanation.value,sourcePack:sourcePack.value},...(without.checked?{unset:['image']}: {})};}
  const edit={id:recovered?.id??newRequestId(),baseRevision:recovered?.body.baseRevision??state.revision.id,build,message:msg,save,dirty:!card,saving:false};
  activeEdit=edit;
  for(const control of [type,question,answer,explanation,sourcePack,without]){control.addEventListener('input',()=>scheduleJournal(edit));control.addEventListener('change',()=>scheduleJournal(edit));}
  if(recovered){const set=recovered.body.commands[0].set;type.value=set.type;question.value=set.question;answer.value=Array.isArray(set.answer)?set.answer.join('\n'):String(set.answer);explanation.value=set.explanation;sourcePack.value=set.sourcePack;without.checked=recovered.body.commands[0].unset?.includes('image')??false;edit.dirty=true;msg.textContent='Черновик восстановлен';}
}
