'use strict';

{
  const el = id => document.getElementById(id);
  const events = new EventSource('/api/events');
  let connected = false;
  let view;
  let identity;
  let busy = false;
  let offset = 0;
  try { identity = JSON.parse(sessionStorage.getItem('polnoch-player')); } catch {}

  function render() {
    if (!view) return;
    const player = identity?.roomId === view.roomId && view.players[identity.id];
    const full = view.players.length >= view.settings.maxPlayers;
    el('join').hidden = Boolean(player) || view.started || full;
    el('controls').hidden = !player;
    el('connection').textContent = !connected ? 'Связь потеряна. Переподключаемся…' :
      !player && view.started ? 'Игра уже началась' : !player && full ? 'Все места заняты' : '';
    if (!player) return;
    el('identity').textContent = player.name;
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
      question.deadline > now && question.eligible.includes(player.id) && !question.tried.includes(player.id);
    el('buzz').disabled = !canBuzz || !connected || busy;
    let status = 'Ждём вопрос';
    if (question) {
      if (question.active === player.id) {
        const remaining = Math.ceil((question.answerDeadline - now) / 1000);
        status = remaining > 0 ? 'Вы отвечаете · ' + remaining + ' с' : 'Время ответа вышло. Ждём решения ведущего.';
      } else if (question.tried.includes(player.id)) status = 'Вы уже ответили на этот вопрос';
      else if (question.active !== null) status = 'Отвечает ' + view.players[question.active].name;
      else if (canBuzz) status = 'Вопрос открыт';
      else if (question.closed) status = 'Вопрос завершён';
      else if (question.deadline <= now) status = 'Время вышло. Ждём ведущего.';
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
        body: JSON.stringify({ ...payload, token: identity?.token })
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
  el('join').onsubmit = async event => {
    event.preventDefault();
    const result = await send('join', { name: el('nickname').value },
      'Имя занято, мест больше нет или игра уже началась.');
    if (!result) return;
    identity = { ...result, roomId: view.roomId };
    try { sessionStorage.setItem('polnoch-player', JSON.stringify(identity)); } catch {}
    render();
  };
  el('ready').onclick = () => send('ready', { ready: !view.players[identity.id].ready });
  el('buzz').onclick = () => send('buzz', { id: view.question?.id });
}
