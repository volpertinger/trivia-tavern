'use strict';

const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const pack = process.argv[2] ?? 'polnoch';
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(pack)) throw new Error('Invalid game pack ID');

const dir = path.join(root, 'games', pack);
const bank = JSON.parse(fs.readFileSync(path.join(root, 'question-bank', 'bank.json'), 'utf8'));
const sets = JSON.parse(fs.readFileSync(path.join(dir, 'questions', 'sets.json'), 'utf8'));
const browserBank = {
  ...bank,
  topics: bank.topics.map(topic => ({
    ...topic,
    illustration: '../../question-bank/' + topic.illustration
  }))
};
fs.writeFileSync(path.join(dir, 'questions.js'), "'use strict';\nwindow.gameQuestionBank = " + JSON.stringify(browserBank) + ";\n");
fs.writeFileSync(path.join(dir, 'question-sets.js'), "'use strict';\nwindow.gameQuestionSets = " + JSON.stringify(sets) + ";\n");
