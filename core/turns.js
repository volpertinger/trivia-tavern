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

  return { catInBagChoices };
});
