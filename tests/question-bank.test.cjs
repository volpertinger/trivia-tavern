'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHistoryStore, generate, roundTitle, validateBank } = require('../core/question-bank.js');

function fixture(topicCount = 25, variants = 1) {
  return {
    schemaVersion: 1,
    topics: Array.from({ length: topicCount }, (_, topicIndex) => ({
      id: 'topic-' + topicIndex,
      name: 'Тема ' + topicIndex,
      description: 'Иллюстрация темы',
      illustration: 'media/topics/topic-' + topicIndex + '.svg',
      questions: [
        ...[100, 200, 300, 400, 500].flatMap((value, levelIndex) =>
          Array.from({ length: variants }, (_, variant) => ({
            id: 'q-' + topicIndex + '-' + value + '-' + variant,
            difficulty: levelIndex < 2 ? 'easy' : levelIndex < 4 ? 'medium' : 'hard',
            value,
            question: 'Вопрос ' + topicIndex + '-' + value + '-' + variant,
            answer: 'Ответ',
          }))),
      ],
    })),
  };
}

test('validates bank structure, image, topic length, five questions and price difficulty', () => {
  assert.deepEqual(validateBank(fixture()), []);
  const bank = fixture(5);
  bank.topics[0].description = 'x'.repeat(257);
  bank.topics[0].illustration = '';
  bank.topics[0].questions = bank.topics[0].questions.slice(0, 4);
  assert.ok(validateBank(bank).some(error => error.includes('не более 256')));
  assert.ok(validateBank(bank).some(error => error.includes('картинку-иллюстрацию')));
  assert.ok(validateBank(bank).some(error => error.includes('не менее пяти')));
});

test('generates one through five identical 5-topic rounds with values mapped to difficulty', () => {
  const bank = fixture();
  const rounds = generate(bank, 5, { random: () => 0 });
  assert.equal(rounds.length, 5);
  for (const [index, round] of rounds.entries()) {
    assert.equal(round.number, index + 1);
    assert.equal(round.topics.length, 5);
    assert.deepEqual(round.topics.map(topic => topic.questions.map(question => question.value)[0]), [100, 100, 100, 100, 100]);
    for (const topic of round.topics) {
      assert.deepEqual(topic.questions.map(question => question.value), [100, 200, 300, 400, 500]);
      assert.deepEqual(topic.questions.map(question => question.difficulty), ['easy', 'easy', 'medium', 'medium', 'hard']);
      assert.ok(topic.illustration);
    }
  }
  assert.equal(generate(bank, 1).length, 1);
  assert.throws(() => generate(bank, 0), RangeError);
  assert.throws(() => generate(fixture(24), 5), /недостаточно тем/);
});

test('prefers never asked questions when variants exist, without blocking repeat fallback', () => {
  const bank = fixture(5, 2);
  const history = { 'q-0-100-0': [{ result: 'correct', at: '2026-01-01T00:00:00Z' }] };
  const rounds = generate(bank, 1, { history, preferUnasked: true, random: () => 0 });
  const topic = rounds.flatMap(round => round.topics).find(item => item.id === 'topic-0');
  assert.equal(topic.questions[0].id, 'q-0-100-1');
  const allAsked = Object.fromEntries(bank.topics.flatMap(item => item.questions.map(question => [question.id, [{ result: 'unanswered' }]])));
  assert.equal(generate(bank, 1, { history: allAsked }).length, 1);
});

test('titles follow the selected round background, and explicit background is honored', () => {
  assert.equal(roundTitle('royal', 2), 'Королевский раунд · 2');
  const rounds = generate(fixture(5), 1, { backgrounds: ['winter'] });
  assert.equal(rounds[0].background, 'winter');
  assert.equal(rounds[0].title, 'Зимний раунд · 1');
});

test('history is stored locally as per-question attempts and ignores corrupt storage', () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const store = createHistoryStore(storage, 'round-history');
  store.record('question-1', 'correct', '2026-01-01T00:00:00.000Z');
  store.record('question-1', 'unanswered', '2026-01-02T00:00:00.000Z');
  assert.deepEqual(store.read()['question-1'].map(attempt => attempt.result), ['correct', 'unanswered']);
  values.set('broken', '{');
  assert.deepEqual(createHistoryStore(storage, 'broken').read(), {});
  assert.throws(() => store.record('question-1', 'wrong'), /correct или unanswered/);
});
