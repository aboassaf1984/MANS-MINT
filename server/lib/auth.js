import { scryptSync, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';
import { config } from '../config.js';

export function hashPassword(pw) {
  const salt = randomBytes(16);
  const hash = scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}
export function verifyPassword(pw, stored) {
  const [alg, s, h] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(h, 'base64');
  const got = scryptSync(pw, Buffer.from(s, 'base64'), expected.length);
  return timingSafeEqual(expected, got);
}

const b64 = (s) => Buffer.from(s).toString('base64url');
const sign = (data) => createHmac('sha256', config.authSecret).update(data).digest('base64url');

/** Signed, stateless token. token_version on the user allows revocation (logout-all, deactivate). */
export function issueToken(user) {
  const payload = b64(JSON.stringify({ sub: user.id, v: user.token_version, exp: Date.now() + config.tokenTtlHours * 3600000 }));
  return `${payload}.${sign(payload)}`;
}
export function readToken(token) {
  if (!token || typeof token !== 'string') return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = sign(payload);
  if (expected.length !== sig.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (typeof data.exp !== 'number' || data.exp < Date.now()) return null;
    return data;
  } catch { return null; }
}

// Simple in-memory login throttling (per username+ip).
const attempts = new Map();
export function checkLoginRate(key) {
  const now = Date.now();
  const a = attempts.get(key) || { n: 0, until: 0, first: now };
  if (a.until > now) return false;
  return true;
}
export function recordLoginFailure(key) {
  const now = Date.now();
  const a = attempts.get(key) || { n: 0, until: 0, first: now };
  if (now - a.first > 15 * 60000) { a.n = 0; a.first = now; }
  a.n++;
  if (a.n >= 5) { a.until = now + 5 * 60000; a.n = 0; a.first = now; }
  attempts.set(key, a);
}
export function clearLoginFailures(key) { attempts.delete(key); }
