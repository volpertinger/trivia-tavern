'use strict';
const browserCoverage = require('./browser-coverage.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { openWorkspace, workspaceDirectory } = require('../studio/services/workspace.cjs');
const { serializeContent } = require('../core/question-content/model.cjs');
const { startStudio } = require('../studio/server.cjs');
const { spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const { once } = require('node:events');
const { createInterface } = require('node:readline');

const root = path.resolve(__dirname, '..');
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="blue"/></svg>';
const bankName = 'question-bank/bank.json';
const setName = 'games/polnoch/questions/sets.json';
const archiveName = 'question-bank/additional-questions.json';
const mediaName = 'question-bank/media/topics/cover.svg';

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'trivia-studio-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const source = path.join(temp, 'install');
  const directory = path.join(temp, 'workspace');
  await fs.mkdir(source);
  const topics = Array.from({ length: 5 }, (_, i) => ({
    id: 'topic-' + i, name: 'Тема ' + i, description: 'Описание', illustration: 'media/topics/cover.svg',
    questions: [100,200,300,400,500].map((value, j) => ({
      id: 'q-' + i + '-' + value, value, difficulty: j < 2 ? 'easy' : j < 4 ? 'medium' : 'hard',
      question: 'Вопрос ' + value, answer: 'Ответ ' + i, image: null
    }))
  }));
  const bank = { schemaVersion: 1, topics };
  const sets = { schemaVersion: 1, sets: [
    { id:'test', name:'Тест', description:'Тест', rounds:[{themeIds:topics.map(t=>t.id)}], final:{category:'Финал',question:'Вопрос',answer:'Ответ'} },
    { id:'future', name:'Будущий', description:'Черновой', status:'draft', rounds:[], final:null }
  ] };
  const archive = { schemaVersion: 1, questions: [{id:'n-1', sourcePack:'demo', type:'number', question:'Сколько?', answer:1, explanation:'Один'}] };
  const docs = { [bankName]:serializeContent(bank), [setName]:serializeContent(sets), [archiveName]:serializeContent(archive) };
  for (const [name, text] of [...Object.entries(docs), [mediaName, svg]]) {
    const file = path.join(source, name);
    await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, text);
  }
  return { source, directory, docs, bank };
}
test('per-user paths are portable and developer override works', () => {
  assert.equal(workspaceDirectory({platform:'win32',env:{LOCALAPPDATA:'local'},home:'home'}),path.join('local','TriviaTavern','question-studio'));
  assert.equal(workspaceDirectory({platform:'darwin',env:{},home:'home'}),path.join('home','Library','Application Support','TriviaTavern','question-studio'));
  assert.equal(workspaceDirectory({platform:'linux',env:{},home:'home'}),path.join('home','.local','share','TriviaTavern','question-studio'));
  assert.equal(workspaceDirectory({env:{TRIVIA_STUDIO_HOME:'my-test-dir'}}),path.resolve('my-test-dir'));
});

test('baseline is immutable, persisted outside installation and new releases do not replace working data', async t => {
  const f = await fixture(t);
  await assert.rejects(openWorkspace({ source:f.source, directory:path.join(f.source,'forbidden') }), {code:'unsafe_path'});
  await assert.rejects(fs.stat(path.join(f.source,'forbidden')), {code:'ENOENT'});
  const store = await openWorkspace(f);
  const first = await store.get();
  assert.equal(first.statistics.activeTopics,5);
  assert.equal(first.statistics.activeQuestions,25);
  assert.equal(first.statistics.playableSets,1);
  assert.equal(first.active,null);
  const hash = first.media[mediaName];
  assert.equal((await store.media(hash)).bytes.toString(),svg);
  assert.equal(await fs.readFile(path.join(f.source,bankName),'utf8'),f.docs[bankName]);
  const reopened = await openWorkspace(f);
  assert.equal((await reopened.get()).revision.id,first.revision.id);
  f.bank.topics[0].name = 'Новая поставка';
  await fs.writeFile(path.join(f.source,bankName),serializeContent(f.bank));
  await fs.writeFile(path.join(f.source,mediaName),svg.replace('blue','red'));
  const upgrade = await openWorkspace(f);
  const updated = await upgrade.get();
  assert.notEqual(updated.baseline.id,first.baseline.id);
  assert.equal(updated.revision.id,first.revision.id);
  assert.equal(updated.data.bank.topics[0].name,'Тема 0');
  assert.equal((await upgrade.media(hash)).bytes.toString(),svg);
  assert.equal(await fs.readFile(path.join(f.source,mediaName),'utf8'),svg.replace('blue','red'));
});

