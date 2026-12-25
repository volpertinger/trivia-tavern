'use strict';

const { isPlayableSet } = require('../question-bank.js');
const { items, record, validId } = require('./model.cjs');

// Only supported game/legacy media directories are accepted. This function
// resolves repository-relative names, not filesystem paths. A later storage
// layer must additionally check realpath/symlinks before opening a file.
const filename = '[a-zA-Z0-9_-]+\\.(?:png|jpe?g|webp|svg)';
const sharedPattern = new RegExp('^media/(topics|questions|polnoch|demo)/' + filename + '$', 'i');
const packPattern = new RegExp('^(assets|media)/' + filename + '$', 'i');
function mediaPath(src, { kind = 'question', pack = 'polnoch' } = {}) {
  if (typeof src !== 'string') return null;
  if (kind === 'illustration') return /^media\/topics\/[a-zA-Z0-9_-]+\.(?:png|jpe?g|webp|svg)$/.test(src) ? 'question-bank/' + src : null;
  if (kind === 'archive') return sharedPattern.test(src) && /^media\/(polnoch|demo|questions)\//.test(src) ? 'question-bank/' + src : null;
  if (kind === 'credit' && sharedPattern.test(src)) return 'question-bank/' + src;
  if (/^media\/questions\//.test(src) && sharedPattern.test(src)) return 'question-bank/' + src;
  if (kind === 'finalImage' || kind === 'answerImage' || kind === 'imageFirst' || kind === 'credit') return null;
  return validId(pack) && packPattern.test(src) ? 'games/' + pack + '/' + src : null;
}
function append(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

function buildIndexes(input = {}) {
  const { bank, setsByPack = {}, drafts = [], archive } = record(input) ? input : {};
  const topics = new Map(), questions = new Map(), sets = new Map(), draftById = new Map();
  const draftTopics = new Map(), draftQuestions = new Map(), archived = new Map();
  const topicUses = new Map(), media = new Map(), invalidMedia = [];
  function addMedia(src, kind, owner) {
    const path = mediaPath(src, { kind, pack: owner.pack });
    const ref = { ...owner, src, kind, path };
    if (path) append(media, path, ref);
    else invalidMedia.push(ref);
  }
  function cardMedia(card, owner) {
    if (!record(card)) return;
    if (card.image != null) addMedia(card.image?.src, owner.entityType === 'archive' ? 'archive' :
      card.presentation === 'image' ? 'imageFirst' : 'question', { ...owner, field: 'image.src' });
    if (card.answerImage !== undefined) addMedia(card.answerImage?.src, 'answerImage', { ...owner, field: 'answerImage.src' });
  }
  function indexTopic(topic, owner, targetTopics, targetQuestions, wrapped) {
    if (!record(topic)) return;
    if (typeof topic.id === 'string') append(targetTopics, topic.id, { ...owner, topic });
    addMedia(topic.illustration, 'illustration', { ...owner, entityType: 'topic', entityId: topic.id, field: 'illustration' });
    for (const entry of items(topic.questions)) {
      const card = wrapped ? entry?.card : entry;
      if (!record(card)) continue;
      if (typeof card.id === 'string') append(targetQuestions, card.id, { ...owner, topicId: topic.id, card, ...(wrapped ? { wrapper: entry } : {}) });
      cardMedia(card, { ...owner, topicId: topic.id, entityType: 'question', entityId: card.id });
    }
  }
  function indexRounds(container, owner) {
    if (container.final?.image !== undefined) addMedia(container.final.image?.src, 'finalImage', { ...owner, entityType: owner.location, field: 'final.image.src' });
    if (container.final?.answerImage !== undefined) addMedia(container.final.answerImage?.src, 'answerImage', { ...owner, entityType: owner.location, field: 'final.answerImage.src' });
    items(container.rounds).forEach((round, roundIndex) => items(round?.themeIds).forEach((id, slot) => {
      if (typeof id === 'string') append(topicUses, id, { ...owner, roundIndex, slot });
    }));
  }
  for (const topic of items(bank?.topics)) indexTopic(topic, { location: 'bank' }, topics, questions, false);
  for (const [pack, document] of Object.entries(record(setsByPack) ? setsByPack : {})) {
    for (const set of items(document?.sets)) {
      if (!record(set)) continue;
      if (typeof set.id === 'string') append(sets, pack + ':' + set.id, set);
      indexRounds(set, { location: 'set', pack, entityId: set.id });
    }
  }
  for (const draft of items(drafts)) {
    if (!record(draft)) continue;
    append(draftById, draft.id, draft);
    indexRounds(draft, { location: 'draft', entityId: draft.id });
    for (const theme of items(draft.themes)) indexTopic(theme, { location: 'draft', draftId: draft.id }, draftTopics, draftQuestions, true);
    for (const credit of items(draft.credits)) {
      if (record(credit)) addMedia(credit.file, 'credit', { location: 'draft', draftId: draft.id, entityType: 'credit', entityId: credit.file, field: 'file' });
    }
  }
  for (const card of items(archive?.questions)) {
    if (!record(card)) continue;
    append(archived, card.id, card);
    cardMedia(card, { location: 'archive', entityType: 'archive', entityId: card.id });
  }
  const playableLinks = new Map();
  for (const [id, entries] of draftTopics) {
    const active = topics.get(id);
    const playable = entries.filter(entry => entry.topic.status === 'playable');
    if (active?.length === 1 && playable.length) playableLinks.set(id, { active: active[0], drafts: playable });
  }
  return { topics, questions, sets, draftById, draftTopics, draftQuestions, archived, topicUses, media, invalidMedia, playableLinks,
    statistics: { activeTopics: items(bank?.topics).length, activeQuestions: items(bank?.topics).reduce((n, topic) => n + items(topic?.questions).length, 0),
      sets: [...sets.values()].reduce((n, entries) => n + entries.length, 0), playableSets: [...sets.values()].flat().filter(isPlayableSet).length, drafts: items(drafts).length,
      linkedTopics: playableLinks.size, archiveQuestions: items(archive?.questions).length } };
}

module.exports = { mediaPath, buildIndexes };
