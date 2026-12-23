'use strict';
const browserCoverage = require('./browser-coverage.cjs');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {openWorkspace}=require('../studio/services/workspace.cjs');
const {planEdits}=require('../studio/services/editing.cjs');
const {setDiff}=require('../studio/services/set-builder.cjs');
const topic=id=>({id,name:id,description:'Test',illustration:'media/topics/cover.svg',questions:[100,200,300,400,500].map(value=>({id:id+'-'+value,value,difficulty:value<=200?'easy':value<=400?'medium':'hard',question:'Q',answer:'A',image:null}))});
const topics=Array.from({length:5},(_,i)=>topic('topic-'+i));
const final={category:'F',question:'Q',answer:'A'},rounds=[{themeIds:topics.map(t=>t.id)}];
const make=()=>({bank:{schemaVersion:1,topics:structuredClone(topics)},archive:{schemaVersion:1,questions:[]},drafts:[],metadata:null,setsByPack:{polnoch:{schemaVersion:1,sets:[]}}});
const media={'question-bank/media/topics/cover.svg':'hash'};
const apply=(d,...commands)=>planEdits(d,commands,{media});
test('draft set can be incrementally saved, promotion requires five complete topics and final',()=>{
 const d=make();let result=apply(d,{type:'upsertSet',pack:'polnoch',set:{name:'Set',rounds:[{themeIds:['topic-0']}],final:null}});
 const id=result.mappings[0].id;assert.equal(result.data.setsByPack.polnoch.sets[0].status,'draft');assert.equal(result.setDiff[0].kind,'added');
 assert.throws(()=>apply(result.data,{type:'promoteSet',pack:'polnoch',setId:id}),{code:'schema'});
 assert.throws(()=>apply(result.data,{type:'upsertSet',pack:'polnoch',setId:id,set:{rounds:[{themeIds:['missing']}]}}),{code:'schema'});
 result=apply(result.data,{type:'promoteSet',pack:'polnoch',setId:id,set:{rounds,final}});
 assert.equal(result.data.setsByPack.polnoch.sets[0].status,'playable');assert.deepEqual(result.data.setsByPack.polnoch.sets[0].rounds,rounds);
 assert.equal(d.setsByPack.polnoch.sets.length,0);
 let broken=structuredClone(result.data);broken.bank.topics[0].questions.pop();
 assert.throws(()=>apply(broken,{type:'promoteSet',pack:'polnoch',setId:id}),{code:'schema'});
});
test('linked draft round and final edits preserve sources and topic projections',()=>{
 const d=make();d.drafts.push({schemaVersion:1,id:'draft-a',name:'Draft',status:'draft',themes:topics.map(t=>({...structuredClone(t),status:'playable',questions:t.questions.map(card=>({card:structuredClone(card),source:'source'}))})),rounds:[],final:null,credits:[]});
 let r=apply(d,{type:'upsertSet',pack:'polnoch',draftId:'draft-a',set:{name:'New'}});
 r=apply(r.data,{type:'promoteSet',pack:'polnoch',setId:'draft-a',set:{rounds,final}});
 assert.equal(r.data.drafts[0].status,'playable');assert.deepEqual(r.data.drafts[0].rounds,rounds);assert.equal(r.data.drafts[0].themes[0].questions[0].source,'source');
 assert.deepEqual(r.data.setsByPack.polnoch.sets[0].final,final);
 const copy=apply(r.data,{type:'duplicateSet',pack:'polnoch',setId:'draft-a'});assert.equal(copy.data.setsByPack.polnoch.sets[1].status,'draft');
 assert.deepEqual(copy.data.drafts,r.data.drafts);
 const removed=apply(copy.data,{type:'removeSet',pack:'polnoch',setId:'draft-a'});assert.equal(removed.data.drafts.length,1);
});
test('set revision persists independently of installation and rollback restores ordering',async t=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'studio-set-'));t.after(()=>fs.rm(temp,{recursive:true,force:true}));
 const source=path.join(temp,'install'),directory=path.join(temp,'workspace'),d=make(),docs={'question-bank/bank.json':JSON.stringify(d.bank),'question-bank/additional-questions.json':JSON.stringify(d.archive),'games/polnoch/questions/sets.json':JSON.stringify(d.setsByPack.polnoch),'question-bank/media/topics/cover.svg':'<svg xmlns="http://www.w3.org/2000/svg"></svg>'};
 for(const [name,content] of Object.entries(docs)){const file=path.join(source,name);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,content);}
 const w=await openWorkspace({source,directory}),base=await w.get();
 const body={baseRevision:base.revision.id,commands:[{type:'promoteSet',pack:'polnoch',set:{name:'Ready',rounds,final}}]};
 assert.equal((await w.preview(body)).setDiff[0].kind,'added');assert.equal((await w.get()).revision.id,base.revision.id);
 const saved=await w.commands(body),reopen=await openWorkspace({source,directory});assert.equal((await reopen.get()).data.setsByPack.polnoch.sets[0].name,'Ready');
 assert.equal(await fs.readFile(path.join(source,'games/polnoch/questions/sets.json'),'utf8'),docs['games/polnoch/questions/sets.json']);
 await reopen.restore(base.revision.id,saved.revision.id);assert.equal((await reopen.get()).data.setsByPack.polnoch.sets.length,0);
});