test('atomic save, stale clients, rollback and recovery ignore staging and corrupt snapshots', async t => {
  const f = await fixture(t);
  const store = await openWorkspace(f);
  const first = await store.get();
  const concurrent = await openWorkspace(f);
  const edited = structuredClone(f.bank); edited.topics[0].name = 'Моя тема';
  const docs = {...f.docs,[bankName]:serializeContent(edited)};
  const second = await store.save(docs,first.revision.id);
  assert.notEqual(second.id,first.revision.id);
  assert.equal((await concurrent.get()).data.bank.topics[0].name,'Моя тема');
  await assert.rejects(concurrent.save(docs,first.revision.id),{code:'conflict'});
  await assert.rejects(store.save({...docs,'../unsafe.json':'{}'},second.id),{code:'bad_request'});
  await assert.rejects(store.save({...docs,[bankName]:'{"__proto__":{}}'},second.id));
  assert.equal((await store.get()).revision.id,second.id);
  const restored = await store.restore(first.revision.id,second.id);
  assert.notEqual(restored.id,first.revision.id);
  assert.equal(restored.restoredFrom,first.revision.id);
  assert.equal((await store.get()).data.bank.topics[0].name,'Тема 0');
  assert.equal((await store.list()).length,3);
  await fs.mkdir(path.join(f.directory,'revisions','.stage-interrupted'));
  await fs.writeFile(path.join(f.directory,'current.json'),'{broken');
  const recovered = await openWorkspace(f);
  assert.equal((await recovered.get()).revision.id,restored.id);
  assert.ok((await recovered.get()).recovery);
  await fs.writeFile(path.join(f.directory,'revisions',restored.id,bankName),'{}');
  const fallback = await openWorkspace(f);
  const result = await fallback.get();
  assert.equal(result.revision.id,second.id);
  assert.equal(result.data.bank.topics[0].name,'Моя тема');
  assert.ok(result.recovery);
  assert.equal(await fs.readFile(path.join(f.source,bankName),'utf8'),f.docs[bankName]);
});

test('no new revision is visible after a rejected transaction and one concurrent writer wins', async t => {
  const f = await fixture(t);
  const store = await openWorkspace(f);
  const initial = await store.get();
  const other = await openWorkspace(f);
  const [a,b] = await Promise.allSettled([store.save(f.docs,initial.revision.id),other.save(f.docs,initial.revision.id)]);
  assert.equal([a,b].filter(r=>r.status === 'fulfilled').length,1);
  const rejected = [a,b].find(r=>r.status === 'rejected');
  assert.ok(['busy','conflict'].includes(rejected.reason.code));
  assert.equal((await store.list()).length,2);
});

test('symlinks cannot be used to read a media blob or redirect a workspace document', async t => {
  const f = await fixture(t);
  const store = await openWorkspace(f);
  const first = await store.get();
  const hash = first.media[mediaName];
  const blob = path.join(f.directory,'media',hash);
  const outside = path.join(path.dirname(f.directory),'outside.svg');
  await fs.writeFile(outside,svg);
  // Windows developer mode/admin may be required for file symlinks.
  try { await fs.symlink(outside,blob+'.link','file'); } catch (error) {
    if (process.platform === 'win32' && ['EPERM','EACCES'].includes(error.code)) { t.skip('File symlink privilege unavailable'); return; }
    throw error;
  }
  await fs.rename(blob,blob+'.original');
  await fs.rename(blob+'.link',blob);
  await assert.rejects(store.media(hash),{code:'unsafe_path'});
});

