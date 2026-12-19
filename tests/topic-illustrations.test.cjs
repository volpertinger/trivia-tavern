'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { test } = require('node:test');

const shared = path.resolve(__dirname, '..', 'question-bank');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const bank = readJson(path.join(shared, 'bank.json'));
const kimr = readJson(path.join(shared, 'drafts', 'kimr-santa.json'));
const mighty = readJson(path.join(shared, 'mighty-russian-santa-topic-art.json'));
const sets = readJson(path.resolve(__dirname, '..', 'games', 'polnoch', 'questions', 'sets.json')).sets;
const topics = new Map(bank.topics.map(topic => [topic.id, topic]));
const themeIds = set => set.rounds.flatMap(round => round.themeIds);

// The generated category art is JPEG. Read SOF dimensions directly without
// introducing a native image-processing dependency into the test runner.
function jpegDimensions(buffer) {
  assert.equal(buffer.readUInt16BE(0), 0xffd8, 'missing JPEG SOI');
  const sof = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  let i = 2;
  while (i < buffer.length - 4) {
    assert.equal(buffer[i++], 0xff, 'invalid JPEG marker');
    while (buffer[i] === 0xff) i++;
    const marker = buffer[i++];
    if (marker === 0xd9 || marker === 0xda) break;
    const length = buffer.readUInt16BE(i);
    assert.ok(length >= 2 && i + length <= buffer.length, 'invalid JPEG segment');
    if (sof.has(marker)) {
      assert.ok(length >= 7, 'invalid JPEG SOF');
      return [buffer.readUInt16BE(i + 5), buffer.readUInt16BE(i + 3)];
    }
    i += length;
  }
  assert.fail('No JPEG dimensions found');
}

test('all twenty-five approved theme covers are unique optimized JPEGs', () => {
  assert.equal(kimr.themes.length, 15);
  assert.equal(mighty.themes.length, 10);
  const combined = [...kimr.themes, ...mighty.themes];
  const hashes = new Set();
  for (const theme of combined) {
    assert.equal(theme.illustration, 'media/topics/' + theme.id + '.jpg', theme.id);
    const buffer = fs.readFileSync(path.join(shared, theme.illustration));
    assert.ok(buffer.length > 1000 && buffer.length <= 256 * 1024, theme.id);
    assert.deepEqual(jpegDimensions(buffer), [960, 540], theme.id);
    hashes.add(createHash('sha256').update(buffer).digest('hex'));
  }
  assert.equal(new Set(combined.map(theme => theme.illustration)).size, 25);
  assert.equal(hashes.size, 25);
});

test('Kimr covers reach the active game and Mighty covers preserve the draft order', () => {
  const kimrSet = sets.find(set => set.id === kimr.id);
  assert.deepEqual(themeIds(kimrSet), kimr.themes.map(theme => theme.id));
  for (const theme of kimr.themes) {
    assert.equal(topics.get(theme.id)?.illustration, theme.illustration, theme.id);
  }
  assert.equal(mighty.schemaVersion, 1);
  assert.equal(mighty.setId, 'mighty-russian-santa');
  assert.deepEqual(mighty.rounds.map(round => round.themeIds.length), [5, 5]);
  assert.deepEqual(themeIds(mighty), mighty.themes.map(theme => theme.id));
  const mightySet = sets.find(set => set.id === mighty.setId);
  assert.ok(mightySet);
  // Publishing the content later must preserve these illustrations.
  if (mightySet.status !== 'draft') {
    assert.deepEqual(themeIds(mightySet), themeIds(mighty));
    for (const theme of mighty.themes) {
      assert.equal(topics.get(theme.id)?.illustration, theme.illustration, theme.id);
    }
  }
  const testSet = sets.find(set => set.id === 'polnoch-complete');
  const approvedCovers = new Set([...kimr.themes, ...mighty.themes].map(theme => theme.illustration));
  for (const id of themeIds(testSet)) {
    assert.ok(!approvedCovers.has(topics.get(id)?.illustration), id);
  }
});
