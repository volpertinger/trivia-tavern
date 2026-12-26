'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { openWorkspace } = require('../studio/services/workspace.cjs');
const { beginGameSession, resolveGameSets } = require('../studio/services/publish.cjs');
const { startStudio } = require('../studio/server.cjs');
const { mergeValue } = require('../studio/services/import-export.cjs');
const { compileQuestionContent } = require('../core/question-content/compiler.cjs');
const { serializeContent } = require('../core/question-content/model.cjs');
const repo = path.resolve(__dirname, '..');
const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
const topic = id => ({ id, name: id, description: 'Test', illustration: 'media/topics/cover.svg', questions: [100,200,300,400,500].map(value =>
  ({ id: id + '-' + value, value, difficulty: value <= 200 ? 'easy' : value <= 400 ? 'medium' : 'hard', question: 'Question', answer: 'Answer', image: null })) });

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-transfer-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const source = path.join(temp, 'install'), directory = path.join(temp, 'workspace');
  const bank = { schemaVersion: 1, topics: Array.from({ length: 5 }, (_, i) => topic('topic-' + i)) };
  const sets = { schemaVersion: 1, sets: [{ id: 'test-set', name: 'Set', description: '', rounds: [{ themeIds: bank.topics.map(v => v.id) }], final: { category: 'Final', question: 'Q', answer: 'A' } }] };
  const write = async (name, bytes) => { const file = path.join(source, name); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, bytes); };
  await write('question-bank/bank.json', serializeContent(bank));
  await write('question-bank/additional-questions.json', serializeContent({ schemaVersion: 1, questions: [] }));
  await write('games/polnoch/questions/sets.json', serializeContent(sets));
  await write('question-bank/media/topics/cover.svg', svg);
  for (const name of ['core/question-bank.js', 'core/question-content/compiler.cjs', 'core/question-content/model.cjs', 'core/question-content/references.cjs', 'core/question-content/validate.cjs']) await write(name, await fs.readFile(path.join(repo, name)));
  const w = await openWorkspace({ source, directory });
  const edit = async (questionId, set) => w.commands({ baseRevision: (await w.get()).revision.id, commands: [{ type: 'updateQuestion', questionId, set }] });
  return { temp, source, directory, bank, sets, write, w, edit };
}

test('apply is atomic, rejects incomplete/stale revisions and preserves previous active on failure', async t => {
  const { w, directory, edit } = await fixture(t), base = await w.get();
  assert.equal((await w.validate(base.revision.id)).ready, true);
  await w.apply(base.revision.id);
  const pointer = await fs.readFile(path.join(directory, 'active.json'), 'utf8');
  await edit('topic-0-100', { answer: '' });
  await assert.rejects(w.apply(base.revision.id), { code: 'conflict' });
  await assert.rejects(w.apply((await w.get()).revision.id), { code: 'schema' });
  assert.equal(await fs.readFile(path.join(directory, 'active.json'), 'utf8'), pointer);
  assert.equal((await w.get()).active.id, base.revision.id);
  const bad = (await w.get()).revision.id;
  const restored = await w.restore(base.revision.id, bad); await w.apply(restored.id);
  assert.equal((await w.get()).active.id, restored.id);
});

