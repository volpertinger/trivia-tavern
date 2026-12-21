'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Read the same local cascade that a browser loads, in import order.
function styleSource(filename, ancestors = []) {
  const absolute = path.resolve(filename);
  if (ancestors.includes(absolute)) throw new Error('CSS import cycle: ' + absolute);
  return fs.readFileSync(absolute, 'utf8').replace(/@import\s+url\("([^"]+)"\);/g,
    (_, child) => styleSource(path.resolve(path.dirname(absolute), child), [...ancestors, absolute]));
}
module.exports = { styleSource };
