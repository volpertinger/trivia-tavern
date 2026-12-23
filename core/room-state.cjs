'use strict';

// In-memory board ledger. Nothing here contains question/answer text or tokens.
const { stakeLimit, stakeDelta } = require('./turns.js');
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const fresh = count => ({ scores: Array(count).fill(0), played: [], final: false, history: [], roundIndex: 0 });

function createBoard(count, setup, testMode) {
  if (!integer(count, 0, 32) || (!count && !testMode) || !setup ||
      !(setup.setId === null || typeof setup.setId === 'string' && setup.setId.length <= 128) ||
      !(setup.background === null || ['classic', 'winter', 'travelers', 'royal', 'magic'].includes(setup.background)) ||
      !integer(setup.cardCount, 1, 125) || !integer(setup.roundCount, 1, 5)) return null;
  const { setId, background, cardCount, roundCount } = setup;
  return { version: 0, setup: { setId, background, cardCount, roundCount }, game: { ...fresh(count), testMode: Boolean(testMode) } };
}

function updateBoard(board, { version, operation, index }) {
  if (!board || version !== board.version) return false;
  const game = board.game;
  if (operation === 'round') {
    if (game.final || !integer(index, 0, board.setup.roundCount - 1)) return false;
    game.roundIndex = index;
  } else if (operation === 'intro') {
    if (index !== game.roundIndex) return false;
    game.introShownRound = index;
  } else if (operation === 'undo') {
    const previous = game.history.pop();
    if (!previous) return false;
    Object.assign(game, { chooser: null, ...previous });
  } else if (operation === 'reset') {
    board.game = { ...fresh(game.scores.length), testMode: game.testMode };
  } else return false;
  board.version++;
  return true;
}

// Reconstruct the host board contract from the pinned pack and generated bank,
// not from the browser's proposed card count, score or modifier.
function buildCatalog(content, bank, sets, setId) {
  const rulesFor = kind => {
    const rules = content.scoring?.[kind] ?? {};
    const maxStake = rules.maxStake ?? null;
    const deductOnMiss = rules.deductOnMiss ?? true;
    if (maxStake !== null && !integer(maxStake, 0, Number.MAX_SAFE_INTEGER) ||
        typeof deductOnMiss !== 'boolean') throw new Error('Invalid pack scoring rules');
    return { maxStake, deductOnMiss };
  };
  const cards = [];
  let roundCount;
  if (bank && sets) {
    const set = sets.sets.find(item => item.id === setId && item.status !== 'draft');
    if (!set?.final || !Array.isArray(set.rounds) || !set.rounds.length) return null;
    roundCount = set.rounds.length;
    const topics = new Map(bank.topics.map(topic => [topic.id, topic]));
    for (const [round, definition] of set.rounds.entries()) {
      const selected = definition.themeIds.map(id => [100, 200, 300, 400, 500].map(price => {
        const card = topics.get(id)?.questions.find(question => question.value === price);
        if (!card || typeof card.id !== 'string') throw new Error('Incomplete pinned set');
        return { cardKey: card.id, price, special: card.special?.type ?? null };
      }));
      // Match the named-set board: an automatic auction only replaces an
      // unmodified 500-point tile, selecting the same rotating topic.
      if (!selected.some(topic => topic.some(card => card.special === 'auction'))) {
        for (let offset = 0; offset < selected.length; offset++) {
          const topic = selected[(round + offset) % selected.length];
          const candidate = topic.find(card => card.price === 500 && !card.special);
          if (candidate) { candidate.special = 'auction'; break; }
        }
      }
      for (const topic of selected) for (const card of topic) cards.push({ ...card, round });
    }
  } else {
    if (bank || sets || setId !== null || !Array.isArray(content.quiz)) return null;
    roundCount = 1;
    for (const [, column] of content.quiz) for (const [row, card] of column.entries())
      cards.push({ cardKey: String(cards.length), price: (row + 1) * 100, special: card[2]?.type ?? null, round: 0 });
  }
  return { cards, roundCount, auction: rulesFor('auction'), final: rulesFor('final') };
}

function catalogMatchesSetup(catalog, setup) {
  return Boolean(catalog && setup && catalog.cards.length === setup.cardCount && catalog.roundCount === setup.roundCount);
}

function catalogAllows(board, payload, catalog) {
  const { context, eligible, maxStakes } = payload;
  const count = board.game.scores.length;
  const preview = context.kind.startsWith('preview');
  const final = context.kind === 'final' || context.kind === 'preview-final';
  const card = final ? null : catalog.cards[context.cardId];
  if (!final && (!card || card.round !== board.game.roundIndex)) return false;
  const kind = final ? (preview ? 'preview-final' : 'final') : preview ? 'preview' :
    card.special === 'auction' ? 'auction' : 'regular';
  const rules = kind === 'final' ? catalog.final : catalog.auction;
  if (context.kind !== kind || context.cardKey !== (card?.cardKey ?? 'final') ||
      context.price !== (card?.price ?? 0) || context.miss !== 0 ||
      context.deductOnMiss !== rules.deductOnMiss || !Array.isArray(eligible)) return false;
  if (preview) return eligible.length === 0;
  if (kind === 'regular' && card.special === 'cat') {
    if (count < 2 || eligible.length !== 1 || eligible[0] === board.game.chooser) return false;
  } else if (eligible.length !== count) return false;
  if (kind === 'auction' || kind === 'final') {
    return Array.isArray(maxStakes) && maxStakes.length === count &&
      board.game.scores.every((score, index) => maxStakes[index] === stakeLimit(score, rules));
  }
  return true;
}

