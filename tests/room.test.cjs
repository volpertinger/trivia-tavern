'use strict';
const browserCoverage = require('./browser-coverage.cjs');

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { existsSync } = require('node:fs');
const { cp, mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { compileFunction } = require('node:vm');

const root = path.resolve(__dirname, '..');

test('team distribution balances all supported player counts and nominates members as captains', () => {
  const { distributeTeams } = require('../core/teams.cjs');
  for (let count = 2; count <= 32; count++) {
    const players = Array.from({ length: count }, (_, id) => ({ id }));
    for (let teamCount = 2; teamCount <= count; teamCount++) {
      const teams = distributeTeams(players, teamCount, ['owl'], ['#000']);
      const sizes = teams.map(team => team.members.length);
      assert.equal(teams.length, teamCount);
      assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1);
      assert.deepEqual(teams.flatMap(team => team.members).sort((a, b) => a - b), players.map(player => player.id));
      assert.ok(teams.every(team => team.members.includes(team.captainId) && !team.configured));
    }
  }
});

test('team room authorizes captains, locks attempts per team and collects team auction and final entries', { timeout: 20_000 }, async t => {
  const { post, snapshot } = await launch(t, 'demo');
  const host = (action, fields = {}, status = 200) => post('host', { action, ...fields }, status);
  await host('settings', { settings: { answerSeconds: 7 } });
  function assertTeamTurn(view, id) {
    assert.equal(view.question.active, id);
    assert.equal(view.question.answerSeconds, view.settings.answerSeconds + 5);
    const remaining = view.question.answerDeadline - view.now;
    assert.ok(remaining > view.settings.answerSeconds * 1000 && remaining <= view.question.answerSeconds * 1000,
      'team turn starts immediately with five extra seconds');
    return view.question;
  }
  await host('team-mode', { enabled: true, count: 1 }, 409);
  await host('team-mode', { enabled: true, count: 2 });
  await host('assign-teams', {}, 409);
  const people = [];
  for (let id = 0; id < 5; id++) {
    people.push(await post('join', { name: 'Player ' + id }));
    await post('ready', { token: people[id].token, ready: true });
  }
  await host('start', {}, 409);
  await host('assign-teams');
  const { teams } = await snapshot();
  assert.deepEqual(teams.map(team => team.members.length), [3, 2]);
  const captain = team => people[team.captainId].token;
  const member = team => team.members.find(id => id !== team.captainId);
  const nonCaptain = team => people[member(team)].token;
  await post('join', { name: 'Late player' }, 409);
  await post('reconnect', { name: 'Player ' + teams[0].captainId }, 409);
  assert.deepEqual(await post('reconnect', { token: captain(teams[0]) }), people[teams[0].captainId]);
  await post('team-profile', { token: nonCaptain(teams[0]), name: 'Stolen', avatarId: 'owl' }, 409);
  await post('team-profile', { token: captain(teams[0]), name: 'One', avatarId: 'invalid' }, 409);
  await post('team-profile', { token: captain(teams[0]), name: 'One', avatarId: 'owl' });
  await post('team-profile', { token: captain(teams[1]), name: ' one ', avatarId: 'dragon' }, 409);
  await host('start', {}, 409);
  await post('team-profile', { token: captain(teams[1]), name: 'Two', avatarId: 'dragon' });
  await host('start');
  await host('assign-teams', {}, 409);
  await host('team-mode', { enabled: false, count: 2 }, 409);
  await host('question', { id: 'q', eligible: [0, 2] }, 409);
  await host('question', { id: 'q', eligible: [0, 1] });
  await post('buzz', { id: 'q', token: captain(teams[0]) });
  let question = assertTeamTurn(await snapshot(), 0);
  assert.equal(question.responderId, null);
  const deadline = question.answerDeadline;
  await post('team-responder', { id: 'q', token: nonCaptain(teams[0]), playerId: member(teams[0]) }, 409);
  await post('team-responder', { id: 'q', token: captain(teams[1]), playerId: member(teams[1]) }, 409);
  await post('team-responder', { id: 'q', token: captain(teams[0]), playerId: member(teams[1]) }, 409);
  await post('team-responder', { id: 'q', token: captain(teams[0]), playerId: member(teams[0]) });
  question = (await snapshot()).question;
  assert.equal(question.responderId, member(teams[0]));
  assert.equal(question.answerDeadline, deadline, 'optional captain nomination must not restart the timer');
  await post('team-responder', { id: 'q', token: captain(teams[0]), playerId: teams[0].captainId }, 409);
  await host('judge', { id: 'q', player: 0, correct: false });
  assert.deepEqual((await snapshot()).question.tried, [0]);
  await post('buzz', { id: 'q', token: captain(teams[0]) }, 409);
  await post('buzz', { id: 'q', token: nonCaptain(teams[1]) });
  question = assertTeamTurn(await snapshot(), 1);
  assert.equal(question.responderId, member(teams[1]));
  await post('team-responder', { id: 'q', token: captain(teams[1]), playerId: teams[1].captainId }, 409);
  await host('judge', { id: 'q', player: 1, correct: true });
  assert.equal((await snapshot()).question.closed, true);
  await host('question', { id: 'a', eligible: [0, 1], auction: true, maxStakes: [100, 150] });
  await post('bid', { id: 'a', token: nonCaptain(teams[0]), stake: 50 }, 409);
  await post('bid', { id: 'a', token: captain(teams[0]), stake: 101 }, 409);
  await post('bid', { id: 'a', token: captain(teams[0]), stake: 100 });
  await post('bid', { id: 'a', token: captain(teams[1]), stake: 150 });
  assert.deepEqual((await snapshot()).question.auction.submitted, [true, true]);
  assert.equal((await snapshot()).question.auction.stakes, null);
  await host('auction-close', { id: 'a' });
  question = assertTeamTurn(await snapshot(), 1);
  assert.equal(question.responderId, null);
  await host('judge', { id: 'a', player: 1, correct: false }, 409);
  await post('team-responder', { id: 'a', token: captain(teams[1]), playerId: member(teams[1]) });
  await host('judge', { id: 'a', player: 1, correct: false });
  question = assertTeamTurn(await snapshot(), 0);
  assert.equal(question.responderId, null);
  await host('judge', { id: 'a', player: 0, correct: true }, 409);
  await post('team-responder', { id: 'a', token: captain(teams[0]), playerId: member(teams[0]) });
  await host('judge', { id: 'a', player: 0, correct: true });
  await host('question', { id: 'f', eligible: [0, 1], final: true, maxStakes: [200, 50] });
  await post('bid', { id: 'f', token: captain(teams[0]), stake: 180 });
  await post('bid', { id: 'f', token: captain(teams[1]), stake: 0 });
  await host('auction-close', { id: 'f' });
  const final = await snapshot();
  assert.ok(final.question.deadline - final.now <= final.settings.finalSeconds * 1000, 'final has no answer-turn bonus');
  await post('final-answer', { id: 'f', token: nonCaptain(teams[0]), answer: 'Imposter' }, 409);
  await post('final-answer', { id: 'f', token: captain(teams[0]), answer: 'Secret team answer' });
  await post('final-answer', { id: 'f', token: captain(teams[1]), answer: '' });
  assert.doesNotMatch(JSON.stringify(await snapshot()), /Secret team answer/);
  await host('final-reveal', { id: 'f' });
  assert.deepEqual((await host('final-review', { id: 'f' })).entries, [
    { answer: 'Secret team answer', stake: 180 }, { answer: '', stake: 0 }
  ]);
});

async function startTeamRoom(t, settings) {
  const { post, snapshot } = await launch(t, 'demo');
  const host = (action, fields = {}, status = 200) => post('host', { action, ...fields }, status);
  if (settings) await host('settings', { settings });
  await host('team-mode', { enabled: true, count: 2 });
  const tokens = [];
  for (let i = 0; i < 5; i++) {
    const { token } = await post('join', { name: 'Player ' + i });
    tokens.push(token);
    await post('ready', { token, ready: true });
  }
  await host('assign-teams');
  const { teams } = await snapshot();
  for (const team of teams) {
    await post('team-profile', { token: tokens[team.captainId], name: 'Team ' + team.id, avatarId: 'owl' });
  }
  await host('start');
  return { post, snapshot, host, tokens, teams };
}

test('team delegation spends only the nominee’s attempt and stale actions cannot change round two', async t => {
  const { post, snapshot, host, tokens, teams: [first, second] } = await startTeamRoom(t);
  const id = 'delegation';
  const captain = first.captainId;
  const nominee = first.members.find(person => person !== captain);
  const other = second.members.find(person => person !== second.captainId);
  const nominate = (playerId, round, status) =>
    post('team-responder', { id, token: tokens[captain], playerId, round }, status);
  await host('question', { id, eligible: [0, 1] });
  await post('buzz', { id, token: tokens[captain] });
  await nominate(nominee, 1);
  await host('judge', { id, player: 0, correct: false });
  await post('buzz', { id, token: tokens[other] });
  await host('judge', { id, player: 1, correct: false });
  const pending = (await snapshot()).question;
  assert.deepEqual(pending.usedResponders, [nominee, other]);
  await post('buzz', { id, token: tokens[captain] }, 409);
  await host('next-round', { id, round: 1 });
  await host('next-round', { id, round: 1 }, 409);
  await post('buzz', { id, round: 2, token: tokens[nominee] }, 409);
  await post('buzz', { id, round: 2, token: tokens[captain] });
  const selecting = (await snapshot()).question;
  assert.equal(selecting.responderId, null);
  await nominate(captain, 1, 409);
  await nominate(nominee, 2, 409);
  assert.deepEqual((await snapshot()).question, selecting);
  await nominate(captain, 2);
  await host('judge', { id, player: 0, round: 2, correct: false });
  await host('finish-after-miss', { id, round: 1 }, 409);
  const waiting = (await snapshot()).question;
  assert.deepEqual(waiting.usedResponders, [nominee, other, captain]);
  assert.equal(waiting.closed, false);
  await host('finish-after-miss', { id, round: 2 });
  assert.equal((await snapshot()).question.closed, true);
});

test('team question expiry does not replace a missing attempt or unlock an extra round', async t => {
  const { post, snapshot, host, tokens, teams } = await startTeamRoom(t, { questionSeconds: 1 });
  const id = 'expired';
  await host('question', { id, eligible: [0, 1] });
  const [first, second] = teams.map(team => tokens[team.members.find(person => person !== team.captainId)]);
  await post('buzz', { id, token: first });
  await host('judge', { id, player: 0, correct: false });
  await eventually(async () => {
    const view = await snapshot();
    return view.question.deadline !== null && view.now >= view.question.deadline;
  }, 'question expires after one miss');
  await host('next-round', { id, round: 1 }, 409);
  assert.deepEqual((await snapshot()).question.nextTeams, []);
  await post('buzz', { id, token: second });
  await host('judge', { id, player: 1, correct: false });
  assert.deepEqual((await snapshot()).question.nextTeams, [0, 1]);
});

test('team Cat and auction require captain selection and close after all misses even with unused members', async t => {
  const { post, snapshot, host, tokens, teams } = await startTeamRoom(t);
  const member = team => team.members.find(person => person !== team.captainId);
  async function miss(id, team) {
    const { question } = await snapshot();
    assert.equal(question.active, team.id);
    assert.equal(question.responderId, null);
    await host('judge', { id, player: team.id, correct: false }, 409);
    await post('team-responder', { id, token: tokens[team.captainId], playerId: member(team) });
    await host('judge', { id, player: team.id, correct: false });
  }
  async function assertFinished(id) {
    const { question } = await snapshot();
    assert.equal(question.closed, true);
    assert.deepEqual(question.nextTeams, []);
    await host('next-round', { id, round: 1 }, 409);
  }
  await host('question', { id: 'cat', eligible: [0] });
  await post('buzz', { id: 'cat', token: tokens[member(teams[0])] });
  await miss('cat', teams[0]);
  await assertFinished('cat');
  await host('question', { id: 'auction', eligible: [0, 1], auction: true, maxStakes: [100, 100] });
  for (const team of teams) {
    await post('bid', { id: 'auction', token: tokens[team.captainId], stake: team.id ? 50 : 100 });
  }
  await host('auction-close', { id: 'auction' });
  for (const team of teams) await miss('auction', team);
  await assertFinished('auction');
});

test('team rounds preserve personal attempts, assign on timeout and let the host decide for one remaining team',
  { timeout: 40_000 }, async t => {
  const { post, snapshot, host, tokens, teams } = await startTeamRoom(t, { answerSeconds: 1, questionSeconds: 20 });
  const id = 'extra';
  const buzz = (person, round, status) => post('buzz', { id, round, token: tokens[person] }, status);
  const miss = (player, round, status) => host('judge', { id, player, round, correct: false }, status);
  const next = (round, status) => host('next-round', { id, round }, status);
  const captain = teams[0].captainId;
  const other = teams[1].members.find(person => person !== teams[1].captainId);
  const waitForAssignment = () => eventually(async () => (await snapshot()).question.responderId != null, 'timeout assignment');
  await host('question', { id, eligible: [0, 1] });
  await buzz(captain, 1);
  await miss(0, 1, 409);
  await waitForAssignment();
  assert.equal((await snapshot()).question.responderId, captain);
  await miss(0, 1);
  await next(1, 409);
  await buzz(other, 1);
  await miss(1, 1);
  const pending = (await snapshot()).question;
  assert.deepEqual(pending.nextTeams, [0, 1]);
  assert.equal(pending.deadline, null);
  await next(1);
  const view = await snapshot();
  assert.ok(view.question.deadline - view.now > 18000);
  assert.deepEqual(view.question.tried, []);
  await buzz(other, 2, 409);
  await buzz(captain, 1, 409);
  await buzz(captain, 2);
  await post('team-responder', { id, round: 2, token: tokens[captain], playerId: captain }, 409);
  await waitForAssignment();
  const chosen = (await snapshot()).question.responderId;
  assert.ok(chosen !== captain && teams[0].members.includes(chosen));
  await miss(0, 1, 409);
  await miss(0, 2);
  const second = teams[1].captainId;
  await buzz(second, 2);
  await post('team-responder', { id, round: 2, token: tokens[second], playerId: second });
  await miss(1, 2);
  assert.deepEqual((await snapshot()).question.nextTeams, [0]);
  await next(1, 409);
  await next(2);
  await buzz(second, 3, 409);
  await buzz(chosen, 3, 409);
  await buzz(teams[0].members.find(person => person !== chosen && person !== captain), 3);
  await miss(0, 3);
  assert.equal((await snapshot()).question.closed, true);
  await next(3, 409);

  const fresh = 'decline';
  await host('question', { id: fresh, eligible: [0, 1] });
  for (const team of teams) {
    const member = team.members.find(person => person !== team.captainId);
    await post('buzz', { id: fresh, token: tokens[member] });
    await host('judge', { id: fresh, player: team.id, correct: false });
  }
  assert.deepEqual((await snapshot()).question.nextTeams, [0, 1]);
  await host('finish-after-miss', { id: fresh, round: 1 });
  assert.equal((await snapshot()).question.closed, true);
  await host('next-round', { id: fresh, round: 1 }, 409);
});

test('host can replace only a current captain with another team member without changing any submissions or deadline', { timeout: 20_000 }, async t => {
  const { post, request, snapshot } = await launch(t, 'demo');
  const host = (action, fields = {}, status = 200) => post('host', { action, ...fields }, status);
  const people = [];
  for (let id = 0; id < 4; id++) {
    people.push(await post('join', { name: 'Player ' + id }));
    await post('ready', { token: people[id].token, ready: true });
  }
  await host('change-captain', { teamId: 0, expectedCaptainId: 0, playerId: 1 }, 409);
  await host('team-mode', { enabled: true, count: 2 });
  await host('assign-teams');
  const { teams } = await snapshot();
  const [first, second] = teams;
  const original = first.captainId;
  const replacement = first.members.find(id => id !== original);
  const token = id => people[id].token;
  const change = (from, to, status = 200) => host('change-captain', { teamId: first.id, expectedCaptainId: from, playerId: to }, status);
  const unauthorized = await request('/api/host', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'change-captain', teamId: first.id, expectedCaptainId: original, playerId: replacement }) });
  assert.equal(unauthorized.status, 403);
  await unauthorized.text();
  await post('change-captain', { token: token(original), teamId: first.id, expectedCaptainId: original, playerId: replacement }, 409);
  await change(original, second.captainId, 409);
  await change(original, original, 409);
  await change(original, replacement);
  await change(original, replacement, 409); // stale request cannot overwrite a later change
  assert.deepEqual((await snapshot()).teams[0], { ...first, captainId: replacement });
  await post('team-profile', { token: token(original), name: 'Stale', avatarId: 'owl' }, 409);
  await post('team-profile', { token: token(replacement), name: 'New team', avatarId: 'dragon' });
  await post('team-profile', { token: token(second.captainId), name: 'Other team', avatarId: 'owl' });
  await host('start');
  const configured = (await snapshot()).teams[0];
  await host('question', { id: 'q', eligible: [0, 1] });
  await post('buzz', { id: 'q', token: token(replacement) });
  const before = (await snapshot()).question;
  await change(replacement, original);
  assert.deepEqual((await snapshot()).question, before);
  assert.deepEqual((await snapshot()).teams[0], { ...configured, captainId: original });
  await post('team-responder', { id: 'q', token: token(replacement), playerId: replacement }, 409);
  await post('team-responder', { id: 'q', token: token(original), playerId: replacement });
  assert.equal((await snapshot()).question.answerDeadline, before.answerDeadline);
  await host('judge', { id: 'q', player: first.id, correct: true });

  await host('question', { id: 'final', eligible: [0, 1], final: true, maxStakes: [200, 50] });
  await change(original, replacement);
  await post('bid', { id: 'final', token: token(original), stake: 100 }, 409);
  await post('bid', { id: 'final', token: token(replacement), stake: 180 });
  await host('auction-close', { id: 'final' }, 409); // the other team is still required
  await change(replacement, original);
  await post('bid', { id: 'final', token: token(original), stake: 1 }, 409);
  assert.deepEqual((await snapshot()).question.auction.submitted, [true, false]);
  await post('bid', { id: 'final', token: token(second.captainId), stake: 0 });
  await host('auction-close', { id: 'final' });
  const beforeFinal = (await snapshot()).question;
  await change(original, replacement);
  assert.deepEqual((await snapshot()).question, beforeFinal);
  await post('final-answer', { id: 'final', token: token(original), answer: 'Former captain' }, 409);
  await post('final-answer', { id: 'final', token: token(replacement), answer: 'Secret team answer' });
  await change(replacement, original);
  assert.doesNotMatch(JSON.stringify(await snapshot()), /Secret team answer/);
  await post('final-answer', { id: 'final', token: token(original), answer: 'Overwrite' }, 409);
  await host('final-reveal', { id: 'final' }, 409); // no forced final completion
  await post('final-answer', { id: 'final', token: token(second.captainId), answer: '' });
  await host('final-reveal', { id: 'final' });
  assert.deepEqual((await host('final-review', { id: 'final' })).entries, [
    { answer: 'Secret team answer', stake: 180 }, { answer: '', stake: 0 }
  ]);
});

