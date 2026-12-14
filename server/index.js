import http from 'node:http';
import { openDb } from './lib/db.js';
import { createApp } from './app.js';
import { startWorkers } from './workers.js';
import { config } from './config.js';

const db = openDb(config.dbFile);
if (!db.get('SELECT 1 FROM roles LIMIT 1')) {
  console.warn('Database is empty. Run `npm run seed` to load roles, permissions and demo data.');
}
const server = http.createServer(createApp(db));
if (config.workers) startWorkers(db);
server.listen(config.port, () => console.log(`Maintenance module listening on http://localhost:${config.port}`));

const shutdown = () => { server.close(() => { db.close(); process.exit(0); }); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