test('launcher and game resolve the same installation alias before and after apply', async t => {
  const { temp, source, directory, sets, w } = await fixture(t);
  const alias = path.join(temp, 'install-alias');
  await fs.symlink(source, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const options = { source: alias, directory };
  assert.deepEqual(await resolveGameSets(options), sets);
  await w.apply((await w.get()).revision.id);
  assert.deepEqual(await resolveGameSets(options), sets);
  const session = await beginGameSession(options);
  try {
    assert.deepEqual(session.active.setsByPack.polnoch, sets);
  } finally {
    session.close();
  }
});

test('multiple game leases pin data and prevent apply; dead leases recover', async t => {
  const { w, directory, source, edit } = await fixture(t);
  await w.apply((await w.get()).revision.id);
  const first = await beginGameSession({ directory, source }), second = await beginGameSession({ directory, source });
  try {
    const pinned = first.active.generated.get('/games/polnoch/questions.js').toString();
    await edit('topic-0-100', { answer: 'Changed after session' });
    await assert.rejects(w.apply((await w.get()).revision.id), { code: 'conflict' });
    assert.equal(first.active.generated.get('/games/polnoch/questions.js').toString(), pinned);
    assert.equal(first.active.media.get('/question-bank/media/topics/cover.svg').toString(), svg);
    first.close();
    await assert.rejects(w.apply((await w.get()).revision.id), { code: 'conflict' });
  } finally { second.close(); }
  await w.apply((await w.get()).revision.id);
  const next = await beginGameSession({ directory, source });
  assert.match(next.active.generated.get('/games/polnoch/questions.js').toString(), /Changed after session/); next.close();
});

test('draft/publishable export round-trips, verifies dependencies and creates repository-compatible tree', async t => {
  const { w, directory, source, edit } = await fixture(t);
  await edit('topic-0-100', { answer: 'Exported answer' });
  for (const selfContained of [false, true]) {
    const exported = await w.exportPackage({ baseRevision: (await w.get()).revision.id, mode: 'publishable', selfContained });
    const packet = await w.exported(exported.id, 'package');
    assert.equal(Object.keys(packet.manifest.dependencies).length, selfContained ? 0 : 1);
    assert.ok(packet.files['CHANGES.md']);
    const other = await openWorkspace({ source, directory: path.join(directory, '..', 'import-' + selfContained) });
    const body = { baseRevision: (await other.get()).revision.id, package: packet };
    const preview = await other.previewImport(body); assert.equal(preview.canCommit, true);
    await other.commitImport({ ...body, planHash: preview.planHash });
    assert.deepEqual((await other.get()).data, (await w.get()).data);
    const out = path.join(directory, 'exports', exported.id);
    const bank = JSON.parse(await fs.readFile(path.join(out, 'question-bank/bank.json')));
    const sets = JSON.parse(await fs.readFile(path.join(out, 'games/polnoch/questions/sets.json')));
    assert.match(compileQuestionContent(bank, sets).questionsJs, /Exported answer/);
    await fs.mkdir(path.join(out, 'core/question-content'), { recursive: true });
    await fs.mkdir(path.join(out, 'tools'), { recursive: true });
    await fs.copyFile(path.join(repo, 'core/question-content/compiler.cjs'), path.join(out, 'core/question-content/compiler.cjs'));
    await fs.copyFile(path.join(repo, 'tools/build-question-content.cjs'), path.join(out, 'tools/build-question-content.cjs'));
    const built = spawnSync(process.execPath, [path.join(out, 'tools/build-question-content.cjs')], { encoding: 'utf8' });
    assert.equal(built.status, 0, built.stderr);
    assert.equal(await fs.readFile(path.join(out, 'games/polnoch/questions.js'), 'utf8'), compileQuestionContent(bank, sets).questionsJs);
    const forged = structuredClone(packet); forged.files['question-bank/bank.json'] += ' ';
    await assert.rejects(other.previewImport({ baseRevision: (await other.get()).revision.id, package: forged }), { code: 'schema' });
  }
});

test('import merges independent fields by ID, requires explicit conflict choice and a fresh plan', async t => {
  const { w, bank, edit } = await fixture(t);
  await edit('topic-0-100', { answer: 'Local answer' });
  bank.topics[0].questions[0].question = 'Incoming question';
  const packet = { files: { 'question-bank/bank.json': serializeContent(bank) } };
  let body = { baseRevision: (await w.get()).revision.id, package: packet };
  let preview = await w.previewImport(body); assert.equal(preview.canCommit, true);
  await w.commitImport({ ...body, planHash: preview.planHash });
  assert.equal((await w.get()).data.bank.topics[0].questions[0].answer, 'Local answer');
  assert.equal((await w.get()).data.bank.topics[0].questions[0].question, 'Incoming question');
  bank.topics[0].questions[0].answer = 'Incoming answer'; packet.files['question-bank/bank.json'] = serializeContent(bank);
  body = { baseRevision: (await w.get()).revision.id, package: packet };
  preview = await w.previewImport(body); assert.equal(preview.conflicts.length, 1); assert.equal(preview.canCommit, false);
  await assert.rejects(w.commitImport({ ...body, planHash: preview.planHash }), { code: 'conflict' });
  body.choices = { [preview.conflicts[0].path]: 'incoming' };
  preview = await w.previewImport(body); assert.equal(preview.canCommit, true);
  await assert.rejects(w.commitImport({ ...body, planHash: 'bad' }), { code: 'conflict' });
  await w.commitImport({ ...body, planHash: preview.planHash });
  assert.equal((await w.get()).data.bank.topics[0].questions[0].answer, 'Incoming answer');
});

test('import refuses unsafe paths, prototype keys, new SVG, missing references and malformed binary', async t => {
  const { w, bank } = await fixture(t), baseRevision = (await w.get()).revision.id;
  for (const files of [
    { '../bank.json': '{}' }, { 'C:/bank.json': '{}' },
    { 'question-bank/bank.json': '{"__proto__":{}}' },
    { 'question-bank/bank.json': serializeContent(bank), 'question-bank/media/topics/new.svg': { encoding: 'base64', data: Buffer.from(svg).toString('base64') } },
    { 'question-bank/bank.json': serializeContent(bank), 'question-bank/media/questions/new.png': { encoding: 'base64', data: 'bad' } }
  ]) await assert.rejects(w.previewImport({ baseRevision, package: { files } }));
  bank.topics[0].questions[0].image = { src: 'media/questions/missing.png', alt: 'Image' };
  const body = { baseRevision, package: { files: { 'question-bank/bank.json': serializeContent(bank) } } };
  const preview = await w.previewImport(body); assert.equal(preview.canCommit, false);
  await assert.rejects(w.commitImport({ ...body, planHash: preview.planHash }), { code: 'schema' });
  assert.equal((await w.get()).revision.id, baseRevision);
});

test('release rebase preserves local fields and requires review before applying after update', async t => {
  const { w, bank, source, directory, write, edit } = await fixture(t);
  await edit('topic-0-100', { answer: 'Local answer' }); await w.apply((await w.get()).revision.id);
  bank.topics[1].description = 'Release change'; await write('question-bank/bank.json', serializeContent(bank));
  const updated = await openWorkspace({ source, directory });
  assert.equal((await updated.get()).active.compatible, false);
  await assert.rejects(updated.apply((await updated.get()).revision.id), { code: 'conflict' });
  await assert.rejects(beginGameSession({ source, directory }), { code: 'schema' });
  const body = { baseRevision: (await updated.get()).revision.id, rebase: true };
  const preview = await updated.previewImport(body); assert.equal(preview.canCommit, true);
  await updated.commitImport({ ...body, planHash: preview.planHash });
  const data = (await updated.get()).data;
  assert.equal(data.bank.topics[0].questions[0].answer, 'Local answer'); assert.equal(data.bank.topics[1].description, 'Release change');
  await updated.apply((await updated.get()).revision.id);
});

test('transfer API requires cookie/CSRF and exposes only authenticated export downloads', async t => {
  const { w } = await fixture(t), studio = await startStudio({ workspace: w }); t.after(() => studio.close());
  const login = await fetch(studio.loginUrl, { redirect: 'manual' }), cookie = login.headers.get('set-cookie').split(';')[0];
  const state = await (await fetch(studio.origin + '/studio/api/v1/workspace', { headers: { cookie } })).json();
  for (const route of ['/apply', '/export', '/import/preview', '/import/commit', '/validate']) {
    const response = await fetch(studio.origin + '/studio/api/v1' + route, { method: 'POST', headers: { cookie, Origin: studio.origin, 'Content-Type': 'application/json' }, body: '{}' }); assert.equal(response.status, 403);
  }
  const response = await fetch(studio.origin + '/studio/api/v1/export', { method: 'POST', headers: { cookie, Origin: studio.origin, 'Content-Type': 'application/json', 'X-Studio-CSRF': state.csrf }, body: JSON.stringify({ baseRevision: state.revision.id, mode: 'draft' }) });
  assert.equal(response.status, 201); const exported = await response.json();
  assert.equal((await fetch(studio.origin + exported.download)).status, 401);
  const download = await fetch(studio.origin + exported.download, { headers: { cookie } }); assert.equal(download.status, 200); assert.match(download.headers.get('content-disposition'), /attachment/);
  assert.equal((await download.json()).manifest.mode, 'draft');
});

test('merge detects delete-versus-edit and preserves entity order', () => {
  const base = [{ id: 'a', text: 'Old' }, { id: 'b', text: 'B' }], local = [{ id: 'a', text: 'Edit' }, base[1]], incoming = [base[1]];
  const conflicts = [], result = mergeValue(base, local, incoming, 'topics', {}, conflicts);
  assert.equal(conflicts.length, 1); assert.equal(result.find(v => v.id === 'a').text, 'Edit');
  const resolved = mergeValue(base, local, incoming, 'topics', { [conflicts[0].path]: 'incoming' }, []);
  assert.deepEqual(resolved.map(v => v.id), ['b']);
});

test('game HTTP server uses applied content, denies bank/API to players and pins current session', async t => {
  const { w, source, directory, write, edit } = await fixture(t);
  await write('server.js', await fs.readFile(path.join(repo, 'server.js')));
  for (const name of ['core/room-state.cjs', 'core/turns.js']) await write(name, await fs.readFile(path.join(repo, name)));
  await fs.cp(path.join(repo, 'studio'), path.join(source, 'studio'), { recursive: true });
  for (const name of ['index.html', 'player.html', 'theme.css']) await write('games/polnoch/' + name, 'fixture');
  await write('games/polnoch/content.js', "const gameContent = {id:'polnoch',quiz:[],finalClue:['F','Q','A']};");
  await edit('topic-0-100', { answer: 'Applied HTTP answer' });
  await w.apply((await w.get()).revision.id);
  const catalog = spawnSync(process.execPath, [path.join(source, 'studio/server.cjs'), '--catalog'], { env: { ...process.env, TRIVIA_STUDIO_HOME: directory }, encoding: 'utf8' });
  assert.equal(catalog.status, 0, catalog.stderr); assert.equal(JSON.parse(catalog.stdout).sets[0].id, 'test-set');
  const game = spawn(process.execPath, [path.join(source, 'server.js')], { env: { ...process.env, PORT: '0', TRIVIA_STUDIO_HOME: directory, TRIVIA_LAUNCHER: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(game, 'close'); t.after(async () => { game.kill(); await exited; });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Game startup timeout')), 15000);
    let output = '', errors = '';
    game.stderr.on('data', chunk => { errors += chunk; });
    game.once('exit', code => { clearTimeout(timer); reject(new Error('Game exited: ' + code + ' ' + errors)); });
    game.stdout.on('data', chunk => { output += chunk; const match = output.match(/http:\/\/127\.0\.0\.1:\d+\/host\?key=[a-f0-9-]+/); if (match) { clearTimeout(timer); resolve(match[0]); } });
  });
  const origin = new URL(url).origin;
  const login = await fetch(url, { redirect: 'manual' }), cookie = login.headers.get('set-cookie').split(';')[0];
  const js = () => fetch(origin + '/games/polnoch/questions.js', { headers: { cookie } }).then(r => r.text());
  const before = await js(); assert.match(before, /Applied HTTP answer/);
  // Exercise the managed game using the applied catalog, not only its JS projection.
  const post = async (route,body,status=200)=>{const response=await fetch(origin+'/api/'+route,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify(body)});assert.equal(response.status,status,route);return response.json();};
  const players=[];
  for(const name of ['One','Two']){const player=await post('join',{name});players.push(player);await post('ready',{token:player.token,ready:true});}
  await post('host',{action:'start'});
  await post('host',{action:'init-board',setup:{setId:'test-set',background:null,cardCount:25,roundCount:1}});
  await post('host',{action:'question',id:'applied',version:0,eligible:[0,1],context:{kind:'regular',cardId:0,cardKey:'topic-0-100',label:'Applied',price:100,miss:0,deductOnMiss:true}});
  await post('buzz',{id:'applied',token:players[0].token});
  await post('host',{action:'judge',id:'applied',player:0,correct:true});
  const settled=await post('host',{action:'settle',id:'applied',version:0});
  assert.deepEqual(settled.board.game.scores,[100,0]);
  await edit('topic-0-100', { answer: 'Unapplied working answer' });
  assert.equal(await js(), before);
  await assert.rejects(w.apply((await w.get()).revision.id), { code: 'conflict' });
  for (const route of ['/question-bank/bank.json', '/studio/api/v1/workspace', '/games/polnoch/questions.js']) assert.equal((await fetch(origin + route)).status, 404);
  assert.equal((await fetch(origin + '/question-bank/media/topics/cover.svg')).status, 200);
});

test('new media requires publication credits and corrupt active pointer cannot switch game data', async t => {
  const { w, directory } = await fixture(t);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWL6z8DwHwAAAP//A3ONEwAAAAZJREFUAwAFCgIByRpMngAAAABJRU5ErkJggg==', 'base64');
  const upload = await w.stageUpload(png, 'image/png', 'question', (await w.get()).revision.id);
  await w.commands({ baseRevision: (await w.get()).revision.id, commands: [{ type: 'attachMedia', entityId: 'topic-0-100', role: 'clue', uploadId: upload.id, alt: 'Clue' }] });
  await assert.rejects(w.exportPackage({ baseRevision: (await w.get()).revision.id, mode: 'publishable' }), { code: 'schema' });
  assert.ok(await w.exportPackage({ baseRevision: (await w.get()).revision.id, mode: 'draft' }));
  await w.commands({ baseRevision: (await w.get()).revision.id, commands: [{ type: 'attachMedia', entityId: 'topic-0-100', role: 'clue', path: upload.path, alt: 'Clue', credit: { origin: 'original', author: 'Author', source: 'Own work', license: 'CC0' } }] });
  assert.ok(await w.exportPackage({ baseRevision: (await w.get()).revision.id, mode: 'publishable', selfContained: true }));
  await w.apply((await w.get()).revision.id);
  const pointer = JSON.parse(await fs.readFile(path.join(directory, 'active.json'), 'utf8'));
  pointer.hash = '0'.repeat(64); await fs.writeFile(path.join(directory, 'active.json'), JSON.stringify(pointer));
  await assert.rejects(w.get(), { code: 'corrupt' });
});

const { existsSync } = require('node:fs');
const browserCoverage = require('./browser-coverage.cjs');
const { setTimeout: delay } = require('node:timers/promises');
const browser = process.env.TRIVIA_BROWSER || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
test('Chromium validates, applies, exports and imports through the editor', { skip: !browser && !process.env.CI, timeout: 60000 }, async t => {
  const { w, bank } = await fixture(t), studio = await startStudio({ workspace: w }); t.after(() => studio.close());
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-transfer-chrome-'));
  const chrome = spawn(browser, ['--headless', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  const exited = once(chrome, 'close'); let socket, coveragePage;
  t.after(async () => { try { if (coveragePage) await browserCoverage.flush(coveragePage); } finally { socket?.close(); chrome.kill(); await exited; await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } });
  const wait = async fn => { const end = Date.now() + 20000; while (Date.now() < end) { if (await fn()) return; await delay(60); } assert.fail('UI timed out'); };
  let port;
  await wait(async () => { try { port = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim(); return port; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } });
  const tabs = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  socket = new WebSocket(tabs.find(x => x.type === 'page').webSocketDebuggerUrl); await once(socket, 'open');
  let seq = 0; const pending = new Map();
  socket.addEventListener('message', e => { const m = JSON.parse(e.data), p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } });
  const call = (method, params = {}) => new Promise((resolve, reject) => { pending.set(++seq, { resolve, reject }); socket.send(JSON.stringify({ id: seq, method, params })); });
  const ev = async expression => { const r = await call('Runtime.evaluate', { expression, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result.value; };
  const click = async expr => { await wait(() => ev('Boolean(' + expr + ')')); await ev(expr + '.click()'); };
  coveragePage = { call }; await browserCoverage.start(coveragePage);
  await call('Page.navigate', { url: studio.loginUrl }); await wait(() => ev('document.querySelector(".stats")!==null'));
  await ev('window.confirm=()=>true');
  await click('document.querySelector("[data-view=transfer]")');
  const btn = text => 'Array.from(document.querySelectorAll("main button")).find(b=>b.textContent===' + JSON.stringify(text) + ')';
  await click(btn('Проверить готовность')); await wait(() => ev('document.querySelector("#transfer-report").textContent.includes("Готово к применению")'));
  await click(btn('Применить к следующей игре')); await wait(async () => Boolean((await w.get()).active));
  await click(btn('Создать экспорт')); await wait(() => ev('Boolean(document.querySelector("#transfer-report a[download]"))'));
  assert.ok((await w.get()).lastExport);
  bank.topics[0].questions[0].answer = 'Browser imported';
  const text = serializeContent(bank);
  await ev('(()=>{const dt=new DataTransfer();dt.items.add(new File([' + JSON.stringify(text) + '],"bank.json",{type:"application/json"}));const input=document.getElementById("import-files");input.files=dt.files;input.dispatchEvent(new Event("change"));})()');
  await wait(() => ev('Boolean(document.getElementById("edit-import-path-0"))'));
  await click(btn('Предпросмотр импорта')); await wait(() => ev('Boolean(' + btn('Подтвердить импорт') + ')'));
  await click(btn('Подтвердить импорт')); await wait(async () => (await w.get()).data.bank.topics[0].questions[0].answer === 'Browser imported');
  assert.notEqual((await w.get()).active.id, (await w.get()).revision.id);
});
