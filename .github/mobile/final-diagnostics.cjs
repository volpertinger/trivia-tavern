'use strict';

// Capture only the written-final submission boundary. Diagnostics must not
// change the action, its timeout, the test assertions or game state. Never
// record the submitted text, player token, cookies or request/response bodies.
const MAX_EVENTS = 40;
const LIMIT_MS = 3000;

function append(events, value) {
  events.push(value);
  if (events.length > MAX_EVENTS) events.shift();
}

function isFinalRequest(request) {
  return request.method() === 'POST' && new URL(request.url()).pathname === '/api/final-answer';
}

function installProbe() {
  const events = [];
  const controller = new AbortController();
  const form = document.getElementById('final-answer-form');
  const input = document.getElementById('final-answer');
  const submit = form?.querySelector('button.primary');
  const pass = document.getElementById('final-pass');
  const describe = node => !node ? null : node === submit ? 'submit' : node === pass ? 'pass' :
    node === input ? 'textarea' : node === form ? 'form' : node.tagName;
  const rect = node => node?.getBoundingClientRect().toJSON() ?? null;
  const viewport = () => ({ width: innerWidth, height: innerHeight,
    visualWidth: visualViewport?.width, visualHeight: visualViewport?.height,
    offsetTop: visualViewport?.offsetTop, offsetLeft: visualViewport?.offsetLeft });
  const note = (type, target) => {
    events.push({ type, at: performance.now(), target: describe(target), active: describe(document.activeElement),
      viewport: viewport(), submit: rect(submit) });
    if (events.length > 40) events.shift();
  };
  const options = { capture: true, signal: controller.signal };
  for (const type of ['pointerdown', 'pointerup', 'click', 'submit', 'focusin', 'focusout']) {
    document.addEventListener(type, event => note(type, event.target), options);
  }
  window.addEventListener('resize', () => note('resize', null), options);
  visualViewport?.addEventListener('resize', () => note('visualViewport.resize', null), options);
  note('start', null);
  window.__triviaFinalProbe = {
    snapshot: () => ({ events, viewport: viewport(), active: describe(document.activeElement),
      formHidden: form?.hidden, submitDisabled: submit?.disabled, inputDisabled: input?.disabled,
      inputLength: input?.value.length, submit: rect(submit), pass: rect(pass),
      status: document.getElementById('status')?.textContent,
      connection: document.getElementById('connection')?.textContent,
      error: document.getElementById('error')?.textContent }),
    dispose: () => controller.abort(),
  };
  return true;
}

async function bounded(work) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise(resolve => { timer = setTimeout(() => resolve({ unavailable: 'timeout' }), LIMIT_MS); }),
    ]);
  } catch (error) {
    return { unavailable: error?.name || 'error' };
  } finally {
    clearTimeout(timer);
  }
}

async function serverFinalState(playerUrl, fetchState = fetch) {
  const response = await fetchState(new URL('/api/events', playerUrl), { signal: AbortSignal.timeout(LIMIT_MS) });
  if (!response.ok) return { httpStatus: response.status };
  const reader = response.body.getReader();
  try {
    const decoder = new TextDecoder();
    let frame = '';
    while (!frame.includes('\n\n')) {
      const { done, value } = await reader.read();
      if (done || frame.length > 256000) return { unavailable: 'incomplete snapshot' };
      frame += decoder.decode(value, { stream: true });
    }
    const state = JSON.parse(frame.split('\n')[0].slice('data: '.length));
    const question = state.question;
    return { questionId: question?.id, closed: question?.closed, bidding: question?.auction?.bidding,
      submitted: question?.final?.submitted };
  } finally {
    await reader.cancel();
  }
}

async function withFinalDiagnostics(page, playerUrl, action, { log = console.error, fetchState = fetch } = {}) {
  const network = [];
  const request = req => { if (isFinalRequest(req)) append(network, { event: 'request' }); };
  const response = res => { if (isFinalRequest(res.request())) append(network, { event: 'response', status: res.status() }); };
  const failed = req => { if (isFinalRequest(req)) append(network, { event: 'requestfailed' }); };
  page.on('request', request);
  page.on('response', response);
  page.on('requestfailed', failed);
  const installed = await bounded(() => page.evaluate(installProbe));
  try {
    return await action();
  } catch (error) {
    const [browser, server] = await Promise.all([
      bounded(() => page.evaluate(() => window.__triviaFinalProbe?.snapshot() ?? { unavailable: 'probe missing' })),
      bounded(() => serverFinalState(playerUrl, fetchState)),
    ]);
    // The original assertion/action error must always be the one rethrown.
    try { log('Written final submission diagnostics: ' + JSON.stringify({ installed, network, browser, server })); } catch {}
    throw error;
  } finally {
    page.off('request', request);
    page.off('response', response);
    page.off('requestfailed', failed);
    await bounded(() => page.evaluate(() => { window.__triviaFinalProbe?.dispose(); delete window.__triviaFinalProbe; }));
  }
}

module.exports = { withFinalDiagnostics };
