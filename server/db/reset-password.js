// Reset a user's password from the computer or server where the system runs (for a forgotten admin password).
//
//   NEW_PASSWORD=... node server/db/reset-password.js [username]     (username defaults to admin)
//
// It also re-activates the account and signs it out of every device.
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { openDb } from '../lib/db.js';
import { hashPassword } from '../lib/auth.js';
import { nowIso } from '../lib/time.js';

export function resetPassword(db, username, password) {
  if (typeof password !== 'string' || password.length < 8) throw new Error('weak_password');
  const u = db.get('SELECT id FROM users WHERE username = ?', username);
  if (!u) throw new Error('no_such_user');
  db.tx(() => {
    db.run('UPDATE users SET password_hash = ?, active = 1, token_version = token_version + 1 WHERE id = ?', hashPassword(password), u.id);
    db.insert('audit_log', { at: nowIso(), actor_id: null, action: 'user.password_reset', entity_type: 'user', entity_id: String(u.id), ip: 'local' });
  });
  return u.id;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const username = (process.argv[2] || process.env.RESET_USERNAME || 'admin').trim();
  const db = openDb(config.dbFile);
  try {
    resetPassword(db, username, process.env.NEW_PASSWORD);
    console.log(`Password changed for "${username}". / تم تغيير كلمة المرور للمستخدم "${username}".`);
  } catch (e) {
    if (e.message === 'weak_password') console.error('The password must be at least 8 characters. / كلمة المرور يجب أن تكون 8 أحرف على الأقل.');
    else if (e.message === 'no_such_user') console.error(`No user named "${username}". / لا يوجد مستخدم بهذا الاسم.`);
    else console.error(e);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}
