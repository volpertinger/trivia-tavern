'use strict';
let selectedSet=null;
function setBuilderView(){
  const root=panel('Наборы и проверка');
  const list=node('div',null,'list'),detail=node('article',null,'details'),grid=node('div',null,'entity-grid');grid.append(list,detail);root.append(grid);
  const all=sets().sort((a,b)=>a.set.name.localeCompare(b.set.name,'ru'));
  const packs=Object.keys(state.data.setsByPack);
  const packSelect=editorControl(list,'set-pack','Игровой пакет',packs[0],{choices:packs.map(p=>[p,p])});
  list.append(button('+ Набор',async()=>{if(await guardEditor())openSetForm(detail,packSelect.value,null);}));
  const availableDrafts=state.data.drafts.filter(d=>!all.some(x=>x.set.id===d.id));
  if(availableDrafts.length){const draft=editorControl(list,'set-draft','Из черновика',availableDrafts[0].id,{choices:availableDrafts.map(d=>[d.id,d.name])});
    list.append(button('Создать из черновика',async()=>{if(await guardEditor())openSetForm(detail,packSelect.value,null,availableDrafts.find(d=>d.id===draft.value));}));}
  for(const {pack,set} of all){
    const b=button(set.name+' · '+(set.status==='draft'?'Черновой · неигровой':'Готов'),async()=>{if(await guardEditor()){selectedSet=pack+':'+set.id;show(pack,set);}},{selected:selectedSet===pack+':'+set.id});list.append(b);
  }
  function show(pack,set){
    detail.replaceChildren(node('h3',set.name),node('p',set.description),node('span',set.status==='draft'?'Черновик · неигровой':'Готовый набор · локальная ревизия','badge'));
    detail.append(append(node('div',null,'actions'),button('Изменить',async()=>{if(await guardEditor())openSetForm(detail,pack,set);}),
      button('Копия',()=>runEditorCommand({type:'duplicateSet',pack,setId:set.id},{confirm:true,follow:false})),
      button('Удалить набор',()=>runEditorCommand({type:'removeSet',pack,setId:set.id},{confirm:true,follow:false}))));
    roundsView(detail,set.rounds);finalView(detail,set.final);
    const issues=setIssues(set);for(const issue of issues)detail.append(node('p',issue.message,'issue '+issue.severity));
    detail.append(node('p','Изменения не применяются к игре.','muted'));
  }
  const selected=all.find(x=>x.pack+':'+x.set.id===selectedSet)??all[0];if(selected){selectedSet=selected.pack+':'+selected.set.id;show(selected.pack,selected.set);}
  if(state.setDiff?.length)detailJson(root,'Изменения наборов относительно поставляемой версии',state.setDiff);
}
function setIssues(set){
  const ids=new Set((set.rounds??[]).flatMap(r=>r.themeIds));
  const cards=new Set(state.data.bank.topics.filter(t=>ids.has(t.id)).flatMap(t=>t.questions.map(q=>q.id)));
  return state.issues.filter(i=>i.entityId===set.id||ids.has(i.entityId)||cards.has(i.entityId));
}
function openSetForm(root,pack,set,draft=null,recovered=null){
  root.replaceChildren(node('h3',set?'Редактировать набор':'Новый набор'));
  const initial=recovered?.body.commands[0].set??set??draft??{name:'',description:'',rounds:[],final:null};
  const name=editorControl(root,'set-name','Название (до 40 символов)',initial.name,{max:40});
  const description=editorControl(root,'set-description','Описание',initial.description??'',{long:true,max:4000});
  const rounds=structuredClone(initial.rounds??[]),roundList=node('div');root.append(roundList);
  const bank=state.data.bank.topics;
  function draw(){
    roundList.replaceChildren();
    rounds.forEach((round,i)=>{
      const section=node('section',null,'entity');section.append(node('h3','Раунд '+(i+1)));
      function move(delta){[rounds[i],rounds[i+delta]]=[rounds[i+delta],rounds[i]];draw();dirty();}
      section.append(append(node('div',null,'actions'),button('↑',()=>move(-1),{disabled:i===0}),button('↓',()=>move(1),{disabled:i===rounds.length-1}),button('Удалить раунд',()=>{rounds.splice(i,1);draw();dirty();})));
      for(let slot=0;slot<5;slot++){
        const current=round.themeIds[slot]??'';
        const choices=[['','— Выбрать тему —'],...bank.map(t=>[t.id,t.name+' · '+t.id])];
        if(current&&!bank.some(t=>t.id===current))choices.push([current,'Недоступна: '+current]);
        const sel=editorControl(section,'round-'+i+'-'+slot,'Тема '+(slot+1),current,{choices});
        sel.addEventListener('change',()=>{if(sel.value&&round.themeIds.includes(sel.value)&&sel.value!==current){sel.value=current;status('Тема уже входит в раунд',true);return;}const arr=round.themeIds.slice();arr[slot]=sel.value;round.themeIds=arr.filter(Boolean);draw();dirty();});
        if(current){section.append(append(node('div',null,'actions'),button('Выше',()=>{[round.themeIds[slot],round.themeIds[slot-1]]=[round.themeIds[slot-1],round.themeIds[slot]];draw();dirty();},{disabled:slot===0}),button('Ниже',()=>{[round.themeIds[slot],round.themeIds[slot+1]]=[round.themeIds[slot+1],round.themeIds[slot]];draw();dirty();},{disabled:slot>=round.themeIds.length-1})));}
      }
      const board=node('div',null,'entity');board.append(node('h4','Предпросмотр сетки'));for(const id of round.themeIds){const topic=bank.find(t=>t.id===id);board.append(node('p',(topic?.name??id)+' · '+[100,200,300,400,500].map(v=>topic?.questions.some(q=>q.value===v)?String(v):'—').join(' | ')));}section.append(board);roundList.append(section);
    });
    roundList.append(button('+ Раунд',()=>{rounds.push({themeIds:[]});draw();dirty();},{disabled:rounds.length>=5}));
  }
  const cat=editorControl(root,'final-category','Тема финала',initial.final?.category??'',{max:256}),q=editorControl(root,'final-question','Финальный вопрос',initial.final?.question??'',{long:true}),a=editorControl(root,'final-answer','Ответ финала',initial.final?.answer??'',{long:true});
  const message=node('p','Не изменено','muted');message.id='editor-status';
  const check=node('section',null,'entity');root.append(check);
  const save=button('Сохранить черновик',()=>{mode='draft';saveEdit();});save.id='editor-save';
  const publish=button('Подтвердить готовность',()=>{mode='playable';saveEdit();});
  let mode='draft';
  function build(){return {type:mode==='playable'?'promoteSet':'upsertSet',pack,...(set?{setId:set.id}:draft?{draftId:draft.id}:{}),...(mode==='draft'?{mode:'draft'}:{}),set:{name:name.value,description:description.value,rounds:structuredClone(rounds),final:{category:cat.value,question:q.value,answer:a.value,...Object.fromEntries(['image','answerImage'].filter(k=>initial.final?.[k]).map(k=>[k,structuredClone(initial.final[k])]))}}};}
  const edit={id:recovered?.id??newRequestId(),baseRevision:recovered?.body.baseRevision??state.revision.id,build,message,save,dirty:!set,saving:false};activeEdit=edit;
  function dirty(){mode='draft';scheduleJournal(edit);}
  for(const control of [name,description,cat,q,a])control.addEventListener('input',dirty);
  root.append(append(node('div',null,'actions'),save,publish,button('Проверить готовность',async()=>{mode='playable';check.replaceChildren();try{const result=await postEditor('/commands/preview',commandBody(edit));check.append(node('p','Проверка пройдена'));for(const issue of result.issues.filter(i=>i.severity==='warning'))check.append(node('p',issue.message,'muted'));detailJson(check,'Изменения',result.setDiff);}catch(e){check.append(node('p',editorError(e),'error'));}finally{mode='draft';}}),button('Отмена',async()=>{if(await discardEdit())setBuilderView();})),message);
  draw();
}
