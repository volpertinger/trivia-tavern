'use strict';

window.quizMusic = (() => {
  const tracks = {
    intro: ['Праздник начинается', 148, 'triangle', [0, 0.75, 1.5, 2.75], [48, 53, 55, 48],
      [[72, 76, 79, 84], [81, 77, 72, 77], [74, 79, 83, 86], [84, 79, 76, 72]]],
    quiz: ['Огонь в камине', 112, 'sine', [0, 1.5, 2, 3], [48, 45, 41, 43],
      [[76, 72, 67, 72], [76, 74, 72, null], [77, 76, 72, 69], [74, 71, 67, null]]],
    estimate: ['Песочные часы', 92, 'triangle', [0.5, 1.5, 2.5, 3.5], [45, 45, 41, 40],
      [[69, null, 72, 76], [null, 71, 69, null], [72, 69, null, 65], [68, null, 71, 76]]],
    list: ['Танец у очага', 126, 'triangle', [0, 0.75, 2, 2.75], [50, 47, 43, 45],
      [[74, 78, 81, 78], [71, 74, 78, 74], [67, 71, 74, 79], [76, 73, 69, null]]],
    final: ['До полуночи', 76, 'sine', [0, 1, 2, 3], [45, 41, 36, 40],
      [[69, null, 76, 72], [77, null, 76, 72], [67, 72, 76, null], [80, 76, 71, null]]],
    snowfall: ['Снег за окном', 84, 'sine', [0, 1, 2.5, 3], [48, 43, 45, 41, 50, 43, 41, 48],
      [[72, 76, 79, null], [74, null, 71, 67], [72, 76, 81, 79], [77, null, 72, 69],
       [74, 77, 81, null], [79, 74, 71, null], [72, 69, 65, 69], [67, 72, null, null]]],
    travelers: ['Вечер путников', 105, 'triangle', [0, 0.75, 2, 3], [50, 48, 46, 45, 50, 46, 48, 50],
      [[69, 74, 77, 74], [67, 72, 76, null], [65, 70, 74, 77], [76, 73, 69, null],
       [74, 77, 81, 77], [77, 74, 70, null], [76, 72, 67, 72], [69, 65, 62, null]]],
    candles: ['Последняя свеча', 72, 'sine', [0, 1.25, 2.5, 3.25], [45, 48, 41, 43, 45, 41, 50, 40],
      [[72, 76, null, 71], [72, 79, 76, null], [69, 72, 77, null], [74, 71, 67, null],
       [69, 72, 76, 79], [77, 72, 69, null], [74, 77, 72, 69], [68, 71, 76, null]]],
    toast: ['Праздничный тост', 118, 'triangle', [0, 1, 2, 3], [48, 43, 45, 41],
      [[72, 76, 79, 76], [74, 77, 81, 77], [76, 79, 84, 79], [74, 77, 81, 84]]],
    starlight: ['Ночь в таверне', 96, 'sine', [0, 1.5, 2, 3], [43, 41, 48, 45],
      [[67, 71, 74, null], [69, 72, 76, 72], [72, 76, 79, null], [69, 74, 77, 74]]]
  };
  const musicUrl = file => typeof location !== 'undefined' && location.protocol === 'file:'
    ? '../../core/assets/music/' + file : '/core/assets/music/' + file;
  const cues = {
    opening: { title: 'Фанковое вступление', src: musicUrl('funky-intro.mp3'), next: 'topics' },
    topics: { title: 'Quiz Master', src: musicUrl('quiz-master.mp3') },
    'round-transition': { title: 'Gameshow Brazz', src: musicUrl('gameshow-brazz.mp3') }
  };
  const trackIds = Object.keys(tracks);
  const cueIds = Object.keys(cues);
  const catalog = [...trackIds.map(id => ({ id, title: tracks[id][0] })),
    ...cueIds.map(id => ({ id, title: cues[id].title }))];
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  if (!AudioContext) return null;
  let audio;
  let bus;
  let interval;
  let current;
  let generation = 0;
  let queue = [...trackIds];
  let selectedTracks = [...trackIds];
  let selectedCues = [...cueIds];
  let index = 0;
  let bar = 0;
  let next = 0;
  let title = '';
  let onChange;
  let cueAudio;
  let volume = 1;
  const scoreGain = 0.27;
  const cueGain = 0.48;

  function setVolume(value) {
    if (!Number.isFinite(value)) return;
    volume = Math.max(0, Math.min(1, value));
    if (bus) bus.gain.value = scoreGain * volume;
    if (cueAudio) cueAudio.volume = cueGain * volume;
  }

  let scoreMode = 'quiz';

  function report(value) {
    if (value === title) return;
    title = value;
    onChange?.(title);
  }

  function fadeOut() {
    if (!bus) return;
    const oldBus = bus;
    oldBus.gain.setTargetAtTime(0, audio.currentTime, 0.02);
    setTimeout(() => oldBus.disconnect(), 120);
    bus = undefined;
  }

  function connectBus() {
    bus = audio.createGain();
    bus.gain.value = scoreGain * volume;
    bus.connect(audio.destination);
  }

  function stop() {
    generation++;
    current = undefined;
    clearInterval(interval);
    stopCue();
    fadeOut();
    report('');
  }

  function stopCue() {
    if (!cueAudio) return;
    cueAudio.onended = null;
    cueAudio.onerror = null;
    cueAudio.pause();
    cueAudio.currentTime = 0;
    cueAudio = undefined;
  }

  function note(midi, time, length, volume, type) {
    if (midi === null) return;
    const oscillator = audio.createOscillator();
    const envelope = audio.createGain();
    oscillator.type = type;
    oscillator.frequency.value = 440 * 2 ** ((midi - 69) / 12);
    envelope.gain.setValueAtTime(0.001, time);
    envelope.gain.exponentialRampToValueAtTime(volume, time + 0.03);
    envelope.gain.exponentialRampToValueAtTime(0.001, time + length);
    oscillator.connect(envelope).connect(bus);
    oscillator.start(time);
    oscillator.stop(time + length + 0.02);
  }

  function schedule() {
    if (audio.state !== 'running') return;
    if (next < audio.currentTime) next = audio.currentTime + 0.05;
    if (next > audio.currentTime + 0.2) return;

    let track = tracks[queue[index]];
    // Play 16 bars, then schedule the next track on the same audio clock.
    if (bar === 16) {
      index = (index + 1) % queue.length;
      track = tracks[queue[index]];
      bar = 0;
    }

    const [name, bpm, voice, pulse, bass, melody] = track;
    const beat = 60 / bpm;
    const phraseBar = bar % melody.length;
    const phrase = Math.floor(bar / melody.length);
    const root = bass[phraseBar];
    note(root, next, 1.65 * beat, 0.12, 'sine');
    note(root + 7, next + 2 * beat, 1.55 * beat, 0.08, 'sine');
    melody[phraseBar].forEach((pitch, step) => note(pitch, next + pulse[step] * beat, beat * 0.67, 0.13, voice));
    if (phrase % 2 === 1 && phraseBar % 2 === 0) {
      note(root + 12, next + 3 * beat, beat * 0.8, 0.06, 'sine');
    }
    bar++;
    next += beat * 4;
    report(name);
  }

  function startTrack() {
    fadeOut();
    connectBus();
    bar = 0;
    next = audio.currentTime + 0.05;
    schedule();
  }

  async function play(round) {
    const mode = [...cueIds, 'quiz', 'estimate', 'list', 'final'].includes(round) ? round : 'quiz';
    if (cues[mode]) return playCue(mode);
    if (!selectedTracks.length) return false;
    if (mode === current && audio?.state === 'running') return true;
    const request = ++generation;
    try {
      audio ??= new AudioContext();
      if (audio.state !== 'running') await audio.resume();
    } catch {
      return false;
    }
    if (request !== generation || audio.state !== 'running') return false;
    if (current && interval && !cues[current]) {
      current = mode;
      scoreMode = mode;
      return true;
    }

    clearInterval(interval);
    stopCue();
    current = mode;
    scoreMode = mode;
    queue = [...selectedTracks];
    index = 0;
    startTrack();
    interval = setInterval(schedule, 100);
    return true;
  }

  async function playCue(mode) {
    if (!selectedCues.includes(mode)) {
      if (mode === 'opening' && selectedCues.includes('topics')) return playCue('topics');
      return resumeScore();
    }
    if (typeof window.Audio !== 'function') return resumeScore();
    const request = ++generation;
    clearInterval(interval);
    fadeOut();
    stopCue();
    current = mode;
    report(cues[mode].title);
    try {
      cueAudio = new window.Audio(cues[mode].src);
      cueAudio.volume = cueGain * volume;
      cueAudio.onended = () => {
        if (request !== generation) return;
        current = undefined;
        cueAudio = undefined;
        if (cues[mode].next && selectedCues.includes(cues[mode].next)) playCue(cues[mode].next);
        else resumeScore();
      };
      cueAudio.onerror = () => {
        if (request !== generation) return;
        current = undefined;
        cueAudio = undefined;
        resumeScore();
      };
      await cueAudio.play();
      return true;
    } catch {
      stopCue();
      current = undefined;
      return resumeScore();
    }
  }

  async function resumeScore() {
    if (!selectedTracks.length) {
      stop();
      return false;
    }
    const request = ++generation;
    try {
      audio ??= new AudioContext();
      if (audio.state !== 'running') await audio.resume();
    } catch {
      return false;
    }
    if (request !== generation || audio.state !== 'running') return false;
    stopCue();
    current = scoreMode;
    if (!queue.length || !queue.includes(queue[index])) {
      queue = [...selectedTracks];
      index = 0;
    }
    clearInterval(interval);
    startTrack();
    interval = setInterval(schedule, 100);
    return true;
  }

  function setPlaylist(ids) {
    const nextQueue = trackIds.filter(id => Array.isArray(ids) && ids.includes(id));
    selectedCues = cueIds.filter(id => Array.isArray(ids) && ids.includes(id));
    selectedTracks = nextQueue;
    if (!nextQueue.length && !selectedCues.length) {
      stop();
      queue = [];
      return;
    }
    if (cues[current]) {
      queue = [...nextQueue];
      if (!selectedCues.includes(current)) resumeScore();
      return;
    }
    if (!nextQueue.length) {
      stop();
      queue = [];
      return;
    }
    if (!current) {
      queue = [...nextQueue];
      return;
    }
    const currentTrack = queue[index];
    queue = [...nextQueue];
    const nextIndex = queue.indexOf(currentTrack);
    if (nextIndex === -1) {
      index = 0;
      startTrack();
    } else {
      index = nextIndex;
    }
  }

  function skip() {
    if (!current) return;
    if (cues[current]) {
      const mode = current;
      generation++;
      stopCue();
      current = undefined;
      if (cues[mode].next && selectedCues.includes(cues[mode].next)) playCue(cues[mode].next);
      else resumeScore();
      return;
    }
    if (!queue.length) return;
    index = (index + 1) % queue.length;
    startTrack();
  }

  return { play, stop, skip, setPlaylist, setVolume, catalog, set onChange(listener) { onChange = listener; }, get playing() { return Boolean(current); } };
})();

