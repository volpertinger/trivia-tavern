'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { catInBagChoices } = require('../core/turns.js');

test('cat in a bag first asks who opened the tile when no chooser is set', () => {
  assert.deepEqual(catInBagChoices([0, 1, 2], null), {
    stage: 'opener', candidates: [0, 1, 2],
  });
});

test('cat in a bag excludes the current chooser from recipient choices', () => {
  assert.deepEqual(catInBagChoices([0, 1, 2], 1), {
    stage: 'recipient', candidates: [0, 2],
  });
});

test('cat in a bag selects the only other player directly in a two-player game', () => {
  assert.deepEqual(catInBagChoices([0, 1], 0), {
    stage: 'recipient', candidates: [1],
  });
});

test('invalid chooser falls back to selecting an opener and invalid indices are ignored', () => {
  assert.deepEqual(catInBagChoices([0, 1, 1, -1, 2.5], 99), {
    stage: 'opener', candidates: [0, 1],
  });
});

test('cat in a bag is unavailable when there is no possible recipient', () => {
  assert.deepEqual(catInBagChoices([0], 0), {
    stage: 'unavailable', candidates: [],
  });
});
