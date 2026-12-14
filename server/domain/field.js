import { mkdirSync, writeFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { authorize, can, has } from '../lib/rbac.js';
import { badRequest, conflict, forbidden, oneOf, num, str, HttpError } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { getSetting } from '../lib/settings.js';
import { nowIso, haversineM, localDate, localMidnight, DAY } from '../lib/time.js';
import { uuid } from '../lib/ids.js';
import { config } from '../config.js';
import { mustGet } from './common.js';
import * as wo from './workorders.js';
import { requestRes } from './requests.js';

// ───────────── Attendance ─────────────

/** Check-in / check-out with optional GPS. The nearest branch within the geofence is recorded. */
export function recordAttendance(ctx, body = {}, opId = null) {
  const { db, user } = ctx;
  authorize(user, 'attendance.record');
  const kind = oneOf(body.kind, 'kind', ['check_in', 'check_out']);
  const at = wo.effectiveTime(db, body.client_ts);
  const lat = num(body.lat, 'lat', { min: -90, max: 90, optional: true });
  const lng = num(body.lng, 'lng', { min: -180, max: 180, optional: true });
  let branchId = null, distance = null, within = null;
  if (lat !== null && lng !== null) {
    const fence = getSetting(db, 'attendance.geofence_m');
    let best = null;
    for (const b of db.all('SELECT id, lat, lng FROM branches WHERE active = 1 AND lat IS NOT NULL AND lng IS NOT NULL')) {
      const d = haversineM(lat, lng, b.lat, b.lng);
      if (!best || d < best.d) best = { id: b.id, d };
    }
    if (best) { branchId = best.id; distance = Math.round(best.d); within = best.d <= fence ? 1 : 0; }
  }
  return db.tx(() => {
    const id = db.insert('attendance', {
      user_id: user.id, kind, at, received_at: nowIso(), lat, lng, branch_id: branchId, distance_m: distance, within_geofence: within, op_id: opId,
    });
    audit(db, ctx, `attendance.${kind}`, 'attendance', id, null, { at, branch_id: branchId, within_geofence: within });
    return { id, kind, at, branch_id: branchId, distance_m: distance, within_geofence: within };
  });
}

export function attendanceStatus(db, userId) {
  const today = localDate(Date.now());
  const from = new Date(localMidnight(today)).toISOString();
  const rows = db.all('SELECT kind, at, branch_id, within_geofence FROM attendance WHERE user_id = ? AND at >= ? ORDER BY at', userId, from);
  const last = rows[rows.length - 1];
  return { date: today, checked_in: last?.kind === 'check_in', last: last ?? null, events: rows };
}

export function listAttendance(ctx, q = {}) {
  const { db, user } = ctx;
  authorize(user, 'attendance.view');
  const date = q.date || localDate(Date.now());
  const from = new Date(localMidnight(date)).toISOString();
  const to = new Date(localMidnight(date) + DAY).toISOString();
  const rows = db.all(`SELECT a.*, u.full_name FROM attendance a JOIN users u ON u.id = a.user_id
      WHERE a.at >= ? AND a.at < ? ORDER BY a.at`, from, to);
  // Limit to technicians in the viewer's team scope unless the grant is global.
  return rows.filter((r) => {
    const teams = db.all('SELECT team_id FROM team_members WHERE user_id = ?', r.user_id).map((x) => x.team_id);
    return r.user_id === user.id || teams.some((t) => can(user, 'attendance.view', { team_id: t })) || can(user, 'attendance.view', { branch_id: r.branch_id });
  });
}

// ───────────── Attachments ─────────────

const MIME_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf' };

function attachmentResource(ctx, entityType, entityId, forWrite) {
  const { db, user } = ctx;
  if (entityType === 'request') {
    const r = mustGet(db, 'SELECT * FROM requests WHERE id = ?', entityId);
    const perm = forWrite ? 'request.create' : 'request.view';
    if (!can(user, perm, requestRes(r))) {
      // Anyone who can see the resulting work order may view request photos.
      const w = db.get('SELECT * FROM work_orders WHERE request_id = ?', entityId);
      if (forWrite || !w || !can(user, 'wo.view', wo.woRes(db, w))) throw forbidden();
    }
    if (forWrite && !['submitted', 'pending_finance', 'pending_pm'].includes(r.status)) throw conflict('errors.invalid_state');
    return;
  }
  if (entityType === 'work_order' || entityType === 'task') {
    let w, t;
    if (entityType === 'task') {
      t = mustGet(db, 'SELECT * FROM tasks WHERE id = ?', entityId);
      w = mustGet(db, 'SELECT * FROM work_orders WHERE id = ?', t.work_order_id);
    } else w = mustGet(db, 'SELECT * FROM work_orders WHERE id = ?', entityId);
    const res = wo.woRes(db, w);
    if (!forWrite) { if (!can(user, 'wo.view', res)) throw forbidden(); return; }
    if (['closed', 'cancelled'].includes(w.status)) throw conflict('errors.invalid_state');
    if (t) {
      if (!can(user, 'task.update', { ...res, assignee_ids: [t.assignee_id] }) && !can(user, 'wo.manage_costs', res)) throw forbidden();
    } else if (!can(user, 'wo.add_material', res) && !can(user, 'wo.manage_costs', res)) throw forbidden();
    return;
  }
  if (entityType === 'attendance') {
    const a = mustGet(db, 'SELECT * FROM attendance WHERE id = ?', entityId);
    if (forWrite ? a.user_id !== user.id : a.user_id !== user.id && !has(user, 'attendance.view')) throw forbidden();
    return;
  }
  if (entityType === 'quotation') {
    mustGet(db, 'SELECT id FROM quotations WHERE id = ?', entityId);
    if (!has(user, forWrite ? 'quotation.manage' : 'quotation.view')) throw forbidden();
    return;
  }
  throw badRequest('errors.invalid_value', { field: 'entity_type' });
}

export function uploadAttachment(ctx, { entityType, entityId, kind, filename, mime, data, opId }) {
  const { db, user } = ctx;
  if (opId) {
    const existing = db.get('SELECT id FROM attachments WHERE op_id = ?', opId);
    if (existing) return { id: existing.id, duplicate: true };
  }
  if (!MIME_EXT[mime]) throw new HttpError(415, 'errors.unsupported_file_type');
  if (!data?.length) throw badRequest('errors.empty_file');
  if (data.length > config.maxUploadBytes) throw new HttpError(413, 'errors.payload_too_large');
  if (!sniff(data, mime)) throw new HttpError(415, 'errors.unsupported_file_type');
  let id = Number(entityId);
  // An offline selfie refers to its check-in by the check-in's op id (the record id is not known on the device).
  if (entityType === 'attendance' && !/^\d+$/.test(String(entityId))) {
    id = db.get('SELECT id FROM attendance WHERE op_id = ? AND user_id = ?', String(entityId), user.id)?.id;
    if (!id) throw badRequest('errors.invalid_value', { field: 'entity_id' });
  }
  if (!Number.isInteger(id)) throw badRequest('errors.invalid_value', { field: 'entity_id' });
  attachmentResource(ctx, entityType, id, true);
  const k = oneOf(kind || 'photo', 'kind', ['photo', 'before', 'after', 'document', 'selfie']);
  const now = new Date();
  const rel = join(String(now.getUTCFullYear()), String(now.getUTCMonth() + 1).padStart(2, '0'), uuid() + MIME_EXT[mime]);
  const abs = join(config.uploadDir, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, data);
  const safeName = (str(filename, 'filename', { optional: true, max: 200 }) || `file${MIME_EXT[mime]}`).replace(/[^\p{L}\p{N}._ -]/gu, '_');
  return db.tx(() => {
    const aid = db.insert('attachments', {
      entity_type: entityType, entity_id: id, kind: k, filename: safeName || 'file' + extname(rel), mime, size: data.length,
      storage_path: rel, uploaded_by: user.id, op_id: opId, created_at: now.toISOString(),
    });
    if (entityType === 'attendance') db.run('UPDATE attendance SET photo_id = ? WHERE id = ?', aid, id);
    audit(db, ctx, 'attachment.upload', entityType, id, null, { attachment_id: aid, filename: safeName, size: data.length, kind: k });
    return { id: aid };
  });
}

/** Magic-number check so a renamed executable can't be uploaded as an image. */
function sniff(buf, mime) {
  const h = buf.subarray(0, 12);
  if (mime === 'image/jpeg') return h[0] === 0xff && h[1] === 0xd8;
  if (mime === 'image/png') return h[0] === 0x89 && h.toString('latin1', 1, 4) === 'PNG';
  if (mime === 'image/webp') return h.toString('latin1', 0, 4) === 'RIFF' && h.toString('latin1', 8, 12) === 'WEBP';
  if (mime === 'application/pdf') return h.toString('latin1', 0, 4) === '%PDF';
  return false;
}

export function getAttachment(ctx, id) {
  const a = mustGet(ctx.db, 'SELECT * FROM attachments WHERE id = ?', id);
  attachmentResource(ctx, a.entity_type, a.entity_id, false);
  return { ...a, abs: join(config.uploadDir, a.storage_path) };
}

// ───────────── Offline sync ─────────────

/**
 * Apply a batch of queued operations from a technician device.
 * Each op: { op_id (uuid), kind, payload, client_ts }. Ops are idempotent by op_id, applied in order,
 * each in its own transaction. A rejected op (e.g. task reassigned meanwhile) does not block the rest.
 */
const OPS = {
  'attendance.check_in': (ctx, p, op) => recordAttendance(ctx, { ...p, kind: 'check_in', client_ts: op.client_ts }, op.op_id),
  'attendance.check_out': (ctx, p, op) => recordAttendance(ctx, { ...p, kind: 'check_out', client_ts: op.client_ts }, op.op_id),
  'task.accept': (ctx, p, op) => wo.acceptTask(ctx, p.task_id, { client_ts: op.client_ts }),
  'task.decline': (ctx, p, op) => wo.declineTask(ctx, p.task_id, { ...p, client_ts: op.client_ts }),
  'task.depart': (ctx, p, op) => wo.departTask(ctx, p.task_id, { client_ts: op.client_ts }),
  'task.arrive': (ctx, p, op) => wo.arriveTask(ctx, p.task_id, { ...p, client_ts: op.client_ts }),
  'task.start': (ctx, p, op) => wo.startTask(ctx, p.task_id, { ...p, client_ts: op.client_ts }),
  'task.progress': (ctx, p) => wo.updateProgress(ctx, p.task_id, p),
  'task.complete': (ctx, p, op) => wo.completeTask(ctx, p.task_id, { ...p, client_ts: op.client_ts }),
  'material.add': (ctx, p) => wo.addMaterial(ctx, p.work_order_id, p),
};
export const OP_KINDS = Object.keys(OPS);

export function applyOps(ctx, ops) {
  const { db, user } = ctx;
  if (!Array.isArray(ops) || ops.length > 200) throw badRequest('errors.invalid_value', { field: 'ops' });
  const results = [];
  for (const op of ops) {
    if (!op || typeof op.op_id !== 'string' || op.op_id.length < 8 || op.op_id.length > 64) {
      results.push({ op_id: op?.op_id ?? null, status: 'rejected', error: 'errors.invalid_value' });
      continue;
    }
    const prev = db.get('SELECT * FROM client_ops WHERE op_id = ?', op.op_id);
    if (prev) {
      if (prev.user_id !== user.id) { results.push({ op_id: op.op_id, status: 'rejected', error: 'errors.forbidden' }); continue; }
      results.push({ op_id: op.op_id, status: 'duplicate', original_status: prev.status, result: prev.result_json ? JSON.parse(prev.result_json) : null });
      continue;
    }
    const fn = OPS[op.kind];
    let status, result = null, error = null, details;
    if (!fn) { status = 'rejected'; error = 'errors.unknown_operation'; }
    else {
      try {
        result = db.tx(() => fn(ctx, op.payload || {}, op));
        status = 'applied';
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        status = 'rejected'; error = e.code; details = e.details;
      }
    }
    // Rejections caused by validation are final (the user is told); record them so retries don't loop.
    db.run('INSERT INTO client_ops (op_id, user_id, kind, status, result_json, received_at) VALUES (?,?,?,?,?,?)',
      op.op_id, user.id, String(op.kind), status, JSON.stringify(result ?? { error, details }), nowIso());
    results.push({ op_id: op.op_id, status, result, error, details });
  }
  return { results };
}
