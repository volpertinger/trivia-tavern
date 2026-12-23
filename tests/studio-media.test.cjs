'use strict';
const browserCoverage = require('./browser-coverage.cjs');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {inspectImage,MAX_MEDIA}=require('../studio/services/media.cjs');
const {openWorkspace}=require('../studio/services/workspace.cjs');
const {startStudio}=require('../studio/server.cjs');
const {planEdits}=require('../studio/services/editing.cjs');
const {matchesProjection,serializeContent}=require('../core/question-content/model.cjs');
const {compileFunction}=require('node:vm');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWL6z8DwHwAAAP//A3ONEwAAAAZJREFUAwAFCgIByRpMngAAAABJRU5ErkJggg==','base64');
const cover='<svg xmlns="http://www.w3.org/2000/svg"></svg>';
const vals=[100,200,300,400,500];
const card=(id,value)=>({id,value,difficulty:value<=200?'easy':value<=400?'medium':'hard',question:'Вопрос '+value,answer:'Ответ'});
const topic=(id)=>({id,name:id,description:'Описание',illustration:'media/topics/cover.svg',questions:vals.map(v=>card(id+'-'+v,v))});
const media={'question-bank/media/topics/cover.svg':'hash','question-bank/media/questions/picture.png':'hash'};
const credit={origin:'third-party',author:'Автор',source:'Источник',license:'CC BY 4.0',licenseUrl:'https://creativecommons.org/licenses/by/4.0/',changes:'Без изменений'};
function fixture(){
  const topics=Array.from({length:5},(_,i)=>topic('topic-'+i));
  const rounds=[{themeIds:topics.map(t=>t.id)}],final={category:'Финал',question:'Вопрос',answer:'Ответ'};
  const linked={schemaVersion:1,id:'linked',name:'Связанный',status:'playable',rounds:structuredClone(rounds),final:structuredClone(final),themes:topics.map(t=>({...structuredClone(t),status:'playable',questions:t.questions.map(q=>({card:structuredClone(q),source:'legacy',extra:'keep'}))})),credits:[]};
  const pending=topic('pending-topic');
  const draft={schemaVersion:1,id:'draft-test',name:'Незавершённый',status:'draft',rounds:[],themes:[{...pending,status:'pending-media',questions:pending.questions.map((q,i)=>({card:{...q,...(i===0?{presentation:'image',question:''}:{})},source:'source',...(i===0?{pendingClue:'Фото',pendingAnswer:'Ответное фото'}:{})}))}],final:null,credits:[]};
  return {bank:{schemaVersion:1,topics},archive:{schemaVersion:1,questions:[{id:'archive-1',sourcePack:'polnoch',type:'number',question:'Сколько?',answer:1,explanation:'Один'}]},drafts:[linked,draft],setsByPack:{polnoch:{schemaVersion:1,sets:[{id:'linked',name:'Связанный',description:'',rounds,final}]}},metadata:null};
}
const apply=(data,...commands)=>planEdits(data,commands,{media});

