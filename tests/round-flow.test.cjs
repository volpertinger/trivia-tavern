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
