'use strict';
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual: same } = require('node:util');
const { record, validId, matchesProjection } = require('../../core/question-content/model.cjs');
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
  if (!keys(m,['schemaVersion','entities'])||m.schemaVersion!==1||!record(m.entities)) {add(null,'Invalid editor metadata');return;}
  for(const [key,value] of Object.entries(m.entities)){
    const [kind,id,...rest]=key.split(':');
    if(rest.length||!idOkay(id)||!['topic','question'].includes(kind)||!metadataValid(value)||
      !(kind==='topic' ? indexes.topics.has(id)||indexes.draftTopics.has(id) : indexes.questions.has(id)||indexes.draftQuestions.has(id))) add(key,'Invalid metadata or entity reference');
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
  if(pending)check(!Object.keys(set).some(k=>['presentation','image','answerImage'].includes(k))&&!unset.some(k=>['presentation','image','answerImage'].includes(k)),'Медиа черновика изменяются на этапе 4','schema');
  return {set,unset,metadata};
}
function validateImage(value,kind,media,allowNull=false){
  if(value===null&&allowNull)return;
  check(keys(value,['src','alt'])&&text(value.src,512)&&text(value.alt,500),'Недопустимое изображение');
  const canonical=mediaPath(value.src,{kind});
  check(canonical&&own(media,canonical),'Изображение должно находиться в существующем manifest','schema');
  if(kind==='question')check(!canonical.startsWith('question-bank/'),'Для медиа общего банка выберите формат фото-вопроса; обычные карточки используют media/assets игры','schema');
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
function planEdits(input,commands,{media={},makeId=kind=>kind+'-'+randomUUID()}={}){
  check(Array.isArray(commands)&&commands.length>0&&commands.length<=50,'Нужен пакет из 1–50 команд');
  const data=structuredClone(input),before=classified(input,media), mappings=[],changes=[],dependencies=[];
  const newIds=new Set(), ids=new Set([...before.indexes.topics.keys(),...before.indexes.questions.keys(),...before.indexes.draftTopics.keys(),...before.indexes.draftQuestions.keys(),...before.indexes.archived.keys()]);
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
    check(!t.pending,'Добавление в pending-media отложено до этапа 4','schema');
    t.bank.questions.push(card);sync(t,wrappers);
  }
  function deleteCard(t,id){
    check(!t.pending,'Удаление из pending-media отложено до этапа 4','schema');
    t.bank.questions=t.bank.questions.filter(q=>q.id!==id);sync(t);
  }
  const allowed={
    createTopic:['set','unset','metadata'], updateTopic:['topicId','set','unset','metadata'],
    duplicateTopic:['topicId'],removeTopic:['topicId'],createQuestion:['topicId','set','unset','metadata'],
    updateQuestion:['questionId','set','unset','metadata'],duplicateQuestion:['questionId','topicId'],
    moveQuestion:['questionId','topicId'],removeQuestion:['questionId'],resolveProjection:['topicId','source','selections']
  };
  for(const [index,c] of commands.entries()){
    check(record(c)&&typeof c.type==='string'&&own(allowed,c.type)&&keys(c,['type','commandId',...allowed[c.type]]),'Неизвестная команда или поле');
    if(own(c,'commandId'))check(text(c.commandId,100)&&c.commandId.trim(),'Invalid command ID');
    let t,q,newEntity;
    if(c.type==='createTopic'){
      newEntity={id:newId('topic'),name:'',description:'',illustration:'',questions:[]};
      patch(newEntity,c,'topic',media);data.bank.topics.push(newEntity);metadata('topic',newEntity.id,c.metadata);
    }else if(c.type==='updateTopic'){
      t=topic(c.topicId);check(!t.pending,'Редактирование pending-media темы — этап 4','schema');
      patch(t.entity,c,'topic',media);sync(t);metadata('topic',t.id,c.metadata);dependencies.push(refs(t));
    }else if(c.type==='duplicateTopic'){
      t=topic(c.topicId);check(!t.pending,'Дублирование pending-media темы — этап 4','schema');
      newEntity=structuredClone(t.bank);newEntity.id=newId('topic');newEntity.name=('Копия: '+newEntity.name).slice(0,256);
      metadata('topic',newEntity.id,{},t.id);
      newEntity.questions.forEach(card=>{let old=card.id;card.id=newId('q');metadata('question',card.id,{},old);
        const source=t.copies.map(x=>x.topic.questions.find(w=>w.card.id===old)?.source).filter(Boolean);
        if(source.length&&!data.metadata.entities[metaKey('question',card.id)].source)metadata('question',card.id,{source:[...new Set(source)].join('\n').slice(0,2048)});
        mappings.push({index,from:old,id:card.id,kind:'question'});});
      data.bank.topics.push(newEntity);
    }else if(c.type==='removeTopic'){
      t=topic(c.topicId);const dep=refs(t);dependencies.push(dep);check(!t.pending&&!dep.uses.length&&!dep.drafts.length,'Тема используется в наборе или черновике','schema',dep);
      data.bank.topics=data.bank.topics.filter(x=>x.id!==t.id);removeMeta('topic',t.id);t.bank.questions.forEach(q=>removeMeta('question',q.id));
    }else if(c.type==='createQuestion'){
      t=topic(c.topicId);newEntity={id:newId('q'),value:100,difficulty:'easy',question:'',answer:'',image:null};
      patch(newEntity,c,'question',media);addCard(t,newEntity);metadata('question',newEntity.id,c.metadata);dependencies.push(refs(t));
    }else if(c.type==='updateQuestion'){
      ({context:t,card:q}=question(c.questionId));if(c.set&&own(c.set,'value')&&c.set.value!==q.value)usable(t,q.value,q.id);
      patch(q,c,'question',media,t.pending);sync(t);metadata('question',q.id,c.metadata);dependencies.push(refs(t));
    }else if(c.type==='duplicateQuestion'){
      ({context:t,card:q}=question(c.questionId));check(!t.pending,'Дублирование pending-media — этап 4','schema');
      const target=topic(c.topicId??t.id);
      newEntity=structuredClone(q);newEntity.id=newId('q');const wrappers=new Map();
      for(const x of t.copies){const w=x.topic.questions.find(w=>w.card.id===q.id);if(w)wrappers.set(x.draft.id,new Map([[newEntity.id,w]]));}
      addCard(target,newEntity,wrappers);metadata('question',newEntity.id,{},q.id);
      const source=t.copies.map(x=>x.topic.questions.find(w=>w.card.id===q.id)?.source).filter(Boolean);
      if(source.length&&!data.metadata.entities[metaKey('question',newEntity.id)].source)metadata('question',newEntity.id,{source:[...new Set(source)].join('\n').slice(0,2048)});
      dependencies.push(refs(target));
    }else if(c.type==='moveQuestion'){
      ({context:t,card:q}=question(c.questionId));const target=topic(c.topicId);
      if(t.id===target.id)continue;
      check(!t.pending&&!target.pending&&same(t.copies.map(c=>c.draft.id).sort(),target.copies.map(c=>c.draft.id).sort()),'Перенос между разными черновиками отложен до этапа 4','schema');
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
    if(newEntity)mappings.push({index,commandId:c.commandId??null,id:newEntity.id,kind:c.type.endsWith('Topic')?'topic':'question'});
    changes.push({type:c.type,topicId:t?.id??c.topicId??(c.type.endsWith('Topic')?newEntity?.id:null),questionId:q?.id??c.questionId??(c.type.endsWith('Question')?newEntity?.id:null)});
  }
  const after=classified(data,media), rejected=blocking(after.issues,before.issues);
  check(!rejected.length,'Рабочие данные не прошли структурную проверку','schema',{issues:rejected});
  return {data,issues:after.issues,mappings,changes,dependencies,changed:!same(input,data)};
}
module.exports={planEdits,classified,blocking,VALUES,difficulty};
