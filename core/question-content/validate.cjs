'use strict';

const { isDeepStrictEqual } = require('node:util');
const { validateBankIssues } = require('../question-bank.js');
const { items, record, validId, matchesProjection } = require('./model.cjs');
const { buildIndexes } = require('./references.cjs');

// Shared publication invariant: drafts do not reserve topic IDs.
function sharedPlayableTopics(setsByPack) {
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

function validateContent(input, { mediaExists } = {}) {
  const data = record(input) ? input : {};
  const { bank, setsByPack = {}, drafts = [], archive } = data;
  const issues = [...validateBankIssues(bank)];
  const add = (code, entityType, entityId, field, message, severity = 'error') =>
    issues.push({ severity, code, entityType, entityId: typeof entityId === 'string' ? entityId : null, field, message });
  const indexes = buildIndexes(data);
  const label = value => typeof value === 'string' ? value : '[invalid ID]';
  const text = value => typeof value === 'string' && Boolean(value.trim());
  const checkId = (id, type) => {
    if (!validId(id)) add('id.invalid', type, id, 'id', 'Expected a stable lowercase ID');
  };
  const checkUnique = (id, seen, type) => {
    checkId(id, type);
    if (seen.has(id)) add('id.duplicate', type, id, 'id', 'Duplicate ID');
    seen.add(id);
  };
  function checkFinal(final, type, id, severity = 'error') {
    if (final?.image !== undefined && (!record(final.image) || !text(final.image.alt))) {
      add('final.image', type, id, 'final.image', 'Final image requires a path and alt text');
    }
    for (const field of ['category', 'question', 'answer']) {
      if (!text(final?.[field])) add('final.missing', type, id, 'final.' + field, 'Final requires ' + field, severity);
    }
  }
  function checkRounds(container, type, available, draft = false) {
    const id = container.id;
    if (!Array.isArray(container.rounds) || container.rounds.length < 1 || container.rounds.length > 5) {
      add('rounds.count', type, id, 'rounds', 'Expected 1–5 rounds');
    }
    const all = new Set();
    items(container.rounds).forEach((round, index) => {
      const ids = items(round?.themeIds);
      const field = 'rounds[' + index + '].themeIds';
      if (!Array.isArray(round?.themeIds) || ids.length > 5 || new Set(ids).size !== ids.length) add('round.themes', type, id, field, 'Expected five distinct topic IDs');
      else if(ids.length !== 5) add('round.themes', type,id,field,'Expected five distinct topic IDs',draft?'warning':'error');
      for (const topicId of ids) {
        if (!validId(topicId) || !available.has(topicId)) add('round.missingTopic', type, id, field, 'Unknown topic: ' + label(topicId));
        if (all.has(topicId)) add('round.repeatedTopic', type, id, field, 'Repeated topic: ' + label(topicId), 'warning');
        all.add(topicId);
      }
    });
    checkFinal(container.final, type, id, draft ? 'warning' : 'error');
  }
  function checkCardEditorial(card, type = 'question') {
    if (!record(card)) return;
    // Explicit null is intentional; omitted image preserves legacy fallback.
    if (card.image != null && !text(card.image.alt)) add('media.alt', type, card.id, 'image.alt', 'Image has no alt text', 'warning');
    if (card.image !== null && card.image === undefined && type === 'question') add('media.fallback', type, card.id, 'image', 'No explicit clue image; legacy fallback applies', 'warning');
  }
  for (const topic of items(bank?.topics)) {
    if (!record(topic)) continue;
    checkId(topic.id, 'topic');
    for (const card of items(topic.questions)) {
      if (!record(card)) continue;
      checkId(card.id, 'question');
      checkCardEditorial(card);
    }
  }
  if (!record(setsByPack)) add('sets.schema', 'sets', null, '', 'Expected sets by game pack');
  for (const [pack, document] of Object.entries(record(setsByPack) ? setsByPack : {})) {
    checkId(pack, 'pack');
    if (document?.schemaVersion !== 1 || !Array.isArray(document.sets)) {
      add('sets.schema', 'sets', pack, '', 'Expected version 1 sets document');
      continue;
    }
    const ids = new Set(), names = new Set();
    for (const set of document.sets) {
      if (!record(set)) { add('set.invalid', 'set', null, '', 'Expected a set object'); continue; }
      checkUnique(set.id, ids, 'set');
      if (!text(set.name) || names.has(set.name)) add('set.name', 'set', set.id, 'name', 'Expected a unique set name');
      names.add(set.name);
      if (typeof set.description !== 'string') add('set.description', 'set', set.id, 'description', 'Expected a description');
      if (set.status === 'draft') {
        // A named placeholder is a valid stored scenario but not playable.
        if (!Array.isArray(set.rounds)) add('rounds.type', 'set', set.id, 'rounds', 'Expected a rounds array');
        else if (set.rounds.length) checkRounds({ ...set, final: set.final ?? {category: '', question: '', answer: ''} }, 'set', indexes.topics, true);
        if (set.final !== null && set.final !== undefined && !record(set.final)) add('final.type', 'set', set.id, 'final', 'Expected a final object or null');
        add('set.notPlayable', 'set', set.id, 'status', 'Draft set is not playable', 'warning');
      } else {
        if (set.status !== undefined && set.status !== 'playable') add('set.status', 'set', set.id, 'status', 'Unknown set status');
        checkRounds(set, 'set', indexes.topics);
      }
      for (const id of new Set(items(set.rounds).flatMap(round => items(round?.themeIds)))) {
        const topic = indexes.topics.get(id)?.[0]?.topic;
        const prices = items(topic?.questions).filter(record).map(card => card.value);
        if (new Set(prices).size < prices.length) add('set.alternatives', 'set', set.id, 'rounds', 'Topic has alternative cards: ' + id, 'warning');
      }
    }
  }
  // Report every affected set, including the one edited first in file order.
  // Drafts may share themes while being prepared; promotion/apply/export may not.
  for (const [topicId, owners] of sharedPlayableTopics(setsByPack)) {
    for (const owner of owners) add('set.sharedTopic', 'set', owner.id, 'rounds',
      'Topic ' + topicId + ' belongs to multiple playable sets: ' + owners.map(v => v.pack + '/' + v.id).join(', '));
  }
  if (!Array.isArray(drafts)) add('drafts.schema', 'draft', null, '', 'Expected a list of drafts');
  const draftIds = new Set();
  const pendingTopics = new Set(), pendingCards = new Set();
  for (const draft of items(drafts)) {
    if (!record(draft) || draft.schemaVersion !== 1 || !Array.isArray(draft.themes)) {
      add('draft.schema', 'draft', draft?.id, '', 'Expected a version 1 draft with themes');
      continue;
    }
    checkUnique(draft.id, draftIds, 'draft');
    if (!text(draft.name)) add('draft.name', 'draft', draft.id, 'name', 'Expected draft name');
    if (!['draft', 'playable'].includes(draft.status)) add('draft.status', 'draft', draft.id, 'status', 'Unknown draft status');
    const localTopics = new Map(), localCards = new Set();
    for (const theme of draft.themes) {
      if (!record(theme)) { add('draft.topic', 'topic', null, '', 'Expected a draft topic'); continue; }
      if (localTopics.has(theme.id)) add('id.duplicate', 'topic', theme.id, 'id', 'Duplicate draft topic ID');
      localTopics.set(theme.id, theme);
      checkId(theme.id, 'topic');
      const pending = theme.status === 'pending-media';
      if (pending) {
        if (pendingTopics.has(theme.id)) add('draft.pendingDuplicate', 'topic', theme.id, 'id', 'Pending topic ID is repeated across drafts');
        pendingTopics.add(theme.id);
      }
      if (!pending && theme.status !== 'playable') add('draft.topicStatus', 'topic', theme.id, 'status', 'Unknown draft theme status');
      const wrappers = items(theme.questions);
      if (!Array.isArray(theme.questions)) add('draft.questions', 'topic', theme.id, 'questions', 'Expected question wrappers');
      for (const wrapper of wrappers) {
        if (!record(wrapper?.card)) { add('draft.card', 'topic', theme.id, 'questions', 'Expected a card wrapper'); continue; }
        checkUnique(wrapper.card.id, localCards, 'question');
        if (pending) {
          if (pendingCards.has(wrapper.card.id)) add('draft.pendingDuplicate', 'question', wrapper.card.id, 'id', 'Pending card ID is repeated across drafts');
          pendingCards.add(wrapper.card.id);
        }
        for (const field of ['pendingClue', 'pendingAnswer']) {
          if (Object.hasOwn(wrapper, field)) add('draft.pendingMedia', 'question', wrapper.card.id, field,
            text(wrapper[field]) ? wrapper[field] : 'Invalid pending media description', pending && text(wrapper[field]) ? 'warning' : 'error');
        }
        if (!text(wrapper.source) && !text(wrapper.card.source)) add('question.source', 'question', wrapper.card.id, 'source', 'No documented source', 'warning');
        const activeCard = indexes.questions.get(wrapper.card.id);
        if (activeCard?.some(entry => entry.topicId !== theme.id) || (pending && activeCard?.length)) {
          add('draft.cardConflict', 'question', wrapper.card.id, 'id', 'Card conflicts with the active bank');
        }
      }
      // Reuse the engine rules; pending media may be missing, but the card
      // structure, prices and IDs must still be valid.
      const projected = { ...theme, questions: wrappers.map(wrapper => wrapper?.card) };
      for (const issue of validateBankIssues({ schemaVersion: 1, topics: [projected] })) {
        if (issue.code === 'bank.minimumTopics') continue;
        if (pending && ['question.image', 'question.answerImage'].includes(issue.code)) {
          const wrapper = wrappers.find(entry => entry?.card?.id === issue.entityId);
          const field = issue.code === 'question.image' ? 'pendingClue' : 'pendingAnswer';
          if (wrapper && text(wrapper[field]) && wrapper.card[issue.field] === undefined) continue;
        }
        issues.push(issue);
      }
      const active = indexes.topics.get(theme.id);
      if (pending) {
        if (active?.length) add('draft.pendingActive', 'topic', theme.id, 'status', 'Pending topic must not be active');
        if (draft.status === 'playable') add('draft.incomplete', 'draft', draft.id, 'status', 'Playable draft contains pending topic');
      } else if (theme.status === 'playable' && (active?.length !== 1 || !matchesProjection(active[0].topic, theme))) {
        add('draft.projectionConflict', 'topic', theme.id, 'questions', 'Playable draft and active bank differ');
      }
    }
    if (draft.status === 'draft' && Array.isArray(draft.rounds) && draft.rounds.length === 0) {
      if (draft.final !== null && draft.final !== undefined) checkFinal(draft.final, 'draft', draft.id, 'warning');
    } else checkRounds(draft, 'draft', localTopics, draft.status === 'draft');
    for (const [pack, doc] of Object.entries(record(setsByPack) ? setsByPack : {})) {
      for (const set of items(doc?.sets).filter(set => set?.id === draft.id && set.status !== 'draft')) {
        const final = Object.fromEntries(['category', 'question', 'answer', 'image'].map(key => [key, draft.final?.[key]]));
        if (draft.status !== 'playable' || set.name !== draft.name ||
            !isDeepStrictEqual(set.rounds, draft.rounds) ||
            !isDeepStrictEqual(Object.fromEntries(Object.keys(final).map(key => [key, set.final?.[key]])), final)) {
          add('draft.setConflict', 'draft', draft.id, 'rounds', 'Draft differs from published set in ' + pack);
        }
      }
    }
    for (const credit of items(draft.credits)) {
      if (!record(credit) || !text(credit.author) || !text(credit.source) || !text(credit.license)) {
        add('media.credit', 'credit', credit?.file, '', 'Incomplete media attribution', 'warning');
      }
    }
  }
  if (archive?.schemaVersion !== 1 || !Array.isArray(archive.questions)) {
    add('archive.schema', 'archive', null, '', 'Expected a version 1 archive document');
  } else {
    const ids = new Set();
    for (const card of archive.questions) {
      if (!record(card)) { add('archive.card', 'archive', null, '', 'Expected archive question'); continue; }
      checkUnique(card.id, ids, 'archive');
      checkId(card.sourcePack, 'pack');
      if (indexes.questions.has(card.id) || indexes.draftQuestions.has(card.id)) add('archive.idConflict', 'archive', card.id, 'id', 'Archive ID conflicts with a game card');
      if (!text(card.question)) add('archive.question', 'archive', card.id, 'question', 'Missing question');
      if (card.type === 'number') {
        if (!Number.isFinite(card.answer) || !text(card.explanation)) add('archive.number', 'archive', card.id, 'answer', 'Expected a finite number and explanation');
      } else if (card.type === 'list') {
        if (!Array.isArray(card.answer) || !card.answer.length || card.answer.some(value => !text(value)) ||
            new Set(card.answer.map(value => String(value).trim())).size !== card.answer.length) add('archive.list', 'archive', card.id, 'answer', 'Expected a nonempty unique list');
      } else add('archive.type', 'archive', card.id, 'type', 'Unknown archive type');
      checkCardEditorial(card, 'archive');
    }
  }
  for (const ref of indexes.invalidMedia) add('media.path', ref.entityType, ref.entityId, ref.field, 'Unsafe or unsupported media path');
  if (mediaExists) for (const [path, refs] of indexes.media) {
    if (!mediaExists(path)) for (const ref of refs) {
      // Pending descriptions are not paths; explicit references still need a
      // file even in a pending topic.
      add('media.missing', ref.entityType, ref.entityId, ref.field, 'Missing media: ' + path);
    }
  }
  return { issues, indexes };
}

module.exports = { validateContent, sharedPlayableTopics };
