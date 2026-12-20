'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { compileFunction } = require('node:vm');

const source = readFileSync(path.join(__dirname, '../core/app.js'), 'utf8');
const start = source.indexOf('  function showIntro(');
const end = source.indexOf("  el('players').onclick", start);
const bootIntro = compileFunction('let intro;\n' + source.slice(start, end) + '\nreturn { showIntro, showRoundIntro };', [
  'bankMode', 'rounds', 'board', 'effectiveRound', 'stage', 'publish',
  'open', 'heading', 'dialog', 'el', 'setInterval', 'clearInterval', 'setTimeout', 'state', 'save', 'refreshBoardControls'
]);

function fixture({ bankMode = true, roundIndex = 0 } = {}) {
  let intro;
  let markup;
  let timer;
  let closed = false;
  let saved = false;
  const music = [];
  const quiz = { roundIndex };
  const rounds = ['Первый', 'Второй', 'Третий'].map((title, index) => ({
    title, topics: Array.from({ length: 5 }, (_, topic) => ({
      name: 'Тема ' + index + '.' + topic, illustration: index + '-' + topic + '.svg'
    }))
  }));
  const board = [{ title: 'Разминка', cover: { src: 'demo.jpg', alt: 'Разминка' } }];
  const dialog = { close() { closed = true; } };
  const controller = bootIntro(
    bankMode, rounds, board, round => round,
    { play: track => music.push(track), renderIntro: (_, value) => { intro = value; } },
    () => {}, value => { markup = value; }, value => value, dialog, () => ({}),
    () => 1, id => assert.equal(id, 1), (callback, delay) => { timer = { callback, delay }; },
    { games: { quiz } }, () => { saved = true; }, () => {}
  );
  return { ...controller, dialog, music, quiz, get intro() { return intro; },
    get markup() { return markup; }, get timer() { return timer; },
    get closed() { return closed; }, get saved() { return saved; } };
}

test('each round presents only its own five topics with their illustrations', async () => {
  const game = fixture();
  for (let round = 0; round < 3; round++) {
    const done = game.showIntro(round);
    assert.deepEqual(game.intro.topics.map(topic => topic.cover.src),
      Array.from({ length: 5 }, (_, topic) => round + '-' + topic + '.svg'));
    assert.equal(game.timer.delay, 5 * 2200);
    game.timer.callback();
    await done;
  }
});

test('the round intro cannot be skipped and marks the round only after the timer', async () => {
  const game = fixture({ roundIndex: 1 });
  const done = game.showRoundIntro('round-transition');
  assert.doesNotMatch(game.markup, /<button/);
  let cancellationPrevented = false;
  game.dialog.oncancel({ preventDefault() { cancellationPrevented = true; } });
  assert.equal(cancellationPrevented, true);
  assert.equal(game.closed, false);
  assert.equal(game.saved, false);
  assert.equal(game.quiz.introShownRound, undefined);
  assert.match(game.intro.topics[0].title, /^Второй/);

  game.timer.callback();
  await done;
  assert.equal(game.closed, true);
  assert.equal(game.saved, true);
  assert.equal(game.quiz.introShownRound, 1);
  assert.deepEqual(game.music, ['round-transition', 'quiz']);
});

test('a standalone pack presents the topics from its single board', async () => {
  const game = fixture({ bankMode: false });
  const done = game.showIntro(0);
  assert.deepEqual(game.intro.topics, [{ title: 'Разминка', cover: { src: 'demo.jpg', alt: 'Разминка' } }]);
  assert.equal(game.timer.delay, 3500);
  game.timer.callback();
  await done;
});
