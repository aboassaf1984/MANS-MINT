import { createHmac, timingSafeEqual } from 'node:crypto';
import { uuid } from './ids.js';
import { nowIso } from './time.js';
import { config } from '../config.js';

/**
 * Transactional outbox. Domain code calls emit() inside its transaction, so an event is
 * recorded if and only if the change is committed. Consumers (Project Management module,
 * BI, procurement) can pull GET /api/integration/events?after=<id> or receive pushes.
 */
export function emit(db, type, aggregateType, aggregateId, payload) {
  db.insert('outbox_events', {
    event_id: uuid(),
    type,
    aggregate_type: aggregateType,
    aggregate_id: String(aggregateId),
    payload_json: JSON.stringify(payload),
    occurred_at: nowIso(),
  });
}

export function signBody(body) {
  return 'sha256=' + createHmac('sha256', config.integration.secret).update(body).digest('hex');
}
export function verifySignature(body, header) {
  if (!header) return false;
  const expected = Buffer.from(signBody(body));
  const got = Buffer.from(String(header));
  return expected.length === got.length && timingSafeEqual(expected, got);
}

export function toEnvelope(row) {
  return {
    id: row.id,
    event_id: row.event_id,
    type: row.type,
    source: 'maintenance',
    aggregate: { type: row.aggregate_type, id: row.aggregate_id },
    occurred_at: row.occurred_at,
    data: JSON.parse(row.payload_json),
  };
}

/** Push unpublished events to the configured endpoint (at-least-once, ordered per batch). */
export async function publishPending(db, fetchImpl = fetch) {
  const url = config.integration.outboundUrl;
  if (!url) return 0;
  const rows = db.all(`SELECT * FROM outbox_events WHERE published_at IS NULL
      AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY id LIMIT 50`, nowIso());
  let sent = 0;
  for (const row of rows) {
    const body = JSON.stringify(toEnvelope(row));
    try {
      const r = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Signature': signBody(body), 'X-Event-Id': row.event_id },
        body,
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      db.run('UPDATE outbox_events SET published_at = ?, attempts = attempts + 1, last_error = NULL WHERE id = ?', nowIso(), row.id);
      sent++;
    } catch (e) {
      const attempts = row.attempts + 1;
      const delay = Math.min(3600, 2 ** attempts * 15) * 1000;
      db.run('UPDATE outbox_events SET attempts = ?, last_error = ?, next_attempt_at = ? WHERE id = ?',
        attempts, String(e.message).slice(0, 500), new Date(Date.now() + delay).toISOString(), row.id);
      break; // keep ordering: stop at first failure
    }
  }
  return sent;
}
