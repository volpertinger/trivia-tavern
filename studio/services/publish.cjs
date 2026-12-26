'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { compileQuestionContent } = require('../../core/question-content/compiler.cjs');
const { buildIndexes } = require('../../core/question-content/references.cjs');
const { classified } = require('./editing.cjs');
const { credited } = require('./media.cjs');

function fail(code, message, details) { throw Object.assign(new Error(message), { code, details }); }
function readiness(snapshot, baseline, { publication = false } = {}) {
  const { data, manifest } = snapshot;
  const report = classified(data, manifest.media);
  // Pending themes and archive are retained in the workspace/export, never compiled.
  const playable = { ...data, drafts: [], archive: { schemaVersion: 1, questions: [] }, metadata: null,
    setsByPack: Object.fromEntries(Object.entries(data.setsByPack).map(([pack, doc]) =>
      [pack, { ...doc, sets: doc.sets.filter(set => set.status !== 'draft') }])) };
  const activeIssues = classified(playable, manifest.media).issues;
  const issues = [...report.issues.filter(i => i.severity === 'error' &&
    ['draft.projectionConflict', 'draft.pendingActive', 'draft.cardConflict', 'draft.setConflict', 'id.duplicate', 'metadata.invalid'].includes(i.code)),
    ...activeIssues.filter(i => i.severity === 'error')];
  if (!Object.values(playable.setsByPack).some(doc => doc.sets.length)) issues.push({ severity: 'error', code: 'apply.noSets', message: 'Нет готовых наборов.' });
  if (publication) for (const name of buildIndexes(playable).media.keys()) {
    if (baseline.manifest.media[name] !== manifest.media[name] && !credited(data.metadata?.mediaCredits?.[name]))
      issues.push({ severity: 'error', code: 'media.publicationCredit', entityId: name, message: 'Укажите авторство и лицензию нового медиа.' });
  }
  return { playable, issues, warnings: report.issues.filter(i => i.severity !== 'error') };
}

// Include the consumer contract in active snapshots. A different engine must
// explicitly revalidate/reapply; local content is never assumed compatible.
async function engineHash(source, digest) {
  const names = ['core/question-bank.js', 'core/question-content/compiler.cjs', 'core/question-content/model.cjs',
    'core/question-content/references.cjs', 'core/question-content/validate.cjs'];
  return digest(Buffer.concat(await Promise.all(names.map(name => fs.readFile(path.join(source, name))))));
}

async function liveSessions(root, io) {
  const dir = await io.checked(root, 'sessions', { directory: true, create: true });
  const live = [];
  for (const name of await fs.readdir(dir)) {
    if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
    const entry = JSON.parse((await io.read(dir, name, 8192)).toString('utf8'));
    if (!Number.isInteger(entry.port) || entry.port < 1 || entry.port > 65535) fail('corrupt', 'Invalid session lease');
    const alive = await new Promise(resolve => {
      const socket = net.connect({ host: '127.0.0.1', port: entry.port });
      const done = value => { socket.destroy(); resolve(value); };
      socket.setTimeout(500, () => done(true)); // Uncertain means busy, fail closed.
      socket.once('connect', () => done(true));
      socket.once('error', error => done(error.code !== 'ECONNREFUSED'));
    });
    if (alive) live.push(entry); else await fs.unlink(path.join(dir, name));
  }
  return live;
}

