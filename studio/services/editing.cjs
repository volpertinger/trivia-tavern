'use strict';
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual: same } = require('node:util');
const {editSet,setDiff}=require('./set-builder.cjs');
const { validCredit, credited } = require('./media.cjs');
const { record, validId, matchesProjection, projectPlayableTopic } = require('../../core/question-content/model.cjs');
const { buildIndexes, mediaPath } = require('../../core/question-content/references.cjs');
const { validateContent } = require('../../core/question-content/validate.cjs');

const VALUES = [100,200,300,400,500];
const difficulty = value => value <= 200 ? 'easy' : value <= 400 ? 'medium' : 'hard';
const own = (a,k) => Object.hasOwn(a,k);
const topicFields = ['name','description','illustration'];
const cardFields = ['value','question','answer','presentation','image','answerImage','special'];
const optional = ['presentation','image','answerImage','special'];
const metadataFields = ['source','notes','tags','reviewStatus','archived'];
const metaKey = (kind,id) => kind + ':' + id;
const check = (condition, message, code='bad_request', details) => {
  if (!condition) throw Object.assign(new Error(message),{code,details});
};
const idOkay = id => validId(id) && id.length <= 160;
const text = (v,max) => typeof v === 'string' && v.length <= max;
const keys = (object, allowed) => record(object) && Object.keys(object).every(k=>allowed.includes(k));
function metadataValid(value) {
  return keys(value,metadataFields) && Object.entries(value).every(([key,v]) =>
    key==='tags' ? Array.isArray(v)&&v.length<=30&&v.every(x=>text(x,80)&&x.trim()) :
    key==='reviewStatus' ? ['unreviewed','reviewed'].includes(v) :
    key==='archived' ? typeof v==='boolean' : text(v,key==='source'?2048:8000));
}
function validateMetadata(data,indexes,issues) {
  const m=data.metadata;
  if (m==null) return;
  const add=(id,message)=>issues.push({severity:'error',category:'structural',code:'metadata.invalid',entityType:'metadata',entityId:id,field:'entities',message});
  if (!keys(m,['schemaVersion','entities','mediaCredits'])||m.schemaVersion!==1||!record(m.entities)) {add(null,'Invalid editor metadata');return;}
  for(const [key,value] of Object.entries(m.entities)){
    const [kind,id,...rest]=key.split(':');
    if(rest.length||!idOkay(id)||!['topic','question','archive'].includes(kind)||!metadataValid(value)||
      !(kind==='topic' ? indexes.topics.has(id)||indexes.draftTopics.has(id) : kind==='archive'?indexes.archived.has(id):indexes.questions.has(id)||indexes.draftQuestions.has(id))) add(key,'Invalid metadata or entity reference');
  }
  if(m.mediaCredits!==undefined){
    if(!record(m.mediaCredits))add(null,'Invalid media credits');
    else for(const [name,credit] of Object.entries(m.mediaCredits)){
      if(!/^(?:question-bank\/media\/(topics|questions|polnoch|demo)|games\/[a-z0-9_-]+\/(assets|media))\/[a-zA-Z0-9_-]+\.(?:png|jpe?g|webp|svg)$/.test(name)||!validCredit(credit))add(name,'Invalid media credit');
    }
  }
}
function classified(data,media) {
  const result=validateContent(data,{mediaExists:name=>own(media,name)});
  const {indexes,issues}=result;
  const get=(kind,id)=>(kind==='topic'?indexes.topics.get(id)?.[0]?.topic??indexes.draftTopics.get(id)?.[0]?.topic:
    indexes.questions.get(id)?.[0]?.card??indexes.draftQuestions.get(id)?.[0]?.card);
  const classifiedIssues=issues.map(issue=>{
    const entity=get(issue.entityType,issue.entityId);
    let ready=['bank.minimumTopics','topic.minimumQuestions','topic.missingPrice'].includes(issue.code);
    if(issue.code==='topic.name')ready=typeof entity?.name==='string'&&!entity.name.trim();
    if(issue.code==='topic.illustration'||(issue.code==='media.path'&&issue.field==='illustration'))ready=entity?.illustration==='';
    if(issue.code==='question.text')ready=typeof entity?.question==='string'&&!entity.question.trim();
    if(issue.code==='question.answer')ready=typeof entity?.answer==='string'&&!entity.answer.trim();
    if(issue.code==='question.image')ready=entity?.image==null|| (record(entity.image)&&typeof entity.image.alt==='string'&&!entity.image.alt.trim());
    if(issue.code==='question.answerImage')ready=record(entity?.answerImage)&&typeof entity.answerImage.alt==='string'&&!entity.answerImage.alt.trim();
    return {...issue,category:issue.severity==='warning'?'editorial':ready?'readiness':'structural'};
  });
  validateMetadata(data,indexes,classifiedIssues);
  for(const [name,credit] of Object.entries(data.metadata?.mediaCredits??{})){
    if(!own(media,name))classifiedIssues.push({severity:'error',category:'structural',code:'media.creditMissing',entityType:'credit',entityId:name,field:'file',message:'Файл атрибуции отсутствует'});
    else if(!credited(credit))classifiedIssues.push({severity:'warning',category:'editorial',code:'media.creditIncomplete',entityType:'credit',entityId:name,field:'license',message:'Права/авторство изображения не подтверждены'});
  }
  for(const name of Object.keys(media).filter(p=>/\/studio-[a-f0-9-]+\./.test(p)))if(!own(data.metadata?.mediaCredits??{},name))classifiedIssues.push({severity:'warning',category:'editorial',code:'media.creditMissingInfo',entityType:'credit',entityId:name,field:'license',message:'Добавьте атрибуцию нового изображения'});
  for(const topic of [...data.bank.topics,...data.drafts.flatMap(d=>d.themes??[])]){
    const cards=(topic.questions??[]).map(w=>w.card??w);
    if(cards.filter(c=>c.special).length>1)classifiedIssues.push({severity:'warning',category:'editorial',code:'topic.multipleSpecial',entityType:'topic',entityId:topic.id,field:'questions',message:'Несколько ручных модификаторов в теме'});
  }
  return {issues:classifiedIssues,indexes};
}
function issueKey(i){return JSON.stringify([i.code,i.entityType,i.entityId,i.field,i.message]);}
function blocking(issues, previous=[]){
  const legacy=new Set(previous.filter(i=>i.code==='media.missing').map(issueKey));
  return issues.filter(i=>i.severity==='error'&&i.category==='structural'&&!(i.code==='media.missing'&&legacy.has(issueKey(i))));
}
function validatePatch(command, allowed, unsetAllowed, pending=false){
  const set=command.set??{}, unset=command.unset??[], metadata=command.metadata??{};
  check(keys(set,allowed)&&Array.isArray(unset)&&new Set(unset).size===unset.length&&unset.every(k=>unsetAllowed.includes(k)&&!own(set,k))&&metadataValid(metadata),'Недопустимые поля изменения');
  if(pending)check(!Object.keys(set).some(k=>['image','answerImage'].includes(k))&&!unset.some(k=>['presentation','image','answerImage'].includes(k)),'Медиа незавершённой карточки изменяются явной операцией прикрепления или разрешения','schema');
  return {set,unset,metadata};
}
function validateImage(value,kind,media,allowNull=false){
  if(value===null&&allowNull)return;
  check(keys(value,['src','alt'])&&text(value.src,512)&&text(value.alt,500),'Недопустимое изображение');
  const canonical=mediaPath(value.src,{kind});
  check(canonical&&own(media,canonical),'Изображение должно находиться в существующем manifest','schema');
  
}
function patch(entity,command,kind,media,pending=false){
  const {set,unset}=validatePatch(command,kind==='topic'?topicFields:cardFields,kind==='topic'?[]:optional,pending);
  for(const [k,v] of Object.entries(set)){
    if(k==='value')check(VALUES.includes(v),'Недопустимая цена');
    else if(k==='presentation')check(v==='image','Недопустимый формат');
    else if(k==='special')check(keys(v,['type','topic'])&&['cat','auction'].includes(v.type)&&(!own(v,'topic')||text(v.topic,256)),'Недопустимый модификатор');
    else if(k==='image'||k==='answerImage')validateImage(v,k==='answerImage'?'answerImage':(set.presentation??(unset.includes('presentation')?undefined:entity.presentation))==='image'?'imageFirst':'question',media,k==='image');
    else if(k==='illustration')check(v===''||(text(v,512)&&own(media,mediaPath(v,{kind:'illustration'}))),'Обложка должна находиться в существующем manifest','schema');
    else check(text(v,k==='description'?256:k==='name'?256:16000),'Недопустимое поле '+k);
    // Preserve unknown fields of existing media/special objects when updating a known value.
    entity[k]=record(v)&&record(entity[k])?{...entity[k],...structuredClone(v)}:structuredClone(v);
  }
  for(const k of unset)delete entity[k];
  if(kind==='question'){
    entity.difficulty=difficulty(entity.value);
    if((own(set,'presentation')||unset.includes('presentation'))&&entity.image&&entity.presentation!=='image')validateImage(entity.image,'question',media,true);
  }
}
function planEdits(input,commands,{media={},uploads={},makeId=kind=>kind+'-'+randomUUID()}={}){
  check(Array.isArray(commands)&&commands.length>0&&commands.length<=50,'Нужен пакет из 1–50 команд');
  const originalMedia=structuredClone(media);media=structuredClone(media);
  const data=structuredClone(input),before=classified(input,media), mappings=[],changes=[],dependencies=[],attached=[];
  const newIds=new Set(), ids=new Set([...before.indexes.topics.keys(),...before.indexes.questions.keys(),...before.indexes.draftTopics.keys(),...before.indexes.draftQuestions.keys(),...before.indexes.archived.keys(),...data.drafts.map(d=>d.id),...Object.values(data.setsByPack).flatMap(d=>d.sets.map(s=>s.id))]);
  for(const k of Object.keys(data.metadata?.entities??{}))ids.add(k.split(':')[1]);
  function newId(kind){for(let i=0;i<20;i++){const id=makeId(kind);if(idOkay(id)&&!ids.has(id)){ids.add(id);newIds.add(id);return id;}}check(false,'Не удалось создать уникальный ID','conflict');}
  const allDrafts=id=>data.drafts.flatMap(draft=>(draft.themes??[]).filter(t=>t.id===id).map(topic=>({draft,topic})));
  function topic(id,{conflict=false}={}){
    check(idOkay(id),'Недопустимый ID темы');
    const bank=data.bank.topics.find(t=>t.id===id), copies=allDrafts(id);
    check(bank||copies.length===1,'Тема не найдена','not_found');
    if(bank&&!conflict) for(const c of copies)check(matchesProjection(bank,c.topic),'Проекции темы различаются','conflict',{topicId:id,bank,drafts:copies.map(c=>({id:c.draft.id,topic:c.topic}))});
    if(!bank)check(copies[0].topic.status==='pending-media','Тема недоступна для редактирования','schema');
    return {id,bank,copies,pending:!bank,entity:bank??copies[0].topic};
  }
  function question(id){
    check(idOkay(id),'Недопустимый ID вопроса');
    const t=data.bank.topics.find(t=>t.questions.some(q=>q.id===id));
    if(t){let context=topic(t.id);return {context,card:t.questions.find(q=>q.id===id)};}
    for(const d of data.drafts)for(const t of d.themes??[]){const wrapper=t.questions?.find(w=>w.card?.id===id);if(wrapper){let context=topic(t.id);return {context,card:wrapper.card};}}
    check(false,'Вопрос не найден','not_found');
  }
  function refs(t){
    const index=buildIndexes(data), use=index.topicUses.get(t.id)??[];
    return {topicId:t.id,uses:use,drafts:t.copies.map(c=>c.draft.id),media:[...index.media].filter(([,r])=>r.some(x=>x.entityId===t.id||x.topicId===t.id)).map(([name])=>name)};
  }
  function metadata(kind,id,delta,copyFrom){
    if(!Object.keys(delta??{}).length&&!copyFrom)return;
    data.metadata??={schemaVersion:1,entities:{}};
    const key=metaKey(kind,id);
    const previous=copyFrom?data.metadata.entities[metaKey(kind,copyFrom)]??{}:data.metadata.entities[key]??{};
    data.metadata.entities[key]={...structuredClone(previous),...(copyFrom?{reviewStatus:'unreviewed',archived:false}:{}),...structuredClone(delta??{})};
  }
  function removeMeta(kind,id){if(data.metadata?.entities)delete data.metadata.entities[metaKey(kind,id)];}
  function sync(t, wrappers=new Map()){
    if(!t.bank)return;
    for(const {draft,topic} of t.copies){
      for(const k of topicFields)topic[k]=structuredClone(t.bank[k]);
      const byId=new Map(topic.questions.map(w=>[w.card.id,w]));
      topic.questions=t.bank.questions.map(card=>({...structuredClone(byId.get(card.id)??wrappers.get(draft.id)?.get(card.id)??{}),card:structuredClone(card)}));
    }
  }
  function usable(t,value,except){
    const dep=refs(t);
    if(!dep.uses.length)return;
    const cards=t.pending?t.entity.questions.map(w=>w.card):t.entity.questions;
    check(cards.some(q=>q.id!==except&&q.value===value&&typeof q.answer==='string'&&q.answer.trim()&&(q.presentation==='image'?q.image?.src&&q.image?.alt:typeof q.question==='string'&&q.question.trim())),'Нельзя убрать последнюю карточку этой цены из используемой темы','schema',dep);
  }
  function addCard(t,card,wrappers){
    if(t.pending){t.entity.questions.push({...structuredClone(wrappers?.get(t.copies[0].draft.id)?.get(card.id)??{}),card});return;}
    t.bank.questions.push(card);sync(t,wrappers);
  }
  function deleteCard(t,id){
    if(t.pending){t.entity.questions=t.entity.questions.filter(w=>w.card.id!==id);return;}
    t.bank.questions=t.bank.questions.filter(q=>q.id!==id);sync(t);
  }
  const allowed={
    upsertSet:['pack','setId','draftId','set','mode'],promoteSet:['pack','setId','draftId','set'],duplicateSet:['pack','setId'],removeSet:['pack','setId'],
    createTopic:['set','unset','metadata'], updateTopic:['topicId','set','unset','metadata'],
    createDraft:['name'],updateDraft:['draftId','name'],createPendingTopic:['draftId','set','unset','metadata'],promoteTopic:['topicId'],setPending:['questionId','role','description'],resolvePending:['questionId','role'],setImageState:['questionId','role','mode'],
    attachMedia:['entityId','role','uploadId','path','alt','credit'],updateMediaCredit:['path','credit'],removeMedia:['path'],
    createArchive:['set','metadata'],updateArchive:['archiveId','set','unset','metadata'],duplicateArchive:['archiveId'],removeArchive:['archiveId'],
    duplicateTopic:['topicId'],removeTopic:['topicId'],createQuestion:['topicId','set','unset','metadata'],
    updateQuestion:['questionId','set','unset','metadata'],duplicateQuestion:['questionId','topicId'],
    moveQuestion:['questionId','topicId'],removeQuestion:['questionId'],resolveProjection:['topicId','source','selections']
  };
  for(const [index,c] of commands.entries()){
    check(record(c)&&typeof c.type==='string'&&own(allowed,c.type)&&keys(c,['type','commandId',...allowed[c.type]]),'Неизвестная команда или поле');
    if(own(c,'commandId'))check(text(c.commandId,100)&&c.commandId.trim(),'Invalid command ID');
    let t,q,newEntity;
    if(['upsertSet','promoteSet','duplicateSet','removeSet'].includes(c.type)){
      const result=editSet(data,c,{newId,classified,media});if(result.created)mappings.push({index,id:result.id,kind:'set'});changes.push({type:c.type,pack:c.pack,setId:result.id});continue;
    }else if(c.type==='createDraft'){
      check(text(c.name,256)&&c.name.trim(),'Укажите название черновика');
      newEntity={schemaVersion:1,id:newId('draft'),name:c.name,status:'draft',rounds:[],themes:[],final:null,credits:[]};data.drafts.push(newEntity);
    }else if(c.type==='updateDraft'){
      const draft=data.drafts.find(d=>d.id===c.draftId);check(draft,'Черновик не найден','not_found');
      check(draft.status==='draft'&&text(c.name,256)&&c.name.trim(),'Нельзя изменить опубликованный черновик','schema');draft.name=c.name;
    }else if(c.type==='createPendingTopic'){
      const draft=data.drafts.find(d=>d.id===c.draftId);check(draft,'Черновик не найден','not_found');
      check(draft.status==='draft','Нельзя добавить незавершённую тему в опубликованный черновик','schema');
      newEntity={id:newId('topic'),name:'',description:'',illustration:'',status:'pending-media',questions:[]};patch(newEntity,c,'topic',media);draft.themes.push(newEntity);metadata('topic',newEntity.id,c.metadata);
    }else if(c.type==='promoteTopic'){
      t=topic(c.topicId);check(t.pending,'Тема уже в рабочем банке','schema');
      const candidate=structuredClone(t.entity);candidate.status='playable';
      const projection=projectPlayableTopic(candidate);
      check(projection,'Сначала разрешите все pendingClue / pendingAnswer','schema');
      const next=structuredClone(data);next.bank.topics.push(projection);
      next.drafts.find(d=>d.id===t.copies[0].draft.id).themes.find(x=>x.id===t.id).status='playable';
      const errors=classified(next,media).issues.filter(i=>i.severity==='error'&&(i.entityId===t.id||projection.questions.some(q=>q.id===i.entityId)));
      check(!errors.length,'Тема ещё не готова к игре','schema',{issues:errors});
      t.entity.status='playable';data.bank.topics.push(projection);dependencies.push(refs(t));
    }else if(c.type==='setImageState'){
      ({context:t,card:q}=question(c.questionId));check(['clue','answer'].includes(c.role)&&['none','fallback'].includes(c.mode),'Некорректное состояние изображения');
      if(c.role==='clue'){check(q.presentation!=='image','Фото-вопрос требует иллюстрацию','schema');if(c.mode==='none')q.image=null;else delete q.image;}else{check(c.mode==='none','У ответа нет обычного fallback-поля');delete q.answerImage;}
      if(t.pending)delete t.entity.questions.find(w=>w.card.id===q.id)[c.role==='clue'?'pendingClue':'pendingAnswer'];sync(t);
    }else if(c.type==='setPending'||c.type==='resolvePending'){
      ({context:t,card:q}=question(c.questionId));check(t.pending&&['clue','answer'].includes(c.role),'Операция только для pending-media','schema');
      const wrapper=t.entity.questions.find(w=>w.card.id===q.id),key=c.role==='clue'?'pendingClue':'pendingAnswer';
      if(c.type==='setPending'){check(text(c.description,2000)&&c.description.trim(),'Укажите ожидаемое изображение');wrapper[key]=c.description;}
      else{
        check(own(wrapper,key),'Нет ожидаемого изображения','schema');
        if(c.role==='clue'){check(q.presentation!=='image','Фото-вопрос требует иллюстрацию','schema');q.image=null;}else delete q.answerImage;
        delete wrapper[key];
      }
    }else if(c.type==='attachMedia'){
      check(['cover','clue','answer','archive'].includes(c.role)&&idOkay(c.entityId)&&((typeof c.uploadId==='string')!==(typeof c.path==='string')),'Некорректное прикрепление');
      let name=c.path,upload;
      if(c.uploadId){upload=uploads[c.uploadId];check(upload,'Загрузка не найдена','not_found');name=upload.path;
        check(!own(media,name)||media[name]===upload.hash,'Конфликт пути медиа','conflict');media[name]=upload.hash;attached.push(c.uploadId);}
      check(typeof name==='string'&&own(media,name),'Файл не найден','not_found');
      const relative=name.startsWith('question-bank/')?name.slice(14):name.replace(/^games\/polnoch\//,'');
      if(c.role==='cover'){
        t=topic(c.entityId);check(mediaPath(relative,{kind:'illustration'})===name,'Недопустимая обложка','schema');t.entity.illustration=relative;sync(t);
      }else if(c.role==='archive'){
        const card=data.archive.questions.find(q=>q.id===c.entityId);check(card,'Архивный вопрос не найден','not_found');
        check(text(c.alt,500)&&c.alt.trim()&&mediaPath(relative,{kind:'archive'})===name,'Недопустимое изображение/alt','schema');card.image={src:relative,alt:c.alt};
      }else{
        ({context:t,card:q}=question(c.entityId));
        const field=c.role==='clue'?'image':'answerImage',kind=c.role==='answer'?'answerImage':q.presentation==='image'?'imageFirst':'question';
        check(text(c.alt,500)&&c.alt.trim()&&mediaPath(relative,{kind})===name,'Недопустимое изображение/alt','schema');
        q[field]={src:relative,alt:c.alt};
        if(t.pending)delete t.entity.questions.find(w=>w.card.id===q.id)[c.role==='clue'?'pendingClue':'pendingAnswer'];
        sync(t);
      }
      if(c.credit!==undefined){check(validCredit(c.credit),'Некорректная атрибуция');data.metadata??={schemaVersion:1,entities:{}};data.metadata.mediaCredits??={};data.metadata.mediaCredits[name]={...data.metadata.mediaCredits[name],...structuredClone(c.credit)};}
      else if(upload){data.metadata??={schemaVersion:1,entities:{}};data.metadata.mediaCredits??={};data.metadata.mediaCredits[name]??={origin:'unknown'};}
    }else if(c.type==='updateMediaCredit'){
      check(typeof c.path==='string'&&own(media,c.path)&&validCredit(c.credit),'Некорректная атрибуция');
      data.metadata??={schemaVersion:1,entities:{}};data.metadata.mediaCredits??={};data.metadata.mediaCredits[c.path]={...data.metadata.mediaCredits[c.path],...structuredClone(c.credit)};
    }else if(c.type==='removeMedia'){
      check(typeof c.path==='string'&&own(media,c.path),'Файл не найден','not_found');
      const refs=buildIndexes(data).media.get(c.path)??[];
      check(!refs.length,'Медиа используется карточкой, темой или исходной атрибуцией','schema',{references:refs});
      delete media[c.path];if(data.metadata?.mediaCredits)delete data.metadata.mediaCredits[c.path];
    }else if(['createArchive','updateArchive','duplicateArchive','removeArchive'].includes(c.type)){
      const old=data.archive.questions.find(q=>q.id===c.archiveId);if(c.type!=='createArchive')check(old,'Архивный вопрос не найден','not_found');
      if(c.type==='removeArchive'){data.archive.questions=data.archive.questions.filter(q=>q.id!==old.id);removeMeta('archive',old.id);}
      else if(c.type==='duplicateArchive'){newEntity={...structuredClone(old),id:newId('q')};data.archive.questions.push(newEntity);metadata('archive',newEntity.id,{},old.id);}
      else{
        const card=old??{id:newId('q'),sourcePack:'polnoch',type:'number',question:'',answer:0,explanation:''};
        const set=c.set??{},unset=c.unset??[];check(keys(set,['sourcePack','type','question','answer','explanation'])&&Array.isArray(unset)&&unset.every(k=>k==='image')&&metadataValid(c.metadata??{}),'Некорректные поля архива');
        for(const [key,value] of Object.entries(set)){
          if(key==='type')check(['number','list'].includes(value),'Неизвестный тип');
          else if(key==='sourcePack')check(idOkay(value),'Некорректный sourcePack');
          else if(key==='answer')check(Number.isFinite(value)||Array.isArray(value)&&value.length<=200&&value.every(x=>text(x,2000)&&x.trim()),'Некорректный ответ');
          else check(text(value,16000),'Некорректное поле');
          card[key]=structuredClone(value);
        }
        if(unset.includes('image'))delete card.image;
        check(card.question.trim()&&(card.type==='number'?Number.isFinite(card.answer)&&card.explanation.trim():Array.isArray(card.answer)&&card.answer.length&&new Set(card.answer.map(x=>x.trim())).size===card.answer.length),'Заполните вопрос, уникальные ответы и пояснение для числа','schema');
        if(!old){newEntity=card;data.archive.questions.push(card);}metadata('archive',card.id,c.metadata);
      }
    }else if(c.type==='createTopic'){
      newEntity={id:newId('topic'),name:'',description:'',illustration:'',questions:[]};
      patch(newEntity,c,'topic',media);data.bank.topics.push(newEntity);metadata('topic',newEntity.id,c.metadata);
    }else if(c.type==='updateTopic'){
      t=topic(c.topicId);
      patch(t.entity,c,'topic',media);sync(t);metadata('topic',t.id,c.metadata);dependencies.push(refs(t));
    }else if(c.type==='duplicateTopic'){
      t=topic(c.topicId);
      if(t.pending){
        check(t.copies[0].draft.status==='draft','Нельзя копировать тему в опубликованный черновик','schema');
        newEntity=structuredClone(t.entity);newEntity.id=newId('topic');newEntity.name=('Копия: '+newEntity.name).slice(0,256);metadata('topic',newEntity.id,{},t.id);
        for(const wrapper of newEntity.questions){const old=wrapper.card.id;wrapper.card.id=newId('q');metadata('question',wrapper.card.id,{},old);mappings.push({index,from:old,id:wrapper.card.id,kind:'question'});}
        t.copies[0].draft.themes.push(newEntity);
      }else{
      newEntity=structuredClone(t.bank);newEntity.id=newId('topic');newEntity.name=('Копия: '+newEntity.name).slice(0,256);
      metadata('topic',newEntity.id,{},t.id);
      newEntity.questions.forEach(card=>{let old=card.id;card.id=newId('q');metadata('question',card.id,{},old);
        const source=t.copies.map(x=>x.topic.questions.find(w=>w.card.id===old)?.source).filter(Boolean);
        if(source.length&&!data.metadata.entities[metaKey('question',card.id)].source)metadata('question',card.id,{source:[...new Set(source)].join('\n').slice(0,2048)});
        mappings.push({index,from:old,id:card.id,kind:'question'});});
      data.bank.topics.push(newEntity);}
    }else if(c.type==='removeTopic'){
      t=topic(c.topicId);const dep=refs(t);dependencies.push(dep);check(!dep.uses.length&&(t.pending||!dep.drafts.length),'Тема используется в наборе или черновике','schema',dep);
      if(t.pending){t.copies[0].draft.themes=t.copies[0].draft.themes.filter(x=>x.id!==t.id);t.entity.questions.forEach(w=>removeMeta('question',w.card.id));}
      else {data.bank.topics=data.bank.topics.filter(x=>x.id!==t.id);t.bank.questions.forEach(q=>removeMeta('question',q.id));}removeMeta('topic',t.id);
    }else if(c.type==='createQuestion'){
      t=topic(c.topicId);newEntity={id:newId('q'),value:100,difficulty:'easy',question:'',answer:'',image:null};
      patch(newEntity,c,'question',media);addCard(t,newEntity);metadata('question',newEntity.id,c.metadata);dependencies.push(refs(t));
    }else if(c.type==='updateQuestion'){
      ({context:t,card:q}=question(c.questionId));if(c.set&&own(c.set,'value')&&c.set.value!==q.value)usable(t,q.value,q.id);
      patch(q,c,'question',media,t.pending);sync(t);metadata('question',q.id,c.metadata);dependencies.push(refs(t));
    }else if(c.type==='duplicateQuestion'){
      ({context:t,card:q}=question(c.questionId));
      const target=topic(c.topicId??t.id);
      check(!t.pending||target.pending&&t.copies[0].draft.id===target.copies[0].draft.id,'Незавершённую карточку можно дублировать только внутри черновика','schema');
      newEntity=structuredClone(q);newEntity.id=newId('q');const wrappers=new Map();
      for(const x of t.copies){const w=x.topic.questions.find(w=>w.card.id===q.id);if(w)wrappers.set(x.draft.id,new Map([[newEntity.id,w]]));}
      addCard(target,newEntity,wrappers);metadata('question',newEntity.id,{},q.id);
      const source=t.copies.map(x=>x.topic.questions.find(w=>w.card.id===q.id)?.source).filter(Boolean);
      if(source.length&&!data.metadata.entities[metaKey('question',newEntity.id)].source)metadata('question',newEntity.id,{source:[...new Set(source)].join('\n').slice(0,2048)});
      dependencies.push(refs(target));
    }else if(c.type==='moveQuestion'){
      ({context:t,card:q}=question(c.questionId));const target=topic(c.topicId);
      if(t.id===target.id)continue;
      check(t.pending===target.pending&&same(t.copies.map(c=>c.draft.id).sort(),target.copies.map(c=>c.draft.id).sort()),'Перенос допускается только между совместимыми темами одного черновика или независимыми темами','schema');
      usable(t,q.value,q.id);const wrappers=new Map(t.copies.map(x=>[x.draft.id,new Map([[q.id,x.topic.questions.find(w=>w.card.id===q.id)]])]));
      deleteCard(t,q.id);addCard(target,q,wrappers);dependencies.push(refs(t),refs(target));
    }else if(c.type==='removeQuestion'){
      ({context:t,card:q}=question(c.questionId));usable(t,q.value,q.id);dependencies.push(refs(t));deleteCard(t,q.id);removeMeta('question',q.id);
    }else if(c.type==='resolveProjection'){
      t=topic(c.topicId,{conflict:true});check(t.bank&&t.copies.length&&t.copies.every(x=>x.topic.status==='playable'),'Нет связанных playable проекций','schema');
      const bankIds=t.bank.questions.map(q=>q.id).sort();
      check(t.copies.every(x=>same(x.topic.questions.map(w=>w.card.id).sort(),bankIds)&&x.topic.questions.every(w=>!own(w,'pendingClue')&&!own(w,'pendingAnswer'))),'Различается членство карточек; исправление вне этапа','schema');
      const sources=new Map([['bank',structuredClone(t.bank)],...t.copies.map(x=>[x.draft.id,{...structuredClone(x.topic),questions:x.topic.questions.map(w=>structuredClone(w.card))}])]);
      check(sources.has(c.source),'Выберите существующую проекцию');
      const selections=c.selections??{};check(record(selections)&&Object.values(selections).every(v=>sources.has(v)),'Некорректный выбор полей');
      const permitted=new Set(topicFields);
      for(const field of topicFields){const origin=sources.get(selections[field]??c.source);t.bank[field]=structuredClone(origin[field]);}
      for(const card of t.bank.questions){
        const originals=[...sources.values()].map(origin=>origin.questions.find(q=>q.id===card.id));
        for(const field of new Set(originals.flatMap(Object.keys))){
          if(field==='id')continue;
          const key='question:'+card.id+':'+field;permitted.add(key);
          const origin=sources.get(selections[key]??c.source).questions.find(q=>q.id===card.id);
          if(own(origin,field))card[field]=structuredClone(origin[field]);else delete card[field];
        }
      }
      check(Object.keys(selections).every(key=>permitted.has(key)),'Неизвестное поле согласования');
      const prior=sources.get('bank');
      if(refs(t).uses.length)check(VALUES.every(v=>!prior.questions.some(q=>q.value===v)||t.bank.questions.some(q=>q.value===v)),'Согласование лишает набор карточки цены','schema',refs(t));
      sync(t);dependencies.push(refs(t));
    }
    if(newEntity)mappings.push({index,commandId:c.commandId??null,id:newEntity.id,kind:c.type==='createDraft'?'draft':c.type.endsWith('Archive')?'archive':c.type.endsWith('Topic')?'topic':'question'});
    changes.push({type:c.type,topicId:t?.id??c.topicId??(c.type.endsWith('Topic')?newEntity?.id:null),questionId:q?.id??c.questionId??(c.type.endsWith('Question')?newEntity?.id:null)});
  }
  const after=classified(data,media), rejected=blocking(after.issues,before.issues);
  check(!rejected.length,'Рабочие данные не прошли структурную проверку','schema',{issues:rejected});
  return {data,media,attached:[...new Set(attached)],issues:after.issues,mappings,changes,dependencies,setDiff:setDiff(input.setsByPack,data.setsByPack),changed:!same(input,data)||!same(originalMedia,media)};
}
module.exports={planEdits,classified,blocking,VALUES,difficulty};