test('validates raster signatures, dimensions and bounded bytes, rejects spoofed HTML/SVG, truncated and oversized images',async()=>{
  assert.deepEqual(inspectImage(png,'image/png'),{mime:'image/png',extension:'.png',width:1,height:1,size:png.length});
  for(const [bytes,mime] of [[png,'image/jpeg'],[Buffer.from('<svg/>'),'image/svg+xml'],[Buffer.from('<html>'),'image/png'],[png.subarray(0,35),'image/png'],[Buffer.concat([png,Buffer.from('<html>')]),'image/png']])assert.throws(()=>inspectImage(bytes,mime));
  const huge=Buffer.from(png);huge.writeUInt32BE(50000,16);huge.writeUInt32BE(50000,20);assert.throws(()=>inspectImage(huge,'image/png'),{code:'size_limit'});
  assert.throws(()=>inspectImage(Buffer.alloc(MAX_MEDIA+1),'image/png'),{code:'size_limit'});
  // Real 2×3 red raster fixtures encoded by Chromium canvas, independent of installed media.
  const jpeg=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAADAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABwn/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdAAYqm//Z','base64');
  const webp=Buffer.from('UklGRh4CAABXRUJQVlA4WAoAAAAgAAAAAQAAAgAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDggMAAAANABAJ0BKgIAAwABQCYloAJ0ugH4AAOwAP7y63/82BXNc+/3/9Lg/S4P0uD/0pAAAA==','base64');
  assert.ok(inspectImage(jpeg,'image/jpeg').width>0);
  assert.ok(inspectImage(webp,'image/webp').height>0);
});
test('draft creation and explicit pending resolution; promote only ready topic, no scenario mutation',()=>{
  const data=fixture(),original=structuredClone(data);
  assert.throws(()=>apply(data,{type:'promoteTopic',topicId:'pending-topic'}),{code:'schema'});
  assert.throws(()=>apply(data,{type:'resolvePending',questionId:'pending-topic-100',role:'clue'}),{code:'schema'});
  let result=apply(data,{type:'attachMedia',entityId:'pending-topic-100',role:'clue',path:'question-bank/media/questions/picture.png',alt:'Деталь',credit});
  assert.ok(!result.data.bank.topics.some(t=>t.id==='pending-topic'));
  let wrapper=result.data.drafts[1].themes[0].questions[0];assert.equal(wrapper.pendingClue,undefined);assert.ok(wrapper.pendingAnswer);
  assert.equal(wrapper.source,'source');
  result=apply(result.data,{type:'attachMedia',entityId:'pending-topic-100',role:'answer',path:'question-bank/media/questions/picture.png',alt:'Ответ'});
  assert.ok(!result.data.bank.topics.some(t=>t.id==='pending-topic'));
  result=apply(result.data,{type:'promoteTopic',topicId:'pending-topic'});
  assert.ok(matchesProjection(result.data.bank.topics.at(-1),result.data.drafts[1].themes[0]));
  assert.equal(result.data.drafts[1].status,'draft');
  assert.deepEqual(result.data.setsByPack,original.setsByPack);
  assert.deepEqual(data,original);
  let created=apply(data,{type:'createDraft',name:'Новый'});
  const id=created.mappings[0].id;
  created=apply(created.data,{type:'createPendingTopic',draftId:id,set:{name:'Тема'}});
  const pendingId=created.mappings[0].id;
  created=apply(created.data,{type:'createQuestion',topicId:pendingId,set:{value:100,question:'Текст',answer:'Ответ'}});
  assert.ok(!created.data.bank.topics.some(t=>t.id===pendingId));assert.equal(created.data.drafts.at(-1).themes[0].questions.length,1);
  assert.throws(()=>apply(created.data,{type:'promoteTopic',topicId:pendingId}),{code:'schema'});
});
test('existing image replacement synchronizes linked wrapper and archive stays separate',()=>{
  const data=fixture();
  let result=apply(data,{type:'attachMedia',entityId:'topic-0-100',role:'clue',path:'question-bank/media/questions/picture.png',alt:'Фото',credit});
  assert.equal(result.data.bank.topics[0].questions[0].image.src,'media/questions/picture.png');
  assert.ok(matchesProjection(result.data.bank.topics[0],result.data.drafts[0].themes[0]));
  assert.equal(result.data.drafts[0].themes[0].questions[0].extra,'keep');
  assert.deepEqual(result.data.metadata.mediaCredits['question-bank/media/questions/picture.png'],credit);
  assert.throws(()=>planEdits(result.data,[{type:'removeMedia',path:'question-bank/media/questions/picture.png'}],{media}),{code:'schema'});
  result=apply(result.data,{type:'createArchive',set:{sourcePack:'polnoch',type:'list',question:'Назовите',answer:['А','Б'],explanation:''}});
  const id=result.mappings[0].id;
  result=apply(result.data,{type:'attachMedia',entityId:id,role:'archive',path:'question-bank/media/questions/picture.png',alt:'Архив'});
  assert.equal(result.data.archive.questions.at(-1).image.src,'media/questions/picture.png');
  assert.ok(!result.data.bank.topics.some(t=>t.questions.some(q=>q.id===id)));
  assert.throws(()=>apply(result.data,{type:'updateArchive',archiveId:id,set:{answer:['А',' А ']}}),{code:'schema'});
  result=apply(result.data,{type:'updateArchive',archiveId:id,set:{type:'number',answer:42,explanation:'Расчёт'}});
  assert.equal(result.data.archive.questions.at(-1).answer,42);
});
test('historical Kimr pending topic cannot enter the bank until every actual pending field is resolved',async()=>{
  const repo=path.resolve(__dirname,'..'),read=async name=>JSON.parse(await fs.readFile(path.join(repo,name),'utf8'));
  const data={bank:await read('question-bank/bank.json'),drafts:[await read('question-bank/drafts/kimr-santa.json')],archive:await read('question-bank/additional-questions.json'),setsByPack:{polnoch:await read('games/polnoch/questions/sets.json')},metadata:null};
  const pending=await read('tests/fixtures/studio-pending-themes.json'),ids=new Set(pending.map(t=>t.id));
  data.bank.topics=data.bank.topics.filter(t=>!ids.has(t.id));data.drafts[0].status='draft';data.drafts[0].themes=data.drafts[0].themes.map(t=>pending.find(p=>p.id===t.id)??t);
  data.setsByPack.polnoch.sets=data.setsByPack.polnoch.sets.filter(s=>s.id!==data.drafts[0].id);
  const {buildIndexes}=require('../core/question-content/references.cjs');
  const manifest=Object.fromEntries([...buildIndexes(data).media.keys()].map(p=>[p,'hash']));
  manifest['question-bank/media/questions/picture.png']='hash';
  const selected=pending[0];assert.throws(()=>planEdits(data,[{type:'promoteTopic',topicId:selected.id}],{media:manifest}),{code:'schema'});
  const commands=selected.questions.flatMap(w=>[['pendingClue','clue'],['pendingAnswer','answer']].filter(([field])=>Object.hasOwn(w,field)).map(([,role])=>({type:'attachMedia',entityId:w.card.id,role,path:'question-bank/media/questions/picture.png',alt:'Тестовое медиа'})));
  const attached=planEdits(data,commands,{media:manifest});
  assert.ok(!attached.data.bank.topics.some(t=>t.id===selected.id));
  const promoted=planEdits(attached.data,[{type:'promoteTopic',topicId:selected.id}],{media:attached.media});
  assert.ok(promoted.data.bank.topics.some(t=>t.id===selected.id));
  assert.ok(promoted.data.drafts[0].themes.filter(t=>t.status==='pending-media').length===pending.length-1);
  assert.deepEqual(promoted.data.drafts[0].credits,data.drafts[0].credits);
});
async function diskFixture(t){
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'trivia-media-'));t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const source=path.join(temp,'install'),directory=path.join(temp,'workspace'),d=fixture();
  const docs={'question-bank/bank.json':serializeContent(d.bank),'question-bank/additional-questions.json':serializeContent(d.archive),
    'question-bank/drafts/linked.json':serializeContent(d.drafts[0]),'question-bank/drafts/draft-test.json':serializeContent(d.drafts[1]),'games/polnoch/questions/sets.json':serializeContent(d.setsByPack.polnoch),
    'question-bank/media/topics/cover.svg':cover};
  for(const [name,content] of Object.entries(docs)){const file=path.join(source,name);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,content);}
  return {source,directory,docs};
}
test('staging upload is not in manifest until transactional attach; safe paths, rollback and immutable history',async t=>{
  const f=await diskFixture(t),store=await openWorkspace(f),first=await store.get();
  const uploaded=await store.stageUpload(png,'image/png','question',first.revision.id);
  assert.equal((await store.get()).media[uploaded.path],undefined);
  assert.deepEqual((await store.stagedMedia(uploaded.id)).bytes,png);
  const reopen=await openWorkspace(f);
  assert.equal((await reopen.uploads())[0].id,uploaded.id);
  await assert.rejects(store.commands({baseRevision:first.revision.id,commands:[{type:'attachMedia',entityId:'topic-0',role:'cover',uploadId:uploaded.id,alt:'x'}]}),{code:'schema'});
  assert.equal((await store.uploads()).length,1);
  const requestId='af8a0000-0000-4000-8000-000000000002';
  const body={baseRevision:first.revision.id,requestId,commands:[{type:'attachMedia',entityId:'topic-0-100',role:'answer',uploadId:uploaded.id,alt:'Ответ',credit}]};
  const before=await store.preview(body);assert.equal(before.changed,true);
  assert.equal((await store.get()).media[uploaded.path],undefined);
  const result=await store.commands(body);assert.equal((await store.uploads()).length,0);
  assert.equal((await store.commands(body)).replayed,true);
  const state=await store.get();assert.equal(state.media[uploaded.path],uploaded.hash);
  assert.deepEqual((await store.media(uploaded.hash)).bytes,png);
  assert.equal(state.data.bank.topics[0].questions[0].answerImage.src,uploaded.path.slice(14));
  assert.equal(state.data.drafts.find(d=>d.id==='linked').themes[0].questions[0].card.answerImage.src,uploaded.path.slice(14));
  // Persist a newly created draft and archive changes, not just bank.
  const newer=await store.commands({baseRevision:result.revision.id,commands:[{type:'createDraft',name:'Проверка'},{type:'updateArchive',archiveId:'archive-1',set:{answer:2,explanation:'Два'}}]});
  const again=await openWorkspace(f);
  assert.ok((await again.get()).data.drafts.some(d=>d.name==='Проверка'));
  assert.equal((await again.get()).data.archive.questions[0].answer,2);
  assert.equal(await fs.readFile(path.join(f.source,'question-bank/bank.json'),'utf8'),f.docs['question-bank/bank.json']);
  const restored=await store.restore(first.revision.id,newer.revision.id);
  assert.equal((await store.get()).media[uploaded.path],undefined);
  await assert.rejects(store.media(uploaded.hash),{code:'not_found'});
  await store.restore(result.revision.id,restored.id);
  assert.deepEqual((await store.media(uploaded.hash)).bytes,png);
  await assert.rejects(store.stagedMedia('../outside'),{code:'bad_request'});
});
test('upload directory symlink or junction cannot redirect staging writes',async t=>{
  const f=await diskFixture(t),store=await openWorkspace(f),state=await store.get();
  const outside=path.join(path.dirname(f.directory),'outside');await fs.mkdir(outside);
  await fs.rename(path.join(f.directory,'uploads'),path.join(f.directory,'uploads-original'));
  await fs.symlink(outside,path.join(f.directory,'uploads'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(store.stageUpload(png,'image/png','question',state.revision.id),{code:'unsafe_path'});
  assert.deepEqual(await fs.readdir(outside),[]);
});
test('authenticated raw stream upload and media staging endpoints are isolated',async t=>{
  const f=await diskFixture(t),studio=await startStudio({directory:f.directory,source:f.source});t.after(()=>studio.close());
  const api=studio.origin+'/studio/api/v1';
  const login=await fetch(studio.loginUrl,{redirect:'manual'}),cookie=login.headers.get('set-cookie').split(';')[0];
  const state=await (await fetch(api+'/workspace',{headers:{cookie}})).json();
  const headers={cookie,origin:studio.origin,'content-type':'image/png','x-studio-csrf':state.csrf,'x-studio-media-kind':'question','x-studio-revision':state.revision.id};
  const post=(body,extra={})=>fetch(api+'/media',{method:'POST',headers:{...headers,...extra},body});
  assert.equal((await post(png,{'x-studio-csrf':'wrong'})).status,403);
  assert.equal((await post(Buffer.from('<svg/>'),{'content-type':'image/svg+xml'})).status,415);
  assert.equal((await post(Buffer.from('<html>'))).status,422);
  assert.equal((await post(Buffer.alloc(MAX_MEDIA+1))).status,413);
  const response=await post(png);assert.equal(response.status,201);
  const info=await response.json();
  assert.equal((await fetch(api+'/uploads/'+info.id)).status,401);
  assert.equal((await fetch(api+'/media/'+info.hash,{headers:{cookie}})).status,404);
  const staged=await fetch(api+'/uploads/'+info.id,{headers:{cookie}});assert.equal(staged.status,200);
  assert.deepEqual(Buffer.from(await staged.arrayBuffer()),png);
});
test('game resolver handles a shared image on a text card without changing legacy paths or revealing answer early',async()=>{
  const src=await fs.readFile(path.resolve(__dirname,'../core/app.js'),'utf8');
  const begin=src.indexOf('  function activateRounds('),end=src.indexOf('  if (bankMode)',begin);
  const build=compileFunction('let rounds,cards,board;'+src.slice(begin,end)+'return input=>{activateRounds(input);return board[0].cards[0];};',['state'])({games:{quiz:{}}});
  const q={id:'test',value:100,question:'Text',image:{src:'media/questions/studio-123.png',alt:'Clue'},answerImage:{src:'media/questions/studio-456.png',alt:'Answer'}};
  const result=build([{topics:[{name:'T',questions:[q]}]}]);
  assert.equal(result.image.src,'../../question-bank/media/questions/studio-123.png');assert.equal(q.image.src,'media/questions/studio-123.png');
  const render=compileFunction(src.slice(src.indexOf('  function answerMarkup('),src.indexOf('  function readinessMarkup('))+'return answerMarkup;',['stage','media','escapeText'])({showAnswerImages:true},{},String);
  assert.equal(render('A',result.image,false,false,result.answerImage),'');
  assert.match(render('A',result.image,false,true,result.answerImage),/studio-456/);
  const legacy=build([{topics:[{name:'T',questions:[{...q,image:{src:'assets/1.jpg',alt:'Legacy'}}]}]}]);
  assert.equal(legacy.image.src,'assets/1.jpg');
});

const {existsSync}=require('node:fs');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const browser=process.env.TRIVIA_BROWSER||['/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
async function waitUntil(check,label,timeout=15000){const end=Date.now()+timeout;while(Date.now()<end){if(await check())return;await delay(60);}assert.fail('Timed out: '+label);}
test('Chromium uploads answer art, hides it in preview, edits archive and creates a pending draft',{skip:!browser&&!process.env.CI&&'Chromium required',timeout:60000},async t=>{
  assert.ok(browser);const f=await diskFixture(t),workspace=await openWorkspace(f),studio=await startStudio({workspace});t.after(()=>studio.close());
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'trivia-media-browser-')),photo=path.join(profile,'picture.png');await fs.writeFile(photo,png);
  const chrome=spawn(browser,['--headless','--no-sandbox','--disable-gpu','--disable-background-networking','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
  const exited=once(chrome,'close');let socket, coveragePage;t.after(async()=>{try{if(coveragePage)await browserCoverage.flush(coveragePage);}finally{socket?.close();chrome.kill();await exited;await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});}});
  let port;await waitUntil(async()=>{try{port=(await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0].trim();return port;}catch(e){if(e.code==='ENOENT')return false;throw e;}},'DevTools');
  const tabs=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();socket=new WebSocket(tabs.find(x=>x.type==='page').webSocketDebuggerUrl);await once(socket,'open');
  let seq=0;const pending=new Map();socket.addEventListener('message',event=>{const msg=JSON.parse(event.data),p=pending.get(msg.id);if(p){pending.delete(msg.id);msg.error?p.reject(new Error(msg.error.message)):p.resolve(msg.result);}});
  const call=(method,params={})=>new Promise((resolve,reject)=>{pending.set(++seq,{resolve,reject});socket.send(JSON.stringify({id:seq,method,params}));});
  const evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.text);return r.result.value;};
  const wait=(expr,label)=>waitUntil(()=>evaluate(expr),label);
  const click=async selector=>{await wait('Boolean(!document.querySelector("main[aria-busy=true]")&&document.querySelector('+JSON.stringify(selector)+')&&!document.querySelector('+JSON.stringify(selector)+').disabled)',selector);await evaluate('document.querySelector('+JSON.stringify(selector)+').click()');};
  const fill=async(selector,value)=>evaluate('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');e.value='+JSON.stringify(String(value))+';e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));})()');
  const labelClick=async text=>{const expr='Array.from(document.querySelectorAll("main button")).find(b=>b.textContent==='+JSON.stringify(text)+')';await wait('Boolean(!document.querySelector("main[aria-busy=true]")&&'+expr+')',text);await evaluate(expr+'.click()');};
  const committed=()=>wait('!document.querySelector("main[aria-busy=true]")&&document.querySelector("#notice").textContent.includes("Сохранено")','committed');
  coveragePage={call};await browserCoverage.start(coveragePage);
  await call('Page.navigate',{url:studio.loginUrl});await wait('document.querySelector(".stats")!==null','overview');
  await click('[data-view=topics]');await click('[data-entity="topic-0"]');await click('[data-entity="topic-0-100"]');
  await labelClick('Загрузить / заменить фото ответа');
  await wait('document.querySelector(".attach-panel input[type=file]")!==null','upload input');
  const doc=await call('DOM.getDocument'),input=await call('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'.attach-panel input[type=file]'});
  await call('DOM.setFileInputFiles',{nodeId:input.nodeId,files:[photo]});
  await wait('Boolean(document.querySelector("#edit-attach-staged")?.value)','staged upload');
  await fill('#edit-attach-alt','Фото ответа');
  await click('#attach-submit');await waitUntil(async()=>Boolean((await workspace.get()).data.bank.topics[0].questions[0].answerImage),'answer attached');
  await committed();await click('#edit-question');
  assert.equal(await evaluate('document.querySelector("#editor-preview [data-role=answer]")!==null'),false);
  await click('#preview-answer');
  await wait('document.querySelector("#editor-preview [data-role=answer]")?.naturalWidth>0','answer rendered');
  await click('#preview-clue');assert.equal(await evaluate('document.querySelector("#editor-preview [data-role=answer]")!==null'),false);
  await click('#editor-cancel');await click('[data-view=archive]');await labelClick('+ Архивный вопрос');
  await fill('#edit-archive-question','Архивный вопрос');await fill('#edit-archive-answer','17');await fill('#edit-archive-explanation','Расчёт');await click('#editor-save');
  await waitUntil(async()=> (await workspace.get()).data.archive.questions.some(q=>q.question==='Архивный вопрос'&&q.answer===17),'archive saved');
  await wait('!document.querySelector("#editor-save")','archive form saved');
  await labelClick('Изменить');await fill('#edit-archive-type','list');await fill('#edit-archive-answer','А\nБ');await click('#editor-save');
  await waitUntil(async()=> (await workspace.get()).data.archive.questions.some(q=>q.question==='Архивный вопрос'&&q.type==='list'&&q.answer.length===2),'archive list saved');
  await wait('!document.querySelector("#editor-save")','archive list form saved');
  await click('[data-view=drafts]');await fill('#edit-draft-name','Новый черновик');await labelClick('Создать черновик');
  await waitUntil(async()=> (await workspace.get()).data.drafts.some(d=>d.name==='Новый черновик'),'draft created');
  await committed();
  const draft=(await workspace.get()).data.drafts.find(d=>d.name==='Новый черновик');
  await fill('#edit-pending-topic-'+draft.id,'Незавершённая тема');
  // Choose the specific draft's action (there can be other drafts).
  await evaluate('document.querySelector('+JSON.stringify('#edit-pending-topic-'+draft.id)+').closest("article").querySelectorAll("button")[1].click()');
  await waitUntil(async()=> (await workspace.get()).data.drafts.find(d=>d.id===draft.id).themes.length===1,'pending theme');
  await committed();const final=await workspace.get();const pendingTopic=final.data.drafts.find(d=>d.id===draft.id).themes[0];
  assert.ok(!final.data.bank.topics.some(t=>t.id===pendingTopic.id));
  await click('[data-view=media]');await wait('document.querySelector("#edit-media-search")!==null','media catalog');
  assert.ok(await evaluate('document.querySelector("main").textContent.includes("Незакреплённые загрузки")'));
  for(const [width,height] of [[1280,720],[1024,768]]){await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'));}
});
