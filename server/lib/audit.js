import { nowIso } from './time.js';

const SECRET_FIELDS = new Set(['password', 'password_hash', 'token']);
const clean = (o) => {
  if (o === null || o === undefined) return null;
  return JSON.stringify(o, (k, v) => (SECRET_FIELDS.has(k) ? '***' : v));
};

/** Append-only audit trail. Called inside the same transaction as the change it records. */
export function audit(db, ctx, action, entityType, entityId, before = null, after = null) {
  db.insert('audit_log', {
    at: nowIso(),
    actor_id: ctx?.user?.id ?? null,
    action,
    entity_type: entityType,
    entity_id: entityId === null || entityId === undefined ? null : String(entityId),
    before_json: clean(before),
    after_json: clean(after),
    ip: ctx?.ip ?? null,
  });
}
