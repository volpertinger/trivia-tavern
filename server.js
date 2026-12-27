'use strict';

const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, randomInt, createHash } = require('node:crypto');
const { compileFunction } = require('node:vm');
const { auctionOrder, remainingTime, deadlineAt } = require('./core/turns.js');
const { createBoard, updateBoard, buildCatalog, catalogMatchesSetup, validContext, finalJudgments, markFinal, finalConfirmation, settleBoard } = require('./core/room-state.cjs');
let contentSession;
let gameCatalog;
// Snapshot the actual browser files and all game-media paths before accepting
// players. Applied Studio content takes precedence over shipped assets.
const pinnedContent = new Map();

const settingsFile = path.join(__dirname, 'settings.json');
const defaultSettings = Object.freeze({
  minPlayers: 2, maxPlayers: 12, questionSeconds: 20, answerSeconds: 10,
  finalSeconds: 30,
});
let settings;

function validateRuntimeSettings(configured) {
  if (!configured || typeof configured !== 'object' || Array.isArray(configured)) throw new Error('Settings must be a JSON object');
  const result = { ...defaultSettings };
  for (const [key, value] of Object.entries(configured)) {
    if (key === 'manualTimers' && typeof value === 'boolean') {
      result.manualTimers = value;
      continue;
    }
    if (!Object.hasOwn(defaultSettings, key)) throw new Error('Unknown setting: ' + key);
    const [min, max] = key.endsWith('Players') ? [2, 32] : [1, 600];
    if (!Number.isInteger(value) || value < min || value > max) throw new Error('Invalid value for ' + key);
    result[key] = value;
  }
  if (result.minPlayers > result.maxPlayers) throw new Error('minPlayers cannot exceed maxPlayers');
  return result;
}

async function loadSettings() {
  const source = await fs.readFile(settingsFile, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw new Error('не удалось прочитать файл (' + error.code + ')');
  });
  if (source === null) return defaultSettings;

  let configured;
  try {
    const json = source.replace(/^\uFEFF/, '').replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, token =>
      token.startsWith('"') ? token : token.replace(/[^\r\n]/g, ' '));
    configured = JSON.parse(json);
  } catch {
    throw new Error('проверьте синтаксис JSON');
  }
  if (!configured || typeof configured !== 'object' || Array.isArray(configured)) {
    throw new Error('ожидается объект JSON в фигурных скобках');
  }
  const result = { ...defaultSettings };
  for (const [key, value] of Object.entries(configured)) {
    // Installers preserve settings files from earlier releases.
    if (key === 'estimateSeconds' || key === 'listSeconds') continue;
    if (!Object.hasOwn(defaultSettings, key)) throw new Error('неизвестный параметр ' + JSON.stringify(key));
    const [min, max] = key.endsWith('Players') ? [2, 32] : [1, 600];
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(key + ' — укажите целое число от ' + min + ' до ' + max);
    }
    result[key] = value;
  }
  if (result.minPlayers > result.maxPlayers) throw new Error('minPlayers не может быть больше maxPlayers');
  return result;
}

const port = Number(process.env.PORT || 3000);
const hostKey = randomUUID();
const phoneHostKey = randomUUID();
let hostAnswer = null;
let launchSetup = null;
const setNames = new Map();
function roomTitle() {
  const id = boardState?.setup?.setId ?? launchSetup?.setId;
  return setNames.get(!id || id === 'random' ? 'polnoch-complete' : id) ?? 'Trivia Tavern';
}
const roomId = randomUUID();
const players = [];
const revokedTokens = new Set();
let nextPlayerId = 0;
let lobbyVersion = 0;
let assignmentVersion = 0;
let teamMode = false;
let teamCount = 2;
let teams = [];
const competitors = () => teamMode ? teams : players;
const teamOf = player => teams.find(team => team.members.includes(player.id));
// Participant IDs are immutable for the lifetime of the room. Question and
// score arrays use dense competitor positions, frozen when the game starts.
const competitorIndex = player => player ? (teamMode ? teamOf(player)?.id : players.indexOf(player)) : undefined;
function replaceTeams(next) { teams = next; assignmentVersion++; }
const phaseDeadline = seconds => deadlineAt(Date.now(), settings.manualTimers ? 0 : seconds);
const answerDuration = () => settings.answerSeconds + (teamMode ? 5 : 0);
const streams = new Set();
const packId = process.env.TRIVIA_PACK ?? 'polnoch';
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(packId)) {
  console.error('TRIVIA_PACK должен содержать латинские строчные буквы, цифры и дефисы.');
  process.exit(1);
}

const pack = '/games/' + packId + '/';
const packFiles = ['index.html', 'content.js', 'theme.css', 'player.html'];
const publicFiles = new Set(['/core/styles.css', '/core/tokens.css', '/core/styles-base.css', '/core/styles-viewport.css', '/core/styles-stage.css', '/core/styles-board.css', '/core/styles-player.css', '/core/styles-polish.css', '/core/stage.js', '/core/player.js', '/core/network.js', '/core/qrcode.js',
  '/core/assets/music/funky-intro.mp3', '/core/assets/music/quiz-master.mp3', '/core/assets/music/gameshow-brazz.mp3',
  pack + 'theme.css', pack + 'player.html']);
const hostFiles = new Set(['/core/app.js', '/core/music-catalog.js', '/core/music-events.js', '/core/music.js', '/core/room.js', '/core/turns.js', '/core/question-bank.js', pack + 'index.html', pack + 'content.js', pack + 'questions.js', pack + 'question-sets.js']);
const imageTypes = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mp3': 'audio/mpeg', ...imageTypes };
const avatarIds = Object.freeze([
  'gnome', 'winter-wizard', 'elf', 'dragon', 'owl', 'innkeeper', 'bard', 'knight', 'cat', 'fox',
  'raven', 'alchemist', 'snowman', 'nutcracker', 'gingerbread', 'star-fairy', 'deer', 'goblin',
  'phoenix', 'tavern-ghost'
]);
const profileColors = Object.freeze([
  '#e76f51', '#f4a261', '#e9c46a', '#83b692', '#2a9d8f', '#4ea8de',
  '#6c8ae4', '#9b72cf', '#d16ba5', '#cc5c74', '#8a9a5b', '#b7794b'
]);
const diskPath = route => path.join(__dirname, route.slice(1));

