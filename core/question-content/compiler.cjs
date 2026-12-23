'use strict';

// Pure, deliberately lossless compiler. Validation and filesystem I/O are
// separate: legacy CLI output must remain byte-for-byte identical.
function compileQuestionContent(bank, sets) {
  const browserBank = {
    ...bank,
    topics: bank.topics.map(topic => ({
      ...topic,
      illustration: '../../question-bank/' + topic.illustration
    }))
  };
  return {
    questionsJs: "'use strict';\nwindow.gameQuestionBank = " + JSON.stringify(browserBank) + ";\n",
    questionSetsJs: "'use strict';\nwindow.gameQuestionSets = " + JSON.stringify(sets) + ";\n"
  };
}

// Shared publication invariant: drafts do not reserve topic IDs.
function sharedPlayableTopics(setsByPack) {
  // Compiler is shipped standalone with exported repository trees.
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const items = value => Array.isArray(value) ? value : [];
  const validId = value => typeof value === 'string' && /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(value);
  const owners = new Map();
  for (const [pack, document] of Object.entries(record(setsByPack) ? setsByPack : {})) {
    for (const set of items(document?.sets).filter(set => record(set) && set.status !== 'draft')) {
      for (const topicId of new Set(items(set.rounds).flatMap(round => items(round?.themeIds)))) {
        if (!validId(topicId)) continue;
        if (!owners.has(topicId)) owners.set(topicId, []);
        owners.get(topicId).push({ pack, id: set.id });
      }
    }
  }
  return [...owners].filter(([, list]) => list.length > 1);
}

module.exports = { compileQuestionContent, sharedPlayableTopics };
