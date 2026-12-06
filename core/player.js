'use strict';

{
  const el = id => document.getElementById(id);
  const events = new EventSource('/api/events');
  let connected = false;
  let view;
  let identity;
  let busy = false;
  let offset = 0;
  let recoveryOpenedForRoom;
  const storageKey = 'polnoch-player';
  const join = el('join');
  join.insertAdjacentHTML('afterend', '<details id="recovery" class="panel" hidden><summary>Переподключиться</summary>' +
    '<form id="reconnect" class="controller-reconnect"><label for="recovery-code">Ваш код переподключения</label>' +
    '<input id="recovery-code" autocapitalize="none" autocomplete="off" spellcheck="false" maxlength="36" required>' +
    '<button class="primary">Вернуться в игру</button></form></details>');
  el('controls').insertAdjacentHTML('beforeend', '<details><summary>Код переподключения</summary>' +
    '<p>Сохраните код, если хотите вернуться из другого браузера или по новому адресу.</p>' +
    '<input id="player-code" aria-label="Ваш код переподключения" readonly></details>');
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

  function render() {
    if (!view) return;
    const player = identity?.roomId === view.roomId && view.players[identity.id];
    const full = view.players.length >= view.settings.maxPlayers;
    join.hidden = Boolean(player) || view.started || full;
    join.querySelector('button').disabled = !connected || busy;
    el('recovery').hidden = Boolean(player);
    el('reconnect').querySelector('button').disabled = !connected || busy;
    if (!player && view.started && recoveryOpenedForRoom !== view.roomId) {
      el('recovery').open = true;
      recoveryOpenedForRoom = view.roomId;
    }
    el('controls').hidden = !player;
    el('connection').textContent = !connected ? 'Связь потеряна. Переподключаемся…' :
      !player && view.started ? 'Игра уже началась. Введите свой код, чтобы вернуться.' :
        !player && full ? 'Все места заняты' : '';
    if (!player) return;
    el('identity').textContent = player.name;
    const code = el('player-code');
    if (code.value !== identity.token) code.value = identity.token;
    el('ready').hidden = view.started;
    el('ready').disabled = !connected || busy;
    el('ready').textContent = player.ready ? 'Отменить готовность' : 'Готов';
    el('ready').setAttribute('aria-pressed', String(player.ready));
    el('buzz').hidden = !view.started;
    if (!view.started) {
      el('status').textContent = player.ready ? 'Вы готовы. Ждём ведущего.' : 'Нажмите, когда будете готовы.';
      return;
    }
    const question = view.question;
    const now = Date.now() + offset;
    const canBuzz = question && !question.closed && question.active === null &&
      question.eligible.includes(player.id) && !question.tried.includes(player.id);
    el('buzz').disabled = !canBuzz || !connected || busy;
    let status = 'Ждём вопрос';
    if (question) {
      if (question.active === player.id) {
        const remaining = Math.ceil((question.answerDeadline - now) / 1000);
        status = remaining > 0 ? 'Вы отвечаете · ' + remaining + ' с' : 'Время ответа вышло. Ждём решения ведущего.';
      } else if (question.tried.includes(player.id)) status = 'Вы уже ответили на этот вопрос';
      else if (question.active !== null) status = 'Отвечает ' + view.players[question.active].name;
      else if (canBuzz) status = question.deadline > now ? 'Вопрос открыт' : 'Время вышло. Ещё можно ответить.';
      else if (question.closed) status = 'Вопрос завершён';
      else status = 'Эта карточка адресована другому игроку';
    }
    if (!question && view.display?.scene?.question) status = view.display.scene.notice || 'Смотрите на общий экран';
    if (el('status').textContent !== status) el('status').textContent = status;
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
  join.onsubmit = async event => {
    event.preventDefault();
    const result = await send('join', { name: el('nickname').value },
      'Имя занято, мест больше нет или игра уже началась.');
    if (!result) return;
    rememberIdentity(result);
    render();
  };
  el('reconnect').onsubmit = async event => {
    event.preventDefault();
    const input = el('recovery-code');
    const result = await send('reconnect', { token: input.value.trim().toLowerCase() }, 'Код не найден в этой партии.');
    if (!result) return;
    rememberIdentity(result);
    input.value = '';
    render();
  };
  el('ready').onclick = () => send('ready', { ready: !view.players[identity.id].ready });
  el('buzz').onclick = () => send('buzz', { id: view.question?.id });
}