function isPublicImage(file) {
  if (!Object.hasOwn(imageTypes, path.extname(file))) return false;
  if (file.startsWith('/core/assets/avatars/')) {
    return avatarIds.some(id => file === '/core/assets/avatars/' + id + '.svg');
  }
  if (/^\/question-bank\/media\/(?:topics|questions|answers)\/[a-z0-9_-]+\.(?:jpg|jpeg|png|webp|svg)$/.test(file)) return true;
  if (file.startsWith(pack)) {
    return /^(?:assets|media)\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(?:jpg|jpeg|png|webp|svg)$/.test(file.slice(pack.length));
  }
  return /^\/core\/assets\/backgrounds\/[a-z0-9_-]+\.webp$/.test(file);
}

const aliases = { '/': pack + 'player.html', '/theme.css': pack + 'theme.css' };

const bankMediaRoute = route => /^\/question-bank\/media\/(?:topics|questions|answers)\//.test(route);
const packMediaRoute = route => route.startsWith(pack + 'assets/') || route.startsWith(pack + 'media/');
const pinnedRoute = route => bankMediaRoute(route) || packMediaRoute(route) ||
  ['content.js', 'questions.js', 'question-sets.js'].some(name => route === pack + name);

async function pinDirectory(route) {
  const entries = await fs.readdir(diskPath(route), { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const entry of entries) {
    const file = route + entry.name;
    if (entry.isDirectory()) await pinDirectory(file + '/');
    else if (entry.isFile() && isPublicImage(file)) pinnedContent.set(file, await fs.readFile(diskPath(file)));
  }
}

// Some answer illustrations share the questions directory with ordinary clues.
const answerMedia = new Set();
function indexAnswerMedia() {
  const window = {};
  for (const name of ['questions.js', 'question-sets.js']) {
    const bytes = pinnedContent.get(pack + name);
    if (bytes) compileFunction(bytes.toString('utf8'), ['window'])(window);
  }
  const cards = (window.gameQuestionBank?.topics ?? []).flatMap(topic => topic.questions ?? []);
  for (const set of window.gameQuestionSets?.sets ?? []) cards.push(set.final);
  for (const card of cards) {
    const src = card?.answerImage?.src;
    if (src && src !== card.image?.src) answerMedia.add(new URL(src, 'http://localhost/question-bank/').pathname);
  }
}

function isAnswerImage(file) {
  return file.includes('/media/answers/') || answerMedia.has(file);
}

function publicClueImage(image) {
  // The host page lives under pack, but players join at the room root.
  const base = 'http://localhost' + pack;
  if (typeof image?.src !== 'string' || !URL.canParse(image.src, base)) return;
  const { origin, pathname: src } = new URL(image.src, base);
  if (origin !== 'http://localhost' || !pinnedContent.has(src) || !isPublicImage(src) ||
      isAnswerImage(src)) return;
  return { src, alt: typeof image.alt === 'string' ? image.alt : '' };
}

function mayReadImage(file, req) {
  if (!isPublicImage(file)) return false;
  if (!isAnswerImage(file)) return true;
  const scene = display?.scene;
  return authorized(req) || (scene?.answerRevealed === true && scene.answerImage?.src === file);
}

async function pinPack() {
  for (const name of ['content.js', 'questions.js', 'question-sets.js']) {
    const route = pack + name;
    const data = contentSession?.active?.generated.get(route) ?? await fs.readFile(diskPath(route)).catch(error => {
      if (error.code === 'ENOENT' && name !== 'content.js') return null;
      throw error;
    });
    if (data) pinnedContent.set(route, data);
  }
  await pinDirectory(pack + 'assets/');
  await pinDirectory(pack + 'media/');
  // Shared media is a documented public route even for standalone packs.
  // An active Studio snapshot supplies its own immutable referenced media.
  if (!contentSession?.active) for (const kind of ['topics', 'questions', 'answers'])
    await pinDirectory('/question-bank/media/' + kind + '/');
  for (const [route, bytes] of contentSession?.active?.media ?? [])
    if (isPublicImage(route)) pinnedContent.set(route, bytes);
}

function pinnedCatalog(setId) {
  // The packaged scripts are trusted application resources (not imported
  // arbitrary JS); Studio generates bank scripts from validated JSON only.
  const content = compileFunction(pinnedContent.get(pack + 'content.js').toString('utf8') + '\nreturn gameContent;', [])();
  const window = {};
  for (const name of ['questions.js', 'question-sets.js']) {
    const bytes = pinnedContent.get(pack + name);
    if (bytes) compileFunction(bytes.toString('utf8'), ['window'])(window);
  }
  return buildCatalog(content, window.gameQuestionBank, window.gameQuestionSets, setId);
}

// Validate the exact set requested by the launcher, including in test mode.
// A damaged installation must not start a room with missing topic pictures.
function validateLaunchCovers(set) {
  const bytes = pinnedContent.get(pack + 'questions.js');
  if (!bytes) throw new Error('Не удалось загрузить банк тем набора «' + set.name + '».');
  const window = {};
  compileFunction(bytes.toString('utf8'), ['window'])(window);
  const topics = new Map((window.gameQuestionBank?.topics ?? []).map(topic => [topic.id, topic]));
  const base = 'http://localhost' + pack;
  for (const id of set.rounds.flatMap(round => round.themeIds)) {
    const src = topics.get(id)?.illustration;
    const url = typeof src === 'string' && URL.canParse(src, base) ? new URL(src, base) : null;
    if (!url || url.origin !== 'http://localhost' || !url.pathname.startsWith('/question-bank/media/topics/') ||
        !isPublicImage(url.pathname) || !pinnedContent.get(url.pathname)?.length) {
      throw new Error('Набор «' + set.name + '»: не найдена иллюстрация темы «' + id + '».');
    }
  }
}
let started = false;
let eventVersion = 0;
// Only short-lived logical mutations are cached, not timer/scene publications
// or private recovery reads. The fingerprint includes route, payload and actor.
const actionReceipts = new Map();
const receiptLifetime = 120_000;
const maxReceipts = 1024;
const digest = value => createHash('sha256').update(value).digest('hex');

function actionReceipt(route, data) {
  if (data.requestId === undefined) return null; // legacy clients
  if (typeof data.requestId !== 'string' || !/^[a-f0-9]{32}$/.test(data.requestId) ||
      data.roomId !== roomId) return { rejected: 'stale-request' };
  if (route === '/api/host' && ['recover', 'final-review', 'publish'].includes(data.action)) return null;
  if (route !== '/api/host' && !['/api/join', '/api/reconnect'].includes(route) && !participant(data.token))
    return { rejected: 'not-authorized' };
  const now = Date.now();
  for (const [key, receipt] of actionReceipts) if (receipt.expires <= now) actionReceipts.delete(key);
  const actor = route === '/api/host' ? 'host' : digest(typeof data.token === 'string' ? data.token : 'anonymous');
  const key = actor + ':' + data.requestId;
  const fingerprint = digest(JSON.stringify([route, data]));
  const previous = actionReceipts.get(key);
  // A lost join receipt cannot revive a profile that the host has removed.
  if (previous && ['/api/join', '/api/reconnect'].includes(route) && previous.status === 200 &&
      !participant(previous.body.token)) return { rejected: 'participant-removed' };
  if (previous) return previous.fingerprint === fingerprint ? { previous } : { rejected: 'request-conflict' };
  return { key, fingerprint, expires: now + receiptLifetime };
}

function actionResponse(res, receipt, status, body) {
  if (receipt?.key) {
    while (actionReceipts.size >= maxReceipts) actionReceipts.delete(actionReceipts.keys().next().value);
    actionReceipts.set(receipt.key, { fingerprint: receipt.fingerprint, expires: receipt.expires, status, body: structuredClone(body) });
  }
  // The receipt is immutable; the public snapshot is always fresh on a retry.
  json(res, status, receipt ? { ...body, _view: snapshot() } : body);
}

let display = null;
let question = null;
let lastMiss = null;
let boardState = null;
let lastSettlement = null;

function interfacePriority({ name, ip }) {
  if (/^169\.254\./.test(ip)) return 4;
  if (/virtual|vethernet|vpn|wintun|wireguard|tailscale|zerotier|happ|hiddify|vbox|vmware|hyper-v|^(?:tap|tun|utun|docker|br-|veth)/i.test(name)) return 3;
  if (/wi.?fi|wireless|беспровод|^wl/i.test(name)) return 0;
  if (/ethernet|^en|^eth/i.test(name)) return 1;
  return 2;
}

const interfaces = Object.entries(os.networkInterfaces()).flatMap(([name, addresses]) =>
  addresses.filter(address => address.family === 'IPv4' && !address.internal)
    .map(address => ({ name, ip: address.address })));
interfaces.sort((left, right) => interfacePriority(left) - interfacePriority(right));
const configuredIp = process.env.TRIVIA_IP;
const seenIps = new Set();
const joinInterfaces = configuredIp ? [{ name: 'TRIVIA_IP', ip: configuredIp }] : interfaces.filter(({ ip }) => {
  if (seenIps.has(ip)) return false;
  seenIps.add(ip);
  return true;
});
const playerUrl = ip => 'http://' + ip + ':' + server.address().port + '/';
const joinUrl = () => playerUrl(joinInterfaces[0]?.ip ?? '127.0.0.1');
const authorized = req => String(req.headers.cookie || '').split(/;\s*/).includes('triviaHost=' + hostKey);
const participant = token => players.find(player => player.token === token);

function publicDisplay() {
  if (!boardState) return display;
  const { game } = boardState;
  const scores = competitors().map((profile, index) => [profile.name, game.scores[index]]);
  const leaders = scores.filter(([, score]) => score === Math.max(...game.scores)).map(([name]) => name);
  return { ...display, scores, roundNumber: game.roundIndex + 1, chooser: game.chooser,
    finished: game.final, result: game.final ? !leaders.length ? 'Тестирование завершено' :
      (leaders.length === 1 ? 'Победа — ' : 'Ничья — ') + leaders.join(', ') : undefined };
}

function snapshot() {
  return {
    roomId, eventVersion, started, settings, launchSetup, setName: roomTitle(), joinUrl: joinUrl(), display: publicDisplay(), lastMiss, now: Date.now(),
    teamMode, teamCount, teams, lobbyVersion, assignmentVersion,
    ...(boardState ? { boardVersion: boardState.version } : {}),
    joinAddresses: joinInterfaces.map(({ name, ip }) => ({ name, url: playerUrl(ip) })),
    players: players.map(({ id, name, ready, avatarId, color }) => ({ id, name, ready, avatarId, color })),
    question: question && {
      id: question.id, eligible: question.eligible, tried: question.tried, active: question.active,
      deadline: question.deadline, remaining: question.remaining,
      answerDeadline: question.answerDeadline, closed: question.closed,
      ...(question.context ? { winner: question.winner, preview: question.context.kind.startsWith('preview') } : {}),
      ...(teamMode ? { responderId: question.responderId, answerSeconds: answerDuration(),
        round: question.round, usedResponders: question.usedResponders,
        nextTeams: question.closed ? [] : question.nextTeams } : {}),
      final: question.final ? {
        submitted: competitors().map((_, index) => question.final.answers.has(index))
      } : null,
      auction: question.auction ? {
        bidding: question.bidding,
        submitted: competitors().map((_, index) => Object.hasOwn(question.bids, index)),
        maxStakes: question.maxStakes,
        deductOnMiss: question.context?.deductOnMiss !== false,
        stakes: question.bidding || question.final ? null : competitors().map((_, index) => question.bids[index] ?? 0)
      } : null
    }
  };
}

function broadcast() {
  const data = 'data: ' + JSON.stringify(snapshot()) + '\n\n';
  for (const stream of streams) stream.write(data);
}

function availableMembers(id) {
  return teams[id].members.filter(member => !question.usedResponders.includes(member));
}

function sameRound(data) {
  return !teamMode || (data.round ?? 1) === question.round;
}

function assignOnTimeout(attempt, deadline) {
  if (question !== attempt || attempt.closed || attempt.answerDeadline !== deadline ||
      attempt.active === null || attempt.responderId !== null) return;
  const remaining = attempt.answerDeadline - Date.now();
  if (remaining > 0) {
    setTimeout(() => assignOnTimeout(attempt, deadline), remaining).unref();
    return;
  }
  selectFallback(attempt);
  eventVersion++;
  broadcast();
}

function selectFallback(attempt) {
  const members = availableMembers(attempt.active);
  const captain = teams[attempt.active].captainId;
  attempt.responderId = members.includes(captain) ? captain : members[randomInt(members.length)];
}

function beginAttempt(id, now = Date.now(), responderId = null) {
  question.active = id;
  question.responderId = responderId;
  question.answerDeadline = deadlineAt(now, settings.manualTimers ? 0 : answerDuration());
  question.deadline = null;
  if (teamMode && !settings.manualTimers && responderId === null) assignOnTimeout(question, question.answerDeadline);
}

function endAttempt(correct) {
  const id = question.active;
  if (teamMode) question.usedResponders.push(question.responderId);
  question.active = null;
  question.responderId = null;
  question.answerDeadline = null;
  if (correct) {
    question.winner = id;
    question.closed = true;
    question.deadline = null;
    return;
  }
  question.tried.push(id);
  lastMiss = { question: question.id, id };
  question.closed = question.eligible.every(player => question.tried.includes(player));
  if (question.auction) {
    const next = question.eligible.find(playerId => !question.tried.includes(playerId));
    if (next === undefined) {
      question.closed = true;
      question.deadline = null;
    } else {
      beginAttempt(next);
    }
    return;
  }
  if (question.closed && question.allowRounds) {
    question.nextTeams = question.eligible.filter(team => availableMembers(team).length);
    if (question.nextTeams.length) {
      question.closed = false;
      question.deadline = null;
      return;
    }
  }
  question.deadline = question.closed ? null : Date.now() + question.remaining;
}

function command(action, payload) {
  if (['start', 'team-mode', 'assign-teams', 'reset-teams', 'remove-player'].includes(action) &&
      payload.expectedLobbyVersion !== undefined && payload.expectedLobbyVersion !== lobbyVersion) return false;
  if (action === 'publish') {
    // Only publish the active scene; delayed requests from an old/refreshing
    // host must not replace a question or reveal one that was cancelled.
    if (boardState && (payload.version !== boardState.version ||
        (question?.context ? payload.view?.scene?.questionId !== question.id : Boolean(payload.view?.scene?.questionId)))) return false;
    display = payload.view;
    hostAnswer = display?.scene && typeof payload.hostAnswer === 'string' ? payload.hostAnswer : null;
    if (display?.scene) {
      const { answer, answerImage, answerRevealed, image, ...scene } = display.scene;
      const clue = publicClueImage(image);
      if (clue) scene.image = clue;
      const matchingQuestion = question?.id === scene.questionId && question?.closed;
      if (answerRevealed === true && typeof answer === 'string' &&
          (scene.questionId ? matchingQuestion : !question || question.closed)) {
        scene.answerRevealed = true;
        scene.answer = answer;
        const base = 'http://localhost' + pack;
        if (typeof answerImage?.src === 'string' && URL.canParse(answerImage.src, base)) {
          const imageUrl = new URL(answerImage.src, base);
          const src = imageUrl.pathname;
          if (imageUrl.origin === 'http://localhost' && (src.startsWith('/question-bank/media/') ||
              src.startsWith(pack + 'media/answers/')) && isPublicImage(src)) {
            scene.answerImage = { src, alt: typeof answerImage.alt === 'string' ? answerImage.alt : '' };
          }
        }
      }
      display = { ...display, scene };
    }
    return true;
  }
  if (action === 'start') {
    if (started || (!launchSetup?.testMode && players.length < settings.minPlayers) || players.some(player => !player.ready)) return false;
    if (teamMode && (teams.length !== teamCount || teams.some(team => !team.configured))) return false;
    started = true;
    lobbyVersion++;
    return true;
  }
  if (action === 'remove-player') {
    if (started || payload.expectedLobbyVersion !== lobbyVersion || !Number.isSafeInteger(payload.playerId)) return false;
    const index = players.findIndex(player => player.id === payload.playerId);
    if (index < 0) return false;
    revokedTokens.add(players[index].token);
    players.splice(index, 1); // retain all remaining IDs, tokens and readiness
    if (teams.length) replaceTeams([]); // membership changed: reopen registration, rebalance explicitly
    lobbyVersion++;
    return true;
  }
  if (action === 'team-mode') {
    if (started || typeof payload.enabled !== 'boolean' || !Number.isInteger(payload.count) ||
        payload.count < 2 || payload.count > settings.maxPlayers) return false;
    if (teamMode !== payload.enabled || teamCount !== payload.count) { replaceTeams([]); lobbyVersion++; }
    teamMode = payload.enabled;
    teamCount = payload.count;
    return true;
  }
  if (action === 'assign-teams') {
    if (started || !teamMode || players.length < Math.max(teamCount, settings.minPlayers) ||
        players.some(player => !player.ready)) return false;
    replaceTeams(require('./core/teams.cjs').distributeTeams(players, teamCount, avatarIds, profileColors));
    lobbyVersion++;
    return true;
  }
  if (action === 'reset-teams' && !started && teamMode) {
    if (teams.length) { replaceTeams([]); lobbyVersion++; }
    return true;
  }
  // Host-only replacement of a captain, not a reassignment of the team or
  // its submissions. The expected captain acts as a stale-request guard.
  if (action === 'change-captain') {
    if (!teamMode || !Number.isSafeInteger(payload.teamId) ||
        !Number.isSafeInteger(payload.expectedCaptainId) || !Number.isSafeInteger(payload.playerId) ||
        (payload.assignmentVersion !== undefined && payload.assignmentVersion !== assignmentVersion)) return false;
    const team = teams[payload.teamId];
    if (!team || team.captainId !== payload.expectedCaptainId ||
        team.captainId === payload.playerId || !team.members.includes(payload.playerId)) return false;
    team.captainId = payload.playerId;
    if (!started) lobbyVersion++;
    return true;
  }
  if (action === 'settings') {
    if (started || !payload.settings) return false;
    let nextSettings;
    try {
      nextSettings = validateRuntimeSettings(payload.settings);
    } catch {
      return false;
    }
    if (nextSettings.maxPlayers < players.length || teamMode && nextSettings.maxPlayers < teamCount) return false;
    settings = nextSettings;
    if (!teamMode) teamCount = Math.min(teamCount, settings.maxPlayers);
    lobbyVersion++;
    return true;
  }
  if (!started) return false;
  if (action === 'init-board') {
    if (boardState || question) return false;
    if (launchSetup && payload.setup?.setId !== (launchSetup.setId === 'random' ? 'polnoch-complete' : launchSetup.setId)) return false;
    const candidate = createBoard(competitors().length, payload.setup, launchSetup?.testMode === true);
    if (!candidate) return false;
    const catalog = pinnedCatalog(candidate.setup.setId);
    if (!catalogMatchesSetup(catalog, candidate.setup)) return false;
    gameCatalog = catalog;
    boardState = candidate;
    return true;
  }
  if (action === 'board-update') {
    if (question || !updateBoard(boardState, payload)) return false;
    return true;
  }
  if (action === 'review-mark') {
    return markFinal(question, payload);
  }
  if (action === 'preview-reveal') {
    if (!question?.context?.kind.startsWith('preview') || question.id !== payload.id) return false;
    question.closed = true;
    question.deadline = null;
    return true;
  }
  if (action === 'question') {
    const managed = Boolean(boardState);
    const preview = managed && typeof payload.context?.kind === 'string' && payload.context.kind.startsWith('preview');
    if (managed && (question || !gameCatalog || !validContext(boardState, payload, gameCatalog))) return false;
    if (typeof payload.id !== 'string' || !payload.id.trim() ||
      question && !question.closed ||
      !Array.isArray(payload.eligible) || (!payload.eligible.length && !preview) ||
      payload.eligible.some(id => !Number.isSafeInteger(id) || !competitors()[id]) ||
      new Set(payload.eligible).size !== payload.eligible.length) return false;
    const isFinal = payload.final === true;
    const auction = isFinal || payload.auction === true;
    if (isFinal && payload.eligible.length !== competitors().length) return false;
    const maxStakes = payload.maxStakes;
    if (auction && (!Array.isArray(maxStakes) || maxStakes.length !== competitors().length ||
      maxStakes.some((value, index) => !Number.isSafeInteger(value) || value < 0 ||
        managed && value > Math.max(0, boardState.game.scores[index])))) return false;
    lastMiss = null;
    question = {
      id: payload.id, eligible: [...payload.eligible], tried: [], active: null, closed: false,
      round: 1, usedResponders: [], nextTeams: [],
      allowRounds: teamMode && !auction && payload.eligible.length > 1,
      remaining: 0, deadline: auction ? null : phaseDeadline(payload.context?.kind === 'preview-final' ? settings.finalSeconds : settings.questionSeconds),
      answerDeadline: null, responderId: null, auction, bidding: auction, bids: {}, maxStakes: auction ? [...maxStakes] : null,
      final: isFinal ? { answers: new Map(), judgments: new Map() } : null,
      ...(managed ? { context: { kind: payload.context.kind, cardId: payload.context.cardId, cardKey: payload.context.cardKey,
        label: payload.context.label, price: payload.context.price, miss: payload.context.miss,
        deductOnMiss: payload.context.deductOnMiss }, winner: null } : {})
    };
    return true;
  }
  if (action === 'auction-close' && question?.id === payload.id && question.auction && question.bidding) {
    if (question.final) {
      if (!question.eligible.every(id => Object.hasOwn(question.bids, id))) return false;
      question.bidding = false;
      question.deadline = phaseDeadline(settings.finalSeconds);
      return true;
    }
    question.eligible = auctionOrder(question.eligible, question.bids);
    question.bidding = false;
    if (question.eligible.length) {
      beginAttempt(question.eligible[0]);
    } else {
      question.closed = true;
      question.deadline = null;
    }
    return true;
  }
  if (action === 'final-reveal' && question?.id === payload.id && question.final && !question.bidding &&
      !question.closed && question.eligible.every(id => question.final.answers.has(id))) {
    question.closed = true;
    question.deadline = null;
    return true;
  }
  if (action === 'clear') {
    if (boardState && (!question || question.id !== payload.id)) return false;
    question = null;
    lastMiss = null;
    if (boardState) { boardState.version++; display = null; hostAnswer = null; }
    return true;
  }
  if (action === 'next-round' && question?.id === payload.id && !question.closed &&
      question.nextTeams.length && payload.round === question.round) {
    question.eligible = question.nextTeams;
    question.nextTeams = [];
    question.tried = [];
    question.round++;
    question.remaining = 0;
    question.deadline = phaseDeadline(settings.questionSeconds);
    lastMiss = null;
    return true;
  }
  if (action === 'finish-after-miss' && question?.id === payload.id && sameRound(payload) && !question.closed &&
    question.tried.length && (question.active === null || question.auction)) {
    question.closed = true;
    question.active = null;
    question.responderId = null;
    question.deadline = null;
    question.answerDeadline = null;
    return true;
  }
  if (action === 'skip' && question?.id === payload.id && sameRound(payload) && question.active === null &&
    !question.closed && !question.auction && question.deadline !== null &&
    Date.now() >= question.deadline) {
    question.closed = true;
    question.deadline = null;
    return true;
  }
  if (action === 'judge' && question?.id === payload.id && question.active !== null &&
    sameRound(payload) && (!teamMode || settings.manualTimers || question.responderId !== null) &&
    question.active === payload.player && typeof payload.correct === 'boolean') {
    if (teamMode && question.responderId === null) selectFallback(question);
    endAttempt(payload.correct);
    return true;
  }
  return false;
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function body(req) {
  if (req.headers['content-type'] !== 'application/json') throw new Error('JSON required');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > 48_000) throw new Error('Request too large');
    chunks.push(buffer);
  }
  // Decode once: a TCP chunk may end inside a Cyrillic letter or an emoji.
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)));
}

