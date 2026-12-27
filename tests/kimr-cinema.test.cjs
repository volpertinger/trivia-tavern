'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const bank = require('../question-bank/bank.json');

test('Kimr cinema uses distinct JPEG clues and reveals', () => {
  const topic = bank.topics.find(t => t.id === 'kimr-cropped-cinema');
  const used = new Set();
  for (const card of topic.questions) {
    for (const { src } of [card.image, card.answerImage]) {
      assert.match(src, /^media\/questions\/.+\.jpg$/);
      assert.ok(!used.has(src), src);
      used.add(src);
      const data = fs.readFileSync(path.join(__dirname, '../question-bank', src));
      assert.equal(data.readUInt16BE(0), 0xffd8, src);
      assert.equal(data.readUInt16BE(data.length - 2), 0xffd9, src);
    }
  }
});