async function beginGameSession({ directory, source }) {
  // Match openWorkspace: a Windows installation may be addressed by its 8.3 name.
  source = await fs.realpath(source);
  const { _storage: io, workspaceDirectory } = require('./workspace.cjs');
  const root = await io.initRoot(directory ?? workspaceDirectory());
  const socket = net.createServer(connection => connection.destroy());
  await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
  const id = randomUUID();
  try {
    // Multiple game servers may coexist; each owns a live OS socket. Crashed
    // processes cannot leave a permanently busy lock behind.
    let selected;
    for (let attempt = 0; ; attempt++) {
      try {
        selected = await io.writerLock(root, async () => {
          const dir = await io.checked(root, 'sessions', { directory: true, create: true });
          const active = await readActive(root, source, io);
          await io.durableWrite(path.join(dir, id + '.json'), JSON.stringify({ id, port: socket.address().port }));
          return active;
        });
        break;
      } catch (error) {
        if (error.code !== 'busy' || attempt >= 100) throw error;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
    return { active: selected, close: () => socket.close() };
  } catch (error) { socket.close(); throw error; }
}

async function readActive(root, source, io, { catalog = false } = {}) {
  const bytes = await io.read(root, 'active.json', 8192).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (!bytes) return null;
  const pointer = JSON.parse(bytes.toString('utf8'));
  if (pointer.schemaVersion !== 1 || !/^[a-f0-9-]{36}$/.test(pointer.id ?? '') || pointer.engineHash !== await engineHash(source, io.digest))
    fail('schema', 'Применённая ревизия требует повторной проверки в Studio.');
  const snapshot = await io.loadSnapshot(root, 'revision', pointer.id, { verifyMedia: !catalog });
  if (snapshot.manifest.hash !== pointer.hash) fail('corrupt', 'Active pointer checksum mismatch');
  const baseline = await io.loadSnapshot(root, 'baseline', snapshot.manifest.baselineId);
  const supplied = await io.discover(source);
  const currentFiles = Object.fromEntries(Object.entries(supplied).map(([name, bytes]) => [name, io.digest(bytes)]));
  if (JSON.stringify(Object.entries(currentFiles).sort()) !== JSON.stringify(Object.entries(baseline.manifest.files).sort()))
    fail('schema', 'Поставляемый банк обновился. Согласуйте базовую версию в Studio и примените ревизию снова.');
  for (const [name, hash] of Object.entries(baseline.manifest.media)) {
    const bytes = await io.read(source, name, 20 * 1024 * 1024).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!bytes || io.digest(bytes) !== hash) fail('schema', 'Поставляемые медиа обновились. Согласуйте baseline в Studio.');
  }
  const report = readiness(snapshot, baseline);
  if (report.issues.length) fail('schema', 'Active snapshot is not playable', report.issues);
  if (catalog) return { id: pointer.id, setsByPack: report.playable.setsByPack };
  // Pin JS and every media byte before opening the public listener.
  const generated = new Map(), media = new Map();
  for (const [pack, sets] of Object.entries(report.playable.setsByPack)) {
    const output = compileQuestionContent(report.playable.bank, sets);
    generated.set('/games/' + pack + '/questions.js', Buffer.from(output.questionsJs));
    generated.set('/games/' + pack + '/question-sets.js', Buffer.from(output.questionSetsJs));
  }
  for (const name of buildIndexes(report.playable).media.keys()) {
    const hash = snapshot.manifest.media[name];
    const value = await io.read(root, 'media/' + hash, 20 * 1024 * 1024);
    if (io.digest(value) !== hash) fail('corrupt', 'Active media checksum mismatch');
    media.set('/' + name, value);
  }
  return { id: pointer.id, generated, media, setsByPack: report.playable.setsByPack };
}

async function resolveGameSets({ source, directory, pack = 'polnoch' }) {
  const { _storage: io, workspaceDirectory } = require('./workspace.cjs');
  if (!/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(pack)) fail('bad_request', 'Invalid game pack');
  source = await fs.realpath(source);
  const root = directory ?? workspaceDirectory();
  const stat = await fs.lstat(root).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (stat?.isSymbolicLink() || stat && !stat.isDirectory()) fail('unsafe_path', 'Invalid workspace directory');
  const active = stat ? await readActive(await fs.realpath(root), source, io, { catalog: true }) : null;
  return active?.setsByPack[pack] ?? JSON.parse((await io.read(source, 'games/' + pack + '/questions/sets.json')).toString('utf8'));
}

module.exports = { readiness, engineHash, liveSessions, beginGameSession, readActive, resolveGameSets };
