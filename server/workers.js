import { deliverQueued, setWake } from './lib/notify/index.js';
import { publishPending } from './lib/events.js';

/** Background delivery of notifications (email/WhatsApp) and outbound integration events. */
export function startWorkers(db) {
  let running = false, again = false;
  const tick = async () => {
    if (running) { again = true; return; }
    running = true;
    try {
      do { again = false; await deliverQueued(db); await publishPending(db); } while (again);
    } catch (e) { console.error('worker', e); }
    running = false;
  };
  setWake(() => setImmediate(tick));
  const timer = setInterval(tick, 15000);
  timer.unref();
  return () => clearInterval(timer);
}
