'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { withFinalDiagnostics } = require('../.github/mobile/final-diagnostics.cjs');

class Page extends EventEmitter {
  calls = [];
  async evaluate(fn) {
    const operation = fn.name === 'installProbe' ? 'install' :
      fn.toString().includes('.snapshot()') ? 'snapshot' : 'dispose';
    this.calls.push(operation);
    if (operation === 'snapshot') return { formHidden: false, inputLength: 19, status: 'В ожидании' };
    return true;
  }
}

const request = (path = '/api/final-answer?token=PRIVATE-TOKEN', method = 'POST') => ({
  url: () => 'http://localhost' + path, method: () => method,
  postData: () => '{"token":"PRIVATE-TOKEN","answer":"PRIVATE-ANSWER"}',
});
const state = () => new Response('data: ' + JSON.stringify({ question: {
  id: 'final', closed: false, auction: { bidding: false }, final: { submitted: [true, false], answers: ['PRIVATE-ANSWER'] },
}, players: [{ token: 'PRIVATE-TOKEN' }] }) + '\n\n');

test('successful final diagnostics preserve action result without logging or reading game state', async () => {
  const page = new Page();
  const result = await withFinalDiagnostics(page, 'http://localhost/', async () => {
    page.emit('request', request());
    return 'original result';
  }, { log: () => assert.fail('unexpected log'), fetchState: () => assert.fail('unexpected state read') });
  assert.equal(result, 'original result');
  assert.deepEqual(page.calls, ['install', 'dispose']);
  assert.equal(page.listenerCount('request'), 0);
  assert.equal(page.listenerCount('response'), 0);
  assert.equal(page.listenerCount('requestfailed'), 0);
});

test('failed final diagnostics preserve original error and record only bounded, redacted submission evidence', async () => {
  const page = new Page();
  const error = new Error('original failure');
  const logs = [];
  await assert.rejects(withFinalDiagnostics(page, 'http://localhost/', async () => {
    for (let i = 0; i < 45; i++) page.emit('request', request());
    page.emit('request', request('/api/bid'));
    page.emit('request', request('/api/final-answer', 'GET'));
    page.emit('response', { request: () => request(), status: () => 409 });
    page.emit('requestfailed', request());
    throw error;
  }, { log: line => logs.push(line), fetchState: async url => {
    assert.equal(url.pathname, '/api/events');
    return state();
  } }), candidate => candidate === error);
  assert.equal(logs.length, 1);
  assert.doesNotMatch(logs[0], /PRIVATE-TOKEN|PRIVATE-ANSWER/);
  const recorded = JSON.parse(logs[0].slice('Written final submission diagnostics: '.length));
  assert.equal(recorded.network.length, 40);
  assert.deepEqual(recorded.network.slice(-2), [{ event: 'response', status: 409 }, { event: 'requestfailed' }]);
  assert.deepEqual(recorded.server, { questionId: 'final', closed: false, bidding: false, submitted: [true, false] });
  assert.equal(recorded.browser.inputLength, 19);
  assert.deepEqual(page.calls, ['install', 'snapshot', 'dispose']);
  assert.equal(page.listenerCount('request'), 0);
});

test('unavailable diagnostics never replace the original test failure', async () => {
  const page = new Page();
  page.evaluate = async () => { throw new Error('renderer closed'); };
  const error = new Error('original failure');
  await assert.rejects(withFinalDiagnostics(page, 'http://localhost/', async () => { throw error; }, {
    log: () => { throw new Error('logger unavailable'); },
    fetchState: async () => { throw new Error('server unavailable'); },
  }), candidate => candidate === error);
  assert.equal(page.listenerCount('request'), 0);
});
