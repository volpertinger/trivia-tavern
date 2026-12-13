'use strict';

(function attach(root) {
  const DEFAULT_BACKGROUNDS = Object.freeze({
    classic: 'Классический', winter: 'Зимний', travelers: 'Путешественнический',
    royal: 'Королевский', magic: 'Магический',
  });
  const PRICE_BY_DIFFICULTY = Object.freeze({ easy: [100, 200], medium: [300, 400], hard: [500] });

  function validateBank(bank) {
    const errors = [];
    if (!bank || bank.schemaVersion !== 1 || !Array.isArray(bank.topics)) {
      return ['Ожидается банк вопросов версии 1 со списком topics.'];
    }
    if (bank.topics.length < 5) errors.push('Для одного раунда требуется не менее пяти тем.');
    const topicIds = new Set();
    const questionIds = new Set();
    for (const [topicIndex, topic] of bank.topics.entries()) {
      const label = 'Темы[' + topicIndex + ']';
      if (!topic || typeof topic.id !== 'string' || !topic.id.trim()) errors.push(label + ': отсутствует id.');
      else if (topicIds.has(topic.id)) errors.push(label + ': повторяется id темы ' + topic.id + '.');
      else topicIds.add(topic.id);
      if (typeof topic.name !== 'string' || !topic.name.trim()) errors.push(label + ': отсутствует название.');
      if (typeof topic.description !== 'string' || topic.description.length > 256) errors.push(label + ': описание должно содержать не более 256 символов.');
      if (typeof topic.illustration !== 'string' || !topic.illustration.trim()) errors.push(label + ': укажите картинку-иллюстрацию темы.');
      if (!Array.isArray(topic.questions) || topic.questions.length < 5) {
        errors.push(label + ': нужно не менее пяти вопросов.');
        continue;
      }
      const values = new Set();
      for (const [questionIndex, question] of topic.questions.entries()) {
        const qLabel = label + '.questions[' + questionIndex + ']';
        if (!question || typeof question.id !== 'string' || !question.id.trim()) errors.push(qLabel + ': отсутствует id.');
        else if (questionIds.has(question.id)) errors.push(qLabel + ': повторяется id вопроса ' + question.id + '.');
        else questionIds.add(question.id);
        if (!question) continue;
        const imageFirst = question.presentation === 'image';
        if (question.presentation !== undefined && !imageFirst) errors.push(qLabel + ': неизвестный формат показа.');
        if (typeof question.question !== 'string' || (!imageFirst && !question.question.trim())) errors.push(qLabel + ': отсутствует текст вопроса.');
        if (imageFirst && (typeof question.image?.src !== 'string' ||
          !/^media\/questions\/[a-z0-9_-]+\.(?:jpg|jpeg|png|webp|svg)$/.test(question.image.src) ||
          typeof question.image?.alt !== 'string' || !question.image.alt.trim())) {
          errors.push(qLabel + ': для формата image нужны файл из media/questions и описание изображения.');
        }
        if (question.answerImage !== undefined && (typeof question.answerImage?.src !== 'string' ||
          !/^media\/questions\/[a-z0-9_-]+\.(?:jpg|jpeg|png|webp|svg)$/.test(question.answerImage.src) ||
          typeof question.answerImage?.alt !== 'string' || !question.answerImage.alt.trim())) {
          errors.push(qLabel + ': некорректная иллюстрация ответа.');
        }
        if (typeof question.answer !== 'string' || !question.answer.trim()) errors.push(qLabel + ': отсутствует ответ.');
        const allowed = PRICE_BY_DIFFICULTY[question.difficulty];
        if (!allowed) errors.push(qLabel + ': difficulty должен быть easy, medium или hard.');
        else if (!allowed.includes(question.value)) errors.push(qLabel + ': цена не соответствует уровню сложности.');
        if (Number.isInteger(question.value)) values.add(question.value);
      }
      for (const value of [100, 200, 300, 400, 500]) {
        if (!values.has(value)) errors.push(label + ': нет вопроса стоимостью ' + value + '.');
      }
    }
    return errors;
  }

  function shuffle(items, random) {
    const result = items.slice();
    for (let i = result.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  function chooseQuestion(topic, value, history, preferUnasked, random) {
    const candidates = topic.questions.filter(question => question.value === value);
    const fresh = preferUnasked ? candidates.filter(question => !(history[question.id]?.length)) : candidates;
    return shuffle(fresh.length ? fresh : candidates, random)[0];
  }

  function roundTitle(background, number) {
    const name = DEFAULT_BACKGROUNDS[background] || DEFAULT_BACKGROUNDS.classic;
    return name + ' раунд · ' + number;
  }

  function generate(bank, roundCount, options = {}) {
    const errors = validateBank(bank);
    if (errors.length) throw new TypeError(errors.join('\n'));
    if (!Number.isInteger(roundCount) || roundCount < 1 || roundCount > 5) {
      throw new RangeError('Число раундов должно быть от 1 до 5.');
    }
    const random = options.random || Math.random;
    const history = options.history || {};
    const preferUnasked = options.preferUnasked === true;
    const backgrounds = options.backgrounds || ['classic', 'winter', 'travelers', 'royal', 'magic'];
    if (!Array.isArray(backgrounds) || backgrounds.length < roundCount) {
      throw new RangeError('Для каждого раунда нужен фон.');
    }
    let randomizedTopics = shuffle(bank.topics, random);
    if (preferUnasked) {
      randomizedTopics = [
        ...randomizedTopics.filter(topic => topic.questions.some(question => !(history[question.id]?.length))),
        ...randomizedTopics.filter(topic => topic.questions.every(question => history[question.id]?.length)),
      ];
    }
    const topics = randomizedTopics.slice(0, roundCount * 5);
    if (topics.length !== roundCount * 5) throw new RangeError('В банке недостаточно тем для выбранного числа раундов.');
    const rounds = [];
    for (let index = 0; index < roundCount; index += 1) {
      const background = backgrounds[index];
      const roundTopics = topics.slice(index * 5, index * 5 + 5).map(topic => ({
        id: topic.id,
        name: topic.name,
        description: topic.description,
        illustration: topic.illustration,
        questions: [100, 200, 300, 400, 500].map(value => {
          const selected = chooseQuestion(topic, value, history, preferUnasked, random);
          return { ...selected, topicId: topic.id, topicName: topic.name, value };
        }),
      }));
      rounds.push({
        id: 'round-' + (index + 1),
        number: index + 1,
        title: roundTitle(background, index + 1),
        background,
        topics: roundTopics,
      });
    }
    return rounds;
  }

  function createHistoryStore(storage, key) {
    function read() {
      try {
        const value = JSON.parse(storage.getItem(key) || '{}');
        return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
      } catch {
        return {};
      }
    }
    return {
      read,
      markAsked(questionId, at = new Date().toISOString()) {
        const history = read();
        const attempts = Array.isArray(history[questionId]) ? history[questionId] : [];
        history[questionId] = [...attempts, { askedAt: at, result: null }];
        storage.setItem(key, JSON.stringify(history));
        return history;
      },
      record(questionId, result, at = new Date().toISOString()) {
        if (!['correct', 'unanswered'].includes(result)) throw new TypeError('Результат должен быть correct или unanswered.');
        const history = read();
        const attempts = Array.isArray(history[questionId]) ? history[questionId] : [];
        const last = attempts[attempts.length - 1];
        if (last && last.result === null) {
          attempts[attempts.length - 1] = { ...last, result, answeredAt: at };
          history[questionId] = attempts;
        } else {
          history[questionId] = [...attempts, { askedAt: at, result, answeredAt: at }];
        }
        storage.setItem(key, JSON.stringify(history));
        return history;
      },
    };
  }

  function sortedSets(sets) {
    return sets.slice().sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }

  function isPlayableSet(set) {
    return Boolean(set && set.status !== 'draft' && Array.isArray(set.rounds) &&
      set.rounds.length > 0 && set.final?.question && set.final?.answer && set.final?.category);
  }

  function bankForSet(bank, set) {
    if (!isPlayableSet(set)) throw new TypeError('Набор ещё не готов.');
    const ids = new Set(set.rounds.flatMap(round => round.themeIds));
    return { ...bank, topics: bank.topics.filter(topic => ids.has(topic.id)) };
  }

  const api = Object.freeze({ sortedSets, isPlayableSet, bankForSet, DEFAULT_BACKGROUNDS, PRICE_BY_DIFFICULTY, validateBank, generate, roundTitle, createHistoryStore });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.TriviaQuestionBank = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
