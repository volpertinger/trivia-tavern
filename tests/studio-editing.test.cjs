'use strict';
const browserCoverage = require('./browser-coverage.cjs');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {planEdits,classified}=require('../studio/services/editing.cjs');
const {openWorkspace}=require('../studio/services/workspace.cjs');
const {startStudio}=require('../studio/server.cjs');
const {matchesProjection,serializeContent}=require('../core/question-content/model.cjs');

const media={'question-bank/media/topics/cover.svg':'hash','question-bank/media/questions/clue.svg':'hash'};
const values=[100,200,300,400,500];
const makeTopic=(id)=>({id,name:'Тема '+id,description:'Описание',illustration:'media/topics/cover.svg',questions:values.map((value,i)=>({
  id:id+'-'+value,value,difficulty:i<2?'easy':i<4?'medium':'hard',question:'Вопрос '+value,answer:'Ответ',unknown:{keep:true}}))});
function fixture(){
  const topics=Array.from({length:5},(_,i)=>makeTopic('topic-'+i));
  const rounds=[{themeIds:topics.map(t=>t.id)}],final={category:'Финал',question:'Вопрос',answer:'Ответ'};
  const draft={schemaVersion:1,id:'linked',name:'Связанный',status:'playable',rounds:structuredClone(rounds),final:structuredClone(final),
    themes:topics.map(t=>({...structuredClone(t),status:'playable',questions:t.questions.map(card=>({card:structuredClone(card),source:'source',extra:'preserve'}))})),credits:[]};
  return {bank:{schemaVersion:1,topics},archive:{schemaVersion:1,questions:[]},drafts:[draft],
    setsByPack:{polnoch:{schemaVersion:1,sets:[{id:'linked',name:'Связанный',description:'',rounds,final}]}},metadata:null};
}
const apply=(data,...commands)=>planEdits(data,commands,{media});
test('empty theme can be saved, five slots and alternatives, stable IDs, no input mutation',()=>{
  const original=fixture(),before=structuredClone(original);
  const first=apply(original,{type:'createTopic',set:{name:'Новая'}});
  assert.deepEqual(original,before);
  const id=first.mappings[0].id;
  assert.ok(first.issues.some(i=>i.entityId===id&&i.category==='readiness'));
  const full=apply(first.data,{type:'updateTopic',topicId:id,set:{illustration:'media/topics/cover.svg'}},
    ...values.map(value=>({type:'createQuestion',topicId:id,set:{value,question:'Q',answer:'A'}})));
  const topic=full.data.bank.topics.find(t=>t.id===id);
  assert.deepEqual(topic.questions.map(q=>q.difficulty),['easy','easy','medium','medium','hard']);
  assert.equal(topic.questions.every(q=>q.image===null),true);
  assert.equal(full.issues.filter(i=>i.severity==='error').length,0);
  const copy=apply(full.data,{type:'duplicateTopic',topicId:id});
  const cloned=copy.data.bank.topics.at(-1);
  assert.notEqual(cloned.id,topic.id);
  assert.ok(cloned.questions.every(q=>!topic.questions.some(x=>x.id===q.id)));
  assert.deepEqual(copy.data.setsByPack,original.setsByPack);
  const moved=apply(copy.data,{type:'moveQuestion',questionId:cloned.questions[0].id,topicId:id});
  assert.ok(moved.data.bank.topics.find(t=>t.id===id).questions.some(q=>q.id===cloned.questions[0].id));
  const removed=apply(moved.data,{type:'removeTopic',topicId:cloned.id});
  assert.ok(!removed.data.bank.topics.some(t=>t.id===cloned.id));
});
test('playable projections preserve wrappers and unknown fields; operations validate dependencies',()=>{
  let d=fixture(),id='topic-0-100';
  let r=apply(d,{type:'updateQuestion',questionId:id,set:{answer:'Changed',image:null},metadata:{notes:'note'}});
  assert.equal(r.data.bank.topics[0].questions[0].unknown.keep,true);
  assert.equal(r.data.drafts[0].themes[0].questions[0].source,'source');
  assert.equal(r.data.drafts[0].themes[0].questions[0].extra,'preserve');
  assert.ok(matchesProjection(r.data.bank.topics[0],r.data.drafts[0].themes[0]));
  assert.equal(r.data.metadata.entities['question:'+id].notes,'note');
  assert.throws(()=>apply(r.data,{type:'removeQuestion',questionId:id}),{code:'schema'});
  assert.throws(()=>apply(r.data,{type:'updateQuestion',questionId:id,set:{value:200}}),{code:'schema'});
  assert.throws(()=>apply(r.data,{type:'removeTopic',topicId:'topic-0'}),{code:'schema'});
  let duplicated=apply(r.data,{type:'duplicateQuestion',questionId:id}),copyId=duplicated.mappings[0].id;
  assert.notEqual(copyId,id);
  let moved=apply(duplicated.data,{type:'moveQuestion',questionId:copyId,topicId:'topic-1'});
  assert.equal(moved.data.drafts[0].themes[1].questions.at(-1).card.id,copyId);
  assert.equal(moved.data.drafts[0].themes[1].questions.at(-1).extra,'preserve');
  let removed=apply(moved.data,{type:'removeQuestion',questionId:copyId});
  assert.equal(removed.data.bank.topics[1].questions.length,5);
  assert.ok(removed.data.bank.topics.every((t,i)=>matchesProjection(t,removed.data.drafts[0].themes[i])));
  assert.deepEqual(removed.data.setsByPack,d.setsByPack);
  assert.deepEqual(removed.data.drafts[0].credits,d.drafts[0].credits);
  let conflict=structuredClone(d);conflict.drafts[0].themes[0].questions[0].card.answer='Conflict';
  assert.throws(()=>apply(conflict,{type:'updateQuestion',questionId:id,set:{answer:'X'}}),{code:'conflict'});
  const agreed=apply(conflict,{type:'resolveProjection',topicId:'topic-0',source:'linked'});
  assert.equal(agreed.data.bank.topics[0].questions[0].answer,'Conflict');
});
test('tri-state, patch safety, no unapproved fields and structural errors',()=>{
  const d=fixture(),id='topic-0-100';
  let r=apply(d,{type:'updateQuestion',questionId:id,set:{image:null}});
  assert.equal(r.data.bank.topics[0].questions[0].image,null);
  r=apply(r.data,{type:'updateQuestion',questionId:id,unset:['image']});
  assert.equal(Object.hasOwn(r.data.bank.topics[0].questions[0],'image'),false);
  r=apply(r.data,{type:'updateQuestion',questionId:id,set:{presentation:'image',image:{src:'media/questions/clue.svg',alt:'alt'},question:''}});
  assert.equal(r.data.bank.topics[0].questions[0].image.src,'media/questions/clue.svg');
  for(const set of [{id:'new'},{difficulty:'hard'},{value:101},{image:{src:'../secret',alt:'bad'}},{special:{type:'bad'}},{answer:42}]){
    assert.throws(()=>apply(d,{type:'updateQuestion',questionId:id,set}));
  }
  assert.throws(()=>apply(d,{type:'unknown'}),{code:'bad_request'});
  assert.equal(apply(d,{type:'updateQuestion',questionId:id,set:{answer:'Ответ'}}).changed,false);
  const broken=apply(d,{type:'updateQuestion',questionId:id,set:{answer:''}});
  assert.ok(broken.issues.some(i=>i.code==='question.answer'&&i.category==='readiness'));
});
test('real Kimr Santa bank/draft preserve sources, credits and pending-media separation',async()=>{
  const root=path.resolve(__dirname,'..');
  const read=async name=>JSON.parse(await fs.readFile(path.join(root,name),'utf8'));
  const data={bank:await read('question-bank/bank.json'),drafts:[await read('question-bank/drafts/kimr-santa.json')],
    archive:await read('question-bank/additional-questions.json'),setsByPack:{polnoch:await read('games/polnoch/questions/sets.json')},metadata:null};
  const {buildIndexes}=require('../core/question-content/references.cjs');
  const manifest=Object.fromEntries([...buildIndexes(data).media.keys()].map(p=>[p,'fixture']));
  const topic=data.drafts[0].themes.find(t=>t.status==='playable'),id=topic.questions[0].card.id;
  const result=planEdits(data,[{type:'updateQuestion',questionId:id,set:{answer:'Тестовый ответ'}}],{media:manifest});
  assert.equal(result.data.bank.topics.find(t=>t.id===topic.id).questions[0].answer,'Тестовый ответ');
  assert.equal(result.data.drafts[0].themes.find(t=>t.id===topic.id).questions[0].card.answer,'Тестовый ответ');
  assert.deepEqual(result.data.drafts[0].credits,data.drafts[0].credits);
  assert.deepEqual(result.data.setsByPack,data.setsByPack);
  const pending=await read('tests/fixtures/studio-pending-themes.json'),ids=new Set(pending.map(t=>t.id));
  data.bank.topics=data.bank.topics.filter(t=>!ids.has(t.id));data.drafts[0].status='draft';
  data.drafts[0].themes=data.drafts[0].themes.map(t=>pending.find(p=>p.id===t.id)??t);
  data.setsByPack.polnoch.sets=data.setsByPack.polnoch.sets.filter(s=>s.id!==data.drafts[0].id);
  const pendingCard=pending[0].questions[0];
  const pendingMedia=Object.fromEntries([...buildIndexes(data).media.keys()].map(p=>[p,'fixture']));
  const updated=planEdits(data,[{type:'updateQuestion',questionId:pendingCard.card.id,set:{answer:'Новый ответ'}}],{media:pendingMedia});
  assert.ok(!updated.data.bank.topics.some(t=>t.id===pending[0].id));
  const wrapper=updated.data.drafts[0].themes.find(t=>t.id===pending[0].id).questions[0];
  assert.deepEqual({...wrapper,card:undefined},{...pendingCard,card:undefined});
  assert.throws(()=>planEdits(data,[{type:'updateQuestion',questionId:pendingCard.card.id,set:{image:null}}],{media:pendingMedia}),{code:'schema'});
});
async function diskFixture(t){
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'trivia-edit-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const source=path.join(temp,'install'),directory=path.join(temp,'workspace'),d=fixture();
  const docs={'question-bank/bank.json':serializeContent(d.bank),'question-bank/additional-questions.json':serializeContent(d.archive),
    'question-bank/drafts/linked.json':serializeContent(d.drafts[0]),'games/polnoch/questions/sets.json':serializeContent(d.setsByPack.polnoch),
    'question-bank/media/topics/cover.svg':'<svg xmlns="http://www.w3.org/2000/svg"></svg>'};
  for(const [name,text] of Object.entries(docs)){const file=path.join(source,name);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,text);}
  return {source,directory,docs};
}
test('command transaction, dry run, journal, retry after restart, rollback, atomic batch and stale conflict',async t=>{
  const f=await diskFixture(t),workspace=await openWorkspace(f),initial=await workspace.get();
  const requestId='af8a0000-0000-4000-8000-000000000001';
  const body={requestId,baseRevision:initial.revision.id,commands:[{type:'updateQuestion',questionId:'topic-0-100',set:{answer:'Changed'}}]};
  const preview=await workspace.preview(body);assert.equal(preview.changed,true);
  assert.equal((await workspace.get()).revision.id,initial.revision.id);
  await workspace.saveJournal({id:requestId,body});
  const reopened=await openWorkspace(f);assert.equal((await reopened.journals())[0].body.commands[0].set.answer,'Changed');
  const result=await reopened.commands(body);
  assert.notEqual(result.revision.id,initial.revision.id);
  const replay=await (await openWorkspace(f)).commands(body);
  assert.equal(replay.revision.id,result.revision.id);assert.equal(replay.replayed,true);
  const after=await workspace.get();
  assert.equal(after.data.bank.topics[0].questions[0].answer,'Changed');
  assert.equal(after.data.drafts[0].themes[0].questions[0].card.answer,'Changed');
  assert.equal(await fs.readFile(path.join(f.source,'question-bank/bank.json'),'utf8'),f.docs['question-bank/bank.json']);
  assert.equal(await fs.readFile(path.join(f.source,'games/polnoch/questions/sets.json'),'utf8'),f.docs['games/polnoch/questions/sets.json']);
  await assert.rejects(workspace.commands({baseRevision:initial.revision.id,commands:[{type:'createTopic'}]}),{code:'conflict'});
  await assert.rejects(workspace.commands({baseRevision:after.revision.id,commands:[{type:'createTopic'},{type:'removeTopic',topicId:'topic-0'}]}),{code:'schema'});
  assert.equal((await workspace.get()).revision.id,after.revision.id);
  await workspace.discardJournal(requestId);assert.equal((await workspace.journals()).length,0);
  const restored=await workspace.restore(initial.revision.id,after.revision.id);
  assert.equal((await workspace.get()).data.bank.topics[0].questions[0].answer,'Ответ');
  const noop=await workspace.commands({baseRevision:restored.id,commands:[{type:'updateQuestion',questionId:'topic-0-100',set:{answer:'Ответ'}}]});
  assert.equal(noop.revision.id,restored.id);
});
test('authenticated command routes require CSRF and preserve the stage 2 boundary',async t=>{
  const f=await diskFixture(t),studio=await startStudio({directory:f.directory,source:f.source});t.after(()=>studio.close());
  const api=studio.origin+'/studio/api/v1';
  const login=await fetch(studio.loginUrl,{redirect:'manual'});const cookie=login.headers.get('set-cookie').split(';')[0];
  const state=await (await fetch(api+'/workspace',{headers:{cookie}})).json();
  const payload={baseRevision:state.revision.id,commands:[{type:'createTopic',set:{name:'API'}}]};
  const post=(route,body,csrf=true)=>fetch(api+route,{method:'POST',headers:{cookie,origin:studio.origin,'content-type':'application/json',...(csrf?{'x-studio-csrf':state.csrf}:{})},body:JSON.stringify(body)});
  assert.equal((await post('/commands',payload,false)).status,403);
  assert.equal((await post('/commands/preview',payload)).status,200);
  assert.equal((await post('/commands',payload)).status,200);
  assert.equal((await post('/commands',{...payload,commands:[{type:'createTopic'}]})).status,409);
  assert.equal((await post('/commands',{...payload,commands:[{type:'createTopic',set:{name:'x'.repeat(140000)}}]})).status,413);
  assert.equal((await post('/apply',{})).status,400);
});

