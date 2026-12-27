'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { compileFunction } = require('node:vm');
const path = require('node:path');
const { browser, openTestBrowser } = require('./browser-helper.cjs');

const root = path.resolve(__dirname, '..');
const bank = require('../question-bank/bank.json');
const sets = require('../games/polnoch/questions/sets.json').sets;
const topics = new Map(bank.topics.map(topic => [topic.id, topic]));
const options = { skip: !browser && !process.env.CI && 'Chromium is needed', timeout: 120_000 };

async function launch(t, setId) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'trivia-projector-'));
  const server = spawn(process.execPath, ['server.js'], {
    cwd: root, env: { ...process.env, PORT: '0', TRIVIA_IP: '127.0.0.1',
      TRIVIA_PACK: 'polnoch', TRIVIA_LAUNCHER: '1', TRIVIA_STUDIO_HOME: workspace,
      TRIVIA_SETUP: JSON.stringify({ setId, testMode: true }) },
    stdio: ['pipe', 'pipe', 'inherit']
  });
  const closed = once(server, 'close');
  t.after(async () => {
    try { server.stdin.end(); await closed; }
    finally { await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  });
  const lines = createInterface({ input: server.stdout });
  try {
    const [line] = await Promise.race([once(lines, 'line'), closed.then(([code]) => {
      throw new Error('Server exited before startup: ' + code);
    })]);
    const [status, host] = line.split('\t');
    assert.equal(status, 'TRIVIA_READY');
    return host;
  } finally { lines.close(); }
}

const boardReady = 'Boolean(document.querySelector("#game .tile")?.getClientRects().length && !document.querySelector("#dialog").open)';

test('launcher selection overrides a stale Test set even with the current room ID', async () => {
  const source = await readFile(path.join(root, 'core/app.js'), 'utf8');
  const start = source.indexOf('  function needsLaunchSetup(');
  const end = source.indexOf('  // Only currently visible', start);
  const needs = compileFunction(source.slice(start, end) + 'return needsLaunchSetup;', ['bankMode', 'questionSetup']);
  const view = { roomId: 'current', launchSetup: { setId: 'kimr-santa', testMode: true } };
  assert.equal(needs(true, { roomId: 'current', setId: 'polnoch-complete' })(view), true);
  assert.equal(needs(true, { roomId: 'current', setId: 'kimr-santa' })(view), false);
  assert.equal(needs(true, { roomId: 'old', setId: 'kimr-santa' })(view), true);
  assert.equal(needs(true, { roomId: 'current', setId: 'polnoch-complete' })({
    ...view, launchSetup: { setId: 'random', testMode: true }
  }), false);
});

test('launcher rejects a missing cover from the selected scenario instead of silently starting', async () => {
  const source = await readFile(path.join(root, 'server.js'), 'utf8');
  const start = source.indexOf('function validateLaunchCovers(');
  const end = source.indexOf('\nlet started', start);
  const pack = '/games/polnoch/';
  const pinnedContent = new Map([[pack + 'questions.js',
    await readFile(path.join(root, 'games/polnoch/questions.js'))]]);
  const set = sets.find(item => item.id === 'kimr-santa');
  for (const id of set.rounds.flatMap(round => round.themeIds)) {
    const route = '/question-bank/' + topics.get(id).illustration;
    pinnedContent.set(route, await readFile(path.join(root, route.slice(1))));
  }
  const validate = compileFunction(source.slice(start, end) + '\nreturn validateLaunchCovers;',
    ['pinnedContent', 'pack', 'compileFunction', 'isPublicImage'])(pinnedContent, pack, compileFunction,
    route => /^\/question-bank\/media\/topics\/[a-z0-9_-]+\.jpg$/.test(route));
  assert.doesNotThrow(() => validate(set));
  const missing = set.rounds[0].themeIds[0];
  pinnedContent.delete('/question-bank/' + topics.get(missing).illustration);
  assert.throws(() => validate(set), new RegExp(missing));
});

