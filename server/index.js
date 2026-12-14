import http from 'node:http';
import { openDb } from './lib/db.js';
import { createApp } from './app.js';
import { startWorkers } from './workers.js';
import { config } from './config.js';

const db = openDb(config.dbFile);
if (!db.get('SELECT 1 FROM roles LIMIT 1')) {
  if (process.env.ADMIN_PASSWORD) {
    // First start on a server: create an empty system with one admin account.
    const { initEmptySystem } = await import('./db/fresh.js');
    initEmptySystem(db, { username: process.env.ADMIN_USERNAME || 'admin', password: process.env.ADMIN_PASSWORD });
    console.log(`Empty system created. Sign in as "${process.env.ADMIN_USERNAME || 'admin'}" with ADMIN_PASSWORD.`);
  } else {
    console.warn('Database is empty. Run `npm run seed` for demo data, or set ADMIN_PASSWORD to start an empty system.');
  }
}
if (process.env.RESET_ADMIN_PASSWORD) {
  // Recovery on a server without a shell: set RESET_ADMIN_PASSWORD, restart, sign in, then remove the variable.
  const { resetPassword } = await import('./db/reset-password.js');
  const name = process.env.ADMIN_USERNAME || 'admin';
  try { resetPassword(db, name, process.env.RESET_ADMIN_PASSWORD); console.warn(`Password of "${name}" was reset from RESET_ADMIN_PASSWORD. Remove that variable now.`); } catch (e) { console.error('RESET_ADMIN_PASSWORD failed:', e.message); }
}
const server = http.createServer(createApp(db));
if (config.workers) startWorkers(db);
server.listen(config.port, () => console.log(`Maintenance module listening on http://localhost:${config.port}`));

const shutdown = () => { server.close(() => { db.close(); process.exit(0); }); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
