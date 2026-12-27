'use strict';

{
  const el = id => document.getElementById(id);
  const network = window.TriviaNetwork;
  let events;
  let connected = false;
  let view;
  let identity;
  let removedNotice = false;
  let busy = false;
  let pendingAction;
  let pendingMessage = '';
  let unconfirmed;
  let pendingJoin;
  let offset = 0;
  let lastQuestionId;
  let lastAnsweringId;
  const storageKey = 'polnoch-player';
  const receiptKey = storageKey + ':receipt';
  const readingKey = storageKey + ':read-question';
  const reading = el('read-question');
  try { reading.checked = localStorage.getItem(readingKey) === 'true'; } catch {}
  reading.onchange = () => {
    try { localStorage.setItem(readingKey, String(reading.checked)); } catch {}
    render();
  };
  let receipt;
  try { receipt = JSON.parse(localStorage.getItem(receiptKey)); } catch {}
  if (!receipt) try { receipt = JSON.parse(sessionStorage.getItem(receiptKey)); } catch {}
  const join = el('join');
  const joinButton = join.querySelector('button');
  const nickname = el('nickname');
  const nameHint = document.createElement('span');
  nameHint.id = 'nickname-hint';
  join.querySelector('label[for="nickname"]').append(nameHint);
  nickname.setAttribute('aria-describedby', nameHint.id);
  const joinHelp = document.createElement('p');
  joinHelp.className = 'join-help';
  joinHelp.hidden = true;
  join.prepend(joinHelp);
  const avatarPicker = join.querySelector('.avatar-picker');
  const avatarLegend = avatarPicker.querySelector('legend');
  const bidInput = el('bid');
  const bidPreview = document.createElement('p');
  bidPreview.id = 'bid-preview';
  bidPreview.setAttribute('aria-live', 'polite');
  el('bid-form').append(bidPreview);
  bidInput.setAttribute('aria-describedby', bidPreview.id);
  const avatars = [
    ['gnome', 'Факел'],
    ['winter-wizard', 'Заколдованный меч'],
    ['elf', 'Зелье удачи'],
    ['dragon', 'Дракончик'],
    ['owl', 'Сова-библиотекарь'],
    ['innkeeper', 'Мимик-сундучок'],
    ['bard', 'Волшебная лира'],
    ['knight', 'Щит с улыбкой'],
    ['cat', 'Кот-маг'],
    ['fox', 'Лисёнок-алхимик'],
    ['raven', 'Ворон-оракул'],
    ['alchemist', 'Колба с искрами'],
    ['snowman', 'Милый призрак'],
    ['nutcracker', 'Маленький голем'],
    ['gingerbread', 'Пряничный дракончик'],
    ['star-fairy', 'Звёздная фея'],
    ['deer', 'Лунный олень'],
    ['goblin', 'Грибной гном'],
    ['phoenix', 'Птенец-феникс'],
    ['tavern-ghost', 'Летающий гримуар']
  ];
  const avatarChoices = new Map();
  const details = document.querySelector('.controller-details');
  const actions = document.querySelector('.controller-actions');
  // Keep live phase and deadlines above optional, scrollable question content.
  const phasePanel = document.createElement('div');
  phasePanel.className = 'player-phase';
  details.before(phasePanel);
  phasePanel.append(el('status'), el('player-clock'));
  const teamInfo = document.createElement('p');
  teamInfo.id = 'team-info';
  teamInfo.hidden = true;
  details.prepend(teamInfo);
  const teamForm = document.createElement('form');
  teamForm.id = 'team-profile-form';
  teamForm.className = 'stake';
  teamForm.hidden = true;
  teamForm.innerHTML = '<label for="team-name">Название команды</label><input id="team-name" maxlength="28" required>' +
    '<label for="team-avatar">Аватар команды</label><select id="team-avatar"></select>' +
    '<img id="team-avatar-preview" class="profile-avatar" alt="Выбранный аватар">' +
    '<button class="primary">Сохранить команду</button>';
  actions.prepend(teamForm);
  for (const [id, name] of avatars) el('team-avatar').add(new Option(name, id));
  const previewTeamAvatar = () => { el('team-avatar-preview').src = '/core/assets/avatars/' + el('team-avatar').value + '.svg'; };
  el('team-avatar').onchange = previewTeamAvatar;
  const responderForm = document.createElement('form');
  responderForm.id = 'team-responder-form';
  responderForm.className = 'stake';
  responderForm.hidden = true;
  responderForm.innerHTML = '<label for="team-responder">Кто отвечает?</label><select id="team-responder" required></select>' +
    '<button class="primary">Назначить отвечающего</button>';
  details.insertBefore(responderForm, el('player-prompt'));
  let teamKey;
  const ownTeam = () => view?.teams?.find(team => team.members.includes(identity?.id));
  const playerById = id => view?.players.find(player => player.id === id);
  const ownPlayer = () => identity && view && identity.roomId === view.roomId ? playerById(identity.id) : undefined;
  const competitorId = () => view?.teamMode ? ownTeam()?.id : view?.players.findIndex(player => player.id === identity?.id);
  let selectedAvatar = 'gnome';
  const avatarOptions = el('avatar-options');
  for (const [id, name] of avatars) {
    const label = document.createElement('label');
    label.className = 'avatar-choice';
    label.title = name;
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'avatar';
    input.value = id;
    input.setAttribute('aria-label', name);
    input.checked = id === selectedAvatar;
    input.onchange = () => { selectedAvatar = id; render(); };
    const image = document.createElement('img');
    image.src = '/core/assets/avatars/' + id + '.svg';
    image.alt = '';
    image.loading = 'lazy';
    label.append(input, image);
    avatarOptions.append(label);
    avatarChoices.set(id, input);
  }
  try { identity = JSON.parse(localStorage.getItem(storageKey)); } catch {}
  if (!identity) {
    try { identity = JSON.parse(sessionStorage.getItem(storageKey)); } catch {}
    if (identity) rememberIdentity(identity);
  }

  function rememberIdentity(result) {
    identity = result;
    removedNotice = false;
    try { localStorage.setItem(storageKey, JSON.stringify(identity)); } catch {}
    try { sessionStorage.setItem(storageKey, JSON.stringify(identity)); } catch {}
  }

  function forgetRemovedIdentity() {
    const removed = identity;
    if (!removed) return;
    for (const name of ['localStorage', 'sessionStorage']) {
      try {
        const storage = window[name];
        const saved = JSON.parse(storage.getItem(storageKey));
        if (saved?.roomId === removed.roomId && saved.id === removed.id) storage.removeItem(storageKey);
      } catch {}
    }
    identity = undefined;
    receipt = undefined;
    pendingJoin = undefined;
    removedNotice = true;
    try { sessionStorage.removeItem(receiptKey); } catch {}
    try {
      const saved = JSON.parse(localStorage.getItem(receiptKey));
      if (saved?.roomId === removed.roomId && saved.playerId === removed.id) localStorage.removeItem(receiptKey);
    } catch {}
  }

  function rememberReceipt(id, field, value) {
    if (!identity) return;
    const owner = { roomId: identity.roomId, playerId: identity.id, questionId: id };
    const previous = currentReceipt(id);
    receipt = { ...previous, ...owner, [field]: value };
    try { sessionStorage.setItem(receiptKey, JSON.stringify(receipt)); } catch {}
    try { localStorage.setItem(receiptKey, JSON.stringify(receipt)); } catch {}
    render();
  }

  function currentReceipt(id) {
    return identity && receipt?.roomId === identity.roomId && receipt.playerId === identity.id &&
      receipt.questionId === id ? receipt : {};
  }

  const secondsLeft = (deadline, now) => Number.isFinite(deadline) ? Math.max(0, Math.ceil((deadline - now) / 1000)) : null;
  const formatClock = seconds => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  function clocksFor(question, now) {
    if (!question || question.closed || question.auction?.bidding) return '';
    if (question.active != null) {
      const answerLeft = secondsLeft(question.answerDeadline, now);
      const answer = answerLeft === null ? '' : 'Ответ: ' + formatClock(answerLeft);
      const paused = !question.auction && Number.isFinite(question.remaining)
        ? 'Вопрос: ' + formatClock(Math.max(0, Math.ceil(question.remaining / 1000))) + ' · пауза' : '';
      return [answer, paused].filter(Boolean).join('  |  ');
    }
    const left = secondsLeft(question.deadline, now);
    return left === null ? '' : (question.final ? 'Финал: ' : 'Вопрос: ') + formatClock(left) + (left === 0 ? ' · сигнал' : '');
  }

  function render() {
    if (!view) return;
    const setHeading = el('set-title');
    if (setHeading && view.setName && setHeading.textContent !== view.setName) {
      setHeading.textContent = view.setName;
      document.title = view.setName + ' · пульт игрока';
    }
    const player = ownPlayer();
    if (identity?.roomId === view.roomId && !player) forgetRemovedIdentity();
    const team = player && ownTeam();
    const captain = !view.teamMode || team?.captainId === player?.id;
    const contestant = team?.id ?? (player ? view.players.indexOf(player) : undefined);
    const full = view.players.length >= view.settings.maxPlayers;
    const closedRegistration = view.started || Boolean(view.teams?.length);
    if (pendingJoin && (pendingJoin.wire.roomId !== view.roomId || Date.now() >= pendingJoin.expires || player)) pendingJoin = undefined;
    join.hidden = Boolean(player);
    const returnOnly = closedRegistration || full;
    const normalizedName = nickname.value.trim().replace(/\s+/g, ' ');
    const saved = view.players.find(profile => profile.name.toLowerCase() === normalizedName.toLowerCase());
    const teamReturnBlocked = view.teamMode && returnOnly && !pendingJoin;
    const duplicate = view.teamMode && Boolean(saved) && !pendingJoin;
    const unknownReturn = returnOnly && normalizedName && !saved && !pendingJoin;
    joinButton.disabled = !connected || busy || teamReturnBlocked || duplicate || Boolean(unknownReturn);
    joinButton.textContent = pendingJoin ? 'Подтвердить подключение' : (returnOnly || saved) ? 'Вернуться в игру' : 'Присоединиться';
    nickname.disabled = Boolean(pendingJoin);
    joinHelp.hidden = !teamReturnBlocked;
    joinHelp.textContent = teamReturnBlocked ? 'Набор закрыт. Откройте ссылку в том же браузере, где вы подключались. Если профиль потерян, обратитесь к ведущему.' : '';
    nickname.hidden = teamReturnBlocked;
    join.querySelector('label[for="nickname"]').hidden = teamReturnBlocked;
    joinButton.hidden = teamReturnBlocked;
    avatarPicker.hidden = returnOnly && !pendingJoin;
    join.dataset.mode = teamReturnBlocked ? 'closed' : returnOnly && !pendingJoin ? 'return' : 'join';
    const hint = duplicate ? 'Имя уже занято. Используйте другой вариант или вернитесь в прежнем браузере.' :
      unknownReturn ? 'В этой партии нет такого имени.' : returnOnly ? 'Введите имя, использованное при входе.' :
      saved ? 'Найден существующий профиль. Возвращайтесь только в свой.' : 'До 28 символов.';
    if (nameHint.textContent !== hint) nameHint.textContent = hint;
    nickname.setAttribute('aria-invalid', String(Boolean(duplicate || unknownReturn)));
    el('controls').hidden = !player;
    const connection = !connected ? 'Связь потеряна. Переподключаемся…' :
      busy ? pendingMessage : pendingJoin ? 'Подключение не подтверждено. Повторите с тем же запросом.' : !player && removedNotice ? 'Ведущий удалил вас из лобби. Если набор открыт, можно подключиться заново.' : !player && view.started ? 'Игра уже началась. Укажите имя, которое вводили при входе.' :
        !player && full ? 'Все места заняты. Чтобы вернуться, укажите своё имя.' : player ? 'На связи' : '';
    if (el('connection').textContent !== connection) el('connection').textContent = connection;
    el('connection').dataset.state = !connected ? 'offline' : busy ? 'pending' : 'online';
    if (!player) {
      if (connected && !busy && !pendingJoin && view.teamMode && (view.started || view.teams?.length)) {
        el('connection').textContent = removedNotice ? 'Ведущий удалил вас из лобби. Новые подключения закрыты.' : 'Команды сформированы. Для возврата откройте игру в том же браузере.';
        join.querySelector('button').disabled = true;
      }
      const selected = avatarChoices.get(saved?.avatarId ?? selectedAvatar);
      if (selected) selected.checked = true;
      for (const option of avatarChoices.values()) option.disabled = Boolean(saved || pendingJoin);
      const avatarLabel = 'Аватарка: ' + (avatars.find(([id]) => id === selected?.value)?.[1] || 'Выберите аватарку');
      if (avatarLegend.textContent !== avatarLabel) avatarLegend.textContent = avatarLabel;
      return;
    }
    el('identity').textContent = player.name;
    teamInfo.hidden = !team;
    if (team) {
      const roster = team.members.map(id => playerById(id)?.name + (id === team.captainId ? ' (капитан)' : '')).join(', ');
      teamInfo.textContent = team.name + (captain ? ' · Вы капитан' : '') + ': ' + roster;
      const key = [view.roomId, view.assignmentVersion, team.id, team.captainId, view.question?.id, view.question?.round, ...team.members].join(':');
      if (key !== teamKey) {
        teamKey = key;
        el('team-name').value = team.name;
        el('team-avatar').value = team.avatarId;
        previewTeamAvatar();
        el('team-responder').replaceChildren(...team.members.filter(id => !view.question?.usedResponders?.includes(id)).map(id => new Option(playerById(id)?.name ?? 'Игрок', String(id))));
      }
    } else teamKey = undefined;
    teamForm.hidden = !team || !captain || view.started;
    for (const field of teamForm.elements) field.disabled = !connected || busy;
    responderForm.hidden = true;
    const display = view.display;
    const scene = display?.scene;
    const scores = display?.scores || [];
    const score = scores[contestant]?.[1] ?? 0;
    el('personal-score').textContent = score + ' очков';
    el('personal-rank').textContent = view.started && scores.length
      ? (1 + scores.filter(([, value]) => value > score).length) + '-е место' : '';
    const heading = [display?.roundTitle, scene?.label]
      .filter(Boolean).join(' — ');
    const gameInfo = el('game-info');
    const answer = scene?.answerRevealed === true ? scene.answer : '';
    const answerPanel = el('revealed-answer');
    answerPanel.hidden = !answer;
    if (answer && answerPanel.textContent !== 'Верный ответ: ' + answer) {
      answerPanel.textContent = 'Верный ответ: ' + answer;
    }
    const profileAvatar = el('profile-avatar');
    profileAvatar.src = '/core/assets/avatars/' + (team ?? player).avatarId + '.svg';
    profileAvatar.style.setProperty('--profile-color', (team ?? player).color);
    profileAvatar.alt = player.name + ' — выбранная аватарка';
    el('ready').hidden = view.started || Boolean(team);
    el('ready').disabled = !connected || busy;
    el('ready').textContent = player.ready ? 'Отменить готовность' : 'Готов';
    el('ready').setAttribute('aria-pressed', String(player.ready));
    el('buzz').hidden = !view.started;
    if (!view.started) {
      el('player-prompt').hidden = true;
      el('player-clock').hidden = true;
      if (gameInfo.textContent !== heading) gameInfo.textContent = heading;
      const status = el('status');
      const message = player.ready ? 'Вы готовы. Ждём ведущего.' : 'Нажмите, когда будете готовы.';
      const teamMessage = team ? (team.configured ? 'Команда готова. Ждём начала игры.' : captain ? 'Выберите название и аватар команды.' : 'Капитан оформляет вашу команду.') : message;
      if (status.textContent !== teamMessage) status.textContent = teamMessage;
      status.dataset.state = 'waiting';
      return;
    }
    const question = view.question;
    const auction = question?.auction;
    const final = question?.final;
    const finalForm = el('final-answer-form');
    const finalInput = el('final-answer');
    const bidForm = el('bid-form');
    const bidding = Boolean(auction?.bidding);
    const eligible = question?.eligible.includes(contestant);
    const confirmation = currentReceipt(question?.id);
    if (question?.id !== lastQuestionId) {
      lastQuestionId = question?.id;
      el('error').textContent = '';
      bidInput.value = '0';
      finalInput.value = '';
    }
    const bidAccepted = bidding && eligible && (Boolean(auction.submitted[contestant]) || confirmation.bid !== undefined);
    bidForm.hidden = !bidding || !eligible || bidAccepted || !captain;
    const finalOpen = final && eligible && !bidding && !question.closed && scene?.questionId === question.id;
    const finalAccepted = final && (Boolean(final.submitted[contestant]) || confirmation.passed !== undefined);
    finalForm.hidden = !finalOpen || finalAccepted || !captain;
    for (const field of finalForm.elements) field.disabled = !finalOpen || finalAccepted || !captain || !connected || busy;
    const buzz = el('buzz');
    // A bid/answer form replaces the primary slot only while it is actionable.
    // All other phases keep a disabled, explicitly labelled slot in place.
    buzz.hidden = !bidForm.hidden || !finalForm.hidden;
    if (bidding && eligible) {
      const submitted = bidAccepted;
      const maxStake = auction.maxStakes[contestant] ?? 0;
      bidInput.max = String(maxStake);
      const limit = el('bid-limit');
      const range = '0–' + maxStake;
      if (limit.textContent !== range) limit.textContent = range;
      bidInput.disabled = submitted || !captain || !connected || busy;
      for (const button of bidForm.querySelectorAll('button')) button.disabled = submitted || !captain || !connected || busy;
      const stake = bidInput.valueAsNumber;
      const valid = Number.isSafeInteger(stake) && stake >= 0 && stake <= maxStake;
      const preview = !valid ? 'Введите целое число от 0 до ' + maxStake + '.' :
        'Ставка: ' + stake + (stake > 0 ? (auction.deductOnMiss === false ? ' · При ошибке 0' : ' · При ошибке −' + stake) :
          ' · ' + (final ? 'Можно ответить без риска.' : 'Пас — без участия в аукционе.'));
      if (bidPreview.textContent !== preview) bidPreview.textContent = preview;
      bidInput.setAttribute('aria-invalid', String(!valid));
      bidForm.querySelector('button.primary').disabled = !valid || submitted || !captain || !connected || busy;
    }
    const now = Date.now() + offset;
    const used = question?.usedResponders?.includes(player.id);
    const canBuzz = (!used || captain) && question && !auction && !bidding && !question.closed && question.active === null &&
      question.eligible.includes(contestant) && !question.tried.includes(contestant);
    buzz.disabled = !canBuzz || !connected || busy;
    let status = 'Ждём вопрос';
    let slot = 'Ждём вопрос';
    let phase = 'waiting';
    const clockText = view.settings.manualTimers ? '' : clocksFor(question, now);
    if (bidding && eligible) {
      status = bidAccepted
        ? 'Ставка принята' + (confirmation.bid === undefined ? '' : ' · ' + confirmation.bid)
        : 'Сделайте ставку';
      slot = bidAccepted ? 'Ставка принята' : 'Ожидаем ставки';
      if (bidAccepted) phase = 'accepted';
    } else if (final) {
      if (question.closed) status = slot = 'Ведущий проверяет ответы';
      else if (finalAccepted) { status = slot = confirmation.passed ? 'Пас принят' : 'Ответ принят'; phase = 'accepted'; }
      else if (finalOpen) {
        const seconds = secondsLeft(question.deadline, now);
        status = view.settings.manualTimers || seconds ? 'Введите ответ или выберите «Пас»' : 'Время вышло. Отправьте ответ или нажмите «Пас».';
        slot = 'Ожидаем ответ';
      }
    } else if (question) {
      if (question.closed) status = slot = 'Вопрос завершён';
      else if (question.nextTeams?.length) {
        status = 'Ведущий решает, продолжать ли вопрос';
        slot = 'Круг завершён';
      } else if (question.active === contestant) {
        const expired = !view.settings.manualTimers && secondsLeft(question.answerDeadline, now) === 0;
        phase = expired ? 'expired' : 'answering';
        slot = expired ? 'Ждём оценки' : auction ? 'Ваша очередь' : team ? 'Заявка команды принята' : 'Заявка принята';
        status = expired ? 'Время ответа вышло. Ждём решения ведущего.' : team ? 'Ваша команда отвечает' : 'Вы отвечаете';
        if (team && expired && question.responderId != null)
          slot = question.responderId === player.id ? 'Вы отвечаете' : 'Отвечает ' + playerById(question.responderId)?.name;
        if (team && !expired) {
          if (question.responderId == null) {
            responderForm.hidden = !captain;
            status = captain ? 'Выберите отвечающего' : 'Капитан выбирает отвечающего';
          }
          else if (question.responderId === player.id) status = 'Вы отвечаете за команду';
          else status = 'За команду отвечает ' + (playerById(question.responderId)?.name ?? 'участник');
        }
      } else if (question.tried.includes(contestant)) {
        status = team ? 'Ваша команда уже отвечала в этом круге' : 'Вы уже ответили на этот вопрос';
        slot = 'Попытка использована';
        phase = 'tried';
      } else if (question.active != null) {
        const other = (view.teamMode ? view.teams : view.players)[question.active]?.name ?? 'другой участник';
        const expired = !view.settings.manualTimers && secondsLeft(question.answerDeadline, now) === 0;
        slot = expired ? 'Ждём оценки' : team ? 'Отвечает другая команда' : 'Отвечает другой игрок';
        status = expired ? 'Время ответа вышло. Ждём решения ведущего.' :
          (team ? 'Отвечает другая команда: ' : 'Отвечает ') + other;
      } else if (auction && eligible) status = slot = 'Ожидайте своей очереди';
      else if (canBuzz) {
        phase = view.settings.manualTimers || question.deadline > now ? 'available' : 'expired';
        status = phase === 'available' ? 'Можно ответить' : 'Время вышло. Ещё можно ответить.';
        slot = used ? 'Взять для команды' : 'Хочу ответить';
        if (question.round > 1) status = 'Круг ' + question.round + ' · ' + status;
      } else if (used) {
        status = 'Вы уже отвечали на этот вопрос';
        slot = 'Попытка использована';
      } else status = slot = 'Вопрос другому участнику';
    }
    if (team && question && !question.closed) {
      if (bidding && eligible && !captain && !bidAccepted) status = 'Капитан выбирает ставку команды';
      else if (finalOpen && !captain && !finalAccepted) status = 'Капитан отправляет ответ команды';
    }
    if (pendingAction === 'buzz' && busy) { slot = 'Отправляем заявку…'; phase = 'pending'; }
    if (!connected) slot = 'Нет связи';
    if (buzz.textContent !== slot) buzz.textContent = slot;
    buzz.dataset.state = phase;
    for (const field of responderForm.elements) field.disabled = responderForm.hidden || !connected || busy;
    if (gameInfo.textContent !== heading) gameInfo.textContent = heading;
    const prompt = el('player-prompt');
    const questionText = el('player-question');
    const photo = el('player-clue-photo');
    const shownScene = !bidding && (reading.checked || finalOpen) && (!question || question.id === scene?.questionId) ? scene : null;
    const promptText = answer ? '' : shownScene?.question || '';
    const promptImage = answer ? scene.answerImage : reading.checked ? shownScene?.image : null;
    prompt.classList.toggle('is-answer', Boolean(answer));
    prompt.hidden = !promptText && !promptImage;
    questionText.hidden = !promptText;
    if (questionText.textContent !== promptText) questionText.textContent = promptText;
    photo.hidden = !promptImage;
    if (promptImage && photo.getAttribute('src') !== promptImage.src) photo.src = promptImage.src;
    if (promptImage) photo.alt = promptImage.alt || '';
    else if (photo.hasAttribute('src')) photo.removeAttribute('src');
    const clock = el('player-clock');
    clock.hidden = !clockText;
    if (clock.textContent !== clockText) clock.textContent = clockText;
    if (display?.finished && display.result) status = display.result;
    else if (!question && scene?.question) status = scene.notice || 'Смотрите на общий экран';
    const answeringId = connected && question && question.active === contestant && !question.closed ? question.id : null;
    if (answeringId && answeringId !== lastAnsweringId) {
      try { navigator.vibrate?.(100); } catch {}
    }
    lastAnsweringId = answeringId;
    const statusElement = el('status');
    if (statusElement.textContent !== status) statusElement.textContent = status;
    statusElement.dataset.state = phase;
  }

  function acceptView(next) {
    if (!network.isCurrent(next, view)) return;
    view = next;
    offset = view.now - Date.now();
    render();
  }

  function openEvents() {
    const stream = new EventSource('/api/events');
    events = stream;
    stream.onmessage = event => {
      if (events !== stream) return;
      connected = true;
      acceptView(JSON.parse(event.data));
      if (unconfirmed) {
        const { roomId, id, action, competitor } = unconfirmed;
        const question = view.question;
        if (view.roomId === roomId && question?.id === id && id) {
          const submitted = action === 'bid' ? question.auction?.submitted[competitor] :
            action === 'final-answer' ? question.final?.submitted[competitor] :
              action === 'buzz' && (question.active === competitor || question.tried.includes(competitor));
          el('error').textContent = submitted ? '' : 'Подтверждения нет. Повторите действие, если оно доступно.';
        } else if (view.roomId === roomId && !id) {
          el('error').textContent = 'Связь восстановлена. Проверьте статус действия.';
        } else el('error').textContent = '';
        unconfirmed = undefined;
      }
      render();
    };
    stream.onerror = () => {
      if (events !== stream) return;
      connected = false;
      if (view) render();
      else el('connection').textContent = 'Не удалось связаться с игрой. Проверьте Wi-Fi и адрес на экране ведущего.';
    };
  }

  async function send(action, payload, failure, replay = null) {
    if (busy || !connected) return;
    const messages = { buzz: 'Отправляем заявку…', bid: 'Отправляем ставку…', 'final-answer': 'Отправляем ответ…' };
    pendingMessage = messages[action] || 'Отправляем действие…';
    pendingAction = action;
    busy = true;
    render();
    el('error').textContent = '';
    const roomId = view.roomId;
    const wire = replay?.wire || { token: identity?.token, ...payload, requestId: network.requestId(), roomId };
    try {
      const response = await network.post('/api/' + action, wire);
      if (response.result?._view && view.roomId === roomId) acceptView(response.result._view);
      if (response.ok && view.roomId === roomId) { pendingJoin = undefined; return response.result; }
      if (response.uncertain) {
        // Do not invent a receipt. Get a fresh SSE frame before any manual
        // retry; accepted stakes/answers remain locked by server state.
        if (action === 'join' || action === 'reconnect') pendingJoin = replay || { action, wire, expires: Date.now() + 90_000 };
        unconfirmed = { roomId, id: payload.id, action, competitor: competitorId() };
        connected = false;
        events.close();
        openEvents();
        el('error').textContent = 'Нет подтверждения. Проверяем состояние; повторите только если действие доступно.';
      } else if (view.roomId === roomId && (!payload.id || payload.id === view.question?.id)) {
        if (action === 'join' || action === 'reconnect') pendingJoin = undefined;
        const { code, name } = response.result || {};
        el('error').textContent = code === 'already-answering' ? 'Уже отвечает ' + (name || 'другой участник') :
          code === 'already-tried' ? 'Вы уже отвечали на этот вопрос.' :
          code === 'already-submitted' ? '' :
          code === 'participant-removed' ? 'Ведущий удалил этот профиль. Подключитесь заново, если набор открыт.' :
          code === 'not-authorized' ? 'Нет доступа. Вернитесь в игру.' :
          failure || 'Действие больше недоступно. Проверьте состояние игры.';
      }
    } finally {
      busy = false;
      pendingAction = undefined;
      pendingMessage = '';
      render();
    }
  }

  openEvents();
  setInterval(render, 200);
  el('nickname').addEventListener('input', render);
  join.onsubmit = async event => {
    event.preventDefault();
    if (joinButton.disabled || joinButton.hidden) return;
    const action = pendingJoin?.action || (view?.started ? 'reconnect' : 'join');
    const failure = view?.started ? 'В этой партии нет игрока с таким именем.' :
      'Такое имя уже занято или достигнуто максимальное число игроков.';
    const result = await send(action, { name: el('nickname').value, avatarId: selectedAvatar }, failure, pendingJoin);
    if (!result) return;
    rememberIdentity(result);
    render();
  };
  el('ready').onclick = () => { const player = ownPlayer(); if (player) send('ready', { ready: !player.ready }); };
  el('buzz').onclick = () => send('buzz', { id: view.question?.id, round: view.question?.round }, 'Заявка не принята. Попробуйте снова, если кнопка доступна.');
  teamForm.onsubmit = event => {
    event.preventDefault();
    send('team-profile', { name: el('team-name').value, avatarId: el('team-avatar').value, assignmentVersion: view?.assignmentVersion }, 'Не удалось сохранить команду. Проверьте название и полномочия капитана.');
  };
  responderForm.onsubmit = event => {
    event.preventDefault();
    send('team-responder', { id: view.question?.id, round: view.question?.round, playerId: Number(el('team-responder').value) }, 'Не удалось назначить отвечающего.');
  };
  async function submitFinalAnswer(answer) {
    const id = view.question?.id;
    if (currentReceipt(id).passed !== undefined || view.question?.final?.submitted[competitorId()]) return;
    const result = await send('final-answer', { id, answer }, 'Ответ не принят. Проверьте состояние финала.');
    if (result) rememberReceipt(id, 'passed', !answer);
  }
  el('final-answer-form').onsubmit = event => {
    event.preventDefault();
    const answer = el('final-answer').value.trim();
    if (answer) submitFinalAnswer(answer);
  };
  el('final-pass').onclick = () => submitFinalAnswer('');
  for (const button of document.querySelectorAll('[data-bid-percent]')) {
    button.onclick = () => {
      const bid = el('bid');
      bid.value = String(Math.floor(Number(bid.max) * Number(button.dataset.bidPercent) / 100));
      render();
    };
  }
  bidInput.addEventListener('input', render);
  el('bid-form').onsubmit = async event => {
    event.preventDefault();
    const stake = bidInput.valueAsNumber;
    if (!Number.isSafeInteger(stake) || stake < 0 || stake > Number(el('bid').max) ||
      currentReceipt(view.question?.id).bid !== undefined || view.question?.auction?.submitted[competitorId()]) return;
    const id = view.question?.id;
    const result = await send('bid', { id, stake }, 'Ставка не принята. Проверьте её значение.');
    if (result) rememberReceipt(id, 'bid', stake);
  };
}