const {existsSync}=require('node:fs');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const browser=process.env.TRIVIA_BROWSER||['/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
async function waitUntil(check,label,timeout=15000){
  const end=Date.now()+timeout;while(Date.now()<end){if(await check())return;await delay(50);}assert.fail('Timed out: '+label);
}
test('Chromium editor creates full topic, previews, edits, duplicates, removes and recovers a draft',{skip:!browser&&!process.env.CI&&'Chromium required',timeout:60000},async t=>{
  assert.ok(browser);
  const f=await diskFixture(t),workspace=await openWorkspace(f),studio=await startStudio({workspace});t.after(()=>studio.close());
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'trivia-editor-browser-'));
  const chrome=spawn(browser,['--headless','--no-sandbox','--disable-gpu','--disable-background-networking','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
  const exited=once(chrome,'close');let socket, coveragePage;
  t.after(async()=>{try{if(coveragePage)await browserCoverage.flush(coveragePage);}finally{socket?.close();chrome.kill();await exited;await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});}});
  let port;await waitUntil(async()=>{try{port=(await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0].trim();return port;}catch(e){if(e.code==='ENOENT')return false;throw e;}},'DevTools');
  const tabs=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  socket=new WebSocket(tabs.find(x=>x.type==='page').webSocketDebuggerUrl);await once(socket,'open');
  let seq=0;const pending=new Map();
  socket.addEventListener('message',event=>{const msg=JSON.parse(event.data),p=pending.get(msg.id);if(p){pending.delete(msg.id);msg.error?p.reject(new Error(msg.error.message)):p.resolve(msg.result);}});
  const call=(method,params={})=>new Promise((resolve,reject)=>{pending.set(++seq,{resolve,reject});socket.send(JSON.stringify({id:seq,method,params}));});
  const evalJS=async expression=>{const r=await call('Runtime.evaluate',{expression,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.text);return r.result.value;};
  const wait=(expression,label)=>waitUntil(()=>evalJS(expression),label);
  const click=async selector=>{await wait('Boolean(!document.querySelector("main[aria-busy=true]")&&document.querySelector('+JSON.stringify(selector)+')&&!document.querySelector('+JSON.stringify(selector)+').disabled)',selector);await evalJS('document.querySelector('+JSON.stringify(selector)+').click()');};
  const fill=async(selector,value)=>evalJS('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');e.value='+JSON.stringify(String(value))+';e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));})()');
  const saved=()=>wait('!document.querySelector("#editor-save")&&document.querySelector("#notice").textContent.includes("Сохранено")','saved');
  coveragePage={call};await browserCoverage.start(coveragePage);
  await call('Page.navigate',{url:studio.loginUrl});
  await wait('document.querySelector(".stats")!==null','overview');
  await click('[data-view=topics]');await click('#new-topic');await fill('#edit-name','Новая тема');await fill('#edit-illustration','media/topics/cover.svg');
  await click('#editor-save');await saved();
  let state=await workspace.get(),newTopic=state.data.bank.topics.find(t=>t.name==='Новая тема');assert.ok(newTopic);
  assert.equal(newTopic.questions.length,0);
  for(const value of values){
    await click('#new-question');await fill('#edit-value',value);await fill('#edit-question','Вопрос '+value);await fill('#edit-answer','Ответ '+value);
    if(value===100){
      assert.equal(await evalJS('document.querySelector("#editor-preview").textContent.includes("Ответ 100")'),false);
      await click('#preview-answer');assert.equal(await evalJS('document.querySelector("#editor-preview").textContent.includes("Ответ 100")'),true);
      await click('#preview-clue');assert.equal(await evalJS('document.querySelector("#editor-preview").textContent.includes("Ответ 100")'),false);
    }
    await click('#editor-save');await saved();
  }
  state=await workspace.get();newTopic=state.data.bank.topics.find(t=>t.id===newTopic.id);assert.equal(newTopic.questions.length,5);
  assert.ok(await evalJS('document.querySelector("#card-detail").textContent.includes("5 из 5")'));
  for(const [width,height] of [[1280,720],[1024,768]]){
    await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    assert.ok(await evalJS('document.documentElement.scrollWidth<=innerWidth+1'));
  }
  await evalJS('window.confirm=()=>true');
  await click('#duplicate-topic');await wait('document.querySelector("#card-detail").textContent.includes("Копия: Новая тема")','copied topic');
  const copyId=(await workspace.get()).data.bank.topics.find(t=>t.name==='Копия: Новая тема').id;
  await click('[data-entity="'+newTopic.id+'"]');await click('#duplicate-question');
  await wait('document.querySelector("#card-detail").textContent.includes("Ответ 100")','duplicated card');
  await waitUntil(async()=> (await workspace.get()).data.bank.topics.find(t=>t.id===newTopic.id).questions.length===6,'copy saved');
  const duplicateId=(await workspace.get()).data.bank.topics.find(t=>t.id===newTopic.id).questions.at(-1).id;
  await click('[data-entity="'+duplicateId+'"]');await click('#move-question');await fill('#edit-target',copyId);
  await evalJS('Array.from(document.querySelectorAll("#card-detail button")).find(b=>b.textContent==="Переместить").click()');
  await waitUntil(async()=> (await workspace.get()).data.bank.topics.find(t=>t.id===copyId).questions.some(q=>q.id===duplicateId),'moved');
  await wait('!document.querySelector("main[aria-busy=true]")&&document.querySelector("#card-detail").textContent.includes("Копия: Новая тема")','copy selected');
  await click('[data-entity="'+duplicateId+'"]');await click('#remove-question');
  await waitUntil(async()=> !(await workspace.get()).data.bank.topics.find(t=>t.id===copyId).questions.some(q=>q.id===duplicateId),'removed card');
  await wait('!document.querySelector("main[aria-busy=true]")&&document.querySelector("#card-detail").textContent.includes("Копия: Новая тема")','removed card UI');
  await click('#remove-topic');await wait('!document.querySelector("#card-detail").textContent.includes("Копия: Новая тема")','removed copy');
  await click('[data-entity="topic-0"]');assert.equal(await evalJS('document.querySelector("#remove-topic").disabled'),true);
  await click('[data-entity="topic-0-100"]');await click('#edit-question');await fill('#edit-answer','Новый ответ');
  await wait('document.querySelector("#editor-status").textContent.includes("Автосохранён")','journal');
  assert.ok((await workspace.journals()).length);
  // Reload with an autosaved form: the JS beforeunload dialog is accepted.
  await call('Page.enable');socket.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.method==='Page.javascriptDialogOpening')call('Page.handleJavaScriptDialog',{accept:true});});
  await browserCoverage.flush(coveragePage);await call('Page.reload');await wait('document.querySelector("#recovery-journals")!==null','recovery list');
  await evalJS('Array.from(document.querySelectorAll("#recovery-journals button")).find(b=>b.textContent==="Восстановить форму").click()');
  await wait('document.querySelector("#edit-answer")?.value==="Новый ответ"','restored text');
  await click('#editor-save');await saved();
  state=await workspace.get();assert.equal(state.data.bank.topics[0].questions[0].answer,'Новый ответ');
  assert.equal(state.data.drafts[0].themes[0].questions[0].card.answer,'Новый ответ');
});