test('server ledger restores an active question and settles only once per revision without leaking final entries', { timeout: 20_000 }, async t => {
  const directory = await settingsFixture(t, '{}');
  // The actual fixture now has the two cards used by the ledger test.
  // Do not bypass the pinned catalog or weaken the existing score assertions.
  await writeFile(path.join(directory, 'games/demo/content.js'),
    "const gameContent = {quiz: [['Ledger', [['First','A'], ['Second','B']]]], finalClue: ['Final','Q','A']};");
  const room = await launch(t, 'demo', undefined, directory);
  const host = (action, fields = {}, status = 200) => room.post('host', { action, ...fields }, status);
  const players = [];
  for (const name of ['One', 'Two']) {
    const player = await room.post('join', { name });
    players.push(player);
    await room.post('ready', { token: player.token, ready: true });
  }
  await host('start');
  const setup = { setId: null, background: null, cardCount: 2, roundCount: 1 };
  await host('init-board', { setup: { ...setup, cardCount: 3 } }, 409);
  await host('init-board', { setup });
  const context = (kind, cardId, price = 0) => ({ kind, cardId, cardKey: String(cardId ?? 'final'), label: kind, price, miss: 0, deductOnMiss: true });
  const begin = (id, version, ctx, extra = {}, status = 200) => host('question', { id, version, context: ctx, eligible: [0, 1], ...extra }, status);
  const beforeInvalid = await host('recover');
  await begin('wrong-key', 0, { ...context('regular', 0, 100), cardKey: 'forged' }, {}, 409);
  await begin('wrong-price', 0, context('regular', 0, 99_999), {}, 409);
  await begin('wrong-miss', 0, { ...context('regular', 0, 100), miss: 100 }, {}, 409);
  const afterInvalid = await host('recover');
  assert.deepEqual(afterInvalid.board, beforeInvalid.board);
  assert.equal(afterInvalid.view.question, null);
  assert.equal(afterInvalid.view.eventVersion, beforeInvalid.view.eventVersion);
  await begin('first', 0, context('regular', 0, 100));
  const open = await host('recover');
  assert.equal(open.context.cardId, 0);
  assert.equal(open.board.version, 0);
  await host('clear', {}, 409);
  await host('publish', { version: 0, view: { scene: { questionId: 'old', answerRevealed: true, answer: 'leak' } } }, 409);
  await room.post('buzz', { token: players[0].token, id: 'first' });
  const active = await host('recover');
  assert.equal(active.view.question.active, 0);
  assert.equal(active.view.question.deadline, null);
  assert.ok(active.view.question.answerDeadline > Date.now());
  await host('judge', { id: 'first', player: 0, correct: true });
  assert.equal((await host('recover')).view.question.winner, 0);
  assert.deepEqual((await host('recover')).board.game.scores, [0, 0]);
  const receipt = await host('settle', { id: 'first', version: 0 });
  assert.deepEqual(receipt.board.game.scores, [100, 0]);
  assert.deepEqual((await room.snapshot()).display.scores, [['One', 100], ['Two', 0]]);
  assert.deepEqual(await host('settle', { id: 'first', version: 0 }), receipt);
  assert.equal((await host('recover')).board.game.history.length, 1);
  await begin('second', 1, context('regular', 1, 200));
  await host('settle', { id: 'first', version: 0 }); // a delayed receipt cannot touch second
  assert.equal((await host('recover')).view.question.id, 'second');
  await room.post('buzz', { token: players[1].token, id: 'second' });
  await host('judge', { id: 'second', player: 1, correct: true });
  await host('settle', { id: 'second', version: 1 });
  await begin('final', 2, context('final', null), { auction: true, final: true, maxStakes: [100, 200] });
  for (const [id, stake] of [[0, 100], [1, 200]]) await room.post('bid', { id: 'final', token: players[id].token, stake });
  await host('auction-close', { id: 'final' });
  await room.post('final-answer', { id: 'final', token: players[0].token, answer: 'secret answer' });
  await host('final-reveal', { id: 'final' }, 409);
  const privateBefore = await host('recover');
  assert.doesNotMatch(JSON.stringify(privateBefore), /secret answer/);
  const unauthorized = await room.request('/api/host', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'recover' }) });
  assert.equal(unauthorized.status, 403); await unauthorized.text();
  await room.post('final-answer', { id: 'final', token: players[1].token, answer: '' });
  await host('final-reveal', { id: 'final' });
  assert.deepEqual((await host('recover')).judgments, [null, 'pass']);
  await host('settle', { id: 'final', version: 2, judgments: ['incorrect', 'pass'] }, 409);
  await host('settle', { id: 'final', version: 2 }, 409);
  assert.deepEqual((await host('recover')).board.game.scores, [100, 200]);
  await host('review-mark', { id: 'final', player: 0, verdict: 'incorrect', expected: null });
  await host('review-mark', { id: 'final', player: 0, verdict: 'correct', expected: null }, 409);
  await host('review-mark', { id: 'final', player: 0, verdict: 'correct', expected: 'incorrect' });
  await host('review-mark', { id: 'final', player: 1, verdict: 'correct', expected: null }, 409);
  assert.deepEqual((await host('recover')).judgments, ['correct', 'pass']);
  await host('settle', { id: 'final', version: 2, judgments: ['incorrect', 'pass'] }, 409);
  await host('settle', { id: 'final', version: 2 }, 409);
  assert.doesNotMatch(JSON.stringify(await room.snapshot()), /secret answer|"marks"|"judgments"|"context"/);
  assert.equal((await host('final-review', { id: 'final' })).entries[0].answer, 'secret answer');
  const final = await host('settle', { id: 'final', version: 2, judgments: ['correct', 'pass'] });
  assert.deepEqual(final.board.game.scores, [200, 0]);
  assert.equal(final.board.game.final, true);
  assert.deepEqual(await host('settle', { id: 'final', version: 2, judgments: ['correct', 'pass'] }), final);
  assert.equal((await host('recover')).view.question, null);
});

test('phone can fetch published clue images from the room root without host cookies', async t => {
  const { post, snapshot, request } = await launch(t);
  for (const [src, expected] of [
    ['assets/21.jpg', '/games/polnoch/assets/21.jpg'],
    ['../../question-bank/media/questions/kimr-ai-insides-100.png', '/question-bank/media/questions/kimr-ai-insides-100.png'],
    ['media/answers/clock.webp', null],
    ['assets/missing.jpg', null],
    ['https://example.org/assets/21.jpg', null],
  ]) {
    const scene = { question: 'Question', image: { src, alt: 'Clue' } };
    await post('host', { action: 'publish', view: { scene } });
    const { image } = (await snapshot()).display.scene;
    if (!expected) {
      assert.equal(image, undefined, src);
      continue;
    }
    assert.deepEqual(image, { src: expected, alt: 'Clue' });
    const response = await request(image.src);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^image\//);
    assert.ok((await response.arrayBuffer()).byteLength);
  }
});

