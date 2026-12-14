import { badRequest, str } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { emit, toEnvelope } from '../lib/events.js';
import { nowIso } from '../lib/time.js';

/*
 * Integration with the rest of the platform.
 *
 * Inbound (POST /api/integration/inbound, HMAC-signed): master data is owned by the platform
 * master-data service and procurement; the Project Management module publishes project
 * references and asset hand-overs. Each event is applied idempotently (inbox_events).
 *
 * Outbound: maintenance.* events from the outbox (see lib/events.js), pulled through
 * GET /api/integration/events?after=<id> or pushed to INTEGRATION_OUTBOUND_URL.
 *
 * This module never creates or edits projects: it only stores project references so a
 * request or asset can point to a project.
 */

const upsertByRef = (db, table, ref, row) => {
  const existing = db.get(`SELECT id FROM ${table} WHERE external_ref = ?`, ref);
  if (existing) { db.update(table, existing.id, row); return { id: existing.id, created: false }; }
  return { id: db.insert(table, { ...row, external_ref: ref }), created: true };
};
const idByRef = (db, table, ref, field) => {
  const r = db.get(`SELECT id FROM ${table} WHERE external_ref = ?`, ref);
  if (!r) throw badRequest('errors.unknown_reference', { field });
  return r.id;
};

const HANDLERS = {
  'masterdata.company.upserted': (db, d) => upsertByRef(db, 'companies', d.ref, {
    code: d.code, name_ar: d.name_ar, name_en: d.name_en, name_ur: d.name_ur ?? null, source: 'master', active: d.active === false ? 0 : 1,
  }),
  'masterdata.branch.upserted': (db, d) => upsertByRef(db, 'branches', d.ref, {
    company_id: idByRef(db, 'companies', d.company_ref, 'company_ref'),
    code: d.code, name_ar: d.name_ar, name_en: d.name_en, name_ur: d.name_ur ?? null, type: d.type,
    city: d.city ?? null, lat: d.lat ?? null, lng: d.lng ?? null, source: 'master', active: d.active === false ? 0 : 1,
  }),
  'masterdata.location.upserted': (db, d) => upsertByRef(db, 'locations', d.ref, {
    branch_id: idByRef(db, 'branches', d.branch_ref, 'branch_ref'),
    code: d.code, name_ar: d.name_ar, name_en: d.name_en, name_ur: d.name_ur ?? null, kind: d.kind || 'zone',
  }),
  'masterdata.asset.upserted': (db, d) => upsertAsset(db, d, null),
  'masterdata.supplier.upserted': (db, d) => upsertByRef(db, 'suppliers', d.ref, {
    code: d.code, name_ar: d.name_ar, name_en: d.name_en, vat_number: d.vat_number ?? null, cr_number: d.cr_number ?? null,
    phone: d.phone ?? null, email: d.email ?? null, categories: Array.isArray(d.categories) ? d.categories.join(',') : d.categories ?? null,
    source: 'master', active: d.active === false ? 0 : 1,
  }),
  // Project Management module → maintenance
  'projects.project.upserted': (db, d) => {
    db.run(`INSERT INTO project_refs (ref, name, status, updated_at) VALUES (?,?,?,?)
      ON CONFLICT(ref) DO UPDATE SET name = excluded.name, status = excluded.status, updated_at = excluded.updated_at`,
    str(d.ref, 'ref', { max: 64 }), str(d.name, 'name', { max: 300 }), d.status ?? null, nowIso());
    return { ref: d.ref };
  },
  // A project delivered new equipment: it enters the maintenance asset register.
  'projects.asset.handed_over': (db, d) => {
    if (d.project_ref) HANDLERS['projects.project.upserted'](db, { ref: d.project_ref, name: d.project_name || d.project_ref, status: d.project_status });
    return upsertAsset(db, d, d.project_ref ?? null);
  },
};

function upsertAsset(db, d, projectRef) {
  const now = nowIso();
  const branchId = idByRef(db, 'branches', d.branch_ref, 'branch_ref');
  const row = {
    branch_id: branchId,
    location_id: d.location_ref ? idByRef(db, 'locations', d.location_ref, 'location_ref') : null,
    type_code: d.type_code, code: d.code, name: d.name,
    manufacturer: d.manufacturer ?? null, model: d.model ?? null, serial_no: d.serial_no ?? null,
    install_date: d.install_date ?? null, warranty_until: d.warranty_until ?? null,
    status: d.status || 'operational', source: 'master', updated_at: now,
  };
  if (projectRef) row.project_ref = projectRef;
  if (!db.get('SELECT 1 FROM asset_types WHERE code = ?', row.type_code)) throw badRequest('errors.invalid_value', { field: 'type_code' });
  const existing = db.get('SELECT id FROM assets WHERE external_ref = ?', d.ref);
  if (existing) { db.update('assets', existing.id, row); return { id: existing.id, created: false }; }
  return { id: db.insert('assets', { ...row, external_ref: d.ref, created_at: now }), created: true };
}

export const INBOUND_TYPES = Object.keys(HANDLERS);

export function handleInbound(ctx, evt) {
  const { db } = ctx;
  if (!evt || typeof evt.event_id !== 'string' || !evt.type || typeof evt.data !== 'object') throw badRequest('errors.invalid_event');
  const handler = HANDLERS[evt.type];
  if (!handler) throw badRequest('errors.unknown_event_type', { type: evt.type });
  return db.tx(() => {
    const seen = db.get('SELECT result FROM inbox_events WHERE event_id = ?', evt.event_id);
    if (seen) return { status: 'duplicate', result: JSON.parse(seen.result) };
    if (evt.data.ref === undefined && evt.type !== 'projects.project.upserted') throw badRequest('errors.required', { field: 'ref' });
    const result = handler(db, evt.data);
    db.insert('inbox_events', { event_id: evt.event_id, type: evt.type, received_at: nowIso(), result: JSON.stringify(result) });
    audit(db, { user: null, ip: ctx.ip }, `integration.${evt.type}`, 'integration', evt.event_id, null, { data: evt.data, result });
    if (evt.type === 'projects.asset.handed_over') {
      emit(db, 'maintenance.asset.registered', 'asset', result.id, { id: result.id, ref: evt.data.ref, project_ref: evt.data.project_ref ?? null });
    }
    return { status: 'applied', result };
  });
}

export function eventFeed(db, after = 0, limit = 100) {
  return db.all('SELECT * FROM outbox_events WHERE id > ? ORDER BY id LIMIT ?', Number(after) || 0, Math.min(Number(limit) || 100, 500)).map(toEnvelope);
}