const playerIdentity = ({ token, id, avatarId, color }) => ({ token, id, roomId, avatarId, color });

function playerAction(action, data) {
  if (revokedTokens.has(data.token)) return null;
  if (action === 'reconnect' && typeof data.name !== 'string') {
    const player = participant(data.token);
    return player ? playerIdentity(player) : null;
  }
  if (action === 'join' || action === 'reconnect') {
    const name = typeof data.name === 'string' ? data.name.trim().replace(/\s+/g, ' ') : '';
    if (!name || name.length > 28) return null;
    const existing = players.find(player => player.name.toLowerCase() === name.toLowerCase());
    if (existing) return !teamMode || existing.token === data.token ? playerIdentity(existing) : null;
    if (action === 'reconnect' || started || teams.length || players.length >= settings.maxPlayers) return null;
    const avatarId = avatarIds.includes(data.avatarId) ? data.avatarId : avatarIds[players.length % avatarIds.length];
    const player = {
      id: nextPlayerId++, name, token: randomUUID(), ready: false, avatarId,
      color: profileColors[players.length % profileColors.length]
    };
    players.push(player);
    lobbyVersion++;
    return playerIdentity(player);
  }
  const player = participant(data.token);
  if (!player) return null;
  if (action === 'reconnect') return playerIdentity(player);
  if (action === 'ready' && !started && !teams.length) {
    if (player.ready !== (data.ready === true)) { player.ready = data.ready === true; lobbyVersion++; }
    return {};
  }
  const team = teamOf(player);
  const competitorId = competitorIndex(player);
  const captain = !teamMode || team?.captainId === player.id;
  if (action === 'team-profile') {
    const name = typeof data.name === 'string' ? data.name.trim().replace(/\s+/g, ' ') : '';
    if (started || !team || !captain || (data.assignmentVersion !== undefined && data.assignmentVersion !== assignmentVersion) ||
        !name || name.length > 28 || !avatarIds.includes(data.avatarId) ||
        teams.some(other => other !== team && other.name.toLowerCase() === name.toLowerCase())) return null;
    Object.assign(team, { name, avatarId: data.avatarId, configured: true });
    lobbyVersion++;
    return {};
  }
  if (action === 'team-responder') {
    if (!team || !captain || !question || question.closed || question.id !== data.id ||
        question.active !== team.id || question.responderId !== null || !sameRound(data) ||
        (!settings.manualTimers && Date.now() >= question.answerDeadline) || !availableMembers(team.id).includes(data.playerId)) return null;
    question.responderId = data.playerId;
    return {};
  }
  if (action === 'bid') {
    if (!captain || !question?.auction || !question.bidding || question.id !== data.id ||
      !question.eligible.includes(competitorId) ||
      Object.hasOwn(question.bids, competitorId) || !Number.isSafeInteger(data.stake) ||
      data.stake < 0 || data.stake > question.maxStakes[competitorId]) return null;
    question.bids[competitorId] = data.stake;
    return {};
  }
  if (action === 'final-answer') {
    if (!captain || !question?.final || question.bidding || question.closed || question.id !== data.id ||
        !question.eligible.includes(competitorId) || question.final.answers.has(competitorId) ||
        typeof data.answer !== 'string' || data.answer.length > 500) return null;
    question.final.answers.set(competitorId, data.answer.trim());
    return {};
  }
  if (action !== 'buzz' || !question || question.final || question.auction && question.bidding ||
    question.closed || question.active !== null || question.id !== data.id ||
    !question.eligible.includes(competitorId) || question.tried.includes(competitorId)) return null;
  if (!sameRound(data) || (team && !captain && question.usedResponders.includes(player.id))) return null;
  const now = Date.now();
  question.remaining = remainingTime(question.deadline, now);
  beginAttempt(competitorId, now, team && !captain && question.allowRounds ? player.id : null);
  return {};
}

