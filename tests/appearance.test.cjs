'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const { once } = require('node:events');
const { compileFunction } = require('node:vm');
const root=path.resolve(__dirname,'..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const stage = 'core/stage.js';
const contentFile = 'games/polnoch/content.js';
const compile = (file, parameters = [], suffix = '') =>
  compileFunction(read(file) + suffix, parameters, { filename: path.join(root, file) });
for(const file of ['core/stage.js','core/app.js','games/polnoch/content.js']) test('syntax '+file,()=>assert.doesNotThrow(()=>new Function(read(file))));
function boot(saved, roundBackground){
 let layer, published;
 const window={quizRoom:{publish:v=>published=v}};
 const document={getElementById:id=>id==='tavern-background'?layer:null,createElement:()=>({style:{},setAttribute(){}}),body:{classList:{contains:()=>false},style:{},toggleAttribute(){},prepend:v=>layer=v}};
 compile(stage, ['window', 'document', 'location', 'localStorage', 'gameContent'])(window,document,{protocol:'http:',origin:'http://localhost'},{getItem:()=>saved},{});
 window.quizStage.publish({mode:'quiz', roundBackground});
 return {appearance:published.appearance,style:layer.style};
}
const defaults={background:'winter',backgroundDim:.45,backgroundBlur:0,showTopicCovers:true,showAnswerImages:true};
test('default appearance',()=>assert.deepEqual(boot(null).appearance,defaults));
test('previously saved background remains an explicit round override',()=>{
 const view=boot(JSON.stringify({background:'magic'}),'royal');
 assert.equal(view.appearance.background,'magic');
});
test('round default applies when the host has no explicit override',()=>{
 const view=boot(null,'royal');
 assert.equal(view.appearance.background,'royal');
});
test('saved settings and clamping',()=>assert.deepEqual(boot(JSON.stringify({background:'magic',backgroundDim:2,backgroundBlur:-4,showTopicCovers:false})).appearance,{...defaults,background:'magic',backgroundDim:.9,showTopicCovers:false}));
test('corrupt storage',()=>assert.deepEqual(boot('{bad').appearance,defaults));
test('invalid background',()=>assert.equal(boot(JSON.stringify({background:'../../bad'})).appearance.background,'winter'));
test('background style',()=>{const s=boot(null).style;assert.match(s.backgroundImage,/winter\.webp/);assert.match(s.backgroundImage,/0\.45/);assert.equal(s.filter,'blur(0px)');});
test('all background files exist',()=>{for(const name of ['classic','winter','travelers','royal','magic'])assert.ok(fs.existsSync(path.join(root,'core/assets/backgrounds',name+'.webp')), 'Missing '+name+'.webp');});
test('all topic covers declared and present',()=>{const c=compile(contentFile, [], '\nreturn gameContent;')();assert.equal(c.media.topics?.length,c.quiz.length);for(const cover of c.media.topics)assert.ok(fs.existsSync(path.join(root,'games/polnoch',cover.src)),cover.src);});

const { spawn } = require('node:child_process');

test('every question declares a photo and answer art points to separate files', () => {
  const content = compile(contentFile, [], '\nreturn gameContent;')();
  const { quiz, media } = content;
  assert.equal(media.quiz.length, quiz.flatMap(([, cards]) => cards).length);
  const photos = [...media.quiz, media.final];
  for (const photo of photos) {
    assert.match(photo.src, /^assets\/\d{1,2}\.jpg$/);
    assert.ok(photo.alt);
  }
  assert.ok(Object.keys(media.answers).length);
  for (const [question, image] of Object.entries(media.answers)) {
    assert.ok(photos.some(photo => photo.src === question), question);
    assert.ok(image.alt);
    assert.ok(fs.existsSync(path.join(root, 'games/polnoch', image.src)), image.src);
  }
});

test('shared desktop applies the current round background to its own document', () => {
  const { appearance, style } = boot(null, 'royal');
  assert.equal(appearance.background, 'royal');
  assert.match(style.backgroundImage, /royal\.webp/);
});

test('local server serves real media with the correct type', { timeout: 5000 }, async t => {
  const workspace = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'trivia-appearance-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, PORT: '0', TRIVIA_LAUNCHER: '1', TRIVIA_IP: '127.0.0.1', TRIVIA_STUDIO_HOME: workspace,
      TRIVIA_TIMERS: JSON.stringify({ questionSeconds: 42, answerSeconds: 17, finalSeconds: 63, manualTimers: true }) }
  });
  const stopped = once(child, 'exit');
  t.after(async () => {
    // Closing the launcher pipe lets Node flush the server's coverage.
    const timeout = setTimeout(() => child.kill(), 2_000);
    child.stdin.end();
    try {
      const [code] = await stopped;
      assert.equal(code, 0);
    } finally {
      clearTimeout(timeout);
      await fs.promises.rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
  let banner = '';
  for await (const chunk of child.stdout) {
    banner += chunk;
    if (banner.includes('\n')) break;
  }
  const host = new URL(banner.split('\t')[1]);
  const { origin } = host;
  const login = await fetch(host, { redirect: 'manual' });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const recovery = await fetch(origin + '/api/host', {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'recover' })
  });
  const { settings } = (await recovery.json()).view;
  assert.deepEqual([settings.questionSeconds, settings.answerSeconds, settings.finalSeconds, settings.manualTimers],
    [42, 17, 63, true]);
  const src = '/games/polnoch/media/answers/clock.webp';
  const publish = async scene => {
    const response = await fetch(origin + '/api/host', {
      method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'publish', view: { scene } })
    });
    assert.equal(response.status, 200);
  };
  assert.equal((await fetch(origin + src)).status, 404);
  const preview = await fetch(origin + src, { headers: { cookie } });
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get('content-type'), 'image/webp');
  await publish({ question: 'Q', answer: 'A', answerImage: { src } });
  assert.equal((await fetch(origin + src)).status, 404);
  await publish({ question: 'Q', answer: 'A', answerRevealed: true, answerImage: { src } });
  for (const asset of [
    '/core/assets/backgrounds/winter.webp',
    '/games/polnoch/media/topics/world.webp',
    src
  ]) {
    const response = await fetch(origin + asset);
    assert.equal(response.status, 200, asset);
    assert.equal(response.headers.get('content-type'), 'image/webp');
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
  }
  await publish(null);
  assert.equal((await fetch(origin + src)).status, 404);
  for (const asset of [
    '/core/assets/music/funky-intro.mp3',
    '/core/assets/music/quiz-master.mp3',
    '/core/assets/music/gameshow-brazz.mp3'
  ]) {
    const response = await fetch(origin + asset);
    assert.equal(response.status, 200, asset);
    assert.equal(response.headers.get('content-type'), 'audio/mpeg');
    assert.ok((await response.arrayBuffer()).byteLength > 1000);
  }
  const bank = JSON.parse(read('question-bank/bank.json'));
  const coverFormats = {
    '.svg': ['image/svg+xml', bytes => /<svg\b/.test(bytes.toString('utf8'))],
    '.jpg': ['image/jpeg', bytes => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) && bytes.subarray(-2).equals(Buffer.from([0xff, 0xd9]))],
    '.png': ['image/png', bytes => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
    '.webp': ['image/webp', bytes => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP']
  };
  coverFormats['.jpeg'] = coverFormats['.jpg'];
  for (const topic of bank.topics) {
    const format = coverFormats[path.extname(topic.illustration).toLowerCase()];
    assert.ok(format, topic.id + ': unsupported cover format');
    const response = await fetch(origin + '/question-bank/' + topic.illustration);
    assert.equal(response.status, 200, topic.id);
    assert.equal(response.headers.get('content-type'), format[0], topic.id);
    assert.ok(format[1](Buffer.from(await response.arrayBuffer())), topic.id + ': invalid image signature');
  }
  assert.equal((await fetch(origin + '/question-bank/bank.json')).status, 404);
  assert.equal((await fetch(origin + '/question-bank/additional-questions.json')).status, 404);
  const missing = await fetch(origin + '/question-bank/media/topics/absent.webp');
  assert.equal(missing.status, 404);
});


