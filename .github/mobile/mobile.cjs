'use strict';

const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { createServer, request } = require('node:http');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium, webkit, devices, _android } = require('playwright');

const root = resolve(__dirname, '../..');
const engine = process.env.TRIVIA_MOBILE || 'chromium';
const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', timeout: 30000 }).trim();

async function room(t) {
  const env = { ...process.env, PORT: '0', TRIVIA_IP: '127.0.0.1', TRIVIA_LAUNCHER: '1', TRIVIA_PACK: 'demo' };
  delete env.TRIVIA_SETUP;
  const child = spawn(process.execPath, ['server.js'], { cwd: root, env, stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(child, 'close');
  t.after(async () => { child.stdin.end(); await closed; });
  const lines = createInterface({ input: child.stdout });
  const [line] = await Promise.race([once(lines, 'line'), closed.then(([code]) => { throw Error('Server exited: ' + code); })]);
  lines.close();
  const [status, host, player, phone] = line.split('\t');
  assert.equal(status, 'TRIVIA_READY');
  const admission = await fetch(host, { redirect: 'manual' });
  assert.equal(admission.status, 303);
  const cookie = admission.headers.get('set-cookie').split(';')[0];
  await admission.text();
  async function post(route, body, expected = 200) {
    const response = await fetch(new URL('/api/' + route, player), {
      method: 'POST', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json', ...(route === 'host' ? { cookie } : {}) },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, expected, route + ': ' + JSON.stringify(body));
    return response.json();
  }
  return { player, phone, post, host: (action, data = {}, expected = 200) => post('host', { action, ...data }, expected) };
}

// Interrupt a real SSE connection without restarting the game or relying on
// browser-specific interception of an already open EventSource response.
async function network(t, upstream) {
  const streams = new Set();
  let offline = false;
  const proxy = createServer((req, res) => {
    if (offline) { req.socket.destroy(); return; }
    const target = new URL(req.url, upstream);
    const remote = request(target, { method: req.method, headers: req.headers }, incoming => {
      res.writeHead(incoming.statusCode, incoming.headers);
      incoming.pipe(res);
    });
    remote.on('error', () => res.destroy());
    if (target.pathname === '/api/events') streams.add(res);
    res.on('close', () => { streams.delete(res); remote.destroy(); });
    req.pipe(remote);
  });
  await new Promise((resolve, reject) => {
    proxy.once('error', reject);
    proxy.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => {
    for (const stream of streams) stream.destroy();
    proxy.closeAllConnections();
    return new Promise(resolve => proxy.close(resolve));
  });
  return {
    url: 'http://127.0.0.1:' + proxy.address().port + '/',
    disconnect() { offline = true; for (const stream of streams) stream.destroy(); },
    reconnect() { offline = false; }
  };
}

async function waitText(page, selector, text) {
  await page.waitForFunction(({ selector, text }) => document.querySelector(selector)?.textContent.includes(text), { selector, text });
}
async function enabled(page, selector) {
  await page.waitForFunction(selector => {
    const node = document.querySelector(selector);
    return node && !node.disabled && node.getClientRects().length > 0;
  }, selector);
}
async function tap(page, selector) {
  await enabled(page, selector);
  await page.locator(selector).tap();
}
async function fit(page, ...selectors) {
  const errors = await page.evaluate(selectors => {
    const viewport = window.visualViewport;
    const width = viewport?.width ?? innerWidth;
    const height = viewport?.height ?? innerHeight;
    const top = viewport?.offsetTop ?? 0;
    const left = viewport?.offsetLeft ?? 0;
    const result = [];
    if (document.documentElement.scrollWidth > innerWidth + 2 || document.documentElement.scrollHeight > innerHeight + 2)
      result.push('page scrolls');
    for (const selector of selectors) {
      const node = document.querySelector(selector);
      const rect = node?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height < 42 || rect.top < top - 2 || rect.left < left - 2 ||
          rect.bottom > top + height + 2 || rect.right > left + width + 2)
        result.push(selector + ': ' + JSON.stringify(rect) + ' outside ' + width + 'x' + height);
    }
    return result;
  }, selectors);
  assert.deepEqual(errors, []);
}

async function browser(t, net) {
  if (engine === 'android') {
    const available = await _android.devices();
    assert.equal(available.length, 1, 'One Android emulator is required');
    const device = available[0];
    let context;
    const port = new URL(net.url).port;
    adb('reverse', 'tcp:' + port, 'tcp:' + port);
    t.after(async () => {
      try { if (context) await context.close(); }
      finally { await device.close(); adb('reverse', '--remove', 'tcp:' + port); }
    });
    await device.shell('am force-stop com.android.chrome');
    context = await device.launchBrowser({ viewport: null, hasTouch: true, args: ['--no-first-run', '--disable-fre'] });
    const page = await context.newPage();
    assert.match(await page.evaluate(() => navigator.userAgent), /Android/);
    // Native rotation and a genuine soft keyboard, not a resized desktop tab.
    adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0');
    adb('shell', 'settings', 'put', 'system', 'user_rotation', '0');
    adb('shell', 'settings', 'put', 'secure', 'show_ime_with_hard_keyboard', '1');
    // Android may freeze a backgrounded renderer, so query the OS instead
    // of polling page JavaScript while the activity is suspended.
    async function waitForChromeActivity(foreground) {
      let activity = '';
      for (let attempt = 0; attempt < 40; attempt++) {
        const dump = adb('shell', 'dumpsys', 'activity', 'activities');
        activity = dump.split(/\r?\n/).find(line => /topResumedActivity[:=]|mResumedActivity[:=]/.test(line) && line.includes('ActivityRecord')) || '';
        if (activity.includes('ActivityRecord') && activity.includes('com.android.chrome/') === foreground) return;
        await delay(500);
      }
      assert.fail('Expected Chrome ' + (foreground ? 'foreground' : 'background') + '; resumed activity: ' + activity);
    }
    return { context, page, native: true,
      async rotate(landscape) {
        adb('shell', 'wm', 'user-rotation', 'lock', landscape ? '1' : '0');
        await page.waitForFunction(landscape => (innerWidth > innerHeight) === landscape, landscape);
      },
      async lock() {
        adb('shell', 'input', 'keyevent', 'KEYCODE_SLEEP');
        const asleep = /mWakefulness=Asleep|mWakefulness=Dozing/;
        for (let attempt = 0; attempt < 20; attempt++) {
          if (asleep.test(adb('shell', 'dumpsys', 'power'))) return;
          await delay(250);
        }
        assert.match(adb('shell', 'dumpsys', 'power'), asleep);
      },
      async openKeyboard() {
        // CDP taps may focus HTML without opening the Android input method.
        // Select the real EditText accessibility node and send an OS touch.
        await page.locator('#final-answer').scrollIntoViewIfNeeded();
        const file = '/data/local/tmp/trivia-window.xml';
        adb('shell', 'uiautomator', 'dump', '--compressed', file);
        const xml = adb('shell', 'cat', file);
        const edits = [...xml.matchAll(/<node\b[^>]*class="android\.widget\.EditText"[^>]*>/g)]
          .map(([node]) => node).filter(node => !node.includes('com.android.chrome:id/url_bar'));
        const input = edits.find(node => /resource-id="final-answer"|text="Ваш ответ"|content-desc="Ваш ответ"/.test(node)) ||
          (edits.length === 1 ? edits[0] : null);
        assert.ok(input, 'Could not uniquely locate native textarea: ' + edits.join('; '));
        const bounds = input.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
        assert.ok(bounds, 'Native textarea has no screen bounds');
        const [, x1, y1, x2, y2] = bounds.map(Number);
        adb('shell', 'input', 'tap', String(Math.round((x1 + x2) / 2)), String(Math.round((y1 + y2) / 2)));
        await page.waitForFunction(() => document.activeElement?.id === 'final-answer');
      },
      async background() {
        adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
        await waitForChromeActivity(false);
        console.log('Android: Chrome activity is in background');
      },
      async foreground() {
        adb('shell', 'am', 'start', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', '-n', 'com.android.chrome/com.google.android.apps.chrome.Main');
        await waitForChromeActivity(true);
        console.log('Android: Chrome activity resumed');
      },
      async unlock() {
        adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP');
        adb('shell', 'wm', 'dismiss-keyguard');
        await waitForChromeActivity(true);
        console.log('Android: Chrome activity resumed after unlock');
      },
    };
  }
  assert.ok(['chromium', 'webkit'].includes(engine), 'Unknown mobile engine: ' + engine);
  const browser = await (engine === 'chromium' ? chromium : webkit).launch();
  t.after(() => browser.close());
  const profile = devices[engine === 'chromium' ? 'Pixel 7' : 'iPhone 13'];
  assert.ok(profile, 'Missing device profile');
  const { defaultBrowserType, ...options } = profile;
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const portrait = profile.viewport;
  return { context, page, native: false,
    async rotate(landscape) {
      await page.setViewportSize(landscape ? { width: portrait.height, height: portrait.width } : portrait);
    },
    async resizeForKeyboard(open) {
      await page.setViewportSize(open ? { width: portrait.width, height: 360 } : portrait);
    },
  };
}

test('mobile player: touch, rotation, connection, auction, final and private answer (' + engine + ')', { timeout: 180000 }, async t => {
  const game = await room(t);
  const net = await network(t, game.player);
  const mobile = await browser(t, net);
  const { page } = mobile;
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    if (typeof navigator.vibrate === 'function') {
      const vibrate = navigator.vibrate.bind(navigator);
      window.testVibrations = [];
      navigator.vibrate = value => { window.testVibrations.push(value); return vibrate(value); };
    }
  });
  // The emulated Android device gets the same loopback URL via adb reverse.
  await page.goto(net.url);
  await enabled(page, '#join button');
  await fit(page, '#join button');
  assert.ok(await page.evaluate(() => navigator.maxTouchPoints > 0 || 'ontouchstart' in window), 'touch support missing');
  await page.locator('#nickname').fill('Mobile player');
  await page.locator('.avatar-choice').nth(3).tap();
  await tap(page, '#join button');
  await waitText(page, '#identity', 'Mobile player');
  assert.match(await page.locator('#profile-avatar').getAttribute('src'), /dragon\.svg$/);
  await tap(page, '#ready');
  await waitText(page, '#status', 'Вы готовы');

  const second = await game.post('join', { name: 'Second player', avatarId: 'owl' });
  await game.post('ready', { token: second.token, ready: true });
  await game.host('start');
  const display = { roundTitle: 'Мобильная проверка', scores: [['Mobile player', 500], ['Second player', 100]] };
  const question = { questionId: 'ordinary', label: 'Тема · 100', question: 'Длинный текст вопроса. '.repeat(40) };
  await game.host('question', { id: 'ordinary', eligible: [0, 1] });
  await game.host('publish', { view: { ...display, scene: question }, hostAnswer: 'PRIVATE-ANSWER' });
  await waitText(page, '#personal-score', '500');
  await waitText(page, '#personal-rank', '1-е');
  await enabled(page, '#buzz');
  await fit(page, '#buzz');
  assert.equal(await page.evaluate(async () => (await fetch('/api/host-answer?details=1')).status), 403);
  assert.equal(await page.locator('#revealed-answer').isVisible(), false);
  await mobile.rotate(true);
  await fit(page, '#buzz');
  await mobile.rotate(false);
  await fit(page, '#buzz');
  await page.locator('.read-question').tap();
  await waitText(page, '#player-question', 'Длинный текст');
  await fit(page, '#buzz');

  // A severed SSE must disable controls, then re-enable them in the same session.
  net.disconnect();
  await waitText(page, '#connection', 'Связь потеряна');
  assert.equal(await page.locator('#buzz').isDisabled(), true);
  net.reconnect();
  await waitText(page, '#connection', 'На связи');
  await enabled(page, '#buzz');

  if (mobile.native) {
    await mobile.background();
    await game.host('publish', { view: { ...display, roundTitle: 'После сворачивания', scene: question }, hostAnswer: 'PRIVATE-ANSWER' });
    await mobile.foreground();
    await waitText(page, '#game-info', 'После сворачивания');
    await mobile.lock();
    console.log('Android: screen went to sleep');
    await game.host('publish', { view: { ...display, roundTitle: 'После блокировки', scene: question }, hostAnswer: 'PRIVATE-ANSWER' });
    await mobile.unlock();
    await waitText(page, '#game-info', 'После блокировки');
    await enabled(page, '#buzz');
  }
  await tap(page, '#buzz');
  await waitText(page, '#status', 'Вы отвечаете');
  const vibrations = await page.evaluate(() => window.testVibrations);
  if (vibrations !== undefined) assert.deepEqual(vibrations, [100], 'vibration is triggered once on answering');
  await game.host('judge', { id: 'ordinary', player: 0, correct: true });
  await game.host('publish', { view: { ...display, scene: { ...question, answerRevealed: true, answer: 'PRIVATE-ANSWER' } }, hostAnswer: 'PRIVATE-ANSWER' });
  await waitText(page, '#revealed-answer', 'PRIVATE-ANSWER');
  await page.reload();
  await waitText(page, '#identity', 'Mobile player');
  await waitText(page, '#revealed-answer', 'PRIVATE-ANSWER');

  await game.host('question', { id: 'auction', eligible: [0, 1], auction: true, maxStakes: [500, 100] });
  await game.host('publish', { view: { ...display, scene: { questionId: 'auction', label: 'Аукцион' } } });
  await enabled(page, '#bid-form button.primary');
  await fit(page, '#bid-form button.primary', '[data-bid-percent="50"]');
  await tap(page, '[data-bid-percent="50"]');
  assert.equal(await page.locator('#bid').inputValue(), '250');
  await tap(page, '#bid-form button.primary');
  await waitText(page, '#status', 'Ставка принята · 250');
  assert.equal(await page.locator('#bid-form').isVisible(), false);
  await game.post('bid', { id: 'auction', token: second.token, stake: 0 });
  await game.host('auction-close', { id: 'auction' });
  await waitText(page, '#status', 'Вы отвечаете');
  await game.host('judge', { id: 'auction', player: 0, correct: true });

  await game.host('question', { id: 'final', eligible: [0, 1], final: true, maxStakes: [500, 100] });
  await game.host('publish', { view: { ...display, scene: { questionId: 'final', label: 'Финал' } } });
  await tap(page, '[data-bid-percent="100"]');
  await tap(page, '#bid-form button.primary');
  await waitText(page, '#status', 'Ставка принята · 500');
  await game.post('bid', { id: 'final', token: second.token, stake: 0 });
  await game.host('auction-close', { id: 'final' });
  const final = { questionId: 'final', label: 'Финал', question: 'Введите ответ. '.repeat(30) };
  await game.host('publish', { view: { ...display, scene: final }, hostAnswer: 'FINAL-SECRET' });
  await enabled(page, '#final-answer');
  await fit(page, '#final-answer-form button.primary', '#final-pass');
  const height = await page.evaluate(() => visualViewport.height);
  if (mobile.native) {
    await mobile.openKeyboard();
    // Android IME must actually reduce the visual viewport.
    try { await page.waitForFunction(height => visualViewport.height < height - 60, height); }
    catch (error) {
      console.log('IME:', adb('shell', 'dumpsys', 'input_method').split(/\r?\n/).filter(line => /mInputShown|isInputViewShown|mShowRequested|mCurMethodId/.test(line)).join('\n'));
      console.log('Viewport:', await page.evaluate(() => ({ innerHeight, height: visualViewport.height, active: document.activeElement?.id })));
      throw error;
    }
    console.log('Android: native keyboard reduced visual viewport');
  } else {
    // Browser profiles have no OS keyboard: emulate its reduced space explicitly.
    await page.locator('#final-answer').tap();
    await mobile.resizeForKeyboard(true);
  }
  await page.locator('#final-answer').fill('Mobile final response');
  await fit(page, '#final-answer-form button.primary', '#final-pass');
  if (mobile.native) {
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    await page.waitForFunction(height => visualViewport.height >= height - 30, height);
  } else await mobile.resizeForKeyboard(false);
  await tap(page, '#final-answer-form button.primary');
  await waitText(page, '#status', 'Ответ принят');
  assert.equal(await page.locator('#final-answer-form').isVisible(), false);
  await game.host('final-reveal', { id: 'final' }, 409);
  await game.post('final-answer', { id: 'final', token: second.token, answer: '' });
  await game.host('final-reveal', { id: 'final' });
  const review = await game.host('final-review', { id: 'final' });
  assert.deepEqual(review.entries, [{ answer: 'Mobile final response', stake: 500 }, { answer: '', stake: 0 }]);
  await game.host('publish', { view: { ...display, scene: { ...final, answerRevealed: true, answer: 'FINAL-SECRET' } }, hostAnswer: 'FINAL-SECRET' });
  await waitText(page, '#revealed-answer', 'FINAL-SECRET');

  assert.deepEqual(errors, [], 'uncaught player errors');
  // Admit private handset only after finishing player checks; no host cookie was present on it before.
  const notes = await mobile.context.newPage();
  const phone = new URL(game.phone);
  await notes.goto(new URL(phone.pathname + phone.search, net.url).href);
  await waitText(notes, '#answer', 'FINAL-SECRET');
  await waitText(notes, '#clue-label', 'Финал');
  await game.host('publish', { view: {} });
  await notes.locator('#private-solution').waitFor({ state: 'hidden' });
});
