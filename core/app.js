'use strict';

if (!window.quizStage?.isScreen) {
  const { id: packId, revision, title: packTitle, titleHighlight, quiz, estimates, lists, finalClue, media = {}, scoring = {} } = gameContent;
  const key = `party-games:${packId}:v${revision}:${window.quizRoom ? 'room' : 'individual'}`;
  const stakeDefaults = { maxStake: null, deductOnMiss: true };
  const auctionRules = { ...stakeDefaults, ...scoring.auction };
  const finalRules = { ...stakeDefaults, ...scoring.final };
  const bankMode = Boolean(window.gameQuestionBank && window.gameQuestionSets && window.TriviaQuestionBank);
  const questionBank = window.gameQuestionBank;
  const questionSets = window.gameQuestionSets || { sets: [] };
  const questionHistory = bankMode ? window.TriviaQuestionBank.createHistoryStore(localStorage, 'trivia-tavern:question-history:v1') : { read: () => ({}), record: () => ({}) };
  const setupKey = 'trivia-tavern:question-setup:' + packId;
  const defaultBackgrounds = ['classic', 'winter', 'travelers', 'royal', 'magic'];
  const topicById = new Map((questionBank?.topics || []).map(topic => [topic.id, topic]));
  const preparedById = new Map(questionSets.sets.map(set => [set.id, set]));
  let questionSetup;
  try { questionSetup = JSON.parse(localStorage.getItem(setupKey)); } catch {}
  let rounds = questionSetup?.rounds ?? [];
  let finalForGame = finalClue;
  let board = [];
  let cards = [];

  function buildPreparedRounds(set, count, preferUnasked, backgroundOverride) {
    const history = questionHistory.read();
    return set.rounds.slice(0, count).map((source, index) => {
      const background = backgroundOverride || source.background || defaultBackgrounds[index];
      const topics = source.themeIds.map(id => {
        const topic = topicById.get(id);
        if (!topic) throw new Error('В наборе ' + set.name + ' отсутствует тема ' + id);
        return {
          id: topic.id, name: topic.name, description: topic.description, illustration: topic.illustration,
          questions: [100, 200, 300, 400, 500].map(value => {
            const candidates = topic.questions.filter(item => item.value === value);
            const unseen = preferUnasked ? candidates.filter(item => !history[item.id]?.length) : candidates;
            const pool = unseen.length ? unseen : candidates;
            return { ...(pool[Math.floor(Math.random() * pool.length)]), topicId: topic.id, topicName: topic.name, value };
          })
        };
      });
      return { id: 'round-' + (index + 1), number: index + 1, title: window.TriviaQuestionBank.roundTitle(background, index + 1), background, topics };
    });
  }

  function activateRounds(nextRounds) {
    rounds = nextRounds;
    cards = [];
    let id = 0;
    for (const round of rounds) {
      round.topics = round.topics.map(topic => ({
        ...topic,
        cover: { src: topic.illustration, alt: topic.name },
        cards: topic.questions.map(question => {
          const card = { ...question, id: id++, questionId: question.id, title: topic.name, price: question.value };
          cards.push(card);
          return card;
        })
      }));
    }
    const roundIndex = state.games.quiz.roundIndex || 0;
    board = rounds[roundIndex]?.topics || rounds[0]?.topics || [];
  }

  if (bankMode) {
    if (!rounds.length) {
      const firstSet = questionSets.sets[0];
      rounds = buildPreparedRounds(firstSet, 5, false, null);
      finalForGame = [firstSet.final.category, firstSet.final.question, firstSet.final.answer];
    } else {
      const savedSet = preparedById.get(questionSetup?.setId);
      if (savedSet?.final) finalForGame = [savedSet.final.category, savedSet.final.question, savedSet.final.answer];
      if (questionSetup?.setId === 'random' && questionSetup.final) finalForGame = questionSetup.final;
    }
  } else {
    let nextCardId = 0;
    board = quiz.map(([title, columnCards], index) => ({
      cover: media.topics?.[index],
      title,
      cards: columnCards.map(([question, answer, special], row) => ({
        id: nextCardId++, question, answer, special, price: (row + 1) * 100,
      }))
    }));
    cards = board.flatMap(column => column.cards.map(card => ({ ...card, title: column.title })));
  }
  const minPlayers = 2;
  const maxPlayers = 12;
  let settings = { questionSeconds: 20, answerSeconds: 10, estimateSeconds: 25, listSeconds: 35, finalSeconds: 30 };
  const clockText = seconds => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  const defaultName = index => 'Игрок ' + (index + 1);
  const fresh = count => ({ scores: Array(count).fill(0), played: [], final: false, history: [], roundIndex: 0 });
  const freshGames = count => ({ quiz: fresh(count), estimate: fresh(count), list: fresh(count) });
  let state = { mode: 'quiz', names: [defaultName(0), defaultName(1)], games: freshGames(minPlayers) };
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved?.games?.[saved.mode] && Array.isArray(saved.names)) state = saved;
  } catch {}

  const el = id => document.getElementById(id);
  const dialog = el('dialog');
  const body = el('body');
  let timerId;
  let countdown;
  let scene;
  let intro;
  let stopWatchingQuestion;
  const stage = window.quizStage;
  const room = window.quizRoom;
  const game = () => state.games[state.mode];
  const escapeText = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  document.title = packTitle;
  const title = el('title');
  if (titleHighlight && packTitle.endsWith(titleHighlight)) {
    title.append(packTitle.slice(0, -titleHighlight.length));
    const highlight = document.createElement('span');
    highlight.textContent = titleHighlight;
    title.append(highlight);
  } else {
    title.textContent = packTitle;
  }

  const name = index => state.names[index].trim() || defaultName(index);
  const player = index => escapeText(name(index));
  const playerIndices = () => state.names.map((_, index) => index);
  const save = () => { try { localStorage.setItem(key,JSON.stringify(state)); } catch {} };

  function effectiveRound(round) {
    if (!round || !bankMode) return round;
    try {
      const appearance = JSON.parse(localStorage.getItem('trivia-tavern:appearance'));
      const explicit = appearance && (Object.hasOwn(appearance, '_explicitBackground')
        ? Boolean(appearance._explicitBackground) : Object.hasOwn(appearance, 'background'));
      if (explicit) return {
        ...round, background: appearance.background,
        title: window.TriviaQuestionBank.roundTitle(appearance.background, round.number)
      };
    } catch {}
    return round;
  }

  function publish() {
    if (!stage) return;
    const current = game();
    const active = effectiveRound(rounds[current.roundIndex || 0]);
    stage.publish({
      title: packTitle, mode: state.mode, scene, intro, chooser: current.chooser, finished: current.final,
      scores: current.scores.map((score, index) => [name(index), score]),
      roundTitle: state.mode === 'quiz' ? (active?.title || undefined) : undefined,
      roundNumber: state.mode === 'quiz' ? (current.roundIndex || 0) + 1 : undefined,
      roundBackground: state.mode === 'quiz' ? active?.background : undefined,
      board: state.mode === 'quiz' ? board.map(column => ({
        title: column.title,
        cover: column.cover,
        prices: column.cards.map(card => current.played.includes(card.id) ? null : card.price)
      })) : null,
      progress: el('progress').textContent
    });
  }

  function present(label, question, image, notice = '') {
    scene = { label, question, image, notice };
    publish();
  }

  function render() {
    const current = game();
    document.querySelectorAll('[data-mode]').forEach(button => button.setAttribute('aria-pressed',button.dataset.mode === state.mode));
    el('scores').innerHTML = current.scores.map((score,index) => '<div class="player'+(state.mode === 'quiz' && index === current.chooser && !current.final ? ' choosing' : '')+'"><input aria-label="Имя игрока '+(index+1)+'" maxlength="28" value="'+escapeText(state.names[index])+'"><output>'+score+'</output></div>').join('');
    el('scores').querySelectorAll('input').forEach((input,index) => input.oninput = () => { state.names[index] = input.value; save(); publish(); });
    if (room) el('scores').querySelectorAll('input').forEach(input => { input.readOnly = true; });
    el('undo').disabled = !current.history.length;

    if (state.mode === 'quiz') {
      if (bankMode) board = rounds[current.roundIndex || 0]?.topics || rounds[0]?.topics || board;
      const activeRound = bankMode ? effectiveRound(rounds[current.roundIndex || 0]) : null;
      const activeCards = bankMode ? activeRound?.topics.flatMap(topic => topic.cards) || [] : cards;
      const playedInRound = activeCards.filter(card => current.played.includes(card.id)).length;
      el('game').innerHTML = (bankMode ? '<h2 class="round-title">' + escapeText(activeRound?.title || 'Раунд') + '</h2>' : '') + '<div class="board">' + board.map(({ title, cover, cards: columnCards }) =>
        '<div class="column"><div class="category">' +
        (cover ? '<img class="topic-cover" src="' + escapeText(cover.src) + '" alt="' + escapeText(cover.alt || '') + '">' : '') +
        escapeText(title) + '</div>' + columnCards.map(({ id, price }) => {
          const used = current.played.includes(id);
          return '<button class="tile" data-card="'+id+'" aria-label="'+escapeText(title)+', '+price+(used?' — сыграно':'')+'" '+(used||current.final?'disabled':'')+'>'+(used?'✓':price)+'</button>';
        }).join('')+'</div>'
      ).join('') + '</div><div class="footer"><p class="turn" id="turn"></p>' +
        (bankMode && playedInRound === 25 && (current.roundIndex || 0) < rounds.length - 1 ? '<button id="next-round">Следующий раунд</button>' : '') +
        '<button class="primary" id="final">'+(current.final?'Итоги':'Финал со ставками')+'</button></div>';
      el('turn').textContent = current.final ? 'Викторина завершена' : Number.isInteger(current.chooser)
        ? 'Тему выбирает ' + name(current.chooser) : 'Выберите тему и стоимость вопроса';
      const grid = el('game').querySelector('.board');
      grid.style.setProperty('--columns', board.length);
      grid.style.setProperty('--rows', Math.max(...board.map(column => column.cards.length)));
      el('game').querySelectorAll('[data-card]').forEach(button => button.onclick = () => openQuiz(Number(button.dataset.card)));
      el('final').onclick = current.final ? showResults : openFinal;
      if (bankMode && el('next-round')) el('next-round').onclick = async event => {
        event.currentTarget.disabled = true;
        current.roundIndex = (current.roundIndex || 0) + 1;
        board = rounds[current.roundIndex].topics;
        save();
        await showRoundIntro('round-transition');
        render();
      };
      el('progress').textContent = 'Раунд '+((current.roundIndex || 0)+1)+' из '+rounds.length+' · сыграно '+playedInRound+' из '+activeCards.length;
      publish();
      return;
    }
    const numeric = state.mode === 'estimate';
    const total = numeric ? estimates.length : lists.length;
    const index = current.played.length;
    el('game').innerHTML = '<div class="panel"><h2>'+(numeric?'Ближе к числу':'Всё по списку')+'</h2><p>'+(numeric?'Каждый игрок записывает свою оценку. Очко получает тот, кто ближе к правильному числу.':'Игроки самостоятельно записывают слова из списка ведущего. За каждое совпадение — очко.')+'</p><button class="primary" id="next">'+(index<total?'Открыть задание':'Итоги')+'</button></div>';
    el('next').onclick = index >= total ? showResults : numeric ? () => openEstimate(index) : () => openList(index);
    el('progress').textContent = 'Сыграно '+index+' из '+total;
    publish();
  }

  function openSettings() {
    if (!room || !settings) return;
    const fields = [
      ['minPlayers', 'Минимум игроков', 2, 32], ['maxPlayers', 'Максимум игроков', 2, 32],
      ['questionSeconds', 'Таймер вопроса, секунд', 1, 600], ['answerSeconds', 'Таймер ответа, секунд', 1, 600],
      ['estimateSeconds', 'Таймер «Ближе к делу», секунд', 1, 600], ['listSeconds', 'Таймер «Что в списке», секунд', 1, 600],
      ['finalSeconds', 'Таймер финала, секунд', 1, 600]
    ];
    open(heading('Настройки игры') + '<p>Значения действуют для этой игры. При следующем запуске загрузятся настройки из settings.json.</p>' +
      '<form id="game-settings" class="stake">' + fields.map(([key, label, min, max]) =>
        '<label>' + label + '<input name="' + key + '" type="number" required min="' + min + '" max="' + max + '" value="' + Number(settings[key]) + '"></label>'
      ).join('') + '<div class="row"><button type="button" id="cancel-settings">Отмена</button><button class="primary" id="save-settings">Сохранить</button></div><p id="settings-error" role="alert"></p></form>');
    el('cancel-settings').onclick = close;
    el('game-settings').onsubmit = async event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const next = Object.fromEntries(fields.map(([key]) => [key, Number(form.get(key))]));
      if (next.minPlayers > next.maxPlayers) {
        el('settings-error').textContent = 'Минимум игроков не может быть больше максимума.';
        return;
      }
      el('save-settings').disabled = true;
      if (await room.command('settings', { settings: next })) close();
      else {
        el('save-settings').disabled = false;
        el('settings-error').textContent = 'Настройки не сохранены. Проверьте значения и состояние игры.';
      }
    };
  }

  function openQuestionSetup() {
    const options = '<option value="random">Случайная генерация</option>' + questionSets.sets.map(set =>
      '<option value="' + escapeText(set.id) + '">' + escapeText(set.name) + '</option>').join('');
    open(heading('Настройка игры') +
      '<p>Выберите сценарий и число раундов. Финал добавляется всегда.</p>' +
      '<label>Набор вопросов <select id="question-set">' + options + '</select></label>' +
      '<label>Число раундов <select id="round-count">' + [1,2,3,4,5].map(n => '<option value="' + n + '">' + n + '</option>').join('') + '</select></label>' +
      '<label><input id="prefer-unasked" type="checkbox"> Сначала вопросы и темы, которые ещё не задавались</label>' +
      '<label>Фон всех раундов <select id="round-background"><option value="">Фон по умолчанию для каждого раунда</option>' +
      Object.entries(window.TriviaQuestionBank.DEFAULT_BACKGROUNDS).map(([id,label]) => '<option value="' + id + '">' + escapeText(label) + '</option>').join('') +
      '</select></label><div class="row"><button id="apply-setup" class="primary">Начать игру</button></div>');
    el('question-set').value = questionSetup?.setId || 'polnoch-complete';
    el('round-count').value = String(questionSetup?.roundCount || 5);
    el('prefer-unasked').checked = Boolean(questionSetup?.preferUnasked);
    el('round-background').value = questionSetup?.backgroundOverride || '';
    el('apply-setup').onclick = () => {
      const setId = el('question-set').value;
      const count = Number(el('round-count').value);
      const prefer = el('prefer-unasked').checked;
      const backgroundOverride = el('round-background').value || null;
      let nextRounds;
      if (setId === 'random') {
        const backgrounds = backgroundOverride ? Array(count).fill(backgroundOverride) : undefined;
        nextRounds = window.TriviaQuestionBank.generate(questionBank, count, {
          history: questionHistory.read(), preferUnasked: prefer, backgrounds
        });
        finalForGame = finalClue;
      } else {
        const set = preparedById.get(setId);
        if (!set || set.rounds.length < count) { alert('В наборе недостаточно раундов.'); return; }
        nextRounds = buildPreparedRounds(set, count, prefer, backgroundOverride);
        finalForGame = [set.final.category, set.final.question, set.final.answer];
      }
      questionSetup = { setId, roundCount: count, preferUnasked: prefer, backgroundOverride, rounds: nextRounds, final: finalForGame };
      try { localStorage.setItem(setupKey, JSON.stringify(questionSetup)); } catch {}
      state.games.quiz = fresh(state.names.length);
      activateRounds(nextRounds);
      save();
      close();
      render();
    };
  }

  function open(content) {
    stopTimer();
    dialog.oncancel = null;
    body.innerHTML = content;
    if (!dialog.open) dialog.showModal();
    body.querySelector('h2')?.focus();
  }

  function close() {
    clearRoomQuestion();
    stopTimer();
    scene = undefined;
    dialog.close();
    publish();
  }
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    clearRoomQuestion();
    stopTimer();
    scene = undefined;
    publish();
  });

  function clearRoomQuestion() {
    if (!stopWatchingQuestion) return;
    stopWatchingQuestion();
    stopWatchingQuestion = undefined;
    room.command('clear');
  }

  function heading(text) {
    return '<h2 id="dialog-title" tabindex="-1">'+text+'</h2>';
  }
  function stopTimer() {
    clearInterval(timerId);
    countdown = undefined;
  }

  function startTimer(seconds, onExpire = () => {}) {
    const clock = el('clock');
    let remaining = seconds * 1000;
    let deadline = Date.now() + remaining;
    let previous;
    const left = () => Math.max(0, deadline === null ? remaining : deadline - Date.now());
    function tick() {
      const value = Math.ceil(left() / 1000);
      if (value === previous) return;
      previous = value;
      clock.textContent = clockText(value);
      clock.classList.toggle('expired', value === 0);
      clock.style.setProperty('--time-left', value / seconds);
      if (!value) {
        clearInterval(timerId);
        onExpire();
      }
      if (scene) {
        scene.clock = clock.textContent;
        scene.ratio = value / seconds;
        publish();
      }
    }
    countdown = {
      left,
      pause() {
        remaining = left();
        deadline = null;
        clearInterval(timerId);
      },
      resume() {
        if (!remaining) return;
        deadline = Date.now() + remaining;
        timerId = setInterval(tick, 100);
        tick();
      }
    };
    timerId = setInterval(tick, 100);
    tick();
  }

  function openJudgments() {
    stopTimer();
    el('reveal').hidden = true;
    el('clock').hidden = true;
    el('answer').hidden = false;
    scene.clock = undefined;
    scene.ratio = undefined;
    publish();
  }

  function timerMarkup() {
    return '<strong id="clock" class="timer" role="timer"></strong>';
  }
  function commit(deltas,id,final=false,winner) {
    const current = game();
    current.history.push({scores:[...current.scores],played:[...current.played],final:current.final,chooser:current.chooser ?? null});
    current.scores = current.scores.map((score,index) => score+deltas[index]);
    if (final) current.final = true;
    else current.played.push(id);
    if (winner !== undefined) current.chooser = winner;
    save();
    close();
    render();
  }
  function actions(label) {
    return '<div class="row"><button class="primary" id="commit">'+label+'</button><button id="close">Назад</button></div>';
  }

  function openPlayers() {
    const count = state.names.length;
    open(heading('Игроки') + '<p>Каждый играет за себя. Имена можно менять прямо на табло.</p>' +
      '<form id="player-setup" class="stake"><label>Количество игроков <input name="count" type="number" required ' +
      'min="' + minPlayers + '" max="' + maxPlayers + '" value="' + count + '"></label>' +
      '<div class="row"><button class="primary">Сохранить</button><button id="close" type="button">Назад</button></div></form>');
    el('close').onclick = close;
    el('player-setup').onsubmit = event => {
      event.preventDefault();
      const newCount = Number(new FormData(event.currentTarget).get('count'));
      if (!Number.isInteger(newCount) || newCount < minPlayers || newCount > maxPlayers) return;
      if (count !== newCount) {
        const inProgress = Object.values(state.games).some(mode => mode.played.length || mode.final);
        if (inProgress && !confirm('Изменение числа игроков начнёт новую партию во всех режимах. Продолжить?')) return;
        state.names = Array.from({ length: newCount }, (_, index) => state.names[index] ?? defaultName(index));
        state.games = freshGames(newCount);
        save();
        render();
      }
      close();
    };
  }

  function choosePlayer(label, prompt, candidates, onSelect) {
    open(heading(label) + '<p>' + prompt + '</p><div class="row">' +
      candidates.map(index => '<button data-player="' + index + '">' + player(index) + '</button>').join('') +
      '<button id="close">Назад</button></div>');
    body.querySelectorAll('[data-player]').forEach(button => {
      button.onclick = () => onSelect(Number(button.dataset.player));
    });
    el('close').onclick = close;
  }

  async function openQuiz(id) {
    const quiz = state.games.quiz;
    if (stage && quiz.introShownRound !== (quiz.roundIndex || 0)) {
      await showRoundIntro();
    }
    const card = cards[id];
    stage?.play('quiz');
    if (card.special?.type === 'cat') {
      const label = 'Кот в мешке · ' + card.price;
      const pass = opener => {
        const flow = window.TriviaTurnRules.catInBagChoices(playerIndices(), opener);
        if (flow.stage === 'unavailable') return;
        if (flow.candidates.length === 1) openRegular(card, flow.candidates[0]);
        else choosePlayer(label, 'Кому ' + player(opener) + ' передаёт вопрос?', flow.candidates, recipient => openRegular(card, recipient));
      };
      const flow = window.TriviaTurnRules.catInBagChoices(playerIndices(), game().chooser);
      if (flow.stage === 'unavailable') return;
      if (flow.stage === 'recipient') {
        if (flow.candidates.length === 1) openRegular(card, flow.candidates[0]);
        else choosePlayer(label, 'Кому ' + player(game().chooser) + ' передаёт вопрос?', flow.candidates, recipient => openRegular(card, recipient));
      } else {
        choosePlayer(label, 'Кто открыл плитку?', flow.candidates, pass);
      }
      return;
    }
    if (card.special?.type === 'auction') {
      openAuction(card);
      return;
    }
    openRegular(card);
  }

  function openRegular(card, recipient = null) {
    const prefix = recipient === null ? '' : 'Кот в мешке · ';
    const label = prefix + (card.special?.topic ?? card.title) + ' · ' + card.price;
    adjudicate(card, label, recipient === null ? playerIndices() : [recipient], card.price);
  }

  function adjudicate(card, label, eligible, points, miss = 0, sharedQuestionId = null, roomQuestionStarted = false, stakeAmounts = null) {
    const image = card.image || media.quiz?.[card.id];
    try { questionHistory.markAsked(card.questionId || String(card.id)); } catch {}
    const attempted = new Set();
    let selected = null;
    let winner;
    let done = false;
    let mainExpired = false;
    const deltas = state.names.map(() => 0);
    open(heading(escapeText(label)) + questionMarkup(card.question, image) + answerMarkup(card.answer, image) +
      '<p id="response-clock" class="timer" hidden></p>' +
      '<div class="attempts"><p id="who-answers" aria-live="polite"></p><div class="row" id="responders">' +
      eligible.map(index => '<button data-respond="' + index + '">' + player(index) + '</button>').join('') +
      '</div><div class="row" id="judgment" hidden><button id="correct" class="primary">Верно</button>' +
      '<button id="incorrect">Неверно</button></div></div>' +
      '<div class="row"><button id="no-answer" hidden>На вопрос не ответили</button><button id="leave-question">Назад</button></div>' +
      '<button id="commit" class="primary" hidden>К игровому полю</button>');
    present(label, card.question, image);
    const activeScene = scene;
    const noAnswer = el('no-answer');
    const questionId = room ? (sharedQuestionId ?? Date.now().toString(36) + Math.random().toString(36).slice(2)) : undefined;
    scene.questionId = questionId;
    const responders = [...body.querySelectorAll('[data-respond]')];
    function status(message) {
      el('who-answers').textContent = message;
      scene.notice = message;
      publish();
    }
    function refresh() {
      for (const button of responders) {
        const index = Number(button.dataset.respond);
        button.disabled = selected !== null || attempted.has(index);
        button.classList.toggle('missed', attempted.has(index));
      }
      el('judgment').hidden = selected === null;
      noAnswer.hidden = !mainExpired || selected !== null;
    }
    function finish() {
      done = true;
      try { questionHistory.record(card.questionId || String(card.id), Number.isInteger(winner) ? 'correct' : 'unanswered'); } catch {}
      el('responders').hidden = true;
      el('judgment').hidden = true;
      el('response-clock').hidden = true;
      el('leave-question').hidden = true;
      noAnswer.hidden = true;
      stopTimer();
      el('clock').hidden = true;
      scene.clock = undefined;
      scene.ratio = undefined;
      publish();
      const commitButton = el('commit');
      commitButton.hidden = false;
      commitButton.focus();
    }
    function giveTurn(index) {
      selected = index;
      countdown?.pause();
      if (countdown && !countdown.left()) mainExpired = true;
      status('Отвечает ' + name(selected));
      refresh();
      el('correct').focus();
    }
    for (const button of responders) {
      button.onclick = () => {
        if (button.disabled) return;
        giveTurn(Number(button.dataset.respond));
      };
    }
    function correctAnswer() {
      if (selected === null || done) return;
      winner = selected;
      deltas[winner] = stakeAmounts ? stakeAmounts[winner] : points;
      status(name(winner) + ' · верно. Следующую тему выбирает ' + name(winner));
      finish();
    }
    function incorrectAnswer() {
      if (selected === null || done) return;
      const previous = selected;
      attempted.add(previous);
      if (stakeAmounts && auctionRules.deductOnMiss) deltas[previous] = -stakeAmounts[previous];
      selected = null;
      if (attempted.size === eligible.length) {
        if (!stakeAmounts) deltas[previous] = -miss;
        status(name(previous) + ' · неверно');
        finish();
        return;
      }
      status(name(previous) + ' · неверно. Кто отвечает дальше?');
      countdown?.resume();
      refresh();
      responders.find(button => !button.disabled)?.focus();
    }
    async function judge(correct) {
      if (selected === null || done) return;
      if (room) {
        const accepted = await room.command('judge', { id: questionId, player: selected, correct });
        if (accepted && correct && scene?.questionId === questionId) correctAnswer();
        return;
      }
      if (correct) correctAnswer();
      else incorrectAnswer();
    }
    el('correct').onclick = () => judge(true);
    el('incorrect').onclick = () => judge(false);
    noAnswer.onclick = async () => {
      if (!mainExpired || selected !== null || done) return;
      if (room && !await room.command('skip', { id: questionId })) return;
      if (scene !== activeScene) return;
      if (stakeAmounts && auctionRules.deductOnMiss) {
        for (const index of eligible) if (!attempted.has(index)) deltas[index] = -stakeAmounts[index];
      } else if (!stakeAmounts) deltas[eligible[0]] = -miss;
      status('Без верного ответа');
      finish();
    };
    el('leave-question').onclick = close;
    el('commit').onclick = () => commit(deltas, card.id, false, winner);
    status(eligible.length === 1 ? 'Право ответа у ' + name(eligible[0]) : 'Кто готов ответить?');
    if (!room) {
      startTimer(settings.questionSeconds, () => {
        mainExpired = true;
        refresh();
        status('Время вышло. Ещё можно ответить.');
      });
      return;
    }

    el('responders').hidden = true;
    let shared;
    let offset = 0;
    let lastProcessedMiss;
    const responseClock = el('response-clock');
    const mainClock = el('clock');
    function paint(clock, seconds, limit) {
      clock.textContent = clockText(seconds);
      clock.classList.toggle('expired', seconds === 0);
      clock.style.setProperty('--time-left', seconds / limit);
    }
    function paintClocks() {
      if (!shared || done) return;
      const now = Date.now() + offset;
      const takingTurn = shared.active !== null;
      const left = Math.max(0, Math.ceil((takingTurn ? shared.remaining : shared.deadline - now) / 1000));
      paint(mainClock, left, settings.questionSeconds);
      mainExpired = !shared.closed && !left;
      noAnswer.hidden = !mainExpired || takingTurn;
      const expiredNotice = 'Время вышло. Ещё можно ответить.';
      if (!takingTurn && mainExpired && el('who-answers').textContent !== expiredNotice) status(expiredNotice);
      responseClock.hidden = !takingTurn;
      if (takingTurn) {
        const answerLeft = Math.max(0, Math.ceil((shared.answerDeadline - now) / 1000));
        paint(responseClock, answerLeft, settings.answerSeconds);
        const message = 'Время ответа вышло. Оцените ответ игрока ' + name(shared.active);
        if (!answerLeft && el('who-answers').textContent !== message) status(message);
      }
    }
    const unsubscribe = room.subscribe(view => {
      if (view.question?.id !== questionId || done) return;
      shared = view.question;
      offset = view.now - Date.now();
      if (view.lastMiss && view.lastMiss.id !== lastProcessedMiss && selected === view.lastMiss.id) {
        lastProcessedMiss = view.lastMiss.id;
        incorrectAnswer();
      }
      if (shared.active !== null && shared.active !== selected) giveTurn(shared.active);
      paintClocks();
    });
    const interval = setInterval(paintClocks, 100);
    stopWatchingQuestion = () => { unsubscribe(); clearInterval(interval); };
    if (!roomQuestionStarted) {
      room.command('question', { id: questionId, eligible }).then(opened => {
        if (!opened && scene?.questionId === questionId) close();
      });
    }
  }

  function questionMarkup(question, image) {
    return timerMarkup() + '<div class="clue' + (image ? ' with-photo' : '') + '"><div class="question">' +
      escapeText(question) + '</div>' +
      (image ? '<img class="clue-photo" src="' + escapeText(image.src) + '" alt="' + escapeText(image.alt) + '">' : '') + '</div>';
  }

  function answerMarkup(answer, questionImage) {
    const image = stage?.showAnswerImages && questionImage && media.answers?.[questionImage.src];
    return '<section class="host-answer"><h3>Правильный ответ</h3><div class="answer">' + escapeText(answer) + '</div>' +
      (image ? '<img class="host-answer-photo" src="' + escapeText(image.src) + '" alt="' + escapeText(image.alt) + '">' : '') +
      '</section>';
  }

  function collectStakes(label, prompt, rules, onSubmit) {
    const maxima = game().scores.map(score => Math.min(Math.max(score, 0), rules.maxStake ?? Infinity));
    const consequence = rules.deductOnMiss
      ? 'За ошибку или пропуск ставка списывается.'
      : 'За ошибку или пропуск начисляется 0.';
    open(heading(label) + '<p>' + prompt + '</p><p>' + consequence + '</p><form id="stakes" class="stake">' +
      maxima.map((max, index) => '<label>' + player(index) + ' (0–' + max + ') <input aria-label="Ставка игрока ' +
        (index + 1) + '" name="stake' + index + '" type="number" required value="0" min="0" max="' + max + '" step="1"></label>').join('') +
      '<p id="stake-note" role="status"></p><div class="row"><button class="primary">Открыть вопрос</button>' +
      '<button id="close" type="button">Назад</button></div></form>');
    el('close').onclick = close;
    el('stakes').onsubmit = event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const stakes = maxima.map((_, index) => Number(data.get('stake' + index)));
      if (stakes.some((stake, index) => !Number.isInteger(stake) || stake < 0 || stake > maxima[index])) return;
      onSubmit(stakes);
    };
  }

  function openAuction(card) {
    const label = 'Аукцион · ' + (card.special.topic ?? card.title);
    if (!room) {
      collectStakes(escapeText(label), 'Игроки записывают ставки тайно. Ноль означает пас. Отвечает игрок с наибольшей ставкой.', auctionRules, stakes => {
        if (stakes.every(stake => stake === 0)) {
          adjudicate(card, label, [], 0);
          return;
        }
        const order = playerIndices().filter(index => stakes[index] > 0)
          .sort((a, b) => stakes[b] - stakes[a] || a - b);
        const stake = stakes[order[0]];
        adjudicate(card, label, order, stake, auctionRules.deductOnMiss ? stake : 0, null, false, stakes);
      });
      return;
    }

    const questionId = Date.now().toString(36) + Math.random().toString(36).slice(2);
    const maxStakes = game().scores.map(score =>
      Math.min(Math.max(score, 0), auctionRules.maxStake ?? Infinity));
    open(heading(escapeText(label)) +
      '<p>Введите ставку на своём устройстве. Ноль означает пас.</p>' +
      '<ul id="bid-readiness" aria-live="polite"></ul>' +
      '<div class="row"><button id="open-auction" class="primary" disabled>Открыть вопрос</button>' +
      '<button id="close">Назад</button></div>');
    const activeScene = scene;
    scene = { label, question: 'Игроки делают ставки на своих устройствах', notice: 'Ведущий ожидает ставки' };
    publish();
    let shared;
    const renderReadiness = question => {
      if (!question?.auction) return;
      shared = question;
      el('bid-readiness').innerHTML = state.names.map((_, index) =>
        '<li>' + player(index) + ': ' + (question.auction.submitted[index] ? 'ставка введена' : 'ожидаем ставку') +
        (question.auction.stakes ? ' · ' + question.auction.stakes[index] + ' очков' : '') + '</li>').join('');
      el('open-auction').disabled = !question.auction.bidding;
    };
    const unsubscribe = room.subscribe(view => {
      if (view.question?.id === questionId) renderReadiness(view.question);
    });
    stopWatchingQuestion = unsubscribe;
    el('close').onclick = close;
    room.command('question', { id: questionId, eligible: playerIndices(), auction: true, maxStakes })
      .then(opened => {
        if (!opened && scene?.label === label && scene.question === 'Игроки делают ставки на своих устройствах') close();
      });

    el('open-auction').onclick = async () => {
      if (!shared?.auction?.bidding) return;
      el('open-auction').disabled = true;
      if (!await room.command('auction-close', { id: questionId })) {
        el('open-auction').disabled = false;
        return;
      }
      const finalQuestion = await new Promise(resolve => {
        const stop = room.subscribe(view => {
          if (view.question?.id === questionId && !view.question.auction?.bidding) {
            stop();
            resolve(view.question);
          }
        });
      });
      unsubscribe();
      stopWatchingQuestion = null;
      const order = finalQuestion.eligible;
      const stakes = finalQuestion.auction.stakes;
      if (!order.length) {
        const image = media.quiz?.[card.id];
        const deltas = state.names.map(() => 0);
        scene = { label, question: card.question, image, notice: 'Никто не сделал положительную ставку' };
        open(heading(escapeText(label)) + questionMarkup(card.question, image) + answerMarkup(card.answer, image) +
          '<p>Никто не сделал положительную ставку. Право ответа не назначено.</p>' +
          '<button id="commit" class="primary">К игровому полю</button>');
        publish();
        el('commit').onclick = () => commit(deltas, card.id, false, undefined);
        return;
      }
      const firstStake = stakes[order[0]];
      adjudicate(card, label, order, firstStake,
        auctionRules.deductOnMiss ? firstStake : 0, questionId, true, stakes);
    };
  }

  function openFinal() {
    const clue = finalForGame;
    const label = 'Финал · ' + escapeText(clue[0]);
    collectStakes(label, 'Игроки записывают ставки тайно. Соберите их, внесите в поля и откройте вопрос.', finalRules, stakes => {
      stage?.play('final');
      openStakeQuestion(label, clue[1], clue[2], stakes);
    });
  }

  function openStakeQuestion(label, question, answer, stakes) {
    open(heading(label) + '<p>Каждый игрок записывает свой ответ до сигнала.</p>' + questionMarkup(question, media.final) +
      answerMarkup(answer, media.final) + '<button id="reveal">Оценить ответы</button><div id="answer" hidden>' +
      '<fieldset class="final-judgments"><legend>Оцените ответ каждого игрока</legend>' +
      playerIndices().map(index => '<div class="row"><strong>' + player(index) + ' (' + stakes[index] + ')</strong>' +
        '<label><input type="radio" name="final-' + index + '" value="right"> Верно</label>' +
        '<label><input type="radio" name="final-' + index + '" value="wrong"> Неверно / пас</label></div>').join('') +
      '</fieldset><button class="primary" id="commit" disabled>Подвести итоги</button></div>');
    dialog.oncancel = event => event.preventDefault();
    present('Финал · ' + finalClue[0], question, media.final, 'Запишите ответ');
    startTimer(settings.finalSeconds);
    el('reveal').onclick = openJudgments;
    el('answer').onchange = () => {
      el('commit').disabled = body.querySelectorAll('input:checked').length !== stakes.length;
    };
    el('commit').onclick = () => {
      if (el('commit').disabled) return;
      const deltas = stakes.map((stake, index) =>
        body.querySelector('[name="final-' + index + '"]:checked').value === 'right' ? stake : finalRules.deductOnMiss ? -stake : 0);
      commit(deltas, null, true);
      showResults();
    };
  }

  function openEstimate(index) {
    const [clue,answer,explanation] = estimates[index];
    const image = media.estimate?.[index];
    stage?.play('estimate');
    const solution = answer.toLocaleString('ru-RU') + ' · ' + explanation;
    open(heading('Ближе к числу')+questionMarkup(clue,image)+answerMarkup(solution,image)+'<p>Введите по одному числу от каждого игрока.</p><form id="guesses" class="stake">'+
      playerIndices().map(index => '<label>'+player(index)+' <input aria-label="Ответ игрока '+(index+1)+'" name="guess'+index+'" type="number" required min="0" max="999999999" step="1"></label>').join('')+
      '<div class="row"><button class="primary">Сравнить ответы</button><button id="close" type="button">Назад</button></div></form>');
    el('close').onclick = close;
    present('Ближе к числу', clue, image, 'Запишите число');
    startTimer(settings.estimateSeconds);
    el('guesses').onsubmit = event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const distances = playerIndices().map(index => Math.abs(Number(data.get('guess'+index))-answer));
      const points = distances.map(distance => Number(distance===Math.min(...distances)));
      open(heading('Ближе к числу')+'<div class="question">'+answer.toLocaleString('ru-RU')+'</div><div class="answer">'+escapeText(explanation)+'</div><p>'+points.map((point,index) => player(index)+' · +'+point+' (разница '+distances[index].toLocaleString('ru-RU')+')').join(' / ')+'</p>'+actions('Записать результат'));
      present('Ближе к числу', clue, image);
      el('commit').onclick = () => commit(points,index);
      el('close').onclick = close;
    };
  }

  function openList(index) {
    const [clue,words] = lists[index];
    const image = media.list?.[index];
    stage?.play('list');
    open(heading('Всё по списку')+questionMarkup(clue,image)+answerMarkup(words.join(' · '),image)+'<p>Запишите до шести вариантов. После сигнала сдайте листки ведущему.</p><button id="reveal">Оценить ответы</button>'+
      '<div id="answer" hidden>'+playerIndices().map(index => '<section><p class="tag">'+player(index)+'</p><div class="checklist">'+words.map(word => '<label><input type="checkbox" data-player="'+index+'"> '+escapeText(word)+'</label>').join('')+'</div></section>').join('')+actions('Записать результат')+'</div>');
    present('Всё по списку', clue, image, 'Запишите до шести вариантов');
    startTimer(settings.listSeconds);
    el('reveal').onclick = openJudgments;
    el('commit').onclick = () => commit(playerIndices().map(index => body.querySelectorAll('[data-player="'+index+'"]:checked').length),index);
    el('close').onclick = close;
  }

  function showResults() {
    const scores = game().scores;
    const ranking = playerIndices().sort((a, b) => scores[b] - scores[a]);
    const leaders = ranking.filter(index => scores[index] === scores[ranking[0]]).map(player);
    const result = leaders.length === 1 ? 'Победа — ' + leaders[0] : 'Ничья — ' + leaders.join(', ');
    open(heading(result) + '<div class="answer">' +
      ranking.map(index => player(index) + ' · ' + scores[index]).join('<br>') + '</div><button id="close">Закрыть</button>');
    present('Итоги', (leaders.length === 1 ? 'Победа — ' : 'Ничья — ') +
      ranking.filter(index => scores[index] === scores[ranking[0]]).map(name).join(', '));
    el('close').onclick = close;
  }

  function showIntro(roundIndex, music = 'intro') {
    const slideMs = bankMode ? 2200 : 3500;
    const round = bankMode ? effectiveRound(rounds[roundIndex]) : null;
    const topics = round
      ? round.topics.map(topic => ({
          title: round.title + ' · ' + topic.name,
          cover: { src: topic.illustration, alt: topic.name }
        }))
      : board.map(({ title, cover }) => ({ title, cover }));
    if (!topics.length) return;

    intro = { startedAt: Date.now(), slideMs, topics };
    stage.play(music);
    publish();
    open(heading('Темы викторины') + '<div id="intro-preview"></div>');
    dialog.oncancel = event => event.preventDefault();
    const preview = el('intro-preview');
    const showSlide = () => stage.renderIntro(preview, intro);
    showSlide();

    return new Promise(resolve => {
      const slides = setInterval(showSlide, 150);
      setTimeout(() => {
        clearInterval(slides);
        dialog.oncancel = null;
        dialog.close();
        resolve();
      }, slideMs * topics.length);
    });
  }

  async function showRoundIntro(music) {
    if (!stage) return;
    const quiz = state.games.quiz;
    const roundIndex = quiz.roundIndex || 0;
    await showIntro(roundIndex, music);
    quiz.introShownRound = roundIndex;
    save();
    finishIntro();
  }

  function finishIntro() {
    intro = undefined;
    stage.play(state.mode);
  }

  el('players').onclick = openPlayers;
  if (el('configure-settings')) el('configure-settings').onclick = openSettings;
  if (el('configure-game')) el('configure-game').onclick = () => {
    if (state.games.quiz.played.length && !confirm('Начать заново с другими вопросами? Текущий счёт раунда сбросится.')) return;
    openQuestionSetup();
  };
  el('rules').onclick = () => {
    open(heading('Как играть')+'<ul class="rules">'+
      '<li>' + (room ? 'Игроки подключаются по QR-коду и подтверждают готовность.' : 'Задайте число игроков и впишите имена на табло.') + ' Каждый играет за себя.</li>'+
      '<li><b>Викторина.</b> ' + (room ? 'Первый нажавший на телефоне запускает таймер ответа.' : 'Ведущий выбирает игрока, который первым подал сигнал.') + ' Ведущий отмечает «Верно» или «Неверно».' + (room ? ' Кнопки доступны и после истечения таймера ответа.' : '') + ' Пока игрок отвечает, основной таймер стоит. После «Неверно» остальные могут ответить, даже когда таймер дошёл до нуля. Если желающих больше нет, нажмите «На вопрос не ответили», затем «К игровому полю». Верный ответ приносит стоимость плитки и право выбрать следующую тему.</li>'+
      '<li><b>Кот в мешке.</b> Открывший плитку передаёт вопрос любому другому игроку. Только выбранный игрок может ответить и заработать цену плитки.</li>'+
      '<li><b>Аукцион.</b> Игроки делают тайные ставки до открытия вопроса. Игроки с положительными ставками отвечают по убыванию ставки. При равенстве первым отвечает игрок с меньшим номером. После ошибки отвечает следующий в очереди. Если все пасуют, право ответа никому не назначается.</li>'+
      '<li><b>Финал.</b> Откройте его в любой момент. Все игроки тайно записывают свои ставки, затем письменно отвечают на вопрос.</li>'+
      '<li><b>Ставки.</b> Ставка ограничена текущим счётом и лимитом режима. За верный ответ прибавляется ставка. За ошибку или пропуск ставка списывается только там, где это включено в настройках набора.</li>'+
      '<li><b>Ближе к числу.</b> Игроки пишут по одному целому неотрицательному числу. Очко получают все, чьи ответы одинаково близки к правильному числу и ближе остальных.</li>'+
      '<li><b>Всё по списку.</b> Игроки записывают до шести слов за 35 секунд. Ведущий открывает список и отмечает совпадения, включая однозначные синонимы. Повторы считаются один раз.</li>'+
      '<li>В каждой игре свой счёт. Таймер запускается при появлении вопроса. «Отменить ход» возвращает последний завершённый вопрос или финал.</li>'+
      '</ul><button id="close">К игре</button>');
    el('close').onclick = close;
  };
  el('undo').onclick = () => {
    const current = game();
    const previous = current.history.pop();
    if (previous) Object.assign(current, { chooser: null, ...previous });
    save();
    render();
  };
  el('reset').onclick = async () => {
    if (!confirm('Сбросить счёт и задания выбранной игры?')) return;
    state.games[state.mode] = fresh(state.names.length);
    save();
    if (state.mode === 'quiz') await showRoundIntro();
    render();
  };
  document.querySelectorAll('[data-mode]').forEach(button => button.onclick = () => {
    state.mode = button.dataset.mode;
    stage?.play(state.mode);
    save();
    render();
  });
  stage?.connect(() => state.mode);
  if (room) {
    el('players').hidden = true;
    el('lobby').hidden = false;
    el('host-game').hidden = true;
    const start = el('start-game');
    let loaded = false;
    let starting = false;
    let canStart = false;
    start.onclick = async () => {
      starting = true;
      start.disabled = true;
      if (stage) await showIntro(0);
      if (loaded) return;
      if (await room.command('start')) return;
      starting = false;
      start.disabled = !canStart;
      if (intro) finishIntro();
      publish();
    };
    room.subscribe(view => {
      settings = view.settings;
      el('configure-settings').hidden = Boolean(view.started);
      if (!view.started) {
        const ready = view.players.filter(player => player.ready).length;
        el('lobby-status').textContent = 'Готовы ' + ready + ' из ' + view.players.length + ' · игроков от ' + settings.minPlayers + ' до ' + settings.maxPlayers;
        el('lobby-players').replaceChildren(...view.players.map(player => {
          const item = document.createElement('li');
          item.textContent = player.name + (player.ready ? ' · готов' : ' · ждём');
          return item;
        }));
        canStart = ready >= settings.minPlayers && ready === view.players.length;
        start.disabled = starting || !canStart;
        return;
      }
      if (loaded) return;
      loaded = true;
      const names = view.players.map(player => player.name);
      if (state.roomId !== view.roomId) {
        state = { roomId: view.roomId, mode: 'quiz', names, games: freshGames(names.length) };
      }
      if (intro) {
        state.games.quiz.introShownRound = 0;
        finishIntro();
      }
      room.command('clear');
      el('lobby').hidden = true;
      el('host-game').hidden = false;
      save();
      render();
    });
  } else if (stage) {
    const introButton = document.createElement('button');
    introButton.textContent = 'Показать темы';
    introButton.setAttribute('aria-haspopup', 'dialog');
    el('audience-window').after(introButton);
    introButton.onclick = async () => {
      await showRoundIntro();
      publish();
    };
  }
  if (document.fullscreenEnabled && document.documentElement.requestFullscreen) {
    el('fullscreen').hidden = false;
    el('fullscreen').onclick = async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
      } catch { alert('Полноэкранный режим недоступен в этом окне.'); }
    };
    document.addEventListener('fullscreenchange',() => {
      el('fullscreen').textContent = document.fullscreenElement ? 'Выйти из полного экрана' : 'На весь экран';
    });
  }
  if (bankMode) activateRounds(rounds);
  window.addEventListener('trivia-appearance-change', render);
  render();
  if (bankMode && !questionSetup) openQuestionSetup();
}