test('set commands reject malformed rounds and preserve existing set order',()=>{
 const d=make();d.setsByPack.polnoch.sets=[{id:'old',name:'Old',description:'',status:'draft',rounds:[],final:null}];
 for(const bad of [[{themeIds:['topic-0','topic-0']}],Array.from({length:6},()=>({themeIds:[]}))])assert.throws(()=>apply(d,{type:'upsertSet',pack:'polnoch',setId:'old',set:{rounds:bad}}));
 const r=apply(d,{type:'upsertSet',pack:'polnoch',set:{name:'New',rounds,final}});
 assert.equal(r.data.setsByPack.polnoch.sets[0].id,'old');
 assert.equal(setDiff(d.setsByPack,r.data.setsByPack).length,1);
});

const {existsSync}=require('node:fs'),{spawn}=require('node:child_process'),{once}=require('node:events'),{setTimeout:delay}=require('node:timers/promises'),{startStudio}=require('../studio/server.cjs');
const browser=process.env.TRIVIA_BROWSER||['/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser','C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
test('Chromium builds and promotes ordered set through local editor',{skip:!browser&&!process.env.CI,timeout:60000},async t=>{
 assert.ok(browser);const temp=await fs.mkdtemp(path.join(os.tmpdir(),'studio-set-ui-'));t.after(()=>fs.rm(temp,{recursive:true,force:true}));
 const source=path.join(temp,'install'),directory=path.join(temp,'workspace'),d=make();
 for(const [name,value] of Object.entries({'question-bank/bank.json':JSON.stringify(d.bank),'question-bank/additional-questions.json':JSON.stringify(d.archive),'games/polnoch/questions/sets.json':JSON.stringify(d.setsByPack.polnoch),'question-bank/media/topics/cover.svg':'<svg xmlns="http://www.w3.org/2000/svg"></svg>'})){const file=path.join(source,name);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,value);}
 const w=await openWorkspace({source,directory}),studio=await startStudio({workspace:w});t.after(()=>studio.close());
 const profile=await fs.mkdtemp(path.join(os.tmpdir(),'studio-set-chrome-')),chrome=spawn(browser,['--headless','--no-sandbox','--disable-gpu','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore'}),exited=once(chrome,'close');let socket, coveragePage;
 t.after(async()=>{try{if(coveragePage)await browserCoverage.flush(coveragePage);}finally{socket?.close();chrome.kill();await exited;await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});}});
 const wait=async(fn)=>{const end=Date.now()+20000;while(Date.now()<end){if(await fn())return;await delay(60);}assert.fail('UI timed out');};
 let port;await wait(async()=>{try{port=(await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0].trim();return port;}catch(e){if(e.code==='ENOENT')return false;throw e;}});
 const tabs=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();socket=new WebSocket(tabs.find(x=>x.type==='page').webSocketDebuggerUrl);await once(socket,'open');
 let seq=0;const pending=new Map();socket.addEventListener('message',e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result);}});
 const call=(method,params={})=>new Promise((resolve,reject)=>{pending.set(++seq,{resolve,reject});socket.send(JSON.stringify({id:seq,method,params}));});
 const ev=async expression=>{const r=await call('Runtime.evaluate',{expression,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.text);return r.result.value;};
 const click=async expr=>{await wait(()=>ev('Boolean('+expr+')'));await ev(expr+'.click()');};
 const fill=async(id,value)=>ev('(()=>{const e=document.getElementById('+JSON.stringify(id)+');e.value='+JSON.stringify(value)+';e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));})()');
 coveragePage={call};await browserCoverage.start(coveragePage);
  await call('Page.navigate',{url:studio.loginUrl});await wait(()=>ev('document.querySelector(".stats")!==null'));await click('document.querySelector("[data-view=sets]")');
 await click('Array.from(document.querySelectorAll("main button")).find(b=>b.textContent==="+ Набор")');
 await fill('edit-set-name','Browser set');await click('Array.from(document.querySelectorAll("main button")).find(b=>b.textContent==="+ Раунд")');
 for(let i=0;i<5;i++)await fill('edit-round-0-'+i,'topic-'+i);
 await fill('edit-final-category','Final');await fill('edit-final-question','Q');await fill('edit-final-answer','A');
 await click('Array.from(document.querySelectorAll("main button")).find(b=>b.textContent==="Подтвердить готовность")');
 await wait(async()=> (await w.get()).data.setsByPack.polnoch.sets.some(s=>s.name==='Browser set'&&s.status==='playable'));
 assert.deepEqual((await w.get()).data.setsByPack.polnoch.sets[0].rounds,rounds);
});

