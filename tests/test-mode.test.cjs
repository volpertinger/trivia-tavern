'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { compileFunction } = require('node:vm');
const source = readFileSync(require('node:path').join(__dirname, '../core/app.js'), 'utf8');
test('test mode exposes the final before playing cards, completed games stay closed', () => {
  const start = source.indexOf('  function canOpenFinal(');
  const end = source.indexOf('  async function changeRound(', start);
  const quiz = { played: [], final: false };
  const canOpen = compileFunction(source.slice(start, end) + 'return canOpenFinal;', ['game', 'cards'])(() => quiz, [{ id: 0 }]);
  assert.equal(canOpen(), false);
  quiz.testMode = true;
  assert.equal(canOpen(), true);
  quiz.final = true;
  assert.equal(canOpen(), false);
});
test('empty-room preview reveals and completes without creating players', () => {
  const start = source.indexOf('  function openTestPreview(');
  const end = source.indexOf('  async function openQuiz(', start);
  const nodes = { close: {}, reveal: {}, commit: {}, 'test-answer': {} };
  const calls = [];
  const preview = compileFunction(source.slice(start, end) + 'return openTestPreview;',
    ['openQuestionDialog','heading','escapeText','questionMarkup','timerMarkup','present','startTimer','settings','el','close','stopTimer','revealAnswer','publish','commit','answerMarkup'])(
      () => {}, x => x, x => x, () => '', () => '', (...x) => calls.push(x), x => calls.push(x),
      { finalSeconds: 30, questionSeconds: 20 }, id => nodes[id], () => {}, () => {}, x => calls.push(x), () => {},
      (...x) => calls.push(x), () => 'Answer');
  preview('Final', 'Question', 'Answer', null, null, true);
  assert.equal(calls[1], 30);
  nodes.reveal.onclick();
  assert.equal(calls[2], 'Answer');
  nodes.commit.onclick();
  assert.deepEqual(calls[3], [[], null, true]);
});
