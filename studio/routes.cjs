'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { MAX_MEDIA } = require('./services/media.cjs');
const { parseContent } = require('../core/question-content/model.cjs');

const random = () => randomBytes(32).toString('hex');
const equal = (a, b) => typeof a === 'string' && a.length === b.length &&
  Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const prefix = '/studio';
const api = prefix + '/api/v1';
const staticFiles = new Map([
  [prefix + '/', ['index.html', 'text/html; charset=utf-8']],
  [prefix + '/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  [prefix + '/main.js', ['main.js', 'text/javascript; charset=utf-8']],
  [prefix + '/set-builder.js', ['set-builder.js', 'text/javascript; charset=utf-8']],
  [prefix + '/transfer-ui.js', ['transfer-ui.js', 'text/javascript; charset=utf-8']],
  [prefix + '/editor.js', ['editor.js', 'text/javascript; charset=utf-8']],
  [prefix + '/media-ui.js', ['media-ui.js', 'text/javascript; charset=utf-8']],
]);
const imageTypes = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";
const headers = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin'
};
function reply(res, code, body, extra = {}) {
  res.writeHead(code, { ...headers, ...extra });
  res.end(body);
}
function json(res, code, data) {
  reply(res, code, JSON.stringify(data), { 'Content-Type': 'application/json; charset=utf-8' });
}
async function readBytes(req, limit) {
  if (Number(req.headers['content-length']) > limit) {
    req.resume(); throw Object.assign(new Error('Request too large'), { code: 'size_limit' });
  }
  const chunks = await new Promise((resolve, reject) => {
    let size = 0, oversized = false;
    const values = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (oversized) return;
      if (size > limit) {
        oversized = true;
        reject(Object.assign(new Error('Request too large'), { code: 'size_limit' }));
      } else values.push(chunk);
    });
    req.on('end', () => { if (!oversized) resolve(values); });
    req.on('error', reject);
    req.on('aborted', () => reject(new Error('Request aborted')));
  });
  return Buffer.concat(chunks);
}
async function readBody(req,maxBytes=8192){
  if(req.headers['content-type']!=='application/json')throw Object.assign(new Error('JSON required'),{code:'bad_request'});
  return parseContent(new TextDecoder('utf-8',{fatal:true}).decode(await readBytes(req,maxBytes)),{maxBytes,maxDepth:maxBytes===8192?8:64});
}
const codes = { bad_request: 400, unsafe_path: 403, not_found: 404, conflict: 409, busy: 409, size_limit: 413, schema: 422 };
function errorResponse(res, err) {
  const code = Object.hasOwn(codes, err?.code) ? codes[err.code] : err instanceof SyntaxError || err instanceof TypeError || err instanceof RangeError ? 400 : 500;
  // Never disclose internal paths or stack traces.
  json(res, code, { error: code === 500 ? 'workspace_error' : err?.code ?? 'bad_request',
    details: code === 409 || code === 422 ? err?.details : undefined,
    message: code === 500 ? 'Не удалось прочитать рабочую область.' : code === 409 ? 'Рабочая область изменилась или занята. Обновите страницу.' :
      code === 413 ? 'Достигнут предел размера или истории.' : 'Запрос отклонён.' });
}
function imageMatches(bytes, extension) {
  if (extension === '.png') return bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (extension === '.jpg' || extension === '.jpeg') return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (extension === '.webp') return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  // Existing SVG only: served as an image with additional sandbox CSP.
  if (extension === '.svg') return /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?:\s|>)/i.test(bytes.toString('utf8'));
  return false;
}