function refusal(route, data) {
  const player = participant(data.token);
  if (revokedTokens.has(data.token)) return { code: 'participant-removed' };
  if (!player && route !== '/api/host' && !['/api/join', '/api/reconnect'].includes(route)) return { code: 'not-authorized' };
  const competitorId = competitorIndex(player);
  if (route === '/api/buzz' && question && question.id === data.id) {
    if (question.active !== null) return { code: 'already-answering', name: competitors()[question.active]?.name };
    if (question.tried.includes(competitorId)) return { code: 'already-tried' };
  }
  if (question && question.id === data.id && (route === '/api/bid' && Object.hasOwn(question.bids, competitorId) ||
      route === '/api/final-answer' && question.final?.answers.has(competitorId)))
    return { code: 'already-submitted' };
  if (route === '/api/bid' && question && question.id === data.id && question.bidding &&
      (!Number.isSafeInteger(data.stake) || data.stake < 0 || data.stake > question.maxStakes[competitorId]))
    return { code: 'invalid-stake' };
  if (route === '/api/host' && data.expectedLobbyVersion !== undefined && data.expectedLobbyVersion !== lobbyVersion)
    return { code: 'lobby-changed' };
  return { code: 'not-available' };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const route = url.pathname;
    if (req.method === 'GET' && route === '/host-phone' && url.searchParams.has('key')) {
      if (url.searchParams.get('key') !== phoneHostKey) return json(res, 403, {});
      res.writeHead(303, { Location: '/host-phone', 'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
        'Set-Cookie': 'triviaPhoneHost=' + phoneHostKey + '; Path=/; HttpOnly; SameSite=Strict' });
      return res.end();
    }
    if (req.method === 'GET' && (route === '/host-phone' || route === '/api/host-answer')) {
      const cookies = String(req.headers.cookie || '').split(/;\s*/);
      if (!cookies.includes('triviaPhoneHost=' + phoneHostKey)) return json(res, 403, {});
      if (route === '/api/host-answer') {
        res.setHeader('Cache-Control', 'no-store');
        const current = { question: hostAnswer === null ? null : display.scene.question, answer: hostAnswer };
        if (url.searchParams.get('details') === '1') {
          current.label = hostAnswer === null ? null : display.scene.label ?? null;
          current.notice = hostAnswer === null ? null : display.scene.notice ?? null;
        }
        return json(res, 200, current);
      }
      const page = await fs.readFile(diskPath('/core/host-phone.html'));
      res.writeHead(200, { 'Content-Type': types['.html'], 'Cache-Control': 'no-store' });
      return res.end(page);
    }
    if (req.method === 'GET' && route === '/host') {
      if (url.searchParams.get('key') !== hostKey) return json(res, 403, {});
      res.writeHead(303, { Location: pack + 'index.html?room=1' + (launchSetup ? '&launcher=1' : ''),
        'Set-Cookie': 'triviaHost=' + hostKey + '; Path=/; HttpOnly; SameSite=Strict' });
      return res.end();
    }
    if (req.method === 'GET' && route === '/api/events') {
      if (streams.size >= 64) return json(res, 503, {});
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('data: ' + JSON.stringify(snapshot()) + '\n\n');
      streams.add(res);
      const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15_000);
      res.on('close', () => { clearInterval(heartbeat); streams.delete(res); });
      return;
    }
    if (req.method === 'POST' && route.startsWith('/api/')) {
      if (route === '/api/host' && !authorized(req)) return json(res, 403, {});
      const data = await body(req);
      const requestReceipt = actionReceipt(route, data);
      if (requestReceipt?.rejected) return actionResponse(res, requestReceipt, 409, { code: requestReceipt.rejected });
      if (requestReceipt?.previous) return actionResponse(res, requestReceipt, requestReceipt.previous.status, requestReceipt.previous.body);
      const respond = (status, result) => actionResponse(res, requestReceipt, status, !requestReceipt && status >= 400 ? {} : result);
      if (route === '/api/host' && data.action === 'recover') {
        return json(res, 200, { board: boardState, view: snapshot(), context: question?.context ?? null,
          judgments: finalJudgments(question) });
      }
      if (route === '/api/host' && data.action === 'settle') {
        // Idempotent response for the most recent successful commit. An old
        // ID/version cannot apply a second score change or clear a new question.
        if (lastSettlement?.id === data.id && lastSettlement.version === data.version &&
            boardState?.version === data.version + 1) return respond(200, lastSettlement.receipt);
        if (!boardState || question?.id !== data.id || boardState.version !== data.version || !question?.context) return respond(409, { code: 'not-available' });
        // A complete, current confirmation is mandatory, even for all-pass
        // or zero-stake finals. Never treat omitted verdicts as incorrect.
        if (question.final && !finalConfirmation(question, data.judgments)) return respond(409, { code: 'not-available' });
        if (question.context.kind.startsWith('preview') && !question.closed) { question.closed = true; question.deadline = null; }
        const result = settleBoard(boardState, question);
        if (!result) return respond(409, { code: 'not-available' });
        const receipt = { board: structuredClone(boardState), deltas: result.deltas };
        lastSettlement = { id: data.id, version: data.version, receipt };
        question = null; lastMiss = null; display = null; hostAnswer = null;
        eventVersion++;
        respond(200, receipt); broadcast(); return;
      }
      if (route === '/api/host' && data.action === 'final-review') {
        if (question?.id !== data.id || !question.final || !question.closed) return json(res, 409, {});
        return json(res, 200, {
          entries: competitors().map((_, index) => ({ answer: question.final.answers.get(index), stake: question.bids[index] }))
        });
      }
      const result = route === '/api/host' ? (command(data.action, data) ?
        (['init-board', 'board-update'].includes(data.action) || data.action === 'clear' && boardState ? { board: boardState } : {}) : null) :
        playerAction(route.slice('/api/'.length), data);
      if (!result) return respond(409, requestReceipt ? refusal(route, data) : {});
      eventVersion++;
      respond(200, result);
      broadcast();
      return;
    }
    const file = Object.hasOwn(aliases, route) ? aliases[route] : route;
    const asset = mayReadImage(file, req);
    if (req.method !== 'GET' || !(asset || publicFiles.has(file) || (hostFiles.has(file) && authorized(req)))) {
      return json(res, 404, {});
    }
    const contents = pinnedRoute(file) ? pinnedContent.get(file) : await fs.readFile(diskPath(file)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (!contents) return json(res, 404, {});
    if (path.extname(file) === '.mp3') {
      const headers = { 'Content-Type':'audio/mpeg', 'Accept-Ranges':'bytes', 'Content-Length':contents.length };
      if (req.headers.range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
        let start = match && match[1] ? Number(match[1]) : 0;
        let end = match && match[2] ? Math.min(Number(match[2]),contents.length-1) : contents.length-1;
        if (match && !match[1] && match[2]) { start = Math.max(0,contents.length-Number(match[2])); end = contents.length-1; }
        if (!match || !match[1] && !match[2] || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= contents.length || !match[1] && Number(match[2]) === 0) {
          res.writeHead(416, {'Content-Range':'bytes */'+contents.length}); res.end(); return;
        }
        res.writeHead(206, {...headers,'Content-Range':'bytes '+start+'-'+end+'/'+contents.length,'Content-Length':end-start+1}); res.end(contents.subarray(start,end+1)); return;
      }
      res.writeHead(200,headers); res.end(contents); return;
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)], 'Cache-Control': asset && !pinnedRoute(file) ? 'public, max-age=3600' : 'no-store' });
    res.end(contents);
  } catch {
    if (!res.headersSent) json(res, 400, {});
    else res.end();
  }
});