function validContext(board, payload, catalog) {
  const context = payload.context;
  if (!board || !context || payload.version !== board.version || board.game.final ||
      !['regular', 'auction', 'final', 'preview', 'preview-final'].includes(context.kind) ||
      typeof context.label !== 'string' || !context.label || context.label.length > 256 ||
      typeof context.cardKey !== 'string' || context.cardKey.length > 128 ||
      !integer(context.price, 0, 100_000) || !integer(context.miss, 0, 100_000) ||
      typeof context.deductOnMiss !== 'boolean') return false;
  const final = context.kind === 'final' || context.kind === 'preview-final';
  const preview = context.kind.startsWith('preview');
  if (preview !== (board.game.scores.length === 0 && board.game.testMode) ||
      Boolean(payload.final) !== (context.kind === 'final') ||
      Boolean(payload.auction) !== (context.kind === 'auction' || context.kind === 'final')) return false;
  const available = final ? context.cardId === null && (board.game.testMode || board.game.played.length === board.setup.cardCount) :
    integer(context.cardId, 0, board.setup.cardCount - 1) && !board.game.played.includes(context.cardId);
  return available && (!catalog || catalogAllows(board, payload, catalog));
}

// Final verdicts are indexed by competitor ID. Passes are derived from the
// accepted answer; absence of an explicit verdict is never a wrong answer.
function finalJudgments(question) {
  if (!question?.closed || !question.final) return [];
  return Array.from({ length: question.eligible.length }, (_, id) => {
    if (!question.eligible.includes(id) || !question.final.answers.has(id)) return null;
    if (question.final.answers.get(id) === '') return 'pass';
    const verdict = question.final.judgments.get(id);
    return verdict === 'correct' || verdict === 'incorrect' ? verdict : null;
  });
}

function markFinal(question, { id, player, verdict, expected }) {
  if (!question?.context || !question.final || !question.closed || question.id !== id ||
      !question.eligible.includes(player) || !question.final.answers.get(player) ||
      !['correct', 'incorrect'].includes(verdict) || ![null, 'correct', 'incorrect'].includes(expected)) return false;
  const current = question.final.judgments.get(player) ?? null;
  if (current === verdict) return true; // retry of the same judgment
  if (current !== expected) return false; // stale host view
  question.final.judgments.set(player, verdict);
  return true;
}

function finalConfirmation(question, judgments) {
  if (!question?.closed || !question.final || !Array.isArray(judgments)) return false;
  const current = finalJudgments(question);
  return current.length === judgments.length && current.every((verdict, id) => verdict !== null && verdict === judgments[id]);
}

function settlement(board, question) {
  const context = question?.context;
  if (!context || !question.closed || board.game.final) return null;
  const deltas = board.game.scores.map(() => 0);
  const final = context.kind === 'final' || context.kind === 'preview-final';
  const winner = question.winner;
  if (context.kind === 'final') {
    const judgments = finalJudgments(question);
    if (judgments.length !== deltas.length || judgments.includes(null)) return null;
    for (const id of question.eligible) {
      if (!question.final.answers.has(id) || !Object.hasOwn(question.bids, id)) return null;
      deltas[id] = stakeDelta(question.bids[id], judgments[id], context.deductOnMiss);
    }
  } else if (context.kind === 'auction') {
    for (const id of question.tried) deltas[id] = stakeDelta(question.bids[id], 'incorrect', context.deductOnMiss);
    if (Number.isInteger(winner)) deltas[winner] = stakeDelta(question.bids[winner], 'correct', context.deductOnMiss);
  } else if (context.kind === 'regular') {
    if (Number.isInteger(winner)) deltas[winner] = context.price;
    else if (context.miss && question.tried.length === question.eligible.length) deltas[question.tried.at(-1)] = -context.miss;
    else if (context.miss && !question.tried.length) deltas[question.eligible[0]] = -context.miss;
  }
  return { deltas, final, winner };
}

function settleBoard(board, question) {
  const result = settlement(board, question);
  if (!result || (!result.final && board.game.played.includes(question.context.cardId))) return false;
  const { game } = board;
  game.history.push({ scores: [...game.scores], played: [...game.played], final: game.final, chooser: game.chooser ?? null });
  game.scores = game.scores.map((score, index) => score + result.deltas[index]);
  if (result.final) game.final = true;
  else game.played.push(question.context.cardId);
  if (Number.isInteger(result.winner)) game.chooser = result.winner;
  board.version++;
  return result;
}

module.exports = { createBoard, updateBoard, buildCatalog, catalogMatchesSetup, validContext,
  finalJudgments, markFinal, finalConfirmation, settlement, settleBoard };
