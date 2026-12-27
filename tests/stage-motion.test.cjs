const test = require('node:test');
const assert = require('node:assert/strict');
const { styleSource } = require('./style-source.cjs');
const css = styleSource(require('node:path').join(__dirname, '../core/styles.css'));

test('stage entrances respect motion preferences and leave controls interactive', () => {
  const block = css.split('@media (prefers-reduced-motion: no-preference) {')
    .find(part => part.includes('@keyframes tavern-fly'));
  assert.ok(block);
  const rules = block.split('\n}')[0];
  assert.match(rules, /\.intro-slide::after\s*\{[^}]*pointer-events: none;[^}]*animation: tavern-fly/);
  assert.match(rules, /\.question-content:has\(> \.clue\) > #dialog-title\s*\{\s*animation: tavern-stamp/);
  assert.doesNotMatch(rules, /infinite|animation-delay/);
});
