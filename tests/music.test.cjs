'use strict';

const { readFileSync } = require('node:fs');
const path = require('node:path');
const { runInNewContext } = require('node:vm');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const filename = path.join(__dirname, '../core/music.js');
const source = readFileSync(filename, 'utf8');

function player({ resume = async () => {} } = {}) {
  const timers = new Set();
  const notes = [];
  let audio;
  class AudioContext {
    constructor() {
      audio = this;
      this.currentTime = 0;
      this.state = 'suspended';
      this.destination = {};
    }
    async resume() {
      await resume();
      this.state = 'running';
    }
    createGain() {
      return {
        gain: { setTargetAtTime() {}, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect(target) { return target; },
        disconnect() {}
      };
    }
    createOscillator() {
      return {
        frequency: {},
        connect(target) { return target; },
        start(time) { notes.push(time); },
        stop() {}
      };
    }
  }
  const window = { AudioContext };
  runInNewContext(source, {
    window,
    setInterval(callback) {
      timers.add(callback);
      return callback;
    },
    clearInterval(callback) { timers.delete(callback); },
    setTimeout(callback) { callback(); }
  }, { filename });
  const music = window.quizMusic;
  const titles = [];
  music.onChange = title => titles.push(title);
  function advance(seconds) {
    const until = audio.currentTime + seconds;
    while (audio.currentTime < until) {
      audio.currentTime += 0.1;
      for (const tick of timers) tick();
    }
  }
  return { music, titles, notes, timers, advance };
}

test('music advances at the end of each track and wraps the playlist', async () => {
  const { music, titles, notes, advance } = player();
  assert.equal(await music.play('quiz'), true);
  const boundary = 0.05 + 16 * 4 * 60 / 112;
  advance(boundary - 0.5);
  assert.deepEqual(titles, ['Огонь в камине']);
  advance(1);
  assert.equal(titles.at(-1), 'Вечер путников');
  assert.ok(notes.some(time => Math.abs(time - boundary) < 0.001));
  advance(140);
  assert.deepEqual(titles.slice(0, 5), [
    'Огонь в камине', 'Вечер путников', 'Снег за окном', 'Последняя свеча', 'Огонь в камине'
  ]);
});

test('opening another question in the same mode preserves the current track', async () => {
  const { music, titles, notes, timers } = player();
  await music.play('quiz');
  music.skip();
  const scheduled = notes.length;
  assert.equal(await music.play('quiz'), true);
  assert.equal(notes.length, scheduled);
  assert.deepEqual(titles, ['Огонь в камине', 'Вечер путников']);
  await music.play('final');
  assert.equal(titles.at(-1), 'До полуночи');
  assert.equal(timers.size, 1);
});

test('stopping cancels the queue and a pending start', async () => {
  let resume;
  const { music, titles, notes, timers, advance } = player({
    resume: () => new Promise(resolve => { resume = resolve; })
  });
  const pending = music.play('list');
  music.stop();
  resume();
  assert.equal(await pending, false);
  assert.equal(music.playing, false);
  assert.equal(notes.length, 0);

  await music.play('list');
  music.stop();
  const scheduled = notes.length;
  advance(60);
  assert.equal(notes.length, scheduled);
  assert.deepEqual(titles, ['Танец у очага', '']);
  assert.equal(timers.size, 0);
});