// Check the real decoded media rather than only an <img> tag or manifest entry.
async function assertBoard(host, round) {
  const expected = round.themeIds.map(id => '/question-bank/' + topics.get(id).illustration);
  await host.wait(`(() => {
    const images = [...document.querySelectorAll('#game .topic-cover')];
    return images.length === ${expected.length} && images.every(img => img.complete && img.naturalWidth > 0);
  })()`, 'decoded category covers');
  const actual = await host.evaluate(`[...document.querySelectorAll('#game .topic-cover')].map(img => ({
    path: new URL(img.currentSrc).pathname, width: img.naturalWidth, height: img.naturalHeight,
    visible: img.getBoundingClientRect().height > 0 && getComputedStyle(img).visibility === 'visible'
  }))`);
  assert.deepEqual(actual.map(img => img.path), expected);
  assert.ok(actual.every(img => img.width === 1920 && img.height === 1080 && img.visible), JSON.stringify(actual));
}

for (const setId of ['kimr-santa', 'mighty-russian-santa']) {
  test('launcher test mode loads real topic JPEGs in every round: ' + setId, options, async t => {
    const set = sets.find(item => item.id === setId);
    const url = await launch(t, setId);
    // Even if the UI falls back to a placeholder, the binary must be reachable
    // via the real game server and equal the canonical file.
    for (const id of set.rounds.flatMap(round => round.themeIds)) {
      const relative = 'question-bank/' + topics.get(id).illustration;
      const response = await fetch(new URL('/' + relative, url));
      assert.equal(response.status, 200, relative);
      assert.equal(response.headers.get('content-type'), 'image/jpeg', relative);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(path.join(root, relative)), relative);
    }
    const newPage = await openTestBrowser(t);
    const host = await newPage(url);
    await host.wait(host.ready('#start-game'), 'lobby initialized');
    // Simulate a stored setup from an older Test session; it must never win
    // over the selected launcher scenario of the new room.
    await host.evaluate(`localStorage.setItem('trivia-tavern:question-setup:polnoch',
      JSON.stringify({setId:'polnoch-complete',roomId:'old-room',rounds:[],final:[]}))`);
    await host.reload();
    await host.click('#start-game');
    await host.wait(boardReady, 'selected board');
    await host.contains('.round-title', set.name);
    for (const [i, round] of set.rounds.entries()) {
      if (i) {
        await host.click('#next-round');
        // A closed dialog retains the previous round's markup. Wait for the
        // new, visible introduction before checking the decoded cover.
        await host.wait('Boolean(document.querySelector("#dialog[open] #intro-preview .intro-photo")?.naturalWidth)', 'decoded round introduction');
        assert.ok(await host.evaluate(`(() => {
          const r = document.querySelector('#intro-preview .intro-photo').getBoundingClientRect();
          return r.width >= innerWidth * .94 && r.height >= innerHeight * .94 &&
            r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
        })()`), 'intro fills the viewport');
        const cover = await host.evaluate('new URL(document.querySelector("#dialog[open] #intro-preview .intro-photo").currentSrc).pathname');
        assert.ok(round.themeIds.some(id => cover === '/question-bank/' + topics.get(id).illustration), cover);
        await host.wait(boardReady, 'next board');
      }
      await assertBoard(host, round);
    }
    await host.reload();
    await host.wait(boardReady, 'restored board');
    await assertBoard(host, set.rounds.at(-1));
  });
}

