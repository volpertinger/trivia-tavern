'use strict';

window.quizMusic = (() => {
  const tracks = {
    quiz: [112, 'sine', [0, 1.5, 2, 3], [48, 45, 41, 43],
      [[76, 72, 67, 72], [76, 74, 72, null], [77, 76, 72, 69], [74, 71, 67, null]]],
    estimate: [92, 'triangle', [0.5, 1.5, 2.5, 3.5], [45, 45, 41, 40],
      [[69, null, 72, 76], [null, 71, 69, null], [72, 69, null, 65], [68, null, 71, 76]]],
    list: [126, 'triangle', [0, 0.75, 2, 2.75], [50, 47, 43, 45],
      [[74, 78, 81, 78], [71, 74, 78, 74], [67, 71, 74, 79], [76, 73, 69, null]]],
    final: [76, 'sine', [0, 1, 2, 3], [45, 41, 36, 40],
      [[69, null, 76, 72], [77, null, 76, 72], [67, 72, 76, null], [80, 76, 71, null]]]
  };
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!Audio) return null;
  let audio;
  let bus;
  let interval;
  let current;
  let generation = 0;

  function stop() {
    generation++;
    current = undefined;
    clearInterval(interval);
    if (bus) {
      const oldBus = bus;
      oldBus.gain.setTargetAtTime(0, audio.currentTime, 0.02);
      setTimeout(() => oldBus.disconnect(), 120);
      bus = undefined;
    }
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

  async function play(round) {
    if (round === current) return true;
    stop();
    const request = generation;
    try {
      audio ??= new Audio();
      if (audio.state !== 'running') await audio.resume();
    } catch {
      return false;
    }
    if (request !== generation || audio.state !== 'running') return Boolean(current);
    current = round;
    bus = audio.createGain();
    bus.gain.value = 0.27;
    bus.connect(audio.destination);
    const [bpm, voice, pulse, bass, melody] = tracks[round] || tracks.quiz;
    const beat = 60 / bpm;
    let bar = 0;
    let next = audio.currentTime + 0.05;
    function schedule() {
      if (next < audio.currentTime) next = audio.currentTime + 0.05;
      if (next > audio.currentTime + 0.35) return;
      const root = bass[bar];
      note(root, next, 1.65 * beat, 0.12, 'sine');
      note(root + 7, next + 2 * beat, 1.55 * beat, 0.08, 'sine');
      melody[bar].forEach((pitch, step) => note(pitch, next + pulse[step] * beat, beat * 0.67, 0.13, voice));
      next += beat * 4;
      bar = (bar + 1) % melody.length;
    }
    schedule();
    interval = setInterval(schedule, 125);
    return true;
  }

  return { play, stop, get playing() { return Boolean(current); } };
})();
