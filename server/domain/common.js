import { notFound } from '../lib/http.js';

export const PRIORITIES = ['critical', 'high', 'medium', 'low'];
export const PRIORITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 };

/** Per-locale name object from a row with <prefix>_ar/_en/_ur columns. */
export const names = (row, prefix = 'name') =>
  row ? { ar: row[`${prefix}_ar`], en: row[`${prefix}_en`], ur: row[`${prefix}_ur`] || row[`${prefix}_ar`] } : null;

export function mustGet(db, sql, ...params) {
  const row = db.get(sql, ...params);
  if (!row) throw notFound();
  return row;
}

export const branchNames = (db, id) => names(db.get('SELECT name_ar, name_en, name_ur FROM branches WHERE id = ?', id));
