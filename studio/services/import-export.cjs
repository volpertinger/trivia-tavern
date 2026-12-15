'use strict';

const { isDeepStrictEqual: same } = require('node:util');
const { record, parseContent, serializeContent } = require('../../core/question-content/model.cjs');
const { buildIndexes } = require('../../core/question-content/references.cjs');
const { inspectImage } = require('./media.cjs');

const MAX_PACKAGE = 64 * 1024 * 1024;
function fail(code, message, details) { throw Object.assign(new Error(message), { code, details }); }
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function changes(base, incoming) {
  const paths = [];
  for (const name of [...new Set([...Object.keys(base), ...Object.keys(incoming)])].sort()) {
    if (same(base[name], incoming[name])) continue;
    paths.push({ path: name, kind: !(name in base) ? 'added' : !(name in incoming) ? 'removed' : 'changed' });
  }
  return paths;
}

// Merge objects by fields and entity arrays by stable ID. Ordering is a
// separate value: rounds and answers (arrays without IDs) conflict as a unit.
function mergeValue(base, local, incoming, at, choices, conflicts) {
  if (same(local, incoming) || same(base, incoming)) return local;
  if (same(base, local)) return incoming;
  if (record(base) && record(local) && record(incoming)) {
    const result = {};
    for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(incoming)])) {
      const value = mergeValue(base[key], local[key], incoming[key], at + '/' + key, choices, conflicts);
      if (value !== undefined) result[key] = value;
    }
    return result;
  }
  const keyed = array => Array.isArray(array) && array.every(v => record(v) && typeof v.id === 'string') && new Set(array.map(v => v.id)).size === array.length;
  if (keyed(base) && keyed(local) && keyed(incoming)) {
    const maps = [base, local, incoming].map(list => Object.fromEntries(list.map(v => [v.id, v])));
    const order = mergeValue(base.map(v => v.id), local.map(v => v.id), incoming.map(v => v.id), at + '/@order', choices, conflicts);
    const ids = [...new Set([...order, ...local.map(v => v.id), ...incoming.map(v => v.id)])];
    return ids.map(id => mergeValue(maps[0][id], maps[1][id], maps[2][id], at + '/@' + id, choices, conflicts)).filter(v => v !== undefined);
  }
  if (choices[at] === 'incoming') return incoming;
  if (choices[at] === 'local') return local;
  conflicts.push({ path: at, base: base ?? null, local: local ?? null, incoming: incoming ?? null });
  return local;
}

function decodePackage(value, io) {
  // Reparse even in-process callers: reject prototype keys and enforce depth.
  const source = parseContent(JSON.stringify(value), { maxBytes: MAX_PACKAGE, maxDepth: 64 });
  if (!record(source) || !record(source.files) || !Object.keys(source.files).length || Object.keys(source.files).length > 11000)
    fail('bad_request', 'Expected a package or explicit files');
  const documents = {}, binaries = {}, manifest = source.manifest;
  let total = 0;
  for (const [name, content] of Object.entries(source.files)) {
    if (name === 'CHANGES.md') { if (typeof content !== 'string') fail('bad_request', 'Invalid changes report'); continue; }
    if (io.jsonPath(name)) {
      if (typeof content !== 'string') fail('bad_request', 'JSON file must be UTF-8 text');
      const parsed = parseContent(content);
      documents[name] = Buffer.from(serializeContent(parsed));
      total += Buffer.byteLength(content);
    } else if (io.mediaPath(name)) {
      if (!record(content) || content.encoding !== 'base64' || typeof content.data !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(content.data)) fail('bad_request', 'Invalid binary encoding');
      const bytes = Buffer.from(content.data, 'base64');
      if (bytes.length > 20 * 1024 * 1024) fail('size_limit', 'Media exceeds limit');
      binaries[name] = bytes; total += bytes.length;
    } else fail('unsafe_path', 'Unsupported import path');
    if (total > 48 * 1024 * 1024) fail('size_limit', 'Import exceeds limit');
  }
  if (!Object.keys(documents).length) fail('bad_request', 'No canonical documents');
  if (manifest !== undefined) {
    if (!record(manifest) || manifest.schemaVersion !== 1 || manifest.format !== 'trivia-studio-package' || !sha(manifest.baselineId) ||
        !record(manifest.files) || !record(manifest.dependencies) || !['draft', 'publishable'].includes(manifest.mode)) fail('schema', 'Invalid package manifest');
    for (const [name, hash] of Object.entries(manifest.files)) {
      if (!sha(hash) || !Object.hasOwn(source.files, name)) fail('schema', 'Missing package file');
      const content = source.files[name];
      const bytes = typeof content === 'string' ? Buffer.from(content) : binaries[name];
      if (!bytes || io.digest(bytes) !== hash) fail('schema', 'Package checksum mismatch');
    }
    if (Object.keys(source.files).some(name => !Object.hasOwn(manifest.files, name))) fail('schema', 'Unmanifested package file');
    for (const [name, hash] of Object.entries(manifest.dependencies)) if (!io.mediaPath(name) || !sha(hash)) fail('unsafe_path', 'Invalid baseline media dependency');
  }
  return { documents, binaries, manifest };
}

