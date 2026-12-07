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
const defaults={background:'winter',backgroundDim:.45,backgroundBlur:0,showTopicCovers:true,showAnswerImages:true,showAnswersToHost:true};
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

test('audience keeps answers private and honors appearance changes', () => {
  const elements = new Map();
  const element = () => ({ textContent: '', style: { setProperty() {} }, classList: { toggle() {} } });
  const main = element();
  Object.assign(main, { innerHTML: '', querySelector: selector =>
    selector === '.timer' && !main.innerHTML.includes('stage-clue') ? null : element() });
  elements.set('stage-main', main);
  let listener;
  const opener = { postMessage() {} };
  const document = {
    getElementById(id) {
      if (id === 'tavern-background') return elements.get(id);
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id);
    },
    createElement: () => ({ ...element(), setAttribute() {} }),
    body: { classList: { contains: () => true }, style: {}, toggleAttribute() {},
      prepend: layer => elements.set(layer.id, layer) }
  };
  compile(stage, ['window', 'document', 'location', 'opener', 'addEventListener'])(
    {}, document, { protocol: 'file:', search: '' }, opener, (_, callback) => listener = callback);
  const image = { src: 'assets/21.jpg', alt: 'Часы' };
  const answerImage = { src: 'media/answers/clock.webp', alt: 'Угол 0°' };
  const scene = { image, answerImage, label: 'Логика', question: 'Какой угол?', notice: '' };
  const view = { mode: 'quiz', scores: [], scene, appearance: defaults };
  function display() {
    listener({ source: opener, data: { channel: 'polnoch-screen', type: 'view', payload: view } });
    return main.innerHTML;
  }
  assert.match(display(), /assets\/21\.jpg/);
  assert.doesNotMatch(display(), /media\/answers/);
  scene.answer = '0°';
  assert.match(display(), /assets\/21\.jpg/);
  assert.doesNotMatch(display(), /0°|media\/answers/);
  view.scene = undefined;
  view.board = [{ title: 'Логика', cover: { src: 'media/topics/logic.webp' }, prices: [100] }];
  assert.match(display(), /media\/topics\/logic\.webp/);
  view.appearance = { ...view.appearance, showTopicCovers: false };
  assert.doesNotMatch(display(), /media\/topics/);
});

test('local server serves real media with the correct type', { timeout: 5000 }, async t => {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, PORT: '0', TRIVIA_LAUNCHER: '1', TRIVIA_IP: '127.0.0.1' }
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
    }
  });
  let banner = '';
  for await (const chunk of child.stdout) {
    banner += chunk;
    if (banner.includes('\n')) break;
  }
  const origin = new URL(banner.split('\t')[1]).origin;
  for (const asset of [
    '/core/assets/backgrounds/winter.webp',
    '/games/polnoch/media/topics/world.webp',
    '/games/polnoch/media/answers/clock.webp'
  ]) {
    const response = await fetch(origin + asset);
    assert.equal(response.status, 200, asset);
    assert.equal(response.headers.get('content-type'), 'image/webp');
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
  }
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
  for (const topic of bank.topics) {
    const response = await fetch(origin + '/question-bank/' + topic.illustration);
    assert.equal(response.status, 200, topic.id);
    assert.equal(response.headers.get('content-type'), 'image/svg+xml', topic.id);
    assert.match(await response.text(), /<svg/);
  }
  assert.equal((await fetch(origin + '/question-bank/bank.json')).status, 404);
  assert.equal((await fetch(origin + '/question-bank/additional-questions.json')).status, 404);
  const missing = await fetch(origin + '/question-bank/media/topics/absent.webp');
  assert.equal(missing.status, 404);
});


test('room host removes the screen launcher while offline host can still open it', () => {
  for (const online of [true, false]) {
    let background;
    let removed = false;
    let opened;
    const audience = { hidden: true, remove() { removed = true; } };
    const controls = { 'audience-window': audience, 'audience-note': {}, sound: { before() {} } };
    const window = {
      quizRoom: online ? {} : null,
      open(url) { opened = url; return {}; }
    };
    const document = {
      getElementById: id => id === 'tavern-background' ? background : controls[id],
      createElement: () => ({ style: {}, setAttribute() {} }),
      body: { classList: { contains: () => false }, style: {}, toggleAttribute() {}, prepend: node => { background = node; } }
    };
    const location = { href: 'http://localhost/games/polnoch/index.html', protocol: 'http:', origin: 'http://localhost' };
    const storage = { getItem: () => null };
    compile(stage, ['window', 'document', 'location', 'localStorage', 'addEventListener', 'URL'])(
      window, document, location, storage, () => {}, URL
    );
    window.quizStage.connect(() => 'quiz');
    assert.equal(removed, online);
    if (online) assert.equal(audience.onclick, undefined);
    else {
      assert.equal(audience.hidden, false);
      audience.onclick();
      assert.equal(opened, 'http://localhost/games/polnoch/screen.html');
    }
  }
});

test('text on photos has opaque surfaces and palette contrast meets 4.5:1', () => {
  const css = read('core/styles.css');
  assert.match(css, /\.stage-clue\s*\{[^}]*background: var\(--dialog\)/);
  assert.match(css, /\.stage-header, \.stage-lobby[^{}]*\{[^}]*background: var\(--dialog\)/);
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
    check(palette.ink, palette['stage-category'] ?? palette.raised);
    check(palette['stage-tile-used-ink'] ?? palette.muted, palette['stage-tile-used-bg'] ?? palette.bg);
  }
  const [, intro] = css.match(/\.intro-title\s*\{([^}]+)}/);
  check(intro.match(/color:\s*(#[\da-f]{6})/i)[1], intro.match(/background:\s*(#[\da-f]{6})/i)[1]);
});

test('answer rendering follows the saved host visibility preference', () => {
  const source = read('core/app.js');
  const start = source.indexOf('  function answerMarkup(');
  const end = source.indexOf('  function collectStakes(', start);
  const markup = compileFunction(source.slice(start, end) + '\nreturn answerMarkup;', ['stage', 'media', 'escapeText']);
  assert.equal(boot(null).appearance.showAnswersToHost, true);
  const hidden = boot(JSON.stringify({ showAnswersToHost: false })).appearance;
  assert.equal(hidden.showAnswerImages, true);
  assert.equal(markup(hidden, {}, String)('Секрет'), '');
  assert.match(markup(boot(null).appearance, {}, String)('Секрет'), /Секрет/);
});


test('live answering temporarily lowers the configured music volume and restores it', () => {
  let layer;
  const settings = { getItem: key => key.endsWith(':music-volume') ? '60' : null };
  const volumes = [];
  const window = { quizMusic: { setVolume: value => volumes.push(value), setPlaylist() {} } };
  const document = {
    getElementById: id => id === 'tavern-background' ? layer : null,
    createElement: () => ({ style: {}, setAttribute() {} }),
    body: { classList: { contains: () => false }, style: {}, toggleAttribute() {}, prepend: element => { layer = element; } },
  };
  compile(stage, ['window', 'document', 'location', 'localStorage', 'gameContent'])(window, document,
    { protocol: 'http:', origin: 'http://localhost' }, settings, {});
  window.quizStage.setAnswering(true);
  window.quizStage.setAnswering(true);
  window.quizStage.setAnswering(false);
  assert.deepEqual(volumes, [.6, .6 * .35, .6]);
});
