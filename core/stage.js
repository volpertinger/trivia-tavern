'use strict';

window.quizStage = (() => {
  const el = id => document.getElementById(id);
  const room = window.quizRoom;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
  const appearanceDefaults = { background: 'winter', backgroundDim: .45, backgroundBlur: 0, showTopicCovers: true, showAnswerImages: true };
  const backgrounds = { classic: 'Классическая', winter: 'Зимняя', travelers: 'Путников', royal: 'Королевская', magic: 'Магическая' };
  const backgroundUrl = id => '../../core/assets/backgrounds/' + id + '.webp';
  function normalize(value) {
    const a = { ...appearanceDefaults, ...value };
    return { background: Object.hasOwn(backgrounds, a.background) ? a.background : 'winter',
      backgroundDim: Math.max(0, Math.min(.9, Number(a.backgroundDim) || 0)),
      backgroundBlur: Math.max(0, Math.min(20, Number(a.backgroundBlur) || 0)),
      showTopicCovers: a.showTopicCovers !== false, showAnswerImages: a.showAnswerImages !== false };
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

  let latest;
  let muted = false;
  let activeRound;
  let phase;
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
  const applyMusicVolume = () => { music?.setVolume(volume / 100 * (music?.setAnswering ? 1 : answering ? .35 : 1)); music?.setAnswering?.(answering); };
  function setAnswering(value) {
    if (value === answering) return;
    answering = value;
    applyMusicVolume();
  }
  applyMusicVolume();

  const catalog = music?.catalog ?? [];
  let preferences = { version: 2, enabled: catalog.map(track => track.id), muted: false };
  try {
    const saved = JSON.parse(localStorage.getItem(musicKey));
    if (window.TriviaMusicEvents) preferences = window.TriviaMusicEvents.preferences(saved,catalog);
    else if (Array.isArray(saved)) preferences.enabled = catalog.filter(t => saved.includes(t.id)).map(t => t.id);
  } catch {}
  let enabledTracks = preferences.enabled;
  muted = preferences.muted;
  const saveMusic = () => { try { localStorage.setItem(musicKey, JSON.stringify({version:2,enabled:enabledTracks,muted})); } catch {} };
  saveMusic();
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
    applyAppearance(roundAppearance);
    latest = view;
    if (room) room.publish(view, hostAnswer);
  }

  function play(round) {
    phase = round;
    if (!['intro', 'opening', 'topics', 'round-transition', 'game-end'].includes(round)) activeRound = round;
    if (muted || !music) return;
    music.play(round === 'intro' ? 'opening' : round);
  }

  function connect() {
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
        '<label><input name="showAnswerImages" type="checkbox"> Иллюстрации раскрытых ответов</label>' +
        (catalog.length ? '<fieldset class="appearance-music"><legend>Музыка в игре</legend>' +
          '<label>Громкость <output for="music-volume"></output><input id="music-volume" name="musicVolume" type="range" min="0" max="100"></label><p>Включённые композиции будут звучать по очереди.</p><div class="music-track-list">' +
          ['background','cue'].map(kind => '<fieldset><legend>' + (kind === 'background' ? 'Фоновые композиции' : 'Служебные звуки') + '</legend>' + catalog.filter(track => (track.kind || 'background') === kind).map(track => '<label><input type="checkbox" name="musicTrack" value="' + escape(track.id) + '"> ' + escape(track.title) + '</label>').join('') + '</fieldset>').join('') +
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
        form.querySelectorAll('input[name="musicTrack"]').forEach(input => { input.checked = enabledTracks.includes(input.value); });
      };
      const update = () => {
        applyAppearance(appearance);
        updatePreview();
        try {
          localStorage.setItem(appearanceKey, JSON.stringify({ ...appearance, _explicitBackground: explicitBackground }));
          saveMusic();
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
        appearance = normalize({ background: form.elements.background.value, backgroundDim: Number(form.elements.backgroundDim.value) / 100, backgroundBlur: Number(form.elements.backgroundBlur.value), showTopicCovers: form.elements.showTopicCovers.checked, showAnswerImages: form.elements.showAnswerImages.checked });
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
        sound.textContent = title || music.enabled ? 'Музыка: вкл.' : 'Музыка: выкл.';
        sound.setAttribute('aria-pressed', Boolean(title || music.enabled));
        if (nextTrack) nextTrack.disabled = !title;
        if (trackName) {
          trackName.textContent = title;
          trackName.hidden = !title;
        }
      };
      sound.onclick = () => {
        muted = music.playing || music.enabled === true;
        if (muted) music.stop();
        else play(phase || activeRound || 'quiz');
      };
      if (nextTrack) nextTrack.onclick = () => { if (!nextTrack.disabled) music.skip(); };
    }
  }

  function cue(id,key) { if (!muted) music?.cue?.(id,key); }
  function cancelEvents() { music?.cancelEvents?.(); }
  function newGame() { music?.newGame?.(); activeRound = undefined; phase = undefined; }
  return { connect, play, cue, cancelEvents, newGame, publish, renderIntro, setAnswering, get showAnswerImages() { return appearance.showAnswerImages; } };
})();
