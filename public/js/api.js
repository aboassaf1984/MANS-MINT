import { t, has } from './i18n.js';

export class ApiError extends Error {
  constructor(code, details, status) { super(code); this.code = code; this.details = details; this.status = status; }
}

export const getToken = () => localStorage.getItem('mm.token');
export const setToken = (tok) => (tok ? localStorage.setItem('mm.token', tok) : localStorage.removeItem('mm.token'));

/** JSON API call with timeout (weak networks) and typed errors. */
export async function api(method, path, body, { timeout = 20000, headers = {}, raw = false } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  const h = { ...headers };
  const tok = getToken();
  if (tok) h.Authorization = `Bearer ${tok}`;
  let payload = body;
  if (body !== undefined && !(body instanceof Blob)) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res;
  try {
    res = await fetch(path, { method, headers: h, body: payload, signal: ctrl.signal });
  } catch (e) {
    throw new ApiError(e.name === 'AbortError' ? 'errors.timeout' : 'errors.network', null, 0);
  } finally { clearTimeout(timer); }
  if (res.status === 401 && path !== '/api/auth/login') {
    setToken(null);
    window.dispatchEvent(new CustomEvent('mm:unauthorized'));
  }
  if (raw) { if (!res.ok) throw new ApiError('errors.not_found', null, res.status); return res; }
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new ApiError(data?.error || 'errors.internal', data?.details, res.status);
  return data;
}
export const get = (p, o) => api('GET', p, undefined, o);
export const post = (p, b, o) => api('POST', p, b ?? {}, o);
export const put = (p, b) => api('PUT', p, b);
export const patch = (p, b) => api('PATCH', p, b);
export const del = (p) => api('DELETE', p);

/** GET with last-good-response cache in localStorage, for offline technician screens. */
export async function getCached(path) {
  const key = `mm.cache.${path}`;
  try {
    const data = await get(path, { timeout: 12000 });
    try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), data })); } catch { /* quota */ }
    return { data, stale: false };
  } catch (e) {
    const c = localStorage.getItem(key);
    if (c && (e.code === 'errors.network' || e.code === 'errors.timeout')) { const { at, data } = JSON.parse(c); return { data, stale: true, at }; }
    throw e;
  }
}
export function setCached(path, data) {
  try { localStorage.setItem(`mm.cache.${path}`, JSON.stringify({ at: Date.now(), data })); } catch { /* quota */ }
}

/** Human message for an API error, including the field name when the server provides one. */
export function errorMessage(e) {
  if (!(e instanceof ApiError)) return t('errors.internal');
  const f = e.details?.field;
  const field = !f ? '' : has(`fields.${f}`) ? t(`fields.${f}`) : has(`settings.${f}`) ? t(`settings.${f}`) : f;
  const msg = t(e.code, { ...(e.details || {}), field });
  return field && !msg.includes(field) ? `${msg} (${field})` : msg;
}

/** Fetch a protected attachment as an object URL (Authorization header can't be set on <img>). */
const blobCache = new Map();
export async function attachmentUrl(id) {
  if (blobCache.has(id)) return blobCache.get(id);
  const res = await api('GET', `/api/attachments/${id}`, undefined, { raw: true, timeout: 60000 });
  const url = URL.createObjectURL(await res.blob());
  blobCache.set(id, url);
  return url;
}
