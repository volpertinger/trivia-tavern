'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { verifyStudioPackage } = require('../.github/scripts/studio-package.cjs');

test('packaged lifecycle edits, restarts, exports and starts a pinned game outside read-only installation', { timeout: 60000 }, async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'trivia-package-test-'));
  const root = path.join(temp, 'installation');
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const repo = path.resolve(__dirname, '..');
  const write = async (name, bytes) => { const file = path.join(root, name); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, bytes); };
  for (const name of ['server.js', 'core/question-bank.js', 'core/launcher-qr.cjs', 'core/qrcode.js', 'core/room-state.cjs', 'core/turns.js']) await write(name, await fs.readFile(path.join(repo, name)));
  await fs.cp(path.join(repo, 'core/question-content'), path.join(root, 'core/question-content'), { recursive: true });
  await fs.cp(path.join(repo, 'studio'), path.join(root, 'studio'), { recursive: true });
  const topics = Array.from({ length: 5 }, (_, i) => ({ id: 'topic-' + i, name: 'Topic ' + i, description: '', illustration: 'media/topics/cover.svg',
    questions: [100,200,300,400,500].map(value => ({ id: 'question-' + i + '-' + value, value, difficulty: value <= 200 ? 'easy' : value <= 400 ? 'medium' : 'hard', question: 'Q', answer: 'A', image: null })) }));
  await write('question-bank/bank.json', JSON.stringify({ schemaVersion: 1, topics }));
  await write('question-bank/additional-questions.json', JSON.stringify({ schemaVersion: 1, questions: [] }));
  await write('question-bank/media/topics/cover.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  await write('games/polnoch/questions/sets.json', JSON.stringify({ schemaVersion: 1, sets: [{ id: 'test', name: 'Test', description: '', rounds: [{ themeIds: topics.map(v => v.id) }], final: { category: 'F', question: 'Q', answer: 'A' } }] }));
  for (const name of ['index.html', 'player.html', 'content.js', 'theme.css']) await write('games/polnoch/' + name, 'fixture');
  const originals = [];
  async function protect(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const name = path.join(dir, entry.name);
      if (entry.isDirectory()) await protect(name);
      else { originals.push([name, await fs.readFile(name)]); if (process.platform !== 'win32') await fs.chmod(name, 0o444); }
    }
  }
  await protect(root);
  await verifyStudioPackage(root);
  for (const [name, bytes] of originals) assert.deepEqual(await fs.readFile(name), bytes, name);
});
