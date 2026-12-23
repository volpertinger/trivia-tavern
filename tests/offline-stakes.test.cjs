'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { compileFunction } = require('node:vm');

const source = readFileSync(join(__dirname, '../core/app.js'), 'utf8');
const start = source.indexOf('  function collectStakes(');
const end = source.indexOf('  function resultText(', start);
const boot = compileFunction(
  'let scene; const present = (...args) => { scene = { question: args[1] }; };' +
  'const resolveAnswerImage = (_, answerImage) => answerImage;' +
  source.slice(start, end) + 'return { openAuction, openFinal, scene: () => scene };',
  ['room', 'playerIndices', 'game', 'heading', 'escapeText', 'open', 'player', 'el', 'close',
    'auctionRules', 'finalRules', 'adjudicate', 'canOpenFinal', 'finalForGame', 'stage', 'questionMarkup',
    'media', 'settings', 'startTimer', 'stopTimer', 'revealAnswer', 'publish', 'answerMarkup', 'commit', 'showResults',
    'state', 'window']
);

function fixture() {
  const scores = [500, 1200, 1000, -100];
  const names = scores.map((_, i) => 'Player ' + i);
  const inputs = [];
  const elements = new Map();
  const el = id => {
    if (!elements.has(id)) elements.set(id, { dataset: {}, setAttribute(name, value) { this[name] = value; } });
    return elements.get(id);
  };
  el('offline-stakes').elements = { namedItem: key => ({ valueAsNumber: inputs[Number(key.slice(6))] }) };
  const turns = [];
  const outcomes = [];
  let markup;
  let revealed = false;
  let results = 0;
  const app = boot(
    undefined, () => scores.map((_, index) => index), () => ({ scores }),
    String, String, html => { markup = html; }, i => names[i], el, () => {},
    { maxStake: 1000, deductOnMiss: true }, { deductOnMiss: true },
    (...args) => turns.push(args), () => true, ['Final topic', 'Final question', 'Correct answer'],
    undefined, question => question, {}, { finalSeconds: 30 }, () => {}, () => {},
    () => { revealed = true; }, () => {}, answer => answer,
    (...args) => outcomes.push(args), () => { results++; }, { names }, { TriviaTurnRules: require('../core/turns.js') }
  );
  function submit(...stakes) {
    inputs.splice(0, inputs.length, ...stakes);
    el('offline-stakes').onsubmit({ preventDefault() {} });
  }
  return { ...app, el, submit, turns, outcomes, get markup() { return markup; },
    get revealed() { return revealed; }, get results() { return results; } };
}

test('offline auction validates score limits and orders equal positive bids by player number', () => {
  const game = fixture();
  const card = { id: 3, special: { type: 'auction' }, title: 'Auction', question: 'Question' };
  game.openAuction(card);
  assert.match(game.markup, /name="stake-1" type="number" min="0" max="1000"/);
  game.submit(501, 1000, 400, 0);
  game.submit(0, 1001, 400, 0);
  game.submit(0, 400, 400, 1);
  game.submit(0, 400.5, 400, 0);
  assert.deepEqual(game.turns, []);
  game.submit(0, 400, 400, 0);
  assert.deepEqual(game.turns[0].slice(2), [[1, 2], 400, 400, undefined, true, [0, 400, 400, 0]]);
});

test('offline auction with all passes reveals the answer and records a scoreless question', () => {
  const game = fixture();
  game.openAuction({ id: 5, special: { type: 'auction' }, title: 'Auction', question: 'Question', answer: 'Answer' });
  game.submit(0, 0, 0, 0);
  assert.equal(game.revealed, true);
  assert.deepEqual(game.turns, []);
  game.el('commit').onclick();
  assert.deepEqual(game.outcomes, [[[0, 0, 0, 0], 5]]);
});

test('offline final reveals on request and settles each stake once the host judges it', () => {
  const game = fixture();
  game.openFinal();
  game.submit(200, 1200, 300, 0);
  assert.equal(game.scene().question, 'Final question');
  assert.equal(game.revealed, false);
  assert.doesNotMatch(game.markup, /Correct answer/);
  game.el('reveal').onclick();
  assert.equal(game.revealed, true);
  assert.match(game.el('final-review').innerHTML, /Correct answer/);
  assert.doesNotMatch(game.el('final-review').innerHTML, /disabled/);
  assert.equal(game.el('commit').disabled, true);
  game.el('commit').onclick();
  assert.deepEqual(game.outcomes, []);
  game.el('final-0-incorrect').onclick();
  game.el('final-1-correct').onclick();
  game.el('final-2-pass').onclick();
  assert.equal(game.el('commit').disabled, true); // zero stake still needs a verdict
  game.el('final-3-correct').onclick();
  assert.equal(game.el('commit').disabled, false);
  assert.match(game.el('final-delta-1').textContent, /\+1200.*2400/);
  assert.deepEqual(game.outcomes, []);
  game.el('commit').onclick();
  assert.deepEqual(game.outcomes, [[[-200, 1200, -300, 0], null, true]]);
  assert.equal(game.results, 1);
});
