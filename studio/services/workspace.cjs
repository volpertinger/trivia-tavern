'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { createHash, randomUUID } = require('node:crypto');
const { parseContent, serializeContent, validId, record } = require('../../core/question-content/model.cjs');
const { buildIndexes } = require('../../core/question-content/references.cjs');
const { validateContent } = require('../../core/question-content/validate.cjs');
const { inspectImage } = require('./media.cjs');
const {setDiff}=require('./set-builder.cjs');
const { planEdits, classified, blocking } = require('./editing.cjs');
const { isDeepStrictEqual: same } = require('node:util');
const { readiness, engineHash, liveSessions } = require('./publish.cjs');
const transfer = require('./import-export.cjs');

const SHA = /^[a-f0-9]{64}$/;
const REV = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const MAX_JSON = 8 * 1024 * 1024;
const MAX_MEDIA = 20 * 1024 * 1024;
const MAX_REVISIONS = 20;
const MAX_BLOBS = 2 * 1024 ** 3;
const digest = data => createHash('sha256').update(data).digest('hex');
const stable = data => Object.fromEntries(Object.entries(data).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
const jsonPath = value => typeof value === 'string' && (/^question-bank\/(bank|additional-questions|editor-metadata)\.json$/.test(value) ||
  /^question-bank\/drafts\/[a-z0-9]+(?:[-_][a-z0-9]+)*\.json$/.test(value) ||
  /^games\/[a-z0-9]+(?:[-_][a-z0-9]+)*\/questions\/sets\.json$/.test(value));
const mediaPath = value => typeof value === 'string' && /^(?:question-bank\/media\/(?:topics|questions|polnoch|demo)|games\/[a-z0-9_-]+\/(?:assets|media))\/[a-zA-Z0-9_-]+\.(?:png|jpe?g|webp|svg)$/i.test(value);
const notFound = error => error?.code === 'ENOENT';
class WorkspaceError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function workspaceDirectory({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (env.TRIVIA_STUDIO_HOME) return path.resolve(env.TRIVIA_STUDIO_HOME);
  const base = platform === 'win32' ? env.LOCALAPPDATA || path.join(home, 'AppData', 'Local') :
    platform === 'darwin' ? path.join(home, 'Library', 'Application Support') :
      env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.join(home, '.local', 'share');
  return path.join(base, 'TriviaTavern', 'question-studio');
}

// All paths below a resolved root must be ordinary filesystem objects. No
// symlinks, junctions or caller-controlled absolute paths are accepted.
function segments(relative) {
  if (typeof relative !== 'string' || !relative.split('/').every(part => /^[a-zA-Z0-9_.-]+$/.test(part) && part !== '.' && part !== '..')) {
    throw new WorkspaceError('unsafe_path', 'Unsafe relative path');
  }
  return relative.split('/');
}
async function checked(root, relative, { directory = false, create = false } = {}) {
  const parts = segments(relative);
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    const dir = i < parts.length - 1 || directory;
    if (create && dir) await fs.mkdir(current, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink() || (dir ? !stat.isDirectory() : !stat.isFile())) throw new WorkspaceError('unsafe_path', 'Unexpected filesystem object');
    const resolved = await fs.realpath(current);
    if (path.relative(current, resolved) !== '') throw new WorkspaceError('unsafe_path', 'Filesystem redirection is not allowed');
  }
  return current;
}
async function read(root, relative, max = MAX_JSON) {
  const file = await checked(root, relative);
  const handle = await fs.open(file, constants.O_RDONLY | (process.platform === 'win32' ? 0 : (constants.O_NOFOLLOW ?? 0)));
  try {
    const stat = await handle.stat();
    const actual = await fs.lstat(file);
    if (!stat.isFile() || actual.isSymbolicLink() || stat.dev !== actual.dev || stat.ino !== actual.ino ||
        path.relative(file, await fs.realpath(file)) !== '') throw new WorkspaceError('unsafe_path', 'Filesystem redirection is not allowed');
    if (stat.size > max) throw new WorkspaceError('size_limit', 'File exceeds size limit');
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const result = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!result.bytesRead) break;
      offset += result.bytesRead;
    }
    if (offset !== stat.size) throw new WorkspaceError('corrupt', 'File size changed during read');
    return bytes.subarray(0, offset);
  } finally { await handle.close(); }
}
async function optionalDirectory(root, relative) {
  return checked(root, relative, { directory: true }).catch(error => { if (notFound(error)) return null; throw error; });
}
async function durableWrite(file, bytes) {
  const handle = await fs.open(file, 'wx', 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); }
  finally { await handle.close(); }
}
async function syncDirectory(directory) {
  // Windows cannot fsync a directory through Node; rename preserves the old
  // pointer on failure. POSIX fsync additionally orders directory metadata.
  if (process.platform === 'win32') return;
  const handle = await fs.open(directory, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}
async function replacePointer(root, name, value) {
  const target = path.join(root, name);
  // Check any existing pointer rather than following a link.
  await checked(root, name).catch(error => { if (!notFound(error)) throw error; });
  const temporary = path.join(root, '.pointer-' + randomUUID());
  try {
    await durableWrite(temporary, serializeContent(value));
    await fs.rename(temporary, target);
    await syncDirectory(root);
  } finally { await fs.unlink(temporary).catch(error => { if (!notFound(error)) throw error; }); }
}
async function initRoot(directory) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new WorkspaceError('unsafe_path', 'Workspace must be a regular directory');
  return fs.realpath(directory);
}

// A short-lived OS-owned exclusive loopback socket serializes writers across
// processes without stale PID/lock-file races after a crash. Port collisions
// fail closed (no files are changed); no workspace data traverses this socket.
async function writerLock(root, work) {
  const key = process.platform === 'win32' ? root.toLowerCase() : root;
  const port = 12000 + parseInt(digest(key).slice(0, 8), 16) % 8000;
  const lock = net.createServer(socket => socket.destroy());
  try {
    await new Promise((resolve, reject) => {
      lock.once('error', reject);
      lock.listen({ host: '127.0.0.1', port, exclusive: true }, resolve);
    });
  } catch (error) {
    if (error.code === 'EADDRINUSE' || error.code === 'EACCES') throw new WorkspaceError('busy', 'Workspace writer is busy; retry shortly');
    throw error;
  }
  try { return await work(); }
  finally { await new Promise(resolve => lock.close(resolve)); }
}

