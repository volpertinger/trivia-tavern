'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');
const { browser, openTestBrowser } = require('./browser-helper.cjs');

const required = { skip: !browser && !process.env.CI && 'Chromium is needed for browser safety tests', timeout: 75_000 };
const offlineUrl = pack => pathToFileURL(path.join(__dirname, '..', 'games', pack, 'index.html')).href;
const confirmOpen = 'document.querySelector("#action-confirmation").open';
const questionOpen = 'document.querySelector("#dialog").open';
const scores = page => page.evaluate('Array.from(document.querySelectorAll("#scores output"), value => Number(value.textContent))');
async function cancelConfirmation(page) {
  await page.click('#action-confirm-cancel');
  await page.wait('!' + confirmOpen, 'confirmation closed');
}

test('offline question, final and reset require deliberate confirmation; dismissing preserves inputs and judgments', required, async t => {
  const newPage = await openTestBrowser(t);
  const host = await newPage(offlineUrl('demo'));
  await host.click('#game .tile');
  await host.click('[data-respond="0"]');
  await host.click('#leave-question');
  await host.wait(confirmOpen, 'question confirmation');
  assert.equal(await host.evaluate('document.activeElement.id'), 'action-confirm-cancel');
  assert.equal(await host.evaluate('!window.dispatchEvent(new Event("beforeunload", { cancelable: true }))'), true);
  await host.pressEscape();
  await host.wait('!' + confirmOpen, 'Escape dismisses confirmation');
  assert.equal(await host.evaluate(questionOpen), true);
  assert.equal(await host.evaluate(host.ready('#correct')), true);
  await host.click('#correct');
  await host.pressEscape();
  await host.wait(confirmOpen, 'Escape protects revealed question');
  await cancelConfirmation(host);
  await host.click('#commit');
  assert.deepEqual(await scores(host), [100, 0]);
  assert.equal(await host.evaluate('window.dispatchEvent(new Event("beforeunload", { cancelable: true }))'), true);

  await host.click('#final');
  await host.contains('#dialog', 'Можно поставить 0 и ответить');
  await host.fill('input[name="stake-0"]', 100);
  await host.click('#close');
  await host.contains('#action-confirm-title', 'финал');
  await cancelConfirmation(host);
  assert.equal(await host.evaluate('document.querySelector("input[name=stake-0]").value'), '100');
  await host.click('button[form="offline-stakes"]');
  await host.click('#reveal');
  await host.click('#final-0-correct');
  assert.equal(await host.evaluate('document.querySelector("#commit").disabled'), true);
  await host.click('#final-1-pass');
  assert.equal(await host.evaluate('document.querySelector("#commit").disabled'), false);
  await host.click('#cancel-final');
  await cancelConfirmation(host);
  assert.equal(await host.evaluate('document.querySelector("#final-row-0").dataset.verdict'), 'correct');
  await host.click('#cancel-final');
  await host.click('#action-confirm-accept');
  await host.wait('!' + questionOpen, 'final cancelled by consent');
  assert.deepEqual(await scores(host), [100, 0]);
  await host.click('#reset');
  await cancelConfirmation(host);
  assert.deepEqual(await scores(host), [100, 0]);
  await host.click('#reset');
  await host.click('#action-confirm-accept');
  await host.wait('!' + questionOpen, 'reset intro finished');
  assert.deepEqual(await scores(host), [0, 0]);
  assert.equal(await host.evaluate(host.ready('#game .tile')), true);
});

test('offline auction charges the first bidder and awards the next bidder their own stake', required, async t => {
  const newPage = await openTestBrowser(t);
  const host = await newPage(offlineUrl('polnoch'));
  await host.click('#apply-setup');
  for (const id of [0, 1]) {
    await host.click('[data-card="' + id + '"]');
    await host.click('[data-respond="' + id + '"]');
    await host.click('#correct');
    await host.click('#commit');
  }
  assert.deepEqual(await scores(host), [100, 200]);
  await host.click('[data-card="4"]');
  await host.contains('#dialog', 'Ставка 0 пропускает аукцион');
  await host.fill('[name="stake-0"]', 70);
  await host.fill('[name="stake-1"]', 150);
  await host.click('button[form="offline-stakes"]');
  await host.click('#incorrect');
  await host.click('#correct');
  await host.click('#commit');
  assert.deepEqual(await scores(host), [170, 50]);
});

test('offline setup saves the same set and background without resetting scores; changing set or roster needs consent', required, async t => {
  const newPage = await openTestBrowser(t);
  const host = await newPage(offlineUrl('polnoch'));
  await host.contains('#apply-setup', 'Сохранить настройки');
  await host.click('#apply-setup');
  await host.click('[data-card="0"]');
  await host.click('[data-respond="0"]');
  await host.click('#correct');
  await host.click('#commit');
  assert.deepEqual(await scores(host), [100, 0]);
  await host.click('#configure-game');
  await host.evaluate('document.querySelector("#round-background").value = "magic"');
  await host.click('#apply-setup');
  assert.equal(await host.evaluate(confirmOpen), false);
  assert.deepEqual(await scores(host), [100, 0]);
  assert.equal(await host.evaluate('document.querySelector("[data-card=\\"0\\"]").disabled'), true);
  await host.click('#players');
  await host.fill('input[name="count"]', 3);
  await host.click('#player-setup button.primary');
  await host.wait(confirmOpen, 'roster confirmation');
  await cancelConfirmation(host);
  assert.deepEqual(await scores(host), [100, 0]);
  await host.click('#close');
  await host.click('#configure-game');
  await host.evaluate('document.querySelector("#question-set").value = "mighty-russian-santa"');
  await host.click('#apply-setup');
  await host.wait(confirmOpen, 'new set confirmation');
  await cancelConfirmation(host);
  assert.deepEqual(await scores(host), [100, 0]);
  await host.click('#apply-setup');
  await host.click('#action-confirm-accept');
  await host.wait('!' + questionOpen, 'new set applied');
  assert.deepEqual(await scores(host), [0, 0]);
  assert.equal(await host.evaluate(host.ready('[data-card="0"]')), true);
});

test('offline Cat in a Bag uses the same eligible recipient and 300-point award as the room', required, async t => {
  const newPage = await openTestBrowser(t), host = await newPage(offlineUrl('polnoch'));
  await host.wait(host.ready('#question-set'),'set selector');
  await host.evaluate('document.querySelector("#question-set").value = "kimr-santa"; document.querySelector("#question-set").dispatchEvent(new Event("change"))');
  await host.click('#apply-setup');
  await host.click('[data-card="7"]');
  await host.contains('#dialog','Кто открыл плитку?');
  await host.click('#close');
  await host.click('[data-card="7"]');
  await host.click('[data-player="0"]');
  assert.equal(await host.evaluate('Boolean(document.querySelector(\'[data-respond="0"]\'))'),false);
  await host.click('[data-respond="1"]');
  await host.click('#correct');
  await host.click('#commit');
  assert.deepEqual(await scores(host),[0,300]);
  await host.reload();
  await host.wait('Boolean(document.querySelector(\'[data-card="7"]\')?.disabled)','played card persisted');
  assert.deepEqual(await scores(host),[0,300]);
  await host.click('#undo');
  await host.click('[data-card="7"]');
  await host.click('[data-player="1"]');
  await host.click('[data-respond="0"]');
  await host.click('#incorrect');
  await host.click('#commit');
  assert.deepEqual(await scores(host), [0, 0]);
  assert.equal(await host.evaluate(`document.querySelector('[data-card="7"]').disabled`), true);
});
