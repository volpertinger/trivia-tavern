'use strict';

{
  const el = id => document.getElementById(id);
  const events = new EventSource('/api/events');
  let connected = false;
  let view;
  let identity;
  let busy = false;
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
  try { receipt = JSON.parse(sessionStorage.getItem(receiptKey)); } catch {}
  const join = el('join');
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
  actions.append(responderForm);
  let teamKey;
  const ownTeam = () => view?.teams?.find(team => team.members.includes(identity?.id));
  const competitorId = () => view?.teamMode ? ownTeam()?.id : identity?.id;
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
    input.onchange = () => { selectedAvatar = id; };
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
    try { localStorage.setItem(storageKey, JSON.stringify(identity)); } catch {}
    try { sessionStorage.setItem(storageKey, JSON.stringify(identity)); } catch {}
  }

  function rememberReceipt(id, field, value) {
    const owner = { roomId: identity.roomId, playerId: identity.id, questionId: id };
    const previous = currentReceipt(id);
    receipt = { ...previous, ...owner, [field]: value };
    try { sessionStorage.setItem(receiptKey, JSON.stringify(receipt)); } catch {}
    render();
  }

  function currentReceipt(id) {
    return receipt?.roomId === identity.roomId && receipt.playerId === identity.id &&
      receipt.questionId === id ? receipt : {};
  }

  function render() {
    if (!view) return;
    const player = identity?.roomId === view.roomId && view.players[identity.id];
    const team = player && ownTeam();
    const captain = !view.teamMode || team?.captainId === player?.id;
    const contestant = team?.id ?? player?.id;
    const full = view.players.length >= view.settings.maxPlayers;
    join.hidden = Boolean(player);
    join.querySelector('button').disabled = !connected || busy;
    join.querySelector('button').textContent = view.started ? 'Вернуться в игру' : 'Присоединиться';
    el('controls').hidden = !player;
    el('connection').textContent = !connected ? 'Связь потеряна. Переподключаемся…' :
      !player && view.started ? 'Игра уже началась. Укажите имя, которое вводили при входе.' :
        !player && full ? 'Все места заняты. Чтобы вернуться, укажите своё имя.' : player ? 'На связи' : '';
    if (!player) {
      if (view.teamMode && (view.started || view.teams?.length)) {
        el('connection').textContent = 'Команды сформированы. Для возврата откройте игру в том же браузере.';
        join.querySelector('button').disabled = true;
      }
      const nickname = el('nickname').value.trim().replace(/\s+/g, ' ').toLowerCase();
      const saved = view.players.find(profile => profile.name.toLowerCase() === nickname);
      const selected = avatarChoices.get(saved?.avatarId ?? selectedAvatar);
      if (selected) selected.checked = true;
      for (const option of avatarChoices.values()) option.disabled = Boolean(saved);
      return;
    }
    el('identity').textContent = player.name;
    teamInfo.hidden = !team;
    if (team) {
      const roster = team.members.map(id => view.players[id].name + (id === team.captainId ? ' (капитан)' : '')).join(', ');
      teamInfo.textContent = team.name + (captain ? ' · Вы капитан' : '') + ': ' + roster;
      const key = [view.roomId, team.id, team.captainId, ...team.members].join(':');
      if (key !== teamKey) {
        teamKey = key;
        el('team-name').value = team.name;
        el('team-avatar').value = team.avatarId;
        previewTeamAvatar();
        el('team-responder').replaceChildren(...team.members.map(id => new Option(view.players[id].name, String(id))));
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
    const bidInput = el('bid');
    const bidding = Boolean(auction?.bidding);
    const eligible = question?.eligible.includes(contestant);
    const confirmation = currentReceipt(question?.id);
    if (question?.id !== lastQuestionId) {
      lastQuestionId = question?.id;
      bidInput.value = '0';
      finalInput.value = '';
    }
    const bidAccepted = bidding && eligible && (Boolean(auction.submitted[contestant]) || confirmation.bid !== undefined);
    bidForm.hidden = !bidding || !eligible || bidAccepted || !captain;
    const finalOpen = final && eligible && !bidding && !question.closed && scene?.questionId === question.id;
    const finalAccepted = final && (Boolean(final.submitted[contestant]) || confirmation.passed !== undefined);
    finalForm.hidden = !finalOpen || finalAccepted || !captain;
    for (const field of finalForm.elements) field.disabled = !finalOpen || finalAccepted || !captain || !connected || busy;
    el('buzz').hidden = !question || Boolean(auction) || question.closed || Boolean(answer) ||
      Boolean(team && question.active !== null);
    if (bidding && eligible) {
      const submitted = bidAccepted;
      const maxStake = auction.maxStakes[contestant] ?? 0;
      bidInput.max = String(maxStake);
      const limit = el('bid-limit');
      const range = '0–' + maxStake;
      if (limit.textContent !== range) limit.textContent = range;
      bidInput.disabled = submitted || !captain || !connected || busy;
      for (const button of bidForm.querySelectorAll('button')) button.disabled = submitted || !captain || !connected || busy;
    }
    const now = Date.now() + offset;
    const canBuzz = question && !auction && !bidding && !question.closed && question.active === null &&
      question.eligible.includes(contestant) && !question.tried.includes(contestant);
    el('buzz').disabled = !canBuzz || !connected || busy;
    let status = 'Ждём вопрос';
    let clockText = '';
    if (bidding && eligible) {
      status = bidAccepted
        ? 'Ставка принята' + (confirmation.bid === undefined ? '' : ' · ' + confirmation.bid)
        : 'Сделайте ставку';
    } else if (final) {
      if (question.closed) status = 'Ведущий проверяет ответы';
      else if (finalAccepted) status = confirmation.passed ? 'Пас принят' : 'Ответ принят';
      else if (finalOpen) {
        const seconds = Math.max(0, Math.ceil((question.deadline - now) / 1000));
        status = seconds ? 'Введите ответ или выберите «Пас»' : 'Время вышло. Отправьте ответ или нажмите «Пас».';
        if (seconds) clockText = 'До сигнала: ' + seconds + ' с';
      }
    } else if (question) {
      if (question.active === contestant) {
        const remaining = Math.ceil((question.answerDeadline - now) / 1000);
        status = remaining > 0 ? 'Вы отвечаете' : 'Время ответа вышло. Ждём решения ведущего.';
        if (remaining > 0) clockText = 'Осталось: ' + remaining + ' с';
      } else if (question.tried.includes(contestant)) status = 'Вы уже ответили на этот вопрос';
      else if (auction && question.eligible.includes(contestant)) status = 'Ожидайте своей очереди';
      else if (question.active !== null) status = 'Отвечает ' + (view.teamMode ? view.teams : view.players)[question.active].name;
      else if (canBuzz) status = question.deadline > now ? 'Можно ответить' : 'Время вышло. Ещё можно ответить.';
      else if (question.closed) status = 'Вопрос завершён';
      else status = 'Эта карточка адресована другому игроку';
    }
    if (team && question && !question.closed) {
      if (bidding && eligible && !captain && !bidAccepted) status = 'Капитан выбирает ставку команды';
      else if (finalOpen && !captain && !finalAccepted) status = 'Капитан отправляет ответ команды';
      else if (!final && question.tried.includes(contestant)) status = 'Ваша команда уже отвечала на этот вопрос';
      else if (!final && question.active === contestant) {
        if (question.responderId == null) {
          status = captain ? 'Выберите, кто отвечает за команду' : 'Капитан выбирает отвечающего';
          clockText = '';
          responderForm.hidden = !captain;
        } else if (question.responderId !== player.id) {
          status = 'За команду отвечает ' + view.players[question.responderId].name;
        }
      }
    }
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
    const answeringId = connected && question?.active === contestant && !question.closed &&
      (!team || question.responderId === player.id) ? question.id : null;
    if (answeringId && answeringId !== lastAnsweringId) {
      try { navigator.vibrate?.(100); } catch {}
    }
    lastAnsweringId = answeringId;
    const statusElement = el('status');
    if (statusElement.textContent !== status) statusElement.textContent = status;
    statusElement.dataset.state = question?.active === contestant ? 'answering' :
      canBuzz ? 'available' : status.endsWith('принят') || status.startsWith('Ставка принята') ? 'accepted' : 'waiting';
  }

  async function send(action, payload, failure) {
    if (busy || !connected) return;
    busy = true;
    render();
    el('error').textContent = '';
    try {
      const response = await fetch('/api/' + action, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: identity?.token, ...payload })
      });
      if (response.ok) return await response.json();
      if (failure) el('error').textContent = failure;
    } catch {
      el('error').textContent = 'Связь прервалась. Попробуйте ещё раз.';
    } finally {
      busy = false;
      render();
    }
  }

  events.onmessage = event => {
    connected = true;
    view = JSON.parse(event.data);
    offset = view.now - Date.now();
    render();
  };
  events.onerror = () => {
    connected = false;
    if (view) render();
    else el('connection').textContent = 'Не удалось связаться с игрой. Проверьте Wi-Fi и адрес на экране ведущего.';
  };
  setInterval(render, 200);
  el('nickname').addEventListener('input', render);
  join.onsubmit = async event => {
    event.preventDefault();
    const action = view?.started ? 'reconnect' : 'join';
    const failure = view?.started ? 'В этой партии нет игрока с таким именем.' :
      'Такое имя уже занято или достигнуто максимальное число игроков.';
    const result = await send(action, { name: el('nickname').value, avatarId: selectedAvatar }, failure);
    if (!result) return;
    rememberIdentity(result);
    render();
  };
  el('ready').onclick = () => send('ready', { ready: !view.players[identity.id].ready });
  el('buzz').onclick = () => send('buzz', { id: view.question?.id });
  teamForm.onsubmit = event => {
    event.preventDefault();
    send('team-profile', { name: el('team-name').value, avatarId: el('team-avatar').value }, 'Не удалось сохранить команду. Проверьте название и полномочия капитана.');
  };
  responderForm.onsubmit = event => {
    event.preventDefault();
    send('team-responder', { id: view.question?.id, playerId: Number(el('team-responder').value) }, 'Не удалось назначить отвечающего.');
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
    };
  }
  el('bid-form').onsubmit = async event => {
    event.preventDefault();
    const stake = Number(el('bid').value);
    if (!Number.isSafeInteger(stake) || stake < 0 || stake > Number(el('bid').max) ||
      currentReceipt(view.question?.id).bid !== undefined || view.question?.auction?.submitted[competitorId()]) return;
    const id = view.question?.id;
    const result = await send('bid', { id, stake }, 'Ставка не принята. Проверьте её значение.');
    if (result) rememberReceipt(id, 'bid', stake);
  };
}

