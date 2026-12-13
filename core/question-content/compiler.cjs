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

module.exports = { compileQuestionContent };
