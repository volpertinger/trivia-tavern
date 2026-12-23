'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { compileQuestionContent } = require('../core/question-content/compiler.cjs');
const { sharedPlayableTopics } = require('../core/question-content/validate.cjs');
const root = path.resolve(__dirname, '..');
const pack = process.argv[2] ?? 'polnoch';
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(pack)) throw new Error('Invalid game pack ID');

const dir = path.join(root, 'games', pack);
const bank = JSON.parse(fs.readFileSync(path.join(root, 'question-bank', 'bank.json'), 'utf8'));
const sets = JSON.parse(fs.readFileSync(path.join(dir, 'questions', 'sets.json'), 'utf8'));
// Validate ownership across all shipped packs before replacing generated files.
const setsByPack = {};
for (const entry of fs.readdirSync(path.join(root, 'games'), { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const file = path.join(root, 'games', entry.name, 'questions', 'sets.json');
  if (fs.existsSync(file)) setsByPack[entry.name] = JSON.parse(fs.readFileSync(file, 'utf8'));
}
const conflicts = sharedPlayableTopics(setsByPack);
if (conflicts.length) throw new Error('Overlapping playable sets: ' + conflicts.map(([id, owners]) =>
  id + ' (' + owners.map(owner=>owner.pack+'/'+owner.id).join(', ') + ')').join('; '));
const { questionsJs, questionSetsJs } = compileQuestionContent(bank, sets);
fs.writeFileSync(path.join(dir, 'questions.js'), questionsJs);
fs.writeFileSync(path.join(dir, 'question-sets.js'), questionSetsJs);
