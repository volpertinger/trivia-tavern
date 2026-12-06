'use strict';

if (new URLSearchParams(location.search).has('room') && /^https?:$/.test(location.protocol)) {
  window.quizRoom = (() => {
    const listeners = new Set();
    const events = new EventSource('/api/events');
    const note = document.getElementById('room-note');
    let current;
    let pendingView;
    let publishing = false;

    async function command(action, payload = {}, quiet = false) {
      try {
        const response = await fetch('/api/host', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, action })
        });
        if (response.ok) return action === 'final-review' ? await response.json() : true;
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
    };
    events.onopen = () => { note.textContent = ''; };
    events.onerror = () => { note.textContent = 'Восстанавливаем связь с сервером…'; };

    async function publish(view, hostAnswer) {
      pendingView = { view, hostAnswer };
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
      command, publish,
      subscribe(listener) {
        listeners.add(listener);
        if (current) listener(current);
        return () => listeners.delete(listener);
      }
    };
  })();
}