function createRoutes(workspace, getOrigin, { ui = path.join(__dirname, 'ui') } = {}) {
  let bootstrap = random();
  let inFlightUploads=0;
  const session = random();
  const csrf = random();
  const cookieName = 'triviaStudio_' + randomBytes(8).toString('hex');
  const authorized = req => String(req.headers.cookie || '').split(/;\s*/).some(cookie => {
    const [name, value] = cookie.split('=');
    return name === cookieName && equal(value, session);
  });
  async function handle(req, res) {
    try {
      const origin = getOrigin();
      if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.host !== new URL(origin).host ||
          (req.headers.origin !== undefined && req.headers.origin !== origin) ||
          ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) {
        return json(res, 403, { error: 'forbidden' });
      }
      // Disallow absolute-form requests and path normalization tricks.
      if (!req.url.startsWith('/') || req.url.startsWith('//') || /(?:^|\/)\.{1,2}(?:\/|$)/.test(req.url.split('?')[0]) || /[\\%]/.test(req.url.split('?')[0])) return json(res, 404, { error: 'not_found' });
      const url = new URL(req.url, origin);
      if (url.pathname === prefix + '/login' && req.method === 'GET') {
        const key = url.searchParams.get('key');
        if (!bootstrap || !equal(key, bootstrap)) return json(res, 403, { error: 'forbidden' });
        bootstrap = null;
        return reply(res, 303, '', { Location: prefix + '/', 'Set-Cookie': cookieName + '=' + session + '; Path=/studio; HttpOnly; SameSite=Strict' });
      }
      if (!authorized(req)) return json(res, 401, { error: 'unauthorized', message: 'Откройте Банк вопросов из приложения.' });
      if (req.method === 'GET' && url.pathname === prefix + '/tokens.css') {
        return reply(res, 200, await fs.readFile(path.join(__dirname, '..', 'core', 'tokens.css')), { 'Content-Type': 'text/css; charset=utf-8' });
      }
      if (req.method === 'GET' && staticFiles.has(url.pathname)) {
        const [file, type] = staticFiles.get(url.pathname);
        return reply(res, 200, await fs.readFile(path.join(ui, file)), { 'Content-Type': type });
      }
      if (req.method === 'GET' && url.pathname === api + '/workspace') {
        return json(res, 200, { ...await workspace.get(), csrf });
      }
      if (req.method === 'GET' && url.pathname === api + '/revisions') return json(res, 200, { revisions: await workspace.list() });
      const exported = new RegExp('^' + api + '/exports/([a-f0-9-]{36})/(manifest|package)$').exec(url.pathname);
      if (req.method === 'GET' && exported) {
        const value = await workspace.exported(exported[1], exported[2]);
        if (exported[2] === 'package') return reply(res, 200, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': 'attachment; filename="question-studio-' + exported[1] + '.json"' });
        return json(res, 200, value);
      }
      const transferRoute = url.pathname.slice(api.length);
      if (req.method === 'POST' && url.pathname.startsWith(api + '/') && ['/validate', '/apply', '/export', '/import/preview', '/import/commit'].includes(transferRoute)) {
        if (req.headers.origin !== origin || !equal(req.headers['x-studio-csrf'], csrf)) return json(res, 403, { error: 'forbidden' });
        const body = await readBody(req, transferRoute.startsWith('/import/') ? 64 * 1024 * 1024 : 8192);
        if (transferRoute === '/validate') return json(res, 200, await workspace.validate(body?.baseRevision));
        if (transferRoute === '/apply') return json(res, 200, await workspace.apply(body?.baseRevision));
        if (transferRoute === '/export') return json(res, 201, await workspace.exportPackage(body));
        return json(res, 200, await workspace[transferRoute === '/import/preview' ? 'previewImport' : 'commitImport'](body));
      }
      const media = new RegExp('^' + api + '/media/([a-f0-9]{64})$').exec(url.pathname);
      if (req.method === 'GET' && media) {
        const { bytes, extension } = await workspace.media(media[1]);
        if (!Object.hasOwn(imageTypes, extension) || !imageMatches(bytes, extension)) return json(res, 415, { error: 'unsupported_image' });
        return reply(res, 200, bytes, { 'Content-Type': imageTypes[extension],
          'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'none'" });
      }
      if(req.method==='GET'&&url.pathname===api+'/uploads')return json(res,200,{uploads:await workspace.uploads()});
      const staged=new RegExp('^'+api+'/uploads/([a-f0-9-]{36})$').exec(url.pathname);
      if(req.method==='GET'&&staged){
        const {bytes,extension}=await workspace.stagedMedia(staged[1]);
        if(!Object.hasOwn(imageTypes,extension)||!imageMatches(bytes,extension))return json(res,415,{error:'unsupported_image'});
        return reply(res,200,bytes,{'Content-Type':imageTypes[extension],'Content-Security-Policy':"default-src 'none'; sandbox; frame-ancestors 'none'"});
      }
      if(req.method==='POST'&&url.pathname===api+'/media'){
        if(req.headers.origin!==origin||!equal(req.headers['x-studio-csrf'],csrf))return json(res,403,{error:'forbidden'});
        if(!['image/png','image/jpeg','image/webp'].includes(req.headers['content-type']))return json(res,415,{error:'unsupported_image'});
        if(inFlightUploads>=2){req.resume();return json(res,409,{error:'busy'});}
        inFlightUploads++;
        try{
          const bytes=await readBytes(req,MAX_MEDIA);
          return json(res,201,await workspace.stageUpload(bytes,req.headers['content-type'],req.headers['x-studio-media-kind'],req.headers['x-studio-revision']));
        }finally{inFlightUploads--;}
      }
      if(req.method==='POST'&&url.pathname===api+'/uploads/discard'){
        if(req.headers.origin!==origin||!equal(req.headers['x-studio-csrf'],csrf))return json(res,403,{error:'forbidden'});
        const body=await readBody(req);
        return json(res,200,await workspace.discardUpload(body?.id));
      }
      if (req.method === 'GET' && url.pathname === api + '/journals') return json(res,200,{journals:await workspace.journals()});
      const editorRoutes = ['/commands','/commands/preview','/journals/save','/journals/discard','/revision-limit'];
      const editorRoute = url.pathname.slice(api.length);
      if(req.method==='POST'&&url.pathname.startsWith(api+'/')&&editorRoutes.includes(editorRoute)){
        if(req.headers.origin!==origin||!equal(req.headers['x-studio-csrf'],csrf))return json(res,403,{error:'forbidden'});
        const body=await readBody(req,editorRoute.startsWith('/commands')||editorRoute==='/journals/save'?128*1024:8192);
        if(editorRoute==='/commands')return json(res,200,await workspace.commands(body));
        if(editorRoute==='/commands/preview')return json(res,200,await workspace.preview(body));
        if(editorRoute==='/journals/save')return json(res,200,await workspace.saveJournal(body));
        if(editorRoute==='/journals/discard')return json(res,200,await workspace.discardJournal(body?.id));
        return json(res,200,await workspace.setRevisionLimit(body?.limit,body?.baseRevision));
      }
      if (req.method === 'POST' && url.pathname === api + '/revisions/restore') {
        if (req.headers.origin !== origin || !equal(req.headers['x-studio-csrf'], csrf)) return json(res, 403, { error: 'forbidden' });
        const body = await readBody(req);
        return json(res, 200, { revision: await workspace.restore(body?.id, body?.baseRevision) });
      }
      return json(res, 404, { error: 'not_found' });
    } catch (error) {
      if (!res.headersSent) errorResponse(res, error);
      else res.end();
    }
  }
  return { handle, loginUrl: () => getOrigin() + prefix + '/login?key=' + bootstrap };
}

module.exports = { createRoutes };
