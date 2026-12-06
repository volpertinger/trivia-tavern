'use strict';

window.quizStage = (() => {
  const el = id => document.getElementById(id);
  const room = window.quizRoom;
  const channel = 'polnoch-screen';
  const origin = location.protocol === 'file:' ? '*' : location.origin;
  const send = (target, type, payload) => target?.postMessage({ channel, type, payload }, origin);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
  const rounds = { quiz: 'Викторина', estimate: 'Ближе к числу', list: 'Всё по списку' };

  if (document.body.classList.contains('audience')) {
    const main = el('stage-main');
    const fullscreen = el('stage-fullscreen');
    let previous;
    let online;
    let offset = 0;
    let qrUrl;
    if (document.fullscreenEnabled) {
      fullscreen.hidden = false;
      fullscreen.onclick = async () => {
        try {
          if (document.fullscreenElement) await document.exitFullscreen();
          else await document.documentElement.requestFullscreen();
        } catch {}
      };
      document.addEventListener('fullscreenchange', () => {
        fullscreen.textContent = document.fullscreenElement ? 'Выйти из полного экрана' : 'На весь экран';
      });
    }

    function lobby() {
      if (qrUrl !== online.joinUrl || !el('join-qr')) {
        qrUrl = online.joinUrl;
        main.innerHTML = '<div class="stage-lobby"><div><h2>Присоединяйтесь к игре</h2>' +
          '<p>Откройте камеру телефона и отсканируйте QR-код.</p><p class="join-url">' + escape(qrUrl) +
          '</p><p id="stage-ready"></p></div><div id="join-qr" aria-label="QR-код для входа"></div></div>';
        new QRCode(el('join-qr'), { text: qrUrl, width: 256, height: 256, correctLevel: QRCode.CorrectLevel.M });
      }
      el('stage-round').textContent = 'Сбор игроков';
      el('stage-ready').textContent = 'Готовы ' + online.players.filter(player => player.ready).length + ' из ' + online.players.length;
      el('stage-scores').innerHTML = online.players.map(player =>
        '<div class="stage-score' + (player.ready ? ' choosing' : '') + '"><span>' + escape(player.name) +
        '</span><strong>' + (player.ready ? '✓' : '…') + '</strong></div>').join('');
    }

    function render(view) {
      if (!view) return;
      const { mode, scene, scores, board, finished, progress, chooser } = view;
      const { clock, ratio, ...clue } = scene || {};
      const question = scene?.questionId && online?.question?.id === scene.questionId ? online.question : null;
      const active = question?.active;
      const key = JSON.stringify([mode, scene && clue, scores, board, finished, progress, chooser, active, question?.tried]);
      if (key !== previous) {
        previous = key;
        el('stage-round').textContent = rounds[mode];
        el('stage-scores').innerHTML = scores.map(([name, score], index) => {
          const state = active === index ? ' answering' : question?.tried.includes(index) ? ' missed' :
            !scene && mode === 'quiz' && !finished && chooser === index ? ' choosing' : '';
          return '<div class="stage-score' + state + '"><span>' + escape(name) + '</span><strong>' +
            escape(score) + '</strong></div>';
        }).join('');
        if (scene) {
          const photo = scene.image ? '<img class="clue-photo" src="' + escape(scene.image.src) +
            '" alt="' + escape(scene.image.alt) + '">' : '';
          main.innerHTML = '<div class="stage-clue"><div class="stage-meta"><h2>' + escape(scene.label) +
            '</h2><div class="stage-clocks"><span class="stage-frozen" hidden></span><strong class="timer" role="timer" hidden></strong></div></div><div class="clue' + (photo ? ' with-photo' : '') +
            '"><div class="question">' + escape(scene.question) + '</div>' + photo + '</div>' +
            '<p class="stage-notice" role="status"></p>' +
            (scene.answer ? '<div class="answer">' + escape(scene.answer) + '</div>' : '') + '</div>';
        } else if (board && !finished) {
          main.innerHTML = '<p class="stage-notice">' + (scores[chooser]
            ? 'Тему выбирает ' + escape(scores[chooser][0])
            : 'Выберите тему и стоимость вопроса') + '</p><div class="board">' + board.map(column =>
              '<div class="column"><div class="category">' + escape(column.title) + '</div>' +
              column.prices.map(price => '<div class="tile' + (price === null ? ' used' : '') + '">' +
                (price === null ? '✓' : escape(price)) + '</div>').join('') + '</div>').join('') + '</div>';
          const grid = main.querySelector('.board');
          grid.style.setProperty('--columns', board.length);
          grid.style.setProperty('--rows', Math.max(...board.map(column => column.prices.length)));
        } else {
          main.innerHTML = '<div class="stage-idle"><h2>' + (finished ? 'Викторина завершена' : rounds[mode]) +
            '</h2><p>' + escape(progress) + '</p></div>';
        }
      }
      const timer = main.querySelector('.timer');
      if (!timer) return;
      let displayed = clock;
      let fraction = ratio;
      let notice = scene.notice;
      const frozen = main.querySelector('.stage-frozen');
      frozen.hidden = true;
      if (question && !scene.answer && !question.closed) {
        const answering = active !== null;
        const limit = answering ? 10 : 20;
        const deadline = answering ? question.answerDeadline : question.deadline;
        const remaining = Math.max(0, Math.ceil((deadline - Date.now() - offset) / 1000));
        displayed = '0:' + String(remaining).padStart(2, '0');
        fraction = remaining / limit;
        if (answering) {
          notice = 'Отвечает ' + online.players[active].name;
          frozen.hidden = false;
          frozen.textContent = 'Вопрос на паузе · ' + Math.ceil(question.remaining / 1000) + ' с';
        }
        else if (!remaining) notice = 'Время вышло';
        else if (online.lastMiss?.question === question.id) notice = online.players[online.lastMiss.id].name + ' · попытка завершена';
      }
      timer.hidden = !displayed;
      if (timer.textContent !== displayed) timer.textContent = displayed || '';
      timer.classList.toggle('expired', fraction === 0);
      timer.style.setProperty('--time-left', fraction ?? 0);
      const status = main.querySelector('.stage-notice');
      if (status.textContent !== notice) status.textContent = notice;
    }

    if (new URLSearchParams(location.search).has('room')) {
      const events = new EventSource('/api/events');
      events.onmessage = event => {
        online = JSON.parse(event.data);
        offset = online.now - Date.now();
        if (online.started) render(online.display);
        else lobby();
      };
      setInterval(() => { if (online?.started) render(online.display); }, 150);
    } else {
      addEventListener('message', event => {
        if (!opener || event.source !== opener || (origin !== '*' && event.origin !== origin)) return;
        if (event.data?.channel === channel && event.data.type === 'view') {
          render(event.data.payload);
        }
      });
      send(opener, 'ready');
    }
    return { isScreen: true };
  }

  let screen;
  let latest;
  let muted = false;
  let activeRound;
  const music = window.quizMusic;
  const sound = el('sound');

  function publish(view) {
    if (room) {
      room.publish(view);
      return;
    }
    latest = view;
    if (screen && !screen.closed) send(screen, 'view', latest);
  }

  function play(round) {
    activeRound = round;
    if (muted || !music) return;
    music.play(round).then(playing => {
      sound.textContent = playing && !muted ? 'Музыка: вкл.' : 'Музыка: выкл.';
      sound.setAttribute('aria-pressed', playing && !muted);
    });
  }

  function connect(currentMode) {
    addEventListener('message', event => {
      if (!screen || event.source !== screen || (origin !== '*' && event.origin !== origin)) return;
      if (event.data?.channel === channel && event.data.type === 'ready' && latest) publish(latest);
    });
    el('audience-window').onclick = () => {
      if (screen && !screen.closed) {
        screen.focus();
        return;
      }
      const url = new URL('screen.html', location.href);
      if (room) url.searchParams.set('room', '1');
      screen = window.open(url.href, '_blank', 'popup,width=1280,height=800');
      el('audience-note').textContent = screen ? '' : 'Разрешите всплывающие окна и нажмите ещё раз.';
    };
    sound.hidden = !music;
    sound.onclick = () => {
      if (music.playing) {
        muted = true;
        music.stop();
        sound.textContent = 'Музыка: выкл.';
        sound.setAttribute('aria-pressed', 'false');
      } else {
        muted = false;
        play(activeRound || currentMode());
      }
    };
  }

  return { connect, play, publish };
})();
