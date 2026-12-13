'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { compileQuestionContent } = require('../core/question-content/compiler.cjs');
const root = path.resolve(__dirname, '..');
const pack = process.argv[2] ?? 'polnoch';
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(pack)) throw new Error('Invalid game pack ID');

const dir = path.join(root, 'games', pack);
const bank = JSON.parse(fs.readFileSync(path.join(root, 'question-bank', 'bank.json'), 'utf8'));
const sets = JSON.parse(fs.readFileSync(path.join(dir, 'questions', 'sets.json'), 'utf8'));
const { questionsJs, questionSetsJs } = compileQuestionContent(bank, sets);
fs.writeFileSync(path.join(dir, 'questions.js'), questionsJs);
fs.writeFileSync(path.join(dir, 'question-sets.js'), questionSetsJs);