function verifyImportMedia(name, bytes, baseline, current, io) {
  const hash = io.digest(bytes);
  // Only unchanged baseline SVG is accepted; never introduce executable SVG.
  if (/\.svg$/i.test(name)) {
    if (baseline.manifest.media[name] !== hash && current.manifest.media[name] !== hash) fail('schema', 'New SVG is not supported');
  } else {
    const extension = name.split('.').at(-1).toLowerCase();
    inspectImage(bytes, ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' })[extension]);
  }
  return hash;
}

function exportPackage(snapshot, baseline, { mode, selfContained }, blobs, io, warnings) {
  const files = {}, dependencies = {}, hashes = {};
  for (const [name, bytes] of Object.entries(snapshot.documents)) files[name] = serializeContent(parseContent(bytes.toString('utf8')));
  const refs = new Set([...buildIndexes(snapshot.data).media.keys(), ...Object.keys(snapshot.data.metadata?.mediaCredits ?? {})]);
  for (const name of [...refs].sort()) {
    const hash = snapshot.manifest.media[name];
    if (!hash) continue; // Missing draft media remains a reported draft issue.
    if (!selfContained && baseline.manifest.media[name] === hash) dependencies[name] = hash;
    else files[name] = { encoding: 'base64', data: blobs.get(hash).toString('base64') };
  }
  const diff = changes(baseline.manifest.files, snapshot.manifest.files);
  const ids = [...new Set(diff.flatMap(({ path }) => {
    const data = snapshot.documents[path];
    if (!data) return [];
    const value = parseContent(data.toString('utf8'));
    return (value.topics ?? value.sets ?? value.themes ?? value.questions ?? []).map(v => v.id).filter(Boolean);
  }))];
  files['CHANGES.md'] = '# Question Studio export\n\nRevision: ' + snapshot.manifest.id + '\nMode: ' + mode + '\n\n' +
    diff.map(d => '- ' + d.kind + ': ' + d.path).join('\n') + '\n\nEntity IDs: ' + ids.join(', ') + '\n\n' +
    warnings.map(i => '- ' + i.code + ': ' + i.message).join('\n') + '\n\n' +
    'Copy the files into a clean checkout of the declared baseline. Verify manifest SHA-256 and baseline media dependencies.\n' +
    'Review the diff, run node tools/build-question-content.cjs and node --test. Commit canonical JSON, media and regenerated JS together.\n' +
    'Draft packages may contain unfinished content and must not be applied automatically.\n';
  for (const name of Object.keys(files).sort()) hashes[name] = io.digest(typeof files[name] === 'string' ? Buffer.from(files[name]) : Buffer.from(files[name].data, 'base64'));
  return { manifest: { schemaVersion: 1, format: 'trivia-studio-package', baselineId: snapshot.manifest.baselineId,
    revision: snapshot.manifest.id, mode, selfContained, files: hashes, dependencies }, files };
}

module.exports = { MAX_PACKAGE, changes, mergeValue, decodePackage, verifyImportMedia, exportPackage };
