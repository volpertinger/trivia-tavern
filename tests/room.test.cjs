'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { cp, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { compileFunction } = require('node:vm');

const root = path.resolve(__dirname, '..');

async function launch(t, pack, interfaces, directory = root, setup) {
  const env = { ...process.env, PORT: '0', TRIVIA_IP: '127.0.0.1', TRIVIA_LAUNCHER: '1' };
  delete env.TRIVIA_PACK;
  delete env.TRIVIA_SETUP;
  if (setup) env.TRIVIA_SETUP = JSON.stringify(setup);
  if (pack) env.TRIVIA_PACK = pack;
  const args = interfaces ? ['-e', `require('node:os').networkInterfaces = () => (${JSON.stringify(interfaces)}); require('./server.js')`] :
    [path.join(directory, 'server.js')];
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
    const [status, host, player, screen, phone, qr] = line.split('\t');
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

    return { request, post, snapshot, panel, hostHeaders, player, phone, qr };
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

test('two players play a QR room using the demo pack', { timeout: 20_000 }, async t => {
  const { request, post, snapshot, panel, hostHeaders, player } = await launch(t, 'demo');
  assert.equal(panel, '/games/demo/index.html?room=1');
  assert.match(await (await request(panel, { headers: hostHeaders })).text(), /src="content\.js"/);
  assert.match(await (await request('/core/turns.js', { headers: hostHeaders })).text(), /catInBagChoices/);
  assert.equal((await request('/core/turns.js')).status, 404);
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
  assert.deepEqual(await post('reconnect', { name: 'Анна' }), first);
  await post('reconnect', { name: 'Незнакомец' }, 409);
  await post('reconnect', { token: 'invalid-code' }, 409);
  assert.deepEqual(await post('join', { name: 'Анна' }), first);
  assert.deepEqual((await snapshot()).players, [
    { id: first.id, name: 'Анна', ready: true, avatarId: 'gnome', color: '#e76f51' },
    { id: second.id, name: 'Борис', ready: true, avatarId: 'winter-wizard', color: '#f4a261' },
  ]);

  const scene = { question: 'Вопрос', answer: 'Приватный ответ', answerImage: { src: 'answer.webp' } };
  await post('host', { action: 'publish', view: { scene } });
  assert.deepEqual((await snapshot()).display.scene, { question: scene.question });

  const id = 'demo-question';
  await post('host', { action: 'question', id, eligible: [first.id, second.id] });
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

});

test('profiles keep the chosen avatar and assigned color when rejoining by username', { timeout: 10_000 }, async t => {
  const { post, snapshot, request } = await launch(t, 'demo');
  const first = await post('join', { name: '  Анна   Иванова ', avatarId: 'gnome' });
  assert.equal(first.avatarId, 'gnome');
  assert.equal(first.color, '#e76f51');

  const reused = await post('reconnect', { name: 'анна иванова', avatarId: 'dragon' });
  assert.deepEqual(reused, first);
  const duplicate = await post('join', { name: 'АННА ИВАНОВА', avatarId: 'dragon' });
  assert.deepEqual(duplicate, first);
  assert.deepEqual((await snapshot()).players, [{
    id: first.id, name: 'Анна Иванова', ready: false, avatarId: 'gnome', color: '#e76f51'
  }]);

  for (const id of [
    'gnome', 'winter-wizard', 'elf', 'dragon', 'owl', 'innkeeper', 'bard', 'knight', 'cat', 'fox',
    'raven', 'alchemist', 'snowman', 'nutcracker', 'gingerbread', 'star-fairy', 'deer', 'goblin',
    'gnome', 'tavern-ghost'
  ]) {
    const response = await request('/core/assets/avatars/' + id + '.svg');
    assert.equal(response.status, 200, id);
    assert.match(response.headers.get('content-type'), /image\/svg\+xml/);
    assert.match(await response.text(), /<svg/);
  }
  assert.equal((await request('/core/assets/avatars/not-an-avatar.svg')).status, 404);
});

test('auction bids are private until reveal and choose bidders by descending stake', { timeout: 20_000 }, async t => {
  const { post, snapshot } = await launch(t, 'demo');
  const first = await post('join', { name: 'Анна' });
  const second = await post('join', { name: 'Борис' });
  for (const { token } of [first, second]) await post('ready', { token, ready: true });
  await post('host', { action: 'start' });

  const id = 'auction-question';
  await post('host', {
    action: 'question', id, auction: true, eligible: [first.id, second.id], maxStakes: [500, 700],
  });
  let view = await snapshot();
  assert.equal(view.question.deadline, null);
  assert.deepEqual(view.question.auction.submitted, [false, false]);
  assert.equal(view.question.auction.stakes, null);

  await post('bid', { id, token: first.token, stake: 200 });
  await post('bid', { id, token: second.token, stake: 500 });
  await post('bid', { id, token: first.token, stake: 300 }, 409);
  await post('bid', { id, token: second.token, stake: 701 }, 409);
  view = await snapshot();
  assert.deepEqual(view.question.auction.submitted, [true, true]);
  assert.equal(view.question.auction.stakes, null);

  await post('host', { action: 'auction-close', id });
  view = await snapshot();
  assert.deepEqual(view.question.eligible, [second.id, first.id]);
  assert.deepEqual(view.question.auction.stakes, [200, 500]);
  assert.equal(view.question.active, second.id);
  await post('buzz', { id, token: first.token }, 409);
  await post('host', { action: 'judge', id, player: second.id, correct: false });
  view = await snapshot();
  assert.deepEqual(view.question.tried, [second.id]);
  assert.equal(view.question.active, first.id);
  await post('buzz', { id, token: second.token }, 409);
  await post('host', { action: 'judge', id, player: first.id, correct: true });
  view = await snapshot();
  assert.equal(view.question.closed, true);
  assert.equal(view.question.active, null);
});

test('button assignment rejects stale, ineligible, duplicate, and out-of-turn actions', { timeout: 10_000 }, async t => {
  const { post, snapshot } = await launch(t, 'demo');
  const players = await Promise.all(['Анна', 'Борис', 'Вера'].map(name => post('join', { name })));
  for (const { token } of players) await post('ready', { token, ready: true });
  await post('host', { action: 'start' });

  const [first, second, third] = players;
  const id = 'button-corners';
  await post('host', { action: 'question', id: '', eligible: [first.id, third.id] }, 409);
  await post('host', { action: 'question', id: 'duplicate-eligible', eligible: [first.id, first.id] }, 409);
  await post('host', { action: 'question', id, eligible: [first.id, third.id] });
  await post('host', { action: 'question', id: 'overlapping-question', eligible: [first.id] }, 409);
  await post('buzz', { id: 'stale-question', token: first.token }, 409);
  await post('buzz', { id, token: second.token }, 409);
  await post('buzz', { id, token: 'unknown-token' }, 409);
  await post('host', { action: 'judge', id, player: first.id, correct: true }, 409);

  await post('buzz', { id, token: first.token });
  await post('buzz', { id, token: first.token }, 409);
  await post('buzz', { id, token: third.token }, 409);
  await post('host', { action: 'judge', id, player: third.id, correct: false }, 409);
  await post('host', { action: 'judge', id, player: first.id, correct: 'false' }, 409);
  await post('host', { action: 'judge', id, player: first.id, correct: false });

  let view = await snapshot();
  assert.deepEqual(view.question.tried, [first.id]);
  assert.equal(view.question.active, null);
  await post('buzz', { id, token: first.token }, 409);
  await post('buzz', { id, token: third.token });
  await post('host', { action: 'judge', id, player: third.id, correct: false });
  view = await snapshot();
  assert.equal(view.question.closed, true);
  assert.deepEqual(view.question.tried, [first.id, third.id]);
  assert.equal(view.question.deadline, null);
  await post('buzz', { id, token: third.token }, 409);
});

test('auction ties are stable, passes are excluded, and non-eligible players cannot bid', { timeout: 10_000 }, async t => {
  const { post, snapshot } = await launch(t, 'demo');
  const players = await Promise.all(['Анна', 'Борис', 'Вера', 'Глеб'].map(name => post('join', { name })));
  for (const { token } of players) await post('ready', { token, ready: true });
  await post('host', { action: 'start' });

  const [first, second, pass, excluded] = players;
  const id = 'auction-corners';
  await post('host', { action: 'question', id, auction: true,
    eligible: [first.id, second.id, pass.id], maxStakes: [250, 250, 250, 250] });
  await post('bid', { id, token: excluded.token, stake: 250 }, 409);
  await post('bid', { id, token: first.token, stake: 250 });
  await post('bid', { id, token: second.token, stake: 250 });
  await post('bid', { id, token: pass.token, stake: 0 });
  await post('bid', { id, token: pass.token, stake: 1 }, 409);
  await post('host', { action: 'auction-close', id });

  let view = await snapshot();
  assert.deepEqual(view.question.eligible, [first.id, second.id]);
  assert.equal(view.question.active, first.id);
  assert.deepEqual(view.question.auction.stakes, [250, 250, 0, 0]);
  await post('bid', { id, token: excluded.token, stake: 0 }, 409);
  await post('host', { action: 'auction-close', id }, 409);
  await post('host', { action: 'judge', id, player: first.id, correct: false });
  view = await snapshot();
  assert.equal(view.question.active, second.id);
  await post('host', { action: 'judge', id, player: second.id, correct: false });
  view = await snapshot();
  assert.equal(view.question.closed, true);
  assert.equal(view.question.active, null);
});

test('auction with only zero stakes closes without assigning a player', { timeout: 10_000 }, async t => {
  const { post, snapshot } = await launch(t, 'demo');
  const first = await post('join', { name: 'Анна' });
  const second = await post('join', { name: 'Борис' });
  for (const { token } of [first, second]) await post('ready', { token, ready: true });
  await post('host', { action: 'start' });

  const id = 'all-pass-auction';
  await post('host', { action: 'question', id, auction: true,
    eligible: [first.id, second.id], maxStakes: [100, 100] });
  await post('bid', { id, token: first.token, stake: 0 });
  await post('bid', { id, token: second.token, stake: 0 });
  await post('host', { action: 'auction-close', id });
  const view = await snapshot();
  assert.deepEqual(view.question.eligible, []);
  assert.equal(view.question.active, null);
  assert.equal(view.question.closed, true);
  assert.equal(view.question.deadline, null);
  await post('host', { action: 'judge', id, player: first.id, correct: true }, 409);
  await post('buzz', { id, token: first.token }, 409);
});

test('expired questions accept late answers until judged or skipped with custom timers', { timeout: 10_000 }, async t => {
  const directory = await settingsFixture(t, JSON.stringify({ questionSeconds: 1, answerSeconds: 2 }));
  const { post, snapshot } = await launch(t, 'demo', undefined, directory);
  const first = await post('join', { name: 'Анна' });
  const second = await post('join', { name: 'Борис' });
  for (const { token } of [first, second]) await post('ready', { token, ready: true });
  await post('host', { action: 'start' });

  let view;
  const unanswered = 'unanswered-question';
  await post('host', { action: 'question', id: unanswered, eligible: [first.id, second.id] });
  view = await snapshot();
  await delay(view.question.deadline - view.now + 50);
  view = await snapshot();
  assert.ok(view.now >= view.question.deadline);
  assert.equal(view.question.id, unanswered);
  assert.equal(view.question.closed, false);
  assert.deepEqual(view.question.tried, []);
  await post('buzz', { id: unanswered, token: first.token });
  view = await snapshot();
  assert.equal(view.question.remaining, 0);
  assert.equal(view.question.active, first.id);
  const timeToAnswer = view.question.answerDeadline - view.now;
  assert.ok(timeToAnswer > 1000 && timeToAnswer <= 2000);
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
  await post('host', { action: 'question', id: skip, eligible: [first.id, second.id] });
  view = await snapshot();
  await delay(view.question.deadline - view.now + 50);
  await post('host', { action: 'skip', id: skip });
  assert.equal((await snapshot()).question.closed, true);
  await post('buzz', { id: skip, token: second.token }, 409);
});

async function settingsFixture(t, source) {
  const directory = await mkdtemp(path.join(tmpdir(), 'trivia-settings-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await cp(path.join(root, 'server.js'), path.join(directory, 'server.js'));
  for (const file of ['launcher-qr.cjs', 'qrcode.js']) {
    await cp(path.join(root, 'core', file), path.join(directory, 'core', file));
  }
  await cp(path.join(root, 'games', 'demo'), path.join(directory, 'games', 'demo'), { recursive: true });
  await writeFile(path.join(directory, 'settings.json'), source);
  return directory;
}

test('settings control the room player limits and server timers', { timeout: 10_000 }, async t => {
  const custom = { minPlayers: 3, maxPlayers: 3, questionSeconds: 65, answerSeconds: 2, finalSeconds: 90 };
  const directory = await settingsFixture(t, '\uFEFF' + JSON.stringify({ ...custom, estimateSeconds: 25, listSeconds: 35 }));
  const { post, snapshot, request } = await launch(t, 'demo', undefined, directory);
  const lobby = await snapshot();
  assert.deepEqual(lobby.settings, custom);
  assert.equal((await request('/settings.json')).status, 404);

  const first = await post('join', { name: 'Анна' });
  const second = await post('join', { name: 'Борис' });
  for (const { token } of [first, second]) await post('ready', { token, ready: true });
  await post('host', { action: 'start' }, 409);
  const third = await post('join', { name: 'Вера' });
  await post('join', { name: 'Глеб' }, 409);
  await post('ready', { token: third.token, ready: true });
  await post('host', { action: 'start' });

  const id = 'custom-question';
  // Even a stale host sending its old timer cannot override the room configuration.
  await post('host', { action: 'question', id, eligible: [first.id, second.id, third.id], seconds: 20 });
  const question = await snapshot();
  assert.ok(question.question.deadline - question.now > 64_000);
  await post('buzz', { id, token: first.token });
  const answering = await snapshot();
  const answerTime = answering.question.answerDeadline - answering.now;
  assert.ok(answerTime > 1_000 && answerTime <= 2_000);
});

test('host can change room settings before start and cannot change them after start', { timeout: 10_000 }, async t => {
  const directory = await settingsFixture(t, '{}');
  const { post, snapshot } = await launch(t, 'demo', undefined, directory);
  const first = await post('join', { name: 'Player One' });
  const second = await post('join', { name: 'Player Two' });
  const updated = {
    minPlayers: 2, maxPlayers: 4, questionSeconds: 45, answerSeconds: 8,
    finalSeconds: 40
  };

  await post('host', { action: 'settings', settings: updated });
  assert.deepEqual((await snapshot()).settings, updated);
  await post('host', { action: 'settings', settings: { ...updated, minPlayers: 5, maxPlayers: 4 } }, 409);
  await post('host', { action: 'settings', settings: { ...updated, maxPlayers: 1 } }, 409);
  await post('host', { action: 'settings', settings: { ...updated, extraSetting: 1 } }, 409);

  await post('ready', { token: first.token, ready: true });
  await post('ready', { token: second.token, ready: true });
  await post('host', { action: 'start' });
  await post('host', { action: 'settings', settings: updated }, 409);
  assert.deepEqual((await snapshot()).settings, updated);
});

test('host cannot lower the maximum below the number of joined players', { timeout: 10_000 }, async t => {
  const directory = await settingsFixture(t, '{}');
  const { post, snapshot } = await launch(t, 'demo', undefined, directory);
  await post('join', { name: 'Player One' });
  await post('join', { name: 'Player Two' });
  await post('host', { action: 'settings', settings: {
    minPlayers: 2, maxPlayers: 1, questionSeconds: 20, answerSeconds: 10,
    finalSeconds: 30
  } }, 409);
  assert.equal((await snapshot()).settings.maxPlayers, 12);
});

test('invalid settings report the offending limit before startup', { timeout: 10_000 }, async t => {
  const directory = await settingsFixture(t, '{"minPlayers":4,"maxPlayers":3}');
  const server = spawn(process.execPath, [path.join(directory, 'server.js')], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
  const closed = once(server, 'close');
  let error = '';
  server.stderr.setEncoding('utf8');
  for await (const chunk of server.stderr) error += chunk;
  assert.equal((await closed)[0], 1);
  assert.match(error, /settings\.json.*minPlayers.*maxPlayers/);
});


for (const pack of ['polnoch', 'demo']) {
  test('all ' + pack + ' images load over HTTP', { timeout: 15_000 }, async t => {
    const { panel, request } = await launch(t, pack === 'polnoch' ? undefined : pack);
    assert.equal(panel, '/games/' + pack + '/index.html?room=1');
    const filename = path.join(root, 'games', pack, 'content.js');
    const source = await readFile(filename, 'utf8');
    const { media } = compileFunction(source + '\nreturn gameContent;', [], { filename })();
    const images = [
      ...media.quiz, media.final,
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

test('all player avatars use crisp pixel art and distinct image files', () => {
  const ids = ["gnome","winter-wizard","elf","dragon","owl","innkeeper","bard","knight","cat","fox","raven","alchemist","snowman","nutcracker","gingerbread","star-fairy","deer","goblin","phoenix","tavern-ghost"];
  const images = ids.map(id => {
    const source = require('node:fs').readFileSync(path.join(root, 'core', 'assets', 'avatars', id + '.svg'), 'utf8');
    assert.match(source, /shape-rendering="crispEdges"/, id);
    assert.match(source, /viewBox="0 0 16 16"/, id);
    return source;
  });
  assert.equal(new Set(images).size, ids.length);
});

test('launcher setup reaches the panel and phone access reveals only the current answer', { timeout: 10_000 }, async t => {
  const setup = { setId: 'random', count: 2, prefer: true, background: 'winter' };
  const { request, post, snapshot, panel, phone, qr } = await launch(t, 'polnoch', undefined, root, setup);
  assert.match(panel, /[?&]launcher=1/);
  assert.deepEqual((await snapshot()).launchSetup, setup);
  assert.equal(new URL(phone).pathname, '/host-phone');
  const rows = qr.split('/');
  assert.ok(rows.length >= 21 && rows.every(row => row.length === rows.length && /^[01]+$/.test(row)));
  assert.equal((await request('/api/host-answer')).status, 403);
  const admission = await request(phone, { redirect: 'manual' });
  assert.equal(admission.status, 303);
  const headers = { cookie: admission.headers.get('set-cookie').split(';')[0] };
  assert.equal((await request('/host-phone', { headers })).status, 200);
  assert.equal((await request(panel, { headers })).status, 404);
  assert.equal((await request('/api/host', { method: 'POST', headers })).status, 403);
  await post('host', { action: 'publish', view: { scene: { question: 'Какой ответ?' } }, hostAnswer: 'Секрет' });
  assert.deepEqual(await (await request('/api/host-answer', { headers })).json(), { question: 'Какой ответ?', answer: 'Секрет' });
  assert.doesNotMatch(JSON.stringify(await snapshot()), /Секрет/);
  await post('host', { action: 'publish', view: {} });
  assert.deepEqual(await (await request('/api/host-answer', { headers })).json(), { question: null, answer: null });
});

test('a host can finish after a miss and publish the answer only after the question closes', { timeout: 10_000 }, async t => {
  const { post, snapshot } = await launch(t, 'demo');
  const first = await post('join', { name: 'One' });
  const second = await post('join', { name: 'Two' });
  for (const { token } of [first, second]) await post('ready', { token, ready: true });
  await post('host', { action: 'start' });
  const id = 'finish-after-miss';
  const scene = { questionId: id, question: 'Question', answer: 'Answer', answerRevealed: true };
  await post('host', { action: 'question', id, eligible: [first.id, second.id] });
  await post('host', { action: 'publish', view: { scene } });
  assert.equal((await snapshot()).display.scene.answer, undefined);
  await post('host', { action: 'finish-after-miss', id }, 409);
  await post('buzz', { id, token: first.token });
  await post('host', { action: 'judge', id, player: first.id, correct: false });
  await post('host', { action: 'finish-after-miss', id: 'stale' }, 409);
  await post('host', { action: 'finish-after-miss', id });
  assert.equal((await snapshot()).question.closed, true);
  await post('buzz', { id, token: second.token }, 409);
  await post('host', { action: 'publish', view: { scene } });
  assert.deepEqual((await snapshot()).display.scene, scene);
});

test('players submit final stakes and answers privately before the host reveals and reviews', { timeout: 10_000 }, async t => {
  const { post, snapshot, request } = await launch(t, 'demo');
  const html = await (await request('/')).text();
  assert.match(html, /id="bid-form"/);
  assert.match(html, /id="final-answer-form"/);
  const first = await post('join', { name: 'One' });
  const second = await post('join', { name: 'Two' });
  for (const { token } of [first, second]) await post('ready', { token, ready: true });
  await post('host', { action: 'start' });
  const id = 'final-question';
  const payload = (action, extra) => ({ action, id, ...extra });
  await post('host', payload('question', { final: true, eligible: [first.id, second.id], maxStakes: [500, 500] }));
  await post('final-answer', { id, token: first.token, answer: 'Early' }, 409);
  await post('bid', { id, token: first.token, stake: 200 });
  await post('host', payload('auction-close'), 409);
  await post('bid', { id, token: second.token, stake: 0 });
  await post('host', payload('auction-close'));
  const scene = { questionId: id, question: 'Question', answer: 'Correct answer', answerRevealed: true };
  await post('host', { action: 'publish', view: { scene } });
  assert.equal((await snapshot()).display.scene.answer, undefined);
  assert.equal((await snapshot()).question.auction.stakes, null);
  await post('buzz', { id, token: second.token }, 409);
  await post('final-answer', { id: 'old', token: first.token, answer: 'Stale' }, 409);
  await post('final-answer', { id, token: first.token, answer: 'x'.repeat(501) }, 409);
  await post('final-answer', { id, token: first.token, answer: '  Private guess  ' });
  await post('final-answer', { id, token: first.token, answer: 'Duplicate' }, 409);
  assert.deepEqual((await snapshot()).question.final.submitted, [true, false]);
  assert.doesNotMatch(JSON.stringify(await snapshot()), /Private guess/);
  await post('host', payload('final-review'), 409);
  await post('host', payload('final-reveal'), 409);
  await post('final-answer', { id, token: second.token, answer: '' });
  await post('host', payload('final-reveal'));
  await post('host', { action: 'publish', view: { scene } });
  assert.deepEqual((await snapshot()).display.scene, scene);
  assert.deepEqual((await post('host', payload('final-review'))).entries,
    [{ answer: 'Private guess', stake: 200 }, { answer: '', stake: 0 }]);
  assert.doesNotMatch(JSON.stringify(await snapshot()), /Private guess/);
  await post('final-answer', { id, token: second.token, answer: 'Too late' }, 409);
});


test('only a completed set of final answers can close a final after the timer', { timeout: 10_000 }, async t => {
  const directory = await settingsFixture(t, '{"finalSeconds":1}');
  const { post, snapshot } = await launch(t, 'demo', undefined, directory);
  const players = [];
  for (const name of ['First', 'Second']) {
    const player = await post('join', { name });
    await post('ready', { token: player.token, ready: true });
    players.push(player);
  }
  await post('host', { action: 'start' });
  const eligible = players.map(player => player.id);
  const [first, second] = players;
  const auction = 'pending-bids';
  await post('host', { action: 'question', id: auction, auction: true, eligible, maxStakes: [200, 200] });
  await post('bid', { id: auction, token: first.token, stake: 100 });
  await post('host', { action: 'skip', id: auction }, 409);
  await post('host', { action: 'auction-close', id: auction });
  assert.equal((await snapshot()).question.active, first.id);
  await post('host', { action: 'judge', id: auction, player: first.id, correct: true });

  const id = 'timed-final';
  await post('host', { action: 'question', id, final: true, eligible, maxStakes: [200, 200] });
  for (const { token } of players) await post('bid', { id, token, stake: 0 });
  await post('host', { action: 'auction-close', id });
  await post('final-answer', { id, token: first.token, answer: 'First answer' });
  const view = await snapshot();
  await delay(Math.max(0, view.question.deadline - view.now) + 50);
  const expired = await snapshot();
  assert.ok(expired.now >= expired.question.deadline);
  await post('host', { action: 'skip', id }, 409);
  await post('host', { action: 'final-reveal', id }, 409);
  assert.equal((await snapshot()).question.closed, false);
  await post('final-answer', { id, token: second.token, answer: 'Late answer' });
  await post('host', { action: 'final-reveal', id });
  assert.deepEqual((await post('host', { action: 'final-review', id })).entries.map(entry => entry.answer),
    ['First answer', 'Late answer']);
});