async function launch(t, pack, interfaces, directory = root, setup) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'trivia-room-studio-'));
  const env = { ...process.env, PORT: '0', TRIVIA_IP: '127.0.0.1', TRIVIA_LAUNCHER: '1', TRIVIA_STUDIO_HOME: workspace };
  delete env.TRIVIA_PACK;
  delete env.TRIVIA_SETUP;
  if (setup) env.TRIVIA_SETUP = JSON.stringify(setup);
  if (pack) env.TRIVIA_PACK = pack;
  const args = interfaces ? ['-e', `require('node:os').networkInterfaces = () => (${JSON.stringify(interfaces)}); require('./server.js')`] :
    [path.join(directory, 'server.js')];
  if (interfaces) delete env.TRIVIA_IP;
  const server = spawn(process.execPath, args, { cwd: root, env, stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(server, 'close');
  t.after(async () => {
    try { server.stdin.end(); await closed; }
    finally { await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  });

  const lines = createInterface({ input: server.stdout });
  try {
    const [line] = await Promise.race([
      once(lines, 'line'),
      closed.then(([code]) => { throw new Error('Server exited before startup: ' + code); }),
    ]);
    const [status, host, player, phone, qr] = line.split('\t');
    assert.equal(status, 'TRIVIA_READY');

    const request = (route, options) => fetch(new URL(route, host), {
      signal: AbortSignal.timeout(3000),
      ...options,
    });
    const admission = await request(host, { redirect: 'manual' });
    assert.equal(admission.status, 303);
    const panel = admission.headers.get('location');
    const cookie = admission.headers.get('set-cookie').split(';')[0];
    await admission.text();
    const hostHeaders = { cookie, 'Content-Type': 'application/json' };

    async function post(route, body, expected = 200) {
      const response = await request('/api/' + route, {
        method: 'POST',
        headers: route === 'host' ? hostHeaders : { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, expected, route);
      return response.json();
    }

    async function snapshot() {
      const response = await request('/api/events');
      assert.equal(response.status, 200);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let frame = '';
      try {
        while (!frame.includes('\n\n')) {
          const { value, done } = await reader.read();
          assert.equal(done, false, 'event stream closed before snapshot');
          frame += decoder.decode(value, { stream: true });
        }
        return JSON.parse(frame.split('\n')[0].slice('data: '.length));
      } finally {
        await reader.cancel();
      }
    }

    return { request, post, snapshot, host, panel, hostHeaders, player, phone, qr };
  } finally {
    lines.close();
  }
}

test('lobby offers Wi-Fi and Ethernet before virtual or self-assigned addresses', { timeout: 10_000 }, async t => {
  const ipv4 = address => ({ address, family: 'IPv4', internal: false });
  const { snapshot, player } = await launch(t, 'demo', {
    'vEthernet (Wi-Fi)': [ipv4('172.20.0.1')],
    'Wi-Fi 2': [ipv4('169.254.1.2')],
    Ethernet: [ipv4('192.168.2.4'), ipv4('192.168.2.4')],
    'Wi-Fi': [ipv4('192.168.1.4')],
  });
  const lobby = await snapshot();
  assert.equal(lobby.joinUrl, player);
  assert.deepEqual(lobby.joinAddresses.map(({ url }) => new URL(url).hostname),
    ['192.168.1.4', '192.168.2.4', '172.20.0.1', '169.254.1.2']);
  assert.ok(lobby.joinAddresses.every(({ url }) => new URL(url).port === new URL(player).port));
});

test('two players play a QR room using the demo pack', { timeout: 20_000 }, async t => {
  const { request, post, snapshot, panel, hostHeaders, player } = await launch(t, 'demo');
  assert.equal(panel, '/games/demo/index.html?room=1');
  assert.match(await (await request(panel, { headers: hostHeaders })).text(), /src="content\.js"/);
  assert.match(await (await request('/core/turns.js', { headers: hostHeaders })).text(), /catInBagChoices/);
  assert.equal((await request('/core/turns.js')).status, 404);
  assert.match(await (await request('/games/demo/content.js', { headers: hostHeaders })).text(), /Эверест/);
  assert.equal((await request('/games/demo/content.js')).status, 404);
  assert.equal((await request('/games/polnoch/assets/8.jpg')).status, 404);
  assert.equal((await request('/games/demo/screen.html?room=1')).status, 404);

  const lobby = await snapshot();
  assert.equal(lobby.joinUrl, player);
  assert.deepEqual(lobby.joinAddresses, [{ name: 'TRIVIA_IP', url: player }]);
  assert.match(await (await request(lobby.joinUrl)).text(), /Разминка · пульт игрока/);
  assert.match(await (await request('/theme.css')).text(), /общую тему/);

  const first = await post('join', { name: 'Анна' });
  const second = await post('join', { name: 'Борис' });
  await post('ready', { token: first.token, ready: true });
  await post('host', { action: 'start' }, 409);
  await post('ready', { token: second.token, ready: true });
  await post('host', { action: 'start' });

  assert.equal(first.roomId, lobby.roomId);
  assert.deepEqual(await post('reconnect', { token: first.token }), first);
  assert.deepEqual(await post('reconnect', { name: 'Анна' }), first);
  await post('reconnect', { name: 'Незнакомец' }, 409);
  await post('reconnect', { token: 'invalid-code' }, 409);
  assert.deepEqual(await post('join', { name: 'Анна' }), first);
  assert.deepEqual((await snapshot()).players, [
    { id: first.id, name: 'Анна', ready: true, avatarId: 'gnome', color: '#e76f51' },
    { id: second.id, name: 'Борис', ready: true, avatarId: 'winter-wizard', color: '#f4a261' },
  ]);

  const answerImage = { src: '/question-bank/media/questions/kimr-film-01-a.svg', alt: 'Ответ' };
  const scene = { question: 'Вопрос', answer: 'Приватный ответ', answerImage };
  await post('host', { action: 'publish', view: { scene } });
  assert.deepEqual((await snapshot()).display.scene, { question: scene.question });

  const id = 'demo-question';
  await post('host', { action: 'question', id, eligible: [first.id, second.id] });
  let view = await snapshot();
  assert.ok(view.question.deadline > view.now);
  await post('host', { action: 'skip', id }, 409);
  await post('buzz', { id, token: first.token });
  view = await snapshot();
  assert.equal(view.question.active, first.id);
  assert.equal(view.question.deadline, null);
  assert.ok(view.question.answerDeadline > view.now);
  await delay(view.question.answerDeadline - view.now + 50);
  view = await snapshot();
  assert.ok(view.now >= view.question.answerDeadline);
  assert.equal(view.question.active, first.id);
  assert.deepEqual(view.question.tried, []);
  assert.equal(view.question.closed, false);
  assert.equal(view.lastMiss, null);
  await post('buzz', { id, token: second.token }, 409);
  await post('host', { action: 'skip', id }, 409);

  await post('host', { action: 'judge', id, player: first.id, correct: false });
  view = await snapshot();
  assert.deepEqual(view.question.tried, [first.id]);
  assert.ok(view.question.deadline > view.now);
  await post('buzz', { id, token: first.token }, 409);
  await post('buzz', { id, token: second.token });
  await post('host', { action: 'judge', id, player: second.id, correct: true });
  view = await snapshot();
  assert.equal(view.question.closed, true);
  assert.equal(view.question.deadline, null);
  await post('host', { action: 'publish', view: { scene: { ...scene, questionId: id, answerRevealed: true } } });
  assert.deepEqual((await snapshot()).display.scene.answerImage, answerImage);

});

test('profiles keep the chosen avatar and assigned color when rejoining by username', { timeout: 10_000 }, async t => {
  const { post, snapshot, request } = await launch(t, 'demo');
  const first = await post('join', { name: '  Анна   Иванова ', avatarId: 'gnome' });
  assert.equal(first.avatarId, 'gnome');
  assert.equal(first.color, '#e76f51');

  const reused = await post('reconnect', { name: 'анна иванова', avatarId: 'dragon' });
  assert.deepEqual(reused, first);
  const duplicate = await post('join', { name: 'АННА ИВАНОВА', avatarId: 'dragon' });
  assert.deepEqual(duplicate, first);
  assert.deepEqual((await snapshot()).players, [{
    id: first.id, name: 'Анна Иванова', ready: false, avatarId: 'gnome', color: '#e76f51'
  }]);

  for (const id of [
    'gnome', 'winter-wizard', 'elf', 'dragon', 'owl', 'innkeeper', 'bard', 'knight', 'cat', 'fox',
    'raven', 'alchemist', 'snowman', 'nutcracker', 'gingerbread', 'star-fairy', 'deer', 'goblin',
    'gnome', 'tavern-ghost'
  ]) {
    const response = await request('/core/assets/avatars/' + id + '.svg');
    assert.equal(response.status, 200, id);
    assert.match(response.headers.get('content-type'), /image\/svg\+xml/);
    assert.match(await response.text(), /<svg/);
  }
  assert.equal((await request('/core/assets/avatars/not-an-avatar.svg')).status, 404);
});

test('auction bids are private until reveal and choose bidders by descending stake', { timeout: 20_000 }, async t => {
  const { post, snapshot } = await launch(t, 'demo');
  const first = await post('join', { name: 'Анна' });
  const second = await post('join', { name: 'Борис' });
  for (const { token } of [first, second]) await post('ready', { token, ready: true });
  await post('host', { action: 'start' });

  const id = 'auction-question';
  await post('host', {
    action: 'question', id, auction: true, eligible: [first.id, second.id], maxStakes: [500, 700],
  });
  let view = await snapshot();
  assert.equal(view.question.deadline, null);
  assert.deepEqual(view.question.auction.submitted, [false, false]);
  assert.equal(view.question.auction.stakes, null);

  await post('bid', { id, token: first.token, stake: 200 });
  await post('bid', { id, token: second.token, stake: 500 });
  await post('bid', { id, token: first.token, stake: 300 }, 409);
  await post('bid', { id, token: second.token, stake: 701 }, 409);
  view = await snapshot();
  assert.deepEqual(view.question.auction.submitted, [true, true]);
  assert.equal(view.question.auction.stakes, null);

  await post('host', { action: 'auction-close', id });
  view = await snapshot();
  assert.deepEqual(view.question.eligible, [second.id, first.id]);
  assert.deepEqual(view.question.auction.stakes, [200, 500]);
  assert.equal(view.question.active, second.id);
  await post('buzz', { id, token: first.token }, 409);
  await post('host', { action: 'judge', id, player: second.id, correct: false });
  view = await snapshot();
  assert.deepEqual(view.question.tried, [second.id]);
  assert.equal(view.question.active, first.id);
  await post('buzz', { id, token: second.token }, 409);
  await post('host', { action: 'judge', id, player: first.id, correct: true });
  view = await snapshot();
  assert.equal(view.question.closed, true);
  assert.equal(view.question.active, null);
});

test('button assignment rejects stale, ineligible, duplicate, and out-of-turn actions', { timeout: 10_000 }, async t => {
  const { post, snapshot } = await launch(t, 'demo');
  const players = await Promise.all(['Анна', 'Борис', 'Вера'].map(name => post('join', { name })));
  for (const { token } of players) await post('ready', { token, ready: true });
  await post('host', { action: 'start' });

  const [first, second, third] = players;
  const id = 'button-corners';
  await post('host', { action: 'question', id: '', eligible: [first.id, third.id] }, 409);
  await post('host', { action: 'question', id: 'duplicate-eligible', eligible: [first.id, first.id] }, 409);
  await post('host', { action: 'question', id, eligible: [first.id, third.id] });
  await post('host', { action: 'question', id: 'overlapping-question', eligible: [first.id] }, 409);
  await post('buzz', { id: 'stale-question', token: first.token }, 409);
  await post('buzz', { id, token: second.token }, 409);
  await post('buzz', { id, token: 'unknown-token' }, 409);
  await post('host', { action: 'judge', id, player: first.id, correct: true }, 409);

  await post('buzz', { id, token: first.token });
  await post('buzz', { id, token: first.token }, 409);
  await post('buzz', { id, token: third.token }, 409);
  await post('host', { action: 'judge', id, player: third.id, correct: false }, 409);
  await post('host', { action: 'judge', id, player: first.id, correct: 'false' }, 409);
  await post('host', { action: 'judge', id, player: first.id, correct: false });

  let view = await snapshot();
  assert.deepEqual(view.question.tried, [first.id]);
  assert.equal(view.question.active, null);
  await post('buzz', { id, token: first.token }, 409);
  await post('buzz', { id, token: third.token });
  await post('host', { action: 'judge', id, player: third.id, correct: false });
  view = await snapshot();
  assert.equal(view.question.closed, true);
  assert.deepEqual(view.question.tried, [first.id, third.id]);
  assert.equal(view.question.deadline, null);
  await post('buzz', { id, token: third.token }, 409);
});

test('auction ties are stable, passes are excluded, and non-eligible players cannot bid', { timeout: 10_000 }, async t => {
  const { post, snapshot } = await launch(t, 'demo');
  const players = await Promise.all(['Анна', 'Борис', 'Вера', 'Глеб'].map(name => post('join', { name })));
  for (const { token } of players) await post('ready', { token, ready: true });
  await post('host', { action: 'start' });

  const [first, second, pass, excluded] = players;
  const id = 'auction-corners';
  await post('host', { action: 'question', id, auction: true,
    eligible: [first.id, second.id, pass.id], maxStakes: [250, 250, 250, 250] });
  await post('bid', { id, token: excluded.token, stake: 250 }, 409);
  await post('bid', { id, token: first.token, stake: 250 });
  await post('bid', { id, token: second.token, stake: 250 });
  await post('bid', { id, token: pass.token, stake: 0 });
  await post('bid', { id, token: pass.token, stake: 1 }, 409);
  await post('host', { action: 'auction-close', id });

  let view = await snapshot();
  assert.deepEqual(view.question.eligible, [first.id, second.id]);
  assert.equal(view.question.active, first.id);
  assert.deepEqual(view.question.auction.stakes, [250, 250, 0, 0]);
  await post('bid', { id, token: excluded.token, stake: 0 }, 409);
  await post('host', { action: 'auction-close', id }, 409);
  await post('host', { action: 'judge', id, player: first.id, correct: false });
  view = await snapshot();
  assert.equal(view.question.active, second.id);
  await post('host', { action: 'judge', id, player: second.id, correct: false });
  view = await snapshot();
  assert.equal(view.question.closed, true);
  assert.equal(view.question.active, null);
});

test('auction with only zero stakes closes without assigning a player', { timeout: 10_000 }, async t => {
  const { post, snapshot } = await launch(t, 'demo');
  const first = await post('join', { name: 'Анна' });
  const second = await post('join', { name: 'Борис' });
  for (const { token } of [first, second]) await post('ready', { token, ready: true });
  await post('host', { action: 'start' });

  const id = 'all-pass-auction';
  await post('host', { action: 'question', id, auction: true,
    eligible: [first.id, second.id], maxStakes: [100, 100] });
  await post('bid', { id, token: first.token, stake: 0 });
  await post('bid', { id, token: second.token, stake: 0 });
  await post('host', { action: 'auction-close', id });
  const view = await snapshot();
  assert.deepEqual(view.question.eligible, []);
  assert.equal(view.question.active, null);
  assert.equal(view.question.closed, true);
  assert.equal(view.question.deadline, null);
  await post('host', { action: 'judge', id, player: first.id, correct: true }, 409);
  await post('buzz', { id, token: first.token }, 409);
});

test('expired questions accept late answers until judged or skipped with custom timers', { timeout: 10_000 }, async t => {
  const directory = await settingsFixture(t, JSON.stringify({ questionSeconds: 1, answerSeconds: 2 }));
  const { post, snapshot } = await launch(t, 'demo', undefined, directory);
  const first = await post('join', { name: 'Анна' });
  const second = await post('join', { name: 'Борис' });
  for (const { token } of [first, second]) await post('ready', { token, ready: true });
  await post('host', { action: 'start' });

  let view;
  const unanswered = 'unanswered-question';
  await post('host', { action: 'question', id: unanswered, eligible: [first.id, second.id] });
  view = await snapshot();
  await delay(view.question.deadline - view.now + 50);
  view = await snapshot();
  assert.ok(view.now >= view.question.deadline);
  assert.equal(view.question.id, unanswered);
  assert.equal(view.question.closed, false);
  assert.deepEqual(view.question.tried, []);
  await post('buzz', { id: unanswered, token: first.token });
  view = await snapshot();
  assert.equal(view.question.remaining, 0);
  assert.equal(view.question.active, first.id);
  const timeToAnswer = view.question.answerDeadline - view.now;
  assert.ok(timeToAnswer > 1000 && timeToAnswer <= 2000);
  await post('host', { action: 'skip', id: unanswered }, 409);
  await post('host', { action: 'judge', id: unanswered, player: first.id, correct: false });
  view = await snapshot();
  assert.ok(view.now >= view.question.deadline);
  assert.equal(view.question.closed, false);
  await post('buzz', { id: unanswered, token: first.token }, 409);
  await post('buzz', { id: unanswered, token: second.token });
  await post('host', { action: 'judge', id: unanswered, player: second.id, correct: true });
  assert.equal((await snapshot()).question.closed, true);

  const skip = 'skip-question';
  await post('host', { action: 'question', id: skip, eligible: [first.id, second.id] });
  view = await snapshot();
  await delay(view.question.deadline - view.now + 50);
  await post('host', { action: 'skip', id: skip });
  assert.equal((await snapshot()).question.closed, true);
  await post('buzz', { id: skip, token: second.token }, 409);
});

async function settingsFixture(t, source) {
  const directory = await mkdtemp(path.join(tmpdir(), 'trivia-settings-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await cp(path.join(root, 'server.js'), path.join(directory, 'server.js'));
  for (const file of ['launcher-qr.cjs', 'qrcode.js', 'room-state.cjs', 'turns.js']) {
    await cp(path.join(root, 'core', file), path.join(directory, 'core', file));
  }
  await cp(path.join(root, 'games', 'demo'), path.join(directory, 'games', 'demo'), { recursive: true });
  await writeFile(path.join(directory, 'settings.json'), source);
  return directory;
}

test('settings control the room player limits and server timers', { timeout: 10_000 }, async t => {
  const custom = { minPlayers: 3, maxPlayers: 3, questionSeconds: 65, answerSeconds: 2, finalSeconds: 90 };
  const directory = await settingsFixture(t, '\uFEFF' + JSON.stringify({ ...custom, estimateSeconds: 25, listSeconds: 35 }));
  const { post, snapshot, request } = await launch(t, 'demo', undefined, directory);
  const lobby = await snapshot();
  assert.deepEqual(lobby.settings, custom);
  assert.equal((await request('/settings.json')).status, 404);

  const first = await post('join', { name: 'Анна' });
  const second = await post('join', { name: 'Борис' });
  for (const { token } of [first, second]) await post('ready', { token, ready: true });
  await post('host', { action: 'start' }, 409);
  const third = await post('join', { name: 'Вера' });
  await post('join', { name: 'Глеб' }, 409);
  await post('ready', { token: third.token, ready: true });
  await post('host', { action: 'start' });

  const id = 'custom-question';
  // Even a stale host sending its old timer cannot override the room configuration.
  await post('host', { action: 'question', id, eligible: [first.id, second.id, third.id], seconds: 20 });
  const question = await snapshot();
  assert.ok(question.question.deadline - question.now > 64_000);
  await post('buzz', { id, token: first.token });
  const answering = await snapshot();
  const answerTime = answering.question.answerDeadline - answering.now;
  assert.ok(answerTime > 1_000 && answerTime <= 2_000);
});

test('host can change room settings before start and cannot change them after start', { timeout: 10_000 }, async t => {
  const directory = await settingsFixture(t, '{}');
  const { post, snapshot } = await launch(t, 'demo', undefined, directory);
  const first = await post('join', { name: 'Player One' });
  const second = await post('join', { name: 'Player Two' });
  const updated = {
    minPlayers: 2, maxPlayers: 4, questionSeconds: 45, answerSeconds: 8,
    finalSeconds: 40
  };

  await post('host', { action: 'settings', settings: updated });
  assert.deepEqual((await snapshot()).settings, updated);
  await post('host', { action: 'settings', settings: { ...updated, minPlayers: 5, maxPlayers: 4 } }, 409);
  await post('host', { action: 'settings', settings: { ...updated, maxPlayers: 1 } }, 409);
  await post('host', { action: 'settings', settings: { ...updated, extraSetting: 1 } }, 409);

  await post('ready', { token: first.token, ready: true });
  await post('ready', { token: second.token, ready: true });
  await post('host', { action: 'start' });
  await post('host', { action: 'settings', settings: updated }, 409);
  assert.deepEqual((await snapshot()).settings, updated);
});

test('host cannot lower the maximum below the number of joined players', { timeout: 10_000 }, async t => {
  const directory = await settingsFixture(t, '{}');
  const { post, snapshot } = await launch(t, 'demo', undefined, directory);
  await post('join', { name: 'Player One' });
  await post('join', { name: 'Player Two' });
  await post('host', { action: 'settings', settings: {
    minPlayers: 2, maxPlayers: 1, questionSeconds: 20, answerSeconds: 10,
    finalSeconds: 30
  } }, 409);
  assert.equal((await snapshot()).settings.maxPlayers, 12);
});

test('invalid settings report the offending limit before startup', { timeout: 10_000 }, async t => {
  const directory = await settingsFixture(t, '{"minPlayers":4,"maxPlayers":3}');
  const server = spawn(process.execPath, [path.join(directory, 'server.js')], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
  const closed = once(server, 'close');
  let error = '';
  server.stderr.setEncoding('utf8');
  for await (const chunk of server.stderr) error += chunk;
  assert.equal((await closed)[0], 1);
  assert.match(error, /settings\.json.*minPlayers.*maxPlayers/);
});


for (const pack of ['polnoch', 'demo']) {
  test('all ' + pack + ' images load over HTTP', { timeout: 15_000 }, async t => {
    const { panel, request, hostHeaders, post } = await launch(t, pack === 'polnoch' ? undefined : pack);
    assert.equal(panel, '/games/' + pack + '/index.html?room=1');
    const filename = path.join(root, 'games', pack, 'content.js');
    const source = await readFile(filename, 'utf8');
    const { media } = compileFunction(source + '\nreturn gameContent;', [], { filename })();
    const images = [
      ...media.quiz, media.final,
      ...(media.topics ?? []),
    ];
    const prefix = '/games/' + pack + '/';
    async function checkImage(route, headers) {
      const response = await request(route, { headers });
      assert.equal(response.status, 200, route);
      assert.match(response.headers.get('content-type'), /^image\//, route);
      assert.ok((await response.arrayBuffer()).byteLength > 0, route);
    }
    for (const { src } of images) await checkImage(prefix + src);

    const answers = Object.values(media.answers ?? {});
    for (const { src } of answers) {
      const route = prefix + src;
      assert.equal((await request(route)).status, 404, route);
      await checkImage(route, hostHeaders);
    }
    if (answers.length) {
      const src = prefix + answers[0].src;
      await post('host', { action: 'publish', view: { scene: {
        question: 'Question', answer: 'Answer', answerRevealed: true, answerImage: { src }
      } } });
      await checkImage(src);
      const other = answers.find(image => prefix + image.src !== src);
      if (other) assert.equal((await request(prefix + other.src)).status, 404, other.src);
    }
  });
}

test('all player avatars use crisp pixel art and distinct image files', () => {
  const ids = ["gnome","winter-wizard","elf","dragon","owl","innkeeper","bard","knight","cat","fox","raven","alchemist","snowman","nutcracker","gingerbread","star-fairy","deer","goblin","phoenix","tavern-ghost"];
  const images = ids.map(id => {
    const source = require('node:fs').readFileSync(path.join(root, 'core', 'assets', 'avatars', id + '.svg'), 'utf8');
    assert.match(source, /shape-rendering="crispEdges"/, id);
    assert.match(source, /viewBox="0 0 16 16"/, id);
    return source;
  });
  assert.equal(new Set(images).size, ids.length);
});

test('launcher setup reaches the panel and phone access reveals only the current answer', { timeout: 10_000 }, async t => {
  const setup = { setId: 'random', count: 2, prefer: true, background: 'winter' };
  const { request, post, snapshot, panel, phone, qr } = await launch(t, 'polnoch', undefined, root, setup);
  assert.match(panel, /[?&]launcher=1/);
  assert.deepEqual((await snapshot()).launchSetup, setup);
  assert.equal(new URL(phone).pathname, '/host-phone');
  const rows = qr.split('/');
  assert.ok(rows.length >= 21 && rows.every(row => row.length === rows.length && /^[01]+$/.test(row)));
  assert.equal((await request('/api/host-answer')).status, 403);
  const admission = await request(phone, { redirect: 'manual' });
  assert.equal(admission.status, 303);
  const headers = { cookie: admission.headers.get('set-cookie').split(';')[0] };
  assert.equal((await request('/host-phone', { headers })).status, 200);
  assert.equal((await request(panel, { headers })).status, 404);
  assert.equal((await request('/api/host', { method: 'POST', headers })).status, 403);
  await post('host', { action: 'publish', view: { scene: { question: 'Какой ответ?' } }, hostAnswer: 'Секрет' });
  assert.deepEqual(await (await request('/api/host-answer', { headers })).json(), { question: 'Какой ответ?', answer: 'Секрет' });
  assert.equal((await request('/api/host-answer?details=1')).status, 403);
  await post('host', { action: 'publish', view: { scene: { question: 'Какой ответ?', label: 'Тема · 100', notice: 'Отвечает игрок' } }, hostAnswer: 'Секрет' });
  const detailed = await request('/api/host-answer?details=1', { headers });
  assert.equal(detailed.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await detailed.json(), { question: 'Какой ответ?', answer: 'Секрет', label: 'Тема · 100', notice: 'Отвечает игрок' });
  assert.doesNotMatch(JSON.stringify(await snapshot()), /Секрет/);
  await post('host', { action: 'publish', view: {} });
  assert.deepEqual(await (await request('/api/host-answer', { headers })).json(), { question: null, answer: null });
});

test('a host can finish after a miss and publish the answer only after the question closes', { timeout: 10_000 }, async t => {
  const { post, snapshot } = await launch(t, 'demo');
  const first = await post('join', { name: 'One' });
  const second = await post('join', { name: 'Two' });
  for (const { token } of [first, second]) await post('ready', { token, ready: true });
  await post('host', { action: 'start' });
  const id = 'finish-after-miss';
  const scene = { questionId: id, question: 'Question', answer: 'Answer', answerRevealed: true };
  await post('host', { action: 'question', id, eligible: [first.id, second.id] });
  await post('host', { action: 'publish', view: { scene } });
  assert.equal((await snapshot()).display.scene.answer, undefined);
  await post('host', { action: 'finish-after-miss', id }, 409);
  await post('buzz', { id, token: first.token });
  await post('host', { action: 'judge', id, player: first.id, correct: false });
  await post('host', { action: 'finish-after-miss', id: 'stale' }, 409);
  await post('host', { action: 'finish-after-miss', id });
  assert.equal((await snapshot()).question.closed, true);
  await post('buzz', { id, token: second.token }, 409);
  await post('host', { action: 'publish', view: { scene } });
  assert.deepEqual((await snapshot()).display.scene, scene);
});

test('players submit final stakes and answers privately before the host reveals and reviews', { timeout: 10_000 }, async t => {
  const { post, snapshot, request } = await launch(t, 'demo');
  const html = await (await request('/')).text();
  assert.match(html, /id="bid-form"/);
  assert.match(html, /id="final-answer-form"/);
  const first = await post('join', { name: 'One' });
  const second = await post('join', { name: 'Two' });
  for (const { token } of [first, second]) await post('ready', { token, ready: true });
  await post('host', { action: 'start' });
  const id = 'final-question';
  const payload = (action, extra) => ({ action, id, ...extra });
  await post('host', payload('question', { final: true, eligible: [first.id, second.id], maxStakes: [500, 500] }));
  await post('final-answer', { id, token: first.token, answer: 'Early' }, 409);
  await post('bid', { id, token: first.token, stake: 200 });
  await post('host', payload('auction-close'), 409);
  await post('bid', { id, token: second.token, stake: 0 });
  await post('host', payload('auction-close'));
  const scene = { questionId: id, question: 'Question', answer: 'Correct answer', answerRevealed: true };
  await post('host', { action: 'publish', view: { scene } });
  assert.equal((await snapshot()).display.scene.answer, undefined);
  assert.equal((await snapshot()).question.auction.stakes, null);
  await post('buzz', { id, token: second.token }, 409);
  await post('final-answer', { id: 'old', token: first.token, answer: 'Stale' }, 409);
  await post('final-answer', { id, token: first.token, answer: 'x'.repeat(501) }, 409);
  await post('final-answer', { id, token: first.token, answer: '  Private guess  ' });
  await post('final-answer', { id, token: first.token, answer: 'Duplicate' }, 409);
  assert.deepEqual((await snapshot()).question.final.submitted, [true, false]);
  assert.doesNotMatch(JSON.stringify(await snapshot()), /Private guess/);
  await post('host', payload('final-review'), 409);
  await post('host', payload('final-reveal'), 409);
  await post('final-answer', { id, token: second.token, answer: '' });
  await post('host', payload('final-reveal'));
  await post('host', { action: 'publish', view: { scene } });
  assert.deepEqual((await snapshot()).display.scene, scene);
  assert.deepEqual((await post('host', payload('final-review'))).entries,
    [{ answer: 'Private guess', stake: 200 }, { answer: '', stake: 0 }]);
  assert.doesNotMatch(JSON.stringify(await snapshot()), /Private guess/);
  await post('final-answer', { id, token: second.token, answer: 'Too late' }, 409);
});


test('only a completed set of final answers can close a final after the timer', { timeout: 10_000 }, async t => {
  const directory = await settingsFixture(t, '{"finalSeconds":1}');
  const { post, snapshot } = await launch(t, 'demo', undefined, directory);
  const players = [];
  for (const name of ['First', 'Second']) {
    const player = await post('join', { name });
    await post('ready', { token: player.token, ready: true });
    players.push(player);
  }
  await post('host', { action: 'start' });
  const eligible = players.map(player => player.id);
  const [first, second] = players;
  const auction = 'pending-bids';
  await post('host', { action: 'question', id: auction, auction: true, eligible, maxStakes: [200, 200] });
  await post('bid', { id: auction, token: first.token, stake: 100 });
  await post('host', { action: 'skip', id: auction }, 409);
  await post('host', { action: 'auction-close', id: auction });
  assert.equal((await snapshot()).question.active, first.id);
  await post('host', { action: 'judge', id: auction, player: first.id, correct: true });

  const id = 'timed-final';
  await post('host', { action: 'question', id, final: true, eligible, maxStakes: [200, 200] });
  for (const { token } of players) await post('bid', { id, token, stake: 0 });
  await post('host', { action: 'auction-close', id });
  await post('final-answer', { id, token: first.token, answer: 'First answer' });
  const view = await snapshot();
  await delay(Math.max(0, view.question.deadline - view.now) + 50);
  const expired = await snapshot();
  assert.ok(expired.now >= expired.question.deadline);
  await post('host', { action: 'skip', id }, 409);
  await post('host', { action: 'final-reveal', id }, 409);
  assert.equal((await snapshot()).question.closed, false);
  await post('final-answer', { id, token: second.token, answer: 'Late answer' });
  await post('host', { action: 'final-reveal', id });
  assert.deepEqual((await post('host', { action: 'final-review', id })).entries.map(entry => entry.answer),
    ['First answer', 'Late answer']);
});



test('simultaneous signals reserve one turn and duplicate stakes cannot overwrite each other', { timeout: 10_000 }, async t => {
  const { request, post, snapshot } = await launch(t, 'demo');
  const first = await post('join', { name: 'First' });
  const second = await post('join', { name: 'Second' });
  for (const { token } of [first, second]) await post('ready', { token, ready: true });
  await post('host', { action: 'start' });
  const eligible = [first.id, second.id];

  async function race(route, bodies) {
    return Promise.all(bodies.map(async body => {
      const response = await request('/api/' + route, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      await response.text();
      return response.status;
    }));
  }

  const id = 'same-tick-buzz';
  await post('host', { action: 'question', id, eligible });
  const statuses = await race('buzz', [first, second].map(({ token }) => ({ id, token })));
  assert.deepEqual([...statuses].sort(), [200, 409]);
  const winner = statuses[0] === 200 ? first : second;
  assert.equal((await snapshot()).question.active, winner.id);
  await post('host', { action: 'judge', id, player: winner.id, correct: true });

  const auction = 'same-tick-stake';
  await post('host', { action: 'question', id: auction, eligible, auction: true, maxStakes: [1500, 1500] });
  for (const stake of [-1, 0.5, 1501, '100']) {
    await post('bid', { id: auction, token: first.token, stake }, 409);
  }
  const amounts = [100, 1500];
  const bids = await race('bid', amounts.map(stake => ({ id: auction, token: first.token, stake })));
  assert.deepEqual([...bids].sort(), [200, 409]);
  assert.equal((await snapshot()).question.auction.stakes, null);
  await post('host', { action: 'auction-close', id: auction });
  assert.equal((await snapshot()).question.auction.stakes[first.id], amounts[bids.indexOf(200)]);
});


test('shared photo clues load through HTTP while bank data stays private', { timeout: 10_000 }, async t => {
  const directory = await settingsFixture(t, '{}');
  const images = path.join(directory, 'question-bank', 'media', 'questions');
  await mkdir(images, { recursive: true });
  const photo = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><rect width="2" height="2" fill="blue"/></svg>';
  await writeFile(path.join(images, 'test-photo.svg'), photo);
  await writeFile(path.join(directory, 'question-bank', 'bank.json'), '{"answer":"private"}');
  const { request } = await launch(t, 'demo', undefined, directory);
  const response = await request('/question-bank/media/questions/test-photo.svg');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /image\/svg\+xml/);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(await response.text(), photo);
  // Pack bytes stay unchanged even if installation files are overwritten.
  await writeFile(path.join(images, 'test-photo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="red"/></svg>');
  assert.equal(await (await request('/question-bank/media/questions/test-photo.svg')).text(), photo);
  assert.equal((await request('/question-bank/bank.json')).status, 404);
  assert.equal((await request('/question-bank/media/questions/unknown.svg')).status, 404);
});

// Exercise the actual browser clients against server.js with independent player storage.
const browser = process.env.TRIVIA_BROWSER || [
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);

async function eventually(check, label, timeout = 15_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await delay(50);
  }
  assert.fail('Timed out waiting for ' + label);
}

async function debuggerConnection(url) {
  const socket = new WebSocket(url);
  await once(socket, 'open');
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const request of pending.values()) request.reject(new Error('Browser debugger disconnected'));
    pending.clear();
  });
  return {
    close: () => socket.close(),
    call(method, params = {}) {
      return new Promise((resolve, reject) => {
        pending.set(++id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
  };
}

async function openTestBrowser(t) {
  assert.ok(browser, 'Set TRIVIA_BROWSER to the Chromium executable');
  const profile = await mkdtemp(path.join(tmpdir(), 'trivia-room-browser-'));
  const process = spawn(browser, [
    '--headless', '--no-sandbox', '--disable-gpu', '--disable-background-networking',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: 'ignore' });
  const exited = once(process, 'close');
  const connections = [], coveragePages = [];
  t.after(async () => {
    try { for (const page of coveragePages) await browserCoverage.flush(page); }
    finally { for (const connection of connections) connection.close();
    process.kill();
    await exited;
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  });
  const port = await eventually(async () => {
    try { return (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim(); }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  }, 'Chromium debugger');
  const origin = 'http://127.0.0.1:' + port;
  const version = await (await fetch(origin + '/json/version')).json();
  const control = await debuggerConnection(version.webSocketDebuggerUrl);
  connections.push(control);

  return async function newPage(url, mobile = false, testReconnect = false, holdFirstFrame = false) {
    const { browserContextId } = await control.call('Target.createBrowserContext');
    const { targetId } = await control.call('Target.createTarget', { url: 'about:blank', browserContextId });
    const target = await eventually(async () => {
      const pages = await (await fetch(origin + '/json/list')).json();
      return pages.find(page => page.id === targetId);
    }, 'browser tab');
    const page = await debuggerConnection(target.webSocketDebuggerUrl);
    connections.push(page);
    await browserCoverage.start(page);
    coveragePages.push(page);
    await page.call('Emulation.setDeviceMetricsOverride', {
      width: mobile ? 360 : 1280, height: mobile ? 640 : 720, deviceScaleFactor: 1, mobile,
    });
    async function evaluate(expression) {
      const result = await page.call('Runtime.evaluate', { expression, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return result.result.value;
    }
    const wait = (expression, label) => eventually(() => evaluate(expression), label);
    const selector = value => 'document.querySelector(' + JSON.stringify(value) + ')';
    const ready = value => 'Boolean(' + selector(value) + '?.getClientRects().length && !' + selector(value) + '.disabled)';
    async function click(value) {
      await wait(ready(value), value);
      await evaluate(selector(value) + '.click()');
      // Settlement is now a server transaction, not a synchronous DOM edit.
      if (value === '#commit') await wait('!document.querySelector("#commit") || !document.querySelector("#dialog").open', 'settlement acknowledged');
    }
    async function fill(value, text) {
      await wait(ready(value), value);
      await evaluate('(() => { const field = ' + selector(value) + '; field.value = ' + JSON.stringify(String(text)) +
        '; field.dispatchEvent(new Event("input", { bubbles: true })); })()');
    }
    const contains = (value, text) => wait('Boolean(' + selector(value) + '?.textContent.includes(' + JSON.stringify(text) + '))', value + ' ' + text);
    if (testReconnect) await page.call('Page.enable');
    if (testReconnect) await page.call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const Native = window.EventSource;
      window.EventSource = class {
        constructor(url) { this.url = url; window.testStream = this; this.reconnect(); }
        reconnect() {
          this.inner = new Native(this.url);
          this.inner.onmessage = event => {
            if (${JSON.stringify(holdFirstFrame)} && !window.firstFrameReleased) {
              window.releaseFirstFrame = () => {
                window.firstFrameReleased = true;
                this.onmessage?.(event);
              };
            } else this.onmessage?.(event);
          };
          this.inner.onopen = event => this.onopen?.(event);
          this.inner.onerror = event => this.onerror?.(event);
        }
        disconnect() { this.inner.close(); this.onerror?.(new Event('error')); }
        close() { this.inner.close(); }
      };
    })();` });
    await page.call('Page.navigate', { url });
    return { evaluate, wait, click, fill, contains, ready, async setOffline(offline) {
      assert.equal(await evaluate('typeof window.testStream?.disconnect'), 'function', 'SSE test wrapper installed');
      await page.call('Network.enable');
      await page.call('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      // Chromium's offline emulation can leave an established SSE stream
      // alive. Close/re-open the real HTTP stream to exercise the reconnect.
      await evaluate('window.testStream.' + (offline ? 'disconnect()' : 'reconnect()'));
    }, async reload() {
      await evaluate('window.testReloadMarker = true');
      await browserCoverage.flush(page);
      await page.call('Page.reload');
      await wait('!window.testReloadMarker && document.readyState === "complete"', 'reloaded page');
    }};
  };
}

const browserRequired = { skip: !browser && !process.env.CI && 'Chromium is needed for the room browser test', timeout: 75_000 };

async function joinFromPhone(page, name, avatarId) {
  await page.fill('#nickname', name);
  await page.click('input[name="avatar"][value="' + avatarId + '"] + img');
  await page.click('#join button');
  await page.contains('#identity', name);
  await page.click('#ready');
  await page.contains('#status', 'Вы готовы');
}

function scores(page) {
  return page.evaluate('Array.from(document.querySelectorAll("#scores output"), item => Number(item.textContent))');
}

test('UX-12: explain stakes, preserve accepted receipt on reload and confirm an incomplete auction', browserRequired, async t => {
  const room = await launch(t, 'polnoch', undefined, root, { setId: 'polnoch-complete', testMode: true });
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host);
  const anna = await newPage(room.player, true);
  const boris = await newPage(room.player, true);
  await joinFromPhone(anna, 'Anna', 'owl');
  await joinFromPhone(boris, 'Boris', 'dragon');
  await host.click('#start-game');
  await host.click('[data-card="0"]');
  await anna.click('#buzz');
  await host.contains('#who-answers', 'Anna');
  await host.click('#correct');
  await host.click('#commit');
  await host.click('[data-card="4"]');
  await anna.contains('#bid-preview', 'Пас');
  await anna.fill('#bid', 101);
  await anna.contains('#bid-preview', 'от 0 до 100');
  assert.equal(await anna.evaluate(anna.ready('#bid-form button.primary')), false);
  await anna.fill('#bid', 75);
  await anna.contains('#bid-preview', 'При ошибке −75');
  await anna.click('#bid-form button.primary');
  await anna.contains('#status', 'Ставка принята · 75');
  await anna.evaluate('sessionStorage.removeItem("polnoch-player:receipt")');
  await anna.reload();
  await anna.contains('#status', 'Ставка принята · 75');
  assert.equal(await anna.evaluate(anna.ready('#bid-form button.primary')), false);
  await host.contains('#bid-progress', '1 из 2');
  assert.equal((await room.snapshot()).question.auction.stakes, null);
  await host.click('#open-bid-question');
  await host.contains('#action-confirm-description', 'Не получено ставок: 1');
  await host.click('#action-confirm-cancel');
  assert.equal((await room.snapshot()).question.auction.bidding, true);
  await host.click('#open-bid-question');
  await host.click('#action-confirm-accept');
  await host.contains('#who-answers', 'Anna');
  assert.deepEqual((await room.snapshot()).question.auction.stakes, [75, 0]);
  await host.click('#correct');
  await host.click('#commit');
  await host.click('#final');
  await anna.contains('#bid-preview', 'Можно ответить без риска');
  assert.equal(await host.evaluate(host.ready('#open-bid-question')), false);
});

test('UX-13: entry labels selected avatar, distinguishes return and explains a closed team room', browserRequired, async t => {
  const room = await launch(t, 'demo');
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host);
  const first = await newPage(room.player, true);
  const second = await newPage(room.player, true);
  await host.wait(host.ready('#game-mode'), 'game mode selector');
  await host.evaluate('document.querySelector("#game-mode").value = "teams"; document.querySelector("#game-mode").dispatchEvent(new Event("change"))');
  await eventually(async () => (await room.snapshot()).teamMode, 'team mode enabled');
  await first.fill('#nickname', 'Original');
  await first.click('input[value="dragon"] + img');
  await first.contains('.avatar-picker legend', 'Дракончик');
  await first.click('#join button');
  await first.contains('#identity', 'Original');
  await first.click('#ready');
  await second.fill('#nickname', ' Original ');
  await second.contains('#nickname-hint', 'Имя уже занято');
  assert.equal(await second.evaluate(second.ready('#join button')), false);
  await joinFromPhone(second, 'Another', 'owl');
  await host.click('#assign-teams');
  const stranger = await newPage(room.player, true);
  await stranger.contains('.join-help', 'в том же браузере');
  assert.equal(await stranger.evaluate(stranger.ready('#join button')), false);
  assert.equal(await stranger.evaluate(stranger.ready('#nickname')), false);
  await first.reload();
  await first.contains('#identity', 'Original');
  assert.equal((await room.snapshot()).players.length, 2);
});

test('UX-13: individual return-only screen restores an existing profile and rejects unknown names', browserRequired, async t => {
  const room = await launch(t, 'demo');
  for (const name of ['Existing', 'Second']) {
    const player = await room.post('join', { name, avatarId: 'owl' });
    await room.post('ready', { token: player.token, ready: true });
  }
  await room.post('host', { action: 'start' });
  const newPage = await openTestBrowser(t);
  const page = await newPage(room.player, true);
  await page.contains('#join button', 'Вернуться в игру');
  assert.equal(await page.evaluate('document.querySelector(".avatar-picker").hidden'), true);
  await page.fill('#nickname', 'Unknown');
  await page.contains('#nickname-hint', 'нет такого имени');
  assert.equal(await page.evaluate(page.ready('#join button')), false);
  await page.fill('#nickname', ' existing ');
  await page.click('#join button');
  await page.contains('#identity', 'Existing');
  assert.equal((await room.snapshot()).players.length, 2);
});

test('real browser team game: member buzzes, timer starts immediately and team earns points without nomination', browserRequired, async t => {
  const room = await launch(t, 'demo');
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host);
  await host.wait(host.ready('#game-mode'), 'mode selector');
  await host.evaluate('document.querySelector("#game-mode").value = "teams"; document.querySelector("#game-mode").dispatchEvent(new Event("change"))');
  await host.wait('!document.querySelector("#team-options").hidden', 'team options');
  const pages = [];
  for (let id = 0; id < 3; id++) {
    const page = await newPage(room.player, true);
    await joinFromPhone(page, 'Player ' + id, 'owl');
    pages.push(page);
  }
  await host.click('#assign-teams');
  await host.wait('document.querySelectorAll(".team-roster-card").length === 2', 'team roster');
  const { teams } = await room.snapshot();
  const nonCaptain = teams[0].members.find(id => id !== teams[0].captainId);
  assert.ok(Number.isInteger(nonCaptain));
  await pages[nonCaptain].wait('document.querySelector("#team-profile-form").hidden', 'member cannot configure');
  for (const team of teams) {
    const page = pages[team.captainId];
    await page.fill('#team-name', 'Squad ' + team.id);
    await page.evaluate('document.querySelector("#team-avatar").value = "dragon"; document.querySelector("#team-avatar").dispatchEvent(new Event("change"))');
    await page.click('#team-profile-form button');
    await page.contains('#team-info', 'Squad ' + team.id);
  }
  await host.click('#start-game');
  await host.wait(host.ready('#game .tile'), 'team board');
  assert.deepEqual(await scores(host), [0, 0]);
  assert.equal(await host.evaluate('document.querySelector("#scores .score-avatar").getAttribute("src")'), '/core/assets/avatars/dragon.svg');
  await host.click('#game .tile');
  await pages[nonCaptain].click('#buzz');
  await host.contains('#who-answers', 'Squad 0');
  await host.wait(host.ready('#correct'), 'host can judge without nomination');
  await host.wait('!document.querySelector("#clock").hidden && Number(document.querySelector("#clock").textContent.split(":")[1]) > 10', 'extended answer timer immediately visible');
  const captain = pages[teams[0].captainId];
  assert.equal(await captain.evaluate(captain.ready('#team-responder')), false);
  assert.equal(await pages[nonCaptain].evaluate(pages[nonCaptain].ready('#team-responder')), false);
  for (const id of teams[0].members) await pages[id].wait('!document.querySelector("#player-clock").hidden', 'team sees running timer');
  assert.equal((await room.snapshot()).question.responderId, nonCaptain);
  await host.click('#incorrect');
  const otherCaptain = pages[teams[1].captainId];
  await otherCaptain.click('#buzz');
  await otherCaptain.click('#team-responder-form button');
  await host.click('#incorrect');
  await host.wait(host.ready('#extra-attempt'), 'one team can continue');
  await host.reload();
  await host.click('#extra-attempt');
  await captain.contains('#status', 'Круг 2');
  await pages[nonCaptain].contains('#status', 'Вы уже отвечали');
  assert.equal(await pages[nonCaptain].evaluate(pages[nonCaptain].ready('#buzz')), false);
  await otherCaptain.contains('#status', 'Вы уже отвечали');
  assert.equal(await otherCaptain.evaluate(otherCaptain.ready('#buzz')), false);
  await captain.click('#buzz');
  await captain.wait(captain.ready('#team-responder'), 'captain can only choose an unused responder');
  assert.deepEqual(await captain.evaluate('Array.from(document.querySelector("#team-responder").options, option => Number(option.value))'),
    [teams[0].captainId]);
  await host.contains('#who-answers', 'капитан выбирает');
  for (const button of ['#correct', '#incorrect']) assert.equal(await host.evaluate(host.ready(button)), false);
  await captain.click('#team-responder-form button');
  await host.contains('#who-answers', 'Player ' + teams[0].captainId);
  await host.click('#correct');
  await host.click('#commit');
  assert.deepEqual(await scores(host), [100, 0]);
  for (const id of teams[0].members) await pages[id].contains('#personal-score', '100');
  await pages[teams[1].captainId].contains('#personal-score', '0');
  await host.click('#final');
  await captain.wait(captain.ready('#bid-form button'), 'captain may bid');
  assert.equal(await pages[nonCaptain].evaluate(pages[nonCaptain].ready('#bid-form button')), false);
  await captain.fill('#bid', 100);
  await captain.click('#bid-form button');
  await pages[teams[1].captainId].click('#bid-form button');
  await host.click('#open-bid-question');
  await captain.wait(captain.ready('#final-answer'), 'captain final answer');
  assert.equal(await pages[nonCaptain].evaluate(pages[nonCaptain].ready('#final-answer')), false);
  await captain.fill('#final-answer', 'Octopus');
  await captain.click('#final-answer-form button.primary');
  await pages[teams[1].captainId].click('#final-pass');
  await host.click('#reveal');
  await host.contains('#final-review', 'Octopus');
  assert.equal(await host.evaluate('document.querySelector("#commit").disabled'), true);
  await host.click('#final-0-correct');
  await host.click('#commit');
  assert.deepEqual(await scores(host), [200, 0]);
});

test('team phone retains a primary slot, synchronized timers, automatic responder and late-answer statuses', browserRequired, async t => {
  const room = await launch(t, 'demo');
  await room.post('host', { action: 'settings', settings: { ...(await room.snapshot()).settings, questionSeconds: 3, answerSeconds: 1 } });
  await room.post('host', { action: 'team-mode', enabled: true, count: 2 });
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host);
  const pages = [];
  for (let id = 0; id < 3; id++) {
    const page = await newPage(room.player, true);
    await joinFromPhone(page, 'Player ' + id, 'owl');
    pages.push(page);
  }
  await host.click('#assign-teams');
  await host.wait('document.querySelectorAll(".team-roster-card").length === 2', 'two teams');
  const [team, other] = (await room.snapshot()).teams;
  const captain = pages[team.captainId];
  const nomineeId = team.members.find(id => id !== team.captainId);
  const nominee = pages[nomineeId];
  const opposition = pages[other.captainId];
  for (const [page, name] of [[captain, 'Silver Owls'], [opposition, 'Golden Dragons']]) {
    await page.fill('#team-name', name);
    await page.click('#team-profile-form button');
    await page.contains('#team-info', name);
  }
  await host.click('#start-game');
  await host.wait(host.ready('#game .tile'), 'board started');
  const rect = page => page.evaluate('JSON.stringify(document.querySelector("#buzz").getBoundingClientRect().toJSON())');
  await nominee.contains('#buzz', 'Ждём вопрос');
  const slot = await rect(nominee);
  await host.click('#game .tile');
  await nominee.contains('#status', 'Можно ответить');
  await nominee.contains('#player-clock', 'Вопрос: 0:');
  await opposition.contains('#player-clock', 'Вопрос: 0:');
  assert.equal(await rect(nominee), slot);
  await nominee.evaluate('(() => { const fetchRequest = window.fetch.bind(window); window.fetch = (url, options) => url === "/api/buzz" ? new Promise(resolve => { window.releaseBuzz = () => resolve(fetchRequest(url, options)); }) : fetchRequest(url, options); })()');
  await nominee.click('#buzz');
  await nominee.contains('#buzz', 'Отправляем заявку…');
  assert.equal(await nominee.evaluate(nominee.ready('#buzz')), false);
  assert.equal(await rect(nominee), slot);
  await nominee.evaluate('window.releaseBuzz()');
  await nominee.contains('#status', 'Вы отвечаете за команду');
  await opposition.contains('#status', 'Отвечает другая команда: Silver Owls');
  await opposition.contains('#player-clock', 'пауза');
  await nominee.contains('#player-clock', 'Ответ: 0:');
  assert.equal(await rect(nominee), slot);
  const before = (await room.snapshot()).question;
  assert.equal(before.answerSeconds, 6);
  assert.equal(await captain.evaluate(captain.ready('#team-responder')), false);
  assert.equal(before.responderId, nomineeId);
  await nominee.contains('#status', 'Вы отвечаете за команду');
  await captain.contains('#status', 'За команду отвечает Player ' + nomineeId);
  assert.equal((await room.snapshot()).question.answerDeadline, before.answerDeadline);
  await nominee.contains('#status', 'Время ответа вышло. Ждём решения ведущего.');
  await captain.contains('#status', 'Время ответа вышло. Ждём решения ведущего.');
  await opposition.contains('#status', 'Время ответа вышло. Ждём решения ведущего.');
  await opposition.contains('#player-clock', 'Ответ: 0:00');
  assert.equal(await rect(nominee), slot);
  await host.click('#incorrect');
  await nominee.contains('#status', 'Ваша команда уже отвечала');
  await nominee.contains('#buzz', 'Попытка использована');
  await opposition.contains('#status', 'Время вышло. Ещё можно ответить.');
  await opposition.contains('#player-clock', 'Вопрос: 0:00');
  await opposition.click('#buzz');
  await host.contains('#who-answers', 'Golden Dragons');
  await opposition.click('#team-responder-form button');
  await host.click('#correct');
  await nominee.contains('#status', 'Вопрос завершён');
  await nominee.wait('document.querySelector("#player-clock").hidden', 'closed question has no active timer');
  assert.equal(await rect(nominee), slot);
  await host.contains('.question-score-summary', '+100');
  assert.deepEqual(await scores(host), [0, 0]);
  await host.click('#commit');
  await host.contains('#scores .score-chooser', 'Выбирает тему');
  await host.contains('#scores .choosing .score-name', 'Golden Dragons');
  await host.contains('#scores .choosing .score-delta', '+100');
  assert.equal(await host.evaluate('document.querySelector("#scores").getAttribute("aria-label")'), 'Счёт команд');
  assert.equal(await host.evaluate('document.querySelectorAll("#scores input").length'), 0);
  const scoreRect = await host.evaluate('JSON.stringify(document.querySelector("#scores .choosing output").getBoundingClientRect().toJSON())');
  await host.wait('!document.querySelector("#scores .score-delta")', 'score highlight expires');
  assert.equal(await host.evaluate('JSON.stringify(document.querySelector("#scores .choosing output").getBoundingClientRect().toJSON())'), scoreRect);
  assert.deepEqual(await scores(host), [0, 100]);
  await host.click('#final');
  await opposition.click('#bid-form button');
  await captain.click('#bid-form button');
  await opposition.contains('#status', 'Ставка принята');
  await host.click('#open-bid-question');
  await opposition.contains('#player-clock', 'Финал: 0:');
  await opposition.click('#final-pass');
  await opposition.contains('#status', 'Пас принят');
  await opposition.contains('#player-clock', 'Финал: 0:');
  await captain.click('#final-pass');
  await host.click('#reveal');
  await opposition.contains('#status', 'Ведущий проверяет ответы');
  await opposition.wait('document.querySelector("#player-clock").hidden', 'final reveal removes the timer');
  await host.click('#commit');
  await host.contains('.stage-results', 'Golden Dragons');
});

test('real browser host can replace a captain from the active final without clearing its phase or receipts', browserRequired, async t => {
  const room = await launch(t, 'demo');
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host);
  await host.wait(host.ready('#game-mode'), 'mode selector');
  await host.evaluate('document.querySelector("#game-mode").value = "teams"; document.querySelector("#game-mode").dispatchEvent(new Event("change"))');
  await host.wait('!document.querySelector("#team-options").hidden', 'team options');
  const pages = [];
  for (let id = 0; id < 3; id++) {
    const page = await newPage(room.player, true);
    await joinFromPhone(page, 'Player ' + id, 'owl');
    pages.push(page);
  }
  await host.click('#assign-teams');
  await host.wait('document.querySelectorAll(".team-roster-card").length === 2', 'assigned teams');
  const { teams } = await room.snapshot();
  const original = teams[0].captainId;
  const replacement = teams[0].members.find(id => id !== original);
  const other = teams[1].captainId;
  async function changeCaptain(button, candidate) {
    assert.equal(await host.evaluate('(() => { const el = document.querySelector(' + JSON.stringify(button) + '); const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })()'), true, 'captain action is visible and not obstructed');
    await host.click(button);
    await host.wait('document.querySelector("#captain-dialog").open', 'captain dialog');
    assert.equal(await host.evaluate('document.querySelector("#captain-confirm").disabled'), true);
    await host.evaluate('document.querySelector("#captain-player-select").value = ' + JSON.stringify(String(candidate)) + '; document.querySelector("#captain-player-select").dispatchEvent(new Event("change"))');
    await host.click('#captain-confirm');
    await host.wait('!document.querySelector("#captain-dialog").open', 'captain confirmed');
    await pages[candidate].contains('#team-info', 'Вы капитан');
    assert.equal((await room.snapshot()).teams[0].captainId, candidate);
  }
  // The same management action is available before the game and in the final.
  await changeCaptain('#players', replacement);
  for (const [id, label] of [[replacement, 'Squad 0'], [other, 'Squad 1']]) {
    await pages[id].fill('#team-name', label);
    await pages[id].click('#team-profile-form button');
    await pages[id].contains('#team-info', label);
  }
  await host.click('#start-game');
  await host.wait(host.ready('#game .tile'), 'game');
  await host.click('#game .tile');
  await pages[original].click('#buzz');
  await host.click('#correct');
  await host.click('#commit');
  assert.deepEqual(await scores(host), [100, 0]);
  await host.click('#final');
  await pages[replacement].wait(pages[replacement].ready('#bid-form button'), 'captain stake');
  const beforeBid = (await room.snapshot()).question;
  await host.click('#change-captain-question');
  await host.click('#captain-cancel');
  assert.equal(await host.evaluate('document.querySelector("#dialog").open'), true);
  assert.deepEqual((await room.snapshot()).question, beforeBid);
  await changeCaptain('#change-captain-question', original);
  assert.equal(await host.evaluate('document.querySelector("#dialog").open'), true);
  assert.deepEqual((await room.snapshot()).question, beforeBid);
  await pages[original].wait(pages[original].ready('#bid-form button'), 'replacement stake');
  await pages[replacement].wait('document.querySelector("#bid-form").hidden', 'former captain cannot bid');
  await pages[original].fill('#bid', 100);
  await pages[original].click('#bid-form button');
  await pages[original].contains('#status', 'Ставка принята');
  assert.equal(await host.evaluate('document.querySelector("#open-bid-question").disabled'), true);
  await pages[other].click('#bid-form button');
  await host.click('#open-bid-question');
  await pages[original].wait(pages[original].ready('#final-answer'), 'written final');
  const beforeAnswer = (await room.snapshot()).question;
  await changeCaptain('#change-captain-question', replacement);
  assert.equal(await host.evaluate('document.querySelector("#dialog").open'), true);
  assert.deepEqual((await room.snapshot()).question, beforeAnswer);
  await pages[original].wait('document.querySelector("#final-answer-form").hidden', 'former captain cannot answer');
  await pages[replacement].fill('#final-answer', 'Octopus');
  await pages[replacement].click('#final-answer-form button.primary');
  await pages[replacement].contains('#status', 'Ответ принят');
  assert.equal(await host.evaluate('document.querySelector("#reveal").disabled'), true);
  await pages[other].click('#final-pass');
  await host.click('#reveal');
  await host.contains('#final-review', 'Octopus');
  assert.equal(await host.evaluate('document.querySelector("#commit").disabled'), true);
  await host.click('#final-0-correct');
  await host.click('#commit');
  assert.deepEqual(await scores(host), [200, 0]);
});

test('real browser room completes a regular question and a written final with player receipts', browserRequired, async t => {
  const room = await launch(t, 'demo');
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host);
  await host.click('#configure-settings');
  await host.fill('[name="questionSeconds"]', 1);
  await host.fill('[name="answerSeconds"]', 1);
  await host.click('#save-settings');
  await host.wait('!document.querySelector("#dialog").open', 'saved settings');
  assert.equal((await room.snapshot()).settings.answerSeconds, 1);
  const notes = await newPage(room.phone, true);
  await host.wait('Boolean(document.querySelector("#join-qr canvas, #join-qr img"))', 'shared lobby QR');
  const anna = await newPage(room.player, true);
  const boris = await newPage(room.player, true);
  await joinFromPhone(anna, 'Anna', 'owl');
  await joinFromPhone(boris, 'Boris', 'dragon');
  await host.click('#start-game');
  await host.wait(host.ready('#game .tile'), 'first board');
  assert.equal(await host.evaluate('Boolean(document.querySelector("#final"))'), false);
  await host.contains('#progress', 'Раунд 1 из 1');
  await host.wait('document.querySelectorAll("#scores .player").length === 2', 'shared screen profiles');
  assert.equal(await host.evaluate('document.querySelector(".score-avatar").getAttribute("src")'), '/core/assets/avatars/owl.svg');
  await host.click('#join-toggle');
  await host.wait('Boolean(document.querySelector("#join-qr canvas, #join-qr img"))', 'reconnect QR');
  await host.click('#close');

  await host.click('#game .tile');
  await host.wait(host.ready('#no-answer'), 'question timer expired without closing');
  assert.equal(await host.evaluate('Boolean(document.querySelector(".host-answer"))'), false);
  assert.equal(await host.evaluate('document.body.textContent.includes("В Евразии.")'), false);
  await notes.wait('document.body.textContent.includes("В Евразии.")', 'private phone answer');
  await anna.click('#buzz');
  await host.contains('#who-answers', 'Anna');
  assert.equal(await host.evaluate('document.querySelector("#scores .player.answering .score-name").textContent'), 'Anna');
  assert.equal(await boris.evaluate(boris.ready('#buzz')), false);
  assert.equal((await room.snapshot()).display.scene.answer, undefined);
  await host.contains('#clock', '0:00');
  await host.click('#incorrect');
  await boris.wait(boris.ready('#buzz'), 'second player can answer');
  assert.equal(await anna.evaluate(anna.ready('#buzz')), false);
  await boris.click('#buzz');
  await host.contains('#who-answers', 'Boris');
  await host.click('#correct');
  await host.wait(host.ready('#commit'), 'correct answer accepted');
  await host.contains('.question-score-summary', '+100');
  await host.contains('#revealed-clue', 'В Евразии.');
  await boris.contains('#revealed-answer', 'Евразии');
  assert.deepEqual(await scores(host), [0, 0]);
  await host.click('#commit');
  await host.wait(host.ready('#final'), 'final unlocked');
  assert.deepEqual(await scores(host), [0, 100]);
  await host.contains('#turn', 'Boris');

  await host.click('#final');
  await anna.fill('#bid', 0);
  await anna.click('#bid-form button');
  await anna.contains('#status', 'Ставка принята · 0');
  assert.equal(await host.evaluate(host.ready('#open-bid-question')), false);
  await boris.fill('#bid', 100);
  await boris.click('#bid-form button');
  await boris.contains('#status', 'Ставка принята · 100');
  await boris.reload();
  await boris.contains('#status', 'Ставка принята · 100');
  assert.equal(await boris.evaluate(boris.ready('#bid-form button')), false);
  await host.click('#open-bid-question');
  await notes.wait('document.body.textContent.includes("К головоногим.")', 'private final answer');
  assert.equal(await host.evaluate('document.body.textContent.includes("К головоногим.")'), false);
  await anna.click('#final-pass');
  await anna.contains('#status', 'Пас принят');
  assert.equal(await host.evaluate(host.ready('#reveal')), false);
  await boris.fill('#final-answer', 'My submitted answer');
  await boris.click('#final-answer-form button.primary');
  await boris.contains('#status', 'Ответ принят');
  assert.doesNotMatch(JSON.stringify(await room.snapshot()), /My submitted answer/);
  await host.click('#reveal');
  await host.contains('#final-review', 'My submitted answer');
  await host.contains('#final-review .host-answer', 'К головоногим.');
  await boris.contains('#revealed-answer', 'К головоногим.');
  assert.equal(await host.evaluate('document.querySelector("#final-row-0").dataset.verdict'), 'pass');
  assert.equal(await host.evaluate('!document.querySelector("#final-0-correct")'), true);
  assert.equal(await host.evaluate('document.querySelector("#commit").disabled'), true);
  await host.click('#final-1-correct');
  await host.click('#commit');
  await host.contains('.stage-results li:first-child', 'Boris');
  assert.deepEqual(await scores(host), [0, 200]);
  assert.match(await host.evaluate('document.querySelector(".stage-results li:first-child").textContent'), /200/);
});

test('host refresh and fresh browser restore question, attempt, reveal, stakes, final answers and grading', { ...browserRequired, timeout: 90_000 }, async t => {
  const room = await launch(t, 'demo');
  const newPage = await openTestBrowser(t);
  let host = await newPage(room.host, false, true);
  const anna = await newPage(room.player, true);
  const boris = await newPage(room.player, true);
  await joinFromPhone(anna, 'Anna', 'owl');
  await joinFromPhone(boris, 'Boris', 'dragon');
  await host.click('#start-game');
  await host.click('#game .tile');
  await anna.wait(anna.ready('#buzz'), 'question opened');
  const question = (await room.snapshot()).question;
  await host.reload();
  await host.contains('#who-answers', 'Кто готов');
  assert.deepEqual((await room.snapshot()).question, question);
  await host.setOffline(true);
  await host.contains('#room-note', 'Восстанавливаем связь');
  await anna.click('#buzz');
  await eventually(async () => (await room.snapshot()).question.active === 0, 'accepted buzz while host disconnected');
  const attempt = (await room.snapshot()).question;
  await host.setOffline(false);
  await host.contains('#room-note', 'Партия восстановлена');
  await host.contains('#who-answers', 'Anna');
  assert.deepEqual((await room.snapshot()).question, attempt);
  await host.evaluate('localStorage.clear()');
  await host.reload(); // no client-side board or question snapshot remains
  await host.contains('#who-answers', 'Anna');
  assert.deepEqual((await room.snapshot()).question, attempt);
  await host.click('#incorrect');
  await boris.wait(boris.ready('#buzz'), 'next attempt');
  const missed = (await room.snapshot()).question;
  await host.reload();
  await host.wait('document.querySelector("#scores .player.missed .score-name")?.textContent === "Anna"', 'restored missed participant');
  assert.deepEqual((await room.snapshot()).question, missed);
  await boris.click('#buzz');
  await host.contains('#who-answers', 'Boris');
  await host.click('#correct');
  await host.wait(host.ready('#commit'), 'revealed');
  const revealed = (await room.snapshot()).question;
  await host.reload();
  await host.contains('#revealed-clue', 'В Евразии.');
  assert.deepEqual((await room.snapshot()).question, revealed);
  assert.deepEqual(await scores(host), [0, 0]);
  await host.click('#commit');
  await host.reload();
  await host.wait(host.ready('#final'), 'saved board');
  assert.deepEqual(await scores(host), [0, 100]);
  await host.click('#final');
  await anna.click('#bid-form button');
  await anna.contains('#status', 'Ставка принята');
  const bids = (await room.snapshot()).question;
  await host.reload();
  await host.contains('#bid-progress', '1 из 2');
  assert.deepEqual((await room.snapshot()).question, bids);
  assert.equal(await host.evaluate(host.ready('#open-bid-question')), false);
  await boris.fill('#bid', 100);
  await boris.click('#bid-form button');
  await host.click('#open-bid-question');
  await anna.click('#final-pass');
  await anna.contains('#status', 'Пас принят');
  const written = (await room.snapshot()).question;
  // New browser context receives the same server state, without storage.
  host = await newPage(room.host);
  await host.contains('#final-readiness', '1 из 2');
  assert.deepEqual((await room.snapshot()).question, written);
  assert.equal(await host.evaluate(host.ready('#reveal')), false);
  await boris.fill('#final-answer', 'Recovered secret');
  await boris.click('#final-answer-form button.primary');
  await host.click('#reveal');
  await host.contains('#final-review', 'Recovered secret');
  await host.click('#final-1-correct');
  await host.wait(host.ready('#commit'), 'grade acknowledged');
  await host.reload();
  await host.contains('#final-review', 'Recovered secret');
  assert.equal(await host.evaluate('document.querySelector("#final-1-correct").getAttribute("aria-pressed")'), 'true');
  await host.contains('#final-delta-1', '+100');
  assert.doesNotMatch(JSON.stringify(await room.snapshot()), /Recovered secret/);
  await host.click('#commit');
  await host.reload();
  await host.contains('#turn', 'Викторина завершена');
  assert.deepEqual(await scores(host), [0, 200]);
  assert.equal((await room.snapshot()).question, null);
});

test('auction refresh restores a deducted wager and next answer timer before atomic settlement', { ...browserRequired, timeout: 90_000 }, async t => {
  const room = await launch(t, 'polnoch', undefined, root, { setId: 'polnoch-complete', testMode: true });
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host);
  const anna = await newPage(room.player, true);
  const boris = await newPage(room.player, true);
  await joinFromPhone(anna, 'Anna', 'owl');
  await joinFromPhone(boris, 'Boris', 'dragon');
  await host.click('#start-game');
  for (const [id, page, name] of [[0, anna, 'Anna'], [1, boris, 'Boris']]) {
    await host.click('[data-card="' + id + '"]');
    await page.click('#buzz');
    await host.contains('#who-answers', name);
    await host.click('#correct');
    await host.click('#commit');
  }
  await host.click('[data-card="4"]');
  await anna.fill('#bid', 100); await anna.click('#bid-form button');
  await boris.fill('#bid', 150); await boris.click('#bid-form button');
  await host.contains('#bid-progress', '2 из 2');
  await host.reload();
  await host.contains('#bid-progress', '2 из 2');
  await host.click('#open-bid-question');
  await host.contains('#who-answers', 'Boris');
  await host.click('#incorrect');
  await host.contains('#who-answers', 'Anna');
  const missed = (await room.snapshot()).question;
  await host.reload();
  await host.contains('#who-answers', 'Anna');
  assert.deepEqual((await room.snapshot()).question, missed);
  await host.click('#correct');
  await host.wait(host.ready('#commit'), 'auction reveal');
  await host.reload();
  await host.wait(host.ready('#commit'), 'restored auction reveal');
  assert.deepEqual(await scores(host), [100, 200]);
  await host.click('#commit');
  await host.reload();
  await host.wait('document.querySelector("[data-card=\\"4\\"]")?.disabled', 'auction recorded');
  assert.deepEqual(await scores(host), [200, 50]);
});

test('test preview keeps its ID, deadline and revealed state across host reload', browserRequired, async t => {
  const room = await launch(t, 'polnoch', undefined, root, { setId: 'mighty-russian-santa', testMode: true, startFinal: true });
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host);
  await host.click('#start-game');
  await host.wait(host.ready('#reveal'), 'preview started');
  const before = (await room.snapshot()).question;
  await host.reload();
  await host.wait(host.ready('#reveal'), 'preview recovered');
  assert.deepEqual((await room.snapshot()).question, before);
  await host.click('#reveal');
  await host.wait('!document.querySelector("#test-answer").hidden', 'preview revealed');
  await host.reload();
  await host.contains('#test-answer', 'Душ');
  assert.equal(await host.evaluate('document.querySelector("#test-answer").hidden'), false);
  await host.click('#commit');
  await host.reload();
  await host.contains('#turn', 'Викторина завершена');
  assert.equal((await room.snapshot()).question, null);
});

test('team turn and captain transfer survive host reload without restarting bonus timer', browserRequired, async t => {
  const room = await launch(t, 'demo');
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host);
  await host.wait(host.ready('#game-mode'), 'lobby');
  await host.evaluate('document.querySelector("#game-mode").value="teams"; document.querySelector("#game-mode").dispatchEvent(new Event("change"))');
  const pages = [];
  for (let id = 0; id < 3; id++) {
    const page = await newPage(room.player, true);
    await joinFromPhone(page, 'Player ' + id, 'owl');
    pages.push(page);
  }
  await host.click('#assign-teams');
  await host.wait('document.querySelectorAll(".team-roster-card").length === 2', 'teams assigned');
  const [team, other] = (await room.snapshot()).teams;
  const replacement = team.members.find(id => id !== team.captainId);
  for (const [id, name] of [[team.captainId, 'Squad 0'], [other.captainId, 'Squad 1']]) {
    await pages[id].fill('#team-name', name);
    await pages[id].click('#team-profile-form button');
    await pages[id].contains('#team-info', name);
  }
  await host.click('#start-game');
  await host.click('#game .tile');
  await pages[replacement].click('#buzz');
  await host.contains('#who-answers', 'Squad 0');
  const before = (await room.snapshot()).question;
  assert.equal(before.answerSeconds, 15);
  await host.reload();
  await host.contains('#who-answers', 'Squad 0');
  assert.deepEqual((await room.snapshot()).question, before);
  await room.post('host', { action: 'change-captain', teamId: team.id, playerId: replacement, expectedCaptainId: team.captainId });
  await pages[replacement].contains('#team-info', 'Вы капитан');
  await host.reload();
  await host.contains('#who-answers', 'Squad 0');
  assert.deepEqual((await room.snapshot()).question, before);
  await host.click('#correct');
  await host.click('#commit');
  assert.deepEqual(await scores(host), [100, 0]);
});


test('real browser auction commits mixed results and preserves played cards across rounds', browserRequired, async t => {
  const setup = { setId: 'polnoch-complete', count: 2, prefer: false, background: null };
  const room = await launch(t, 'polnoch', undefined, root, setup);
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host);
  const anna = await newPage(room.player, true);
  const boris = await newPage(room.player, true);
  await joinFromPhone(anna, 'Anna', 'owl');
  await joinFromPhone(boris, 'Boris', 'dragon');
  await host.click('#start-game');
  await host.wait('Boolean(document.querySelector("#game .tile")?.getClientRects().length && !document.querySelector("#dialog").open)', 'first board');
  async function regular(card, player, name) {
    await host.click('[data-card="' + card + '"]');
    await player.click('#buzz');
    await host.contains('#who-answers', name);
    await host.click('#correct');
    await host.click('#commit');
  }
  await regular(0, anna, 'Anna');
  await regular(1, boris, 'Boris');
  assert.deepEqual(await scores(host), [100, 200]);
  await host.click('[data-card="4"]');
  await anna.fill('#bid', 100);
  await anna.click('#bid-form button');
  await anna.contains('#status', 'Ставка принята · 100');
  await boris.fill('#bid', 150);
  await boris.click('#bid-form button');
  await boris.contains('#status', 'Ставка принята · 150');
  await host.click('#open-bid-question');
  await host.contains('#who-answers', 'Boris');
  assert.equal(await anna.evaluate(anna.ready('#buzz')), false);
  await host.click('#incorrect');
  await host.contains('#who-answers', 'Anna');
  await host.click('#correct');
  await host.contains('.question-score-summary', '+100');
  await host.contains('.question-score-summary', '−150');
  assert.deepEqual(await scores(host), [100, 200]);
  await host.click('#commit');
  assert.deepEqual(await scores(host), [200, 50]);
  await host.contains('#scores .score-delta.negative', '−150');
  assert.equal(await host.evaluate('document.querySelector("[data-card=\\"4\\"]").disabled'), true);

  await host.click('[data-card="2"]');
  await boris.click('#buzz');
  await host.contains('#who-answers', 'Boris');
  await host.click('#incorrect');
  await host.click('#finish-after-miss');
  await anna.wait('!document.querySelector("#revealed-answer").hidden', 'answer after early finish');
  await host.click('#commit');
  assert.deepEqual(await scores(host), [200, 50]);
  await host.click('#undo');
  await host.wait(host.ready('[data-card="2"]'), 'undo acknowledged');
  assert.equal(await host.evaluate('document.querySelector("[data-card=\\"2\\"]").disabled'), false);
  assert.deepEqual(await scores(host), [200, 50]);

  await host.click('#next-round');
  await host.wait('!document.querySelector("#dialog").open && Boolean(document.querySelector("[data-card=\\"25\\"]"))', 'second round');
  assert.equal(await host.evaluate('Boolean(document.querySelector("#final"))'), false);
  await host.click('#prev-round');
  await host.wait('!document.querySelector("#dialog").open && Boolean(document.querySelector("[data-card=\\"4\\"]"))', 'first round again');
  assert.equal(await host.evaluate('document.querySelector("[data-card=\\"4\\"]").disabled'), true);
  assert.deepEqual(await scores(host), [200, 50]);
});

test('launcher accepts the published Mighty Santa set', { timeout: 10_000 }, async t => {
  const setup = { setId: 'mighty-russian-santa' };
  const { snapshot } = await launch(t, 'polnoch', undefined, root, setup);
  assert.deepEqual((await snapshot()).launchSetup, setup);
});

test('new launcher sends only a named set; no round count or random preference is required', { timeout: 10_000 }, async t => {
  const setup = { setId: 'kimr-santa' };
  const { snapshot } = await launch(t, 'polnoch', undefined, root, setup);
  assert.equal((await snapshot()).setName, 'Кимрский Санта');
  assert.deepEqual((await snapshot()).launchSetup, setup);
});

test('test launch allows an empty room while normal launch keeps the minimum', async t => {
  const normal = await launch(t);
  await normal.post('host', { action: 'start' }, 409);
  const sandbox = await launch(t, undefined, undefined, root, {
    setId: 'polnoch-complete', testMode: true, startFinal: true
  });
  assert.equal((await sandbox.snapshot()).launchSetup.startFinal, true);
  await sandbox.post('host', { action: 'start' });
  assert.equal((await sandbox.snapshot()).started, true);
});

test('empty test room previews questions and starts directly at the final in a real browser', browserRequired, async t => {
  const newPage = await openTestBrowser(t);
  for (const startFinal of [false, true]) {
    const room = await launch(t, undefined, undefined, root, { setId: 'polnoch-complete', testMode: true, startFinal });
    const host = await newPage(room.host);
    await host.click('#start-game');
    if (!startFinal) {
      await host.click('[data-card="0"]');
      await host.click('#reveal');
      await host.wait('!document.querySelector("#test-answer").hidden', 'preview reveal acknowledged');
      assert.equal(await host.evaluate('document.querySelector("#test-answer").hidden'), false);
      await host.click('#commit');
      await host.click('#final');
    }
    await host.wait('Boolean(document.querySelector("#test-answer"))', 'final preview');
    assert.deepEqual(await scores(host), []);
    await host.click('#reveal');
    await host.wait('!document.querySelector("#test-answer").hidden', 'final preview reveal acknowledged');
    assert.equal(await host.evaluate('document.querySelector("#test-answer").hidden'), false);
    await host.click('#commit');
    assert.equal((await room.snapshot()).question, null);
  }
});

test('Mighty final preview loads the set-specific image in a real browser', browserRequired, async t => {
 const sets=JSON.parse(await readFile(path.join(root,'games/polnoch/questions/sets.json'),'utf8'));
 const final=sets.sets.find(set=>set.id==='mighty-russian-santa').final;
 const cluePath='/question-bank/'+final.image.src;
 const answerPath='/question-bank/'+final.answerImage.src;
 assert.notEqual(cluePath,answerPath);
 const newPage=await openTestBrowser(t);
 const room=await launch(t,undefined,undefined,root,{setId:'mighty-russian-santa',testMode:true,startFinal:true});
 const host=await newPage(room.host);
 await host.click('#start-game');
 await host.wait('Boolean(document.querySelector("#test-answer"))','Mighty final preview');
 await host.wait('Boolean(document.querySelector(".clue-photo")?.naturalWidth)','Mighty final image loaded');
 assert.equal(await host.evaluate('new URL(document.querySelector(".clue-photo").currentSrc).pathname'),cluePath);
 assert.equal(await host.evaluate('Boolean(document.querySelector("#dialog[open] .host-answer-photo"))'),false);
 const before=await eventually(async()=>{
   const view=await room.snapshot();
   return view.question&&!view.question.closed&&view.display?.scene?.image?view.display.scene:null;
 },'public final clue');
 assert.equal(new URL(before.image.src,room.host).pathname,cluePath);
 assert.equal(before.answer,undefined);
 assert.equal(before.answerImage,undefined);
 await host.click('#reveal');
 await host.wait('!document.querySelector("#test-answer").hidden','Mighty preview reveal acknowledged');
 assert.match(await host.evaluate('document.querySelector("#test-answer").textContent'),/Душ/);
 await host.wait('Boolean(document.querySelector("#dialog[open] .host-answer-photo")?.naturalWidth)','Mighty final answer image loaded');
 assert.equal(await host.evaluate('new URL(document.querySelector("#dialog[open] .host-answer-photo").currentSrc).pathname'),answerPath);
 const after=await eventually(async()=>{
   const view=await room.snapshot();
   return view.question?.closed&&view.display?.scene?.answerImage?view.display.scene:null;
 },'public revealed final image');
 assert.equal(after.answer,final.answer);
 assert.equal(after.answerImage.src,answerPath);
 assert.equal(after.answerImage.alt,final.answerImage.alt);
});

test('keyed actions return the original receipt, reject changed payloads and explain a competing buzz', { timeout: 20_000 }, async t => {
  const room = await launch(t, 'demo');
  const roomId = (await room.snapshot()).roomId;
  const key = () => crypto.randomUUID().replaceAll('-', '');
  const send = (route, payload, requestId = key(), status = 200) =>
    room.post(route, { ...payload, roomId, requestId }, status);
  const host = (action, payload = {}, requestId, status) => send('host', { action, ...payload }, requestId, status);
  const joinKey = key();
  const one = await send('join', { name: 'One' }, joinKey);
  assert.equal((await send('join', { name: 'One' }, joinKey)).token, one.token);
  assert.equal((await send('join', { name: 'Impostor' }, joinKey, 409)).code, 'request-conflict');
  const two = await send('join', { name: 'Two' });
  for (const player of [one, two]) await send('ready', { token: player.token, ready: true });
  await host('start');
  await host('init-board', { setup: { setId: null, background: null, cardCount: 1, roundCount: 1 } });
  await host('question', { id: 'q', version: 0, eligible: [0, 1], context: {
    kind: 'regular', cardId: 0, cardKey: '0', label: 'Question', price: 100, miss: 0, deductOnMiss: true
  } });
  const firstKey = key(), secondKey = key();
  const race = await Promise.all([one, two].map(async (p, i) => {
    const response = await room.request('/api/buzz', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: p.token, id: 'q', roomId, requestId: i ? secondKey : firstKey })
    });
    return { status: response.status, body: await response.json() };
  }));
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  const winner = race.findIndex(r => r.status === 200);
  const loser = 1 - winner;
  assert.equal(race[loser].body.code, 'already-answering');
  assert.equal(race[loser].body.name, ['One', 'Two'][winner]);
  const initialAttempt = (await room.snapshot()).question;
  const judgeKey = key();
  await host('judge', { id: 'q', player: winner, correct: false }, judgeKey);
  const afterMiss = (await room.snapshot()).question;
  assert.deepEqual(afterMiss.tried, [winner]);
  const original = [one, two][winner];
  const originalKey = winner ? secondKey : firstKey;
  const replay = await send('buzz', { token: original.token, id: 'q' }, originalKey);
  assert.deepEqual(replay._view.question, afterMiss);
  assert.notEqual(initialAttempt.active, afterMiss.active);
  await host('judge', { id: 'q', player: winner, correct: false }, judgeKey);
  assert.equal((await host('judge', { id: 'q', player: winner, correct: true }, judgeKey, 409)).code, 'request-conflict');
  assert.deepEqual((await room.snapshot()).question, afterMiss);
  await send('buzz', { token: [one, two][loser].token, id: 'q' });
  await host('judge', { id: 'q', player: loser, correct: true });
  const settleKey = key();
  const result = await host('settle', { id: 'q', version: 0 }, settleKey);
  const duplicate = await host('settle', { id: 'q', version: 0 }, settleKey);
  assert.deepEqual(duplicate.board, result.board);
  assert.equal(result.board.game.history.length, 1);
  assert.deepEqual(result.board.game.scores, winner === 0 ? [0, 100] : [100, 0]);
  await host('question', { id: 'f', version: 1, eligible: [0, 1], auction: true, final: true,
    maxStakes: result.board.game.scores, context: {
      kind: 'final', cardId: null, cardKey: 'final', label: 'Final', price: 0, miss: 0, deductOnMiss: true
    }
  });
  const bidKey = key(), answerKey = key();
  const submitter = [one, two][loser], other = [one, two][winner];
  await send('bid', { token: submitter.token, id: 'f', stake: 100 }, bidKey);
  await send('bid', { token: submitter.token, id: 'f', stake: 100 }, bidKey);
  assert.equal((await send('bid', { token: submitter.token, id: 'f', stake: 0 }, bidKey, 409)).code, 'request-conflict');
  await send('bid', { token: other.token, id: 'f', stake: 0 });
  await host('auction-close', { id: 'f' });
  await send('final-answer', { token: submitter.token, id: 'f', answer: 'private answer' }, answerKey);
  await send('final-answer', { token: submitter.token, id: 'f', answer: 'private answer' }, answerKey);
  assert.equal((await send('final-answer', { token: submitter.token, id: 'f', answer: 'overwrite' }, answerKey, 409)).code, 'request-conflict');
  await send('final-answer', { token: other.token, id: 'f', answer: '' });
  assert.doesNotMatch(JSON.stringify(await room.snapshot()), /private answer|requestId|judgments/);
  await host('final-reveal', { id: 'f' });
  assert.deepEqual((await room.post('host', { action: 'final-review', id: 'f' })).entries[loser], { answer: 'private answer', stake: 100 });
  assert.equal((await room.post('buzz', { token: submitter.token, id: 'f', roomId: 'old-room', requestId: key() }, 409)).code, 'stale-request');
});

test('real browser retries lost accepted judgment, bid and final-answer receipts without repeating effects', { ...browserRequired, timeout: 90_000 }, async t => {
  const room = await launch(t, 'demo');
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host, false, true);
  const anna = await newPage(room.player, true);
  const boris = await newPage(room.player, true);
  await joinFromPhone(anna, 'Anna', 'owl');
  await joinFromPhone(boris, 'Boris', 'dragon');
  await host.click('#start-game');
  await host.click('#game .tile');
  await anna.click('#buzz');
  await host.contains('#who-answers', 'Anna');
  await host.setOffline(true);
  await host.contains('#question-network', 'Восстанавливаем связь');
  assert.equal(await host.evaluate('document.querySelector(".question-actions").inert'), true);
  await host.setOffline(false);
  await host.contains('#room-note', 'Партия восстановлена');
  await host.contains('#who-answers', 'Anna');

  async function loseReceipt(page, route, action) {
    await page.evaluate(`(() => {
      window.sentOperations = [];
      const nativeFetch = window.fetch.bind(window);
      window.fetch = async (url, options) => {
        const data = options?.body && JSON.parse(options.body);
        if (url !== ${JSON.stringify(route)} || !data ||
            (${JSON.stringify(action)} && data.action !== ${JSON.stringify(action)})) return nativeFetch(url, options);
        window.sentOperations.push(data.requestId);
        const response = await nativeFetch(url, options);
        if (window.sentOperations.length === 1) {
          await response.clone().text();
          await new Promise(resolve => { window.releaseLostReceipt = resolve; });
          throw new TypeError('simulated lost response');
        }
        return response;
      };
    })()`);
  }
  async function release(page) {
    await page.wait('typeof window.releaseLostReceipt === "function"', 'accepted request response withheld');
    await page.evaluate('window.releaseLostReceipt(); delete window.releaseLostReceipt');
    await page.wait('window.sentOperations.length === 2', 'same request retried');
    const keys = await page.evaluate('window.sentOperations');
    assert.match(keys[0], /^[a-f0-9]{32}$/);
    assert.equal(keys[0], keys[1]);
  }

  // A definitive refusal must remain visible in the active dialog after
  // recovery, and it must not be retried or apply a judgment.
  await host.evaluate(`(() => {
    const nativeFetch = window.fetch.bind(window);
    let rejected = false;
    window.fetch = (url, options) => {
      if (!rejected && url === '/api/host' && JSON.parse(options.body).action === 'judge') {
        rejected = true;
        return Promise.resolve({ ok: false, status: 409, json: async () => ({ code: 'not-available' }) });
      }
      return nativeFetch(url, options);
    };
  })()`);
  await host.click('#incorrect');
  await host.contains('#question-network', 'Действие уже недоступно');
  await host.wait(host.ready('#incorrect'), 'judgment restored after refusal');
  assert.deepEqual((await room.snapshot()).question.tried, []);

  await loseReceipt(host, '/api/host', 'judge');
  await host.click('#incorrect');
  await host.wait('typeof window.releaseLostReceipt === "function"', 'judge received');
  await host.contains('#question-network', 'Отправляем действие');
  assert.equal(await host.evaluate('document.querySelector("#finish-after-miss").disabled'), true);
  assert.deepEqual((await room.snapshot()).question.tried, [0]);
  await release(host);
  await boris.click('#buzz');
  await host.contains('#who-answers', 'Boris');
  await host.click('#correct');
  await host.click('#commit');
  assert.deepEqual(await scores(host), [0, 100]);
  await host.click('#final');

  await anna.click('#bid-form button');
  await boris.fill('#bid', 100);
  await loseReceipt(boris, '/api/bid', null);
  await boris.click('#bid-form button');
  await boris.contains('#connection', 'Отправляем ставку');
  assert.deepEqual((await room.snapshot()).question.auction.submitted, [true, true]);
  await release(boris);
  await boris.contains('#status', 'Ставка принята · 100');
  await host.click('#open-bid-question');
  await anna.click('#final-pass');
  await boris.fill('#final-answer', 'Secret retry answer');
  await loseReceipt(boris, '/api/final-answer', null);
  await boris.click('#final-answer-form button.primary');
  await boris.contains('#connection', 'Отправляем ответ');
  await release(boris);
  await boris.contains('#status', 'Ответ принят');
  assert.doesNotMatch(JSON.stringify(await room.snapshot()), /Secret retry answer|requestId/);
  await host.click('#reveal');
  await host.contains('#final-review', 'Secret retry answer');
  await host.click('#final-1-correct');
  await host.click('#commit');
  assert.deepEqual(await scores(host), [0, 200]);
});

test('real browser can recover a lost join receipt in team mode using the original operation key', { ...browserRequired, timeout: 45_000 }, async t => {
  const room = await launch(t, 'demo');
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host);
  const page = await newPage(room.player, true);
  await host.wait(host.ready('#game-mode'), 'game mode selector');
  await host.evaluate('document.querySelector("#game-mode").value = "teams"; document.querySelector("#game-mode").dispatchEvent(new Event("change"))');
  await eventually(async () => (await room.snapshot()).teamMode, 'team mode accepted');
  await page.fill('#nickname', 'Lost receipt');
  await page.evaluate(`(() => {
    const nativeFetch = window.fetch.bind(window);
    window.joinKeys = [];
    window.fetch = async (url, options) => {
      if (url !== '/api/join') return nativeFetch(url, options);
      window.joinKeys.push(JSON.parse(options.body).requestId);
      const response = await nativeFetch(url, options);
      if (window.joinKeys.length <= 2) {
        await response.clone().text();
        throw new TypeError('lost join receipt');
      }
      return response;
    };
  })()`);
  await page.click('#join button');
  await page.contains('#join button', 'Подтвердить подключение');
  assert.equal((await room.snapshot()).players.length, 1);
  assert.equal(await page.evaluate('document.querySelector("#nickname").disabled'), true);
  await page.click('#join button');
  await page.contains('#identity', 'Lost receipt');
  await page.wait(page.ready('#ready'), 'identity recovered');
  const keys = await page.evaluate('window.joinKeys');
  assert.deepEqual(keys, Array(3).fill(keys[0]));
  assert.equal((await room.snapshot()).players.length, 1);
});


test('preview controls wait for HTTP confirmation even when the SSE transition arrives first', { ...browserRequired, timeout: 45_000 }, async t => {
  const room = await launch(t, undefined, undefined, root, { setId: 'polnoch-complete', testMode: true, startFinal: true });
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host);
  await host.wait(host.ready('#start-game'), 'empty test start');
  await host.evaluate(`(() => {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = async (url, options) => {
      const action = url === '/api/host' && JSON.parse(options.body).action;
      const response = await nativeFetch(url, options);
      if (action === 'question' || action === 'preview-reveal') {
        await response.clone().text();
        await new Promise(resolve => { window.heldPreview = action; window.releasePreview = resolve; });
      }
      return response;
    };
  })()`);
  await host.click('#start-game');
  await host.wait('window.heldPreview === "question"', 'question accepted, response withheld');
  assert.ok((await room.snapshot()).question);
  assert.equal(await host.evaluate('document.querySelector("#reveal").disabled'), true);
  assert.equal(await host.evaluate('document.querySelector("#commit").disabled'), true);
  await host.evaluate('window.releasePreview()');
  await host.click('#reveal');
  await host.wait('window.heldPreview === "preview-reveal"', 'reveal accepted, response withheld');
  await host.wait('!document.querySelector("#test-answer").hidden', 'SSE revealed preview');
  assert.equal(await host.evaluate('document.querySelector("#commit").disabled'), true);
  await host.evaluate('window.releasePreview()');
  await host.click('#commit');
  assert.equal((await room.snapshot()).question, null);
});

test('lobby commands are disabled until first SSE state and throughout reconnect', { ...browserRequired, timeout: 45_000 }, async t => {
  const room = await launch(t, 'demo');
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host, false, true, true);
  await host.wait('document.querySelector("#game-mode") && typeof window.releaseFirstFrame === "function"', 'first snapshot withheld');
  assert.equal(await host.evaluate('document.querySelector("#game-mode").disabled'), true);
  assert.equal(await host.evaluate('document.querySelector("#configure-settings").disabled'), true);
  assert.equal(await host.evaluate('document.querySelector("#start-game").disabled'), true);
  await host.evaluate('window.releaseFirstFrame()');
  await host.wait(host.ready('#game-mode'), 'initial state applied');
  await host.evaluate('document.querySelector("#game-mode").value="teams"; document.querySelector("#game-mode").dispatchEvent(new Event("change"))');
  await eventually(async () => (await room.snapshot()).teamMode, 'team selection accepted');
  await host.wait(host.ready('#game-mode'), 'mode receipt confirmed');
  await host.setOffline(true);
  await host.contains('#room-note', 'Восстанавливаем связь');
  assert.equal(await host.evaluate('document.querySelector("#game-mode").disabled'), true);
  assert.equal(await host.evaluate('document.querySelector("#team-count").disabled'), true);
  await host.setOffline(false);
  await host.wait(host.ready('#game-mode'), 'lobby reconnected');
  assert.equal(await host.evaluate('document.querySelector("#game-mode").value'), 'teams');
});

test('board tiles cannot be silently clicked while a board transaction is pending', { ...browserRequired, timeout: 45_000 }, async t => {
  const room = await launch(t, 'demo');
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host);
  const anna = await newPage(room.player, true);
  const boris = await newPage(room.player, true);
  await joinFromPhone(anna, 'Anna', 'owl');
  await joinFromPhone(boris, 'Boris', 'dragon');
  await host.click('#start-game');
  await host.wait(host.ready('#game .tile'), 'board loaded');
  await host.evaluate(`(() => {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = async (url, options) => {
      const data = url === '/api/host' && JSON.parse(options.body);
      const response = await nativeFetch(url, options);
      if (data?.action === 'board-update' && data.operation === 'reset') {
        await response.clone().text();
        await new Promise(resolve => { window.releaseBoard = resolve; });
      }
      return response;
    };
  })()`);
  await host.click('#reset');
  await host.click('#action-confirm-accept');
  await host.wait('typeof window.releaseBoard === "function"', 'reset accepted, response withheld');
  assert.equal(await host.evaluate('document.querySelector("#game .tile").disabled'), true);
  assert.equal(await host.evaluate('document.querySelector("#reset").disabled'), true);
  assert.equal((await room.snapshot()).question, null);
  await host.evaluate('window.releaseBoard()');
  await host.click('#game .tile');
  await anna.click('#buzz');
  await host.contains('#who-answers', 'Anna');
  assert.equal((await room.snapshot()).question.active, 0);
});

test('host confirms abandonment without losing active attempts, final receipts or committed scores by accident', browserRequired, async t => {
  const room = await launch(t, 'demo');
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host);
  const anna = await newPage(room.player, true);
  const boris = await newPage(room.player, true);
  await joinFromPhone(anna, 'Anna', 'owl');
  await joinFromPhone(boris, 'Boris', 'dragon');
  const confirmOpen = 'document.querySelector("#action-confirmation").open';
  const dismiss = async () => {
    await host.click('#action-confirm-cancel');
    await host.wait('!' + confirmOpen, 'confirmation dismissed');
  };
  await host.click('#start-game');
  await host.click('#game .tile');
  await anna.click('#buzz');
  await host.contains('#who-answers', 'Anna');
  const attempt = (await room.snapshot()).question;
  await host.click('#leave-question');
  await host.wait(confirmOpen, 'question confirmation');
  assert.equal(await host.evaluate('document.activeElement.id'), 'action-confirm-cancel');
  await host.evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyY", bubbles: true }))');
  assert.deepEqual((await room.snapshot()).question, attempt);
  await dismiss();
  assert.deepEqual((await room.snapshot()).question, attempt);
  await host.click('#leave-question');
  await host.click('#action-confirm-accept');
  await host.wait(host.ready('#game .tile'), 'question cleared only after assent');
  assert.equal((await room.snapshot()).question, null);
  assert.deepEqual(await scores(host), [0, 0]);
  await host.click('#game .tile');
  await anna.click('#buzz');
  await host.contains('#who-answers', 'Anna');
  await host.click('#correct');
  await host.click('#commit');
  assert.deepEqual(await scores(host), [100, 0]);
  await host.click('#final');
  await anna.fill('#bid', 100);
  await anna.click('#bid-form button');
  await anna.contains('#status', 'Ставка принята');
  const bidding = (await room.snapshot()).question;
  await host.click('#close');
  await host.contains('#action-confirm-title', 'финал');
  await dismiss();
  assert.deepEqual((await room.snapshot()).question, bidding);
  assert.equal(await host.evaluate(host.ready('#open-bid-question')), false);
  await boris.click('#bid-form button');
  await host.click('#open-bid-question');
  await anna.fill('#final-answer', 'Private response');
  await anna.click('#final-answer-form button.primary');
  await anna.contains('#status', 'Ответ принят');
  const written = (await room.snapshot()).question;
  await host.evaluate('document.querySelector("#dialog").dispatchEvent(new Event("cancel", { cancelable: true }))');
  await host.wait(confirmOpen, 'Escape opens final confirmation');
  await host.evaluate('document.querySelector("#action-confirmation").dispatchEvent(new Event("cancel", { cancelable: true }))');
  await host.wait('!' + confirmOpen, 'Escape dismisses confirmation');
  assert.deepEqual((await room.snapshot()).question, written);
  assert.doesNotMatch(JSON.stringify(await room.snapshot()), /Private response/);
  await boris.click('#final-pass');
  await host.click('#reveal');
  await host.contains('#final-review', 'Private response');
  await host.click('#final-0-correct');
  await host.wait('document.querySelector("#final-row-0").dataset.verdict === "correct"', 'judgment accepted');
  await host.click('#cancel-final');
  await dismiss();
  assert.equal(await host.evaluate('document.querySelector("#final-row-0").dataset.verdict'), 'correct');
  assert.deepEqual(await scores(host), [100, 0]);
  await host.click('#cancel-final');
  await host.click('#action-confirm-accept');
  await host.wait(host.ready('#final'), 'final abandoned after assent');
  assert.equal((await room.snapshot()).question, null);
  assert.deepEqual(await scores(host), [100, 0]);
  assert.equal(await host.evaluate('document.querySelector("#game .tile").disabled'), true);
});

test('launch configuration is locked before and after start, and closing a recovered preview requires consent', browserRequired, async t => {
  const room = await launch(t, 'polnoch', undefined, root, { setId: 'mighty-russian-santa', testMode: true, startFinal: true });
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host);
  await host.wait(host.ready('#start-game'), 'launcher lobby');
  assert.equal(await host.evaluate('document.querySelector("#configure-game").disabled'), true);
  await host.click('#start-game');
  await host.wait(host.ready('#reveal'), 'preview started');
  const current = (await room.snapshot()).question;
  await host.reload();
  await host.wait(host.ready('#reveal'), 'preview restored');
  assert.equal(await host.evaluate('document.querySelector("#configure-game").disabled'), true);
  await host.evaluate('document.querySelector("#configure-game").onclick()');
  assert.equal(await host.evaluate('Boolean(document.querySelector("#question-set"))'), false);
  assert.deepEqual((await room.snapshot()).question, current);
  await host.click('#close');
  await host.click('#action-confirm-cancel');
  assert.deepEqual((await room.snapshot()).question, current);
  await host.click('#close');
  await host.click('#action-confirm-accept');
  await host.wait(host.ready('#final'), 'cancelled preview returned to board');
  assert.equal((await room.snapshot()).question, null);
});

test('lobby removal revokes identity and cached join receipts, requires current host consent, and never reuses IDs', { timeout: 20_000 }, async t => {
  const room = await launch(t, 'demo');
  const roomId = (await room.snapshot()).roomId;
  const key = () => crypto.randomUUID().replaceAll('-', '');
  const send = (route, payload, requestId = key(), status = 200) => room.post(route, { ...payload, roomId, requestId }, status);
  const one = await send('join', { name: 'One' });
  const joinKey = key();
  const removed = await send('join', { name: 'Remove me' }, joinKey);
  const three = await send('join', { name: 'Three' });
  const before = await room.snapshot();
  await send('ready', { token: one.token, ready: true });
  const denied = await send('host', { action: 'remove-player', playerId: removed.id, expectedLobbyVersion: before.lobbyVersion }, key(), 409);
  assert.equal(denied.code, 'lobby-changed');
  const current = await room.snapshot();
  const unauthorized = await room.request('/api/host', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'remove-player', playerId: removed.id, expectedLobbyVersion: current.lobbyVersion }) });
  assert.equal(unauthorized.status, 403);
  await unauthorized.text();
  const removeKey = key();
  const payload = { action: 'remove-player', playerId: removed.id, expectedLobbyVersion: current.lobbyVersion };
  await send('host', payload, removeKey);
  await send('host', payload, removeKey); // exact receipt retry cannot remove a second profile
  const after = await room.snapshot();
  assert.deepEqual(after.players.map(p => [p.id, p.name, p.ready]), [[one.id, 'One', true], [three.id, 'Three', false]]);
  assert.equal((await send('join', { name: 'Remove me' }, joinKey, 409)).code, 'participant-removed');
  await send('ready', { token: removed.token, ready: true }, key(), 409);
  const replacement = await send('join', { name: 'Remove me' });
  assert.ok(replacement.id > three.id);
  assert.notEqual(replacement.token, removed.token);
  assert.equal((await send('reconnect', { token: removed.token, name: 'Remove me' }, key(), 409)).code, 'participant-removed');
  await send('host', { action: 'remove-player', playerId: removed.id, expectedLobbyVersion: (await room.snapshot()).lobbyVersion }, key(), 409);
  await send('ready', { token: three.token, ready: true });
  await send('ready', { token: replacement.token, ready: true });
  await send('host', { action: 'start', expectedLobbyVersion: (await room.snapshot()).lobbyVersion });
  await send('host', { action: 'remove-player', playerId: three.id, expectedLobbyVersion: (await room.snapshot()).lobbyVersion }, key(), 409);
  assert.deepEqual((await room.snapshot()).players.map(p => p.id), [one.id, three.id, replacement.id]);
});

test('host removes an unready phone in the lobby; remaining sparse player IDs earn and settle the correct score', browserRequired, async t => {
  const room = await launch(t, 'demo');
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host);
  const first = await newPage(room.player, true);
  const removed = await newPage(room.player, true);
  const third = await newPage(room.player, true);
  await host.contains('#lobby-start-reason', 'подключить ещё');
  await joinFromPhone(first, 'First', 'owl');
  await removed.fill('#nickname', 'Not ready');
  await removed.click('#join button');
  await removed.contains('#identity', 'Not ready');
  await joinFromPhone(third, 'Third', 'dragon');
  await host.contains('#lobby-start-reason', 'Ждём готовности');
  assert.equal(await host.evaluate(host.ready('#start-game')), false);
  await host.click('[data-remove-player="1"]');
  await host.click('#action-confirm-cancel');
  assert.equal((await room.snapshot()).players.length, 3);
  await host.click('[data-remove-player="1"]');
  await host.contains('#action-confirm-description', 'Остальные игроки');
  await host.click('#action-confirm-accept');
  await removed.contains('#connection', 'Ведущий удалил вас');
  await removed.wait(removed.ready('#join button'), 'removed phone can explicitly rejoin while registration open');
  assert.equal(await removed.evaluate('localStorage.getItem("polnoch-player")'), null);
  assert.deepEqual((await room.snapshot()).players.map(p => p.id), [0, 2]);
  await host.contains('#lobby-start-reason', 'Все готовы');
  await host.click('#start-game');
  await host.click('#game .tile');
  await third.click('#buzz');
  await host.contains('#who-answers', 'Third');
  assert.equal((await room.snapshot()).question.active, 1, 'game index is not the immutable player ID');
  await host.click('#correct');
  await host.click('#commit');
  assert.deepEqual(await scores(host), [0, 100]);
  await third.contains('#personal-score', '100');
  await host.click('#final');
  await first.click('#bid-form button');
  await third.fill('#bid', 100);
  await third.click('#bid-form button');
  await host.click('#open-bid-question');
  await first.click('#final-pass');
  await third.fill('#final-answer', 'Third private response');
  await third.click('#final-answer-form button.primary');
  await third.contains('#status', 'Ответ принят');
  assert.doesNotMatch(JSON.stringify(await room.snapshot()), /Third private response/);
  await host.click('#reveal');
  await host.contains('#final-row-1', 'Third private response');
  await host.click('#final-1-correct');
  await host.click('#commit');
  await host.contains('.stage-results li:first-child', 'Third');
  assert.deepEqual(await scores(host), [0, 200]);
});

test('ten-player team lobby supports reopening, reallocating and removing a captain without losing participant identities', { ...browserRequired, timeout: 90_000 }, async t => {
  const room = await launch(t, 'demo');
  const newPage = await openTestBrowser(t);
  const host = await newPage(room.host);
  const people = new Map();
  for (let i = 0; i < 11; i++) {
    const person = await room.post('join', { name: 'Player ' + i });
    people.set(person.id, person);
    if (i !== 4) await room.post('ready', { token: person.token, ready: true });
  }
  await host.wait(host.ready('#game-mode'), 'lobby mode ready');
  await host.evaluate('document.querySelector("#game-mode").value = "teams"; document.querySelector("#game-mode").dispatchEvent(new Event("change"))');
  await host.wait(host.ready('#team-count'), 'team count ready');
  await host.evaluate('document.querySelector("#team-count").value="3"; document.querySelector("#team-count").dispatchEvent(new Event("change"))');
  await eventually(async () => (await room.snapshot()).teamCount === 3, 'three teams selected');
  await host.wait(host.ready('[data-remove-player="4"]'), 'unready participant removal ready');
  await host.click('[data-remove-player="4"]');
  await host.click('#action-confirm-accept');
  await host.click('#assign-teams');
  await host.contains('#join-mode', 'Только возврат');
  let roster = await room.snapshot();
  assert.equal(roster.players.length, 10);
  assert.deepEqual(roster.teams.map(team => team.members.length).sort(), [3, 3, 4]);
  assert.equal(roster.players.some(p => p.id === 4), false);
  assert.equal(await host.evaluate(host.ready('#start-game')), false);
  await host.contains('#lobby-start-reason', 'оформления команд');
  const firstTeam = roster.teams[0];
  const captain = people.get(firstTeam.captainId);
  await room.post('team-profile', { token: captain.token, name: 'Named team', avatarId: 'owl', assignmentVersion: roster.assignmentVersion });
  await host.contains('#team-roster', 'Named team');
  await host.click('#assign-teams');
  await host.click('#action-confirm-cancel');
  assert.equal((await room.snapshot()).teams[0].name, 'Named team');
  await host.click('#assign-teams');
  await host.click('#action-confirm-accept');
  await eventually(async () => (await room.snapshot()).assignmentVersion > roster.assignmentVersion, 'reallocated');
  const reallocated = await room.snapshot();
  assert.ok(reallocated.teams.every(team => !team.configured));
  await room.post('team-profile', { token: captain.token, name: 'Stale name', avatarId: 'owl', assignmentVersion: roster.assignmentVersion }, 409);
  await host.wait(host.ready('#team-count'), 'assigned team count editable');
  await host.evaluate('document.querySelector("#team-count").value="4"; document.querySelector("#team-count").dispatchEvent(new Event("change"))');
  await host.contains('#action-confirm-description', 'будут сброшены');
  await host.click('#action-confirm-cancel');
  assert.equal((await room.snapshot()).teamCount, 3);
  assert.equal((await room.snapshot()).assignmentVersion, reallocated.assignmentVersion);
  // A captain can go missing after assignment. Removal opens registration and
  // invalidates only assignments, not the other participants or their readiness.
  const lost = reallocated.teams[0].captainId;
  await host.click('[data-remove-player="' + lost + '"]');
  await host.contains('#action-confirm-description', 'всех команд');
  await host.click('#action-confirm-accept');
  await host.contains('#join-mode', 'отсканируйте');
  const open = await room.snapshot();
  assert.equal(open.teams.length, 0);
  assert.equal(open.players.length, 9);
  assert.ok(open.players.every(p => p.ready));
  const newcomer = await room.post('join', { name: 'Replacement' });
  people.set(newcomer.id, newcomer);
  assert.ok(newcomer.id > 10);
  await room.post('ready', { token: newcomer.token, ready: true });
  await host.wait(host.ready('#team-count'), 'count unlocked');
  await host.evaluate('document.querySelector("#team-count").value="5"; document.querySelector("#team-count").dispatchEvent(new Event("change"))');
  await eventually(async () => (await room.snapshot()).teamCount === 5, 'five teams selected');
  await host.click('#assign-teams');
  await host.wait('document.querySelectorAll(".team-roster-card").length === 5', 'five teams shown');
  roster = await room.snapshot();
  assert.deepEqual(roster.teams.map(team => team.members.length), [2, 2, 2, 2, 2]);
  assert.deepEqual(roster.teams.flatMap(team => team.members).sort((a, b) => a - b), roster.players.map(p => p.id));
  await host.click('#reset-teams');
  await host.click('#action-confirm-cancel');
  assert.equal((await room.snapshot()).teams.length, 5);
  await host.click('#reset-teams');
  await host.click('#action-confirm-accept');
  await host.contains('#join-mode', 'отсканируйте');
  assert.equal((await room.snapshot()).teams.length, 0);
  await host.click('#assign-teams');
  await host.wait('document.querySelectorAll(".team-roster-card").length === 5', 'teams ready for count change');
  await host.evaluate('document.querySelector("#team-count").value="4"; document.querySelector("#team-count").dispatchEvent(new Event("change"))');
  await host.click('#action-confirm-accept');
  await host.contains('#join-mode', 'отсканируйте');
  assert.equal((await room.snapshot()).teamCount, 4);
  assert.equal((await room.snapshot()).teams.length, 0);
  await host.wait(host.ready('#team-count'), 'new team count editable');
  await host.evaluate('document.querySelector("#team-count").value="5"; document.querySelector("#team-count").dispatchEvent(new Event("change"))');
  await eventually(async () => (await room.snapshot()).teamCount === 5, 'five teams restored');
  // Reassign, replace a captain before start and finish configuration.
  await host.click('#assign-teams');
  await host.wait('document.querySelectorAll(".team-roster-card").length === 5', 'reassigned');
  roster = await room.snapshot();
  const team = roster.teams.find(t => t.members.includes(newcomer.id));
  const replacement = team.members.find(id => id !== team.captainId);
  await host.click('#players');
  await host.evaluate('document.querySelector("#captain-team-select").value=' + JSON.stringify(String(team.id)) + '; document.querySelector("#captain-team-select").dispatchEvent(new Event("change"))');
  await host.evaluate('document.querySelector("#captain-player-select").value=' + JSON.stringify(String(replacement)) + '; document.querySelector("#captain-player-select").dispatchEvent(new Event("change"))');
  await host.click('#captain-confirm');
  await eventually(async () => (await room.snapshot()).teams[team.id].captainId === replacement, 'captain replaced');
  roster = await room.snapshot();
  const captainPhone = await newPage(room.player, true);
  await captainPhone.evaluate('localStorage.setItem("polnoch-player", ' + JSON.stringify(JSON.stringify(people.get(replacement))) + ')');
  await captainPhone.reload();
  await captainPhone.contains('#team-info', 'Вы капитан');
  await captainPhone.fill('#team-name', 'Replacement captain team');
  await captainPhone.click('#team-profile-form button');
  for (const other of roster.teams.filter(t => t.id !== team.id)) {
    await room.post('team-profile', { token: people.get(other.captainId).token, name: 'Team ' + other.id, avatarId: 'owl', assignmentVersion: roster.assignmentVersion });
  }
  await host.wait(host.ready('#start-game'), 'all teams configured');
  await host.click('#start-game');
  await host.wait(host.ready('#game .tile'), 'team game launched');
  assert.equal((await room.snapshot()).players.length, 10);
  assert.equal((await room.snapshot()).started, true);
});

for (const teamMode of [false, true]) {
  test('real browser Cat in a Bag: cancel, exclusive recipient and reload (' + (teamMode ? 'teams' : 'individual') + ')', browserRequired, async t => {
    const room = await launch(t, 'polnoch', undefined, root, {setId:'kimr-santa'});
    if (teamMode) await room.post('host', {action:'team-mode',enabled:true,count:2});
    const newPage = await openTestBrowser(t), host = await newPage(room.host);
    const pages = [];
    for (const name of ['Anna','Boris']) {
      const page = await newPage(room.player,true);
      await joinFromPhone(page,name,'owl');
      pages.push(page);
    }
    let phones = pages, recipientName = 'Boris';
    if (teamMode) {
      await host.click('#assign-teams');
      await host.wait('document.querySelectorAll(".team-roster-card").length === 2','team roster');
      const {teams} = await room.snapshot();
      phones = teams.map(team=>pages[team.captainId]);
      for (const team of teams) {
        await phones[team.id].fill('#team-name','Squad '+team.id);
        await phones[team.id].click('#team-profile-form button');
        await phones[team.id].contains('#team-info','Squad '+team.id);
      }
      recipientName = 'Squad 1';
    }
    await host.click('#start-game');
    await host.wait('Boolean(document.querySelector("[data-card=\\"7\\"]")?.getClientRects().length && !document.querySelector("#dialog").open)','board');
    await host.click('[data-card="7"]');
    await host.contains('#dialog','Кто открыл плитку?');
    await host.click('#close');
    assert.equal((await room.snapshot()).question,null);
    await host.click('[data-card="7"]');
    await host.click('[data-player="0"]');
    await phones[1].wait(phones[1].ready('#buzz'),'recipient buzzer');
    assert.deepEqual((await room.snapshot()).question.eligible,[1]);
    assert.equal(await phones[0].evaluate(phones[0].ready('#buzz')),false);
    await phones[1].click('#buzz');
    if (teamMode) await phones[1].click('#team-responder-form button');
    await host.contains('#who-answers',recipientName);
    await host.reload();
    await host.contains('#who-answers',recipientName);
    await host.click('#correct');
    await host.click('#commit');
    assert.deepEqual(await scores(host),[0,300]);
    assert.equal(await host.evaluate('document.querySelector("[data-card=\\"7\\"]").disabled'),true);
  });
}

test('real browser completes every tile in two rounds and settles the final with real HTTP actions', {...browserRequired,timeout:180_000}, async t => {
  const setId='mighty-russian-santa',room=await launch(t,'polnoch',undefined,root,{setId});
  const pack=compileFunction((await readFile(path.join(root,'games/polnoch/content.js'),'utf8'))+'\nreturn gameContent;')();
  const bank=JSON.parse(await readFile(path.join(root,'question-bank/bank.json'),'utf8'));
  const sets=JSON.parse(await readFile(path.join(root,'games/polnoch/questions/sets.json'),'utf8'));
  const {buildCatalog}=require('../core/room-state.cjs');
  const catalog=buildCatalog(pack,bank,sets,setId);
  assert.equal(catalog.cards.length,50);
  const players=[];
  for(const name of ['Anna','Boris']){
    const player=await room.post('join',{name});players.push(player);
    await room.post('ready',{token:player.token,ready:true});
  }
  const newPage=await openTestBrowser(t),host=await newPage(room.host);
  await host.click('#start-game');
  await host.wait('Boolean(document.querySelector("#game .tile")?.getClientRects().length && !document.querySelector("#dialog").open)','board');
  const expected=[0,0];
  let chooser=null;
  for (const [id,card] of catalog.cards.entries()) {
    if(id===25){
      await host.click('#next-round');
      await host.wait('!document.querySelector("#dialog").open && Boolean(document.querySelector(\'[data-card="25"]\'))','second round');
      assert.deepEqual(await scores(host),expected);
    }
    await host.click('[data-card="'+id+'"]');
    if (card.special==='cat' && chooser===null) await host.click('[data-player="0"]');
    const question=await eventually(async()=> (await room.snapshot()).question,'opened card '+id);
    if (card.special==='auction') {
      for (const player of players) await room.post('bid',{token:player.token,id:question.id,stake:0});
      // Wait for the host's authoritative SSE snapshot, not just the HTTP bid replies.
      // An early click deliberately prompts to close collection with missing bids.
      await host.wait('document.querySelector("#bid-progress")?.textContent === "Ставки: 2 из 2"', 'all auction bids confirmed on card '+id);
      await host.click('#open-bid-question');
    } else {
      const recipient=card.special==='cat' ? (chooser===0 || chooser===null ? 1 : 0) : id%2;
      assert.ok(question.eligible.includes(recipient));
      await room.post('buzz',{id:question.id,token:players[recipient].token});
      await host.click('#correct');
      expected[recipient]+=(id%5+1)*100;
      chooser=recipient;
    }
    await host.click('#commit');
    assert.deepEqual(await scores(host),expected);
    assert.equal(await host.evaluate('document.querySelector(\'[data-card="'+id+'"]\').disabled'),true);
    if(id===24) assert.equal(await host.evaluate('Boolean(document.querySelector("#final"))'),false);
  }
  await host.click('#final');
  const question=await eventually(async()=> (await room.snapshot()).question,'final stakes');
  for(const player of players) await room.post('bid',{token:player.token,id:question.id,stake:0});
  await host.click('#open-bid-question');
  await eventually(async()=>!(await room.snapshot()).question.bidding,'final answer phase');
  for(const player of players) await room.post('final-answer',{token:player.token,id:question.id,answer:''});
  await host.click('#reveal');
  await host.click('#commit');
  const recovered=await room.post('host',{action:'recover'});
  assert.equal(recovered.board.game.final,true);
  assert.equal(new Set(recovered.board.game.played).size,50);
  assert.deepEqual(recovered.board.game.scores,expected);
});

// The launcher uses stable catalog IDs; an empty list disables all background audio.
test('launcher passes selected background tracks through the room snapshot', { timeout: 15000 }, async t => {
  for (const musicTracks of [['midnight-velvet','fireside-waltz'],[]]) {
    const setup = {setId:'kimr-santa',musicTracks};
    const {snapshot}=await launch(t,'polnoch',undefined,root,setup);
    assert.deepEqual((await snapshot()).launchSetup,setup);
  }
});
test('launcher rejects unknown tracks, cue IDs and duplicate selections', { timeout: 15000 }, async t => {
  for (const musicTracks of [['unknown'],['opening'],['midnight-velvet','midnight-velvet'],['cat-jazz'],['quiz']]) {
    await assert.rejects(launch(t,'polnoch',undefined,root,{setId:'kimr-santa',musicTracks}),/Server exited before startup/);
  }
});

test('manual timers allow immediate skip, late nomination and host judgement without a nomination', async t => {
  const { post, snapshot, host, tokens, teams } = await startTeamRoom(t, { manualTimers: true });
  const eligible = [0, 1];
  await host('question', { id: 'skip', eligible });
  await host('skip', { id: 'skip' });
  const id = 'manual';
  await host('question', { id, eligible });
  const token = tokens[teams[0].captainId];
  await post('buzz', { id, token });
  const view = await snapshot();
  assert.ok(view.question.answerDeadline <= view.now);
  assert.equal(view.question.responderId, null);
  await post('team-responder', { id, token, playerId: teams[0].captainId, round: 1 });
  await host('judge', { id, player: 0, correct: false });
  await post('buzz', { id, token: tokens[teams[1].captainId] });
  await host('judge', { id, player: 1, correct: true });
  assert.equal((await snapshot()).question.closed, true);
});

test('answer-only art in the question directory is private until reveal', async t => {
  const { request, post, hostHeaders } = await launch(t, 'polnoch');
  const sets = JSON.parse(await readFile(path.join(root, 'games/polnoch/questions/sets.json'), 'utf8'));
  const { final } = sets.sets.find(set => set.id === 'mighty-russian-santa');
  const src = '/question-bank/' + final.answerImage.src;
  assert.equal((await request(src)).status, 404);
  assert.equal((await request(src, { headers: hostHeaders })).status, 200);
  await post('host', { action: 'publish', view: { scene: {
    question: final.question, answer: final.answer, answerRevealed: true, answerImage: { src }
  } } });
  assert.equal((await request(src)).status, 200);
});
