'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { requestId, post, isCurrent } = require('../core/network.js');

test('transport retries an uncertain HTTP response once with the identical logical request', async () => {
  const request = { requestId: requestId(), roomId: 'room', id: 'question', answer: 'secret' };
  const sent = [];
  const result = await post('/api/final-answer', request, {
    pause: async () => {}, fetcher: async (route, options) => {
      sent.push([route, options.body]);
      assert.ok(options.signal instanceof AbortSignal);
      if (sent.length === 1) throw Error('lost receipt');
      return { ok: true, status: 200, json: async () => ({}) };
    }
  });
  assert.match(request.requestId, /^[a-f0-9]{32}$/);
  assert.notEqual(request.requestId, requestId());
  assert.equal(result.ok, true);
  assert.deepEqual(sent, Array(2).fill(['/api/final-answer', JSON.stringify(request)]));
});

test('definitive refusal is not retried, and uncertainty does not invent acceptance', async () => {
  let attempts = 0;
  const refusal = await post('/api/buzz', {}, {
    pause: async () => {}, fetcher: async () => {
      attempts++;
      return { ok: false, status: 409, json: async () => ({ code: 'already-answering', name: 'Anna' }) };
    }
  });
  assert.equal(attempts, 1);
  assert.deepEqual(refusal, { ok: false, status: 409, result: { code: 'already-answering', name: 'Anna' } });
  attempts = 0;
  const lost = await post('/api/host', {}, {
    pause: async () => {}, fetcher: async () => { attempts++; throw Error('offline'); }
  });
  assert.equal(attempts, 2);
  assert.deepEqual(lost, { ok: false, uncertain: true, result: {} });
  attempts = 0;
  await post('/api/host', {}, { retry: false, fetcher: async () => { attempts++; throw Error('offline'); } });
  assert.equal(attempts, 1);
});

test('out-of-order HTTP receipt cannot replace newer SSE state', () => {
  const current = { roomId: 'room', eventVersion: 3, now: 100 };
  assert.equal(isCurrent({ ...current, eventVersion: 2, now: 200 }, current), false);
  assert.equal(isCurrent({ ...current, eventVersion: 4, now: 99 }, current), true);
  assert.equal(isCurrent({ ...current, now: 99 }, current), false);
  assert.equal(isCurrent({ ...current, now: 101 }, current), true);
});
