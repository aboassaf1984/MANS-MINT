import { randomUUID } from 'node:crypto';
export const uuid = () => randomUUID();

/** Human-readable document numbers: MR-2026-000123 (per prefix and year). */
export function nextNumber(db, prefix) {
  const year = new Date().getUTCFullYear();
  const name = `${prefix}-${year}`;
  db.run('INSERT INTO sequences (name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1', name);
  const { value } = db.get('SELECT value FROM sequences WHERE name = ?', name);
  return `${name}-${String(value).padStart(6, '0')}`;
}
