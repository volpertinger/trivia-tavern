'use strict';

const { readFileSync } = require('node:fs');
const path = require('node:path');
const { runInNewContext } = require('node:vm');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const filename = path.join(__dirname, '../core/music.js');
const source = readFileSync(filename, 'utf8');
const appSource = readFileSync(path.join(__dirname, '../core/app.js'), 'utf8');

function player({ resume = async () => {}, locationProtocol = 'http:' } = {}) {
  const timers = new Set();
  const notes = [];
  const media = [];
  const buses = [];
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
        connect(target) {
          if (target === audio.destination) buses.push(this);
          return target;
        },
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
  class MediaAudio {
    constructor(src) { this.src = src; this.volume = 1; this.currentTime = 0; media.push(this); }
    play() { return Promise.resolve(); }
    pause() { this.paused = true; }
  }
  const window = { AudioContext, Audio: MediaAudio };
  runInNewContext(source, {
    window,
    location: { protocol: locationProtocol },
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
  return { music, titles, notes, media, buses, timers, advance };
}

test('offers the ten game scores and three licensed event cues', () => {
  const { music } = player();
  assert.equal(music.catalog.length, 13);
  assert.equal(new Set(music.catalog.map(track => track.id)).size, 13);
  assert.ok(music.catalog.some(track => track.id === 'topics' && track.title === 'Quiz Master'));
});

test('the opening bumper continues into the topic presentation track', async () => {
  const { music, titles, media } = player();
  music.setPlaylist(['opening', 'topics']);
  assert.equal(await music.play('opening'), true);
  assert.equal(media[0].src, '/core/assets/music/funky-intro.mp3');
  media[0].onended();
  await Promise.resolve();
  assert.equal(media[1].src, '/core/assets/music/quiz-master.mp3');
  assert.deepEqual(titles.slice(-2), ['Фанковое вступление', 'Quiz Master']);
});


test('topic presentation uses only the transition cue and returns to the base playlist', () => {
  assert.match(appSource, /function showIntro\(roundIndex, music = 'round-transition'\)[\s\S]*?stage\.play\(music\)/);
  assert.match(appSource, /function finishIntro\(\)\s*\{\s*intro = undefined;\s*stage\.play\('quiz'\);\s*\}/);
  assert.match(appSource, /await showRoundIntro\(roundIndex, music\);/);
  assert.match(appSource, /showRoundIntro\('round-transition'\)/);
});

test('event cues use local relative paths when the game is opened from disk', async () => {
  const { music, media } = player({ locationProtocol: 'file:' });
  assert.equal(await music.play('opening'), true);
  assert.equal(media[0].src, '../../core/assets/music/funky-intro.mp3');
});

test('round transition cue resumes the active round score after playback', async () => {
  const { music, titles, media } = player();
  music.setPlaylist(['quiz', 'list', 'round-transition']);
  await music.play('quiz');
  music.skip();
  assert.equal(titles.at(-1), 'Танец у очага');
  assert.equal(await music.play('round-transition'), true);
  assert.equal(media[0].src, '/core/assets/music/gameshow-brazz.mp3');
  media[0].onended();
  await Promise.resolve();
  assert.equal(titles.at(-1), 'Танец у очага');
});

test('skipping an event cue cancels it and returns to the round score', async () => {
  const { music, titles, media } = player();
  music.setPlaylist(['list', 'round-transition']);
  await music.play('list');
  await music.play('round-transition');
  music.skip();
  assert.equal(media[0].paused, true);
  assert.equal(titles.at(-1), 'Танец у очага');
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


test('volume applies to current and future synthesized tracks and MP3 cues', async () => {
  const { music, buses, media } = player();
  music.setVolume(0.5);
  await music.play('quiz');
  assert.equal(buses.at(-1).gain.value, 0.135);
  music.setVolume(0);
  assert.equal(buses.at(-1).gain.value, 0);
  assert.equal(music.playing, true);

  await music.play('opening');
  assert.equal(media[0].volume, 0);
  music.setVolume(0.25);
  assert.equal(media[0].volume, 0.12);
  media[0].onended();
  assert.equal(media[1].volume, 0.12);
  music.setVolume(5);
  assert.equal(media[1].volume, 0.48);
  music.setVolume(NaN);
  assert.equal(media[1].volume, 0.48);
});

test('current track is shown in the top-right music label on host and audience screens', () => {
  const hostPages = ['games/demo/index.html', 'games/polnoch/index.html'];
  const audiencePages = ['games/demo/screen.html', 'games/polnoch/screen.html'];
  for (const page of hostPages) {
    const html = readFileSync(path.join(__dirname, '..', page), 'utf8');
    assert.match(html, /id="track-name" class="music-now-playing"/);
    assert.equal([...html.matchAll(/id="track-name"/g)].length, 1);
    assert.ok(html.indexOf('id="track-name"') < html.indexOf('id="sound"'));
  }
  for (const page of audiencePages) {
    const html = readFileSync(path.join(__dirname, '..', page), 'utf8');
    assert.match(html, /id="stage-track" class="music-now-playing"/);
  }
  const stage = readFileSync(path.join(__dirname, '../core/stage.js'), 'utf8');
  assert.match(stage, /musicTitle: currentMusicTitle/);
  assert.match(stage, /track\.textContent = view\.musicTitle/);
  assert.match(stage, /if \(latest\) publish\(latest\)/);
  assert.match(readFileSync(path.join(__dirname, '../core/styles.css'), 'utf8'), /\.music-now-playing\s*\{[^}]*position: fixed;[^}]*top:[^}]*right:/s);
});
