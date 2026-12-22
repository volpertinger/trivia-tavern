'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { validateBank, validateBankIssues, generate, isPlayableSet, bankForSet } = require('../core/question-bank.js');
const { compileQuestionContent } = require('../core/question-content/compiler.cjs');
const { parseContent, serializeContent, projectPlayableTopic, syncPlayableTopic, matchesProjection } = require('../core/question-content/model.cjs');
const { mediaPath, buildIndexes } = require('../core/question-content/references.cjs');
const { validateContent } = require('../core/question-content/validate.cjs');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const json = file => parseContent(read(file));
function baseline() {
  return {
    bank: json('question-bank/bank.json'),
    setsByPack: { polnoch: json('games/polnoch/questions/sets.json') },
    drafts: [json('question-bank/drafts/kimr-santa.json'), json('question-bank/drafts/mighty-russian-santa.json')],
    archive: json('question-bank/additional-questions.json')
  };
}
const validate = data => validateContent(data);
const errors = result => result.issues.filter(issue => issue.severity === 'error');

test('baseline is valid and indexed without counting playable copies twice', () => {
  const data = baseline();
  const result = validate(data);
  assert.deepEqual(errors(result), []);
  assert.equal(result.indexes.statistics.activeTopics, data.bank.topics.length);
  assert.ok(result.indexes.statistics.activeTopics >= 50);
  assert.equal(result.indexes.statistics.activeQuestions, data.bank.topics.flatMap(t => t.questions).length);
  assert.ok(result.indexes.statistics.activeQuestions >= 250);
  assert.equal(result.indexes.playableLinks.size, 25);
  assert.equal(result.indexes.archived.size, 12);
  const placeholder = {id:'future-test',name:'Future',description:'',status:'draft',rounds:[],final:null};
  const placeholderResult=validate({...data,setsByPack:{polnoch:{...data.setsByPack.polnoch,sets:[...data.setsByPack.polnoch.sets,placeholder]}}});
  assert.ok(placeholder);
  assert.equal(isPlayableSet(placeholder), false);
  assert.throws(() => bankForSet(data.bank, placeholder), /не готов/);
  assert.ok(placeholderResult.issues.some(issue => issue.code === 'set.notPlayable' && issue.entityId === placeholder.id));
  assert.equal(result.indexes.statistics.playableSets, data.setsByPack.polnoch.sets.filter(isPlayableSet).length);
  const link = result.indexes.playableLinks.get('kimr-salary');
  assert.equal(link.drafts.length, 1);
  assert.equal(result.indexes.topicUses.get('kimr-salary').length, 2);
  const refs = result.indexes.media.get('question-bank/media/questions/kimr-film-01.svg');
  assert.ok(refs.some(ref => ref.location === 'bank'));
  assert.ok(refs.some(ref => ref.location === 'draft'));
  assert.equal(result.indexes.questions.get('kimr-cropped-cinema-100').length, 1);
});

test('all explicit media references resolve to shipped repository files', () => {
  const result = validateContent(baseline(), { mediaExists: file => fs.existsSync(path.join(root, file)) });
  assert.deepEqual(errors(result), []);
});

test('compiler output is byte-identical to shipped offline scripts, without input mutation', () => {
  const data = baseline();
  const original = structuredClone(data);
  const scripts = compileQuestionContent(data.bank, data.setsByPack.polnoch);
  assert.equal(scripts.questionsJs, read('games/polnoch/questions.js'));
  assert.equal(scripts.questionSetsJs, read('games/polnoch/question-sets.js'));
  assert.deepEqual(data, original);
  const context = vm.createContext({ window: {} });
  vm.runInContext(scripts.questionsJs, context);
  vm.runInContext(scripts.questionSetsJs, context);
  assert.deepEqual(JSON.parse(JSON.stringify(context.window.gameQuestionSets)), data.setsByPack.polnoch);
  const rounds = generate(data.bank, 5, { random: () => 0.5 });
  assert.equal(rounds.length ?? rounds.rounds.length, 5);
});

test('canonical JSON round-trip retains all sources, credits, unknown fields and image states', () => {
  const data = baseline();
  data.drafts[0].themes[0].questions[0].editorNote = { text: 'Ёлка 🎄' };
  // Test the serializable image states explicitly, independent of the published
  // bank's editorial requirement that every Kimr Santa card has a clue.
  const cards = data.bank.topics[0].questions;
  const reference = data.bank.topics.flatMap(t => t.questions).find(q => q.image?.src).image;
  cards[0].image = null;
  delete cards[1].image;
  cards[2].image = structuredClone(reference);
  const copy = parseContent(serializeContent(data));
  assert.deepEqual(copy, data);
  assert.ok(data.bank.topics.flatMap(t => t.questions).some(q => q.image === null));
  assert.ok(data.bank.topics.flatMap(t => t.questions).some(q => !Object.hasOwn(q, 'image')));
  assert.ok(data.bank.topics.flatMap(t => t.questions).some(q => q.image?.src));
  assert.equal(serializeContent(copy), serializeContent(data));
});

test('playable projection is reversible, preserves wrapper metadata, and rejects conflicts / ID edits', () => {
  const data = baseline();
  for (const theme of data.drafts[0].themes) {
    const active = data.bank.topics.find(topic => topic.id === theme.id);
    assert.deepEqual(projectPlayableTopic(theme), active);
    const unchanged = syncPlayableTopic(active, theme, active);
    assert.deepEqual(unchanged, { active, theme });
    const edited = structuredClone(active);
    edited.questions[0].answer += ' уточнение';
    edited.questions[0].futureField = { test: true };
    const updated = syncPlayableTopic(active, theme, edited);
    assert.ok(matchesProjection(updated.active, updated.theme));
    assert.deepEqual(updated.theme.questions[0].card, edited.questions[0]);
    assert.deepEqual({ ...updated.theme.questions[0], card: null }, { ...theme.questions[0], card: null });
    assert.deepEqual(projectPlayableTopic(theme), active);
    assert.throws(() => syncPlayableTopic(edited, theme, edited), /Conflicting/);
    edited.questions[0].id += '-new';
    assert.throws(() => syncPlayableTopic(active, theme, edited), /stable/);
  }
});

