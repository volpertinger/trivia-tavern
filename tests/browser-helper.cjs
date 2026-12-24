'use strict';
const browserCoverage = require('./browser-coverage.cjs');
const assert=require('node:assert/strict'),path=require('node:path'),{existsSync}=require('node:fs'),{mkdtemp,readFile,rm}=require('node:fs/promises'),{tmpdir}=require('node:os'),{spawn}=require('node:child_process'),{once}=require('node:events'),{setTimeout:delay}=require('node:timers/promises');
const browser=process.env.TRIVIA_BROWSER||['/usr/bin/google-chrome','/usr/bin/chromium','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
async function eventually(check, label, timeout = 15_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await delay(50);
  }
  assert.fail('Timed out waiting for ' + label);
}

async function debuggerConnection(url) {
  const socket = new WebSocket(url);
  await once(socket, 'open');
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const request of pending.values()) request.reject(new Error('Browser debugger disconnected'));
    pending.clear();
  });
  return {
    close: () => socket.close(),
    call(method, params = {}) {
      return new Promise((resolve, reject) => {
        pending.set(++id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
  };
}

async function openTestBrowser(t) {
  assert.ok(browser, 'Set TRIVIA_BROWSER to the Chromium executable');
  const profile = await mkdtemp(path.join(tmpdir(), 'trivia-room-browser-'));
  const process = spawn(browser, [
    '--headless', '--autoplay-policy=no-user-gesture-required', '--no-sandbox', '--disable-gpu', '--disable-background-networking',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: 'ignore' });
  const exited = once(process, 'close');
  const connections = [], coveragePages = [];
  t.after(async () => {
    try { for (const page of coveragePages) await browserCoverage.flush(page); }
    finally { for (const connection of connections) connection.close();
    process.kill();
    await exited;
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  });
  const port = await eventually(async () => {
    try { return (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim(); }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  }, 'Chromium debugger');
  const origin = 'http://127.0.0.1:' + port;
  const version = await (await fetch(origin + '/json/version')).json();
  const control = await debuggerConnection(version.webSocketDebuggerUrl);
  connections.push(control);

  return async function newPage(url, mobile = false, viewport = {}) {
    const { browserContextId } = await control.call('Target.createBrowserContext');
    const { targetId } = await control.call('Target.createTarget', { url: 'about:blank', browserContextId });
    const target = await eventually(async () => {
      const pages = await (await fetch(origin + '/json/list')).json();
      return pages.find(page => page.id === targetId);
    }, 'browser tab');
    const page = await debuggerConnection(target.webSocketDebuggerUrl);
    connections.push(page);
    await browserCoverage.start(page);
    coveragePages.push(page);
    await page.call('Emulation.setDeviceMetricsOverride', {
      width: mobile ? 360 : 1280, height: mobile ? 640 : 720, deviceScaleFactor: 1, mobile, ...viewport,
    });
    async function evaluate(expression) {
      const result = await page.call('Runtime.evaluate', { expression, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return result.result.value;
    }
    const wait = (expression, label) => eventually(() => evaluate(expression), label);
    const selector = value => 'document.querySelector(' + JSON.stringify(value) + ')';
    const ready = value => 'Boolean(' + selector(value) + '?.getClientRects().length && !' + selector(value) + '.disabled)';
    async function click(value) {
      await wait(ready(value), value);
      await evaluate(selector(value) + '.click()');
    }
    async function fill(value, text) {
      await wait(ready(value), value);
      await evaluate('(() => { const field = ' + selector(value) + '; field.value = ' + JSON.stringify(String(text)) +
        '; field.dispatchEvent(new Event("input", { bubbles: true })); })()');
    }
    const contains = (value, text) => wait('Boolean(' + selector(value) + '?.textContent.includes(' + JSON.stringify(text) + '))', value + ' ' + text);
    await page.call('Page.navigate', { url });
    return { evaluate, wait, click, fill, contains, ready, async pressEscape() {
      for (const type of ['keyDown', 'keyUp']) await page.call('Input.dispatchKeyEvent', {
        type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27,
      });
    }, async reload() {
      await evaluate('window.testReloadMarker = true');
      await browserCoverage.flush(page);
      await page.call('Page.reload');
      await wait('!window.testReloadMarker && document.readyState === "complete"', 'reloaded page');
    }};
  };
}


module.exports={openTestBrowser,browser};
