'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { compileFunction } = require('node:vm');

const source = readFileSync(join(__dirname, '../core/app.js'), 'utf8');

test('the board keeps topic titles and opens the final only when every round is played', () => {
  const start = source.indexOf('  function canOpenFinal(');
  const end = source.indexOf('  async function changeRound(', start);
  const activateStart = source.indexOf('  function activateRounds(');
  const activateEnd = source.indexOf('  if (bankMode)', activateStart);
  const boot = compileFunction(
    'let rounds, cards, board; const game = () => state.games.quiz;' +
    source.slice(activateStart, activateEnd) + source.slice(start, end) +
    'return { activateRounds, canOpenFinal, board: () => board };', ['state']
  );
  const quiz = { played: [], roundIndex: 1, final: false };
  const app = boot({ games: { quiz } });
  app.activateRounds(['Логика', 'Кино'].map(name => ({
    topics: [{ name, illustration: name + '.svg', questions: [{ id: name, value: 100 }] }]
  })));
  assert.equal(app.board()[0].title, 'Кино');
  assert.equal(app.canOpenFinal(), false);
  quiz.played = [1];
  assert.equal(app.canOpenFinal(), false);
  quiz.played.push(0);
  assert.equal(app.canOpenFinal(), true);
  quiz.final = true;
  assert.equal(app.canOpenFinal(), false);
});

test('a bank round gets an auction without replacing a card already marked special', () => {
  const start = source.indexOf('  function activateRounds(');
  const end = source.indexOf('  if (bankMode)', start);
  const build = compileFunction('let rounds, cards, board;' + source.slice(start, end) +
    'return input => { activateRounds(input); return rounds; };', ['state'])({ games: { quiz: {} } });
  const round = type => ({ topics: [{ name: 'Тема', questions: [
    { id: 'auction', value: 100, ...(type ? { special: { type } } : {}) },
    { id: 'regular', value: 500 }
  ] }] });
  const result = build([round(), round('auction')]);
  assert.equal(result[0].topics[0].cards[1].special.type, 'auction');
  assert.equal(result[1].topics[0].cards[0].special.type, 'auction');
  assert.equal(result[1].topics[0].cards[1].special, undefined);
});


test('a round finds another 500-point card when its preferred card is a Cat in the Bag', () => {
  const start = source.indexOf('  function activateRounds(');
  const end = source.indexOf('  if (bankMode)', start);
  const build = compileFunction('let rounds, cards, board;' + source.slice(start, end) +
    'return input => { activateRounds(input); return board; };', ['state'])({ games: { quiz: {} } });
  const board = build([{ topics: [
    { name: 'Кот', questions: [{ id: 'cat', value: 500, special: { type: 'cat' } }] },
    { name: 'Обычная тема', questions: [{ id: 'regular', value: 500 }] }
  ] }]);
  assert.equal(board[0].cards[0].special.type, 'cat');
  assert.equal(board[1].cards[0].special.type, 'auction');
});


test('photo cards resolve shared media on every load without changing older image paths', () => {
  const start = source.indexOf('  function activateRounds(');
  const end = source.indexOf('  if (bankMode)', start);
  const build = compileFunction('let rounds, cards, board;' + source.slice(start, end) +
    'return input => { activateRounds(input); return board[0].cards; };', ['state'])({ games: { quiz: {} } });
  const photo = { id: 'photo', value: 100, presentation: 'image', image: { src: 'media/questions/cinema.webp' } };
  const legacy = { id: 'legacy', value: 200, image: { src: 'assets/1.jpg' } };
  const rounds = [{ topics: [{ name: 'Кино', questions: [photo, legacy] }] }];
  const paths = cards => cards.map(card => card.image.src);
  const expected = ['../../question-bank/media/questions/cinema.webp', 'assets/1.jpg'];
  assert.deepEqual(paths(build(rounds)), expected);
  assert.deepEqual(paths(build(rounds)), expected);
  assert.equal(photo.image.src, 'media/questions/cinema.webp');
});

test('shared answer art is resolved without changing the source bank and is hidden before reveal', () => {
  const start = source.indexOf('  function activateRounds(');
  const end = source.indexOf('  if (bankMode)', start);
  const build = compileFunction('let rounds, cards, board;' + source.slice(start, end) +
    'return input => { activateRounds(input); return board[0].cards[0]; };', ['state'])({ games: { quiz: {} } });
  const question = { id: 'illustrated', value: 100, presentation: 'image',
    image: { src: 'media/questions/detail.svg', alt: 'Detail' },
    answerImage: { src: 'media/questions/answer.svg', alt: 'Scene' } };
  const rounds = [{ topics: [{ name: 'Cinema', questions: [question] }] }];
  const card = build(rounds);
  assert.equal(card.answerImage.src, '../../question-bank/media/questions/answer.svg');
  assert.equal(question.answerImage.src, 'media/questions/answer.svg');
  const markupStart = source.indexOf('  function answerMarkup(');
  const markupEnd = source.indexOf('  function readinessMarkup(', markupStart);
  const render = compileFunction(source.slice(markupStart, markupEnd) + 'return answerMarkup;',
    ['stage', 'media', 'escapeText'])({ showAnswerImages: true }, {}, String);
  assert.equal(render('Answer', card.image, false, false, card.answerImage), '');
  assert.match(render('Answer', card.image, false, true, card.answerImage), /answer\.svg/);
});
