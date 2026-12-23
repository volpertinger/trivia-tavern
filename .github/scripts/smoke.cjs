'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { readFile, mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');

async function smokeStudio(root, launcher) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'trivia-studio-package-'));
  const bank = path.join(root, 'question-bank', 'bank.json');
  const original = await readFile(bank);
  const child = spawn(launcher || process.execPath, launcher ? ['--studio'] : ['studio/server.cjs'], {
    cwd: root, env: { ...process.env, TRIVIA_STUDIO_HOME: workspace, TRIVIA_STUDIO_PORT: '0', TRIVIA_STUDIO_LAUNCHER: '1' },
    stdio: ['pipe', 'pipe', 'inherit']
  });
  const lines = createInterface({ input: child.stdout });
  const completed = once(child, 'close'); completed.catch(() => {});
  const timeout = setTimeout(() => child.kill(), 120_000);
  try {
    const [line] = await Promise.race([once(lines,'line'),completed.then(([code])=>{throw new Error('Packaged Studio exited: '+code);})]);
    const [status,login] = line.split('\t');
    assert.equal(status,'TRIVIA_STUDIO_READY');
    const origin = new URL(login).origin;
    assert.equal(new URL(login).hostname,'127.0.0.1');
    assert.equal((await fetch(origin+'/studio/api/v1/workspace')).status,401);
    const admission = await fetch(login,{redirect:'manual'});
    assert.equal(admission.status,303);
    const cookie = admission.headers.get('set-cookie').split(';')[0];
    const page = await fetch(origin+'/studio/',{headers:{cookie}});
    assert.equal(page.status,200); assert.match(await page.text(),/Банк вопросов/);
    const state = await (await fetch(origin+'/studio/api/v1/workspace',{headers:{cookie}})).json();
    assert.ok(state.statistics.activeTopics >= 25);
    assert.ok(state.statistics.activeQuestions >= 125);
    assert.equal(state.issues.filter(issue=>issue.severity==='error').length,0);
    const cover = await fetch(origin+'/studio/api/v1/media/'+state.media['question-bank/media/topics/world.svg'],{headers:{cookie}});
    assert.equal(cover.status,200);assert.match(await cover.text(),/<svg/);
    assert.deepEqual(await readFile(bank),original);
  } finally {
    lines.close(); child.stdin.end();
    try { await completed; } finally { clearTimeout(timeout); await rm(workspace,{recursive:true,force:true}); }
  }
}

async function smoke() {
  const [, , directory, architecture, launcher] = process.argv;
  const root = path.resolve(directory);
  assert.equal(process.arch, architecture);
  assert.equal((await readFile(path.join(root, 'VERSION'), 'utf8')).trim(), process.env.APP_VERSION);

  const source = await readFile(path.join(root, 'settings.json'), 'utf8');
  const settings = JSON.parse(source);
  assert.equal(settings.questionSeconds, 20);
  assert.equal(settings.answerSeconds, 10);
  assert.equal(settings.minPlayers, 2);
  assert.equal(settings.maxPlayers, 12);

  const workspace = await mkdtemp(path.join(tmpdir(), 'trivia-game-package-'));
  const server = spawn(launcher || process.execPath, launcher ? [] : ['server.js'], {
    cwd: root,
    env: { ...process.env, PORT: '0', TRIVIA_IP: '127.0.0.1', TRIVIA_LAUNCHER: '1', TRIVIA_STUDIO_HOME: workspace },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const lines = createInterface({ input: server.stdout });
  const completed = once(server, 'close');
  // A failed spawn can reject before cleanup reaches the close promise.
  completed.catch(() => {});
  const timeout = setTimeout(() => server.kill(), 15_000);

  try {
    const [line] = await Promise.race([
      once(lines, 'line'),
      completed.then(([code]) => { throw new Error('Packaged server exited before startup: ' + code); }),
    ]);
    const [status, host, player] = line.split('\t');
    assert.equal(status, 'TRIVIA_READY');
    const response = await fetch(player, { signal: AbortSignal.timeout(5_000) });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/html/);
    await response.text();
    const admission = await fetch(host, { redirect: 'manual', signal: AbortSignal.timeout(5_000) });
    assert.equal(admission.status, 303);
    const cookie = admission.headers.get('set-cookie').split(';')[0];
    const panel = await fetch(new URL(admission.headers.get('location'), host), {
      headers: { cookie },
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(panel.status, 200);
    await panel.text();

    const sharedCover = await fetch(new URL('/question-bank/media/topics/world.svg', player), {
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(sharedCover.status, 200);
    assert.equal(sharedCover.headers.get('content-type'), 'image/svg+xml');
    assert.match(await sharedCover.text(), /<svg/);

    for (const asset of ['/core/assets/backgrounds/winter.webp', '/games/polnoch/media/topics/world.webp']) {
      const image = await fetch(new URL(asset, player), { signal: AbortSignal.timeout(5_000) });
      assert.equal(image.status, 200, asset);
      assert.equal(image.headers.get('content-type'), 'image/webp', asset);
      assert.equal(Buffer.from(await image.arrayBuffer()).toString('ascii', 8, 12), 'WEBP', asset);
    }
  } finally {
    lines.close();
    server.stdin.end();
    try { await completed; } finally { clearTimeout(timeout); await rm(workspace,{recursive:true,force:true}); }
  }
  await smokeStudio(root, launcher);
  await require('./studio-package.cjs').verifyStudioPackage(root, launcher);
}

smoke().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
