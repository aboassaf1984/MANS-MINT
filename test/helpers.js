import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Each test file gets its own database and upload folder.
const dir = mkdtempSync(join(tmpdir(), 'mm-test-'));
process.env.DB_FILE = join(dir, 'test.db');
process.env.UPLOAD_DIR = join(dir, 'uploads');
process.env.DISABLE_WORKERS = '1';

const { openDb } = await import('../server/lib/db.js');
const { createApp } = await import('../server/app.js');
const { seedReference, seedDemo } = await import('../server/db/seed.js');

export const TINY_JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

export async function startApp({ withActivity = false } = {}) {
  const db = openDb(process.env.DB_FILE);
  seedReference(db);
  const ids = await seedDemo(db, { withActivity });
  const server = http.createServer(createApp(db));
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const tokens = {};
  async function login(user) {
    if (tokens[user]) return tokens[user];
    const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: user, password: 'Passw0rd!' }) });
    tokens[user] = (await r.json()).token;
    return tokens[user];
  }
  /** call('req.redsea', 'POST', '/api/requests', body) → { status, body } */
  async function call(user, method, path, body, headers = {}) {
    const h = { ...headers };
    if (user) h.authorization = `Bearer ${await login(user)}`;
    let payload;
    if (Buffer.isBuffer(body)) payload = body;
    else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const r = await fetch(base + path, { method, headers: h, body: payload });
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, body: json };
  }
  const close = () => new Promise((r) => server.close(() => { db.close(); r(); }));
  return { db, ids, base, call, close };
}

export function newRequestBody(ids, overrides = {}) {
  return {
    branch_id: ids.b.redsea, asset_id: ids.a['redsea.ac1'], category_code: 'hvac', priority: 'high',
    title: 'AC not cooling', description: 'Sales floor at 29°C', ...overrides,
  };
}
