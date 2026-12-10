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
  const appearanceDefaults = { background: 'winter', backgroundDim: .45, backgroundBlur: 0, showTopicCovers: true, showAnswerImages: true, showAnswersToHost: true };
  const backgrounds = { classic: 'Классическая', winter: 'Зимняя', travelers: 'Путников', royal: 'Королевская', magic: 'Магическая' };
  const backgroundUrl = id => '../../core/assets/backgrounds/' + id + '.webp';
  function normalize(value) {
    const a = { ...appearanceDefaults, ...value };
    return { background: Object.hasOwn(backgrounds, a.background) ? a.background : 'winter',
      backgroundDim: Math.max(0, Math.min(.9, Number(a.backgroundDim) || 0)),
      backgroundBlur: Math.max(0, Math.min(20, Number(a.backgroundBlur) || 0)),
      showTopicCovers: a.showTopicCovers !== false, showAnswerImages: a.showAnswerImages !== false, showAnswersToHost: a.showAnswersToHost !== false };
  }
  function applyAppearance(value) {
    const a = normalize(value);
    let layer = document.getElementById('tavern-background');
    if (!layer) {
      layer = document.createElement('div');
      layer.id = 'tavern-background';
      layer.setAttribute('aria-hidden', 'true');
      Object.assign(layer.style, { position: 'fixed', inset: '0', zIndex: '-1', pointerEvents: 'none', backgroundSize: 'cover', backgroundPosition: 'center' });
      document.body.style.isolation = 'isolate';
      document.body.prepend(layer);
    }
    document.body.toggleAttribute('data-hide-topic-covers', !a.showTopicCovers);
    const shade = 'rgba(0,0,0,' + a.backgroundDim + ')';
    layer.style.backgroundImage = 'linear-gradient(' + shade + ',' + shade + '), url("' + backgroundUrl(a.background) + '")';
    layer.style.filter = 'blur(' + a.backgroundBlur + 'px)';
  }

  function renderIntro(container, intro, now = Date.now()) {
    const index = Math.max(0, Math.min(intro.topics.length - 1, Math.floor((now - intro.startedAt) / intro.slideMs)));
    const key = intro.startedAt + ':' + index;
    if (container.firstElementChild?.dataset.introSlide === key) return;

    const { title, cover } = intro.topics[index];
    const photo = cover?.src ? '<img class="intro-photo" src="' + escape(cover.src) +
      '" alt="' + escape(cover.alt) + '">' : '';
    container.innerHTML = '<article class="intro-slide" data-intro-slide="' + key + '">' + photo +
      '<h2 class="intro-title">' + escape(title) + '</h2></article>';
  }

  if (document.body.classList.contains('audience')) {
    const main = el('stage-main');
    const fullscreen = el('stage-fullscreen');
    let previous;
    let online;
    let offset = 0;
    let joinPanel;
    let joinToggle;
    let showingJoin = false;
    applyAppearance();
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

    function showJoinQr(url) {
      el('join-url').textContent = url;
      const qr = el('join-qr');
      qr.replaceChildren();
      new QRCode(qr, { text: url, width: 256, height: 256, correctLevel: QRCode.CorrectLevel.M });
    }

    function renderJoin() {
      if (!joinPanel.firstElementChild) {
        const addresses = online.joinAddresses;
        const chooser = addresses.length > 1
          ? '<label>Сетевой адаптер <select id="join-adapter">' + addresses.map(({ name, url }) =>
            '<option value="' + escape(url) + '">' + escape(name + ' · ' + new URL(url).hostname) +
            '</option>').join('') + '</select></label>'
          : '';
        const instructions = addresses.length
          ? '<p>Подключитесь к той же локальной сети и отсканируйте QR-код.</p>' +
            '<p id="join-url" class="join-url"></p>' + chooser
          : '<p>Подключите компьютер к локальной сети и запустите игру заново.</p>';
        const qr = addresses.length ? '<div id="join-qr" aria-label="QR-код для входа"></div>' : '';
        joinPanel.innerHTML = '<div class="stage-lobby"><div><h2 id="join-title">Присоединяйтесь к игре</h2>' +
          instructions + '<p id="stage-ready"></p></div>' + qr + '</div>';
        if (addresses.length) {
          const select = el('join-adapter');
          if (select) select.onchange = () => showJoinQr(select.value);
          showJoinQr(online.joinUrl);
        }
      }
      const inGame = online.started;
      const title = el('join-title');
      title.textContent = inGame ? 'Переподключение к игре' : 'Присоединяйтесь к игре';
      const ready = el('stage-ready');
      ready.textContent = inGame ? 'Откройте QR-код в том же браузере или укажите имя, под которым входили в игру.' :
        'Готовы ' + online.players.filter(player => player.ready).length + ' из ' + online.players.length;
      const previewing = Boolean(online.display?.intro);
      joinPanel.hidden = previewing || (inGame && !showingJoin);
      main.hidden = !joinPanel.hidden;
      joinToggle.hidden = previewing || !inGame || !online.joinAddresses.length;
      joinToggle.textContent = showingJoin ? 'Скрыть QR-код' : 'Показать QR-код';
      joinToggle.setAttribute('aria-expanded', String(showingJoin));
    }

    function lobby() {
      previous = undefined;
      applyAppearance(online.display?.appearance);
      el('stage-round').textContent = 'Сбор игроков';
      el('stage-scores').innerHTML = online.players.map(player =>
        '<div class="stage-score' + (player.ready ? ' choosing' : '') + '"><span class="stage-player-name"><img class="stage-avatar" src="/core/assets/avatars/' + escape(player.avatarId) + '.svg" style="background-color:' + escape(player.color) + '" alt="">' + '<span class="stage-name" title="' + escape(player.name) + '">' + escape(player.name) + '</span>' +
        '</span><strong role="img" aria-label="' + (player.ready ? 'Готов' : 'Ждём готовности') + '">' +
        (player.ready ? '✓' : '…') + '</strong></div>').join('');
    }

    function render(view) {
      if (!view) return;
      applyAppearance(view.appearance);
      const track = el('stage-track');
      if (track) {
        track.textContent = view.musicTitle || '';
        track.hidden = !view.musicTitle;
      }
      if (view.intro) {
        if (previous !== 'intro') {
          previous = 'intro';
          el('stage-round').textContent = 'Темы викторины';
          el('stage-scores').innerHTML = '';
        }
        renderIntro(main, view.intro, Date.now() + offset);
        return;
      }
      const { scene, scores, board, finished, progress, chooser, roundTitle, roundNumber, roundCount } = view;
      const appearance = normalize(view.appearance);
      const { clock, ratio, ...clue } = scene || {};
      const question = scene?.questionId && online?.question?.id === scene.questionId ? online.question : null;
      const active = question?.active;
      const profiles = online?.players || [];
      const key = JSON.stringify([scene && clue, scores, board, finished, progress, chooser, roundTitle, roundNumber, roundCount, view.result, profiles, active, question?.tried, appearance]);
      if (key !== previous) {
        previous = key;
        el('stage-round').textContent = roundTitle && roundNumber && roundCount
          ? roundTitle.replace(/ · \d+$/, '') + ' · ' + roundNumber + ' из ' + roundCount
          : roundTitle || 'Викторина';
        el('stage-scores').innerHTML = (finished ? [] : scores).map(([name, score], index) => {
          const state = active === index ? ' answering' : question?.tried.includes(index) ? ' missed' :
            !scene && !finished && chooser === index ? ' choosing' : '';
          const profile = profiles[index];
          const avatar = profile ? '<img class="stage-avatar" src="/core/assets/avatars/' + escape(profile.avatarId) +
            '.svg" style="background-color:' + escape(profile.color) + '" alt="">' : '';
          const role = state === ' answering' ? ['●', 'Отвечает'] : state === ' choosing' ? ['▸', 'Выбирает тему'] :
            state === ' missed' ? ['×', 'Ответил неверно'] : null;
          const marker = role ? '<span class="stage-role" role="img" aria-label="' + role[1] + '" title="' + role[1] + '">' + role[0] + '</span>' : '';
          return '<div class="stage-score' + state + '"><span class="stage-player-name">' +
            marker + avatar + '<span class="stage-name" title="' + escape(name) + '">' + escape(name) + '</span></span><strong>' +
            escape(score) + '</strong></div>';
        }).join('');
        if (finished) {
          const ranking = scores.slice().sort((a, b) => b[1] - a[1]);
          let place = 0;
          main.innerHTML = '<section class="stage-results"><h2>Итоги игры</h2><p class="result-winners">' +
            escape(view.result) + '</p><ol aria-label="Итоговый рейтинг" tabindex="0">' + ranking.map(([name, score], index) => {
              if (index === 0 || ranking[index - 1][1] !== score) place = index + 1;
              return '<li><span class="result-place">' + place + '-е</span><span class="result-name" title="' + escape(name) + '">' +
                escape(name) + '</span><strong>' + escape(score) + '</strong></li>';
            }).join('') + '</ol></section>';
        } else if (scene) {
          const image = scene.image;
          const photo = image ? '<img class="clue-photo" src="' + escape(image.src) +
            '" alt="' + escape(image.alt) + '">' : '';
          const layout = photo ? (scene.presentation === 'image' ? ' clue-image-first' : ' with-photo') : '';
          const prompt = scene.question ? '<div class="question">' + escape(scene.question) + '</div>' : '';
          const award = scene.answerRevealed && scores[scene.award?.player]
            ? '<p class="stage-award">' + escape(scores[scene.award.player][0]) + ' · +' + escape(scene.award.points) + ' за вопрос</p>' : '';
          main.innerHTML = '<div class="stage-clue"><div class="stage-meta"><h2>' + escape(scene.label) +
            '</h2><div class="stage-clocks"><span class="stage-frozen" hidden></span><strong class="timer" role="timer" hidden></strong></div></div><div class="clue' + layout + '">' + prompt + photo + '</div>' +
            (scene.answerRevealed === true ? '<section class="stage-answer answer"><h3>Верный ответ</h3>' +
              escape(scene.answer) + award + '</section>' : '') +
            '<p class="stage-notice" role="status"></p></div>';
        } else if (board) {
          main.innerHTML = '<p class="stage-notice">' + (scores[chooser]
            ? 'Тему выбирает ' + escape(scores[chooser][0])
            : 'Выберите тему и стоимость вопроса') + '</p><div class="board">' + board.map(column =>
              '<div class="column"><div class="category">' + (appearance.showTopicCovers && column.cover ? '<img class="topic-cover" src="' + escape(column.cover.src) + '" alt="">' : '') + '<span class="category-name" title="' + escape(column.title) + '">' + escape(column.title) + '</span></div>' +
              column.prices.map(price => '<div class="tile' + (price === null ? ' used' : '') + '">' +
                (price === null ? '<span role="img" aria-label="Сыграно">✓</span>' : escape(price)) + '</div>').join('') + '</div>').join('') + '</div>';
          const grid = main.querySelector('.board');
          grid.style.setProperty('--columns', board.length);
          grid.style.setProperty('--rows', Math.max(...board.map(column => column.prices.length)));
        } else {
          main.innerHTML = '<div class="stage-idle"><h2>Викторина</h2><p>' + escape(progress) + '</p></div>';
        }
      }
      const timer = main.querySelector('.timer');
      if (!timer) return;
      let displayed = clock;
      let fraction = ratio;
      let notice = scene.notice;
      const frozen = main.querySelector('.stage-frozen');
      frozen.hidden = true;
      if (question && !question.closed) {
        const answering = active !== null;
        const limit = question.final ? online.settings.finalSeconds :
          answering ? online.settings.answerSeconds : online.settings.questionSeconds;
        const deadline = answering ? question.answerDeadline : question.deadline;
        const remaining = Math.max(0, Math.ceil((deadline - Date.now() - offset) / 1000));
        displayed = Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0');
        fraction = remaining / limit;
        if (answering) {
          const name = online.players[active].name;
          notice = remaining ? 'Отвечает ' + name : name + ' · ждём решения ведущего';
          frozen.hidden = false;
          frozen.textContent = 'Вопрос на паузе · ' + Math.ceil(question.remaining / 1000) + ' с';
        }
        else if (!remaining) notice = 'Время вышло. Ещё можно ответить.';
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
      joinPanel = document.createElement('section');
      joinPanel.id = 'stage-join';
      joinPanel.className = 'stage-main';
      joinPanel.hidden = true;
      main.before(joinPanel);
      joinToggle = document.createElement('button');
      joinToggle.type = 'button';
      joinToggle.hidden = true;
      joinToggle.setAttribute('aria-controls', joinPanel.id);
      joinToggle.onclick = () => {
        showingJoin = !showingJoin;
        renderJoin();
      };
      fullscreen.before(joinToggle);
      const events = new EventSource('/api/events');
      events.onmessage = event => {
        online = JSON.parse(event.data);
        offset = online.now - Date.now();
        renderJoin();
        if (online.display?.intro || online.started) render(online.display);
        else lobby();
      };
      setInterval(() => {
        if (online && (online.display?.intro || online.started)) render(online.display);
      }, 150);
    } else {
      let slideTimer;
      addEventListener('message', event => {
        if (!opener || event.source !== opener || (origin !== '*' && event.origin !== origin)) return;
        if (event.data?.channel === channel && event.data.type === 'view') {
          const view = event.data.payload;
          clearInterval(slideTimer);
          render(view);
          if (view?.intro) slideTimer = setInterval(() => render(view), 150);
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
  const nextTrack = el('next-track');
  const trackName = el('track-name');
  let currentMusicTitle = '';

  const appearanceKey = 'trivia-tavern:appearance';
  const musicKey = 'trivia-tavern:music-playlist';
  const volumeKey = 'trivia-tavern:music-volume';
  let volume = 100;
  try {
    const saved = JSON.parse(localStorage.getItem(volumeKey));
    if (Number.isInteger(saved) && saved >= 0 && saved <= 100) volume = saved;
  } catch {}
  let answering = false;
  const applyMusicVolume = () => music?.setVolume(volume / 100 * (answering ? .35 : 1));
  function setAnswering(value) {
    if (value === answering) return;
    answering = value;
    applyMusicVolume();
  }
  applyMusicVolume();

  const catalog = music?.catalog ?? [];
  let enabledTracks = catalog.map(track => track.id);
  try {
    const savedTracks = JSON.parse(localStorage.getItem(musicKey));
    if (Array.isArray(savedTracks)) {
      const eventCues = ['opening', 'topics', 'round-transition'];
      const hasCueSettings = savedTracks.some(id => eventCues.includes(id));
      enabledTracks = catalog.filter(track => savedTracks.includes(track.id) ||
        (!hasCueSettings && eventCues.includes(track.id))).map(track => track.id);
    }
  } catch {}
  music?.setPlaylist(enabledTracks);
  let appearance = normalize(typeof gameContent !== 'undefined' ? gameContent.appearance : undefined);
  let explicitBackground = false;
  try {
    const storedAppearance = JSON.parse(localStorage.getItem(appearanceKey));
    explicitBackground = storedAppearance && (Object.hasOwn(storedAppearance, '_explicitBackground')
      ? Boolean(storedAppearance._explicitBackground) : Object.hasOwn(storedAppearance, 'background'));
    appearance = normalize({ ...appearance, ...storedAppearance });
  } catch {}
  applyAppearance(appearance);
  let latestHostAnswer;
  function publish(view, hostAnswer = latestHostAnswer) {
    latestHostAnswer = hostAnswer;
    const roundAppearance = explicitBackground || !view.roundBackground ? appearance :
      normalize({ ...appearance, background: view.roundBackground });
    if (explicitBackground && view.roundNumber) {
      const names = { classic: 'Классический', winter: 'Зимний', travelers: 'Путешественнический', royal: 'Королевский', magic: 'Магический' };
      view.roundTitle = (names[appearance.background] || names.classic) + ' раунд · ' + view.roundNumber;
      view.roundBackground = appearance.background;
    }
    view = { ...view, appearance: roundAppearance, musicTitle: currentMusicTitle };
    latest = view;
    if (room) {
      room.publish(view, hostAnswer);
      return;
    }
    if (screen && !screen.closed) send(screen, 'view', latest);
  }

  function play(round) {
    if (!['intro', 'round-transition'].includes(round)) activeRound = round;
    if (muted || !music) return;
    music.play(round === 'intro' ? 'opening' : round);
  }

  function connect() {
    addEventListener('message', event => {
      if (!screen || event.source !== screen || (origin !== '*' && event.origin !== origin)) return;
      if (event.data?.channel === channel && event.data.type === 'ready' && latest) publish(latest);
    });
    const audienceButton = el('audience-window');
    if (room) {
      audienceButton.remove();
    } else {
      audienceButton.hidden = false;
      audienceButton.onclick = () => {
        if (screen && !screen.closed) {
          screen.focus();
          return;
        }
        const url = new URL('screen.html', location.href);
        screen = window.open(url.href, '_blank', 'popup,width=1280,height=800');
        el('audience-note').textContent = screen ? '' : 'Разрешите всплывающие окна и нажмите ещё раз.';
      };
    }
    const settings = document.createElement('button');
    settings.textContent = 'Оформление';
    settings.setAttribute('aria-haspopup', 'dialog');
    el('sound').before(settings);
    settings.onclick = () => {
      const panel = document.createElement('dialog');
      panel.className = 'appearance-dialog';
      panel.setAttribute('aria-labelledby', 'appearance-title');
      panel.innerHTML = '<h2 id="appearance-title">Оформление</h2><form method="dialog"><label>Фон <select name="background">' +
        Object.entries(backgrounds).map(([id, label]) => '<option value="' + id + '">' + label + '</option>').join('') +
        '</select></label><div class="appearance-preview" aria-hidden="true"></div>' +
        '<label>Затемнение <output for="background-dim"></output><input id="background-dim" name="backgroundDim" type="range" min="0" max="90" step="5"></label>' +
        '<label>Размытие <output for="background-blur"></output><input id="background-blur" name="backgroundBlur" type="range" min="0" max="20"></label>' +
        '<label><input name="showTopicCovers" type="checkbox"> Обложки на игровом поле</label>' +
        '<label><input name="showAnswerImages" type="checkbox"> Иллюстрации ответов у ведущего</label>' +
        '<label><input name="showAnswersToHost" type="checkbox"> Показывать правильный ответ ведущему</label>' +
        (catalog.length ? '<fieldset class="appearance-music"><legend>Музыка в игре</legend>' +
          '<label>Громкость <output for="music-volume"></output><input id="music-volume" name="musicVolume" type="range" min="0" max="100"></label><p>Включённые композиции будут звучать по очереди.</p><div class="music-track-list">' +
          catalog.map(track => '<label><input type="checkbox" name="musicTrack" value="' + escape(track.id) + '"> ' + escape(track.title) + '</label>').join('') +
          '</div></fieldset>' : '') +
        '<div class="row"><button type="button" data-reset>Сбросить</button><button class="primary">Готово</button></div></form>';
      document.body.append(panel);
      const form = panel.querySelector('form');
      const preview = panel.querySelector('.appearance-preview');
      const dimValue = form.querySelector('output[for="background-dim"]');
      const blurValue = form.querySelector('output[for="background-blur"]');
      const volumeInput = form.elements.musicVolume;
      const volumeValue = form.querySelector('output[for="music-volume"]');
      const updateVolume = () => {
        if (!volumeInput) return;
        volumeValue.value = volume + '%';
        applyMusicVolume();
        try { localStorage.setItem(volumeKey, JSON.stringify(volume)); } catch {}
      };
      const updatePreview = () => {
        const shade = 'rgba(0,0,0,' + appearance.backgroundDim + ')';
        preview.style.backgroundImage = 'linear-gradient(' + shade + ',' + shade + '), url("' + backgroundUrl(appearance.background) + '")';
        preview.style.filter = 'blur(' + appearance.backgroundBlur / 3 + 'px)';
        dimValue.value = Math.round(appearance.backgroundDim * 100) + '%';
        blurValue.value = appearance.backgroundBlur + ' px';
      };
      const fill = () => {
        if (volumeInput) {
          volumeInput.value = volume;
          volumeValue.value = volume + '%';
        }
        form.elements.background.value = appearance.background;
        form.elements.backgroundDim.value = appearance.backgroundDim * 100;
        form.elements.backgroundBlur.value = appearance.backgroundBlur;
        form.elements.showTopicCovers.checked = appearance.showTopicCovers;
        form.elements.showAnswerImages.checked = appearance.showAnswerImages;
        form.elements.showAnswersToHost.checked = appearance.showAnswersToHost;
        form.querySelectorAll('input[name="musicTrack"]').forEach(input => { input.checked = enabledTracks.includes(input.value); });
      };
      const update = () => {
        applyAppearance(appearance);
        updatePreview();
        try {
          localStorage.setItem(appearanceKey, JSON.stringify({ ...appearance, _explicitBackground: explicitBackground }));
          localStorage.setItem(musicKey, JSON.stringify(enabledTracks));
        } catch {}
        music?.setPlaylist(enabledTracks);
        if (activeRound && !muted && !music?.playing && enabledTracks.length) play(activeRound);
        if (latest) publish(latest);
        window.dispatchEvent(new Event('trivia-appearance-change'));
      };
      fill();
      updatePreview();
      form.elements.background.onchange = () => { explicitBackground = true; update(); };
      form.oninput = event => {
        if (event.target === volumeInput) {
          volume = volumeInput.valueAsNumber;
          updateVolume();
          return;
        }
        appearance = normalize({ background: form.elements.background.value, backgroundDim: Number(form.elements.backgroundDim.value) / 100, backgroundBlur: Number(form.elements.backgroundBlur.value), showTopicCovers: form.elements.showTopicCovers.checked, showAnswerImages: form.elements.showAnswerImages.checked, showAnswersToHost: form.elements.showAnswersToHost.checked });
        enabledTracks = Array.from(form.querySelectorAll('input[name="musicTrack"]:checked'), input => input.value);
        update();
      };
      panel.querySelector('[data-reset]').onclick = () => {
        appearance = normalize(typeof gameContent !== 'undefined' ? gameContent.appearance : undefined);
        explicitBackground = false;
        enabledTracks = catalog.map(track => track.id);
        volume = 100;
        fill();
        updateVolume();
        update();
      };
      panel.onclose = () => panel.remove();
      panel.showModal();
    };
    if (music) {
      sound.hidden = false;
      music.onChange = title => {
        currentMusicTitle = title || '';
        if (latest) publish(latest);
        sound.textContent = title ? 'Музыка: вкл.' : 'Музыка: выкл.';
        sound.setAttribute('aria-pressed', Boolean(title));
        if (nextTrack) nextTrack.hidden = !title;
        if (trackName) {
          trackName.textContent = title;
          trackName.hidden = !title;
        }
      };
      sound.onclick = () => {
        muted = music.playing;
        if (muted) music.stop();
        else play(activeRound || 'quiz');
      };
      if (nextTrack) nextTrack.onclick = () => music.skip();
    }
  }

  function setHostAnswerVisibility(visible) {
    appearance = normalize({ ...appearance, showAnswersToHost: visible });
    try {
      localStorage.setItem(appearanceKey, JSON.stringify({ ...appearance, _explicitBackground: explicitBackground }));
    } catch {}
  }

  return { connect, play, publish, renderIntro, setHostAnswerVisibility, setAnswering, get showAnswerImages() { return appearance.showAnswerImages; }, get showAnswersToHost() { return appearance.showAnswersToHost; } };
})();

