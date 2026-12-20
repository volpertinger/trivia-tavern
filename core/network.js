'use strict';

// Same transport for the host and phones. A retry reuses the exact wire body,
// never a new logical action. No offline queue: phase-specific input expires.
(function (root) {
  const requestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function post(route, payload, { retry = true, timeout = 4000, fetcher = fetch, pause = sleep } = {}) {
    const body = JSON.stringify(payload);
    for (let attempt = 0; attempt < (retry ? 2 : 1); attempt++) {
      try {
        const response = await fetcher(route, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body, signal: AbortSignal.timeout(timeout)
        });
        if (response.ok || response.status < 500) {
          const result = await response.json().catch(error => {
            if (response.ok) throw error;
            return {};
          });
          return { ok: response.ok, status: response.status, result };
        }
      } catch {}
      if (retry && attempt === 0) await pause(250);
    }
    return { ok: false, uncertain: true, result: {} };
  }

  // HTTP acknowledgement and SSE can arrive in either order. Never repaint
  // a newer accepted state with an older response. Legacy fixture frames do
  // not have eventVersion, so retain timestamp ordering for those.
  function isCurrent(next, current) {
    if (!next || typeof next !== 'object') return false;
    if (!current || next.roomId !== current.roomId) return true;
    if (Number.isSafeInteger(next.eventVersion) && Number.isSafeInteger(current.eventVersion))
      return next.eventVersion > current.eventVersion || next.eventVersion === current.eventVersion && next.now >= current.now;
    return next.now >= current.now;
  }

  root.TriviaNetwork = { requestId, post, isCurrent };
  if (typeof module === 'object' && module.exports) module.exports = root.TriviaNetwork;
})(typeof window === 'object' ? window : globalThis);