test('editing text on a linked set preserves its optional final image',()=>{
 const d=make(),image={src:'media/questions/final.jpg',alt:'Final illustration'};
 const mediaWithFinal={...media,'question-bank/media/questions/final.jpg':'hash'};
 const plan=(data,...commands)=>planEdits(data,commands,{media:mediaWithFinal});
 d.drafts.push({schemaVersion:1,id:'draft-a',name:'Draft',status:'draft',themes:topics.map(t=>({...structuredClone(t),status:'playable',questions:t.questions.map(card=>({card:structuredClone(card),source:'source'}))})),rounds,final:{...final,image,source:'source'},credits:[]});
 let r=plan(d,{type:'promoteSet',pack:'polnoch',draftId:'draft-a',set:{name:'New'}});
 assert.deepEqual(r.data.setsByPack.polnoch.sets[0].final.image,image);
 r=plan(r.data,{type:'promoteSet',pack:'polnoch',setId:'draft-a',set:{final:{...final,question:'Changed'}}});
 assert.deepEqual(r.data.setsByPack.polnoch.sets[0].final.image,image);
 assert.deepEqual(r.data.drafts[0].final.image,image);
 assert.equal(r.data.drafts[0].final.source,'source');
 assert.throws(()=>plan(r.data,{type:'promoteSet',pack:'polnoch',setId:'draft-a',set:{final:{...final,image:{src:'../outside.jpg',alt:'Bad'}}}}));
});

 test('drafts may overlap, promotion is atomic and playable sets cannot overlap',()=>{
 const base=make();
 const first=apply(base,{type:'upsertSet',pack:'polnoch',set:{name:'First',rounds,final}});
 const promoted=apply(first.data,{type:'promoteSet',pack:'polnoch',setId:first.mappings[0].id});
 const second=apply(promoted.data,{type:'upsertSet',pack:'polnoch',set:{name:'Second',rounds,final}});
 const before=structuredClone(second.data);
 assert.throws(()=>apply(second.data,{type:'promoteSet',pack:'polnoch',setId:second.mappings[0].id}),error=>error.code==='schema' && JSON.stringify(error).includes('set.sharedTopic'));
 assert.deepEqual(second.data,before);
 });
