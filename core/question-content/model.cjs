'use strict';

const { isDeepStrictEqual } = require('node:util');
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const items = value => Array.isArray(value) ? value : [];
const validId = value => typeof value === 'string' && /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(value);
const own = (object, key) => Object.hasOwn(object, key);

// Reject unsafe keys before the data reaches any merge or projection. Limits
// apply to one canonical document, not to binary media.
function parseContent(text, { maxBytes = 8 * 1024 * 1024, maxDepth = 64 } = {}) {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new TypeError('Invalid or oversized JSON document');
  }
  const value = JSON.parse(text);
  const stack = [[value, 0]];
  while (stack.length) {
    const [node, depth] = stack.pop();
    if (depth > maxDepth) throw new RangeError('JSON nesting limit exceeded');
    if (typeof node === 'number' && !Number.isFinite(node)) throw new TypeError('Non-finite JSON number');
    if (!node || typeof node !== 'object') continue;
    for (const key of Object.keys(node)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new TypeError('Unsafe JSON key: ' + key);
      stack.push([node[key], depth + 1]);
    }
  }
  return value;
}
const serializeContent = value => JSON.stringify(value, null, 2) + '\n';

const topicFields = ['id', 'name', 'description', 'illustration'];
function projectPlayableTopic(theme) {
  if (theme?.status !== 'playable' || !Array.isArray(theme.questions) ||
      theme.questions.some(wrapper => !record(wrapper?.card) || own(wrapper, 'pendingClue') || own(wrapper, 'pendingAnswer'))) {
    return null;
  }
  return structuredClone({
    ...Object.fromEntries(topicFields.map(field => [field, theme[field]])),
    questions: theme.questions.map(wrapper => wrapper.card)
  });
}

// Compare the shared fields only; unknown bank-topic and editorial fields
// belong to their original document. Card fields are fully shared.
function matchesProjection(active, theme) {
  const projection = projectPlayableTopic(theme);
  return projection !== null && record(active) &&
    isDeepStrictEqual(projection, Object.fromEntries([...topicFields, 'questions'].map(field => [field, active[field]])));
}

// Reconcile one existing playable topic after a caller edits its active
// representation. This intentionally does not add/remove/move cards (stage 3).
// Refuse stale or conflicting originals instead of choosing one silently.
function syncPlayableTopic(active, theme, edited) {
  if (!matchesProjection(active, theme)) throw new Error('Conflicting playable projection');
  if (!record(edited) || edited.id !== active.id || !Array.isArray(edited.questions) ||
      !isDeepStrictEqual(edited.questions.map(q => q?.id), active.questions.map(q => q.id))) {
    throw new Error('Topic and card IDs/order must remain stable');
  }
  const updated = structuredClone(edited);
  const draft = structuredClone(theme);
  for (const field of topicFields) draft[field] = updated[field];
  draft.questions = draft.questions.map((wrapper, index) => ({ ...wrapper, card: structuredClone(updated.questions[index]) }));
  return { active: updated, theme: draft };
}

module.exports = { record, items, validId, parseContent, serializeContent, projectPlayableTopic, matchesProjection, syncPlayableTopic };