test('historical three pending-media themes are not active and are never projected', () => {
  const data = baseline();
  // Exact pending themes from 9dd63d99; other 12 playable themes were unchanged.
  const pending = json('tests/fixtures/studio-pending-themes.json');
  const ids = new Set(pending.map(theme => theme.id));
  assert.equal(ids.size, 3);
  data.bank.topics = data.bank.topics.filter(topic => !ids.has(topic.id));
  const draft = data.drafts[0];
  draft.status = 'draft';
  draft.themes = draft.themes.map(theme => pending.find(t => t.id === theme.id) ?? theme);
  data.setsByPack.polnoch.sets = data.setsByPack.polnoch.sets.filter(set => set.id !== draft.id);
  const result = validate(data);
  assert.deepEqual(errors(result), []);
  assert.equal(result.indexes.playableLinks.size, 22);
  assert.equal(result.indexes.statistics.activeTopics, 47);
  for (const theme of pending) {
    assert.equal(projectPlayableTopic(theme), null);
    assert.equal(result.indexes.topics.has(theme.id), false);
    assert.ok(result.indexes.draftTopics.has(theme.id));
    assert.ok(result.issues.some(issue => issue.code === 'draft.pendingMedia' && theme.questions.some(w => w.card.id === issue.entityId)));
  }
  const played = generate(data.bank, 5, { random: () => 0.5 });
  assert.ok(!(played.rounds ?? played).flatMap(round => round.topics).some(topic => ids.has(topic.id)));
  data.bank.topics.push({ ...pending[0], questions: pending[0].questions.map(w => w.card) });
  assert.ok(errors(validateContent(data)).some(issue => issue.code === 'draft.pendingActive'));
});

test('structured issue fields, duplicate IDs, alternatives, bad rounds, archive and missing media', () => {
  const data = baseline();
  const topic = data.bank.topics[0];
  topic.questions.push({ ...topic.questions[0], id: topic.id + '-alternative' });
  assert.deepEqual(errors(validate(data)), []);
  assert.ok(validateContent(data).issues.some(issue => issue.code === 'set.alternatives'));
  topic.questions.push({ ...topic.questions[0] });
  topic.questions[0].difficulty = 'constructor';
  topic.questions[1].special = { type: 'unsupported' };
  const set = data.setsByPack.polnoch.sets.find(set => set.id === 'polnoch-complete');
  set.rounds[0].themeIds[0] = 'unknown';
  set.final.answer = '';
  data.drafts[0].themes[0].questions[0].card.answer += ' conflict';
  data.archive.questions[0].answer = 'not a number';
  data.archive.questions.find(q => q.type === 'list').answer = ['x', 'x'];
  topic.illustration = 'media/topics/missing.svg';
  const result = validateContent(data, { mediaExists: file => file !== 'question-bank/media/topics/missing.svg' });
  for (const code of ['id.duplicate', 'question.difficulty', 'question.special', 'round.missingTopic', 'final.missing', 'draft.projectionConflict', 'archive.number', 'archive.list', 'media.missing']) {
    assert.ok(errors(result).some(issue => issue.code === code), code);
  }
  for (const issue of result.issues) for (const key of ['severity', 'code', 'entityType', 'entityId', 'field', 'message']) assert.ok(Object.hasOwn(issue, key));
});

test('safe parse, malformed values and media allowlist', () => {
  for (const str of ['{', '{"__proto__":{}}', '{"x":{"constructor":1}}', '{"prototype":1}', '1e400']) assert.throws(() => parseContent(str));
  assert.throws(() => parseContent('{"x":"a"}', {maxBytes: 2}));
  assert.throws(() => parseContent('[[[0]]]', {maxDepth: 2}));
  for (const bank of [null, [], { schemaVersion: 1, topics: [null, 1, {questions: [null, {}]}] }]) {
    assert.ok(validateBank(bank).length);
    assert.ok(validateBankIssues(bank).length);
    assert.ok(errors(validateContent({bank, setsByPack: {bad: null}, drafts: [null], archive: null})).length);
  }
  assert.equal(mediaPath('media/topics/world.svg', {kind: 'illustration'}), 'question-bank/media/topics/world.svg');
  assert.equal(mediaPath('media/questions/q.png', {kind: 'imageFirst'}), 'question-bank/media/questions/q.png');
  assert.equal(mediaPath('assets/1.jpg'), 'games/polnoch/assets/1.jpg');
  assert.equal(mediaPath('media/cubes.jpg', {pack: 'demo'}), 'games/demo/media/cubes.jpg');
  assert.equal(mediaPath('media/demo/cubes.jpg', {kind: 'archive'}), 'question-bank/media/demo/cubes.jpg');
  for (const src of ['../secret.png','/tmp/x.png','C:/x.png','\\\\server\\file.png','media/questions/../x.png','media/questions/%2e%2e.png','https://x/a.png','media/questions/x.html','media/questions/x.png?x=1']) assert.equal(mediaPath(src), null, src);
  assert.equal(mediaPath('assets/1.jpg', {kind: 'imageFirst'}), null);
  assert.equal(buildIndexes({bank: null}).statistics.activeTopics, 0);
});
