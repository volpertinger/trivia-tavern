'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildInventory, inventoryFromArgs, imageField } = require('../tools/question-audit-inventory.cjs');

const question = (id, value, extra = {}) => ({ id, value, question: 'Question', answer: 'Answer', ...extra });
const final = { category: 'Final', question: 'Question', answer: 'Answer' };
const topic = (id, questions) => ({ id, name: id, illustration: 'media/topics/' + id + '.webp', questions });

test('inventory preserves round order, every alternative of a price, and the final without mutating input', () => {
  const selected = topic('b', [question('b100a', 100), question('b100b', 100, { image: null }), question('b500', 500)]);
  const bank = [topic('a', [question('a100', 100)]), selected, topic('unrelated', [question('other', 100)])];
  const set = { id: 'one', rounds: [{ themeIds: ['b', 'a'] }], final };
  const before = JSON.stringify({ set, bank });
  const inventory = buildInventory(set, bank);
  assert.deepEqual(inventory.entries.map(entry => entry.topicId), ['b', 'a']);
  assert.deepEqual(inventory.entries[0].cards.map(card => card.questionId), ['b100a', 'b100b', 'b500']);
  assert.equal(inventory.counts.cardEntries, 4);
  assert.equal(inventory.counts.uniqueCards, 4);
  assert.deepEqual(inventory.final, final);
  assert.equal(inventory.finalImage, 'check-effective-game-media');
  assert.deepEqual(inventory.scopeIssues, []);
  assert.equal(JSON.stringify({ set, bank }), before);
});

test('missing, ambiguous and repeated topics do not silently lose scope or inflate unique counts', () => {
  const bank = [
    topic('dup', [question('first', 100)]),
    topic('dup', [question('second', 100)]),
    topic('one', [question('third', 100)]),
  ];
  const result = buildInventory({ rounds: [{ themeIds: ['missing', 'dup', 'one', 'one'] }], final: null }, bank);
  assert.deepEqual(result.scopeIssues.map(issue => issue.code), ['unresolved-topic', 'ambiguous-topic', 'missing-or-incomplete-final']);
  assert.equal(result.counts.themeSlots, 4);
  assert.equal(result.counts.cardEntries, 4);
  assert.equal(result.counts.uniqueCards, 3);
  assert.equal(result.counts.finalPresent, false);
  assert.deepEqual(result.entries.map(entry => entry.slot), [2, 2, 3, 4]);
});

test('draft wrappers keep pending descriptions, sources and unassigned themes visible', () => {
  const draft = {
    id: 'draft', status: 'draft', rounds: [{ themeIds: ['first'] }], final: null,
    themes: [
      { id: 'first', status: 'pending-media', questions: [{ card: question('q1', 100, { image: null, answerImage: { src: 'answer.webp' } }), pendingClue: 'clue concept', source: 'source' }] },
      { id: 'unassigned', questions: [{ card: question('q2', 200), pendingAnswer: 'answer concept' }] },
      { id: 'incomplete', questions: [{}] },
    ],
  };
  const result = buildInventory(draft, draft.themes, { draft: true });
  assert.equal(result.counts.uniqueCards, 3);
  assert.equal(result.entries[0].cards[0].imageField, 'explicit-null');
  assert.equal(result.entries[0].cards[0].pendingClue, 'clue concept');
  assert.equal(result.entries[0].cards[0].source, 'source');
  assert.equal(result.entries[1].round, null);
  assert.equal(result.entries[1].cards[0].location, 'themes[1].questions[0].card');
  assert.equal(result.entries[1].cards[0].pendingAnswer, 'answer concept');
  assert.equal(result.entries[2].cards[0].card, null);
  assert.ok(result.scopeIssues.some(issue => issue.code === 'unassigned-draft-topic'));
  assert.ok(result.scopeIssues.some(issue => issue.code === 'invalid-card-id'));
});

test('imageField distinguishes explicit null, omitted fallback, invalid reference and a reference that still needs inspection', () => {
  assert.equal(imageField({ answerImage: { src: 'answer.webp' } }), 'omitted-check-fallback');
  assert.equal(imageField({ image: null, answerImage: { src: 'answer.webp' } }), 'explicit-null');
  assert.equal(imageField({ image: { src: 'clue.webp' } }), 'explicit-reference');
  assert.equal(imageField({ image: {} }), 'invalid-reference');
  assert.equal(imageField(null), 'invalid-card');
});

test('CLI input uses exact set IDs, reads draft JSON and fails on missing/ambiguous selections without writing files', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trivia-audit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, data) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const content = JSON.stringify(data);
    fs.writeFileSync(file, content);
    return { file, content };
  };
  const source = write('question-bank/bank.json', { topics: [topic('one', [question('q', 100)])] });
  const scenario = { id: 'exact', name: 'Name', rounds: [{ themeIds: ['one'] }], final };
  const sets = write('games/polnoch/questions/sets.json', { sets: [scenario, { ...scenario, id: 'other' }] });
  const draft = write('draft.json', { id: 'draft', rounds: [], themes: [], final: null });
  assert.equal(inventoryFromArgs(root, ['set', 'polnoch', 'exact']).id, 'exact');
  assert.equal(inventoryFromArgs(root, ['draft', 'draft.json']).id, 'draft');
  assert.throws(() => inventoryFromArgs(root, ['set', 'polnoch', 'Name']), /exact ID/);
  assert.throws(() => inventoryFromArgs(root, ['set', '../polnoch', 'exact']), /Usage/);
  for (const { file, content } of [source, sets, draft]) assert.equal(fs.readFileSync(file, 'utf8'), content);
  fs.writeFileSync(sets.file, JSON.stringify({ sets: [scenario, scenario] }));
  assert.throws(() => inventoryFromArgs(root, ['set', 'polnoch', 'exact']), /matches: 2/);
});
