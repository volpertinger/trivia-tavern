'use strict';

// CDP collects executed ranges from real Chromium pages, independent of Node coverage.
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const destination = process.env.TRIVIA_BROWSER_COVERAGE_DIR;
async function start(page) {
  if (!destination) return;
  await page.call('Profiler.enable');
  await page.call('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
}
async function flush(page) {
  if (!destination) return;
  const { result } = await page.call('Profiler.takePreciseCoverage');
  const scripts = result.filter(item => /\/(?:core|studio)\/[^?#]+\.js(?:[?#]|$)/.test(item.url) && !item.url.endsWith('/qrcode.js'));
  mkdirSync(destination, { recursive: true });
  writeFileSync(join(destination, randomUUID() + '.json'), JSON.stringify(scripts));
}
module.exports = { start, flush };
