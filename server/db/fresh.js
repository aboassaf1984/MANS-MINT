// Clean start: back up the current data, then create an empty system with no demo data.
// It keeps only the built-in reference data (roles, permissions, skills, asset types, service categories),
// the company record and one administrator account.
//
//   node server/db/fresh.js --password "<admin password>" [--username admin] [--yes]
//
// Stop the server before running this.
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve, relative, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { openDb } from '../lib/db.js';
import { hashPassword } from '../lib/auth.js';
import { nowIso } from '../lib/time.js';
import { seedReference } from './seed.js';

export function freshStart({ dbFile = config.dbFile, uploadDir = config.uploadDir, username = 'admin', password, fullName = 'مدير النظام', now = new Date() } = {}) {
  if (typeof password !== 'string' || password.length < 8) throw new Error('weak_password');
  if (!/^[A-Za-z0-9._-]{2,60}$/.test(username)) throw new Error('bad_username');
  const dbPath = resolve(dbFile);
  const uploads = resolve(uploadDir);
  const dataDir = dirname(dbPath);

  // 1. Back up everything that exists today.
  let backupDir = null;
  if (existsSync(dbPath) || existsSync(uploads)) {
    const stamp = now.toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
    backupDir = `${dataDir}-backup-${stamp}`;
    mkdirSync(backupDir, { recursive: true });
    if (existsSync(dataDir)) cpSync(dataDir, backupDir, { recursive: true });
    const rel = relative(dataDir, uploads);
    const uploadsInside = rel && !rel.startsWith('..') && !isAbsolute(rel);
    if (existsSync(uploads) && !uploadsInside) cpSync(uploads, join(backupDir, 'uploads'), { recursive: true });
  }

  // 2. Remove the old database and uploaded files.
  for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) rmSync(f, { force: true });
  rmSync(uploads, { recursive: true, force: true });
  mkdirSync(dataDir, { recursive: true });

  // 3. Empty system: reference data, the company and one administrator.
  const db = openDb(dbPath);
  try {
    initEmptySystem(db, { username, password, fullName });
  } finally {
    db.close();
  }
  return { backupDir, dbFile: dbPath };
}

/** Fill an empty database with the reference data, the company and one administrator. */
export function initEmptySystem(db, { username = 'admin', password, fullName = 'مدير النظام' } = {}) {
  if (typeof password !== 'string' || password.length < 8) throw new Error('weak_password');
  if (!/^[A-Za-z0-9._-]{2,60}$/.test(username)) throw new Error('bad_username');
  seedReference(db);
  db.tx(() => {
    const companyId = db.insert('companies', { code: 'MHG', name_ar: 'مجموعة منصور القابضة', name_en: 'Mansour Holding Group', name_ur: 'منصور ہولڈنگ گروپ', source: 'local' });
    const uid = db.insert('users', {
      username, full_name: fullName, locale: 'ar', calendar: 'both', company_id: companyId,
      password_hash: hashPassword(password), created_at: nowIso(),
    });
    db.insert('user_roles', { user_id: uid, role_code: 'admin', scope_type: 'all', scope_id: null });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const password = arg('password') ?? process.env.ADMIN_PASSWORD;
  const username = arg('username') || 'admin';
  try {
    const out = freshStart({ username, password });
    if (out.backupDir) console.log(`Backup of the old data: ${out.backupDir}`);
    console.log(`Clean system ready. Sign in as "${username}" with the password you chose.`);
  } catch (e) {
    if (e.message === 'weak_password') console.error('The password must be at least 8 characters. / كلمة المرور يجب أن تكون 8 أحرف على الأقل.');
    else if (e.message === 'bad_username') console.error('Username: English letters and numbers only. / اسم المستخدم: حروف إنجليزية وأرقام فقط.');
    else console.error(e);
    process.exit(1);
  }
}
