'use strict';

if (new URLSearchParams(location.search).has('room') && /^https?:$/.test(location.protocol)) {
  window.quizRoom = (() => {
    const network = window.TriviaNetwork;
    const listeners = new Set();
    const reconnectListeners = new Set();
    const mutationListeners = new Set();
    const connectionListeners = new Set();
    const note = document.getElementById('room-note');
    const reads = new Set(['recover', 'final-review']);
    const resultActions = new Set(['final-review', 'recover', 'settle', 'init-board', 'board-update', 'clear']);
    let events;
    let current;
    let pendingView;
    let publishing = false;
    let version;
    let connected = false;
    let disconnected = false;
    let pending = 0;
    const mutations = new Set();
    let modalStatus;
    let lastFailure = '';

    function renderStatus() {
      if (!modalStatus?.isConnected) return;
      const message = !connected ? 'Восстанавливаем связь с сервером…' :
        pending ? 'Отправляем действие…' : lastFailure || note.textContent || 'На связи';
      if (modalStatus.textContent !== message) modalStatus.textContent = message;
      modalStatus.dataset.state = !connected ? 'offline' : pending ? 'pending' : lastFailure ? 'error' : 'online';
      // The question remains readable/scrollable while server controls are inert.
      const dialogBody = modalStatus.parentElement;
      for (const controls of dialogBody.querySelectorAll('.question-actions, .final-verdict-options'))
        controls.inert = !connected;
    }
    new MutationObserver(renderStatus).observe(note, { childList: true, characterData: true, subtree: true });
    function setNote(message) { note.textContent = message; renderStatus(); }
    function setConnected(next) {
      if (connected === next) return;
      connected = next;
      for (const listener of connectionListeners) listener();
      renderStatus();
    }

    function acceptView(view, notify = true) {
      if (!network.isCurrent(view, current)) return;
      current = view;
      if (notify) for (const listener of listeners) listener(current);
    }

    function openEvents() {
      const stream = new EventSource('/api/events');
      events = stream;
      stream.onmessage = event => {
        if (stream !== events) return;
        setConnected(true);
        acceptView(JSON.parse(event.data));
        const wasDisconnected = disconnected;
        disconnected = false;
        if (wasDisconnected) {
          setNote('Связь восстановлена.');
          for (const listener of reconnectListeners) listener();
        } else if (note.textContent === 'Подключаемся к серверу…') setNote('');
        else renderStatus();
      };
      stream.onerror = () => {
        if (stream !== events) return;
        setConnected(false);
        disconnected = true;
        setNote('Восстанавливаем связь с сервером…');
      };
    }
    setNote('Подключаемся к серверу…');
    openEvents();

    async function command(action, payload = {}, quiet = false) {
      const mutation = !reads.has(action) && action !== 'publish';
      const operation = action === 'review-mark' ? 'review-mark:' + payload.player : action;
      const visible = !quiet && action !== 'publish' || mutation;
      if (action === 'publish' && !connected) return false;
      if (mutation && !connected) {
        if (!quiet) setNote('Нет связи. Дождитесь переподключения и повторите действие.');
        return false;
      }
      if (mutation && mutations.size && (action !== 'review-mark' ||
          mutations.has(operation) || [...mutations].some(key => !key.startsWith('review-mark:')))) {
        if (!quiet) setNote('Дождитесь подтверждения предыдущего действия.');
        return false;
      }
      if (mutation) {
        mutations.add(operation);
        lastFailure = '';
        for (const listener of mutationListeners) listener();
      }
      if (visible) { pending++; renderStatus(); }
      const roomId = current?.roomId;
      try {
        const response = await network.post('/api/host', {
          ...payload, action, ...(mutation ? { requestId: network.requestId(), roomId } : {})
        }, { retry: action !== 'publish' });
        const result = response.result;
        if (result?._view && current?.roomId === roomId) acceptView(result._view);
        if (response.ok) {
          if (action === 'recover' && result.view && current?.roomId === roomId) acceptView(result.view, false);
          if (mutation && !quiet) setNote('Действие принято.');
          return resultActions.has(action) ? result : true;
        }
        if (response.uncertain && connected) {
          // The server may already have applied the request. Reconnect to a
          // fresh snapshot rather than create another logical command.
          setConnected(false);
          disconnected = true;
          events.close();
          openEvents();
        }
        if (!quiet) {
          const message = response.uncertain ? 'Нет подтверждения. Проверьте состояние после восстановления связи.' :
            response.status === 403 ? 'Откройте ссылку ведущего из терминала.' :
            result?.code === 'lobby-changed' ? 'Лобби изменилось. Проверьте состав и повторите действие.' :
            'Действие уже недоступно. Проверьте состояние игры.';
          if (mutation) lastFailure = message;
          setNote(message);
        } else if (action === 'publish' && response.uncertain) setNote('Не удалось обновить экран. Восстанавливаем связь…');
        return false;
      } finally {
        if (mutation) {
          mutations.delete(operation);
          for (const listener of mutationListeners) listener();
        }
        if (visible) { pending--; renderStatus(); }
      }
    }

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
      attachStatus(element) { modalStatus = element; renderStatus(); },
      isConnected() { return connected; },
      onConnectionChange(listener) { connectionListeners.add(listener); listener(); return () => connectionListeners.delete(listener); },
      isMutating() { return mutations.size > 0; },
      onMutationChange(listener) { mutationListeners.add(listener); listener(); return () => mutationListeners.delete(listener); },
      onReconnect(listener) { reconnectListeners.add(listener); },
      subscribe(listener) {
        listeners.add(listener);
        if (current) listener(current);
        return () => listeners.delete(listener);
      }
    };
  })();
}
