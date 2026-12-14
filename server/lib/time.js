import { config } from '../config.js';

// All business time-of-day logic runs in Asia/Riyadh (fixed UTC+3, no DST).
const OFF = config.tzOffsetMinutes * 60000;
export const MIN = 60000;
export const DAY = 86400000;

export const nowIso = () => new Date().toISOString();

/** 'YYYY-MM-DD' of the local (Riyadh) date of a timestamp. */
export function localDate(ms) {
  return new Date(ms + OFF).toISOString().slice(0, 10);
}
/** UTC ms of local midnight for a 'YYYY-MM-DD' local date. */
export function localMidnight(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Date.UTC(y, m - 1, d) - OFF;
}
/** 0=Sunday … 6=Saturday for a local date. */
export function weekday(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
export function addDays(dateStr, n) {
  return localDate(localMidnight(dateStr) + n * DAY + 12 * 3600000);
}
export function parseHM(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s || '');
  if (!m) throw new Error(`invalid time ${s}`);
  const h = Number(m[1]), mi = Number(m[2]);
  if (h > 24 || mi > 59) throw new Error(`invalid time ${s}`);
  return h * 60 + mi;
}
export const isHM = (s) => { try { parseHM(s); return true; } catch { return false; } };

/**
 * Expand weekly rules [{weekday,start_time,end_time}] into absolute intervals [startMs,endMs]
 * covering [fromMs, toMs). A rule whose end <= start crosses midnight.
 */
export function expandWeekly(rules, fromMs, toMs) {
  const out = [];
  if (!rules?.length) return out;
  let day = addDays(localDate(fromMs), -1); // previous day may spill over midnight
  const lastDay = localDate(toMs);
  for (let guard = 0; guard < 400; guard++) {
    const wd = weekday(day);
    const base = localMidnight(day);
    for (const r of rules) {
      if (r.weekday !== wd) continue;
      const s = parseHM(r.start_time), e0 = parseHM(r.end_time);
      const e = e0 <= s ? e0 + 1440 : e0;
      const iv = [base + s * MIN, base + e * MIN];
      const cs = Math.max(iv[0], fromMs), ce = Math.min(iv[1], toMs);
      if (ce > cs) out.push([cs, ce]);
    }
    if (day === lastDay) break;
    day = addDays(day, 1);
  }
  return mergeIntervals(out);
}

export function mergeIntervals(list) {
  const s = [...list].sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const iv of s) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
    else out.push([iv[0], iv[1]]);
  }
  return out;
}
export function intersectIntervals(a, b) {
  const out = []; let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    const s = Math.max(a[i][0], b[j][0]), e = Math.min(a[i][1], b[j][1]);
    if (e > s) out.push([s, e]);
    if (a[i][1] < b[j][1]) i++; else j++;
  }
  return out;
}
export function subtractIntervals(a, b) {
  let res = a.map((x) => [...x]);
  for (const [bs, be] of b) {
    const next = [];
    for (const [s, e] of res) {
      if (be <= s || bs >= e) { next.push([s, e]); continue; }
      if (bs > s) next.push([s, bs]);
      if (be < e) next.push([be, e]);
    }
    res = next;
  }
  return res;
}

/** Great-circle distance in metres. */
export function haversineM(lat1, lng1, lat2, lng2) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