test('desktop packs expose only the shared game entry point', () => {
  for (const pack of ['demo', 'polnoch']) {
    const page = read('games/' + pack + '/index.html');
    assert.match(page, /id="join-toggle"/);
    assert.match(page, /id="lobby-join"/);
    assert.doesNotMatch(page, /id="audience-window"/);
    assert.equal(fs.existsSync(path.join(root, 'games', pack, 'screen.html')), false);
  }
  assert.doesNotMatch(read('core/stage.js'), /window\.open\(/);
});

test('text on photos has opaque surfaces and palette contrast meets 4.5:1', () => {
  const css = require('./style-source.cjs').styleSource(path.join(root,'core/styles.css'));
  assert.match(css, /dialog\s*\{[^}]*background:\s*var\(--dialog\)/);
  assert.match(css, /\.wrap > header, \.round-title, \.scores, \.footer[^{}]*\{[^}]*background: var\(--dialog\)/);
  assert.match(css, /\.intro-title\s*\{[^}]*background: #[\da-f]{6};/i);
  assert.doesNotMatch(css, /(?:button:disabled|\.stage-score\.missed|\.stage \.tile\.used)\s*\{[^}]*opacity:/);
  const colors = source => Object.fromEntries([...source.matchAll(/--([\w-]+):\s*(#[\da-f]{6})(?![\da-f])/gi)].map(([, key, value]) => [key, value]));
  const luminance = hex => hex.slice(1).match(/../g).map(value => {
    const channel = parseInt(value, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
  function check(foreground, background) {
    const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
    assert.ok((light + 0.05) / (dark + 0.05) >= 4.5, foreground + ' on ' + background);
  }
  for (const pack of ['demo', 'polnoch']) {
    const palette = { ...colors(css), ...colors(read('games/' + pack + '/theme.css')) };
    for (const ink of ['ink', 'muted', 'gold', 'mint', 'red']) check(palette[ink], palette.dialog);
    check(palette.muted, palette.bg);
    check(palette.ink, palette.raised);
    check(palette.gold, palette.card);
  }
  const [, intro] = css.match(/\.intro-title\s*\{([^}]+)}/);
  check(intro.match(/color:\s*(#[\da-f]{6})/i)[1], intro.match(/background:\s*(#[\da-f]{6})/i)[1]);
});

test('the shared desktop only renders the answer after explicit reveal', () => {
  const source = read('core/app.js');
  const start = source.indexOf('  function answerMarkup(');
  const end = source.indexOf('  function collectStakes(', start);
  const markup = compileFunction(source.slice(start, end) + '\nreturn answerMarkup;', ['stage', 'media', 'escapeText']);
  const legacy = boot(JSON.stringify({ showAnswersToHost: true })).appearance;
  assert.equal(legacy.showAnswersToHost, undefined);
  assert.equal(markup(legacy, {}, String)('Секрет'), '');
  assert.match(markup(legacy, {}, String)('Секрет', null, false, true), /Секрет/);
});


test('host retains the configured music volume across scenes', () => {
  let layer;
  const settings = { getItem: key => key.endsWith(':music-volume') ? '60' : null };
  const volumes = [];
  const window = { quizMusic: { setVolume: value => volumes.push(value), setPlaylist() {}, play() {} } };
  const document = {
    getElementById: id => id === 'tavern-background' ? layer : null,
    createElement: () => ({ style: {}, setAttribute() {} }),
    body: { classList: { contains: () => false }, style: {}, toggleAttribute() {}, prepend: element => { layer = element; } },
  };
  compile(stage, ['window', 'document', 'location', 'localStorage', 'gameContent'])(window, document,
    { protocol: 'http:', origin: 'http://localhost' }, settings, {});
  window.quizStage.play('opening');
  window.quizStage.play('quiz');
  assert.deepEqual(volumes, [.6]);
});


test('image-only clue uses the shared desktop photo layout without a blank question', () => {
  const source = read('core/app.js');
  const start = source.indexOf('  function questionMarkup(');
  const end = source.indexOf('  function answerMarkup(', start);
  const markup = compileFunction(source.slice(start, end) + '\nreturn questionMarkup;', ['timerMarkup', 'escapeText']);
  const html = markup(() => '', String)('', { src: 'media/example.jpg', alt: 'Кадр' }, false, 'image');
  assert.match(html, /clue-image-first/);
  assert.match(html, /src="media\/example.jpg"/);
  assert.doesNotMatch(html, /class="question"/);
});

test('next track remains visible and is disabled whenever music is not playing', () => {
  const buttons = Object.fromEntries(['sound', 'next-track', 'track-name'].map(id => [id, {
    hidden: false, disabled: id === 'next-track', before() {}, setAttribute() {}
  }]));
  let skipped = 0, layer;
  const music = { catalog: [], setVolume() {}, setPlaylist() {}, skip() { skipped++; } };
  const window = { quizMusic: music };
  const document = { getElementById: id => id === 'tavern-background' ? layer : buttons[id],
    createElement: () => ({ style: {}, setAttribute() {} }),
    body: { classList: { contains: () => false }, style: {}, toggleAttribute() {}, prepend: v => layer = v } };
  compile(stage, ['window', 'document', 'location', 'localStorage', 'gameContent'])(window, document,
    { protocol: 'file:' }, { getItem: () => null }, {});
  window.quizStage.connect();
  const next = buttons['next-track'];
  assert.equal(next.hidden, false);
  assert.equal(next.disabled, true);
  next.onclick();
  assert.equal(skipped, 0);
  music.onChange('A track');
  assert.equal(next.disabled, false);
  next.onclick();
  assert.equal(skipped, 1);
  music.onChange('');
  assert.equal(next.hidden, false);
  assert.equal(next.disabled, true);
  next.onclick();
  assert.equal(skipped, 1);
  for (const pack of ['demo', 'polnoch']) {
    assert.match(read('games/' + pack + '/index.html'), /id="next-track" disabled/);
  }
});
