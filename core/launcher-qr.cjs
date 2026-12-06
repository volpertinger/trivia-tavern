'use strict';

const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('./qrcode.js'), 'utf8');

module.exports = function launcherQr(text) {
  // QRCode.js can draw SVG without canvas. Provide only the DOM methods it uses.
  const element = () => ({
    appendChild() {},
    setAttribute() {},
    setAttributeNS() {},
    hasChildNodes: () => false
  });
  const context = {
    document: { documentElement: { tagName: 'svg' }, createElementNS: element },
    navigator: { userAgent: '' }
  };
  vm.runInNewContext(source, context, { filename: 'qrcode.js' });
  const qr = new context.QRCode(element(), { text, correctLevel: context.QRCode.CorrectLevel.M });
  return qr._oQRCode.modules.map(row => row.map(dark => dark ? '1' : '0').join('')).join('/');
};
