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

test('offers ten distinct compositions and defaults to all enabled', () => {
  const { music } = player();
  assert.equal(music.catalog.length, 10);
  assert.equal(new Set(music.catalog.map(track => track.id)).size, 10);
  assert.equal(new Set(music.catalog.map(track => track.title)).size, 10);
});

test('only enabled tracks play in sequence and wrap in the enabled list', async () => {
  const { music, titles, notes, advance } = player();
  music.setPlaylist(['travelers', 'quiz']);
  assert.equal(await music.play('quiz'), true);
  const boundary = 0.05 + 16 * 4 * 60 / 112;
  advance(boundary + 1);
  assert.deepEqual(titles.slice(0, 2), ['Огонь в камине', 'Вечер путников']);
  assert.ok(notes.some(time => Math.abs(time - boundary) < 0.001));
  advance(110);
  assert.deepEqual(titles.slice(0, 3), ['Огонь в камине', 'Вечер путников', 'Огонь в камине']);
  assert.ok(!titles.includes('Снег за окном'));
});

test('changing game modes keeps the current composition and playlist position', async () => {
  const { music, titles, notes } = player();
  music.setPlaylist(['quiz', 'travelers']);
  await music.play('quiz');
  const title = titles.at(-1);
  const scheduled = notes.length;
  assert.equal(await music.play('final'), true);
  assert.equal(notes.length, scheduled);
  assert.equal(titles.at(-1), title);
});

test('skipping and removing a playing track respect the enabled list', async () => {
  const { music, titles } = player();
  music.setPlaylist(['quiz', 'candles']);
  await music.play('quiz');
  music.skip();
  assert.equal(titles.at(-1), 'Последняя свеча');
  music.setPlaylist(['quiz']);
  assert.equal(titles.at(-1), 'Огонь в камине');
});

test('an empty playlist stops playback and blocks future starts', async () => {
  const { music, titles, notes, timers } = player();
  await music.play('quiz');
  music.setPlaylist([]);
  assert.equal(music.playing, false);
  assert.equal(titles.at(-1), '');
  const scheduled = notes.length;
  assert.equal(await music.play('quiz'), false);
  assert.equal(notes.length, scheduled);
  assert.equal(timers.size, 0);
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
  assert.deepEqual(titles, ['Праздник начинается', '']);
  assert.equal(timers.size, 0);
});
