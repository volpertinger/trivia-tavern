'use strict';
const {record,validId,matchesProjection}=require('../../core/question-content/model.cjs');
const {isDeepStrictEqual:same}=require('node:util');
const {mediaPath}=require('../../core/question-content/references.cjs');
const fail=(message,code='schema',details)=>{throw Object.assign(new Error(message),{code,details});};
const text=(v,max)=>typeof v==='string'&&v.length<=max;
const own=(a,k)=>Object.hasOwn(a,k);
const {validSetName}=require('../../core/question-content/validate.cjs');
function checkSetShape(set){
  if(!validSetName(set.name))fail('Название набора должно занимать одну строку до 40 символов без лишних пробелов','bad_request');
  if(!text(set.description,4000)||!Array.isArray(set.rounds)||set.rounds.length>5)fail('Invalid set name, description or round count','bad_request');
  for(const r of set.rounds)if(!record(r)||!Array.isArray(r.themeIds)||r.themeIds.length>5||r.themeIds.some(id=>!validId(id))||new Set(r.themeIds).size!==r.themeIds.length)fail('Each round permits five distinct topic IDs','bad_request');
  if(set.final!==null&&(!record(set.final)||!['category','question','answer'].every(k=>text(set.final[k],16000))||Object.keys(set.final).some(k=>!['category','question','answer','image','answerImage'].includes(k))||['image','answerImage'].some(k=>set.final[k]!==undefined&&(!record(set.final[k])||!mediaPath(set.final[k].src,{kind:k==='image'?'finalImage':'answerImage'})||!text(set.final[k].alt,1000)||!set.final[k].alt.trim()))))fail('Invalid final','bad_request');
}
function setDiff(before,after){
  const result=[];for(const pack of new Set([...Object.keys(before),...Object.keys(after)])){
    const a=new Map((before[pack]?.sets??[]).map(s=>[s.id,s])),b=new Map((after[pack]?.sets??[]).map(s=>[s.id,s]));
    for(const id of new Set([...a.keys(),...b.keys()]))if(!same(a.get(id),b.get(id)))result.push({pack,id,kind:!a.has(id)?'added':!b.has(id)?'removed':'changed',before:a.get(id)??null,after:b.get(id)??null});
  }return result;
}
function editSet(data,c,{newId,classified,media}){
  if(!validId(c.pack)||!own(data.setsByPack,c.pack))fail('Game pack not found','not_found');
  const list=data.setsByPack[c.pack].sets;
  let prior=c.setId?list.find(s=>s.id===c.setId):null;
  if(c.setId&&!prior)fail('Set not found','not_found');
  if(c.type==='removeSet'){
    if(!prior)fail('Set not found','not_found');
    // Linked source draft remains intact; detachment is explicit and does not delete content.
    data.setsByPack[c.pack].sets=list.filter(s=>s.id!==prior.id);return {id:prior.id};
  }
  if(c.type==='duplicateSet'){
    if(!prior)fail('Set not found','not_found');const copy=structuredClone(prior);copy.id=newId('set');copy.name=('Copy: '+copy.name).slice(0,40).replace(/[\ud800-\udbff]$/, '').trimEnd();copy.status='draft';
    if(list.some(s=>s.name===copy.name))copy.name=copy.name.slice(0,31).replace(/[\ud800-\udbff]$/, '').trimEnd()+' '+copy.id.slice(-8);
    list.push(copy);return {id:copy.id,created:true};
  }
  if(c.mode!==undefined&&c.mode!=='draft')fail('Invalid mode','bad_request');
  const patch=c.set??{};
  if(!record(patch)||Object.keys(patch).some(k=>!['name','description','rounds','final'].includes(k)))fail('Unknown set field','bad_request');
  const source=c.draftId?data.drafts.find(d=>d.id===c.draftId):null;
  if(c.draftId&&(!source||prior||data.setsByPack[c.pack].sets.some(s=>s.id===source.id)))fail('Draft cannot be linked','schema');
  const next={...(prior??{id:source?.id??newId('set'),name:source?.name??'',description:'',rounds:structuredClone(source?.rounds??[]),final:source?.final?{category:source.final.category,question:source.final.question,answer:source.final.answer,...Object.fromEntries(['image','answerImage'].filter(k=>source.final[k]).map(k=>[k,structuredClone(source.final[k])]))}:null}),...structuredClone(patch)};
  for(const k of ['image','answerImage']){
    const inherited=prior?.final?.[k]??source?.final?.[k];
    if(next.final&&inherited&&next.final[k]===undefined)next.final[k]=structuredClone(inherited);
  }
  checkSetShape(next);
  if(list.some(s=>s.id!==next.id&&s.name.trim().toLocaleLowerCase()===next.name.trim().toLocaleLowerCase()))fail('Set name already exists','schema');
  const bank=new Map(data.bank.topics.map(t=>[t.id,t]));
  const ids=[...new Set(next.rounds.flatMap(r=>r.themeIds))];
  for(const id of ids)if(!bank.has(id))fail('Missing or pending topic: '+id,'schema');
  // Explicit promotion only. Saving edits to an already playable set preserves readiness.
  const publish=c.type==='promoteSet'||(prior&&prior.status!=='draft'&&c.mode!=='draft');
  next.status=publish?'playable':'draft';
  if(prior&&prior.status===undefined&&publish)delete next.status;
  const linked=data.drafts.find(d=>d.id===next.id);
  if(linked){
    if(!source&&data.setsByPack[c.pack].sets.every(s=>s.id!==next.id))fail('Draft ID collision','schema');
    linked.name=next.name;linked.rounds=structuredClone(next.rounds);linked.final=next.final?{...(linked.final??{}),...structuredClone(next.final)}:null;linked.status=publish?'playable':'draft';
    for(const id of ids){const old=linked.themes.find(t=>t.id===id),topic=bank.get(id);if(old&&!matchesProjection(topic,old))fail('Linked projection conflict: '+id,'conflict');if(!old)linked.themes.push({...structuredClone(topic),status:'playable',questions:topic.questions.map(card=>({card:structuredClone(card)}))});}
  }
  if(prior)list[list.indexOf(prior)]=next;else list.push(next);
  if(publish){
    const issues=classified(data,media).issues.filter(i=>i.severity==='error'&&(i.entityId===next.id||ids.includes(i.entityId)||ids.some(id=>bank.get(id).questions.some(q=>q.id===i.entityId))));
    if(issues.length)fail('Set not ready','schema',{issues});
  }
  return {id:next.id,created:!prior};
}
module.exports={editSet,setDiff};