async function start() {
  const soundtrack = await fs.readFile(path.join(__dirname,'core/assets/music/manifest.json'),'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  const soundtrackAssets = soundtrack ? JSON.parse(soundtrack).assets || [] : [];
  for (const asset of soundtrackAssets) {
    if (/^(background|cues)\/[a-z]+(?:-[a-z]+)*\.mp3$/.test(asset.file)) publicFiles.add('/core/assets/music/' + asset.file);
  }
  // Legacy/minimal installations can run the supplied bank without Studio.
  // When Studio is installed, failures are fatal rather than bypassing leases.
  if (require('node:fs').existsSync(path.join(__dirname, 'studio/services/publish.cjs'))) {
    contentSession = await require('./studio/services/publish.cjs').beginGameSession({ source: __dirname });
  }
  try {
    settings = await loadSettings();
    if (process.env.TRIVIA_TIMERS) {
      settings = validateRuntimeSettings({ ...settings, ...JSON.parse(process.env.TRIVIA_TIMERS) });
    }
  } catch (error) {
    throw new Error('settings.json — ' + error.message);
  }
  for (const name of packFiles) {
    const file = diskPath(pack + name);
    const entry = await fs.stat(file).catch(error => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!entry?.isFile()) throw new Error('Набор «' + packId + '»: отсутствует файл ' + name);
  }
  await pinPack();
  indexAnswerMedia();
  const setsWindow = {};
  const pinnedSets = pinnedContent.get(pack + 'question-sets.js');
  if (pinnedSets) compileFunction(pinnedSets.toString('utf8'), ['window'])(setsWindow);
  const sets = setsWindow.gameQuestionSets?.sets ?? [];
  for (const set of sets) setNames.set(set.id, set.name);
  if (process.env.TRIVIA_LAUNCHER === '1' && process.env.TRIVIA_SETUP) {
    const choice = JSON.parse(process.env.TRIVIA_SETUP);
    if (!pinnedSets) throw new Error('Отсутствуют данные наборов.');
    const { isPlayableSet } = require('./core/question-bank.js');
    // Keep compatibility with old launcher payloads, but random is limited to the test bank.
    const selected = sets.find(set => set.id === (choice.setId === 'random' ? 'polnoch-complete' : choice.setId));
    const max = isPlayableSet(selected) ? selected.rounds.length : 0;
    const backgrounds = [null, 'classic', 'winter', 'travelers', 'royal', 'magic'];
    if (!max) throw new Error('Проверьте сценарий: выбранный набор не готов к игре.');
    validateLaunchCovers(selected);
    // Older launchers still send the former fields; retain the wire format
    // for compatibility, but the browser always plays the entire named set.
    const legacy = Object.hasOwn(choice, 'count');
    if (legacy && (!Number.isInteger(choice.count) || choice.count < 1 || choice.count > Math.min(max, 5) ||
        !backgrounds.includes(choice.background) || typeof choice.prefer !== 'boolean')) {
      throw new Error('Проверьте сценарий и настройки раундов.');
    }
    if ((choice.testMode !== undefined && typeof choice.testMode !== 'boolean') ||
        (choice.startFinal !== undefined && typeof choice.startFinal !== 'boolean') ||
        (choice.startFinal && !choice.testMode)) throw new Error('Invalid test mode options');
    launchSetup = legacy
      ? { setId: choice.setId, count: choice.count, background: choice.background, prefer: choice.prefer }
      : { setId: selected.id };
    if (choice.testMode) launchSetup = { ...launchSetup, testMode: true, startFinal: choice.startFinal === true };
    if (choice.musicTracks != null) {
      const allowed = new Set(soundtrackAssets.filter(asset => asset.kind === 'background').map(asset => asset.id));
      if (!Array.isArray(choice.musicTracks) || new Set(choice.musicTracks).size !== choice.musicTracks.length ||
          choice.musicTracks.some(id => !allowed.has(id))) throw new Error('Invalid background music selection');
      launchSetup.musicTracks = choice.musicTracks;
    }
  }
  server.listen(port, '0.0.0.0', announce);
}

function announce() {
  const hostUrl = 'http://127.0.0.1:' + server.address().port + '/host?key=' + hostKey;
  const phoneHostUrl = new URL('/host-phone?key=' + phoneHostKey, joinUrl()).href;
  if (process.env.TRIVIA_LAUNCHER === '1') {
    // The Windows launcher owns this process through the stdin pipe.
    process.stdin.on('end', () => process.exit(0));
    process.stdin.resume();
    console.log(['TRIVIA_READY', hostUrl, joinUrl(), phoneHostUrl, require('./core/launcher-qr.cjs')(phoneHostUrl)].join('\t'));
  } else {
    console.log('Ведущий: ' + hostUrl);
    console.log('Ведущий с телефона: ' + phoneHostUrl);
    console.log('Игроки: ' + joinUrl());
  }
}

start().catch(error => {
  contentSession?.close();
  console.error(error.message);
  process.exitCode = 1;
});
