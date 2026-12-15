'use strict';

const http = require('node:http');
const { openWorkspace } = require('./services/workspace.cjs');
const { createRoutes } = require('./routes.cjs');

async function startStudio({ workspace, directory, source, port = 0 } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535 || (port >= 12000 && port < 20000)) {
    throw new Error('Invalid Studio port (12000–19999 reserved for workspace writer locks)');
  }
  const store = workspace ?? await openWorkspace({ directory, source });
  let origin;
  const routes = createRoutes(store, () => origin);
  const server = http.createServer({ maxHeaderSize: 8192, requestTimeout: 15000, headersTimeout: 10000 }, routes.handle);
  server.maxConnections = 32;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port, exclusive: true }, resolve);
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  const close = () => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  });
  return { server, origin, loginUrl: routes.loginUrl(), close };
}

if (require.main === module && process.argv.includes('--catalog')) {
  require('./services/publish.cjs').resolveGameSets({ source: require('node:path').resolve(__dirname, '..'), pack: process.env.TRIVIA_PACK ?? 'polnoch' })
    .then(sets => console.log(JSON.stringify(sets))).catch(() => { console.error('Согласуйте и примените банк в Studio.'); process.exitCode = 1; });
} else if (require.main === module) {
  startStudio({ port: Number(process.env.TRIVIA_STUDIO_PORT ?? 0) }).then(studio => {
    if (process.env.TRIVIA_STUDIO_LAUNCHER === '1') {
      process.stdin.on('end', () => studio.close().then(() => process.exit(0)));
      process.stdin.resume();
      console.log('TRIVIA_STUDIO_READY\t' + studio.loginUrl);
    } else {
      console.log('Банк вопросов: ' + studio.loginUrl);
      console.log('Откройте ссылку на этом компьютере. Для выхода нажмите Ctrl+C.');
    }
  }).catch(() => {
    // No absolute paths, keys or bank content in diagnostic output.
    console.error('Не удалось запустить Банк вопросов. Проверьте рабочую область, свободное место и порт.');
    process.exitCode = 1;
  });
}

module.exports = { startStudio };
