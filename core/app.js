'use strict';

{
  const { id: packId, revision, title: packTitle, titleHighlight, quiz, finalClue, media = {}, scoring = {} } = gameContent;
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
  const availableSets = bankMode ? window.TriviaQuestionBank.sortedSets(questionSets.sets) : [];
  const preparedById = new Map(availableSets.map(set => [set.id, set]));
  const defaultSet = preparedById.get('polnoch-complete') || availableSets.find(set => window.TriviaQuestionBank.isPlayableSet(set));
  let questionSetup;
  try { questionSetup = JSON.parse(localStorage.getItem(setupKey)); } catch {}
  // A saved grid is a snapshot, not a new source of truth. Matching topic IDs
  // alone cannot detect edited questions, changed prices, media or finals.
  const storedSet = preparedById.get(questionSetup?.setId);
  const invalidSetup = bankMode && Boolean(questionSetup) && !matchesSavedSetup(questionSetup, storedSet);

  function matchesSavedSetup(saved, set) {
    if (!window.TriviaQuestionBank.isPlayableSet(set) || saved.preferUnasked === true ||
        !(saved.backgroundOverride == null || defaultBackgrounds.includes(saved.backgroundOverride))) return false;
    return JSON.stringify(saved.rounds) === JSON.stringify(buildPreparedRounds(set, saved.backgroundOverride)) &&
      JSON.stringify(saved.final) === JSON.stringify(finalTuple(set));
  }
  if (invalidSetup) {
    questionSetup = undefined;
    try { localStorage.removeItem(setupKey); } catch {}
  }
  // Reconstruct from the current canonical data even when progress is compatible.
  let rounds = bankMode && questionSetup ? buildPreparedRounds(storedSet, questionSetup.backgroundOverride) : [];
  let finalForGame = finalClue;
  function finalTuple(set) {
    const image = set.final.image ? { ...set.final.image, src: '../../question-bank/' + set.final.image.src } : undefined;
    const answerImage = set.final.answerImage ? { ...set.final.answerImage, src: '../../question-bank/' + set.final.answerImage.src } : undefined;
    return [set.final.category, set.final.question, set.final.answer, ...(answerImage ? [image ?? null, answerImage] : image ? [image] : [])];
  }
  function selectFinal(set) { finalForGame = finalTuple(set); }
  let board = [];
  let cards = [];

  function buildPreparedRounds(set, backgroundOverride) {
    return set.rounds.map((source, index) => {
      const background = backgroundOverride || source.background || defaultBackgrounds[index];
      const topics = source.themeIds.map(id => {
        const topic = topicById.get(id);
        if (!topic) throw new Error('В наборе ' + set.name + ' отсутствует тема ' + id);
        return {
          id: topic.id, name: topic.name, description: topic.description, illustration: topic.illustration,
          questions: [100, 200, 300, 400, 500].map(value => {
            const selected = topic.questions.find(item => item.value === value);
            return { ...selected, topicId: topic.id, topicName: topic.name, value };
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
    for (const [roundIndex, round] of rounds.entries()) {
      const hasAuction = round.topics.some(topic => topic.questions.some(question => question.special?.type === 'auction'));
      const preferredTopic = roundIndex % round.topics.length;
      const orderedTopics = [...round.topics.keys()].map(index => (preferredTopic + index) % round.topics.length);
      const auctionTopic = hasAuction ? -1 : orderedTopics.find(index =>
        round.topics[index].questions.some(question => question.value === 500 && !question.special));
      round.topics = round.topics.map((topic, topicIndex) => ({
        ...topic,
        title: topic.name,
        cover: { src: topic.illustration, alt: topic.name },
        cards: topic.questions.map(question => {
          const card = { ...question, id: id++, questionId: question.id, title: topic.name, price: question.value };
          if (question.image?.src && (question.presentation === 'image' || /^media\/questions\/[a-z0-9_-]+\.(?:jpg|jpeg|png|webp|svg)$/.test(question.image.src))) {
            card.image = { ...question.image, src: '../../question-bank/' + question.image.src };
          }
          if (question.answerImage?.src) {
            card.answerImage = { ...question.answerImage, src: '../../question-bank/' + question.answerImage.src };
          }
          if (topicIndex === auctionTopic && card.price === 500 && !card.special) {
            card.special = { type: 'auction' };
          }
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
      rounds = buildPreparedRounds(defaultSet, null);
      selectFinal(defaultSet);
    } else {
      const savedSet = preparedById.get(questionSetup?.setId);
      if (savedSet?.final) selectFinal(savedSet);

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
  let settings = { questionSeconds: 20, answerSeconds: 10, finalSeconds: 30 };
  const clockText = seconds => settings.manualTimers ? "∞" : Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  const defaultName = index => 'Игрок ' + (index + 1);
  const fresh = count => ({ scores: Array(count).fill(0), played: [], final: false, history: [], roundIndex: 0 });
  let state = { names: [defaultName(0), defaultName(1)], games: { quiz: fresh(minPlayers) } };
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved?.games?.quiz && Array.isArray(saved.names)) {
      state = { roomId: saved.roomId, names: saved.names, games: { quiz: saved.games.quiz } };
    }
  } catch {}

  if (invalidSetup) state.games.quiz = fresh(state.names.length);

  const el = id => document.getElementById(id);
  const dialog = el('dialog');
  const body = el('body');
  let timerId;
  let countdown;
  let scene;
  let hostAnswer;
  let profiles = [];
  let teamGame = false;
  let roomMembers = [];
  function revealAnswer(answer = hostAnswer) {
    scene.answerRevealed = true;
    scene.answer = answer;
  }
  let intro;
  let stopWatchingQuestion;
  const stage = window.quizStage;
  const room = window.quizRoom;
  document.body.classList.toggle('room-game', Boolean(room));
  let boardVersion;
  let activeQuestionId;
  let loadingRoom = Boolean(room);
  let roomBusy = false;
  let hostInitialized = false;
  const actionConfirmation = createActionConfirmation();
  const captainManager = room ? createCaptainManager() : null;
  const game = () => state.games.quiz;
  const escapeText = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  function activeTitle() {
    return preparedById.get(questionSetup?.setId)?.name || (bankMode && defaultSet?.name) || packTitle;
  }
  document.title = activeTitle();
  const title = el('title');
  if (!bankMode && titleHighlight && packTitle.endsWith(titleHighlight)) {
    title.append(packTitle.slice(0, -titleHighlight.length));
    const highlight = document.createElement('span');
    highlight.textContent = titleHighlight;
    title.append(highlight);
  } else {
    title.textContent = document.title;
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
    if (!stage || loadingRoom) return;
    const current = game();
    const active = effectiveRound(rounds[current.roundIndex || 0]);
    stage.publish({
      title: activeTitle(), scene, intro, chooser: current.chooser, finished: current.final,
      result: current.final ? resultText(current.scores) : undefined,
      scores: current.scores.map((score, index) => [name(index), score]),
      roundTitle: active?.title,
      roundNumber: (current.roundIndex || 0) + 1,
      roundCount: bankMode ? rounds.length : undefined,
      roundBackground: active?.background,
      board: board.map(column => ({
        title: column.title,
        cover: column.cover,
        prices: column.cards.map(card => current.played.includes(card.id) ? null : card.price)
      })),
      progress: el('progress').textContent
    }, hostAnswer ?? null);
  }

  function present(label, question, image, notice = '', answer = null, questionId, presentation) {
    hostAnswer = answer;
    scene = { label, question, image, notice, questionId, presentation };
    publish();
  }

  function avatarMarkup(profile) {
    if (!profile) return '';
    return '<img class="profile-avatar score-avatar" src="/core/assets/avatars/' +
      escapeText(profile.avatarId) + '.svg" style="--profile-color:' + escapeText(profile.color) + '" alt="">';
  }

  function canOpenFinal() {
    const current = game();
    const played = new Set(current.played);
    return !current.final && cards.length > 0 && (current.testMode === true || cards.every(card => played.has(card.id)));
  }

  async function changeRound(direction) {
    const current = game();
    const index = (current.roundIndex || 0) + direction;
    if (!bankMode || !rounds[index]) return;
    if (room) {
      if (!await changeRoomBoard('round', index)) return;
    } else current.roundIndex = index;
    save();
    render();
    await showRoundIntro('round-transition');
    if (room) await changeRoomBoard('intro', index);
    render();
  }

  let scoreDeltaTimer;
  let latestDeltas = [];
  const signedScore = value => value > 0 ? '+' + value : String(value).replace('-', '−');
  function showScoreDeltas(deltas) {
    latestDeltas = [...deltas];
    clearTimeout(scoreDeltaTimer);
    scoreDeltaTimer = setTimeout(() => {
      latestDeltas = [];
      el('scores').querySelectorAll('.score-delta').forEach(node => node.remove());
      el('scores').querySelectorAll('.score-changed').forEach(node => node.classList.remove('score-changed'));
    }, 4200);
  }
  function deltaSummary(deltas) {
    const changes = deltas.map((delta, index) => delta ? '<li><span>' + player(index) +
      '</span><strong class="' + (delta < 0 ? 'negative' : 'positive') + '">' + signedScore(delta) + '</strong></li>' : '').join('');
    return changes ? '<section class="question-score-summary"><h3>Изменения за вопрос</h3><ul>' + changes +
      '</ul><p>Будут начислены при возврате к полю.</p></section>' : '<p class="question-score-summary">Счёт не изменится.</p>';
  }
  function rankOf(scores, index) {
    return 1 + scores.filter(score => score > scores[index]).length;
  }

  function refreshBoardControls() {
    if (!room) return;
    const current = game();
    const blocked = !hostInitialized || !room.isConnected() || roomBusy || loadingRoom ||
      Boolean(activeQuestionId) || Boolean(intro) || room.isMutating();
    for (const tile of el('game').querySelectorAll('[data-card]'))
      tile.disabled = blocked || current.final || current.played.includes(Number(tile.dataset.card));
    if (el('final')) el('final').disabled = blocked;
    if (el('undo')) el('undo').disabled = blocked || !current.history.length;
    if (el('reset')) el('reset').disabled = blocked;
    for (const [id, direction] of [['prev-round', -1], ['next-round', 1]]) {
      const button = el(id);
      if (button) button.disabled = blocked || !bankMode || !rounds[(current.roundIndex || 0) + direction] || current.final;
    }
  }

  function setRoomBusy(next) {
    roomBusy = next;
    refreshBoardControls();
  }

  function render() {
    const current = game();
    const scoreboard = el('scores');
    const scoreTitle = teamGame ? 'Счёт команд' : 'Счёт игроков';
    scoreboard.setAttribute('aria-label', scoreTitle);
    scoreboard.dataset.count = String(current.scores.length);
    scoreboard.tabIndex = 0;
    scoreboard.innerHTML = '<h2 class="scores-heading">' + scoreTitle + '</h2>' + current.scores.map((score, index) => {
      const chooser = index === current.chooser && !current.final;
      const rank = rankOf(current.scores, index);
      const delta = latestDeltas[index] || 0;
      const identity = room ? '<span class="score-name">' + player(index) + '</span>' :
        '<input aria-label="Имя игрока ' + (index + 1) + '" maxlength="28" value="' + escapeText(state.names[index]) + '">';
      return '<article class="player' + (chooser ? ' choosing' : '') + (delta ? ' score-changed' : '') + '">' +
        '<span class="score-rank" aria-label="Место ' + rank + '">' + rank + '</span>' + avatarMarkup(profiles[index]) +
        '<div class="score-identity">' + identity + (chooser ? '<span class="score-chooser">Выбирает тему</span>' : '') +
        '</div><div class="score-value"><output>' + score + '</output><span class="score-change">' +
        (delta ? '<span class="score-delta ' + (delta < 0 ? 'negative' : '') + '" aria-label="Изменение счёта: ' + signedScore(delta) + '">' + signedScore(delta) + '</span>' : '') +
        '</span></div></article>';
    }).join('');
    scoreboard.querySelectorAll('input').forEach((input,index) => input.oninput = () => { state.names[index] = input.value; save(); publish(); });
    el('undo').disabled = !current.history.length;

    if (bankMode) board = rounds[current.roundIndex || 0]?.topics || rounds[0]?.topics || board;
    const activeRound = bankMode ? effectiveRound(rounds[current.roundIndex || 0]) : null;
    const activeCards = bankMode ? activeRound?.topics.flatMap(topic => topic.cards) || [] : cards;
    const playedInRound = activeCards.filter(card => current.played.includes(card.id)).length;
    const roundIndex = current.roundIndex || 0;
    for (const [id, direction] of [['prev-round', -1], ['next-round', 1]]) {
      const button = el(id);
      if (!button) continue;
      button.hidden = false;
      button.disabled = !bankMode || !rounds[roundIndex + direction] || Boolean(current.final);
      button.onclick = () => changeRound(direction);
    }
    const setName = bankMode ? activeTitle() : '';
    el('game').innerHTML = (bankMode ? '<h2 class="round-title">' + escapeText([setName, activeRound?.title || 'Раунд'].filter(Boolean).join(' · ')) + '</h2>' : '') + '<div class="board">' + board.map(({ title, cover, cards: columnCards }) =>
      '<div class="column"><div class="category">' +
      (cover ? '<img class="topic-cover" src="' + escapeText(cover.src) + '" alt="' + escapeText(cover.alt || '') + '">' : '') +
      '<span class="category-name" title="' + escapeText(title) + '">' + escapeText(title) + '</span></div>' + columnCards.map(({ id, price }) => {
        const used = current.played.includes(id);
        return '<button class="tile" data-card="'+id+'" aria-label="'+escapeText(title)+', '+price+(used?' — сыграно':'')+'" '+(used||current.final?'disabled':'')+'>' +
          (used ? '✓' : price)+'</button>';
      }).join('')+'</div>'
    ).join('') + '</div><div class="footer"><p class="turn" id="turn"></p>' +
      (current.final || canOpenFinal() ? '<button class="primary" id="final">' +
        (current.final ? 'Итоги' : 'Финал со ставками') + '</button>' : '') + '</div>';
    el('turn').textContent = current.final ? 'Викторина завершена' : Number.isInteger(current.chooser)
      ? 'Тему выбирает ' + name(current.chooser) : 'Выберите тему и стоимость вопроса';
    const grid = el('game').querySelector('.board');
    grid.style.setProperty('--columns', board.length);
    grid.style.setProperty('--rows', Math.max(...board.map(column => column.cards.length)));
    el('game').querySelectorAll('[data-card]').forEach(button => button.onclick = () => openQuiz(Number(button.dataset.card)));
    if (el('final')) el('final').onclick = current.final ? showResults : () => openFinal();
    el('progress').textContent = 'Раунд '+((current.roundIndex || 0)+1)+' из '+(bankMode ? rounds.length : 1)+' · сыграно '+playedInRound+' из '+activeCards.length;
    refreshBoardControls();
    publish();
  }

  function openSettings() {
    if (!room || !settings) return;
    const fields = [
      ['minPlayers', 'Минимум игроков', 2, 32], ['maxPlayers', 'Максимум игроков', 2, 32],
      ['questionSeconds', 'Таймер вопроса, секунд', 1, 600], ['answerSeconds', 'Таймер ответа, секунд', 1, 600],
      ['finalSeconds', 'Таймер финала, секунд', 1, 600]
    ];
    open(heading('Настройки игры') + '<p>Значения действуют для этой игры. В команде на ответ даётся ещё 5 секунд.</p>' +
      '<form id="game-settings" class="stake">' +
      '<label><input type="checkbox" name="manualTimers" ' + (settings.manualTimers ? 'checked' : '') + '> Без таймеров</label>' +
      '<p>Без таймеров ведущий может сразу завершить вопрос. В финале все отвечают или пасуют.</p>' + fields.map(([key, label, min, max]) =>
        '<label>' + label + '<input name="' + key + '" type="number" required min="' + min + '" max="' + max + '" value="' + Number(settings[key]) + '"></label>'
      ).join('') + (stage?.openMusicSettings ? '<button type="button" id="configure-music" aria-haspopup="dialog">Выбор музыки и звуков</button>' : '') + '<div class="row"><button type="button" id="cancel-settings">Отмена</button><button class="primary" id="save-settings">Сохранить настройки</button></div><p id="settings-error" role="alert"></p></form>');
    if (el('configure-music')) el('configure-music').onclick = () => stage.openMusicSettings();
    el('cancel-settings').onclick = close;
    el('game-settings').onsubmit = async event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const next = Object.fromEntries(fields.map(([key]) => [key, Number(form.get(key))]));
      next.manualTimers = form.has('manualTimers');
      if (next.minPlayers > next.maxPlayers) {
        el('settings-error').textContent = 'Минимум игроков не может быть больше максимума.';
        return;
      }
      el('save-settings').disabled = true;
      if (await room.command('settings', { settings: next })) {
        close();
      }
      else {
        el('save-settings').disabled = false;
        el('settings-error').textContent = 'Настройки не сохранены. Проверьте значения и состояние игры.';
      }
    };
  }

  function canEditQuestionSetup() {
    return bankMode && (!room || (room.isConnected() && latestRoomView && !latestRoomView.started &&
      !latestRoomView.launchSetup && !new URLSearchParams(location.search).has('launcher')));
  }

  function hasGameProgress() {
    const current = game();
    return Boolean(current.played.length || current.history.length || current.final || current.roundIndex ||
      current.scores.some(score => score !== 0));
  }

  function openQuestionSetup() {
    if (!canEditQuestionSetup()) return;
    const options = availableSets.map(set =>
      '<option value="' + escapeText(set.id) + '"' +
      (window.TriviaQuestionBank.isPlayableSet(set) ? '' : ' disabled') + '>' +
      escapeText(set.name) + '</option>').join('');
    open(heading('Настройка игры') +
      '<p>Выберите набор. Все его раунды и финал будут сыграны в заданном порядке. Наборы в подготовке недоступны для запуска.</p>' +
      '<label>Набор вопросов <select id="question-set">' + options + '</select></label>' +
      '<p id="round-summary" role="status"></p>' +
      '<label>Фон всех раундов <select id="round-background"><option value="">Фон по умолчанию для каждого раунда</option>' +
      Object.entries(window.TriviaQuestionBank.DEFAULT_BACKGROUNDS).map(([id,label]) => '<option value="' + id + '">' + escapeText(label) + '</option>').join('') +
      '</select></label><div class="row"><button id="cancel-setup" type="button">Отмена</button><button id="apply-setup" class="primary">Сохранить настройки</button></div>' +
      '<p id="setup-error" role="alert"></p>');
    const setSelect = el('question-set');
    setSelect.value = preparedById.has(questionSetup?.setId) ? questionSetup.setId : defaultSet.id;
    function updateRoundSummary() {
      const set = preparedById.get(setSelect.value);
      const playable = window.TriviaQuestionBank.isPlayableSet(set);
      el('round-summary').textContent = playable ? 'Раундов: ' + set.rounds.length + ' + финал' : 'Набор в подготовке';
      el('apply-setup').disabled = !playable;
    }
    updateRoundSummary();
    setSelect.onchange = updateRoundSummary;
    el('round-background').value = questionSetup?.backgroundOverride || '';
    el('cancel-setup').onclick = close;
    el('apply-setup').onclick = async () => {
      const setId = el('question-set').value;
      const backgroundOverride = el('round-background').value || null;
      const sameSet = setId === (questionSetup?.setId ?? defaultSet.id);
      const preserveProgress = !room && sameSet;
      if (!room && !sameSet && hasGameProgress() && !await actionConfirmation.ask({
        title: 'Сменить набор вопросов?', message: 'Начнётся новая партия: текущие очки, сыгранные карточки и итоги будут сброшены. Имена игроков сохранятся.',
        action: 'Сменить набор и сбросить счёт', safe: 'Оставить текущий набор'
      })) return;
      if (!dialog.open || el('question-set') !== setSelect) return;
      if (!canEditQuestionSetup()) {
        el('setup-error').textContent = 'Набор нельзя изменить после старта партии или при отсутствии связи.';
        return;
      }
      if (!applyQuestionSetup(setId, backgroundOverride, latestRoomView?.roomId, preserveProgress)) return;
      close();
      render();
    };
  }

  function applyQuestionSetup(setId, backgroundOverride, roomId, preserveProgress = false) {
    const set = preparedById.get(setId === 'random' ? 'polnoch-complete' : setId);
    if (!window.TriviaQuestionBank.isPlayableSet(set)) {
      alert('Набор не готов к игре.');
      return false;
    }
    const nextRounds = buildPreparedRounds(set, backgroundOverride);
    selectFinal(set);
    questionSetup = { setId: set.id, roundCount: nextRounds.length, backgroundOverride, roomId, rounds: nextRounds, final: finalForGame };
    try { localStorage.setItem(setupKey, JSON.stringify(questionSetup)); } catch {}
    if (!preserveProgress) state.games.quiz = fresh(state.names.length);
    title.textContent = document.title = activeTitle();
    activateRounds(nextRounds);
    save();
    return true;
  }

  function needsLaunchSetup(view) {
    const setId = view.launchSetup?.setId;
    const selected = setId === 'random' ? 'polnoch-complete' : setId;
    return bankMode && Boolean(selected) &&
      (questionSetup?.roomId !== view.roomId || questionSetup?.setId !== selected);
  }

  // Only currently visible, enabled actions can be invoked with a shortcut.
  const questionShortcuts = { KeyY: 'correct', KeyN: 'incorrect', KeyC: 'commit', KeyR: 'reveal', KeyM: 'question-sound' };
  const boardShortcuts = { KeyM: 'sound', KeyF: 'fullscreen' };
  const otherModalOpen = () => Array.from(document.querySelectorAll('dialog[open]')).some(panel => panel !== dialog);

  function describeShortcuts(shortcuts) {
    for (const [code, id] of Object.entries(shortcuts)) {
      const button = el(id);
      if (!button) continue;
      const key = code.slice(3);
      button.setAttribute('aria-keyshortcuts', key);
      button.title = 'Клавиша ' + key;
    }
  }

  document.addEventListener('keydown', event => {
    if (otherModalOpen() || event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey ||
      event.altKey || event.metaKey || event.shiftKey ||
      event.target.closest?.('input, textarea, select, [contenteditable]')) return;
    const shortcuts = dialog.open ? questionShortcuts : boardShortcuts;
    const button = el(shortcuts[event.code]);
    if (!button || button.disabled || button.closest('[hidden]') || !button.getClientRects().length ||
      getComputedStyle(button).visibility === 'hidden' ||
      (dialog.open && !body.contains(button))) return;
    event.preventDefault();
    button.click();
  });

  function open(content) {
    actionConfirmation.cancel();
    captainManager?.close();
    stage?.cancelEvents?.();
    stopTimer();
    hostAnswer = null;
    dialog.oncancel = null;
    body.innerHTML = content;
    stage?.mountQuestionControls?.(body.querySelector('.question-actions'));
    if (room) {
      const connection = document.createElement('p');
      connection.id = 'question-network';
      connection.className = 'question-network';
      connection.setAttribute('role', 'status');
      body.prepend(connection);
      room.attachStatus(connection);
    }
    describeShortcuts(questionShortcuts);
    if (!dialog.open) dialog.showModal();
    body.querySelector('h2')?.focus();
  }

  function clearAnsweringScores() {
    el('scores').querySelectorAll('.player').forEach(row => row.classList.remove('answering', 'missed'));
  }

  function close() {
    actionConfirmation.cancel();
    captainManager?.close();
    stage?.cancelEvents?.();
    clearAnsweringScores();
    stopRoomQuestion();
    stopTimer();
    intro = undefined;
    refreshBoardControls();
    scene = undefined;
    hostAnswer = null;
    dialog.close();
    publish();
  }
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    captainManager?.close();
    stage?.cancelEvents?.();
    clearAnsweringScores();
    stopRoomQuestion();
    stopTimer();
    scene = undefined;
    hostAnswer = null;
    publish();
  });

  function stopRoomQuestion() {
    if (!stopWatchingQuestion) return;
    stopWatchingQuestion();
    stopWatchingQuestion = undefined;
  }

  function createActionConfirmation() {
    const panel = document.createElement('dialog');
    panel.id = 'action-confirmation';
    panel.setAttribute('aria-labelledby', 'action-confirm-title');
    panel.setAttribute('aria-describedby', 'action-confirm-description');
    panel.innerHTML = '<div class="dialog-body"><h2 id="action-confirm-title"></h2>' +
      '<p id="action-confirm-description"></p><div class="row">' +
      '<button type="button" id="action-confirm-cancel" class="primary" autofocus></button>' +
      '<button type="button" id="action-confirm-accept" class="action-danger"></button></div></div>';
    document.body.append(panel);
    const safeButton = panel.querySelector('#action-confirm-cancel');
    const dangerButton = panel.querySelector('#action-confirm-accept');
    let pending;
    function finish(accepted) {
      const resolve = pending;
      pending = undefined;
      if (panel.open) panel.close();
      resolve?.(accepted);
    }
    safeButton.onclick = () => finish(false);
    dangerButton.onclick = () => finish(true);
    panel.addEventListener('cancel', event => { event.preventDefault(); finish(false); });
    panel.addEventListener('close', () => { if (!panel.open && pending) finish(false); });
    return {
      isOpen: () => panel.open,
      cancel: () => { if (pending) finish(false); },
      ask({ title, message, action, safe = 'Продолжить игру' }) {
        if (pending) return Promise.resolve(false);
        panel.querySelector('#action-confirm-title').textContent = title;
        panel.querySelector('#action-confirm-description').textContent = message;
        safeButton.textContent = safe;
        dangerButton.textContent = action;
        return new Promise(resolve => {
          pending = resolve;
          panel.showModal();
          safeButton.focus();
        });
      }
    };
  }

  const currentQuestionActions = () => body.querySelector('.question-actions[data-cancel-kind]');
  const canCancelQuestion = () => !room || (room.isConnected() && activeQuestionId && !roomBusy && !room.isMutating());
  async function requestQuestionCancellation() {
    const actions = currentQuestionActions();
    if (!dialog.open || !actions || !canCancelQuestion()) return;
    const id = activeQuestionId;
    const kind = actions.dataset.cancelKind;
    const subject = kind === 'final' ? 'финал' : kind === 'auction' ? 'аукцион' : 'вопрос';
    const consequences = kind === 'final' ? 'Принятые ставки, ответы и незачтённые оценки финала будут удалены. Ранее начисленные очки сохранятся.' :
      kind === 'auction' ? 'Ставки, ответы и незачтённые изменения счёта аукциона будут удалены. Карточка снова станет доступной; ранее начисленные очки сохранятся.' :
      'Текущие попытки, ответы и незачтённые очки будут потеряны. Карточка снова станет доступной; ранее начисленные очки сохранятся.';
    if (!await actionConfirmation.ask({ title: 'Отменить ' + subject + '?', message: consequences,
      action: 'Отменить ' + subject, safe: 'Продолжить ' + subject })) return;
    // A reconnect or a second host may have advanced to another scene while the
    // confirmation was open. Never apply consent to a different question.
    if (!dialog.open || actions !== currentQuestionActions() || id !== activeQuestionId || !canCancelQuestion()) return;
    if (!room) { close(); return; }
    setRoomBusy(true);
    const accepted = await room.command('clear', { id });
    setRoomBusy(false);
    if (accepted && activeQuestionId === id) {
      if (!installBoard(accepted.board, latestRoomView)) { await restoreRoom(); return; }
      activeQuestionId = undefined;
      close();
      render();
    }
    else if (!accepted) await restoreRoom();
  }

  dialog.addEventListener('click', event => {
    if (!event.target.closest('button[data-abandon-question]')) return;
    event.preventDefault();
    requestQuestionCancellation();
  });
  dialog.addEventListener('cancel', event => {
    if (!currentQuestionActions()) return;
    event.preventDefault();
    if (!actionConfirmation.isOpen()) requestQuestionCancellation();
  });
  // Handle Escape before native dialog close watchers. Some browsers group
  // nested dialogs when there has been no new user activation between them.
  // One Escape must never close both the confirmation and the question below.
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || captainManager?.isOpen()) return;
    if (actionConfirmation.isOpen()) {
      event.preventDefault();
      if (!event.repeat) actionConfirmation.cancel();
    } else if (!otherModalOpen() && dialog.open && currentQuestionActions()) {
      event.preventDefault();
      if (!event.repeat) requestQuestionCancellation();
    }
  }, true);
  // A running server retains the active scene across reload/close (UX-02).
  // Offline only: committed scores are stored, the live question is not.
  if (!room) window.addEventListener('beforeunload', event => {
    if (!dialog.open || !currentQuestionActions()) return;
    event.preventDefault();
    event.returnValue = '';
  });

  function heading(text) {
    return '<h2 id="dialog-title" tabindex="-1">'+text+'</h2>';
  }
  function stopTimer() {
    clearInterval(timerId);
    countdown = undefined;
  }

  function startTimer(seconds, onExpire = () => {}, cue = 'question-timeout') {
    const clock = el('clock');
    let remaining = seconds * 1000;
    let deadline = Date.now() + remaining;
    let previous;
    let expired = false;
    let allowCue = true;
    const eventId = 'local:' + Date.now() + ':' + Math.random();
    const left = () => Math.max(0, deadline === null ? remaining : deadline - Date.now());
    function tick() {
      if (countdown !== controller) return;
      const value = Math.ceil(left() / 1000);
      if (value === previous) return;
      previous = value;
      clock.textContent = clockText(value);
      clock.classList.toggle('expired', seconds > 0 && value === 0);
      clock.style.setProperty('--time-left', seconds ? value / seconds : 0);
      if (!value && !expired) {
        expired = true;
        clearInterval(timerId);
        if (allowCue && seconds > 0) stage?.cue?.(cue, eventId);
        onExpire();
      }
      if (scene) {
        scene.clock = clock.textContent;
        scene.ratio = seconds ? value / seconds : 0;
        publish();
      }
    }
    const controller = {
      left,
      pause() {
        remaining = left();
        if (!remaining) allowCue = false;
        deadline = null;
        clearInterval(timerId);
      },
      resume() {
        previous = undefined;
        deadline = Date.now() + remaining;
        if (remaining) timerId = setInterval(tick, 100);
        tick();
      }
    };
    countdown = controller;
    if (seconds) timerId = setInterval(tick, 100);
    tick();
  }

  function timerMarkup() {
    return '<strong id="clock" class="timer" role="timer"></strong>';
  }
  function commit(deltas,id,final=false,winner) {
    if (room) return commitRoom(final);
    const current = game();
    current.history.push({scores:[...current.scores],played:[...current.played],final:current.final,chooser:current.chooser ?? null});
    current.scores = current.scores.map((score,index) => score+deltas[index]);
    showScoreDeltas(deltas);
    if (final) current.final = true;
    else current.played.push(id);
    if (winner !== undefined) current.chooser = winner;
    save();
    close();
    render();
  }

  const newQuestionId = () => Date.now().toString(36) + Math.random().toString(36).slice(2);

  function questionContext(card, label, kind, miss = 0) {
    return { kind, label, cardId: card?.id ?? null, cardKey: card ? String(card.questionId ?? card.id) : 'final',
      price: card?.price ?? 0, miss, deductOnMiss: (kind === 'final' ? finalRules : auctionRules).deductOnMiss };
  }

  function installBoard(board, view) {
    if (view.boardVersion !== undefined && board.version < view.boardVersion) return false;
    const setup = board.setup;
    if (bankMode && (questionSetup?.setId !== setup.setId || questionSetup?.backgroundOverride !== setup.background || questionSetup?.roomId !== view.roomId)) {
      if (!applyQuestionSetup(setup.setId, setup.background, view.roomId)) return false;
    }
    if (setup.cardCount !== cards.length || setup.roundCount !== (bankMode ? rounds.length : 1)) return false;
    state = { roomId: view.roomId, names: profiles.map(profile => profile.name), games: { quiz: board.game } };
    boardVersion = board.version;
    room.setVersion(boardVersion);
    save();
    return true;
  }

  let latestRoomView;
  async function changeRoomBoard(operation, index) {
    if (roomBusy || loadingRoom || activeQuestionId) return false;
    setRoomBusy(true);
    const response = await room.command('board-update', { version: boardVersion, operation, index });
    setRoomBusy(false);
    if (!response) { await restoreRoom(); return false; }
    if (installBoard(response.board, latestRoomView)) return true;
    await restoreRoom();
    return false;
  }

  async function startManagedQuestion(id, payload) {
    if (roomBusy) return;
    setRoomBusy(true);
    const opened = await room.command('question', { id, version: boardVersion, ...payload });
    setRoomBusy(false);
    if (opened) publish();
    else await restoreRoom();
  }

  async function commitRoom(final, judgments) {
    if (roomBusy || !activeQuestionId) return;
    setRoomBusy(true);
    const button = el('commit');
    if (button) button.disabled = true;
    const id = activeQuestionId;
    const response = await room.command('settle', { id, version: boardVersion, judgments });
    setRoomBusy(false);
    if (!response) {
      if (button) button.disabled = false;
      await restoreRoom();
      return;
    }
    if (activeQuestionId !== id) return;
    if (!installBoard(response.board, latestRoomView)) { await restoreRoom(); return; }
    activeQuestionId = undefined;
    showScoreDeltas(response.deltas);
    close();
    render();
    if (final) showResults(true);
  }

  async function restoreRoom(initial = false) {
    if (roomBusy || !latestRoomView?.started) return false;
    setRoomBusy(true);
    let snapshot = await room.command('recover');
    if (snapshot && !snapshot.board && !snapshot.view.question) {
      const setup = { setId: bankMode ? questionSetup?.setId ?? defaultSet.id : null,
        background: questionSetup?.backgroundOverride ?? null, cardCount: cards.length, roundCount: bankMode ? rounds.length : 1 };
      await room.command('init-board', { setup });
      snapshot = await room.command('recover');
    }
    setRoomBusy(false);
    if (!snapshot?.board || !installBoard(snapshot.board, snapshot.view)) {
      el('room-note').textContent = 'Не удалось восстановить партию. Обновите страницу; серверное состояние не сброшено.';
      return false;
    }
    const shared = snapshot.view.question;
    const context = snapshot.context;
    const card = context?.cardId == null ? null : cards[context.cardId];
    if (shared && (!context || (context.cardId !== null && (!card || String(card.questionId ?? card.id) !== context.cardKey)))) {
      el('room-note').textContent = 'Активный вопрос не соответствует набору. Обновите страницу; вопрос сохранён на сервере.';
      return false;
    }
    // Stop only local renderers/listeners. Never send clear during recovery.
    loadingRoom = true;
    activeQuestionId = undefined;
    close();
    loadingRoom = false;
    hostInitialized = true;
    el('lobby').hidden = true;
    el('lobby-join').replaceChildren();
    el('host-game').hidden = false;
    if (el('configure-game')) el('configure-game').disabled = true;
    render();
    if (shared) {
      activeQuestionId = shared.id;
      stage?.play?.(context.kind === 'final' || context.kind === 'preview-final' ? 'final' : 'quiz');
      if (context.kind === 'regular') openRegular(card, null, snapshot);
      else if (context.kind === 'auction') openAuction(card, snapshot);
      else if (context.kind === 'final') openFinal(snapshot);
      else openRoomPreview(card, context.kind === 'preview-final', snapshot);
      el('room-note').textContent = 'Партия восстановлена.';
    } else if (initial && snapshot.view.launchSetup?.testMode && snapshot.view.launchSetup.startFinal && !game().final && !game().played.length && boardVersion === 0) openFinal();
    return true;
  }

  function openPlayers() {
    const count = state.names.length;
    open(heading('Игроки') + '<p>Каждый играет за себя. Имена можно менять прямо на табло.</p>' +
      '<form id="player-setup" class="stake"><label>Количество игроков <input name="count" type="number" required ' +
      'min="' + minPlayers + '" max="' + maxPlayers + '" value="' + count + '"></label>' +
      '<div class="row"><button class="primary">Сохранить</button><button id="close" type="button">Назад</button></div></form>');
    el('close').onclick = close;
    el('player-setup').onsubmit = async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const newCount = Number(new FormData(form).get('count'));
      if (!Number.isInteger(newCount) || newCount < minPlayers || newCount > maxPlayers) return;
      if (count !== newCount) {
        if (hasGameProgress() && !await actionConfirmation.ask({ title: 'Изменить количество игроков?',
          message: 'Начнётся новая партия: текущие очки, сыгранные карточки и итоги будут сброшены.',
          action: 'Изменить состав и сбросить счёт', safe: 'Оставить состав' })) return;
        if (!dialog.open || el('player-setup') !== form) return;
        state.names = Array.from({ length: newCount }, (_, index) => state.names[index] ?? defaultName(index));
        state.games.quiz = fresh(newCount);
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

  function openTestPreview(label, question, answer, image, id, final = false, presentation, answerImage) {
    openQuestionDialog(heading(escapeText(label)) + questionMarkup(question, image, true, presentation) + '<section id="test-answer" hidden></section>',
      '<div class="row"><button id="reveal" class="primary">Показать ответ</button><button id="commit">Завершить</button><button id="close" data-abandon-question>Назад</button></div>' + timerMarkup(), final ? 'final' : 'question');
    present(label, question, image, 'Тестовый просмотр без игроков', answer, undefined, presentation);
    startTimer(settings.manualTimers ? 0 : final ? settings.finalSeconds : settings.questionSeconds);
    el('reveal').onclick = () => {
      stopTimer();
      el('test-answer').hidden = false;
      el('test-answer').innerHTML = answerMarkup(answer, image, false, true, answerImage);
      revealAnswer(answer);
      if (typeof scene !== 'undefined' && scene) scene.answerImage = resolveAnswerImage(image, answerImage);
      publish();
    };
    el('commit').onclick = () => commit([], id, final);
  }

  function openRoomPreview(card, final, restored = null) {
    const [label, question, answer, finalImage = media.final, finalAnswerImage] = final ? finalForGame :
      [card.title + ' · ' + card.price, card.question, card.answer];
    const image = final ? finalImage ?? media.final : resolveQuestionImage(card);
    const presentation = final ? undefined : card.presentation;
    const answerImage = final ? finalAnswerImage : card.answerImage;
    const id = restored?.view.question.id ?? newQuestionId();
    activeQuestionId = id;
    openQuestionDialog(heading(escapeText(label)) + questionMarkup(question, image, true, presentation) + '<section id="test-answer" hidden></section>',
      '<div class="row"><button id="reveal" class="primary">Показать ответ</button><button id="commit">Завершить</button><button id="close" data-abandon-question>Назад</button></div>', final ? 'final' : 'question');
    present(label, question, image, 'Тестовый просмотр без игроков', answer, id, presentation);
    const previewScene = scene;
    let shared;
    function refreshPreviewActions() {
      if (scene !== previewScene) return;
      const blocked = !shared || room.isMutating();
      el('commit').disabled = blocked;
      el('reveal').disabled = blocked || shared?.closed;
      el('close').disabled = room.isMutating();
    }
    el('reveal').onclick = async () => {
      if (el('reveal').disabled) return;
      if (!await room.command('preview-reveal', { id }) && scene === previewScene) await restoreRoom();
    };
    el('commit').onclick = () => commitRoom(final);
    let deadline, offset = 0, manualTimers = false;
    const timeouts = window.TriviaMusicEvents?.watcher((kind, key) => stage?.cue?.(kind, key));
    const paint = () => {
      if (deadline == null) return;
      const left = Math.max(0, Math.ceil((deadline - Date.now() - offset) / 1000));
      el('clock').textContent = clockText(left);
      if (!manualTimers) timeouts?.observe('question-timeout', id, left);
    };
    const unsubscribe = room.subscribe(view => {
      if (view.question?.id !== id || scene !== previewScene) return;
      shared = view.question;
      refreshPreviewActions();
      manualTimers = view.settings?.manualTimers === true;
      deadline = shared.deadline;
      offset = view.now - Date.now();
      paint();
      if (shared.closed && el('test-answer').hidden) {
        el('clock').hidden = true;
        el('test-answer').hidden = false;
        el('test-answer').innerHTML = answerMarkup(answer, image, false, true, answerImage);
        el('reveal').disabled = true;
        revealAnswer(answer);
        scene.answerImage = resolveAnswerImage(image, answerImage);
        publish();
      }
    });
    const timer = setInterval(paint, 200);
    const unwatchMutations = room.onMutationChange(refreshPreviewActions);
    stopWatchingQuestion = () => { unsubscribe(); unwatchMutations(); clearInterval(timer); };
    if (!restored) startManagedQuestion(id, { eligible: [], context: questionContext(card, label, final ? 'preview-final' : 'preview') });
  }

  async function openQuiz(id) {
    if (room && (!room.isConnected() || room.isMutating() || roomBusy || activeQuestionId || loadingRoom || intro)) return;
    if (game().testMode && !state.names.length) {
      stage?.play('quiz');
      const card = cards[id];
      if (room) await openRoomPreview(card, false);
      else openTestPreview(card.title + ' · ' + card.price, card.question, card.answer,
        resolveQuestionImage(card), id, false, card.presentation, card.answerImage);
      return;
    }
    const quiz = state.games.quiz;
    if (stage && quiz.introShownRound !== (quiz.roundIndex || 0)) {
      await showRoundIntro();
      if (room && !await changeRoomBoard('intro', quiz.roundIndex || 0)) return;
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

  function openRegular(card, recipient = null, restored = null) {
    const prefix = recipient === null ? '' : 'Кот в мешке · ';
    const label = prefix + (card.special?.topic ?? card.title) + ' · ' + card.price;
    if (restored) adjudicate(card, restored.context.label, restored.view.question.eligible, card.price, 0, restored.view.question.id, true, null, restored);
    else adjudicate(card, label, recipient === null ? playerIndices() : [recipient], card.price);
  }

  function adjudicate(card, label, eligible, points, miss = 0, sharedQuestionId = null, roomQuestionStarted = false, stakeAmounts = null, restored = null) {
    const image = resolveQuestionImage(card);
    if (!restored) try { questionHistory.markAsked(card.questionId || String(card.id)); } catch {}
    const attempted = new Set();
    let selected = null;
    let winner;
    let done = false;
    let questionPending = false;
    let mainExpired = false;
    let questionCountdown;
    let shared;
    const deltas = state.names.map(() => 0);
    openQuestionDialog(heading(escapeText(label)) + questionMarkup(card.question, image, false, card.presentation),
      '<div class="question-status"><p id="who-answers" aria-live="polite"></p>' + timerMarkup() + '</div>' +
      '<div id="revealed-clue" hidden></div>' +
      '<div class="attempts"><div class="row" id="responders">' +
      eligible.map(index => '<button data-respond="' + index + '">' + player(index) + '</button>').join('') +
      '</div><div class="row" id="judgment" hidden><button id="correct" class="primary">Верно</button>' +
      '<button id="incorrect">Неверно</button></div></div>' +
      '<div class="row question-navigation"><button id="extra-attempt" class="primary" hidden>Дополнительный круг</button><button id="no-answer" hidden>На вопрос не ответили</button><button id="finish-after-miss" hidden>Завершить вопрос</button><button id="leave-question" data-abandon-question>Назад</button>' +
      '<button id="commit" class="primary" hidden>К игровому полю</button></div>', stakeAmounts ? 'auction' : 'question');
    const questionId = room ? (sharedQuestionId ?? newQuestionId()) : undefined;
    if (room) activeQuestionId = questionId;
    present(label, card.question, image, '', card.answer, questionId, card.presentation);
    const activeScene = scene;
    const noAnswer = el('no-answer');
    const finishAfterMiss = el('finish-after-miss');
    const nextRound = el('extra-attempt');
    nextRound.onclick = () => questionAction('next-round');
    const responders = [...body.querySelectorAll('[data-respond]')];
    function status(message) {
      el('who-answers').textContent = message;
      scene.notice = message;
      publish();
    }
    function refresh() {
      el('scores').querySelectorAll('.player').forEach((row, index) => {
        row.classList.toggle('answering', index === selected);
        row.classList.toggle('missed', attempted.has(index));
      });
      for (const button of responders) {
        const index = Number(button.dataset.respond);
        button.disabled = selected !== null || attempted.has(index);
        button.classList.toggle('missed', attempted.has(index));
      }
      el('judgment').hidden = selected === null;
      const blocked = questionPending || Boolean(room?.isMutating());
      nextRound.hidden = !shared?.nextTeams?.length;
      nextRound.disabled = blocked;
      if (room || teamGame) el('correct').disabled = el('incorrect').disabled = blocked || el('judgment').hidden ||
        (teamGame && !settings.manualTimers && shared?.responderId == null);
      if (room) {
        noAnswer.disabled = finishAfterMiss.disabled = el('leave-question').disabled = blocked;
        el('commit').disabled = blocked;
      }
      noAnswer.hidden = !mainExpired || selected !== null || attempted.size > 0;
      finishAfterMiss.hidden = attempted.size === 0 || (selected !== null && !stakeAmounts);
    }
    function finish() {
      if (done) return;
      done = true;
      stage?.cancelEvents?.();
      if (Number.isInteger(winner)) scene.award = { player: winner, points: deltas[winner] };
      revealAnswer(card.answer);
      scene.answerImage = resolveAnswerImage(image, card.answerImage);
      const revealed = el('revealed-clue');
      revealed.innerHTML = answerMarkup(card.answer, image, false, true, card.answerImage);
      revealed.querySelector('.host-answer').insertAdjacentHTML('beforeend', deltaSummary(deltas));
      const content = body.querySelector('.question-content');
      content.querySelector('.clue').hidden = true;
      content.append(revealed);
      revealed.hidden = false;
      el('scores').querySelectorAll('.player.answering').forEach(row => row.classList.remove('answering'));
      nextRound.hidden = true;
      finishAfterMiss.hidden = true;
      try {
        const outcomeKey = key + ':last-recorded-question';
        if (!room || localStorage.getItem(outcomeKey) !== questionId) {
          questionHistory.record(card.questionId || String(card.id), Number.isInteger(winner) ? 'correct' : 'unanswered');
          if (room) localStorage.setItem(outcomeKey, questionId);
        }
      } catch {}
      el('responders').hidden = true;
      el('judgment').hidden = true;
      el('leave-question').hidden = true;
      noAnswer.hidden = true;
      stopTimer();
      el('clock').hidden = true;
      scene.clock = undefined;
      scene.ratio = undefined;
      publish();
      const commitButton = el('commit');
      commitButton.hidden = false;
      if (room) commitButton.disabled = questionPending || room.isMutating();
      commitButton.focus();
    }
    function giveTurn(index) {
      selected = index;
      if (!room) {
        if (!stakeAmounts) {
          questionCountdown = countdown;
          questionCountdown?.pause();
          if (questionCountdown && !questionCountdown.left()) mainExpired = true;
        }
        startTimer(settings.answerSeconds, () => status('Время ответа вышло. Оцените ответ игрока ' + name(index)), 'answer-timeout');
      }
      status('Отвечает ' + name(selected));
      refresh();
      if (!el('judgment').hidden) el('correct').focus();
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
      deltas[winner] = stakeAmounts ? window.TriviaTurnRules.stakeDelta(stakeAmounts[winner], 'correct', auctionRules.deductOnMiss) : points;
      status('Верно · ' + name(winner) + ' выбирает тему');
      finish();
    }
    function incorrectAnswer() {
      if (selected === null || done) return;
      const previous = selected;
      attempted.add(previous);
      if (stakeAmounts) deltas[previous] = window.TriviaTurnRules.stakeDelta(stakeAmounts[previous], 'incorrect', auctionRules.deductOnMiss);
      selected = null;
      if (attempted.size === eligible.length) {
        if (!stakeAmounts) deltas[previous] = -miss;
        status(name(previous) + ' · неверно');
        finish();
        return;
      }
      status(name(previous) + ' · неверно. Кто отвечает дальше?');
      if (!room && stakeAmounts) {
        stopTimer();
        giveTurn(eligible.find(index => !attempted.has(index)));
        return;
      }
      if (!room) {
        stopTimer();
        countdown = questionCountdown;
        countdown?.resume();
      }
      refresh();
      responders.find(button => !button.disabled)?.focus();
    }
    async function questionAction(action, payload = {}) {
      if (questionPending || room.isMutating() || done || scene !== activeScene) return;
      questionPending = true;
      refresh();
      const accepted = await room.command(action, { id: questionId, round: shared?.round, ...payload });
      if (scene !== activeScene) return;
      questionPending = false;
      if (!accepted) {
        // Reconcile rather than assume the request was rejected or replay it
        // with another ID. The same question may have advanced on the server.
        await restoreRoom();
        if (scene !== activeScene) return;
      }
      if (!done) refresh();
      else el('commit').disabled = room.isMutating();
    }
    async function judge(correct) {
      if (selected === null || done || questionPending || (teamGame && !settings.manualTimers && shared?.responderId == null)) return;
      if (room) {
        await questionAction('judge', { player: selected, correct });
        return;
      }
      if (correct) correctAnswer();
      else incorrectAnswer();
    }
    el('correct').onclick = () => judge(true);
    el('incorrect').onclick = () => judge(false);
    noAnswer.onclick = async () => {
      if (!mainExpired || selected !== null || done) return;
      if (room) { await questionAction('skip'); return; }
      if (scene !== activeScene) return;
      if (stakeAmounts && auctionRules.deductOnMiss) {
        for (const index of eligible) if (!attempted.has(index)) deltas[index] = -stakeAmounts[index];
      } else if (!stakeAmounts) deltas[eligible[0]] = -miss;
      status('Без верного ответа');
      finish();
    };
    finishAfterMiss.onclick = async () => {
      if (done || !attempted.size || finishAfterMiss.disabled) return;
      if (room) { await questionAction('finish-after-miss'); return; }
      finishAfterMiss.disabled = true;
      if (scene !== activeScene || done) return;
      status('Вопрос завершён без верного ответа');
      finish();
    };
    el('commit').onclick = () => commit(deltas, card.id, false, winner);
    status(eligible.length === 1 ? 'Право ответа у ' + name(eligible[0]) : 'Кто готов ответить?');
    if (!room) {
      if (stakeAmounts) {
        giveTurn(eligible[0]);
        return;
      }
      startTimer(settings.questionSeconds, () => {
        mainExpired = true;
        refresh();
        status('Время вышло. Ещё можно ответить.');
      });
      return;
    }

    el('responders').hidden = true;
    const timeouts = settings.manualTimers ? null : window.TriviaMusicEvents?.watcher((kind,key) => stage?.cue?.(kind,key));
    let offset = 0;
    const clock = el('clock');
    function paint(seconds, limit) {
      clock.textContent = clockText(seconds);
      clock.classList.toggle('expired', !settings.manualTimers && seconds === 0);
      clock.style.setProperty('--time-left', seconds / limit);
    }
    function paintClocks() {
      if (!shared || done) return;
      const now = Date.now() + offset;
      if (shared.nextTeams?.length) {
        clock.hidden = true;
        return;
      }
      const takingTurn = shared.active !== null;
      const left = Math.max(0, Math.ceil((takingTurn ? shared.remaining : shared.deadline - now) / 1000));
      const timerKey = shared.round > 1 ? questionId + ':' + shared.round : questionId;
      if (!shared.closed && takingTurn) timeouts?.prime('question-timeout',timerKey,left);
      if (!shared.closed && !takingTurn) timeouts?.observe('question-timeout',timerKey,left);
      if (!takingTurn) paint(left, settings.questionSeconds);
      mainExpired = !shared.closed && !left;
      noAnswer.hidden = !mainExpired || takingTurn || attempted.size > 0;
      const expiredNotice = settings.manualTimers ? 'Можно ответить или завершить вопрос.' : 'Время вышло. Ещё можно ответить.';
      if (!takingTurn && mainExpired && el('who-answers').textContent !== expiredNotice) status(expiredNotice);
      if (takingTurn) {
        clock.hidden = false;
        const answerLeft = Math.max(0, Math.ceil((shared.answerDeadline - now) / 1000));
        if (!shared.closed) timeouts?.observe('answer-timeout',questionId + ':' + shared.active + ':' + shared.answerDeadline,answerLeft);
        paint(answerLeft, shared.answerSeconds ?? settings.answerSeconds);
        const message = teamGame && shared.responderId != null
          ? 'Время вышло · ' + name(shared.active) + ' · ' + roomMembers.find(member => member.id === shared.responderId)?.name
          : 'Время ответа вышло. Оцените ответ ' + (teamGame ? 'команды ' : 'игрока ') + name(shared.active);
        if (!settings.manualTimers && !answerLeft && el('who-answers').textContent !== message) status(message);
      }
      if (!takingTurn) clock.hidden = false;
    }
    const unsubscribe = room.subscribe(view => {
      if (view.question?.id !== questionId || done) return;
      shared = view.question;
      offset = view.now - Date.now();
      const previous = selected;
      const changed = shared.tried.length !== attempted.size;
      attempted.clear();
      for (const index of shared.tried) attempted.add(index);
      deltas.fill(0);
      if (stakeAmounts) for (const index of attempted)
        deltas[index] = window.TriviaTurnRules.stakeDelta(stakeAmounts[index], 'incorrect', auctionRules.deductOnMiss);
      winner = Number.isInteger(shared.winner) ? shared.winner : undefined;
      if (Number.isInteger(winner)) deltas[winner] = stakeAmounts ?
        window.TriviaTurnRules.stakeDelta(stakeAmounts[winner], 'correct', auctionRules.deductOnMiss) : points;
      if (shared.closed) {
        selected = null;
        if (Number.isInteger(winner)) status('Верно · ' + name(winner) + ' выбирает тему');
        else status('Без верного ответа');
        finish();
        return;
      }
      if (shared.active !== null && shared.active !== previous) giveTurn(shared.active);
      else if (shared.active === null) {
        selected = null;
        if (shared.nextTeams?.length) {
          const notice = shared.nextTeams.length === 1
            ? 'Все ошиблись. Осталась одна команда — ' + name(shared.nextTeams[0])
            : 'Все ошиблись. Команд для следующего круга: ' + shared.nextTeams.length;
          if (el('who-answers').textContent !== notice) status(notice);
        } else if (shared.round > 1 && !shared.tried.length) {
          const notice = 'Круг ' + shared.round + ' · Кто готов ответить?';
          if (shared.deadline > Date.now() + offset && el('who-answers').textContent !== notice) status(notice);
        } else if (changed) status(name(shared.tried.at(-1)) + ' · неверно. Кто отвечает дальше?');
      }
      if (teamGame && shared.active !== null) {
        const message = shared.responderId == null ? name(shared.active) + ' — капитан выбирает отвечающего'
          : name(shared.active) + ' — отвечает ' + roomMembers.find(member => member.id === shared.responderId)?.name;
        if ((settings.manualTimers || shared.answerDeadline > Date.now() + offset) && el('who-answers').textContent !== message) status(message);
      }
      refresh();
      paintClocks();
    });
    const interval = setInterval(paintClocks, 100);
    const unwatchMutations = room.onMutationChange(() => {
      if (scene !== activeScene) return;
      if (done) el('commit').disabled = questionPending || room.isMutating();
      else if (shared) refresh();
    });
    stopWatchingQuestion = () => { unsubscribe(); unwatchMutations(); clearInterval(interval); };
    if (!roomQuestionStarted) {
      startManagedQuestion(questionId, { eligible, context: questionContext(card, label, 'regular', miss) });
    }
  }

  function questionMarkup(question, image, withTimer = true, presentation) {
    const layout = image ? (presentation === 'image' ? ' clue-image-first' : ' with-photo') : '';
    const density = (question?.length ?? 0) > 280 ? ' long' : (question?.length ?? 0) > 145 ? ' medium' : '';
    const prompt = question ? '<div class="question' + density + '">' + escapeText(question) + '</div>' : '';
    return (withTimer ? timerMarkup() : '') + '<div class="clue' + layout + '">' + prompt +
      (image ? '<img class="clue-photo" src="' + escapeText(image.src) + '" alt="' + escapeText(image.alt) + '">' : '') + '</div>';
  }

  function answerMarkup(answer, questionImage, compact = false, revealed = false, answerImage = null) {
    if (!revealed) return '';
    const image = resolveAnswerImage(questionImage, answerImage);
    return '<section class="host-answer' + (compact ? ' host-answer-compact' : '') + '"><h3>Правильный ответ</h3><div class="answer">' + escapeText(answer) + '</div>' +
      (image ? '<img class="host-answer-photo" src="' + escapeText(image.src) + '" alt="' + escapeText(image.alt) + '">' : '') +
      '</section>';
  }

  function resolveAnswerImage(questionImage, answerImage) {
    return stage?.showAnswerImages && (answerImage || (questionImage && media.answers?.[questionImage.src]));
  }

  function readinessMarkup(indices, submitted, readyLabel, waitingLabel) {
    return indices.map(index => '<li class="readiness-card ' + (submitted[index] ? 'is-ready' : '') + '">' +
      avatarMarkup(profiles[index]) + '<span class="readiness-name" title="' + player(index) + '">' + player(index) + '</span>' +
      '<span class="readiness-state">' + (submitted[index] ? '✓ ' + readyLabel : '○ ' + waitingLabel) + '</span></li>').join('');
  }

  function collectStakes(label, rules, onReady, isFinal = false, context = null, restored = null) {
    const eligible = playerIndices();
    const maxStakes = game().scores.map(score => window.TriviaTurnRules.stakeLimit(score, rules));
    if (!room) {
      openQuestionDialog(heading(escapeText(label)) + '<p>Ведущий вводит записанные игроками ставки. ' +
        (isFinal ? 'Можно поставить 0 и ответить.' : 'Ставка 0 пропускает аукцион.') + '</p>' +
        '<form id="offline-stakes" class="stake">' + eligible.map(index =>
          '<label>' + player(index) + '<input name="stake-' + index + '" type="number" min="0" max="' +
          maxStakes[index] + '" step="1" value="0" required></label>').join('') + '</form>',
        '<div class="row"><button class="primary" form="offline-stakes">Открыть вопрос</button><button id="close" data-abandon-question>Назад</button></div>', isFinal ? 'final' : 'auction');
      const form = el('offline-stakes');
      form.onsubmit = event => {
        event.preventDefault();
        const stakes = eligible.map(index => form.elements.namedItem('stake-' + index).valueAsNumber);
        if (stakes.some((stake, index) => !Number.isInteger(stake) || stake < 0 || stake > maxStakes[index])) return;
        const order = isFinal ? eligible : window.TriviaTurnRules.auctionOrder(eligible, stakes);
        onReady({ eligible: order, auction: { stakes } });
      };
      return;
    }

    if (restored && !restored.view.question.auction.bidding) { onReady(restored.view.question); return; }
    const id = restored?.view.question.id ?? newQuestionId();
    activeQuestionId = id;
    openQuestionDialog(heading(escapeText(label)) +
      '<p>Игроки вводят ставки на своих устройствах. ' +
      (isFinal ? 'Можно поставить 0 и ответить.' : 'Ставка 0 пропускает аукцион.') + '</p>' +
      '<p id="bid-progress" class="readiness-progress" role="status"></p><p id="bid-warning" hidden></p><ul id="bid-readiness" class="readiness-grid"></ul>',
      '<div class="row"><button id="open-bid-question" class="primary" disabled>Открыть вопрос</button>' +
      '<button id="close" data-abandon-question>Назад</button></div>', isFinal ? 'final' : 'auction');
    present(label, 'Сделайте ставку на своём устройстве', null, 'Ожидаем ставки', null, id);
    const biddingScene = scene;
    const button = el('open-bid-question');
    const readiness = el('bid-readiness');
    let pending = false;
    let transitioning = false;
    let latestSubmitted;
    function refreshBidAction() {
      if (scene !== biddingScene) return;
      button.disabled = !latestSubmitted || pending || transitioning || room.isMutating() ||
        (isFinal && !eligible.every(index => latestSubmitted[index]));
    }

    const unsubscribe = room.subscribe(view => {
      const shared = view.question;
      if (scene !== biddingScene || shared?.id !== id) return;
      if (!shared.auction.bidding) {
        if (transitioning) return;
        transitioning = true;
        // subscribe() delivers its cached snapshot synchronously. Wait until
        // the unsubscribe handle is installed before switching scenes.
        queueMicrotask(() => {
          if (scene !== biddingScene) return;
          stopRoomQuestion();
          onReady(shared);
        });
        return;
      }
      const { submitted } = shared.auction;
      const count = eligible.filter(index => submitted[index]).length;
      const progress = 'Ставки: ' + count + ' из ' + eligible.length;
      if (el('bid-progress').textContent !== progress) el('bid-progress').textContent = progress;
      const warning = el('bid-warning');
      warning.hidden = count === eligible.length;
      const remainingMessage = isFinal ? 'Финал откроется после получения всех ставок.' :
        'Неотправленные ставки при открытии вопроса считаются пасом.';
      if (warning.textContent !== remainingMessage) warning.textContent = remainingMessage;
      const markup = readinessMarkup(eligible, submitted, 'ставка готова', 'ожидаем ставку');
      if (readiness.innerHTML !== markup) readiness.innerHTML = markup;
      latestSubmitted = submitted;
      refreshBidAction();
    });

    const unwatchMutations = room.onMutationChange(refreshBidAction);
    stopWatchingQuestion = () => { unsubscribe(); unwatchMutations(); };
    button.onclick = async () => {
      if (button.disabled) return;
      const missing = eligible.filter(index => !latestSubmitted[index]).length;
      if (!isFinal && missing && !await actionConfirmation.ask({
        title: 'Закрыть сбор ставок?',
        message: 'Не получено ставок: ' + missing + '. Участники, которые не отправят ставку до закрытия сбора, пропустят аукцион.',
        action: 'Открыть вопрос', safe: 'Продолжить сбор'
      })) return;
      if (scene !== biddingScene || button.disabled || !room.isConnected()) return;
      pending = true;
      button.disabled = true;
      if (!await room.command('auction-close', { id }) && scene === biddingScene) {
        pending = false;
        refreshBidAction();
      }
    };
    if (!restored) startManagedQuestion(id, { eligible, auction: true, final: isFinal, maxStakes, context });
  }

  function resolveQuestionImage(card) {
    return card.image === null ? undefined : (card.image || media.quiz?.[card.id]);
  }

  function openQuestionDialog(content, actions, kind = 'question') {
    open('<div class="question-content" tabindex="0" role="region" aria-label="Содержимое вопроса">' +
      content + '</div><div class="question-actions" data-cancel-kind="' + kind + '">' + actions + '</div>');
    // During mandatory submission phases the main header is hidden and inert.
    // Provide a second entry point that never closes the question or timer.
    if (room && teamGame && (el('bid-readiness') || el('final-readiness'))) {
      const controls = body.querySelector('.question-actions > .row');
      if (controls) captainManager?.attach(controls);
    }
  }

  function openAuction(card, restored = null) {
    const label = 'Аукцион · ' + (card.special.topic ?? card.title);
    collectStakes(label, auctionRules, shared => {
      const { id, eligible } = shared;
      const { stakes } = shared.auction;
      if (eligible.length) {
        const firstStake = stakes[eligible[0]];
        if (room) adjudicate(card, label, eligible, firstStake,
          auctionRules.deductOnMiss ? firstStake : 0, id, true, stakes, restored);
        else adjudicate(card, label, eligible, firstStake,
          auctionRules.deductOnMiss ? firstStake : 0, id, true, stakes);
        return;
      }
      const image = resolveQuestionImage(card);
      openQuestionDialog(heading(escapeText(label)) + '<div id="revealed-clue">' +
        answerMarkup(card.answer, image, false, true, card.answerImage) + '</div>' +
        '<p>Никто не сделал положительную ставку.</p>',
        '<button id="commit" class="primary">К игровому полю</button>', 'auction');
      present(label, card.question, image, 'Все пропустили аукцион', card.answer, id, card.presentation);
      revealAnswer();
      scene.answerImage = resolveAnswerImage(image, card.answerImage);
      publish();
      el('commit').onclick = () => commit(state.names.map(() => 0), card.id);
      if (room) {
        const auctionScene = scene;
        stopWatchingQuestion = room.onMutationChange(() => {
          if (scene === auctionScene) el('commit').disabled = room.isMutating();
        });
      }
    }, false, room ? questionContext(card, label, 'auction') : null, restored);
  }

  function openFinal(restored = null) {
    if (room && !restored && (!room.isConnected() || room.isMutating() || roomBusy || activeQuestionId || loadingRoom || intro)) return;
    if (!canOpenFinal()) return;
    const [topic, question, answer, configuredImage, finalAnswerImage] = finalForGame;
    const finalImage = configuredImage ?? media.final;
    if (game().testMode && !state.names.length) {
      stage?.play('final');
      if (room) openRoomPreview(null, true);
      else openTestPreview(topic, question, answer, finalImage, null, true, undefined, finalAnswerImage);
      return;
    }
    const label = 'Финал · ' + topic;
    collectStakes(label, finalRules, ({ id, deadline, auction }) => {
      stage?.play('final');
      if (room) openFinalAnswers(id, deadline, label, question, answer, finalImage, finalAnswerImage);
      else openOfflineFinal(label, question, answer, auction.stakes, finalImage, finalAnswerImage);
    }, true, room ? questionContext(null, label, 'final') : null, restored);
  }

  function finalActions(disabled = false) {
    return '<p id="final-review-progress" class="final-review-progress" role="status" hidden></p>' +
      '<div class="row final-controls"><button id="reveal" class="primary"' +
      (disabled ? ' disabled' : '') + '>Открыть верный ответ</button>' +
      '<button class="primary" id="commit" hidden>Подвести итоги</button>' +
      '<button id="cancel-final" data-abandon-question>Отменить финал</button></div>';
  }

  function openFinalAnswers(id, deadline, label, question, answer, finalImage, finalAnswerImage) {
    openQuestionDialog(heading(escapeText(label)) + '<section id="final-review" hidden></section>' +
      questionMarkup(question, finalImage) + '<p>Игроки отправляют ответы со своих устройств.</p>' +
      '<p id="final-readiness" class="readiness-progress" role="status"></p><ul id="final-ready-players" class="readiness-grid"></ul>',
      finalActions(true), 'final');
    present(label, question, finalImage, 'Отправьте ответ с телефона', answer, id);
    const finalScene = scene;
    const reveal = el('reveal');
    const readiness = el('final-readiness');
    let pending = false;
    let revealed = false;
    let reviewed = false;
    let allSubmitted = false;
    function refreshReveal() {
      if (scene === finalScene && !reviewed) reveal.disabled = pending || !allSubmitted || room.isMutating();
    }
    const timeouts = settings.manualTimers ? null : window.TriviaMusicEvents?.watcher((kind,key) => stage?.cue?.(kind,key));
    let offset = 0;
    let clockReady = false;
    const paintTimer = () => {
      const seconds = Math.max(0, Math.ceil((deadline - Date.now() - offset) / 1000));
      if (clockReady && !revealed && scene === finalScene) timeouts?.observe('question-timeout',id,seconds);
      el('clock').textContent = clockText(seconds);
    };
    const timer = setInterval(paintTimer, 200);
    const unsubscribe = room.subscribe(view => {
      if (scene !== finalScene || view.question?.id !== id) return;
      offset = view.now - Date.now();
      clockReady = true;
      paintTimer();
      const { submitted } = view.question.final;
      const count = submitted.filter(Boolean).length;
      const status = 'Ответы: ' + count + ' из ' + submitted.length;
      if (readiness.textContent !== status) readiness.textContent = status;
      const markup = readinessMarkup(playerIndices(), submitted, 'ответ готов', 'ожидаем ответ');
      if (el('final-ready-players').innerHTML !== markup) el('final-ready-players').innerHTML = markup;
      allSubmitted = count === submitted.length;
      refreshReveal();
      if (view.question.closed && !reviewed && !pending) loadReview();
    });
    const unwatchMutations = room.onMutationChange(refreshReveal);
    stopWatchingQuestion = () => { unsubscribe(); unwatchMutations(); clearInterval(timer); };

    async function loadReview() {
      if (reviewed || pending || scene !== finalScene) return;
      pending = true;
      reveal.disabled = true;
      revealed = true;
      clearInterval(timer);
      el('clock').hidden = true;
      revealAnswer();
      scene.answerImage = resolveAnswerImage(finalImage, finalAnswerImage);
      scene.notice = 'Ведущий проверяет ответы';
      publish();
      const saved = await room.command('recover');
      const review = saved?.view.question?.id === id && await room.command('final-review', { id });
      if (scene !== finalScene) return;
      pending = false;
      if (!review) { reveal.disabled = false; return; }
      reviewed = true;
      reveal.hidden = true;
      showFinalReview(answer, review.entries, finalImage, saved.judgments, finalAnswerImage);
    }
    reveal.onclick = async () => {
      if (pending || room.isMutating()) return;
      pending = true;
      reveal.disabled = true;
      if (!revealed) {
        revealed = await room.command('final-reveal', { id });
        if (scene !== finalScene) return;
      }
      if (scene !== finalScene) return;
      pending = false;
      if (revealed) loadReview();
      else await restoreRoom();
    };
  }

  function openOfflineFinal(label, question, answer, stakes, finalImage, finalAnswerImage) {
    openQuestionDialog(heading(escapeText(label)) + '<section id="final-review" hidden></section>' +
      questionMarkup(question, finalImage) +
      '<p>Запишите ответы. Ведущий откроет правильный ответ перед оценкой.</p>', finalActions(), 'final');
    present(label, question, finalImage, 'Запишите ответы', answer);
    startTimer(settings.manualTimers ? 0 : settings.finalSeconds);
    el('reveal').onclick = () => {
      stopTimer();
      el('clock').hidden = true;
      el('reveal').hidden = true;
      scene.clock = undefined;
      scene.ratio = undefined;
      revealAnswer();
      scene.answerImage = resolveAnswerImage(finalImage, finalAnswerImage);
      scene.notice = 'Ведущий проверяет ответы';
      publish();
      showFinalReview(answer, stakes.map(stake => ({ stake })), finalImage, [], finalAnswerImage);
    };
  }

  function showFinalReview(answer, entries, finalImage, savedJudgments = [], finalAnswerImage) {
    const panel = el('final-review');
    const finalScene = scene;
    const choices = ['correct', 'incorrect', ...(!room ? ['pass'] : [])];
    const labels = { correct: 'Верно', incorrect: 'Неверно', pass: 'Пас' };
    const judgments = entries.map(({ answer: submitted }, index) => submitted === '' ? 'pass' :
      choices.includes(savedJudgments[index]) ? savedJudgments[index] : null);
    const pending = new Set();
    const failed = new Set();
    let committing = false;
    let commitError = false;
    const scores = [...game().scores];
    const delta = index => window.TriviaTurnRules.stakeDelta(entries[index].stake, judgments[index], finalRules.deductOnMiss);
    panel.hidden = false;
    panel.innerHTML = answerMarkup(answer, finalImage, false, true, finalAnswerImage) +
      '<section class="final-judgments" aria-label="Оценка финальных ответов">' +
      entries.map(({ answer: submitted, stake }, index) => {
        const pass = submitted === '';
        const response = submitted === undefined ? '' : '<p class="final-submitted-answer">' + (pass ? 'Ответ не дан' : escapeText(submitted)) + '</p>';
        const controls = pass ? '' : '<div class="final-verdict-options" role="group" aria-label="Оценка: ' + player(index) + '">' +
          choices.map(verdict => '<button type="button" id="final-' + index + '-' + verdict + '" data-verdict="' + verdict + '" aria-pressed="false">' + labels[verdict] + '</button>').join('') + '</div>';
        return '<article class="final-verdict-row" id="final-row-' + index + '"><div class="final-verdict-heading"><strong>' + player(index) +
          '</strong><span>Ставка: ' + stake + '</span></div>' + response + '<div class="final-verdict-detail">' + controls +
          '<strong id="final-status-' + index + '" class="final-verdict-status"></strong></div>' +
          '<p id="final-delta-' + index + '" class="final-verdict-delta"></p></article>';
      }).join('') + '</section>';
    const submit = el('commit');
    const progress = el('final-review-progress');
    submit.hidden = false;
    progress.hidden = false;
    function currentScene() { return scene === finalScene && el('final-review') === panel; }
    function renderJudgments() {
      judgments.forEach((verdict, index) => {
        const change = delta(index);
        el('final-row-' + index).dataset.verdict = verdict ?? 'pending';
        el('final-status-' + index).textContent = pending.has(index) ? 'Сохранение…' : failed.has(index) ? 'Не сохранено' : labels[verdict] ?? 'Не оценён';
        el('final-delta-' + index).textContent = change === null ? 'Изменение: — · итог: —' :
          'Изменение: ' + (change > 0 ? '+' : '') + change + ' · итог: ' + (scores[index] + change);
        if (entries[index].answer !== '') for (const option of choices) {
          const button = el('final-' + index + '-' + option);
          button.setAttribute('aria-pressed', String(verdict === option));
          button.disabled = committing || pending.has(index);
        }
      });
      const count = judgments.filter(verdict => verdict !== null).length;
      submit.disabled = committing || count !== entries.length || pending.size > 0 || failed.size > 0;
      progress.textContent = (commitError ? 'Итоги не подтверждены. Проверьте связь и актуальные оценки. ' : '') + (failed.size ? 'Не удалось сохранить оценку. Повторите её после восстановления связи. ' : '') + 'Оценено: ' + count + ' из ' + entries.length +
        (committing ? ' · Подтверждение итогов…' : pending.size ? ' · Сохранение оценок…' : submit.disabled ? ' · Оцените оставшиеся ответы' : ' · Проверьте предварительные итоги');
    }
    for (const [index, entry] of entries.entries()) {
      if (entry.answer === '') continue; // accepted passes cannot be edited
      for (const verdict of choices) {
        el('final-' + index + '-' + verdict).onclick = async () => {
          if (!currentScene() || committing || pending.has(index) || (judgments[index] === verdict && !failed.has(index))) return;
          commitError = false;
          if (!room) { judgments[index] = verdict; renderJudgments(); return; }
          const expected = judgments[index];
          pending.add(index);
          renderJudgments();
          const accepted = await room.command('review-mark', { id: activeQuestionId, player: index, verdict, expected });
          if (!currentScene()) return;
          pending.delete(index);
          if (accepted) { judgments[index] = verdict; failed.delete(index); }
          else {
            failed.add(index);
            if (!pending.size) await restoreRoom();
            if (!currentScene()) return;
          }
          renderJudgments();
        };
      }
    }
    submit.onclick = async () => {
      if (!currentScene() || committing || pending.size || failed.size || judgments.includes(null) || submit.disabled) return;
      submit.disabled = true;
      if (room) {
        committing = true;
        commitError = false;
        renderJudgments();
        await commitRoom(true, judgments.slice());
        if (currentScene()) { committing = false; commitError = true; renderJudgments(); }
        return;
      }
      commit(entries.map((_, index) => delta(index)), null, true);
      showResults(true);
    };
    renderJudgments();
    if (room) room.attachStatus(el('question-network'));
  }

  function resultText(scores) {
    if (!scores.length) return 'Тестирование завершено';
    const best = Math.max(...scores);
    const leaders = playerIndices().filter(index => scores[index] === best).map(name);
    return (leaders.length === 1 ? 'Победа — ' : 'Ничья — ') + leaders.join(', ');
  }

  function showResults(celebrate = false) {
    const scores = game().scores;
    const ranking = playerIndices().sort((a, b) => scores[b] - scores[a]);
    let place = 0;
    open('<section class="stage-results"' + (ranking.length >= 2 && ranking.length <= 3 ? ' data-compact-podium' : '') + '>' + heading('Итоги игры') + '<p class="result-winners">' +
      escapeText(resultText(scores)) + '</p><ol aria-label="Итоговый рейтинг" tabindex="0">' +
      ranking.map((index, rank) => {
        if (!rank || scores[ranking[rank - 1]] !== scores[index]) place = rank + 1;
        return '<li class="' + (place <= 3 ? 'podium-place podium-' + place : '') + '"><span class="result-place">' + place + '-е</span><span class="result-name" title="' + player(index) + '">' +
          avatarMarkup(profiles[index]) + '<span>' + player(index) + '</span></span><strong>' + scores[index] + '</strong></li>';
      }).join('') + '</ol></section><button id="close">Закрыть</button>');
    present('Итоги', resultText(scores));
    if (celebrate === true) stage?.cue?.('game-end', 'results');
    el('close').onclick = close;
  }

  function showIntro(roundIndex, music = 'round-transition') {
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
    refreshBoardControls();
    publish();
    open(heading('Темы викторины') + '<div id="intro-preview"></div>');
    stage.play(music);
    const ownIntro = intro;
    dialog.oncancel = event => event.preventDefault();
    const preview = el('intro-preview');
    const showSlide = () => { if (intro === ownIntro) stage.renderIntro(preview, ownIntro); };
    showSlide();

    return new Promise(resolve => {
      const slides = setInterval(showSlide, 150);
      setTimeout(() => {
        clearInterval(slides);
        if (intro !== ownIntro) { resolve(); return; }
        dialog.oncancel = null;
        dialog.close();
        resolve();
      }, slideMs * topics.length);
    });
  }

  async function showRoundIntro(music = 'round-transition') {
    if (!stage) return;
    const quiz = state.games.quiz;
    const roundIndex = quiz.roundIndex || 0;
    const pending = showIntro(roundIndex, music);
    const ownIntro = intro;
    await pending;
    if (intro !== ownIntro) return;
    quiz.introShownRound = roundIndex;
    save();
    finishIntro();
  }

  function finishIntro() {
    intro = undefined;
    refreshBoardControls();
    stage.play('quiz');
  }

  el('players').onclick = openPlayers;
  if (el('configure-settings')) el('configure-settings').onclick = openSettings;
  if (el('configure-game')) el('configure-game').onclick = openQuestionSetup;
  el('undo').onclick = () => {
    if (room) { changeRoomBoard('undo').then(accepted => { if (accepted) { latestDeltas = []; render(); } }); return; }
    const current = game();
    latestDeltas = [];
    const previous = current.history.pop();
    if (previous) Object.assign(current, { chooser: null, ...previous });
    save();
    render();
  };
  el('reset').onclick = async () => {
    if (el('reset').disabled || dialog.open) return;
    const current = game();
    const version = boardVersion;
    if (!await actionConfirmation.ask({ title: 'Сбросить игру?',
      message: 'Все очки, сыгранные карточки, история ходов и итоги будут сброшены. Состав игроков и выбранный набор сохранятся.',
      action: 'Сбросить игру' })) return;
    if (el('reset').disabled || dialog.open || version !== boardVersion || current !== game()) return;
    if (room) { if (!await changeRoomBoard('reset')) return; }
    else state.games.quiz = fresh(state.names.length);
    latestDeltas = [];
    stage?.newGame?.();
    save();
    await showRoundIntro();
    if (room) await changeRoomBoard('intro', game().roundIndex || 0);
    render();
  };

  function createCaptainManager() {
    const panel = document.createElement('dialog');
    panel.id = 'captain-dialog';
    panel.setAttribute('aria-labelledby', 'captain-title');
    panel.innerHTML = '<div class="dialog-body"><h2 id="captain-title">Смена капитана</h2>' +
      '<p>Команда, счёт, сделанные ставки и ответы сохранятся. Финал по-прежнему ждёт всех.</p>' +
      '<form id="captain-form"><label for="captain-team-select">Команда</label><select id="captain-team-select" required></select>' +
      '<p id="captain-current"></p><label for="captain-player-select">Новый капитан</label>' +
      '<select id="captain-player-select" required></select><p id="captain-error" role="alert"></p>' +
      '<div class="row"><button id="captain-confirm" class="primary" disabled>Подтвердить смену</button>' +
      '<button id="captain-cancel" type="button">Закрыть</button></div></form></div>';
    document.body.append(panel);
    const teamSelect = el('captain-team-select');
    const playerSelect = el('captain-player-select');
    const confirm = el('captain-confirm');
    const cancel = el('captain-cancel');
    let view;
    let pending = false;
    let lastRoster = '';
    const available = () => view?.teamMode ? (view.teams ?? []).filter(team => team.members.length > 1) : [];
    const selectedTeam = () => available().find(team => String(team.id) === teamSelect.value);
    const playerName = id => view.players.find(player => player.id === id)?.name ?? 'Игрок ' + (id + 1);
    function updateButtons() {
      const possible = available().length > 0 && room.isConnected();
      el('players').textContent = view?.teamMode ? 'Капитаны' : 'Игроки';
      el('players').disabled = !possible;
      const questionButton = el('change-captain-question');
      if (questionButton) questionButton.disabled = !possible;
    }
    function syncForm(reset = false) {
      const teams = available();
      const beforeTeam = teamSelect.value;
      const beforePlayer = reset ? '' : playerSelect.value;
      teamSelect.replaceChildren(...teams.map(team => new Option(team.name, String(team.id))));
      if (teams.some(team => String(team.id) === beforeTeam)) teamSelect.value = beforeTeam;
      const team = selectedTeam();
      el('captain-current').textContent = team ? 'Текущий капитан: ' + playerName(team.captainId) : 'Нет команды, в которой можно сменить капитана.';
      const candidates = team?.members.filter(id => id !== team.captainId) ?? [];
      playerSelect.replaceChildren(new Option('Выберите участника', ''), ...candidates.map(id => new Option(playerName(id), String(id))));
      if (candidates.some(id => String(id) === beforePlayer)) playerSelect.value = beforePlayer;
      syncDisabled();
    }
    function syncDisabled() {
      const blocked = pending || !room.isConnected();
      teamSelect.disabled = blocked || !available().length;
      playerSelect.disabled = blocked || !selectedTeam();
      confirm.disabled = blocked || !selectedTeam() || playerSelect.value === '';
      cancel.disabled = pending;
    }
    teamSelect.onchange = () => syncForm(true);
    playerSelect.onchange = syncDisabled;
    cancel.onclick = () => panel.close();
    panel.oncancel = event => { if (pending) event.preventDefault(); };
    el('captain-form').onsubmit = async event => {
      event.preventDefault();
      const team = selectedTeam();
      if (pending || !team || !playerSelect.value) return;
      const playerId = Number(playerSelect.value);
      if (playerId === team.captainId || !team.members.includes(playerId)) return;
      pending = true;
      el('captain-error').textContent = '';
      syncDisabled();
      const accepted = await room.command('change-captain', { teamId: team.id, playerId, expectedCaptainId: team.captainId,
        assignmentVersion: view.assignmentVersion }, true);
      pending = false;
      if (accepted) panel.close();
      else {
        syncForm(true);
        el('captain-error').textContent = 'Не удалось сменить капитана. Проверьте связь и актуальный состав команды, затем попробуйте ещё раз.';
      }
    };
    function show() {
      if (panel.open || !available().length || !room.isConnected()) return;
      el('captain-error').textContent = '';
      syncForm(true);
      panel.showModal();
      teamSelect.focus();
    }
    return {
      isOpen: () => panel.open,
      close: () => { if (panel.open) panel.close(); },
      show,
      update(next) {
        view = next;
        updateButtons();
        // Do not rebuild the selects during routine SSE timer updates.
        const roster = JSON.stringify([view.assignmentVersion, available().map(team => [team.id, team.name, team.captainId, team.members.map(id => [id, playerName(id)])])]);
        if (roster !== lastRoster) {
          lastRoster = roster;
          if (panel.open) syncForm(true);
        } else if (panel.open) syncDisabled();
      },
      attach(controls) {
        const button = document.createElement('button');
        button.id = 'change-captain-question';
        button.type = 'button';
        button.textContent = 'Капитаны';
        button.setAttribute('aria-haspopup', 'dialog');
        button.disabled = !available().length;
        button.onclick = show;
        controls.append(button);
      },
    };
  }

  function renderJoin(container, view) {
    const addresses = view.joinAddresses ?? [];
    if (!addresses.length) {
      container.textContent = 'Подключите компьютер к локальной сети и запустите игру заново.';
      return;
    }
    const selector = addresses.length > 1
      ? '<label>Сетевой адаптер <select id="join-adapter">' + addresses.map(({ name, url }) =>
        '<option value="' + escapeText(url) + '">' + escapeText(name + ' · ' + new URL(url).hostname) + '</option>').join('') +
        '</select></label>' : '';
    container.innerHTML = '<div class="host-join-card"><h3>Подключение игроков</h3>' +
      '<p id="join-mode" role="status"></p><p id="join-url" class="join-url"></p>' +
      selector + '<div id="join-qr" aria-label="QR-код для входа"></div></div>';
    const draw = url => {
      container.querySelector('#join-url').textContent = url;
      const qr = container.querySelector('#join-qr');
      qr.replaceChildren();
      new QRCode(qr, { text: url, width: 192, height: 192, correctLevel: QRCode.CorrectLevel.M });
    };
    const select = container.querySelector('#join-adapter');
    const url = view.joinUrl || addresses[0].url;
    if (select) {
      select.value = url;
      select.onchange = () => draw(select.value);
    }
    draw(url);
    updateJoinMode(container, view);
  }

  function updateJoinMode(container, view) {
    const mode = container.querySelector('#join-mode');
    if (!mode) return;
    const closed = view.started || Boolean(view.teams?.length);
    const text = closed ? 'Только возврат в игру. Новые подключения закрыты.' :
      view.players.length >= view.settings.maxPlayers ? 'Все места заняты. QR-код — для возврата в игру.' :
      'Подключитесь к одной сети и отсканируйте QR-код.';
    if (mode.textContent !== text) mode.textContent = text;
    container.querySelector('#join-qr')?.setAttribute('aria-label', closed ? 'QR-код для возврата в игру' : 'QR-код для входа');
  }

  stage?.connect();
  if (room) {
    el('players').disabled = true;
    el('players').onclick = captainManager.show;
    el('players').setAttribute('aria-haspopup', 'dialog');
    el('lobby').hidden = false;
    el('host-game').hidden = true;
    const start = el('start-game');
    const lobbyProgress = document.createElement('div');
    lobbyProgress.className = 'lobby-progress';
    el('lobby-status').before(lobbyProgress);
    lobbyProgress.append(el('lobby-status'));
    const steps = document.createElement('ol');
    steps.id = 'lobby-steps';
    steps.setAttribute('aria-label', 'Этапы подготовки партии');
    steps.innerHTML = ['Подключение', 'Готовность', 'Команды', 'Старт'].map(label =>
      '<li>' + label + '</li>').join('');
    lobbyProgress.append(steps);
    const teamControls = document.createElement('section');
    teamControls.className = 'team-setup';
    teamControls.innerHTML = '<label for="game-mode">Режим игры</label>' +
      '<select id="game-mode" disabled><option value="individual">Индивидуально</option><option value="teams">По командам</option></select>' +
      '<div id="team-options" hidden><label for="team-count">Количество команд</label>' +
      '<input id="team-count" type="number" min="2" max="32" value="2" disabled>' +
      '<div class="row"><button id="assign-teams" type="button" disabled>Распределить команды</button>' +
      '<button id="reset-teams" type="button" hidden disabled>Открыть набор игроков</button></div>' +
      '<p id="team-setup-status" role="status"></p></div>';
    const rosterColumn = document.createElement('div');
    el('lobby-players').before(rosterColumn);
    rosterColumn.append(el('lobby-players'));
    const teamRoster = document.createElement('div');
    teamRoster.id = 'team-roster';
    teamRoster.hidden = true;
    rosterColumn.append(teamRoster);
    const launchControls = document.createElement('div');
    launchControls.className = 'lobby-launch-controls';
    start.before(launchControls);
    const startGroup = document.createElement('div');
    startGroup.className = 'lobby-start-group';
    const startReason = document.createElement('p');
    startReason.id = 'lobby-start-reason';
    startReason.setAttribute('role', 'status');
    start.setAttribute('aria-describedby', startReason.id);
    startGroup.append(startReason, start);
    launchControls.append(teamControls, startGroup);
    const modeSelect = el('game-mode');
    const teamCountInput = el('team-count');
    let updatingTeams = false;
    let starting = false;
    let lobbySetupOffered = false;
    let canStart = false;
    let connectionView;
    let lastTeamMarkup, lastLobbyMarkup;
    const lobbyBlocked = () => !connectionView || connectionView.started || !room.isConnected() ||
      updatingTeams || starting || room.isMutating();
    function lobbyRequirements(view) {
      const count = view.players.length;
      const ready = view.players.filter(player => player.ready).length;
      const assigned = view.teams?.length ?? 0;
      const minimum = view.teamMode ? Math.max(view.teamCount, view.launchSetup?.testMode && assigned ? 0 : view.settings.minPlayers) :
        view.launchSetup?.testMode ? 0 : view.settings.minPlayers;
      const configured = view.teams?.filter(team => team.configured).length ?? 0;
      const reason = count < minimum ? 'Нужно подключить ещё игроков: ' + (minimum - count) + '.' :
        ready < count ? 'Ждём готовности игроков: ' + (count - ready) + '.' :
        view.teamMode && assigned !== view.teamCount ? 'Распределите игроков по командам.' :
        view.teamMode && configured !== assigned ? 'Ждём оформления команд капитанами: ' + (assigned - configured) + '.' : '';
      return { count, ready, minimum, assigned, configured, reason };
    }
    async function updateLobby(action, payload = {}, warning) {
      if (lobbyBlocked() || actionConfirmation.isOpen()) return;
      const base = connectionView;
      if (warning && !await actionConfirmation.ask(warning)) { syncLobby(connectionView, true); return; }
      if (lobbyBlocked() || base.roomId !== connectionView.roomId || base.lobbyVersion !== connectionView.lobbyVersion) {
        el('room-note').textContent = 'Состояние лобби изменилось. Проверьте состав и повторите действие.';
        syncLobby(connectionView, true);
        return;
      }
      updatingTeams = true;
      syncLobby(connectionView, true);
      await room.command(action, { ...payload, expectedLobbyVersion: base.lobbyVersion });
      updatingTeams = false;
      syncLobby(connectionView, true);
    }
    function changeMode() {
      const count = teamCountInput.valueAsNumber;
      if (!Number.isInteger(count) || count < 2 || count > Number(teamCountInput.max)) {
        teamCountInput.value = String(connectionView?.teamCount ?? 2);
        return;
      }
      const enabled = modeSelect.value === 'teams';
      if (!connectionView || (enabled === connectionView.teamMode && count === connectionView.teamCount)) return;
      updateLobby('team-mode', { enabled, count }, connectionView.teams?.length ? {
        title: 'Изменить режим или число команд?', message: 'Текущее распределение, названия и аватары команд будут сброшены. Набор игроков откроется; готовность участников сохранится.',
        action: 'Изменить и сбросить команды', safe: 'Оставить команды'
      } : null);
    }
    modeSelect.onchange = teamCountInput.onchange = changeMode;
    el('assign-teams').onclick = () => updateLobby('assign-teams', {}, connectionView?.teams?.length ? {
      title: 'Перераспределить игроков?', message: 'Команды и капитаны будут выбраны заново. Названия и аватары текущих команд будут сброшены. Все игроки останутся в лобби.',
      action: 'Перераспределить', safe: 'Оставить команды'
    } : null);
    el('reset-teams').onclick = () => updateLobby('reset-teams', {}, {
      title: 'Открыть набор игроков?', message: 'Распределение, названия и аватары команд будут сброшены. Все участники и их готовность сохранятся; можно будет подключить новых игроков.',
      action: 'Открыть набор', safe: 'Оставить команды'
    });
    function removeButton(profile) {
      return '<button class="lobby-remove" type="button" data-remove-player="' + profile.id + '" aria-label="Удалить игрока ' + escapeText(profile.name) + '">Удалить</button>';
    }
    rosterColumn.addEventListener('click', event => {
      const button = event.target.closest('button[data-remove-player]');
      if (!button || button.disabled || lobbyBlocked()) return;
      const player = connectionView.players.find(profile => profile.id === Number(button.dataset.removePlayer));
      if (!player) return;
      const assigned = connectionView.teams?.length;
      updateLobby('remove-player', { playerId: player.id }, {
        title: 'Удалить игрока «' + player.name + '»?', message: 'Игрок потеряет подключение и освободит место в лобби. Остальные игроки и их готовность сохранятся.' +
          (assigned ? ' Распределение, названия и аватары всех команд будут сброшены; набор откроется.' : ''),
        action: 'Удалить игрока', safe: 'Оставить игрока'
      });
    });
    function syncLobby(view, resetInputs = false) {
      if (!view) return;
      const { count, ready, minimum, assigned, configured, reason } = lobbyRequirements(view);
      const blocked = lobbyBlocked();
      canStart = !reason;
      modeSelect.value = view.teamMode ? 'teams' : 'individual';
      modeSelect.disabled = teamCountInput.disabled = blocked;
      if (resetInputs || document.activeElement !== teamCountInput) teamCountInput.value = String(view.teamCount ?? 2);
      teamCountInput.max = String(view.settings.maxPlayers);
      el('team-options').hidden = !view.teamMode;
      el('team-roster').hidden = !assigned;
      el('lobby-players').hidden = assigned;
      el('assign-teams').disabled = blocked || count < minimum || ready !== count;
      el('assign-teams').textContent = assigned ? 'Перераспределить' : 'Распределить команды';
      el('reset-teams').hidden = !assigned;
      el('reset-teams').disabled = blocked;
      el('team-setup-status').textContent = assigned
        ? 'Капитаны оформили команды: ' + configured + ' из ' + assigned + '. Подключение новых игроков закрыто.'
        : count < minimum || ready < count ? reason : 'Все готовы. Распределите игроков случайным образом.';
      const markup = (view.teams || []).map(team => '<section class="team-roster-card">' + avatarMarkup(team) +
        '<strong>' + escapeText(team.name) + '</strong><span>' + (team.configured ? 'Готова' : 'Ожидает капитана') + '</span>' +
        '<ul>' + team.members.map(id => view.players.find(profile => profile.id === id)).filter(Boolean).map(profile =>
          '<li><span>' + escapeText(profile.name) + (profile.id === team.captainId ? ' (капитан)' : '') + '</span>' + removeButton(profile) + '</li>').join('') + '</ul></section>').join('');
      if (lastTeamMarkup !== markup) { el('team-roster').innerHTML = markup; lastTeamMarkup = markup; }
      const lobbyMarkup = assigned ? '' : view.players.map(profile => '<li class="readiness-card ' + (profile.ready ? 'is-ready' : '') + '">' +
        avatarMarkup(profile) + '<span class="readiness-name" title="' + escapeText(profile.name) + '">' + escapeText(profile.name) + '</span>' +
        '<span class="readiness-state">' + (profile.ready ? '✓ готов' : '○ ждём') + '</span>' + removeButton(profile) + '</li>').join('');
      if (lastLobbyMarkup !== lobbyMarkup) { el('lobby-players').innerHTML = lobbyMarkup; lastLobbyMarkup = lobbyMarkup; }
      for (const button of rosterColumn.querySelectorAll('[data-remove-player]')) button.disabled = blocked || !Number.isSafeInteger(view.lobbyVersion);
      const statusText = (view.launchSetup?.testMode ? 'Тестовый режим · можно без игроков · ' : '') +
        'Готовы ' + ready + ' из ' + count + ' · мест ' + count + ' из ' + view.settings.maxPlayers;
      if (el('lobby-status').textContent !== statusText) el('lobby-status').textContent = statusText;
      const phase = count < minimum ? 0 : ready < count ? 1 : view.teamMode && reason ? 2 : 3;
      [...steps.children].forEach((step, index) => {
        const skipped = index === 2 && !view.teamMode;
        step.dataset.state = skipped ? 'skipped' : index < phase ? 'done' : index === phase ? 'current' : 'waiting';
        if (!skipped && index === phase) step.setAttribute('aria-current', 'step');
        else step.removeAttribute('aria-current');
      });
      start.disabled = blocked || !canStart;
      const startText = !room.isConnected() ? 'Нет связи с сервером.' : starting ? 'Запускаем игру…' :
        updatingTeams || room.isMutating() ? 'Сохраняем изменения…' : reason || 'Все готовы к старту.';
      if (startReason.textContent !== startText) startReason.textContent = startText;
      updateJoinMode(el('lobby-join'), view);
    }
    const joinToggle = el('join-toggle');
    joinToggle.onclick = () => {
      if (!connectionView) return;
      open(heading('Переподключение к игре') + '<div id="rejoin-card"></div><button id="close">Закрыть</button>');
      el('close').onclick = close;
      renderJoin(el('rejoin-card'), connectionView);
    };
    start.onclick = async () => {
      if (lobbyBlocked() || !canStart || actionConfirmation.isOpen()) return;
      const base = connectionView;
      starting = true;
      syncLobby(connectionView);
      stage?.newGame?.();
      start.disabled = true;
      if (stage && !connectionView?.launchSetup?.startFinal) await showIntro(0, 'opening');
      if (hostInitialized) return;
      if (base.roomId === connectionView.roomId && base.lobbyVersion === connectionView.lobbyVersion &&
          room.isConnected() && !lobbyRequirements(connectionView).reason) {
        if (await room.command('start', { expectedLobbyVersion: base.lobbyVersion })) return;
      } else el('room-note').textContent = 'Лобби изменилось во время заставки. Проверьте готовность и повторите старт.';
      starting = false;
      syncLobby(connectionView, true);
      if (intro) finishIntro();
      publish();
    };
    room.onMutationChange(() => {
      refreshBoardControls();
      if (connectionView && !connectionView.started) syncLobby(connectionView);
    });
    room.onConnectionChange(() => {
      refreshBoardControls();
      if (el('configure-settings')) el('configure-settings').disabled = !connectionView || !room.isConnected() || connectionView.started;
      if (el('configure-game')) el('configure-game').disabled = !canEditQuestionSetup();
      if (connectionView) captainManager.update(connectionView);
      if (!connectionView || !connectionView.started) {
        syncLobby(connectionView);
        if (!connectionView) start.disabled = true;
      }
    });
    room.subscribe(view => {
      connectionView = view;
      latestRoomView = view;
      captainManager.update(view);
      joinToggle.disabled = !view.started || !view.joinAddresses?.length;
      if (!view.started && !el('lobby-join').firstElementChild && view.joinAddresses?.length) renderJoin(el('lobby-join'), view);
      teamGame = view.teamMode === true;
      roomMembers = view.players;
      profiles = teamGame && view.started ? view.teams : view.players;
      settings = view.settings;
      stage?.applyLaunchMusic?.(view.launchSetup?.musicTracks, view.roomId);
      if (!view.started && needsLaunchSetup(view)) {
        const { setId } = view.launchSetup;
        applyQuestionSetup(setId, null, view.roomId);
        render();
      }
      if (el('configure-settings')) el('configure-settings').disabled = !room.isConnected() || Boolean(view.started);
      if (el('configure-game')) el('configure-game').disabled = !canEditQuestionSetup();
      if (!view.started) {
        loadingRoom = false;
        if (bankMode && !questionSetup && !view.launchSetup && !lobbySetupOffered && !new URLSearchParams(location.search).has('launcher')) {
          lobbySetupOffered = true;
          openQuestionSetup();
        }
        syncLobby(view);
        return;
      }
      if (hostInitialized) {
        if (!roomBusy && (view.boardVersion > boardVersion ||
            view.boardVersion === boardVersion && (view.question?.id ?? undefined) !== activeQuestionId)) restoreRoom();
        return;
      }
      if (roomBusy) return;
      const openingShown = Boolean(intro);
      if (openingShown) finishIntro();
      // A launcher can already have started when this browser first loads.
      if (view.boardVersion === undefined && needsLaunchSetup(view)) {
        applyQuestionSetup(view.launchSetup.setId, null, view.roomId);
      }
      loadingRoom = true;
      restoreRoom(true).then(accepted => {
        if (accepted && openingShown && !activeQuestionId) changeRoomBoard('intro', 0).then(() => render());
      });
    });
    room.onReconnect(() => {
      const recover = () => { if (roomBusy) setTimeout(recover, 200); else if (hostInitialized) restoreRoom(); };
      recover();
    });
  } else if (stage) {
    const introButton = document.createElement('button');
    introButton.textContent = 'Показать темы';
    introButton.setAttribute('aria-haspopup', 'dialog');
    el('sound').before(introButton);
    introButton.onclick = async () => {
      await showRoundIntro();
      publish();
    };
  }
  if (document.fullscreenEnabled && document.documentElement.requestFullscreen) {
    el('fullscreen').disabled = false;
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
  describeShortcuts(boardShortcuts);
  const helpButton = document.createElement('button');
  helpButton.id = 'host-help';
  helpButton.textContent = 'Справка';
  helpButton.setAttribute('aria-haspopup', 'dialog');
  el('sound').before(helpButton);
  helpButton.onclick = () => {
    const help = document.createElement('dialog');
    help.className = 'host-help-dialog';
    help.setAttribute('aria-labelledby', 'host-help-title');
    help.innerHTML = '<h2 id="host-help-title">Справка ведущего</h2>' +
      '<dl><dt>Подключение</dt><dd>Покажите QR-код. Дождитесь игроков в списке и начните игру. В командном режиме капитаны подтвердят состав.</dd>' +
      '<dt>Вопрос</dt><dd>Выберите карточку. После сигнала игрока отметьте верный (Y) или неверный (N) ответ. Раскройте ответ (R) и подтвердите результат (C), когда действие доступно.</dd>' +
      '<dt>Финал</dt><dd>Дождитесь ставок и ответов, раскройте решение, оцените ответы и подтвердите итоги.</dd>' +
      '<dt>Если связь пропала</dt><dd>Не начисляйте баллы повторно. Дождитесь восстановления подключения; текущий вопрос в сетевой игре восстановится.</dd>' +
      '<dt>Управление</dt><dd>M — звук, F — полный экран на поле, Esc — выход или подтверждение отмены. В полях ввода горячие клавиши не действуют.</dd>' +
      '<dt>Пробный запуск</dt><dd>В настройках игры включите тестовый режим, чтобы проверить вопросы и финал без игроков.</dd></dl>' +
      '<form method="dialog"><button class="primary" autofocus>Закрыть</button></form>';
    document.body.append(help);
    help.onclose = () => help.remove();
    help.showModal();
  };
  if (bankMode) activateRounds(rounds);
  window.addEventListener('trivia-appearance-change', render);
  render();
  const configuredInLauncher = room && new URLSearchParams(location.search).has('launcher');
  if (el('configure-game')) el('configure-game').disabled = !canEditQuestionSetup();
  if (bankMode && !questionSetup && !configuredInLauncher && !room) openQuestionSetup();
}

