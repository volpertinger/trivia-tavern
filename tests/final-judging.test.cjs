'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createBoard, finalJudgments, markFinal, finalConfirmation, settlement, settleBoard } = require('../core/room-state.cjs');

function fixture(count, deductOnMiss = true) {
  const board = createBoard(count, { setId: null, background: null, cardCount: 1, roundCount: 1 }, false);
  board.game.scores = Array(count).fill(100);
  const ids = Array.from({ length: count }, (_, id) => id);
  const question = {
    id: 'final', context: { kind: 'final', cardId: null, deductOnMiss },
    closed: true, eligible: ids.slice().reverse(),
    bids: ids.map(id => id % 4 === 0 ? 0 : 50),
    final: { answers: new Map(ids.map(id => [id, id % 4 === 3 ? '' : 'answer'])), judgments: new Map() }
  };
  const mark = (player, verdict, expected = null) => markFinal(question, { id: question.id, player, verdict, expected });
  return { board, question, ids, mark };
}

test('every final competitor must have an explicit verdict, including zero stakes; 32 rows settle by competitor ID', () => {
  const { board, question, ids, mark } = fixture(32);
  assert.deepEqual(finalJudgments(question).slice(0, 4), [null, null, null, 'pass']);
  assert.equal(mark(3, 'correct'), false);
  assert.equal(mark(1, 'pass'), false);
  assert.equal(mark(32, 'correct'), false);
  assert.equal(mark(1, 'correct'), true);
  assert.equal(mark(1, 'correct'), true); // idempotent retry
  assert.equal(mark(1, 'incorrect'), false); // stale expected value
  assert.equal(mark(1, 'incorrect', 'correct'), true);
  assert.equal(mark(1, 'correct', 'incorrect'), true);
  for (const id of ids.slice(1)) {
    if (id % 4 === 3 || id === 1) continue;
    assert.equal(mark(id, id % 4 === 2 ? 'incorrect' : 'correct'), true);
  }
  assert.equal(settlement(board, question), null);
  assert.equal(settleBoard(board, question), false);
  assert.deepEqual(board.game.scores, Array(32).fill(100));
  assert.equal(mark(0, 'incorrect'), true);
  const judgments = finalJudgments(question);
  assert.equal(finalConfirmation(question, judgments), true);
  assert.equal(finalConfirmation(question, undefined), false);
  assert.equal(finalConfirmation(question, judgments.slice(1)), false);
  assert.equal(finalConfirmation(question, judgments.map((v, id) => id === 0 ? 'correct' : v)), false);
  const result = settleBoard(board, question);
  assert.deepEqual(result.deltas, ids.map(id => [0, 50, -50, -50][id % 4]));
  assert.deepEqual(board.game.scores, ids.map(id => [100, 150, 50, 50][id % 4]));
  assert.equal(board.game.final, true);
  assert.equal(board.game.history.length, 1);
  assert.equal(board.version, 1);
  assert.equal(settleBoard(board, question), false);
});

test('all accepted passes still require confirmation; non-deducting final preserves scores on miss and pass', () => {
  const { board, question, mark } = fixture(4, false);
  question.closed = false;
  assert.deepEqual(finalJudgments(question), []);
  assert.equal(mark(0, 'correct'), false);
  question.closed = true;
  assert.equal(mark(0, 'correct'), true);
  assert.equal(mark(1, 'incorrect'), true);
  assert.equal(mark(2, 'correct'), true);
  assert.deepEqual(settlement(board, question).deltas, [0, 0, 50, 0]);
  const other = fixture(4);
  other.question.final.answers = new Map(other.ids.map(id => [id, '']));
  assert.equal(finalConfirmation(other.question, []), false);
  assert.equal(finalConfirmation(other.question, Array(4).fill('pass')), true);
  assert.deepEqual(settlement(other.board, other.question).deltas, [0, -50, -50, -50]);
});
