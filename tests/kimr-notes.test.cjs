const test = require('node:test');
const assert = require('node:assert/strict');
const draft = require('../question-bank/drafts/kimr-santa.json');

test('Kimr round two ends with five city clues using official banknote images', () => {
  const id = draft.rounds[1].themeIds[4];
  assert.equal(id, 'kimr-banknotes');
  const topic = draft.themes.find(theme => theme.id === id);
  const cities = ['Москва', 'Санкт-Петербург', 'Владивосток', 'Ярославль', 'Архангельск'];
  assert.deepEqual(topic.questions.map(q => q.card.answer.split('.')[0]), cities);
  for (const {card, source} of topic.questions) {
    assert.equal(new URL(source).hostname, 'www.cbr.ru');
    assert.equal(card.question, 'Какой город изображён на банкноте?');
    assert.ok(!cities.some(city => card.image.alt.includes(city)));
    assert.notEqual(card.image.src, card.answerImage.src);
  }
});
