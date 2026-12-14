import { api, ApiError } from './api.js';

/*
 * Offline queue for field work (attendance, task accept/start/progress/complete, materials, photos).
 * Every action is stored in IndexedDB first, with a client-generated op_id and the time it
 * happened, then sent in order when the network allows. The server applies each op at most once
 * (op_id idempotency), so retries after a dropped connection are safe.
 */
const DB_NAME = 'mm-offline'; const STORE = 'queue';
let dbp;
function idb() {
  if (!dbp) dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'seq', autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
async function tx(mode, fn) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode); const s = t.objectStore(STORE);
    let out; Promise.resolve(fn(s)).then((v) => { out = v; });
    t.oncomplete = () => resolve(out); t.onerror = () => reject(t.error);
  });
}
const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const hx = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${hx.slice(0, 8)}-${hx.slice(8, 12)}-${hx.slice(12, 16)}-${hx.slice(16, 20)}-${hx.slice(20)}`;
}

const listeners = new Set();
export const onQueueChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
async function emitChange(extra = {}) {
  const n = await pendingCount();
  for (const fn of listeners) fn({ pending: n, ...extra });
}

export async function pendingCount() {
  return tx('readonly', (s) => reqP(s.count()));
}
export async function pendingItems() {
  return tx('readonly', (s) => reqP(s.getAll()));
}

/** Queue a business operation (see server OP kinds). */
export async function enqueueOp(kind, payload) {
  const item = { type: 'op', op_id: uuid(), kind, payload, client_ts: new Date().toISOString() };
  await tx('readwrite', (s) => s.add(item));
  emitChange(); flushSoon();
  return item.op_id;
}

/** Queue a photo/document upload (blob kept in IndexedDB until delivered). */
export async function enqueueUpload({ entity_type, entity_id, kind, blob, filename }) {
  const item = { type: 'upload', op_id: uuid(), entity_type, entity_id, kind, blob, filename, mime: blob.type, client_ts: new Date().toISOString() };
  await tx('readwrite', (s) => s.add(item));
  emitChange(); flushSoon();
  return item.op_id;
}

let flushing = false; let timer = null; let backoff = 5000;
export function flushSoon(ms = 300) { clearTimeout(timer); timer = setTimeout(flush, ms); }

/** Send queued items in order. Ops are batched; uploads are sent one by one. */
export async function flush() {
  if (flushing || !localStorage.getItem('mm.token')) return;
  flushing = true;
  const rejected = [];
  let progressed = false;
  try {
    for (;;) {
      const items = await pendingItems();
      if (!items.length) break;
      const first = items[0];
      if (first.type === 'upload') {
        const q = new URLSearchParams({ entity_type: first.entity_type, entity_id: first.entity_id, kind: first.kind || 'photo', filename: first.filename || 'photo.jpg' });
        try {
          await api('POST', `/api/attachments?${q}`, first.blob, { headers: { 'Content-Type': first.mime, 'X-Op-Id': first.op_id }, timeout: 120000 });
        } catch (e) {
          if (isTransient(e)) throw e;
          rejected.push({ ...first, blob: undefined, error: e.code, details: e.details });
        }
        await tx('readwrite', (s) => s.delete(first.seq));
      } else {
        const batch = [];
        for (const it of items) { if (it.type !== 'op' || batch.length >= 50) break; batch.push(it); }
        const res = await api('POST', '/api/sync', { ops: batch.map(({ op_id, kind, payload, client_ts }) => ({ op_id, kind, payload, client_ts })) }, { timeout: 30000 });
        const byId = new Map(res.results.map((r) => [r.op_id, r]));
        await tx('readwrite', (s) => {
          for (const it of batch) {
            const r = byId.get(it.op_id);
            if (!r) continue;
            if (r.status === 'rejected' || (r.status === 'duplicate' && r.original_status === 'rejected')) rejected.push({ ...it, error: r.error || r.result?.error, details: r.details });
            s.delete(it.seq);
          }
        });
      }
      progressed = true;
    }
    backoff = 5000;
  } catch (e) {
    // Network trouble: keep everything, retry with backoff (max 2 min).
    clearTimeout(timer); timer = setTimeout(flush, backoff); backoff = Math.min(backoff * 2, 120000);
  } finally {
    flushing = false;
    emitChange({ rejected, progressed });
  }
}
const isTransient = (e) => !(e instanceof ApiError) || e.status === 0 || e.status >= 500 || e.status === 401;

export function startOfflineSync() {
  window.addEventListener('online', () => flushSoon(100));
  setInterval(() => { if (navigator.onLine) flush(); }, 30000);
  flushSoon(500);
}

/** Downscale photos before queueing: weak networks and mobile data. */
export async function compressImage(file, maxSide = 1600, quality = 0.72) {
  if (!file.type.startsWith('image/')) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', quality));
    return blob && blob.size < file.size ? blob : file;
  } catch { return file; }
}
