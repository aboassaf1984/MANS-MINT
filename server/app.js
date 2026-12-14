import { createReadStream, existsSync, statSync } from 'node:fs';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError, readBody, sendJson } from './lib/http.js';
import { readToken } from './lib/auth.js';
import { loadPrincipal } from './lib/rbac.js';
import { buildRouter, PUBLIC } from './routes/api.js';
import { config } from './config.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const STATIC_ROOTS = [
  { prefix: '/locales/', dir: join(root, 'shared/locales') },
  { prefix: '/', dir: join(root, 'public') },
];
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.pdf': 'application/pdf',
};
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
};

export function createApp(db) {
  const router = buildRouter();

  return async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const ip = req.socket.remoteAddress;
    try {
      if (!path.startsWith('/api/')) return serveStatic(path, res);

      const m = router.match(req.method, path);
      if (!m) throw new HttpError(404, 'errors.not_found');
      if (m.methodNotAllowed) throw new HttpError(405, 'errors.method_not_allowed');

      const ctx = { db, req, res, ip, params: m.params, query: Object.fromEntries(url.searchParams), status: 200 };

      // Authentication (bearer token). Public routes still get the user when a token is sent.
      const auth = req.headers.authorization || '';
      const tok = readToken(auth.startsWith('Bearer ') ? auth.slice(7) : null);
      if (tok) {
        const p = loadPrincipal(db, tok.sub);
        if (p && p.token_version === tok.v) ctx.user = p;
      }
      if (!ctx.user && !PUBLIC.has(`${req.method} ${path.replace(/\/$/, '')}`)) {
        throw new HttpError(401, 'errors.unauthorized');
      }

      // Body
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        ctx.contentType = ct;
        const isJson = ct === 'application/json' || ct === '';
        const raw = await readBody(req, isJson ? 1024 * 1024 : config.maxUploadBytes + 1);
        ctx.rawBody = raw;
        if (isJson) {
          try { ctx.body = raw.length ? JSON.parse(raw.toString('utf8')) : {}; } catch { throw new HttpError(400, 'errors.invalid_json'); }
        } else ctx.body = raw;
      } else ctx.body = {};

      let out;
      for (const h of m.route.handlers) out = await h(ctx);
      if (ctx.file) return sendFile(res, ctx.file);
      sendJson(res, ctx.status, out ?? { ok: true }, SECURITY_HEADERS);
    } catch (e) {
      if (e instanceof HttpError) return sendJson(res, e.status, { error: e.code, details: e.details ?? null }, SECURITY_HEADERS);
      console.error(e);
      sendJson(res, 500, { error: 'errors.internal' }, SECURITY_HEADERS);
    }
  };
}

function sendFile(res, a) {
  if (!existsSync(a.abs)) throw new HttpError(404, 'errors.not_found');
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': a.mime,
    'Content-Length': statSync(a.abs).size,
    'Cache-Control': 'private, max-age=86400, immutable',
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(a.filename)}`,
  });
  createReadStream(a.abs).pipe(res);
}

function serveStatic(path, res) {
  for (const { prefix, dir } of STATIC_ROOTS) {
    if (!path.startsWith(prefix)) continue;
    const rel = normalize(decodeURIComponent(path.slice(prefix.length))).replace(/^(\.\.[/\\])+/, '');
    let file = join(dir, rel);
    if (!file.startsWith(dir)) break;
    if (!existsSync(file) || statSync(file).isDirectory()) {
      if (prefix !== '/') break;
      file = join(dir, 'index.html'); // SPA fallback
    }
    const ext = extname(file);
    const noCache = ext === '.html' || file.endsWith('sw.js');
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[ext] || 'application/octet-stream',
      // Assets are revalidated (cheap 304s on weak networks); the service worker handles offline.
      'Cache-Control': noCache ? 'no-cache' : 'public, max-age=300',
      ...(file.endsWith('sw.js') ? { 'Service-Worker-Allowed': '/' } : {}),
    });
    createReadStream(file).pipe(res);
    return;
  }
  sendJson(res, 404, { error: 'errors.not_found' });
}
