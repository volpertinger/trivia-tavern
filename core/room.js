'use strict';

if (new URLSearchParams(location.search).has('room') && /^https?:$/.test(location.protocol)) {
  window.quizRoom = (() => {
    const listeners = new Set();
    const events = new EventSource('/api/events');
    const note = document.getElementById('room-note');
    let current;
    let pendingView;
    let publishing = false;
    let version;
    let disconnected = false;
    const reconnectListeners = new Set();

    async function command(action, payload = {}, quiet = false) {
      try {
        const response = await fetch('/api/host', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, action })
        });
        if (response.ok) {
          if (['final-review', 'recover', 'settle', 'init-board', 'board-update', 'clear'].includes(action)) {
            const result = await response.json();
            if (action === 'recover' && (!current || result.view.now >= current.now)) current = result.view;
            return result;
          }
          return true;
        }
        if (!quiet) note.textContent = response.status === 403 ? 'Откройте ссылку ведущего из терминала.' :
          'Действие уже недоступно. Проверьте состояние игры.';
      } catch {
        if (!quiet) note.textContent = 'Связь с сервером потеряна.';
      }
      return false;
    }

    events.onmessage = event => {
      current = JSON.parse(event.data);
      for (const listener of listeners) listener(current);
      if (disconnected) {
        disconnected = false;
        for (const listener of reconnectListeners) listener();
      }
    };
    events.onopen = () => { note.textContent = ''; };
    events.onerror = () => { disconnected = true; note.textContent = 'Восстанавливаем связь с сервером…'; };

    async function publish(view, hostAnswer) {
      pendingView = { view, hostAnswer, version };
      if (publishing) return;
      publishing = true;
      while (pendingView) {
        const next = pendingView;
        pendingView = null;
        await command('publish', next, true);
      }
      publishing = false;
    }

    return {
      command, publish, setVersion(next) { version = next; },
      onReconnect(listener) { reconnectListeners.add(listener); },
      subscribe(listener) {
        listeners.add(listener);
        if (current) listener(current);
        return () => listeners.delete(listener);
      }
    };
  })();
}
