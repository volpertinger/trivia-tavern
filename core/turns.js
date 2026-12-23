'use strict';

(function exposeTurns(root, factory) {
  const turns = factory();
  if (typeof module === 'object' && module.exports) module.exports = turns;
  else root.TriviaTurnRules = turns;
})(globalThis, () => {
  function catInBagChoices(playerIndices, chooser) {
    const players = [...new Set(Array.isArray(playerIndices)
      ? playerIndices.filter(index => Number.isSafeInteger(index) && index >= 0)
      : [])];
    if (players.length < 2) return { stage: 'unavailable', candidates: [] };

    const hasChooser = Number.isSafeInteger(chooser) && players.includes(chooser);
    return {
      stage: hasChooser ? 'recipient' : 'opener',
      candidates: hasChooser ? players.filter(index => index !== chooser) : players,
    };
  }

  function stakeLimit(score, rules) {
    return Math.min(Math.max(score, 0), rules.maxStake ?? Infinity);
  }

  function stakeDelta(stake, verdict, deductOnMiss) {
    if (verdict === 'correct') return stake;
    if (verdict === 'incorrect' || verdict === 'pass') return deductOnMiss && stake ? -stake : 0;
    return null; // an unassessed response is not a miss
  }

  function auctionOrder(eligible, bids) {
    return eligible.filter(index => Number.isSafeInteger(bids[index]) && bids[index] > 0)
      .sort((a, b) => bids[b] - bids[a] || a - b);
  }

  // Pass explicit clock values in rule tests. Late buzz remains permitted;
  // a zero remaining duration is not a negative or restarted countdown.
  const remainingTime = (deadline, now) => Math.max(0, deadline - now);
  const deadlineAt = (now, seconds) => now + seconds * 1000;
  return { catInBagChoices, stakeLimit, stakeDelta, auctionOrder, remainingTime, deadlineAt };
});