async function admit(studio) {
  const response = await fetch(studio.loginUrl,{redirect:'manual'});
  assert.equal(response.status,303);
  assert.equal(response.headers.get('location'),'/studio/');
  assert.match(response.headers.get('set-cookie'),/Path=\/studio; HttpOnly; SameSite=Strict/);
  return response.headers.get('set-cookie').split(';')[0];
}
test('junctions and symlink directories cannot redirect baseline reads', async t => {
  const f=await fixture(t);
  const media=path.join(f.source,'question-bank','media');
  const outside=path.join(path.dirname(f.source),'outside-media');
  await fs.rename(media,outside);
  await fs.symlink(outside,media,process.platform==='win32'?'junction':'dir');
  await assert.rejects(openWorkspace(f),{code:'unsafe_path'});
});

test('isolated loopback server requires one-time key, scoped cookie, host/origin and CSRF', async t => {
  const f = await fixture(t), workspace = await openWorkspace(f);
  const studio = await startStudio({workspace}); t.after(()=>studio.close());
  const api = studio.origin + '/studio/api/v1';
  assert.equal(studio.server.address().address,'127.0.0.1');
  assert.equal((await fetch(api+'/workspace')).status,401);
  assert.equal((await fetch(studio.origin+'/studio/login?key=wrong',{redirect:'manual'})).status,403);
  const cookie = await admit(studio);
  assert.equal((await fetch(studio.loginUrl,{redirect:'manual'})).status,403);
  const rawStatus = headers => new Promise((resolve,reject) => {
    http.get(api+'/workspace',{headers:{cookie,...headers}},response=>{response.resume();resolve(response.statusCode);}).on('error',reject);
  });
  // fetch may normalize the Host header; exercise the actual HTTP request.
  assert.equal(await rawStatus({host:'evil.example'}),403);
  assert.equal(await rawStatus({origin:'https://evil.example'}),403);
  assert.equal(await rawStatus({'sec-fetch-site':'same-site'}),403);
  const lan = Object.values(os.networkInterfaces()).flat().find(address => address.family === 'IPv4' && !address.internal);
  if (lan) {
    const reachable = await new Promise(resolve => {
      const socket = net.connect({host:lan.address,port:studio.server.address().port});
      socket.once('connect',()=>{socket.destroy();resolve(true);});
      socket.once('error',()=>resolve(false));
      socket.setTimeout(1000,()=>{socket.destroy();resolve(false);});
    });
    assert.equal(reachable,false,'Studio must not listen on the LAN address');
  }
  const response = await fetch(api+'/workspace',{headers:{cookie}});
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const state = await response.json();
  const page = await fetch(studio.origin+'/studio/',{headers:{cookie}});
  assert.equal(page.status,200); assert.match(await page.text(),/Банк вопросов/);
  assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  const media = await fetch(api+'/media/'+state.media[mediaName],{headers:{cookie}});
  assert.equal(media.status,200); assert.match(media.headers.get('content-security-policy'),/sandbox/);
  assert.equal(await media.text(),svg);
  assert.equal((await fetch(api+'/media/'+'0'.repeat(64),{headers:{cookie}})).status,404);
  assert.equal((await fetch(studio.origin+'/question-bank/bank.json',{headers:{cookie}})).status,404);
  const payload = {id:state.revision.id,baseRevision:state.revision.id};
  const post = headers => fetch(api+'/revisions/restore',{method:'POST',headers:{cookie,'content-type':'application/json',...headers},body:JSON.stringify(payload)});
  assert.equal((await post({origin:studio.origin})).status,403);
  assert.equal((await post({'x-studio-csrf':state.csrf})).status,403);
  assert.equal((await post({origin:studio.origin,'x-studio-csrf':state.csrf})).status,200);
  assert.equal((await fetch(api+'/revisions/restore',{method:'POST',headers:{cookie,origin:studio.origin,'content-type':'application/json','x-studio-csrf':state.csrf},body:'x'.repeat(9000)})).status,413);
  assert.equal((await fetch(api+'/commands',{method:'POST',headers:{cookie,origin:studio.origin,'content-type':'application/json'},body:'{}'})).status,403);
});

