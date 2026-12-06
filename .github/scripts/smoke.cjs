'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { createInterface } = require('node:readline');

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

  const server = spawn(launcher || process.execPath, launcher ? [] : ['server.js'], {
    cwd: root,
    env: { ...process.env, PORT: '0', TRIVIA_IP: '127.0.0.1', TRIVIA_LAUNCHER: '1' },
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
    try { await completed; } finally { clearTimeout(timeout); }
  }
}

smoke().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
