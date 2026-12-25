'use strict';

// Read-only coverage aid. The game/domain validators and actual rendered
// images remain authoritative; this tool intentionally does not resolve them.
const fs = require('node:fs');
const path = require('node:path');

const array = value => Array.isArray(value) ? value : [];
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const id = value => typeof value === 'string' && value.length > 0;
const readJSON = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

function imageField(card) {
  if (!record(card)) return 'invalid-card';
  if (!Object.hasOwn(card, 'image')) return 'omitted-check-fallback';
  if (card.image === null) return 'explicit-null';
  return record(card.image) && typeof card.image.src === 'string' && card.image.src.trim()
    ? 'explicit-reference' : 'invalid-reference';
}

function buildInventory(set, topics, { draft = false } = {}) {
  if (!record(set) || !Array.isArray(topics)) throw new TypeError('Expected a set/draft object and a topic array');
  const scopeIssues = [];
  const entries = [];
  const used = new Set();
  const indexed = new Map();
  const addIssue = (code, location, detail) => scopeIssues.push({ code, location, detail });
  for (const [index, topic] of topics.entries()) {
    if (!record(topic) || !id(topic.id)) {
      addIssue('invalid-topic-id', (draft ? 'themes[' : 'topics[') + index + ']', null);
      continue;
    }
    if (!indexed.has(topic.id)) indexed.set(topic.id, []);
    indexed.get(topic.id).push(index);
  }

  function addTopic(topicIndex, round, slot) {
    used.add(topicIndex);
    const topic = topics[topicIndex];
    const loc = (draft ? 'themes[' : 'topics[') + topicIndex + ']';
    if (!Array.isArray(topic?.questions)) addIssue('invalid-questions', loc, null);
    const cards = array(topic?.questions).map((entry, index) => {
      const card = draft ? entry?.card : entry;
      const location = loc + '.questions[' + index + ']' + (draft ? '.card' : '');
      if (!record(card) || !id(card.id)) addIssue('invalid-card-id', location, null);
      return {
        location,
        questionId: card?.id ?? null,
        value: card?.value ?? null,
        imageField: imageField(card),
        card: card ?? null,
        ...(draft ? { source: entry?.source ?? null, pendingClue: entry?.pendingClue ?? null,
          pendingAnswer: entry?.pendingAnswer ?? null } : {}),
      };
    });
    entries.push({
      round, slot, topicIndex, topicId: topic?.id ?? null, name: topic?.name ?? null,
      description: topic?.description ?? null, illustration: topic?.illustration ?? null,
      ...(draft ? { status: topic?.status ?? null } : {}),
      cards,
    });
  }

  if (!Array.isArray(set.rounds)) addIssue('invalid-rounds', 'rounds', null);
  let themeSlots = 0;
  for (const [roundIndex, round] of array(set.rounds).entries()) {
    if (!Array.isArray(round?.themeIds)) addIssue('invalid-theme-ids', 'rounds[' + roundIndex + ']', null);
    for (const [slotIndex, topicId] of array(round?.themeIds).entries()) {
      themeSlots++;
      const matches = indexed.get(topicId) ?? [];
      const location = 'rounds[' + roundIndex + '].themeIds[' + slotIndex + ']';
      if (matches.length !== 1) addIssue(matches.length ? 'ambiguous-topic' : 'unresolved-topic', location, topicId ?? null);
      for (const index of matches) addTopic(index, roundIndex + 1, slotIndex + 1);
    }
  }
  // Drafts can have unassigned or malformed themes. Keep every one visible
  // without inventing a round or pulling unrelated active-bank topics in.
  if (draft) for (const index of topics.keys()) {
    if (!used.has(index)) {
      addIssue('unassigned-draft-topic', 'themes[' + index + ']', topics[index]?.id ?? null);
      addTopic(index, null, null);
    }
  }

  const final = set.final ?? null;
  if (!record(final) || !['category', 'question', 'answer'].every(key => typeof final[key] === 'string' && final[key].trim())) {
    addIssue('missing-or-incomplete-final', 'final', null);
  }
  return {
    id: set.id ?? null, name: set.name ?? null, description: set.description ?? null, status: set.status ?? null,
    mode: draft ? 'draft' : 'set',
    counts: {
      rounds: array(set.rounds).length, themeSlots, topicEntries: entries.length, uniqueTopics: used.size,
      cardEntries: entries.reduce((sum, entry) => sum + entry.cards.length, 0),
      // Draft or invalid duplicate/repeated theme occurrences can inflate the
      // entry count; uniqueCards deduplicates by source position, not ID.
      uniqueCards: new Set(entries.flatMap(entry => entry.cards.map(card => card.location))).size,
      finalPresent: record(final),
    },
    scopeIssues, entries, final,
    // Final image may be scenario-specific or a game-level fallback.
    // Inspect final.image and final.answerImage against the actual game.
    finalImage: 'check-effective-game-media',
  };
}

function inventoryFromArgs(repoRoot, args) {
  const [mode, first, second] = args;
  if (mode === 'draft' && args.length === 2) {
    const draftPath = path.resolve(repoRoot, first);
    const draft = readJSON(draftPath);
    const result = buildInventory(draft, draft.themes, { draft: true });
    return { ...result, source: { draft: path.relative(repoRoot, draftPath), topicCollection: 'themes' } };
  }
  if (mode === 'set' && args.length === 3 && /^[a-z0-9][a-z0-9_-]*$/.test(first)) {
    const setPath = path.join('games', first, 'questions', 'sets.json');
    const bankPath = path.join('question-bank', 'bank.json');
    const sets = readJSON(path.join(repoRoot, setPath));
    const matches = array(sets.sets).filter(set => set?.id === second);
    if (matches.length !== 1) throw new Error('Expected one set with exact ID: ' + second + '; matches: ' + matches.length);
    const bank = readJSON(path.join(repoRoot, bankPath));
    const result = buildInventory(matches[0], bank.topics);
    return { ...result, source: { pack: first, set: setPath, bank: bankPath, topicCollection: 'topics' } };
  }
  throw new Error('Usage: node tools/question-audit-inventory.cjs set <pack> <set-id> | draft <draft.json>');
}

if (require.main === module) {
  try {
    const inventory = inventoryFromArgs(path.resolve(__dirname, '..'), process.argv.slice(2));
    process.stdout.write(JSON.stringify(inventory, null, 2) + '\n');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { buildInventory, inventoryFromArgs, imageField };
