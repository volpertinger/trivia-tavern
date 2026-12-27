'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {validSetName} = require('../core/question-content/validate.cjs');
test('set titles respect the Studio limit and remain visible on one logical line', () => {
  for (const name of ['Могучий Русский Санта', 'Я'.repeat(40), '🎄 Тест']) assert.ok(validSetName(name));
  for (const name of [null, '', '  ', 'А'.repeat(41), ' А', 'А  Б', 'А\nБ', 'А\u202eБ', '\u200b']) assert.ok(!validSetName(name));
});

test('host and player entry scripts parse before connecting to a room', () => {
  const { Script } = require('node:vm');
  for (const file of ['app.js', 'player.js']) {
    const path = require.resolve('../core/' + file);
    new Script(require('node:fs').readFileSync(path, 'utf8'), { filename: path });
  }
});
