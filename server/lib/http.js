// Minimal HTTP toolkit (no external dependencies): router, body parsing, typed errors.
export class HttpError extends Error {
  constructor(status, code, details) { super(code); this.status = status; this.code = code; this.details = details; }
}
export const badRequest = (code = 'errors.bad_request', details) => new HttpError(400, code, details);
export const unauthorized = (code = 'errors.unauthorized') => new HttpError(401, code);
export const forbidden = (code = 'errors.forbidden') => new HttpError(403, code);
export const notFound = (code = 'errors.not_found') => new HttpError(404, code);
export const conflict = (code = 'errors.conflict', details) => new HttpError(409, code, details);

export class Router {
  constructor() { this.routes = []; }
  add(method, pattern, ...handlers) {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    this.routes.push({ method, re, keys, handlers });
    return this;
  }
  get(p, ...h) { return this.add('GET', p, ...h); }
  post(p, ...h) { return this.add('POST', p, ...h); }
  put(p, ...h) { return this.add('PUT', p, ...h); }
  patch(p, ...h) { return this.add('PATCH', p, ...h); }
  delete(p, ...h) { return this.add('DELETE', p, ...h); }
  match(method, path) {
    let pathMatched = false;
    for (const r of this.routes) {
      const m = r.re.exec(path);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== method) continue;
      const params = {};
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      return { route: r, params };
    }
    return pathMatched ? { methodNotAllowed: true } : null;
  }
}

export function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'errors.payload_too_large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function sendJson(res, status, body, headers = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(data);
}

// ── Validation helpers. They throw 400 with a field-level i18n code. ──
export function req(obj, field, code = 'errors.required') {
  const v = obj?.[field];
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) throw badRequest(code, { field });
  return typeof v === 'string' ? v.trim() : v;
}
export function int(v, field, { min, max, optional } = {}) {
  if (v === undefined || v === null || v === '') {
    if (optional) return null;
    throw badRequest('errors.required', { field });
  }
  const n = Number(v);
  if (!Number.isInteger(n) || (min !== undefined && n < min) || (max !== undefined && n > max)) throw badRequest('errors.invalid_number', { field });
  return n;
}
export function num(v, field, { min, max, optional } = {}) {
  if (v === undefined || v === null || v === '') {
    if (optional) return null;
    throw badRequest('errors.required', { field });
  }
  const n = Number(v);
  if (!Number.isFinite(n) || (min !== undefined && n < min) || (max !== undefined && n > max)) throw badRequest('errors.invalid_number', { field });
  return n;
}
export function oneOf(v, field, list, { optional } = {}) {
  if ((v === undefined || v === null || v === '') && optional) return null;
  if (!list.includes(v)) throw badRequest('errors.invalid_value', { field });
  return v;
}
export function str(v, field, { max = 2000, optional } = {}) {
  if (v === undefined || v === null || v === '') {
    if (optional) return null;
    throw badRequest('errors.required', { field });
  }
  if (typeof v !== 'string') throw badRequest('errors.invalid_value', { field });
  const s = v.trim();
  if (!s && !optional) throw badRequest('errors.required', { field });
  if (s.length > max) throw badRequest('errors.too_long', { field, max });
  return s || null;
}
export function isoDate(v, field, { optional } = {}) {
  if ((v === undefined || v === null || v === '') && optional) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw badRequest('errors.invalid_date', { field });
  return d.toISOString();
}
