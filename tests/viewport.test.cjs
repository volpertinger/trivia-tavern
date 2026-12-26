'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { existsSync } = require('node:fs');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { extname, join } = require('node:path');
const test = require('node:test');
const { promisify } = require('node:util');

const root = join(__dirname, '..');
const run = promisify(execFile);
const browser = process.env.TRIVIA_BROWSER || [
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const inject = '<script>window.EventSource = class { constructor() { window.eventStream = this; } };</script>';
const cases = [
  ['host', '/games/polnoch/index.html?room&launcher', 1024, 576],
  ['host', '/games/polnoch/index.html?room&launcher', 1280, 650],
  ['scores-2', '/games/polnoch/index.html?room&launcher', 1024, 576],
  ['scores-5', '/games/polnoch/index.html?room&launcher', 1280, 720],
  ['scores-10', '/games/polnoch/index.html?room&launcher', 1024, 576],
  ['scores-10', '/games/polnoch/index.html?room&launcher', 1280, 720],
  ['scores-10', '/games/polnoch/index.html?room&launcher', 1920, 1080],
  ['scores-32', '/games/polnoch/index.html?room&launcher', 1280, 720],
  ['private-host', '/core/host-phone.html', 320, 568],
  ['offline', '/games/demo/index.html', 1024, 576],
  ['offline', '/games/demo/index.html', 1366, 768],
  ['ranking-2', '/games/demo/index.html', 1280, 720],
  ['ranking-10', '/games/demo/index.html', 360, 640],
  ['ranking-32', '/games/demo/index.html', 1024, 576],
  ['final-32', '/games/demo/index.html', 1024, 576],
  ['phone', '/games/polnoch/player.html', 320, 568],
  ['phone', '/games/demo/player.html', 390, 720],
  ['short-join', '/games/demo/player.html', 568, 320],
  ['short-join', '/games/polnoch/player.html', 320, 280],
];

async function checkViewport(mode, url, width, height) {
  const frame = document.createElement('iframe');
  frame.width = width;
  frame.height = height;
  if (mode === 'offline') localStorage.removeItem('party-games:demo:v1:individual');
  if (mode.startsWith('ranking-') || mode === 'final-32') {
    const count = Number(mode.split('-')[1]);
    const names = Array.from({ length: count }, (_, i) => 'Очень длинное имя игрока ' + i);
    const scores = names.map((_, i) => i < 2 ? 9999 : 1000 - i);
    localStorage.setItem('party-games:demo:v1:individual', JSON.stringify({
      names, games: { quiz: { scores, played: [0], final: mode !== 'final-32', history: [], roundIndex: 0 } }
    }));
  }
  frame.src = url;
  await new Promise((resolve, reject) => {
    frame.onload = resolve;
    frame.onerror = reject;
    document.body.append(frame);
  });
  try {
    const win = frame.contentWindow;
    let doc = win.document;
    const get = selector => doc.querySelector(selector);
    const check = (condition, message) => {
      if (!condition) throw new Error(mode + ' ' + width + 'x' + height + ': ' + message);
    };
    const visible = (selector, container) => {
      const node = get(selector);
      const rect = node?.getBoundingClientRect();
      const limit = container && get(container).getBoundingClientRect();
      const inside = rect && rect.width > 0 && rect.height > 0
        && rect.top >= -1 && rect.left >= -1 && rect.bottom <= height + 1 && rect.right <= width + 1
        && (!limit || rect.top >= limit.top - 1 && rect.bottom <= limit.bottom + 1);
      check(inside, selector + ' is outside its viewport: ' + JSON.stringify(rect));
    };
    const noPageScroll = () => check(doc.documentElement.scrollHeight <= height + 1
      && doc.documentElement.scrollWidth <= width + 1, 'page scrolls');
    const position = selector => {
      const { x, y, width, height } = get(selector).getBoundingClientRect();
      return [x, y, width, height].join(',');
    };
    const scoreMode = mode.startsWith('scores-');
    const scoreCount = scoreMode ? Number(mode.split('-')[1]) : null;
    const isRoom = mode === 'host' || scoreMode;
    const players = Array.from({ length: scoreCount === 32 ? 32 : mode === 'host' && width === 1280 ? 12 : 10 }, (_, id) => ({
      id, name: 'Длинное имя игрока номер ' + id, avatarId: 'gnome', color: '#225588', ready: true,
    }));
    const teams = scoreCount && scoreCount <= 5 ? Array.from({ length: scoreCount }, (_, id) => {
      const members = players.filter(player => player.id % scoreCount === id).map(player => player.id);
      return { id, name: 'Золотые драконы таверны ' + id, members, captainId: members[0], avatarId: 'dragon', color: '#225588', configured: true };
    }) : [];
    const competitors = teams.length ? teams : players;
    const lengthy = 'Очень длинный текст, который переносится на отдельные строки. '.repeat(24);
    const scene = { label: 'Финальный вопрос', question: lengthy, questionId: 'q' };
    const display = {
      roundTitle: 'Зимний раунд · 2', roundNumber: 2, roundCount: 3,
      musicTitle: lengthy,
      board: Array.from({ length: 5 }, () => ({
        title: 'Тема', cover: { src: '/games/polnoch/media/topics/world.webp' }, prices: [100, 200, 300, 400, 500],
      })),
      scores: competitors.map(({ name }, id) => [name, id * 300]),
    };
    const initial = {
      roomId: mode + width, now: Date.now(), started: true, players, display, joinAddresses: [],
      ...(teams.length ? { teamMode: true, teamCount: teams.length, teams } : {}),
      settings: { minPlayers: 2, maxPlayers: 32, questionSeconds: 20, answerSeconds: 10, finalSeconds: 30 },
    };
    let simulatedBoard;
    let simulatedView = initial;
    const emit = patch => {
      simulatedView = { ...initial, ...patch, ...(simulatedBoard ? { boardVersion: simulatedBoard.version } : {}) };
      win.eventStream.onmessage({ data: JSON.stringify(simulatedView) });
    };
    win.addEventListener('error', event => check(false, event.message));

    if (isRoom || mode === 'offline') {
      if (isRoom) {
        // This fixture uses synthetic SSE frames, not a running game server.
        // Match the host-only recovery contract; keep all layout assertions.
        const fetchResource = win.fetch.bind(win);
        win.fetch = async (resource, options) => {
          if (resource !== '/api/host') return fetchResource(resource, options);
          const command = JSON.parse(options.body);
          let result = {};
          if (command.action === 'init-board') {
            simulatedBoard = { version: 0, setup: command.setup, game: {
              scores: competitors.map((_, index) => scoreMode && index > 1 ? -100 * index : 0), played: [], final: false, history: [], roundIndex: 0, testMode: false,
              ...(scoreMode ? { chooser: 0, introShownRound: 0 } : {})
            } };
            result = { board: simulatedBoard };
          } else if (command.action === 'recover') {
            result = { board: simulatedBoard ?? null, view: { ...simulatedView, boardVersion: simulatedBoard?.version }, context: null, judgments: [] };
          } else if (command.action === 'board-update') {
            simulatedBoard.game.introShownRound = command.index;
            simulatedBoard.version++;
            result = { board: simulatedBoard };
          }
          return { ok: true, json: async () => JSON.parse(JSON.stringify(result)) };
        };
        if (!scoreMode) {
          emit({ started: false, joinAddresses: [{name: "Wi-Fi", url: "http://192.168.1.10:3000/"}] });
          check(doc.querySelectorAll('#lobby-players .readiness-card').length === players.length, 'lobby omits participants');
          check(doc.querySelectorAll('#lobby-players .is-ready .profile-avatar').length === players.length, 'lobby misses ready avatars');
          visible('#start-game');
          visible('#join-qr', '#lobby .host-lobby-content');
          visible('#lobby-players .readiness-card:last-child', '#lobby .host-lobby-content');
          noPageScroll();
        }
        emit({});
        await new Promise((resolve, reject) => {
          if (!get('#host-game').hidden) return resolve();
          const observer = new MutationObserver(() => {
            if (get('#host-game').hidden) return;
            observer.disconnect(); clearTimeout(timeout); resolve();
          });
          const timeout = setTimeout(() => { observer.disconnect(); reject(new Error('Host recovery timed out')); }, 3000);
          observer.observe(get('#host-game'), { attributes: true });
        });
        check(get('#scores .score-rank').textContent === '1', 'equal scores have different ranks');
      }
      noPageScroll();
      if (scoreMode) {
        const rail = get('#scores');
        check(rail.getAttribute('aria-label') === (teams.length ? 'Счёт команд' : 'Счёт игроков'), 'scoreboard mode is ambiguous');
        check(rail.querySelectorAll('input').length === 0, 'network names still use edit fields');
        check(rail.querySelectorAll('.score-name').length === scoreCount, 'scoreboard omits competitors');
        check(get('.score-chooser').textContent === 'Выбирает тему', 'chooser is color-only');
        for (const [index, node] of [...rail.querySelectorAll('.score-name')].entries()) {
          check(node.textContent === competitors[index].name && node.scrollHeight <= node.clientHeight + 1 &&
            node.scrollWidth <= node.clientWidth + 1, 'a name is clipped: ' + JSON.stringify([node.textContent, competitors[index].name,
              node.scrollHeight, node.clientHeight, node.scrollWidth, node.clientWidth]));
        }
        check(get('#scores .player:nth-of-type(2) .score-rank').textContent === '1', 'ties do not share a rank');
        if (scoreCount > 2) check(get('#scores .player:nth-of-type(3) output').textContent === '-200', 'negative score is incorrect');
        check(rail.scrollWidth <= rail.clientWidth + 1, 'horizontal score scroll');
        if (scoreCount <= 5) check(rail.getBoundingClientRect().height < get('#game').getBoundingClientRect().height * .8, 'empty score panel fills the stage');
        if (scoreCount === 32) {
          check(rail.scrollHeight > rail.clientHeight, 'large score rail is not scrollable');
          rail.scrollTop = rail.scrollHeight;
        }
      }
      visible('#scores .player:last-child', '#scores');
      if (scoreCount === 32) get('#scores').scrollTop = 0;
      visible('#game .tile:last-child');
      visible('#reset');
      if (width >= 950) check(get('#title').getBoundingClientRect().width >= 144, 'toolbar crowds out game title');
      if (mode === 'offline') {
        get('#host-help').click();
        visible('.host-help-dialog');
        check(get('.host-help-dialog').textContent.includes('Пробный запуск'), 'help omits test mode');
        const blocked = new win.KeyboardEvent('keydown', {code:'KeyM', bubbles:true, cancelable:true});
        doc.dispatchEvent(blocked);
        check(!blocked.defaultPrevented, 'underlying shortcut bypasses help dialog');
        get('.host-help-dialog').close();
      }
      const tileBefore = position('#game .tile');
      get('#game .category-name').textContent = lengthy;
      check(position('#game .tile') === tileBefore, 'long category moved a tile');

      let openedQuestion;
      const realFetch = win.fetch.bind(win);
      win.fetch = (resource, options) => {
        const command = options?.body && JSON.parse(options.body);
        if (command?.action === 'question') openedQuestion = command.id;
        return realFetch(resource, options);
      };
      const tile = [...doc.querySelectorAll('#game .tile')].find(node => node.textContent === '100');
      tile.click();
      if (!get('#leave-question')) await new Promise((resolve, reject) => {
        const observer = new MutationObserver(() => {
          if (!get('#leave-question')) return;
          observer.disconnect();
          clearTimeout(timeout);
          resolve();
        });
        const timeout = setTimeout(() => {
          observer.disconnect();
          reject(new Error('Opening a regular question timed out'));
        }, 13_000);
        observer.observe(get('#dialog'), { childList: true, subtree: true });
      });
      visible('#leave-question');
      visible('#question-sound');
      visible('#question-next-track');
      visible('#question-volume');
      check(get('#question-sound').getBoundingClientRect().height >= 44, 'audio toggle touch target too small');
      if (mode === 'offline') {
        const button = get('#question-sound'), original = button.onclick;
        let toggles = 0; button.onclick = () => toggles++;
        const key = new win.KeyboardEvent('keydown', {code:'KeyM', bubbles:true, cancelable:true});
        doc.dispatchEvent(key);
        check(key.defaultPrevented && toggles === 1, 'M does not act on question sound');
        button.onclick = original;
      }
      check(get('#dialog').getBoundingClientRect().right <= get('#scores').getBoundingClientRect().left + 1, 'shared question covers the scoreboard');
      check(!get('.host-answer') && get('#revealed-clue').hidden, 'answer is exposed before judging');
      if (isRoom) {
        const now = Date.now();
        emit({ now, question: { id: openedQuestion, active: 0, remaining: 18_000, answerDeadline: now + 8_500,
          eligible: competitors.map(player => player.id), tried: [], closed: false, deadline: null, winner: null } });
        visible('.question-status #clock');
        visible('#correct');
        check(get('#dialog [role="timer"]').textContent === '0:09', 'clock still shows the question timer');
        check(doc.querySelectorAll('#dialog [role="timer"]').length === 1, 'two timers compete in the host dialog');
      }
      if (mode === 'offline') {
        visible('#responders button:first-child', '#responders');
        const hiddenShortcut = new win.KeyboardEvent('keydown', { code: 'KeyY', bubbles: true, cancelable: true });
        doc.dispatchEvent(hiddenShortcut);
        check(!hiddenShortcut.defaultPrevented && get('#revealed-clue').hidden, 'hidden judgment accepts hotkey');
      }
      const clue = get('.clue');
      if (clue.classList.contains('with-photo')) {
        clue.classList.replace('with-photo', 'clue-image-first');
        check(win.getComputedStyle(get('.clue-photo')).objectFit === 'contain', 'photo-only clue is cropped');
        clue.classList.replace('clue-image-first', 'with-photo');
      }
      const back = position('#leave-question');
      const statusBefore = position('.question-status');
      const responder = position('#responders button:first-child');
      get('.question').textContent = lengthy;
      get('#who-answers').textContent = lengthy;
      check(position('#leave-question') === back, 'long question or notice moved Back');
      if (mode === 'offline') {
        check(position('#responders button:first-child') === responder, 'long text moved a responder');
        get('#responders button:first-child').click();
        visible('#correct');
        check(position('#leave-question') === back, 'judgment controls moved Back');
        const wrongKey = new win.KeyboardEvent('keydown', { code: 'KeyN', bubbles: true, cancelable: true, repeat: true });
        doc.dispatchEvent(wrongKey);
        check(!wrongKey.defaultPrevented && !get('#judgment').hidden, 'repeated key judged a player');
        const input = get('#scores input');
        const typing = new win.KeyboardEvent('keydown', { code: 'KeyY', bubbles: true, cancelable: true });
        input.dispatchEvent(typing);
        check(!typing.defaultPrevented && get('#revealed-clue').hidden, 'typing in a field triggers shortcut');
        const correctKey = new win.KeyboardEvent('keydown', { code: 'KeyY', bubbles: true, cancelable: true });
        doc.dispatchEvent(correctKey);
        check(correctKey.defaultPrevented && get('#correct').getAttribute('aria-keyshortcuts') === 'Y', 'correct hotkey unavailable');
        get('#correct').click();
        visible('#revealed-clue');
        check(position('.question-status') === statusBefore, 'revealing an answer moved the status row');
        check(get('#revealed-clue').textContent.includes('+100'), 'revealed award is missing');
        get('#commit').click();
        get('#final').click();
        visible('[form="offline-stakes"]');
        get('[form="offline-stakes"]').click();
        visible('#reveal');
        const reveal = position('#reveal');
        const cancel = position('#cancel-final');
        get('.question').textContent = lengthy;
        check(position('#reveal') === reveal, 'long final question moved the reveal button');
        get('#reveal').click();
        visible('#commit');
        check(get('#commit').disabled, 'unjudged final can be settled');
        check(position('#commit') === reveal && position('#cancel-final') === cancel,
          'revealing the final answer moved its controls');
      }
      check(get('.question-content').scrollHeight > get('.question-content').clientHeight, 'long question cannot scroll');
      noPageScroll();
    } else if (mode === 'private-host') {
      await new Promise((resolve, reject) => {
        if (!get('#private-solution').hidden) return resolve();
        const observer = new MutationObserver(() => {
          if (get('#private-solution').hidden) return;
          observer.disconnect();
          resolve();
        });
        observer.observe(get('#private-solution'), { attributes: true });
        setTimeout(() => { observer.disconnect(); reject(new Error('private answer did not arrive')); }, 3500);
      });
      check(get('#clue-label').textContent === 'Тема · 100', 'private phone omits category and points');
      check(get('#answer').textContent === 'Только ведущему', 'private phone omits answer');
      visible('#answer', '.private-clue');
      noPageScroll();
    } else if (mode === 'final-32') {
      get('#final').click();
      get('[form="offline-stakes"]').click();
      get('#reveal').click();
      check(doc.querySelectorAll('.final-verdict-row').length === 32, 'final review omits competitors');
      check(get('#commit').disabled, 'unjudged final can be settled');
      visible('#final-review-progress');
      const progressBefore = position('#final-review-progress');
      get('#final-row-31').scrollIntoView({ block: 'center' });
      visible('#final-31-pass', '.question-content');
      get('#final-31-pass').click();
      check(get('#final-row-31').dataset.verdict === 'pass', 'last row cannot be graded');
      check(get('#final-review-progress').textContent.includes('1 из 32'), 'incorrect final progress');
      check(position('#final-review-progress') === progressBefore, 'progress scrolls away');
      visible('#commit');
      noPageScroll();
    } else if (mode.startsWith('ranking-')) {
      let endCues = 0;
      win.quizStage.cue = id => { if (id === 'game-end') endCues++; };
      get('#final').click();
      visible('.stage-results');
      check(doc.querySelectorAll('.podium-1').length === 2, 'tied winners do not share podium styling');
      const ranking = get('.stage-results ol');
      check(get('.stage-results li:nth-child(2) .result-place').textContent === '1-е' &&
        (mode === 'ranking-2' || get('.stage-results li:nth-child(3) .result-place').textContent === '3-е'), 'ranking mishandled equal scores');
      check(endCues === 0, 'historical results replay the game-end sound');
      if (mode === 'ranking-2') check(get('.stage-results').hasAttribute('data-compact-podium'), 'two competitors lack compact podium');
      if (mode === 'ranking-32') {
        check(ranking.scrollHeight > ranking.clientHeight, 'large ranking is not scrollable');
        ranking.scrollTop = ranking.scrollHeight;
      }
      visible('.stage-results li:last-child', '.stage-results ol');
      visible('#dialog #close');
      noPageScroll();
    } else {
      // The entry screen represents an open lobby, not a running room.
      emit({ started: false });
      noPageScroll();
      if (mode === 'short-join') {
        get('#nickname').value = players[0].name;
        emit({ started: false, teamMode: true });
        check(get('#nickname').getAttribute('aria-invalid') === 'true', 'duplicate name not flagged');
        noPageScroll();
        const picker = get('.avatar-picker');
        check(picker.scrollHeight <= picker.clientHeight + 1, 'avatar list needs a second scroll');
        check(get('#join').clientHeight >= 160, 'empty notices crowd out the form');
        get('#nickname').value = 'Анна';
        get('#nickname').dispatchEvent(new win.Event('input'));
        for (const selector of ['#nickname', '#avatar-options > :last-child', '#join button']) {
          const node = get(selector);
          node.scrollIntoView({ block: 'center' });
          visible(selector, '#join');
          const rect = node.getBoundingClientRect();
          check(node.contains(doc.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
            selector + ' cannot be tapped');
        }
        return;
      }
      visible('#join button');
      visible('#avatar-options > :last-child', '.avatar-picker');
      check(get('.avatar-picker legend').textContent.includes('Факел'), 'selected avatar name is missing');
      win.localStorage.setItem('polnoch-player', JSON.stringify({ roomId: initial.roomId, id: 0 }));
      await new Promise(resolve => {
        frame.onload = resolve;
        win.location.reload();
      });
      doc = win.document;
      const question = { id: 'q', active: null, eligible: [0], tried: [], deadline: Date.now() + 20_000 };
      emit({ started: false });
      visible('#ready');
      const ready = position('#ready');
      emit({ started: false, players: [{ ...players[0], ready: false }] });
      check(position('#ready') === ready, 'readiness label changed button position');

      const promptScene = { ...scene, image: { src: '/games/demo/media/everest.jpg', alt: 'Snowy mountain peaks' } };
      emit({ question, display: { ...display, scene: promptScene } });
      const buzz = position('#buzz');
      check(get('#personal-score').textContent === '0 очков' && get('#personal-rank').textContent === '10-е место', 'personal score or rank is incorrect');
      check(get('#player-prompt').hidden, 'mobile prompt is shown without opt-in');
      get('#read-question').click();
      check(!get('#player-prompt').hidden && get('#player-question').textContent === lengthy &&
        get('#player-clue-photo').alt === promptScene.image.alt, 'opt-in reading omitted the public content');
      check(win.localStorage.getItem('polnoch-player:read-question') === 'true' && position('#buzz') === buzz,
        'reading preference was not saved or moved the button');
      emit({ question: { ...question, active: 0, answerDeadline: Date.now() + 9000 }, display: { ...display, scene: promptScene } });
      check(get('#status').textContent === 'Вы отвечаете' && !get('#player-clock').hidden &&
        get('#player-clock').getAttribute('aria-live') === 'off', 'timer updates are mixed into the live status');
      get('#read-question').click();
      emit({ question });
      check(get('#status').textContent === 'Можно ответить', 'buzz availability is not explicit');
      visible('#buzz');
      emit({ question: { ...question, active: 1 }, display: { ...display, roundTitle: lengthy } });
      check(position('#buzz') === buzz, 'long status moved the button');
      noPageScroll();

      const auction = { bidding: true, submitted: [], maxStakes: [1500] };
      const submit = async (selector, action, update) => {
        let sent;
        const called = new Promise(resolve => {
          win.fetch = async (url, options) => {
            sent = [url, JSON.parse(options.body)];
            resolve();
            return { ok: true, json: async () => ({}) };
          };
        });
        get(selector).click();
        await called;
        await new Promise(resolve => setTimeout(resolve, 25));
        check(sent[0] === '/api/' + action, 'wrong submission endpoint');
        check(get(action === 'bid' ? '#bid-form' : '#final-answer-form').hidden, 'successful submission stays editable before SSE');
        emit(update);
        return sent[1];
      };
      emit({ question: { ...question, auction } });
      visible('#bid-form button');
      get('[data-bid-percent="25"]').click();
      check(get('#bid').value === '375', 'quick stake is not 25% of the available amount');
      get('[data-bid-percent="100"]').click();
      check(get('#bid').value === '1500', 'maximum stake is incorrect');
      get('[data-bid-percent="0"]').click();
      check(get('#bid-limit').textContent === '0–1500', 'stake limit is missing beside the input');
      check(get('#bid-preview').textContent.includes('Пас'), 'zero auction stake is unexplained');
      emit({ question: { ...question, auction: { ...auction, deductOnMiss: false } } });
      get('[data-bid-percent="25"]').click();
      check(get('#bid-preview').textContent.includes('При ошибке 0'), 'non-deducting scoring is described incorrectly');
      emit({ question: { ...question, auction } });
      get('#bid').value = '100';
      const stake = await submit('#bid-form button', 'bid', { question: { ...question, auction: { ...auction, submitted: [true] } } });
      check(stake.stake === 100 && get('#status').textContent === 'Ставка принята · 100' && get('#bid-form').hidden,
        'accepted stake was not confirmed');
      emit({ question: { ...question, final: { submitted: [] } }, display: { ...display, scene } });
      visible('#final-answer');
      visible('#final-pass');
      const pass = position('#final-pass');
      const details = get('.controller-details');
      check(details.scrollHeight > details.clientHeight, 'long final prompt cannot scroll');
      emit({ question: { ...question, deadline: 0, final: { submitted: [] } }, display: { ...display, scene } });
      check(position('#final-pass') === pass, 'expired timer moved the final buttons');
      noPageScroll();
      const passSent = await submit('#final-pass', 'final-answer', { question: { ...question, final: { submitted: [true] } }, display: { ...display, scene } });
      check(passSent.answer === '' && get('#status').textContent === 'Пас принят', 'the player could not distinguish an accepted pass');

      emit({ display: { ...display, scene: { ...scene, answerRevealed: true, answer: lengthy } } });
      check(details.scrollHeight > details.clientHeight && !get('#revealed-answer').hidden, 'revealed answer is inaccessible');
      noPageScroll();
    }
  } finally {
    frame.remove();
  }
}

test('game screens fit their viewports and dynamic text keeps controls in place', {
  skip: !browser && !process.env.CI && 'Chrome, Chromium or Edge is needed for layout checks',
  timeout: 40_000,
}, async t => {
  assert.ok(browser, 'Set TRIVIA_BROWSER to the Chromium executable');
  const profile = await mkdtemp(join(tmpdir(), 'trivia-browser-'));
  t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const fixture = '<!doctype html><meta charset="utf-8"><body><output id="result">pending</output><script>'
    + 'const runCase = ' + checkViewport + ';'
    + '(async () => { for (const entry of ' + JSON.stringify(cases) + ') await runCase(...entry); })()'
    + '.then(() => result.textContent = "passed", error => result.textContent = error.stack);</script>';
  const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    try {
      if (path === '/') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(fixture);
      } else if (path === '/api/host-answer') {
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ question: 'Вопрос', answer: 'Только ведущему', label: 'Тема · 100', notice: 'Отвечает игрок' }));
      } else if (path === '/api/host') {
        response.writeHead(200).end('{}');
      } else if (/^\/(?:core|games\/(?:demo|polnoch)|question-bank\/media)\/[\w./-]+$/.test(path) && !path.includes('..')) {
        const data = await readFile(join(root, path));
        const type = extname(path);
        response.writeHead(200, { 'Content-Type': mime[type] || 'application/octet-stream' })
          .end(type === '.html' ? data.toString().replace('</head>', inject + '</head>') : data);
      } else {
        response.writeHead(404).end();
      }
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { stdout } = await run(browser, [
    '--headless', '--no-sandbox', '--disable-gpu', '--disable-background-networking',
    '--user-data-dir=' + profile, '--virtual-time-budget=60000', '--dump-dom', 'http://127.0.0.1:' + server.address().port,
  ], { timeout: 30_000, maxBuffer: 2_000_000 });
  assert.equal(stdout.match(/<output id="result">([\s\S]*?)<\/output>/)?.[1], 'passed');
});
