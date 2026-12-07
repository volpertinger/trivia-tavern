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
      questions: [100, 200, 300, 400, 500].flatMap((value, levelIndex) =>
        Array.from({ length: variants }, (_, variant) => ({
          id: 'q-' + topicIndex + '-' + value + '-' + variant,
          difficulty: levelIndex < 2 ? 'easy' : levelIndex < 4 ? 'medium' : 'hard',
          value,
          question: 'Вопрос ' + topicIndex + '-' + value + '-' + variant,
          answer: 'Ответ',
        }))),
    })),
  };
}

test('validates topic descriptions, illustrations, minimum question count and price difficulty', () => {
  assert.deepEqual(validateBank(fixture()), []);
  const bank = fixture(5);
  bank.topics[0].description = 'x'.repeat(257);
  bank.topics[0].illustration = '';
  bank.topics[0].questions = bank.topics[0].questions.slice(0, 4);
  assert.ok(validateBank(bank).some(error => error.includes('не более 256')));
  assert.ok(validateBank(bank).some(error => error.includes('картинку-иллюстрацию')));
  assert.ok(validateBank(bank).some(error => error.includes('не менее пяти')));
});

test('generates one through five rounds with five categories and the fixed difficulty ladder', () => {
  const rounds = generate(fixture(), 5, { random: () => 0 });
  assert.equal(rounds.length, 5);
  for (const [index, round] of rounds.entries()) {
    assert.equal(round.number, index + 1);
    assert.equal(round.topics.length, 5);
    for (const topic of round.topics) {
      assert.deepEqual(topic.questions.map(question => question.value), [100, 200, 300, 400, 500]);
      assert.deepEqual(topic.questions.map(question => question.difficulty), ['easy', 'easy', 'medium', 'medium', 'hard']);
      assert.ok(topic.illustration);
    }
  }
  assert.equal(generate(fixture(), 1).length, 1);
  assert.throws(() => generate(fixture(), 0), RangeError);
  assert.throws(() => generate(fixture(24), 5), /недостаточно тем/);
});

test('prefers never asked questions and topics when preference is enabled', () => {
  const bank = fixture(10, 2);
  const history = Object.fromEntries(bank.topics.slice(0, 5).flatMap(topic =>
    topic.questions.map(question => [question.id, [{ result: 'correct' }]])));
  const rounds = generate(bank, 1, { history, preferUnasked: true, random: () => 0.99 });
  assert.deepEqual(rounds[0].topics.map(topic => topic.id).sort(), ['topic-5', 'topic-6', 'topic-7', 'topic-8', 'topic-9']);
  history['q-5-100-0'] = [{ result: 'correct' }];
  const rerun = generate(bank, 1, { history, preferUnasked: true, random: () => 0.99 });
  const questions = rerun[0].topics.find(topic => topic.id === 'topic-5');
  assert.equal(questions.questions[0].id, 'q-5-100-1');
});

test('titles follow each background and explicit backgrounds are honored', () => {
  assert.equal(roundTitle('royal', 2), 'Королевский раунд · 2');
  assert.equal(generate(fixture(5), 1, { backgrounds: ['winter'] })[0].title, 'Зимний раунд · 1');
});

test('history persists question outcomes as device-local attempts', () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const store = createHistoryStore(storage, 'round-history');
  store.markAsked('question-1', '2026-01-01T00:00:00.000Z');
  assert.equal(store.read()['question-1'][0].result, null);
  store.record('question-1', 'correct', '2026-01-01T00:00:20.000Z');
  store.record('question-1', 'unanswered', '2026-01-02T00:00:00.000Z');
  assert.deepEqual(store.read()['question-1'].map(attempt => attempt.result), ['correct', 'unanswered']);
  assert.equal(store.read()['question-1'][0].askedAt, '2026-01-01T00:00:00.000Z');
  values.set('broken', '{');
  assert.deepEqual(createHistoryStore(storage, 'broken').read(), {});
  assert.throws(() => store.record('question-1', 'wrong'), /correct или unanswered/);
});


test('an image-first clue supports an empty prompt and keeps its media through generation', () => {
  const bank = fixture(5);
  const card = bank.topics[0].questions[0];
  Object.assign(card, { presentation: 'image', question: '',
    image: { src: 'media/questions/film-100.webp', alt: 'A hallway with a blue door' } });
  assert.deepEqual(validateBank(bank), []);
  const round = generate(bank, 1)[0];
  const generated = round.topics.flatMap(topic => topic.questions).find(question => question.id === card.id);
  assert.equal(generated.presentation, 'image');
  assert.equal(generated.question, '');
  assert.deepEqual(generated.image, card.image);
  card.image.alt = '';
  assert.match(validateBank(bank).join(' '), /описание изображения/);
  card.image = { src: '../private.webp', alt: 'A hallway' };
  assert.match(validateBank(bank).join(' '), /файл из media\/questions/);
});