test('game listener does not expose Studio routes or raw data even with Studio cookie', async t => {
  const f = await fixture(t), studio = await startStudio({directory:f.directory,source:f.source});
  t.after(()=>studio.close());
  const cookie = await admit(studio);
  const child = spawn(process.execPath,['server.js'],{cwd:root,env:{...process.env,PORT:'0',TRIVIA_IP:'127.0.0.1',TRIVIA_LAUNCHER:'1',TRIVIA_STUDIO_HOME:f.directory},stdio:['pipe','pipe','pipe']});
  const closed = once(child,'close'); closed.catch(()=>{});
  const lines = createInterface({input:child.stdout});
  t.after(async()=>{lines.close();child.stdin.end(); if (child.exitCode===null) child.kill(); await closed;});
  const [line] = await Promise.race([once(lines,'line'),closed.then(()=>{throw new Error('Game failed to start');})]);
  const [,host,player] = line.split('\t');
  assert.ok(host && player);
  for (const route of ['/studio/','/studio/api/v1/workspace','/question-bank/bank.json']) {
    assert.equal((await fetch(new URL(route,player),{headers:{cookie}})).status,404);
  }
});

const { existsSync } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const browser = process.env.TRIVIA_BROWSER || [
  '/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
].find(existsSync);
async function eventually(check, label, timeout=15000) {
  const end=Date.now()+timeout;
  while(Date.now()<end) { const result=await check(); if(result) return result; await delay(60); }
  assert.fail('Timed out: '+label);
}
async function cdp(url) {
  const ws=new WebSocket(url); await once(ws,'open');
  let id=0; const pending=new Map();
  ws.addEventListener('message',event=>{
    const message=JSON.parse(event.data), waiter=pending.get(message.id);
    if(!waiter)return;pending.delete(message.id);
    message.error?waiter.reject(new Error(message.error.message)):waiter.resolve(message.result);
  });
  ws.addEventListener('close',()=>{for(const waiter of pending.values()) waiter.reject(new Error('Debugger closed'));pending.clear();});
  return { close:()=>ws.close(), call:(method,params={})=>new Promise((resolve,reject)=>{
    pending.set(++id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));
  }) };
}
test('real Chromium opens Studio offline, searches, filters, views answers and archive at desktop sizes',
  {skip:!browser&&!process.env.CI&&'Chromium is required',timeout:60000},async t=>{
  assert.ok(browser,'Set TRIVIA_BROWSER');
  const f=await fixture(t);
  f.bank.topics[0].questions[0].question='Проверка <img src=x onerror="window.studioXss=true">';
  await fs.writeFile(path.join(f.source,bankName),serializeContent(f.bank));
  const studio=await startStudio({source:f.source,directory:f.directory});
  t.after(()=>studio.close());
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'studio-browser-'));
  const chrome=spawn(browser,['--headless','--no-sandbox','--disable-gpu','--disable-background-networking',
    '--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
  const exited=once(chrome,'close'); let connection;
  t.after(async()=>{try{if(connection)await browserCoverage.flush(connection);}finally{connection?.close();chrome.kill();await exited;await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});}});
  const port=await eventually(async()=>{try{return (await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0].trim();}
    catch(error){if(error.code==='ENOENT')return false;throw error;}},'DevTools port');
  const tabs=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  connection=await cdp(tabs.find(tab=>tab.type==='page').webSocketDebuggerUrl);
  await browserCoverage.start(connection);
  const evaluate=async expression=>{const response=await connection.call('Runtime.evaluate',{expression,returnByValue:true});
    if(response.exceptionDetails)throw new Error(response.exceptionDetails.text);return response.result.value;};
  const wait=(expression,label)=>eventually(()=>evaluate(expression),label);
  await connection.call('Page.navigate',{url:studio.loginUrl});
  await wait('document.querySelector(".stats")?.textContent.includes("25")','overview');
  assert.equal(await evaluate('document.querySelectorAll("#revision-steps .revision-label").length'),4);
  assert.ok(await evaluate('Boolean(document.querySelector(".readiness-summary"))'));
  assert.ok(await evaluate('Boolean(document.querySelector(".issue-list"))'));
  await evaluate('document.querySelector("[data-view=topics]").click()');
  await wait('document.querySelector("#card-detail")?.textContent.includes("Ответ 0")','question and answer');
  assert.equal(await evaluate('Boolean(window.studioXss)'),false);
  assert.equal(await evaluate('document.querySelector("#card-detail img[src=x]")!==null'),false);
  await evaluate('document.querySelector("#card-detail details summary").click()');
  await wait('document.querySelector("#card-detail img")?.naturalWidth > 0','authenticated image');
  for(const [width,height] of [[1280,720],[1024,576]]) {
    await connection.call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth + 1'),'no horizontal overflow '+width);
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".topic-navigation")).display'),'grid');
    assert.ok(await evaluate('document.querySelector("#card-detail").getBoundingClientRect().width > document.querySelector(".topic-navigation").getBoundingClientRect().width'));
    assert.ok(await evaluate('document.querySelector("#card-detail > .answer").getBoundingClientRect().top < document.querySelector(".topic-context").getBoundingClientRect().top'));
  }
  assert.equal(await evaluate('document.querySelector("#topic-filters").open'),false);
  await evaluate('document.querySelector("#topic-filters summary").click()');
  await wait('document.querySelector("#topic-filters").open','filter disclosure');
  await evaluate('[...document.querySelectorAll("#card-detail button")].find(b=>b.textContent==="Превью как в игре").click()');
  await wait('!document.querySelector(".game-preview").hidden','game preview');
  assert.equal(await evaluate('document.querySelector(".game-preview-body").textContent.includes("Ответ 0")'),false);
  await evaluate('[...document.querySelectorAll(".game-preview button")].find(b=>b.textContent==="Раскрыть ответ").click()');
  await wait('document.querySelector(".game-preview-body").textContent.includes("Ответ 0")','preview reveal');
  await evaluate('document.querySelector("#search").value="Проверка";document.querySelector("#search").dispatchEvent(new Event("input"))');
  await wait('document.querySelector("#match-count").textContent.includes("1 карточек")','search');
  await evaluate('document.querySelector("#price").value="500";document.querySelector("#price").dispatchEvent(new Event("change"))');
  await wait('document.querySelector("#topics-list").textContent.includes("Ничего не найдено")','price filter');
  assert.ok(await evaluate('document.querySelector("#filter-count").textContent.startsWith("1")'));
  await evaluate('document.querySelector("#reset-filters").click()');
  await wait('document.querySelector("#match-count").textContent.includes("25 карточек")','reset filters');
  await evaluate('document.querySelector("[data-view=archive]").click()');
  await wait('document.querySelector("main").textContent.includes("Сколько?")','archive');
  await evaluate('document.querySelector("[data-view=sets]").click()');
  await wait('document.querySelector("main").textContent.includes("Черновой · неигровой")','draft set');
  await browserCoverage.flush(connection);
  await connection.call('Page.reload');
  await wait('document.querySelector(".stats")?.textContent.includes("25")','authenticated reload');
});
