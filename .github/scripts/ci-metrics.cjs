'use strict';

const assert = require('node:assert/strict');
const { appendFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { summarize } = require('./browser-coverage.cjs');

function badge(label, value, color) {
  const labelWidth = 12 + label.length * 7;
  const valueWidth = 12 + value.length * 7;
  const width = labelWidth + valueWidth;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img">
  <title>${label}: ${value}</title>
  <rect width="${width}" height="20" fill="#404650"/>
  <rect x="${labelWidth}" width="${valueWidth}" height="20" fill="${color}"/>
  <g fill="#fff" font-family="Verdana, sans-serif" font-size="11" text-anchor="middle">
    <text x="${labelWidth / 2}" y="14">${label}</text>
    <text x="${labelWidth + valueWidth / 2}" y="14">${value}</text>
  </g>
</svg>
`;
}

function lineCoverage({ coveredLineCount, totalLineCount, coveredLinePercent }) {
  return { covered: coveredLineCount, total: totalLineCount, percent: Number(coveredLinePercent.toFixed(2)) };
}

module.exports = async function* report(source) {
  let summary;
  let coverage;
  for await (const { type, data } of source) {
    if (type === 'test:summary') summary = data;
    if (type === 'test:coverage') coverage = data.summary;
  }
  if (!summary?.success) return;

  const version = process.env.APP_VERSION;
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.ok(coverage?.totals.totalLineCount > 0, 'No JavaScript coverage was collected');
  const tests = summary.counts;
  const lines = lineCoverage(coverage.totals);
  const files = coverage.files.map(file => ({
    path: path.relative(coverage.workingDirectory, file.path).split(path.sep).join('/'),
    lines: lineCoverage(file),
  }));
  const branches = { covered: coverage.totals.coveredBranchCount, total: coverage.totals.totalBranchCount, percent: coverage.totals.coveredBranchPercent };
  const functions = { covered: coverage.totals.coveredFunctionCount, total: coverage.totals.totalFunctionCount, percent: coverage.totals.coveredFunctionPercent };
  const browser = summarize(process.env.TRIVIA_BROWSER_COVERAGE_DIR);
  assert.ok(files.find(file=>file.path==='server.js')?.lines.percent >= 80, 'Server line coverage below 80%');
  assert.ok(files.find(file=>file.path==='core/room-state.cjs')?.lines.percent >= 70, 'Ledger line coverage below 70%');
  for (const name of ['core/app.js','core/player.js','studio/ui/main.js'])
    assert.ok(browser.files.find(file=>file.path===name)?.covered > 0, 'No browser execution recorded for '+name);
  const metrics = { version, node: process.version, tests, lines, branches, functions, files, browser };
  writeFileSync('ci-metrics/coverage-summary.json', JSON.stringify(metrics, null, 2) + '\n');
  writeFileSync('ci-metrics/badge-tests.svg', badge('tests', `${tests.passed}/${tests.tests} passed`, '#237746'));
  writeFileSync('ci-metrics/badge-coverage.svg', badge('Node lines', `${lines.percent}%`, '#245caa'));
  writeFileSync('ci-metrics/badge-version.svg', badge('release', `v${version}`, '#245caa'));

  const heading = `## CI metrics\n\n- Tests passed: ${tests.passed}/${tests.tests}\n- Node line coverage: **${lines.percent}%** (${lines.covered}/${lines.total} lines)\n- Chromium nonblank line coverage: **${browser.percent}%** (${browser.covered}/${browser.total} lines)\n`;
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, heading);
  yield heading;
};
