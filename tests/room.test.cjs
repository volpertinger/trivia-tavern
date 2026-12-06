'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { compileFunction } = require('node:vm');

const root = path.resolve(__dirname, '..');

async function launch(t, pack, interfaces) {
  const env = { ...process.env, PORT: '0', TRIVIA_IP: '127.0.0.1', TRIVIA_LAUNCHER: '1' };
  delete env.TRIVIA_PACK;
  if (pack) env.TRIVIA_PACK = pack;
  const args = interfaces ? ['-e', `require('node:os').networkInterfaces = () => (${JSON.stringify(interfaces)}); require('./server.js')`] :
    ['server.js'];
  if (interfaces) delete env.TRIVIA_IP;
  const server = spawn(process.execPath, args, { cwd: root, env, stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(server, 'close');
  t.after(async () => {
    server.stdin.end();
    await closed;
  });

  const lines = createInterface({ input: server.stdout });
  try {
    const [line] = await Promise.race([
      once(lines, 'line'),
      closed.then(([code]) => { throw new Error('Server exited before startup: ' + code); }),
    ]);
    const [status, host, player] = line.split('\t');
    assert.equal(status, 'TRIVIA_READY');

    const request = (route, options) => fetch(new URL(route, host), {
      signal: AbortSignal.timeout(3000),
      ...options,
    });
    const admission = await request(host, { redirect: 'manual' });
    assert.equal(admission.status, 303);
    const panel = admission.headers.get('location');
    const cookie = admission.headers.get('set-cookie').split(';')[0];
    await admission.text();
    const hostHeaders = { cookie, 'Content-Type': 'application/json' };

    async function post(route, body, expected = 200) {
      const response = await request('/api/' + route, {
        method: 'POST',
        headers: route === 'host' ? hostHeaders : { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, expected, route);
      return response.json();
    }

    async function snapshot() {
      const response = await request('/api/events');
      assert.equal(response.status, 200);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let frame = '';
      try {
        while (!frame.includes('\n\n')) {
          const { value, done } = await reader.read();
          assert.equal(done, false, 'event stream closed before snapshot');
          frame += decoder.decode(value, { stream: true });
        }
        return JSON.parse(frame.split('\n')[0].slice('data: '.length));
      } finally {
        await reader.cancel();
      }
    }

    return { request, post, snapshot, panel, hostHeaders, player };
  } finally {
    lines.close();
  }
}

test('lobby offers Wi-Fi and Ethernet before virtual or self-assigned addresses', { timeout: 10_000 }, async t => {
  const ipv4 = address => ({ address, family: 'IPv4', internal: false });
  const { snapshot, player } = await launch(t, 'demo', {
    'vEthernet (Wi-Fi)': [ipv4('172.20.0.1')],
    'Wi-Fi 2': [ipv4('169.254.1.2')],
    Ethernet: [ipv4('192.168.2.4'), ipv4('192.168.2.4')],
    'Wi-Fi': [ipv4('192.168.1.4')],
  });
  const lobby = await snapshot();
  assert.equal(lobby.joinUrl, player);
  assert.deepEqual(lobby.joinAddresses.map(({ url }) => new URL(url).hostname),
    ['192.168.1.4', '192.168.2.4', '172.20.0.1', '169.254.1.2']);
  assert.ok(lobby.joinAddresses.every(({ url }) => new URL(url).port === new URL(player).port));
});

test('two players play a QR room using the demo pack', { timeout: 65_000 }, async t => {
  const { request, post, snapshot, panel, hostHeaders, player } = await launch(t, 'demo');
  assert.equal(panel, '/games/demo/index.html?room=1');
  assert.match(await (await request(panel, { headers: hostHeaders })).text(), /src="content\.js"/);
  assert.match(await (await request('/games/demo/content.js', { headers: hostHeaders })).text(), /Эверест/);
  assert.equal((await request('/games/demo/content.js')).status, 404);
  assert.equal((await request('/games/polnoch/assets/8.jpg')).status, 404);
  assert.match(await (await request('/games/demo/screen.html?room=1')).text(), /Разминка/);

  const lobby = await snapshot();
  assert.equal(lobby.joinUrl, player);
  assert.deepEqual(lobby.joinAddresses, [{ name: 'TRIVIA_IP', url: player }]);
  assert.match(await (await request(lobby.joinUrl)).text(), /Разминка · пульт игрока/);
  assert.match(await (await request('/theme.css')).text(), /общую тему/);

  const first = await post('join', { name: 'Анна' });
  const second = await post('join', { name: 'Борис' });
  await post('ready', { token: first.token, ready: true });
  await post('host', { action: 'start' }, 409);
  await post('ready', { token: second.token, ready: true });
  await post('host', { action: 'start' });

  assert.equal(first.roomId, lobby.roomId);
  assert.deepEqual(await post('reconnect', { token: first.token }), first);
  await post('reconnect', { token: 'invalid-code' }, 409);
  await post('join', { name: 'Анна' }, 409);
  assert.deepEqual((await snapshot()).players, [
    { id: first.id, name: 'Анна', ready: true },
    { id: second.id, name: 'Борис', ready: true },
  ]);

  const scene = { question: 'Вопрос', answer: 'Приватный ответ', answerImage: { src: 'answer.webp' } };
  await post('host', { action: 'publish', view: { scene } });
  assert.deepEqual((await snapshot()).display.scene, { question: scene.question });

  const id = 'demo-question';
  await post('host', { action: 'question', id, eligible: [first.id, second.id], seconds: 20 });
  let view = await snapshot();
  assert.ok(view.question.deadline > view.now);
  await post('host', { action: 'skip', id }, 409);
  await post('buzz', { id, token: first.token });
  view = await snapshot();
  assert.equal(view.question.active, first.id);
  assert.equal(view.question.deadline, null);
  assert.ok(view.question.answerDeadline > view.now);
  await delay(view.question.answerDeadline - view.now + 50);
  view = await snapshot();
  assert.ok(view.now >= view.question.answerDeadline);
  assert.equal(view.question.active, first.id);
  assert.deepEqual(view.question.tried, []);
  assert.equal(view.question.closed, false);
  assert.equal(view.lastMiss, null);
  await post('buzz', { id, token: second.token }, 409);
  await post('host', { action: 'skip', id }, 409);

  await post('host', { action: 'judge', id, player: first.id, correct: false });
  view = await snapshot();
  assert.deepEqual(view.question.tried, [first.id]);
  assert.ok(view.question.deadline > view.now);
  await post('buzz', { id, token: first.token }, 409);
  await post('buzz', { id, token: second.token });
  await post('host', { action: 'judge', id, player: second.id, correct: true });
  view = await snapshot();
  assert.equal(view.question.closed, true);
  assert.equal(view.question.deadline, null);

  const unanswered = 'unanswered-question';
  await post('host', { action: 'question', id: unanswered, eligible: [first.id, second.id], seconds: 20 });
  view = await snapshot();
  await delay(view.question.deadline - view.now + 50);
  view = await snapshot();
  assert.ok(view.now >= view.question.deadline);
  assert.equal(view.question.id, unanswered);
  assert.equal(view.question.closed, false);
  assert.deepEqual(view.question.tried, []);
  assert.deepEqual(await post('reconnect', { token: first.token }), first);
  await post('buzz', { id: unanswered, token: first.token });
  view = await snapshot();
  assert.equal(view.question.remaining, 0);
  assert.equal(view.question.active, first.id);
  assert.ok(view.question.answerDeadline > view.now);
  await post('host', { action: 'skip', id: unanswered }, 409);
  await post('host', { action: 'judge', id: unanswered, player: first.id, correct: false });
  view = await snapshot();
  assert.ok(view.now >= view.question.deadline);
  assert.equal(view.question.closed, false);
  await post('buzz', { id: unanswered, token: first.token }, 409);
  await post('buzz', { id: unanswered, token: second.token });
  await post('host', { action: 'judge', id: unanswered, player: second.id, correct: true });
  assert.equal((await snapshot()).question.closed, true);

  const skip = 'skip-question';
  await post('host', { action: 'question', id: skip, eligible: [first.id, second.id], seconds: 20 });
  view = await snapshot();
  await delay(view.question.deadline - view.now + 50);
  await post('host', { action: 'skip', id: skip });
  assert.equal((await snapshot()).question.closed, true);
  await post('buzz', { id: skip, token: second.token }, 409);
});

for (const pack of ['polnoch', 'demo']) {
  test('all ' + pack + ' images load over HTTP', { timeout: 15_000 }, async t => {
    const { panel, request } = await launch(t, pack === 'polnoch' ? undefined : pack);
    assert.equal(panel, '/games/' + pack + '/index.html?room=1');
    const filename = path.join(root, 'games', pack, 'content.js');
    const source = await readFile(filename, 'utf8');
    const { media } = compileFunction(source + '\nreturn gameContent;', [], { filename })();
    const images = [
      ...media.quiz, ...media.estimate, ...media.list, media.final,
      ...(media.topics ?? []), ...Object.values(media.answers ?? {}),
    ];
    for (const { src } of images) {
      const route = '/games/' + pack + '/' + src;
      const response = await request(route);
      assert.equal(response.status, 200, route);
      assert.match(response.headers.get('content-type'), /^image\//, route);
      assert.ok((await response.arrayBuffer()).byteLength > 0, route);
    }
  });
}
