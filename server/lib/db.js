import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// Ordered migrations. Never edit an applied migration: append a new one.
const MIGRATIONS = [
  { id: 1, name: 'initial schema', sql: () => readFileSync(join(here, '../db/schema.sql'), 'utf8') },
  { id: 2, name: 'field timeline, crews, selfies, availability, AI', sql: () => readFileSync(join(here, '../db/migrations/002_field_team_ai.sql'), 'utf8') },
  { id: 3, name: 'maintenance manager role', sql: () => readFileSync(join(here, '../db/migrations/003_maintenance_manager.sql'), 'utf8') },
];

const norm = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);

/** Thin wrapper over node:sqlite with helpers and nested transactions (savepoints). */
export class Db {
  constructor(file) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.raw = new DatabaseSync(file);
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.cache = new Map();
    this.depth = 0;
    this.afterCommit = [];
  }
  stmt(sql) {
    let s = this.cache.get(sql);
    if (!s) { s = this.raw.prepare(sql); this.cache.set(sql, s); }
    return s;
  }
  all(sql, ...p) { return this.stmt(sql).all(...p.map(norm)); }
  get(sql, ...p) { return this.stmt(sql).get(...p.map(norm)); }
  run(sql, ...p) {
    const r = this.stmt(sql).run(...p.map(norm));
    return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
  }
  exec(sql) { this.raw.exec(sql); }

  /** Insert a row from an object; returns new id. */
  insert(table, obj) {
    const keys = Object.keys(obj);
    const sql = `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
    return this.run(sql, ...keys.map((k) => obj[k])).id;
  }
  /** Update columns of one row by id. */
  update(table, id, obj) {
    const keys = Object.keys(obj);
    if (!keys.length) return 0;
    const sql = `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`;
    return this.run(sql, ...keys.map((k) => obj[k]), id).changes;
  }

  /** Run fn inside a transaction. Nested calls become savepoints. */
  tx(fn) {
    const sp = `sp${this.depth}`;
    this.raw.exec(this.depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
    this.depth++;
    try {
      const out = fn(this);
      this.depth--;
      this.raw.exec(this.depth === 0 ? 'COMMIT' : `RELEASE ${sp}`);
      if (this.depth === 0) this.flushAfterCommit();
      return out;
    } catch (e) {
      this.depth--;
      this.raw.exec(this.depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
      if (this.depth === 0) this.afterCommit = [];
      throw e;
    }
  }
  /** Schedule work (e.g. waking a worker) once the outermost transaction commits. */
  onCommit(fn) {
    if (this.depth === 0) fn(); else this.afterCommit.push(fn);
  }
  flushAfterCommit() {
    const fns = this.afterCommit; this.afterCommit = [];
    for (const f of fns) { try { f(); } catch (e) { console.error('afterCommit', e); } }
  }
  close() { this.raw.close(); }
}

export function openDb(file) {
  const db = new Db(file);
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
  const done = new Set(db.all('SELECT id FROM schema_migrations').map((r) => r.id));
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    db.tx(() => {
      db.exec(m.sql());
      db.run('INSERT INTO schema_migrations (id, name, applied_at) VALUES (?,?,?)', m.id, m.name, new Date().toISOString());
    });
  }
  return db;
}
