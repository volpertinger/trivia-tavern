'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');

async function launch(root, launcher, workspace, studio) {
  const child = spawn(launcher || process.execPath, launcher ? studio ? ['--studio'] : [] : [studio ? 'studio/server.cjs' : 'server.js'], {
    cwd: root, env: { ...process.env, PORT: '0', TRIVIA_IP: '127.0.0.1', TRIVIA_STUDIO_HOME: workspace,
      TRIVIA_STUDIO_PORT: '0', TRIVIA_STUDIO_LAUNCHER: '1', TRIVIA_LAUNCHER: '1' }, stdio: ['pipe', 'pipe', 'pipe']
  });
  const closed = once(child, 'close'); closed.catch(() => {});
  const lines = createInterface({ input: child.stdout });
  const timeout = setTimeout(() => child.kill(), 120000);
  try {
    const [line] = await Promise.race([once(lines, 'line'), closed.then(() => { throw new Error('Packaged process failed to start'); })]);
    const fields = line.split('\t');
    assert.equal(fields[0], studio ? 'TRIVIA_STUDIO_READY' : 'TRIVIA_READY');
    const origin = new URL(fields[1]).origin;
    const admission = await fetch(fields[1], { redirect: 'manual' }); assert.equal(admission.status, 303);
    const cookie = admission.headers.get('set-cookie').split(';')[0];
    return { origin, cookie, async close() { lines.close(); child.stdin.end(); try { await closed; } finally { clearTimeout(timeout); } } };
  } catch (error) { child.kill(); await closed; clearTimeout(timeout); lines.close(); throw error; }
}

async function verifyStudioPackage(root, launcher) {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'trivia-package-lifecycle-'));
  const original = await fs.readFile(path.join(root, 'question-bank/bank.json'));
  let editor, game;
  try {
    editor = await launch(root, launcher, workspace, true);
    const get = () => fetch(editor.origin + '/studio/api/v1/workspace', { headers: { cookie: editor.cookie } }).then(r => r.json());
    let state = await get();
    const post = async (route, body, status = 200) => {
      const response = await fetch(editor.origin + '/studio/api/v1' + route, { method: 'POST',
        headers: { cookie: editor.cookie, Origin: editor.origin, 'Content-Type': 'application/json', 'X-Studio-CSRF': state.csrf }, body: JSON.stringify(body) });
      assert.equal(response.status, status, route); return response.json();
    };
    const marker = 'Packaged persistence ' + randomUUID();
    const questionId = state.data.bank.topics[0].questions[0].id;
    await post('/commands', { baseRevision: state.revision.id, commands: [{ type: 'updateQuestion', questionId, set: { answer: marker } }] });
    state = await get(); const revision = state.revision.id;
    await post('/apply', { baseRevision: revision });
    const exported = await post('/export', { baseRevision: revision, mode: 'draft' }, 201);
    const packet = await fetch(editor.origin + exported.download, { headers: { cookie: editor.cookie } }).then(r => r.json());
    assert.equal(packet.manifest.revision, revision); assert.ok(packet.files['CHANGES.md']);
    await editor.close(); editor = null;
    // Simulates restarting/updating the application: the installation is only
    // a source, while the same external user workspace retains revisions.
    editor = await launch(root, launcher, workspace, true); state = await get();
    assert.equal(state.revision.id, revision); assert.equal(state.active.id, revision);
    assert.equal(state.data.bank.topics[0].questions[0].answer, marker);
    game = await launch(root, launcher, workspace, false);
    const js = await fetch(game.origin + '/games/polnoch/questions.js', { headers: { cookie: game.cookie } });
    assert.equal(js.status, 200); assert.ok((await js.text()).includes(marker));
    for (const route of ['/studio/api/v1/workspace', '/question-bank/bank.json', '/games/polnoch/questions.js'])
      assert.equal((await fetch(game.origin + route)).status, 404);
    await post('/apply', { baseRevision: revision }, 409);
    assert.deepEqual(await fs.readFile(path.join(root, 'question-bank/bank.json')), original);
  } finally {
    await game?.close(); await editor?.close(); await fs.rm(workspace, { recursive: true, force: true });
  }
}
module.exports = { verifyStudioPackage };