function decodeDocuments(documents) {
  const data = { bank: null, archive: null, drafts: [], setsByPack: {}, metadata: null };
  for (const [name, bytes] of Object.entries(documents)) {
    if (!jsonPath(name)) throw new WorkspaceError('unsafe_path', 'Unsupported document');
    const value = parseContent(typeof bytes === 'string' ? bytes : new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (name === 'question-bank/bank.json') data.bank = value;
    else if (name === 'question-bank/additional-questions.json') data.archive = value;
    else if (name === 'question-bank/editor-metadata.json') data.metadata = value;
    else if (name.startsWith('question-bank/drafts/')) data.drafts.push(value);
    else data.setsByPack[name.split('/')[1]] = value;
  }
  if (data.bank?.schemaVersion !== 1 || !Array.isArray(data.bank.topics) ||
      data.archive?.schemaVersion !== 1 || !Array.isArray(data.archive.questions) || !Object.keys(data.setsByPack).length ||
      !Object.values(data.setsByPack).every(doc => doc?.schemaVersion === 1 && Array.isArray(doc.sets)) ||
      !data.drafts.every(doc => doc?.schemaVersion === 1 && Array.isArray(doc.themes)) ||
      (data.metadata !== null && data.metadata?.schemaVersion !== 1)) {
    throw new WorkspaceError('schema', 'Required version 1 documents are missing');
  }
  return data;
}
async function discover(source) {
  const names = ['question-bank/bank.json', 'question-bank/additional-questions.json'];
  if (await checked(source, 'question-bank/editor-metadata.json').catch(error => { if (notFound(error)) return null; throw error; })) names.push('question-bank/editor-metadata.json');
  const drafts = await optionalDirectory(source, 'question-bank/drafts');
  if (drafts) for (const name of (await fs.readdir(drafts)).sort()) {
    if (jsonPath('question-bank/drafts/' + name)) names.push('question-bank/drafts/' + name);
  }
  const games = await checked(source, 'games', { directory: true });
  for (const pack of (await fs.readdir(games)).sort().filter(validId)) {
    const name = 'games/' + pack + '/questions/sets.json';
    if (await checked(source, name).catch(error => { if (notFound(error)) return null; throw error; })) names.push(name);
  }
  if (names.length > 1000) throw new WorkspaceError('size_limit', 'Too many documents');
  const documents = {};
  let total = 0;
  for (const name of names.sort()) {
    const bytes = await read(source, name);
    total += bytes.length;
    if (total > 32 * 1024 * 1024) throw new WorkspaceError('size_limit', 'Documents exceed total size limit');
    documents[name] = bytes;
  }
  return documents;
}
function manifestHash(manifest) {
  const { hash, ...fields } = manifest;
  return digest(JSON.stringify(fields));
}
function validateManifest(manifest, id, kind) {
  if (!record(manifest) || manifest.schemaVersion !== 1 || manifest.kind !== kind || manifest.id !== id ||
      !SHA.test(manifest.hash ?? '') || manifestHash(manifest) !== manifest.hash ||
      !record(manifest.files) || !record(manifest.media) ||
      Object.keys(manifest.files).length > 1000 || Object.keys(manifest.media).length > 10000 ||
      !Object.entries(manifest.files).every(([name, hash]) => jsonPath(name) && typeof hash === 'string' && SHA.test(hash)) ||
      !Object.entries(manifest.media).every(([name, hash]) => mediaPath(name) && typeof hash === 'string' && SHA.test(hash)) ||
      !Number.isFinite(Date.parse(manifest.createdAt)) ||
      (kind === 'revision' && (!SHA.test(manifest.baselineId ?? '') ||
        (manifest.parent !== null && !REV.test(manifest.parent ?? '')) ||
        (manifest.restoredFrom !== null && !REV.test(manifest.restoredFrom ?? ''))))) {
    throw new WorkspaceError('corrupt', 'Invalid snapshot manifest');
  }
  if (kind === 'baseline' && id !== digest(JSON.stringify({ files: manifest.files, media: manifest.media }))) {
    throw new WorkspaceError('corrupt', 'Invalid baseline fingerprint');
  }
  return manifest;
}
async function loadSnapshot(root, kind, id, { verifyMedia = true } = {}) {
  if (!(kind === 'baseline' ? SHA : REV).test(id ?? '')) throw new WorkspaceError('corrupt', 'Invalid snapshot ID');
  const relative = (kind === 'baseline' ? 'baseline/' : 'revisions/') + id;
  const manifest = validateManifest(parseContent((await read(root, relative + '/manifest.json')).toString('utf8')), id, kind);
  const documents = {};
  for (const [name, hash] of Object.entries(manifest.files)) {
    const bytes = await read(root, relative + '/' + name);
    if (digest(bytes) !== hash) throw new WorkspaceError('corrupt', 'Snapshot document checksum mismatch');
    documents[name] = bytes;
  }
  const data = decodeDocuments(documents);
  if (verifyMedia) for (const hash of new Set(Object.values(manifest.media))) {
    if (digest(await read(root, 'media/' + hash, MAX_MEDIA)) !== hash) throw new WorkspaceError('corrupt', 'Media checksum mismatch');
  }
  return { manifest, documents, data };
}
async function stageSnapshot(root, kind, fields, documents) {
  const manifest = { schemaVersion: 1, kind, ...fields };
  manifest.hash = manifestHash(manifest);
  const parent = await checked(root, kind === 'baseline' ? 'baseline' : 'revisions', { directory: true });
  const stage = path.join(parent, '.stage-' + randomUUID());
  await fs.mkdir(stage, { mode: 0o700 });
  // Abandoned staging directories are intentionally ignored by recovery.
  for (const [name, bytes] of Object.entries(documents)) {
    if (!jsonPath(name) || digest(bytes) !== manifest.files[name]) throw new WorkspaceError('corrupt', 'Snapshot documents do not match manifest');
    const dir = name.split('/').slice(0, -1).join('/');
    await checked(stage, dir, { directory: true, create: true });
    await durableWrite(path.join(stage, ...segments(name)), bytes);
    // Persist directory entries along the staged path before publishing.
    const parents = dir.split('/');
    for (let depth = parents.length; depth > 0; depth--) await syncDirectory(path.join(stage, ...parents.slice(0, depth)));
  }
  await durableWrite(path.join(stage, 'manifest.json'), serializeContent(manifest));
  // Verify the bytes that will become visible before the atomic rename.
  for (const [name, hash] of Object.entries(manifest.files)) {
    if (digest(await read(stage, name)) !== hash) throw new WorkspaceError('corrupt', 'Staged checksum mismatch');
  }
  await syncDirectory(stage);
  await fs.rename(stage, path.join(parent, manifest.id));
  await syncDirectory(parent);
  return manifest;
}
async function collectBaseline(root, source) {
  const documents = await discover(source);
  const data = decodeDocuments(documents);
  const indexes = buildIndexes(data);
  const files = stable(Object.fromEntries(Object.entries(documents).map(([name, bytes]) => [name, digest(bytes)])));
  const media = {};
  const blobDir = await checked(root, 'media', { directory: true });
  let size = 0;
  for (const entry of await fs.readdir(blobDir)) {
    if (SHA.test(entry)) size += (await fs.stat(await checked(root, 'media/' + entry))).size;
  }
  for (const name of [...indexes.media.keys()].sort()) {
    if (!mediaPath(name)) throw new WorkspaceError('unsafe_path', 'Invalid indexed media path');
    const bytes = await read(source, name, MAX_MEDIA).catch(error => { if (notFound(error)) return null; throw error; });
    if (!bytes) continue; // Explicit absent files become domain issues.
    const hash = digest(bytes);
    media[name] = hash;
    const previous = await read(root, 'media/' + hash, MAX_MEDIA).catch(error => { if (notFound(error)) return null; throw error; });
    if (previous && digest(previous) === hash) continue;
    if (!previous && size + bytes.length > MAX_BLOBS) throw new WorkspaceError('size_limit', 'Media storage limit reached');
    const temp = path.join(blobDir, '.blob-' + randomUUID());
    try {
      await durableWrite(temp, bytes);
      await fs.rename(temp, path.join(blobDir, hash));
      await syncDirectory(blobDir);
      if (!previous) size += bytes.length;
    } finally { await fs.unlink(temp).catch(error => { if (!notFound(error)) throw error; }); }
  }
  const id = digest(JSON.stringify({ files, media }));
  const existing = await loadSnapshot(root, 'baseline', id, { verifyMedia: false }).catch(async error => {
    if (error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'unsafe_path') throw error;
    const damaged = await optionalDirectory(root, 'baseline/' + id);
    if (damaged) await fs.rename(damaged, path.join(root, 'baseline', '.corrupt-' + randomUUID()));
    return null;
  });
  if (existing) return existing;
  await stageSnapshot(root, 'baseline', { id, createdAt: new Date().toISOString(), files, media }, documents);
  return loadSnapshot(root, 'baseline', id, { verifyMedia: false });
}
async function revisions(root) {
  const dir = await checked(root, 'revisions', { directory: true });
  const result = [];
  for (const id of (await fs.readdir(dir)).filter(name => REV.test(name))) {
    try {
      const snapshot = await loadSnapshot(root, 'revision', id, { verifyMedia: false });
      result.push(snapshot.manifest);
    } catch (error) {
      if (error?.code === 'EACCES' || error?.code === 'EPERM') throw error;
      // Corrupt revisions are never selected, nor are they silently deleted.
    }
  }
  return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}
async function currentSnapshot(root, baseline, { initialize = true, verifyMedia = true } = {}) {
  let pointer, hadPointer = false;
  try { const bytes = await read(root, 'current.json'); hadPointer = true; pointer = parseContent(bytes.toString('utf8')); }
  catch (error) { if (error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'unsafe_path') throw error; }
  if (pointer?.schemaVersion === 1 && REV.test(pointer.id ?? '')) {
    try {
      const snapshot = await loadSnapshot(root, 'revision', pointer.id, { verifyMedia });
      if (snapshot.manifest.hash !== pointer.hash) throw new WorkspaceError('corrupt', 'Pointer checksum mismatch');
      await loadSnapshot(root, 'baseline', snapshot.manifest.baselineId, { verifyMedia: false });
      return { snapshot, recovery: null };
    } catch (error) { if (error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'unsafe_path') throw error; }
  }
  if (!initialize) throw new WorkspaceError('corrupt', 'Current revision unavailable');
  for (const manifest of await revisions(root)) {
    try {
      const snapshot = await loadSnapshot(root, 'revision', manifest.id);
      await loadSnapshot(root, 'baseline', manifest.baselineId, { verifyMedia: false });
      await replacePointer(root, 'current.json', { schemaVersion: 1, id: manifest.id, hash: manifest.hash });
      return { snapshot, recovery: 'Recovered last valid revision' };
    } catch (error) { if (error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'unsafe_path') throw error; }
  }
  const manifest = await createRevision(root, baseline, null, null);
  return { snapshot: await loadSnapshot(root, 'revision', manifest.id), recovery: hadPointer ? 'Previous revision invalid; initialized from supplied baseline' : null };
}
async function createRevision(root, source, parent, restoredFrom, receipt = null) {
  const id = randomUUID();
  for (const hash of new Set(Object.values(source.manifest.media))) {
    if (digest(await read(root, 'media/' + hash, MAX_MEDIA)) !== hash) throw new WorkspaceError('corrupt', 'Media checksum mismatch');
  }
  const previous = parent ? await loadSnapshot(root, 'revision', parent, { verifyMedia: false }) : null;
  const createdAt = new Date(Math.max(Date.now(), previous ? Date.parse(previous.manifest.createdAt) + 1 : 0)).toISOString();
  const baselineId = source.manifest.kind === 'baseline' ? source.manifest.id : source.manifest.baselineId;
  const manifest = await stageSnapshot(root, 'revision', { id, baselineId, createdAt,
    parent, restoredFrom, files: source.manifest.files, media: source.manifest.media, ...(receipt ? {receipt} : {}) }, source.documents);
  await replacePointer(root, 'current.json', { schemaVersion: 1, id, hash: manifest.hash });
  return manifest;
}
function summarize(manifest) {
  return { id: manifest.id, baselineId: manifest.baselineId ?? manifest.id, createdAt: manifest.createdAt,
    hash: manifest.hash, restoredFrom: manifest.restoredFrom ?? null };
}
async function openWorkspace({ directory = workspaceDirectory(), source = path.resolve(__dirname, '../..') } = {}) {
  const install = await fs.realpath(source);
  function outside(candidate) {
    const relative = path.relative(install, candidate);
    if (relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
      throw new WorkspaceError('unsafe_path', 'Workspace cannot be inside the installation');
    }
  }
  outside(path.resolve(directory));
  // Resolve the existing ancestor before creating anything (junctions and
  // symlinks may otherwise redirect an apparently outside path).
  let ancestor = path.resolve(directory);
  while (true) {
    try {
      const resolved = await fs.realpath(ancestor);
      outside(path.resolve(resolved, path.relative(ancestor, path.resolve(directory))));
      break;
    } catch (error) {
      if (!notFound(error)) throw error;
      const parent = path.dirname(ancestor);
      if (parent === ancestor) throw error;
      ancestor = parent;
    }
  }
  const root = await initRoot(directory);
  outside(root);
  const initialized = await writerLock(root, async () => {
    for (const name of ['baseline', 'revisions', 'media']) await checked(root, name, { directory: true, create: true });
    const baseline = await collectBaseline(root, install);
    return { baseline, ...await currentSnapshot(root, baseline) };
  });
  let current = initialized.snapshot;
  let recovery = initialized.recovery;
  const baseline = initialized.baseline;
  let queue = Promise.resolve();
  function serial(work) {
    const pending = queue.then(() => writerLock(root, work));
    queue = pending.catch(() => {});
    return pending;
  }
  async function refresh() {
    const found = await currentSnapshot(root, baseline, { initialize: false, verifyMedia: false });
    current = found.snapshot;
    return current;
  }
  const journalRoot = await checked(root,'journals',{directory:true,create:true});
  const uploadRoot = await checked(root,'uploads',{directory:true,create:true});
  async function config(){
    const value=await read(root,'editor-config.json',8192).catch(e=>{if(notFound(e))return null;throw e;});
    if(!value)return {revisionLimit:MAX_REVISIONS};
    const parsed=parseContent(value.toString('utf8'));
    if(!Number.isInteger(parsed.revisionLimit)||parsed.revisionLimit<20||parsed.revisionLimit>100)throw new WorkspaceError('corrupt','Invalid editor config');
    return parsed;
  }
  async function capacity(bytes){
    const history=await revisions(root), {revisionLimit}=await config();
    if(history.length>=revisionLimit)throw new WorkspaceError('size_limit','Revision limit reached; history retained');
    let total=bytes;
    for(const revision of history)for(const name of Object.keys(revision.files)){
      const file=await checked(root,'revisions/'+revision.id+'/'+name);total+=(await fs.stat(file)).size;
    }
    if(total>512*1024*1024)throw new WorkspaceError('size_limit','JSON snapshot limit reached; history retained');
  }
  function stale(base){
    if(base!==current.manifest.id)throw Object.assign(new WorkspaceError('conflict','Рабочая ревизия изменилась; обновите данные'),{details:{latestRevision:current.manifest.id,baseRevision:base}});
  }
  function requireBase(base) {
    if (typeof base !== 'string' || !REV.test(base)) throw new WorkspaceError('bad_request', 'A revision ID is required');
  }
  function envelope(body){
    if(!record(body)||!Object.keys(body).every(k=>['baseRevision','commands','requestId'].includes(k))||
      typeof body.baseRevision!=='string'||!REV.test(body.baseRevision)||!Array.isArray(body.commands)||!body.commands.length||body.commands.length>50||
      (body.requestId!==undefined&&(typeof body.requestId!=='string'||!REV.test(body.requestId))))throw new WorkspaceError('bad_request','Invalid command envelope');
    const fingerprint=digest(JSON.stringify({baseRevision:body.baseRevision,commands:body.commands}));
    return {...body,fingerprint,requestId:body.requestId??fingerprint};
  }
  function documentsFor(plan){
    const documents={...current.documents};
    const data=plan.data;
    if(!same(data.bank,current.data.bank))documents['question-bank/bank.json']=Buffer.from(serializeContent(data.bank));
    const draftNames=Object.keys(current.documents).filter(name=>name.startsWith('question-bank/drafts/'));
    for(const [index,draft] of data.drafts.entries()){
      if(!same(draft,current.data.drafts[index]))documents[draftNames[index]??('question-bank/drafts/'+draft.id+'.json')]=Buffer.from(serializeContent(draft));
    }
    for(const [pack,doc] of Object.entries(data.setsByPack))if(!same(doc,current.data.setsByPack[pack]))documents['games/'+pack+'/questions/sets.json']=Buffer.from(serializeContent(doc));
    if(!same(data.archive,current.data.archive))documents['question-bank/additional-questions.json']=Buffer.from(serializeContent(data.archive));
    if(!same(data.metadata,current.data.metadata))documents['question-bank/editor-metadata.json']=Buffer.from(serializeContent(data.metadata));
    let total=0;
    for(const bytes of Object.values(documents)){total+=bytes.length;if(bytes.length>MAX_JSON||total>32*1024*1024)throw new WorkspaceError('size_limit','Documents exceed limit');}
    return {documents,total};
  }
  function resultFor(plan,revision){return {revision,mappings:plan.mappings,changes:plan.changes,dependencies:plan.dependencies,setDiff:plan.setDiff,issues:plan.issues,changed:plan.changed};}
  async function journalList(){
    const entries=[];
    for(const name of (await fs.readdir(journalRoot)).filter(n=>REV.test(n.slice(0,-5))&&n.endsWith('.json'))){
      const value=parseContent((await read(journalRoot,name,256*1024)).toString('utf8'));
      if(value&&REV.test(value.id??'')&&value.body)entries.push(value);
    }
    return entries.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  }
  function uploadId(id){if(typeof id!=='string'||!REV.test(id))throw new WorkspaceError('bad_request','Invalid upload ID');return id;}
  async function uploadInfo(id){
    await checked(root,'uploads',{directory:true});uploadId(id);
    const bytes=await read(uploadRoot,id+'.json',8192).catch(e=>{if(notFound(e))throw new WorkspaceError('not_found','Upload not found');throw e;});
    const value=parseContent(bytes.toString('utf8'));
    if(value.id!==id||!['cover','question'].includes(value.kind)||!SHA.test(value.hash??'')||
      !['.png','.jpg','.webp'].includes(value.extension)||value.path!=='question-bank/media/'+(value.kind==='cover'?'topics':'questions')+'/studio-'+id+value.extension)
      throw new WorkspaceError('corrupt','Invalid upload descriptor');
    return value;
  }
  async function uploadBytes(id){
    const info=await uploadInfo(id),bytes=await read(uploadRoot,id+'.bin',MAX_MEDIA);
    const shape=inspectImage(bytes,info.mime);
    if(digest(bytes)!==info.hash||!Object.keys(shape).every(k=>shape[k]===info[k]))throw new WorkspaceError('corrupt','Upload checksum mismatch');
    return {info,bytes};
  }
  async function uploadList(){
    await checked(root,'uploads',{directory:true});
    const list=[],names=await fs.readdir(uploadRoot),known=new Set();
    for(const name of names)if(name.endsWith('.json')&&REV.test(name.slice(0,-5))){const id=name.slice(0,-5);known.add(id);list.push(await uploadInfo(id));}
    for(const name of names)if(name.endsWith('.bin')&&REV.test(name.slice(0,-4))&&!known.has(name.slice(0,-4))){const info=await fs.stat(await checked(uploadRoot,name));list.push({id:name.slice(0,-4),incomplete:true,createdAt:info.mtime.toISOString()});}
    return list.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
  }
  async function removeUpload(id){
    await checked(root,'uploads',{directory:true});uploadId(id);
    // Remove only the explicitly identified staging files; immutable blobs and revisions are never deleted.
    for(const suffix of ['.json','.bin']){
      const file=await checked(uploadRoot,id+suffix).catch(e=>{if(notFound(e))return null;throw e;});
      if(file)await fs.unlink(file);
    }
    await syncDirectory(uploadRoot);
  }
  async function planFor(request,snapshot=current){
    const uploads={};
    for(const c of request.commands)if(c?.type==='attachMedia'&&c.uploadId&&!Object.hasOwn(uploads,c.uploadId)){
      const {info}=await uploadBytes(c.uploadId);uploads[c.uploadId]=info;
    }
    return planEdits(snapshot.data,request.commands,{media:snapshot.manifest.media,uploads});
  }
  async function installUploads(plan){
    if(!plan.attached.length)return;
    const dir=await checked(root,'media',{directory:true});
    let total=0;for(const name of await fs.readdir(dir))if(SHA.test(name))total+=(await fs.stat(await checked(root,'media/'+name))).size;
    for(const id of plan.attached){
      const {info,bytes}=await uploadBytes(id);
      if(plan.media[info.path]!==info.hash)continue;
      const previous=await read(root,'media/'+info.hash,MAX_MEDIA).catch(e=>{if(notFound(e))return null;throw e;});
      if(previous){if(digest(previous)!==info.hash)throw new WorkspaceError('corrupt','Media checksum mismatch');continue;}
      if(total+bytes.length>MAX_BLOBS)throw new WorkspaceError('size_limit','Media storage limit reached');
      const temp=path.join(dir,'.blob-'+randomUUID());
      try{await durableWrite(temp,bytes);await fs.rename(temp,path.join(dir,info.hash));await syncDirectory(dir);total+=bytes.length;}
      finally{await fs.unlink(temp).catch(e=>{if(!notFound(e))throw e;});}
    }
  }
  const io = { checked, read, digest, jsonPath, mediaPath };
  async function activePointer() {
    const bytes = await read(root, 'active.json', 8192).catch(e => { if (notFound(e)) return null; throw e; });
    if (!bytes) return null;
    const pointer = parseContent(bytes.toString('utf8'));
    const selected = await loadSnapshot(root, 'revision', pointer.id, { verifyMedia: false });
    if (selected.manifest.hash !== pointer.hash) throw new WorkspaceError('corrupt', 'Active pointer checksum mismatch');
    return { ...summarize(selected.manifest), compatible: pointer.engineHash === await engineHash(install, digest) && selected.manifest.baselineId === baseline.manifest.id };
  }
  async function importPlan(body) {
    if (!record(body) || !record(body.choices ?? {}) || Object.values(body.choices ?? {}).some(v => !['local', 'incoming'].includes(v))) throw new WorkspaceError('bad_request', 'Invalid import choices');
    requireBase(body.baseRevision); stale(body.baseRevision);
    if (body.rebase !== undefined && typeof body.rebase !== 'boolean') throw new WorkspaceError('bad_request', 'Invalid rebase mode');
    const inputPackage = body.rebase ? { files: Object.fromEntries(Object.entries(baseline.documents).map(([name, bytes]) => [name, bytes.toString('utf8')])) } : body.package;
    const packet = transfer.decodePackage(inputPackage, io);
    const ancestor = await loadSnapshot(root, 'baseline', body.rebase ? current.manifest.baselineId : packet.manifest?.baselineId ?? current.manifest.baselineId).catch(e => { if (notFound(e)) throw new WorkspaceError('conflict', 'Unknown import baseline'); throw e; });
    const conflicts = [], documents = { ...current.documents }, choices = body.choices ?? {};
    const merge = (a, b, c, at) => transfer.mergeValue(a, b, c, at, choices, conflicts);
    const names = new Set(Object.keys(packet.documents));
    if (packet.manifest || body.rebase) for (const name of Object.keys(ancestor.documents)) names.add(name);
    const decode = bytes => bytes === undefined ? undefined : parseContent(bytes.toString('utf8'));
    for (const name of names) {
      const value = merge(decode(ancestor.documents[name]), decode(current.documents[name]), decode(packet.documents[name]), name);
      if (value === undefined) delete documents[name]; else documents[name] = Buffer.from(serializeContent(value));
    }
    const data = decodeDocuments(documents), media = { ...current.manifest.media }, binaries = new Map();
    const incomingMedia = { ...(body.rebase ? baseline.manifest.media : packet.manifest?.dependencies ?? {}) };
    for (const [name, bytes] of Object.entries(packet.binaries)) {
      incomingMedia[name] = transfer.verifyImportMedia(name, bytes, ancestor, current, io);
      binaries.set(incomingMedia[name], bytes);
    }
    for (const [name, hash] of Object.entries(packet.manifest?.dependencies ?? {})) {
      if (ancestor.manifest.media[name] !== hash || digest(await read(root, 'media/' + hash, MAX_MEDIA)) !== hash) throw new WorkspaceError('schema', 'Missing baseline media dependency');
    }
    for (const [name, hash] of Object.entries(incomingMedia)) {
      const selected = merge(ancestor.manifest.media[name], current.manifest.media[name], hash, 'media/' + name);
      if (selected === undefined) delete media[name]; else media[name] = selected;
    }
    const issues = classified(data, media).issues;
    const errors = blocking(issues, classified(current.data, current.manifest.media).issues);
    const diff = transfer.changes(current.manifest.files, Object.fromEntries(Object.entries(documents).map(([name, bytes]) => [name, digest(bytes)])));
    const planHash = digest(JSON.stringify({ revision: current.manifest.id, package: inputPackage, choices, diff, media, rebase: body.rebase === true }));
    return { documents, data, media, binaries, conflicts, issues, errors, diff, planHash };
  }
  return {
    async validate(baseRevision) {
      requireBase(baseRevision); await refresh(); stale(baseRevision);
      const report = readiness(current, baseline, { publication: true });
      return { revision: summarize(current.manifest), issues: report.issues, warnings: report.warnings, ready: !report.issues.length };
    },
    async apply(baseRevision) {
      requireBase(baseRevision);
      return serial(async () => {
        await refresh(); stale(baseRevision);
        if ((await liveSessions(root, io)).length) throw new WorkspaceError('conflict', 'Остановите игровой сервер перед применением.');
        if (current.manifest.baselineId !== baseline.manifest.id) throw new WorkspaceError('conflict', 'Rebase workspace on the current release before applying');
        const verified = await loadSnapshot(root, 'revision', current.manifest.id);
        const report = readiness(verified, baseline);
        if (report.issues.length) throw Object.assign(new WorkspaceError('schema', 'Revision is not playable'), { details: report.issues });
        // Compilation is validated before changing the pointer.
        const { compileQuestionContent } = require('../../core/question-content/compiler.cjs');
        for (const doc of Object.values(report.playable.setsByPack)) compileQuestionContent(report.playable.bank, doc);
        await replacePointer(root, 'active.json', { schemaVersion: 1, id: verified.manifest.id, hash: verified.manifest.hash, engineHash: await engineHash(install, digest) });
        return { active: await activePointer() };
      });
    },
    async exportPackage(body) {
      requireBase(body?.baseRevision);
      return serial(async () => {
        await refresh(); stale(body?.baseRevision);
        if (!['draft', 'publishable'].includes(body.mode) || (body.selfContained !== undefined && typeof body.selfContained !== 'boolean')) throw new WorkspaceError('bad_request', 'Invalid export mode');
        const snapshot = await loadSnapshot(root, 'revision', current.manifest.id);
        const origin = await loadSnapshot(root, 'baseline', snapshot.manifest.baselineId);
        const report = readiness(snapshot, origin, { publication: true });
        if (body.mode === 'publishable' && report.issues.length) throw Object.assign(new WorkspaceError('schema', 'Export is not publishable'), { details: report.issues });
        const blobs = new Map();
        for (const hash of new Set(Object.values(snapshot.manifest.media))) blobs.set(hash, await read(root, 'media/' + hash, MAX_MEDIA));
        const packet = transfer.exportPackage(snapshot, origin, body, blobs, io, classified(snapshot.data, snapshot.manifest.media).issues);
        // Round-trip validates hashes, paths and schemas before publication.
        const decoded = transfer.decodePackage(packet, io);
        if (!same(decodeDocuments(decoded.documents), snapshot.data)) throw new WorkspaceError('corrupt', 'Export round-trip mismatch');
        const packetBytes = Buffer.from(serializeContent(packet));
        if (packetBytes.length > transfer.MAX_PACKAGE) throw new WorkspaceError('size_limit', 'Export package exceeds limit');
        const exports = await checked(root, 'exports', { directory: true, create: true });
        const names = (await fs.readdir(exports)).filter(name => REV.test(name));
        if (names.length >= 20) throw new WorkspaceError('size_limit', 'Export history limit reached');
        const id = randomUUID(), stage = path.join(exports, '.stage-' + id);
        await fs.mkdir(stage, { mode: 0o700 });
        for (const [name, value] of Object.entries(packet.files)) {
          const dir = path.dirname(name).split(path.sep).join('/');
          if (dir !== '.') await checked(stage, dir, { directory: true, create: true });
          await durableWrite(path.join(stage, ...segments(name)), typeof value === 'string' ? value : Buffer.from(value.data, 'base64'));
        }
        await durableWrite(path.join(stage, 'manifest.json'), serializeContent(packet.manifest));
        await durableWrite(path.join(stage, 'package.json'), packetBytes);
        await syncDirectory(stage); await fs.rename(stage, path.join(exports, id)); await syncDirectory(exports);
        await replacePointer(root, 'last-export.json', { id, revision: snapshot.manifest.id, mode: body.mode });
        return { id, manifest: packet.manifest, paths: Object.keys(packet.files), download: '/studio/api/v1/exports/' + id + '/package' };
      });
    },
    async exported(id, kind) {
      if (!REV.test(id ?? '') || !['manifest', 'package'].includes(kind)) throw new WorkspaceError('not_found', 'Export not found');
      return parseContent((await read(root, 'exports/' + id + '/' + (kind === 'manifest' ? 'manifest' : 'package') + '.json', transfer.MAX_PACKAGE)).toString('utf8'), { maxBytes: transfer.MAX_PACKAGE });
    },
    async previewImport(body) {
      await refresh(); const plan = await importPlan(body);
      return { planHash: plan.planHash, conflicts: plan.conflicts, diff: plan.diff, issues: plan.issues, canCommit: !plan.conflicts.length && !plan.errors.length };
    },
    async commitImport(body) {
      return serial(async () => {
        await refresh(); const plan = await importPlan(body);
        if (body.planHash !== plan.planHash || plan.conflicts.length) throw Object.assign(new WorkspaceError('conflict', 'Review the current import plan'), { details: plan.conflicts });
        if (plan.errors.length) throw Object.assign(new WorkspaceError('schema', 'Invalid imported documents'), { details: plan.errors });
        await capacity(Object.values(plan.documents).reduce((n, b) => n + b.length, 0));
        let size = 0;
        for (const name of await fs.readdir(path.join(root, 'media'))) if (SHA.test(name)) size += (await fs.stat(await checked(root, 'media/' + name))).size;
        for (const [hash, bytes] of plan.binaries) {
          if (await read(root, 'media/' + hash, MAX_MEDIA).catch(e => { if (notFound(e)) return null; throw e; })) continue;
          if ((size += bytes.length) > MAX_BLOBS) throw new WorkspaceError('size_limit', 'Media storage limit reached');
          await durableWrite(path.join(root, 'media', hash), bytes);
        }
        const files = stable(Object.fromEntries(Object.entries(plan.documents).map(([name, bytes]) => [name, digest(bytes)])));
        const manifest = await createRevision(root, { documents: plan.documents, manifest: { ...current.manifest, baselineId: body.rebase ? baseline.manifest.id : current.manifest.baselineId, files, media: plan.media } }, current.manifest.id, null);
        current = await loadSnapshot(root, 'revision', manifest.id); recovery = null;
        return { revision: summarize(manifest), diff: plan.diff };
      });
    },
    async uploads(){return uploadList();},
    async stageUpload(bytes,mime,kind,baseRevision){
      if(!['cover','question'].includes(kind))throw new WorkspaceError('bad_request','Invalid media kind');
      const shape=inspectImage(bytes,mime);
      return serial(async()=>{
        await refresh();stale(baseRevision);await checked(root,'uploads',{directory:true});
        let count=0,total=0;
        for(const name of await fs.readdir(uploadRoot))if(name.endsWith('.bin')&&REV.test(name.slice(0,-4))){count++;total+=(await fs.stat(await checked(uploadRoot,name))).size;}
        if(count>=50||total+bytes.length>200*1024*1024)throw new WorkspaceError('size_limit','Upload staging limit reached');
        const id=randomUUID(),name='question-bank/media/'+(kind==='cover'?'topics':'questions')+'/studio-'+id+shape.extension;
        const info={id,kind,path:name,hash:digest(bytes),...shape,createdAt:new Date().toISOString()};
        try{await durableWrite(path.join(uploadRoot,id+'.bin'),bytes);await replacePointer(uploadRoot,id+'.json',info);}
        catch(error){await removeUpload(id).catch(()=>{});throw error;}
        return info;
      });
    },
    async stagedMedia(id){const {info,bytes}=await uploadBytes(id);return {bytes,extension:info.extension};},
    async discardUpload(id){return serial(async()=>{await removeUpload(id);return {id};});},
    async preview(body){
      const request=envelope(body);await refresh();stale(request.baseRevision);
      const snapshot=current;return resultFor(await planFor(request,snapshot),summarize(snapshot.manifest));
    },
    async commands(body){
      const request=envelope(body);
      return serial(async()=>{
        await refresh();
        // Durable receipt in the immutable manifest makes a lost response safe
        // even after subsequent edits/restart.
        const receipts=await revisions(root);
        const byId=new Map(receipts.map(m=>[m.id,m]));
        const committed=new Set();let ancestor=current.manifest;
        while(ancestor&&!committed.has(ancestor.id)){committed.add(ancestor.id);ancestor=byId.get(ancestor.parent);}
        const old=receipts.find(m=>committed.has(m.id)&&m.receipt?.requestId===request.requestId);
        if(old){
          if(old.receipt.fingerprint!==request.fingerprint)throw new WorkspaceError('conflict','Request ID already used');
          return {...old.receipt.result,revision:summarize(old),replayed:true};
        }
        stale(request.baseRevision);
        const plan=await planFor(request);
        if(!plan.changed)return resultFor(plan,summarize(current.manifest));
        const {documents,total}=documentsFor(plan);await capacity(total);
        const files=stable(Object.fromEntries(Object.entries(documents).map(([name,bytes])=>[name,digest(bytes)])));
        await installUploads(plan);
        const snapshot={documents,manifest:{...current.manifest,files,media:plan.media}};
        // Keep receipt bounded: issues are returned from current validation,
        // not duplicated in the persisted retry record.
        const result=resultFor(plan,null);const receipt={requestId:request.requestId,fingerprint:request.fingerprint,
          result:{...result,issues:[]}};
        const manifest=await createRevision(root,snapshot,current.manifest.id,null,receipt);
        current=await loadSnapshot(root,'revision',manifest.id,{verifyMedia:false});recovery=null;
        for(const id of plan.attached)await removeUpload(id).catch(()=>{});
        return {...result,revision:summarize(manifest)};
      });
    },
    async journals(){return journalList();},
    async saveJournal({id,body}={}){
      if(typeof id!=='string'||!REV.test(id))throw new WorkspaceError('bad_request','Invalid journal ID');
      const request=envelope(body);
      if(request.requestId!==id)throw new WorkspaceError('bad_request','Journal ID must match request ID');
      return serial(async()=>{
        await refresh();stale(request.baseRevision);
        const list=await journalList();
        if(list.length>=100&&!list.some(j=>j.id===id))throw new WorkspaceError('size_limit','Too many recovery drafts');
        // Validate command structure and dependencies before persisting.
        // Readiness errors are allowed in the working draft.
        await planFor(request);
        const entry={id,body,updatedAt:new Date().toISOString()};
        await replacePointer(journalRoot,id+'.json',entry);
        return {id,updatedAt:entry.updatedAt};
      });
    },
    async discardJournal(id){
      if(typeof id!=='string'||!REV.test(id))throw new WorkspaceError('bad_request','Invalid journal ID');
      return serial(async()=>{
        const file=await checked(journalRoot,id+'.json').catch(e=>{if(notFound(e))return null;throw e;});
        if(file){await fs.unlink(file);await syncDirectory(journalRoot);}
        return {id};
      });
    },
    async setRevisionLimit(limit,baseRevision){
      if(!Number.isInteger(limit)||limit<20||limit>100)throw new WorkspaceError('bad_request','Limit must be 20–100');
      return serial(async()=>{await refresh();stale(baseRevision);await replacePointer(root,'editor-config.json',{revisionLimit:limit});return {revisionLimit:limit};});
    },
    async get() {
      await refresh();
      const { data, manifest } = current;
      const { issues, indexes } = classified(data,manifest.media);
      const lastExportBytes = await read(root, 'last-export.json',8192).catch(e=>{if(notFound(e))return null;throw e;});
      return { data, revision: summarize(manifest), baseline: summarize(baseline.manifest), active: await activePointer(),
        lastExport: lastExportBytes ? parseContent(lastExportBytes.toString('utf8')) : null,
        recovery, setDiff:setDiff(baseline.data.setsByPack,data.setsByPack),revisionLimit:(await config()).revisionLimit, revisionCount:(await revisions(root)).length, statistics: indexes.statistics, issues, media: manifest.media,
        mediaReferences: Object.fromEntries(indexes.media), topicUses: Object.fromEntries(indexes.topicUses) };
    },
    async list() { return (await revisions(root)).map(summarize); },
    // Internal domain/storage boundary for a future editor; no HTTP editing
    // endpoint in read-only stage 2. A complete valid document set is saved
    // atomically, reusing only existing immutable media.
    async save(documents, baseRevision) {
      if (!record(documents) || typeof baseRevision !== 'string' || !REV.test(baseRevision) ||
          Object.keys(documents).length > 1000) throw new WorkspaceError('bad_request', 'Invalid document set');
      return serial(async () => {
        await refresh();
        if (baseRevision !== current.manifest.id) throw new WorkspaceError('conflict', 'Working revision changed; reload');
        
        const encoded = {};
        let total = 0;
        for (const [name, content] of Object.entries(documents)) {
          if (!jsonPath(name) || typeof content !== 'string' || Buffer.byteLength(content) > MAX_JSON) throw new WorkspaceError('bad_request', 'Unsupported document');
          encoded[name] = Buffer.from(content, 'utf8');
          total += encoded[name].length;
          if (total > 32 * 1024 * 1024) throw new WorkspaceError('size_limit', 'Documents exceed total size limit');
        }
        const data = decodeDocuments(encoded);
        const { media } = current.manifest;
        const { issues } = classified(data,media);
        if (blocking(issues,classified(current.data,media).issues).length) throw new WorkspaceError('schema', 'Invalid working documents');
        await capacity(total);
        const files = stable(Object.fromEntries(Object.entries(encoded).map(([name, bytes]) => [name, digest(bytes)])));
        const snapshot = { documents: encoded, manifest: { ...current.manifest, files, media } };
        const manifest = await createRevision(root, snapshot, current.manifest.id, null);
        current = await loadSnapshot(root, 'revision', manifest.id);
        recovery = null;
        return summarize(manifest);
      });
    },
    async restore(id, baseRevision) {
      if (typeof id !== 'string' || typeof baseRevision !== 'string' || !REV.test(id) || !REV.test(baseRevision)) throw new WorkspaceError('bad_request', 'Invalid revision ID');
      return serial(async () => {
        await refresh();
        if (baseRevision !== current.manifest.id) throw new WorkspaceError('conflict', 'Working revision changed; reload');
        if (id === current.manifest.id) return summarize(current.manifest);
        
        const selected = await loadSnapshot(root, 'revision', id).catch(error => { if (notFound(error)) throw new WorkspaceError('not_found', 'Revision not found'); throw error; });
        await loadSnapshot(root, 'baseline', selected.manifest.baselineId, { verifyMedia: false });
        await capacity(Object.values(selected.documents).reduce((sum,bytes)=>sum+bytes.length,0));
        const manifest = await createRevision(root, selected, current.manifest.id, id);
        current = await loadSnapshot(root, 'revision', manifest.id);
        recovery = null;
        return summarize(manifest);
      });
    },
    async media(hash) {
      if (typeof hash !== 'string' || !SHA.test(hash)) throw new WorkspaceError('not_found', 'Media not found');
      const snapshot = await refresh();
      const name = Object.keys(snapshot.manifest.media).find(key => snapshot.manifest.media[key] === hash);
      if (!name) throw new WorkspaceError('not_found', 'Media not found');
      const bytes = await read(root, 'media/' + hash, MAX_MEDIA);
      if (digest(bytes) !== hash) throw new WorkspaceError('corrupt', 'Media checksum mismatch');
      return { bytes, extension: path.extname(name).toLowerCase() };
    }
  };
}

module.exports = { openWorkspace, workspaceDirectory, WorkspaceError,
  _storage: { checked, read, digest, jsonPath, mediaPath, initRoot, writerLock, durableWrite, loadSnapshot, discover } };