for (const [viewport, topicIndex] of [
  [{ width: 1280, height: 720 }, 2], // text + JPEG clue + PNG answer
  [{ width: 1920, height: 1080 }, 0] // image-first SVG clue and answer
]) {
  test('shared screen prioritizes decoded media before and after the answer at ' + viewport.width, options, async t => {
    const url = await launch(t, 'kimr-santa');
    const newPage = await openTestBrowser(t);
    const set = sets.find(item => item.id === 'kimr-santa');
    const topic = topics.get(set.rounds[0].themeIds[topicIndex]);
    const card = topic.questions.find(q => q.value === 100);
    assert.ok(card.image && card.answerImage);
    const host = await newPage(url, false, viewport);
    await host.click('#start-game');
    await host.wait(boardReady, 'board');
    await host.click('[data-card="' + topicIndex * 5 + '"]');
    await host.wait('Boolean(document.querySelector(".clue-photo")?.naturalWidth)', 'question image');
    const measure = selector => host.evaluate(`(() => {
      const image = document.querySelector(${JSON.stringify(selector)});
      const r = image.getBoundingClientRect();
      const panel = document.querySelector('.question-content').getBoundingClientRect();
      const controls = document.querySelector('.question-actions').getBoundingClientRect();
      return { fit: getComputedStyle(image).objectFit, width: r.width, height: r.height,
        panelWidth: panel.width, panelHeight: panel.height,
        visibleHeight: Math.max(0, Math.min(r.bottom, panel.bottom) - Math.max(r.top, panel.top)),
        controlsVisible: controls.top >= panel.bottom - 1 && controls.bottom <= innerHeight + 1,
        path: new URL(image.currentSrc).pathname };
    })()`);
    const checkLarge = (m, expected) => {
      assert.equal(m.path, '/question-bank/' + expected);
      assert.equal(m.fit, 'contain');
      assert.ok(m.width >= m.panelWidth * .90, JSON.stringify(m));
      assert.ok(m.height >= m.panelHeight * .60, JSON.stringify(m));
      assert.ok(m.visibleHeight >= m.height * .90, JSON.stringify(m));
      assert.ok(m.controlsVisible, JSON.stringify(m));
    };
    checkLarge(await measure('.clue-photo'), card.image.src);
    assert.equal(await host.evaluate('Boolean(document.querySelector(".host-answer-photo"))'), false);
    await host.click('#reveal');
    await host.wait('Boolean(document.querySelector(".host-answer-photo")?.naturalWidth)', 'answer image');
    checkLarge(await measure('.host-answer-photo'), card.answerImage.src);
    await host.click('#commit');
    await host.wait(boardReady, 'board after reveal');
  });
}

test('Mighty Santa reveals the original Shrek and final artwork only after the new clues', options, async t => {
  const set = sets.find(item => item.id === 'mighty-russian-santa');
  const url = await launch(t, set.id);
  const newPage = await openTestBrowser(t);
  const host = await newPage(url);
  await host.click('#start-game');
  await host.wait(boardReady, 'board');
  const topicIndex = set.rounds[0].themeIds.indexOf('mighty-ai-cinema');
  const card = topics.get('mighty-ai-cinema').questions.find(q => q.value === 100);
  const checkPhases = async (selector, entry) => {
    await host.click(selector);
    await host.wait('Boolean(document.querySelector("#dialog[open] .clue-photo")?.naturalWidth)', 'decoded indirect clue');
    assert.equal(await host.evaluate('new URL(document.querySelector("#dialog[open] .clue-photo").currentSrc).pathname'), '/question-bank/' + entry.image.src);
    assert.equal(await host.evaluate('Boolean(document.querySelector("#dialog[open] .host-answer-photo"))'), false);
    await host.click('#reveal');
    await host.wait('Boolean(document.querySelector("#dialog[open] .host-answer-photo")?.naturalWidth)', 'decoded revealed image');
    assert.equal(await host.evaluate('new URL(document.querySelector("#dialog[open] .host-answer-photo").currentSrc).pathname'), '/question-bank/' + entry.answerImage.src);
  };
  await checkPhases('[data-card="' + topicIndex * 5 + '"]', card);
  await host.click('#commit');
  await host.wait(boardReady, 'board after card');
  await checkPhases('#final', set.final);
  await host.reload();
  await host.wait('Boolean(document.querySelector("#dialog[open] .host-answer-photo")?.naturalWidth)', 'revealed final restored');
  assert.equal(await host.evaluate('new URL(document.querySelector("#dialog[open] .host-answer-photo").currentSrc).pathname'), '/question-bank/' + set.final.answerImage.src);
});
