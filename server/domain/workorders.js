import { authorize, can, scopeFilter, usersWithPermission } from '../lib/rbac.js';
import { badRequest, conflict, forbidden, str, int, num, oneOf, isoDate } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { emit } from '../lib/events.js';
import { notify } from '../lib/notify/index.js';
import { getSetting } from '../lib/settings.js';
import { nowIso, localDate, haversineM } from '../lib/time.js';
import { t, LOCALES } from '../lib/i18n.js';
import { toHalalas, toSar } from '../lib/money.js';
import { mustGet, names, branchNames } from './common.js';

/*
 * Work order lifecycle
 *   open ─assign─► scheduled ─tech starts─► in_progress ─all tasks done─► completed
 *   completed ─TL approves─► pending_confirmation ─requester confirms + rates─► closed
 *   completed ─TL rejects─► in_progress ;  pending_confirmation ─requester disputes─► in_progress
 * Cost overrun (actual > approved budget × (1+tolerance)) sets overrun_status = pending and blocks
 * completion approval until the Projects Manager decides.
 *
 * Task lifecycle (one active task per work order at a time):
 *   assigned ─accept─► accepted ─start─► in_progress ─complete─► completed
 *   assigned/accepted ─decline─► declined (work order back to open) ; any active ─reassign─► reassigned
 * Field timeline recorded on the task: departed_at (on the way) → arrived_at (GPS vs site) → started_at
 * (diagnosis + "before" photo) → completed_at ("after" photo). A crew = one lead task + helper tasks;
 * the lead's completion completes the work order and the helpers' tasks.
 */

const ACTIVE_TASK = ['assigned', 'accepted', 'in_progress'];

export function woRes(db, wo) {
  const assignees = db.all(`SELECT DISTINCT assignee_id FROM tasks WHERE work_order_id = ? AND status IN ('assigned','accepted','in_progress','completed')`, wo.id)
    .map((r) => r.assignee_id);
  return { company_id: wo.company_id, branch_id: wo.branch_id, team_id: wo.team_id, owner_id: wo.requester_id, assignee_ids: assignees };
}
const taskRes = (t, wo) => ({ company_id: wo.company_id, branch_id: wo.branch_id, team_id: wo.team_id, assignee_ids: [t.assignee_id] });

const WO_COLS = { company: 'wo.company_id', branch: 'wo.branch_id', team: 'wo.team_id', owner: 'wo.requester_id',
  assigned: (ph) => `EXISTS (SELECT 1 FROM tasks tk WHERE tk.work_order_id = wo.id AND tk.assignee_id = ${ph} AND tk.status <> 'reassigned')` };

export function mapWo(w) {
  const out = {
    ...w,
    branch_name: names(w, 'branch_name'),
    approved_budget: toSar(w.approved_budget),
    actual_cost: toSar(w.actual_cost),
    overrun_amount: toSar(w.overrun_amount),
  };
  for (const k of ['branch_name_ar', 'branch_name_en', 'branch_name_ur']) delete out[k];
  return out;
}

export function listWorkOrders(ctx, q = {}) {
  const { db, user } = ctx;
  const f = scopeFilter(user, 'wo.view', WO_COLS);
  const where = [f.sql]; const params = [...f.params];
  if (q.status) { const s = q.status.split(','); where.push(`wo.status IN (${s.map(() => '?').join(',')})`); params.push(...s); }
  if (q.branch_id) { where.push('wo.branch_id = ?'); params.push(Number(q.branch_id)); }
  if (q.team_id) { where.push('wo.team_id = ?'); params.push(Number(q.team_id)); }
  if (q.asset_id) { where.push('wo.asset_id = ?'); params.push(Number(q.asset_id)); }
  if (q.priority) { where.push('wo.priority = ?'); params.push(q.priority); }
  if (q.overrun === '1') where.push(`wo.overrun_status = 'pending'`);
  if (q.q) { where.push('(wo.number LIKE ? OR wo.title LIKE ?)'); params.push(`%${q.q}%`, `%${q.q}%`); }
  const limit = Math.min(Number(q.limit) || 50, 200), offset = Number(q.offset) || 0;
  const rows = db.all(`SELECT wo.*, b.name_ar AS branch_name_ar, b.name_en AS branch_name_en, b.name_ur AS branch_name_ur,
        (SELECT u.full_name FROM tasks tk JOIN users u ON u.id = tk.assignee_id WHERE tk.work_order_id = wo.id AND tk.status IN ('assigned','accepted','in_progress','completed') ORDER BY tk.id DESC LIMIT 1) AS technician_name,
        a.name AS asset_name
      FROM work_orders wo JOIN branches b ON b.id = wo.branch_id LEFT JOIN assets a ON a.id = wo.asset_id
      WHERE ${where.join(' AND ')} ORDER BY wo.id DESC LIMIT ? OFFSET ?`, ...params, limit, offset);
  const total = db.get(`SELECT COUNT(*) AS n FROM work_orders wo WHERE ${where.join(' AND ')}`, ...params).n;
  return { total, items: rows.map(mapWo) };
}

export function getWorkOrderView(ctx, id) {
  const { db, user } = ctx;
  const wo = mustGet(db, `SELECT wo.*, b.name_ar AS branch_name_ar, b.name_en AS branch_name_en, b.name_ur AS branch_name_ur,
      a.name AS asset_name, a.code AS asset_code, r.number AS request_number, r.description, r.project_ref, u.full_name AS requester_name,
      l.name_ar AS location_name_ar, l.name_en AS location_name_en, l.name_ur AS location_name_ur
    FROM work_orders wo JOIN branches b ON b.id = wo.branch_id JOIN requests r ON r.id = wo.request_id
    JOIN users u ON u.id = wo.requester_id LEFT JOIN assets a ON a.id = wo.asset_id LEFT JOIN locations l ON l.id = wo.location_id
    WHERE wo.id = ?`, id);
  const res = woRes(db, wo);
  authorize(user, 'wo.view', res);
  const tasks = db.all(`SELECT t.*, u.full_name AS assignee_name FROM tasks t JOIN users u ON u.id = t.assignee_id WHERE work_order_id = ? ORDER BY t.id`, id);
  const materials = db.all(`SELECT m.*, mt.code AS material_code, mt.name_ar, mt.name_en, mt.name_ur, mt.unit, u.full_name AS added_by_name
      FROM wo_materials m LEFT JOIN materials mt ON mt.id = m.material_id JOIN users u ON u.id = m.added_by WHERE work_order_id = ? ORDER BY m.id`, id)
    .map((m) => ({ ...m, name: names(m), unit_cost: toSar(m.unit_cost), total: toSar(Math.round(m.unit_cost * m.qty)) }));
  const labor = db.all(`SELECT le.*, u.full_name AS user_name FROM labor_entries le JOIN users u ON u.id = le.user_id WHERE work_order_id = ? ORDER BY le.id`, id)
    .map((l) => ({ ...l, hourly_rate: toSar(l.hourly_rate), cost: toSar(Math.round((l.minutes / 60) * l.hourly_rate)) }));
  const costLines = db.all('SELECT * FROM cost_lines WHERE work_order_id = ? ORDER BY id', id).map((c) => ({ ...c, amount: toSar(c.amount) }));
  const attachments = db.all(`SELECT id, entity_type, entity_id, kind, filename, mime, size, created_at FROM attachments
      WHERE (entity_type = 'work_order' AND entity_id = ?) OR (entity_type = 'task' AND entity_id IN (SELECT id FROM tasks WHERE work_order_id = ?))
         OR (entity_type = 'request' AND entity_id = ?) ORDER BY id`, id, id, wo.request_id);
  const rating = db.get('SELECT r.*, u.full_name AS rated_by_name FROM ratings r JOIN users u ON u.id = r.rated_by WHERE work_order_id = ?', id);
  const vatPct = getSetting(db, 'finance.vat_pct');
  const allowed = {
    assign: ['open', 'scheduled', 'in_progress'].includes(wo.status) && can(user, 'wo.assign', res),
    manage_costs: !['closed', 'cancelled'].includes(wo.status) && can(user, 'wo.manage_costs', res),
    add_material: !['closed', 'cancelled', 'pending_confirmation'].includes(wo.status) && can(user, 'wo.add_material', res),
    approve_completion: wo.status === 'completed' && can(user, 'wo.approve_completion', res),
    decide_overrun: wo.overrun_status === 'pending' && can(user, 'wo.approve_overrun', res),
    confirm: wo.status === 'pending_confirmation' && can(user, 'wo.confirm', res),
    cancel: ['open', 'scheduled'].includes(wo.status) && can(user, 'wo.cancel', res),
    upload: !['closed', 'cancelled'].includes(wo.status) && (can(user, 'wo.add_material', res) || can(user, 'wo.manage_costs', res)),
  };
  const out = mapWo(wo);
  out.location_name = names(wo, 'location_name');
  for (const k of ['location_name_ar', 'location_name_en', 'location_name_ur']) delete out[k];
  return {
    ...out,
    vat_pct: vatPct,
    vat_amount: toSar(Math.round(wo.actual_cost * vatPct / 100)),
    total_with_vat: toSar(Math.round(wo.actual_cost * (1 + vatPct / 100))),
    tasks, materials, labor, cost_lines: costLines, attachments, rating: rating ?? null, allowed,
  };
}

function loadWo(db, id) { return mustGet(db, 'SELECT * FROM work_orders WHERE id = ?', id); }
function loadTask(db, id) {
  const t = mustGet(db, 'SELECT * FROM tasks WHERE id = ?', id);
  return { t, wo: loadWo(db, t.work_order_id) };
}
function touchWo(db, id, patch) { db.update('work_orders', id, { ...patch, updated_at: nowIso() }); }

function isTechnician(db, userId) {
  return !!db.get(`SELECT 1 FROM users u JOIN user_roles ur ON ur.user_id = u.id WHERE u.id = ? AND u.active = 1 AND ur.role_code = 'technician'`, userId);
}

/** Assign (or reassign) a work order to a technician. Used by manual dispatch and by the scheduler. */
export function assignWorkOrder(ctx, id, body) {
  const { db, user } = ctx;
  return db.tx(() => {
    const wo = loadWo(db, id);
    authorize(user, 'wo.assign', woRes(db, wo));
    if (!['open', 'scheduled', 'in_progress'].includes(wo.status)) throw conflict('errors.invalid_state');
    const techId = int(body.technician_id, 'technician_id');
    if (!isTechnician(db, techId)) throw badRequest('errors.not_a_technician', { field: 'technician_id' });
    // Optional crew: helpers work under the lead technician; only the lead closes the work order.
    if (body.helper_ids !== undefined && body.helper_ids !== null && !Array.isArray(body.helper_ids)) throw badRequest('errors.invalid_value', { field: 'helper_ids' });
    const helperIds = [...new Set((body.helper_ids || []).map((x) => int(x, 'helper_ids')))].filter((x) => x !== techId);
    if (helperIds.length > 10) throw badRequest('errors.invalid_value', { field: 'helper_ids' });
    for (const hId of helperIds) if (!isTechnician(db, hId)) throw badRequest('errors.not_a_technician', { field: 'helper_ids' });
    const start = isoDate(body.planned_start, 'planned_start', { optional: true });
    let end = isoDate(body.planned_end, 'planned_end', { optional: true });
    if (start && !end) end = new Date(Date.parse(start) + wo.estimated_minutes * 60000).toISOString();
    if (start && end && end <= start) throw badRequest('errors.end_before_start', { field: 'planned_end' });
    const now = nowIso();
    const active = db.all(`SELECT * FROM tasks WHERE work_order_id = ? AND status IN ('assigned','accepted','in_progress')`, id);
    const crew = [techId, ...helperIds];
    for (const t of active) {
      db.update('tasks', t.id, { status: 'reassigned', updated_at: now });
      closeOpenLabor(ctx, t, wo, now);
      if (!crew.includes(t.assignee_id)) notify(db, [t.assignee_id], 'task_unassigned', { number: wo.number }, { type: 'task', id: t.id });
    }
    const travel = int(body.travel_minutes, 'travel_minutes', { min: 0, optional: true });
    const newTask = (uid, role) => {
      const memberTeam = db.get('SELECT team_id FROM team_members WHERE user_id = ? ORDER BY team_id = ? DESC LIMIT 1', uid, wo.team_id);
      return db.insert('tasks', {
        work_order_id: id, assignee_id: uid, team_id: memberTeam?.team_id ?? wo.team_id, status: 'assigned', role,
        planned_start: start, planned_end: end, travel_minutes: travel, assigned_by: user.id, created_at: now, updated_at: now,
      });
    };
    const taskId = newTask(techId, 'lead');
    const helperTasks = helperIds.map((uid) => ({ uid, id: newTask(uid, 'helper') }));
    const patch = { planned_start: start, planned_end: end };
    if (wo.status === 'open') patch.status = 'scheduled';
    touchWo(db, id, patch);
    audit(db, ctx, active.length ? 'work_order.reassign' : 'work_order.assign', 'work_order', id,
      { status: wo.status, tasks: active.map((t) => ({ id: t.id, assignee_id: t.assignee_id })) },
      { ...patch, task_id: taskId, technician_id: techId, helper_ids: helperIds });
    emit(db, 'maintenance.work_order.scheduled', 'work_order', id, { id, number: wo.number, technician_id: techId, helper_ids: helperIds, planned_start: start, planned_end: end });
    const startLocal = start ? `${localDate(Date.parse(start))} ${new Date(Date.parse(start) + 3 * 3600000).toISOString().slice(11, 16)}` : '-';
    notify(db, [techId], 'task_assigned', { number: wo.number, branch: branchNames(db, wo.branch_id), start: startLocal }, { type: 'task', id: taskId });
    for (const ht of helperTasks) notify(db, [ht.uid], 'task_assigned', { number: wo.number, branch: branchNames(db, wo.branch_id), start: startLocal }, { type: 'task', id: ht.id });
    return { task_id: taskId, helper_task_ids: helperTasks.map((x) => x.id) };
  });
}

// ───────────── Technician task actions (also replayed from the offline queue) ─────────────

function assertTaskActor(ctx, t, wo) {
  if (!can(ctx.user, 'task.update', taskRes(t, wo))) throw forbidden();
}

/** Client timestamps (offline actions) are accepted within a bounded window. */
export function effectiveTime(db, clientTs, notBefore = null) {
  if (!clientTs) return nowIso();
  const ms = Date.parse(clientTs);
  if (Number.isNaN(ms)) throw badRequest('errors.invalid_date', { field: 'client_ts' });
  const maxBack = getSetting(db, 'attendance.max_backdate_hours') * 3600000;
  if (ms > Date.now() + 5 * 60000 || ms < Date.now() - maxBack) throw badRequest('errors.timestamp_out_of_range', { field: 'client_ts' });
  // An offline action cannot precede the record it acts on (e.g. a task created later).
  const floor = notBefore ? Date.parse(notBefore) : -Infinity;
  return new Date(Math.max(floor, Math.min(ms, Date.now()))).toISOString();
}

export function acceptTask(ctx, taskId, body = {}) {
  const { db } = ctx;
  return db.tx(() => {
    const { t, wo } = loadTask(db, taskId);
    assertTaskActor(ctx, t, wo);
    if (t.status === 'accepted') return { task_id: t.id, status: t.status };
    if (t.status !== 'assigned') throw conflict('errors.task_not_active', { status: t.status });
    const at = effectiveTime(db, body.client_ts, t.created_at);
    db.update('tasks', t.id, { status: 'accepted', accepted_at: at, updated_at: nowIso() });
    audit(db, ctx, 'task.accept', 'task', t.id, { status: t.status }, { status: 'accepted', at });
    return { task_id: t.id, status: 'accepted' };
  });
}

function optCoord(body) {
  const lat = num(body.lat, 'lat', { min: -90, max: 90, optional: true });
  const lng = num(body.lng, 'lng', { min: -180, max: 180, optional: true });
  return lat !== null && lng !== null ? { lat, lng } : null;
}

/** Technician leaves for the site. Accepts the task if it was not accepted yet; tells the requester. */
export function departTask(ctx, taskId, body = {}) {
  const { db } = ctx;
  return db.tx(() => {
    const { t, wo } = loadTask(db, taskId);
    assertTaskActor(ctx, t, wo);
    if (t.departed_at && ['accepted', 'in_progress'].includes(t.status)) return { task_id: t.id, status: t.status, departed_at: t.departed_at };
    if (!['assigned', 'accepted'].includes(t.status)) throw conflict('errors.task_not_active', { status: t.status });
    const at = effectiveTime(db, body.client_ts, t.accepted_at ?? t.created_at);
    db.update('tasks', t.id, { status: 'accepted', accepted_at: t.accepted_at ?? at, departed_at: at, updated_at: nowIso() });
    audit(db, ctx, 'task.depart', 'task', t.id, { status: t.status }, { status: 'accepted', departed_at: at });
    if (t.role === 'lead') {
      notify(db, [wo.requester_id], 'tech_on_the_way', { number: wo.number, technician: ctx.user.full_name }, { type: 'work_order', id: wo.id });
    }
    return { task_id: t.id, status: 'accepted', departed_at: at };
  });
}

/** Technician reached the site: GPS is checked against the branch location. */
export function arriveTask(ctx, taskId, body = {}) {
  const { db } = ctx;
  return db.tx(() => {
    const { t, wo } = loadTask(db, taskId);
    assertTaskActor(ctx, t, wo);
    if (t.arrived_at) return { task_id: t.id, status: t.status, arrived_at: t.arrived_at };
    if (!['assigned', 'accepted', 'in_progress'].includes(t.status)) throw conflict('errors.task_not_active', { status: t.status });
    const at = effectiveTime(db, body.client_ts, t.departed_at ?? t.accepted_at ?? t.created_at);
    const pos = optCoord(body);
    let distance = null;
    if (pos) {
      const b = db.get('SELECT lat, lng FROM branches WHERE id = ?', wo.branch_id);
      if (b?.lat != null) distance = Math.round(haversineM(pos.lat, pos.lng, b.lat, b.lng));
    }
    const patch = {
      status: t.status === 'assigned' ? 'accepted' : t.status, accepted_at: t.accepted_at ?? at, departed_at: t.departed_at,
      arrived_at: at, arrival_lat: pos?.lat ?? null, arrival_lng: pos?.lng ?? null, arrival_distance_m: distance, updated_at: nowIso(),
    };
    db.update('tasks', t.id, patch);
    audit(db, ctx, 'task.arrive', 'task', t.id, { status: t.status }, { arrived_at: at, distance_m: distance });
    return { task_id: t.id, status: patch.status, arrived_at: at, distance_m: distance };
  });
}

export function declineTask(ctx, taskId, body = {}) {
  const { db } = ctx;
  const reason = str(body.reason, 'reason', { max: 500 });
  return db.tx(() => {
    const { t, wo } = loadTask(db, taskId);
    assertTaskActor(ctx, t, wo);
    if (!['assigned', 'accepted'].includes(t.status)) throw conflict('errors.task_not_active', { status: t.status });
    db.update('tasks', t.id, { status: 'declined', decline_reason: reason, updated_at: nowIso() });
    if (t.role === 'lead') {
      // Without a lead the crew cannot work: helpers are released and the job goes back to dispatch.
      for (const ht of db.all(`SELECT * FROM tasks WHERE work_order_id = ? AND role = 'helper' AND status IN ('assigned','accepted')`, wo.id)) {
        db.update('tasks', ht.id, { status: 'cancelled', updated_at: nowIso() });
        notify(db, [ht.assignee_id], 'task_unassigned', { number: wo.number }, { type: 'task', id: ht.id });
      }
      if (wo.status === 'scheduled') touchWo(db, wo.id, { status: 'open', planned_start: null, planned_end: null });
    }
    audit(db, ctx, 'task.decline', 'task', t.id, { status: t.status }, { status: 'declined', reason });
    notify(db, usersWithPermission(db, 'wo.assign', woRes(db, wo)), 'task_declined',
      { number: wo.number, technician: ctx.user.full_name, reason }, { type: 'work_order', id: wo.id });
    return { task_id: t.id, status: 'declined' };
  });
}

export function startTask(ctx, taskId, body = {}) {
  const { db } = ctx;
  return db.tx(() => {
    const { t, wo } = loadTask(db, taskId);
    assertTaskActor(ctx, t, wo);
    if (t.status === 'in_progress') return { task_id: t.id, status: t.status };
    if (!['assigned', 'accepted'].includes(t.status)) throw conflict('errors.task_not_active', { status: t.status });
    // Problem documentation before work begins (lead technician): what was found + a "before" photo.
    const diagnosis = str(body.diagnosis, 'diagnosis', { optional: true, max: 2000 });
    if (t.role === 'lead') {
      if (getSetting(db, 'field.require_diagnosis') && !diagnosis) throw badRequest('errors.diagnosis_required', { field: 'diagnosis' });
      if (getSetting(db, 'field.require_before_photo')) {
        const n = db.get(`SELECT COUNT(*) AS n FROM attachments WHERE entity_type = 'task' AND entity_id = ? AND kind = 'before'`, t.id).n;
        if (!n) throw badRequest('errors.before_photo_required', { field: 'photos' });
      }
    }
    const at = effectiveTime(db, body.client_ts, t.arrived_at ?? t.accepted_at ?? t.created_at);
    db.update('tasks', t.id, {
      status: 'in_progress', accepted_at: t.accepted_at ?? at, arrived_at: t.arrived_at ?? at, started_at: at,
      diagnosis: diagnosis ?? t.diagnosis, updated_at: nowIso(),
    });
    const patch = { status: 'in_progress' };
    if (!wo.started_at) patch.started_at = at;
    touchWo(db, wo.id, patch);
    audit(db, ctx, 'task.start', 'task', t.id, { status: t.status }, { status: 'in_progress', at, diagnosis });
    emit(db, 'maintenance.work_order.started', 'work_order', wo.id, { id: wo.id, number: wo.number, started_at: at });
    return { task_id: t.id, status: 'in_progress' };
  });
}

export function updateProgress(ctx, taskId, body = {}) {
  const { db } = ctx;
  return db.tx(() => {
    const { t, wo } = loadTask(db, taskId);
    assertTaskActor(ctx, t, wo);
    if (!ACTIVE_TASK.includes(t.status)) throw conflict('errors.task_not_active', { status: t.status });
    const pct = int(body.progress_pct, 'progress_pct', { min: 0, max: 100, optional: true });
    const notes = str(body.notes, 'notes', { optional: true, max: 2000 });
    const patch = { updated_at: nowIso() };
    if (pct !== null) patch.progress_pct = pct;
    if (notes) patch.notes = notes;
    db.update('tasks', t.id, patch);
    audit(db, ctx, 'task.progress', 'task', t.id, { progress_pct: t.progress_pct, notes: t.notes }, patch);
    return { task_id: t.id, progress_pct: patch.progress_pct ?? t.progress_pct };
  });
}

function hourlyRate(db, userId) {
  const u = db.get('SELECT hourly_rate FROM users WHERE id = ?', userId);
  return u?.hourly_rate ?? toHalalas(getSetting(db, 'labor.default_hourly_rate'));
}

function closeOpenLabor(ctx, t, wo, endAt) {
  if (!t.started_at || t.status !== 'in_progress') return;
  addLaborInternal(ctx, wo, { task_id: t.id, user_id: t.assignee_id, started_at: t.started_at, ended_at: endAt });
}

function addLaborInternal(ctx, wo, { task_id, user_id, started_at, ended_at }) {
  const { db } = ctx;
  const minutes = Math.max(0, Math.round((Date.parse(ended_at) - Date.parse(started_at)) / 60000));
  const rate = hourlyRate(db, user_id);
  const now = nowIso();
  const id = db.insert('labor_entries', { work_order_id: wo.id, task_id, user_id, started_at, ended_at, minutes, hourly_rate: rate, created_at: now });
  const name = db.get('SELECT full_name FROM users WHERE id = ?', user_id)?.full_name;
  db.insert('cost_lines', {
    work_order_id: wo.id, type: 'labor', source_table: 'labor_entries', source_id: id,
    description: `${name} · ${minutes} min`, amount: Math.round((minutes / 60) * rate), created_by: ctx.user.id, created_at: now,
  });
  recomputeCost(ctx, wo.id);
  return id;
}

export function completeTask(ctx, taskId, body = {}) {
  const { db } = ctx;
  return db.tx(() => {
    const { t, wo } = loadTask(db, taskId);
    assertTaskActor(ctx, t, wo);
    if (t.status === 'completed') return { task_id: t.id, status: 'completed' };
    if (!['accepted', 'in_progress'].includes(t.status)) throw conflict('errors.task_not_active', { status: t.status });
    const notes = str(body.notes, 'notes', { max: 2000 });
    if (t.role === 'lead' && getSetting(db, 'completion.require_photo')) {
      const photos = db.get(`SELECT COUNT(*) AS n FROM attachments WHERE (entity_type = 'task' AND entity_id = ? AND kind IN ('after','photo'))
          OR (entity_type = 'work_order' AND entity_id = ? AND uploaded_by = ?)`, t.id, wo.id, t.assignee_id).n;
      if (!photos) throw badRequest('errors.photo_required', { field: 'photos' });
    }
    const at = effectiveTime(db, body.client_ts, t.started_at ?? t.created_at);
    const startedAt = t.started_at ?? t.accepted_at ?? at;
    db.update('tasks', t.id, { status: 'completed', started_at: startedAt, completed_at: at, progress_pct: 100, notes, updated_at: nowIso() });
    if (Date.parse(at) > Date.parse(startedAt)) addLaborInternal(ctx, wo, { task_id: t.id, user_id: t.assignee_id, started_at: startedAt, ended_at: at });
    if (t.role === 'lead') {
      // The lead closes the job for the whole crew: helpers still working are completed with the lead's time.
      for (const ht of db.all(`SELECT * FROM tasks WHERE work_order_id = ? AND role = 'helper' AND status IN ('assigned','accepted','in_progress')`, wo.id)) {
        const hs = ht.started_at ?? ht.arrived_at;
        db.update('tasks', ht.id, { status: 'completed', started_at: hs, completed_at: at, progress_pct: 100, updated_at: nowIso() });
        if (hs && Date.parse(at) > Date.parse(hs)) addLaborInternal(ctx, wo, { task_id: ht.id, user_id: ht.assignee_id, started_at: hs, ended_at: at });
        audit(db, ctx, 'task.complete', 'task', ht.id, { status: ht.status }, { status: 'completed', at, by_lead: true });
      }
    }
    const stillActive = db.get(`SELECT COUNT(*) AS n FROM tasks WHERE work_order_id = ? AND role = 'lead' AND status IN ('assigned','accepted','in_progress')`, wo.id).n;
    if (!stillActive && t.role === 'lead') {
      touchWo(db, wo.id, { status: 'completed', completed_at: at, completion_notes: notes, started_at: wo.started_at ?? startedAt });
      emit(db, 'maintenance.work_order.completed', 'work_order', wo.id, { id: wo.id, number: wo.number, completed_at: at });
      notify(db, usersWithPermission(db, 'wo.approve_completion', woRes(db, wo)), 'task_completed',
        { number: wo.number, technician: ctx.user.full_name }, { type: 'work_order', id: wo.id });
    }
    audit(db, ctx, 'task.complete', 'task', t.id, { status: t.status }, { status: 'completed', at, notes });
    return { task_id: t.id, status: 'completed' };
  });
}

// ───────────── Materials, labor and costs ─────────────

export function addMaterial(ctx, woId, body = {}) {
  const { db, user } = ctx;
  return db.tx(() => {
    const wo = loadWo(db, woId);
    authorize(user, 'wo.add_material', woRes(db, wo));
    if (['closed', 'cancelled', 'pending_confirmation'].includes(wo.status)) throw conflict('errors.invalid_state');
    const qty = num(body.qty, 'qty', { min: 0.001, max: 100000 });
    let materialId = int(body.material_id, 'material_id', { optional: true });
    let unitCost; let description = str(body.description, 'description', { optional: true, max: 300 });
    if (materialId) {
      const m = db.get('SELECT * FROM materials WHERE id = ? AND active = 1', materialId);
      if (!m) throw badRequest('errors.invalid_value', { field: 'material_id' });
      unitCost = body.unit_cost !== undefined && body.unit_cost !== null && body.unit_cost !== '' && can(user, 'wo.manage_costs', woRes(db, wo))
        ? toHalalas(num(body.unit_cost, 'unit_cost', { min: 0 })) : m.unit_cost;
      description = description || m.name_en;
    } else {
      if (!description) throw badRequest('errors.required', { field: 'description' });
      unitCost = toHalalas(num(body.unit_cost, 'unit_cost', { min: 0 }));
      materialId = null;
    }
    const taskId = int(body.task_id, 'task_id', { optional: true });
    if (taskId && !db.get('SELECT 1 FROM tasks WHERE id = ? AND work_order_id = ?', taskId, woId)) throw badRequest('errors.invalid_value', { field: 'task_id' });
    const now = nowIso();
    const id = db.insert('wo_materials', { work_order_id: woId, task_id: taskId, material_id: materialId, description, qty, unit_cost: unitCost, added_by: user.id, created_at: now });
    db.insert('cost_lines', { work_order_id: woId, type: 'material', source_table: 'wo_materials', source_id: id,
      description: `${description} × ${qty}`, amount: Math.round(unitCost * qty), created_by: user.id, created_at: now });
    audit(db, ctx, 'work_order.add_material', 'work_order', woId, null, { material_line_id: id, material_id: materialId, qty, unit_cost: toSar(unitCost) });
    recomputeCost(ctx, woId);
    return { id };
  });
}

export function addLabor(ctx, woId, body = {}) {
  const { db, user } = ctx;
  return db.tx(() => {
    const wo = loadWo(db, woId);
    authorize(user, 'wo.manage_costs', woRes(db, wo));
    if (['closed', 'cancelled'].includes(wo.status)) throw conflict('errors.invalid_state');
    const userId = int(body.user_id, 'user_id');
    const startedAt = isoDate(body.started_at, 'started_at');
    const endedAt = isoDate(body.ended_at, 'ended_at');
    if (endedAt <= startedAt) throw badRequest('errors.end_before_start', { field: 'ended_at' });
    const id = addLaborInternal(ctx, wo, { task_id: null, user_id: userId, started_at: startedAt, ended_at: endedAt });
    audit(db, ctx, 'work_order.add_labor', 'work_order', woId, null, { labor_id: id, user_id: userId, started_at: startedAt, ended_at: endedAt });
    return { id };
  });
}

export function addCostLine(ctx, woId, body = {}) {
  const { db, user } = ctx;
  return db.tx(() => {
    const wo = loadWo(db, woId);
    authorize(user, 'wo.manage_costs', woRes(db, wo));
    if (['closed', 'cancelled'].includes(wo.status)) throw conflict('errors.invalid_state');
    const row = {
      work_order_id: woId,
      type: oneOf(body.type, 'type', ['vendor', 'other']),
      description: str(body.description, 'description', { max: 300 }),
      amount: toHalalas(num(body.amount, 'amount', { min: -10000000, max: 100000000 })),
      created_by: user.id, created_at: nowIso(),
    };
    const id = db.insert('cost_lines', row);
    audit(db, ctx, 'work_order.add_cost', 'work_order', woId, null, { ...row, id, amount: toSar(row.amount) });
    recomputeCost(ctx, woId);
    return { id };
  });
}

/** Refresh cached actual cost and raise an overrun for Projects Manager approval if needed. */
export function recomputeCost(ctx, woId) {
  const { db } = ctx;
  const wo = loadWo(db, woId);
  const actual = db.get('SELECT COALESCE(SUM(amount), 0) AS s FROM cost_lines WHERE work_order_id = ?', woId).s;
  const tol = getSetting(db, 'approval.overrun_tolerance_pct');
  const limit = Math.round(wo.approved_budget * (1 + tol / 100));
  const patch = { actual_cost: actual };
  if (actual > limit && wo.overrun_status !== 'pending') {
    patch.overrun_status = 'pending';
    patch.overrun_amount = actual;
    audit(db, ctx, 'work_order.overrun_raised', 'work_order', woId, { approved_budget: toSar(wo.approved_budget) }, { actual_cost: toSar(actual) });
    emit(db, 'maintenance.cost.overrun_requested', 'work_order', woId, {
      id: woId, number: wo.number, approved_budget: toSar(wo.approved_budget), actual_cost: toSar(actual),
    });
    notify(db, usersWithPermission(db, 'wo.approve_overrun', woRes(db, wo)), 'overrun_pending',
      { number: wo.number, amount: toSar(actual), budget: toSar(wo.approved_budget) }, { type: 'work_order', id: woId });
  } else if (wo.overrun_status === 'pending') {
    if (actual <= limit) { patch.overrun_status = 'none'; patch.overrun_amount = null; } else patch.overrun_amount = actual;
  }
  touchWo(db, woId, patch);
}

export function decideOverrun(ctx, woId, body = {}) {
  const { db, user } = ctx;
  const decision = oneOf(body.decision, 'decision', ['approved', 'rejected']);
  const reason = str(body.reason, 'reason', { optional: decision === 'approved', max: 1000 });
  return db.tx(() => {
    const wo = loadWo(db, woId);
    authorize(user, 'wo.approve_overrun', woRes(db, wo));
    if (wo.overrun_status !== 'pending') throw conflict('errors.invalid_state');
    const patch = { overrun_status: decision, overrun_reason: reason };
    if (decision === 'approved') patch.approved_budget = Math.max(wo.approved_budget, wo.overrun_amount ?? wo.actual_cost);
    touchWo(db, woId, patch);
    audit(db, ctx, `work_order.overrun_${decision}`, 'work_order', woId,
      { approved_budget: toSar(wo.approved_budget), overrun_status: wo.overrun_status },
      { ...patch, approved_budget: toSar(patch.approved_budget ?? wo.approved_budget) });
    emit(db, 'maintenance.cost.overrun_decided', 'work_order', woId, {
      id: woId, number: wo.number, decision, approved_budget: toSar(patch.approved_budget ?? wo.approved_budget), actual_cost: toSar(wo.actual_cost),
    });
    notify(db, usersWithPermission(db, 'wo.approve_completion', woRes(db, wo)), 'overrun_decided',
      { number: wo.number, decision: Object.fromEntries(LOCALES.map((l) => [l, t(l, `step_state.${decision}`)])) }, { type: 'work_order', id: woId });
    return getWorkOrderView(ctx, woId);
  });
}

// ───────────── Completion, confirmation and rating ─────────────

export function approveCompletion(ctx, woId) {
  const { db, user } = ctx;
  return db.tx(() => {
    const wo = loadWo(db, woId);
    authorize(user, 'wo.approve_completion', woRes(db, wo));
    if (wo.status !== 'completed') throw conflict('errors.invalid_state');
    if (['pending', 'rejected'].includes(wo.overrun_status)) throw conflict('errors.overrun_unresolved');
    const now = nowIso();
    touchWo(db, woId, { status: 'pending_confirmation', completion_approved_at: now });
    audit(db, ctx, 'work_order.approve_completion', 'work_order', woId, { status: wo.status }, { status: 'pending_confirmation' });
    notify(db, [wo.requester_id], 'completion_approved', { number: wo.number }, { type: 'work_order', id: woId });
    return getWorkOrderView(ctx, woId);
  });
}

export function rejectCompletion(ctx, woId, body = {}) {
  const { db, user } = ctx;
  const reason = str(body.reason, 'reason', { max: 1000 });
  return db.tx(() => {
    const wo = loadWo(db, woId);
    authorize(user, 'wo.approve_completion', woRes(db, wo));
    if (wo.status !== 'completed') throw conflict('errors.invalid_state');
    reopen(ctx, wo, reason, 'work_order.reject_completion', 'completion_rejected');
    return getWorkOrderView(ctx, woId);
  });
}

function reopen(ctx, wo, reason, action, template) {
  const { db } = ctx;
  const last = db.get(`SELECT * FROM tasks WHERE work_order_id = ? AND status = 'completed' ORDER BY id DESC LIMIT 1`, wo.id);
  const now = nowIso();
  if (last) db.update('tasks', last.id, { status: 'in_progress', started_at: now, completed_at: null, progress_pct: 50, updated_at: now });
  touchWo(db, wo.id, { status: last ? 'in_progress' : 'open', completed_at: null, completion_approved_at: null });
  audit(db, ctx, action, 'work_order', wo.id, { status: wo.status }, { status: last ? 'in_progress' : 'open', reason });
  emit(db, 'maintenance.work_order.reopened', 'work_order', wo.id, { id: wo.id, number: wo.number, reason });
  notify(db, last ? [last.assignee_id] : [], template, { number: wo.number, reason }, { type: 'task', id: last?.id });
}

export function confirmWorkOrder(ctx, woId, body = {}) {
  const { db, user } = ctx;
  const score = int(body.score, 'score', { min: 1, max: 5 });
  const comment = str(body.comment, 'comment', { optional: true, max: 1000 });
  return db.tx(() => {
    const wo = loadWo(db, woId);
    authorize(user, 'wo.confirm', woRes(db, wo));
    if (wo.status !== 'pending_confirmation') throw conflict('errors.invalid_state');
    const now = nowIso();
    db.insert('ratings', { work_order_id: woId, score, comment, rated_by: user.id, at: now });
    touchWo(db, woId, { status: 'closed', closed_at: now });
    db.run(`UPDATE requests SET status = 'closed', updated_at = ? WHERE id = ?`, now, wo.request_id);
    audit(db, ctx, 'work_order.confirm', 'work_order', woId, { status: wo.status }, { status: 'closed', score, comment });
    emit(db, 'maintenance.work_order.closed', 'work_order', woId, {
      id: woId, number: wo.number, asset_id: wo.asset_id, actual_cost: toSar(wo.actual_cost), approved_budget: toSar(wo.approved_budget),
      rating: score, closed_at: now, sla_met: wo.completed_at && wo.sla_due_at ? wo.completed_at <= wo.sla_due_at : null,
    });
    notify(db, usersWithPermission(db, 'wo.approve_completion', woRes(db, wo)), 'work_order_closed', { number: wo.number, score }, { type: 'work_order', id: woId });
    return getWorkOrderView(ctx, woId);
  });
}

export function disputeWorkOrder(ctx, woId, body = {}) {
  const { db, user } = ctx;
  const reason = str(body.reason, 'reason', { max: 1000 });
  return db.tx(() => {
    const wo = loadWo(db, woId);
    authorize(user, 'wo.confirm', woRes(db, wo));
    if (wo.status !== 'pending_confirmation') throw conflict('errors.invalid_state');
    reopen(ctx, wo, reason, 'work_order.dispute', 'work_order_reopened');
    notify(db, usersWithPermission(db, 'wo.approve_completion', woRes(db, wo)), 'work_order_reopened', { number: wo.number, reason }, { type: 'work_order', id: woId });
    return getWorkOrderView(ctx, woId);
  });
}

export function cancelWorkOrder(ctx, woId, body = {}) {
  const { db, user } = ctx;
  const reason = str(body.reason, 'reason', { max: 1000 });
  return db.tx(() => {
    const wo = loadWo(db, woId);
    authorize(user, 'wo.cancel', woRes(db, wo));
    if (!['open', 'scheduled'].includes(wo.status)) throw conflict('errors.invalid_state');
    const now = nowIso();
    db.run(`UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE work_order_id = ? AND status IN ('assigned','accepted')`, now, woId);
    touchWo(db, woId, { status: 'cancelled' });
    db.run(`UPDATE requests SET status = 'cancelled', rejection_reason = ?, updated_at = ? WHERE id = ?`, reason, now, wo.request_id);
    audit(db, ctx, 'work_order.cancel', 'work_order', woId, { status: wo.status }, { status: 'cancelled', reason });
    emit(db, 'maintenance.work_order.cancelled', 'work_order', woId, { id: woId, number: wo.number, reason });
    return getWorkOrderView(ctx, woId);
  });
}

// ───────────── Technician view ─────────────

export function myTasks(ctx, q = {}) {
  const { db, user } = ctx;
  const statuses = q.all === '1' ? ['assigned', 'accepted', 'in_progress', 'completed'] : ['assigned', 'accepted', 'in_progress'];
  const rows = db.all(`SELECT t.*, wo.number, wo.title, wo.priority, wo.status AS wo_status, wo.sla_due_at, wo.branch_id, wo.estimated_minutes,
        r.description, a.name AS asset_name, a.code AS asset_code,
        b.name_ar AS branch_name_ar, b.name_en AS branch_name_en, b.name_ur AS branch_name_ur, b.lat, b.lng,
        l.name_ar AS location_name_ar, l.name_en AS location_name_en, l.name_ur AS location_name_ur
      FROM tasks t JOIN work_orders wo ON wo.id = t.work_order_id JOIN requests r ON r.id = wo.request_id
      JOIN branches b ON b.id = wo.branch_id LEFT JOIN assets a ON a.id = wo.asset_id LEFT JOIN locations l ON l.id = wo.location_id
      WHERE t.assignee_id = ? AND t.status IN (${statuses.map(() => '?').join(',')})
      ORDER BY CASE t.status WHEN 'in_progress' THEN 0 WHEN 'accepted' THEN 1 WHEN 'assigned' THEN 2 ELSE 3 END,
               COALESCE(t.planned_start, wo.sla_due_at) LIMIT 100`, user.id, ...statuses);
  return rows.map((r) => {
    const o = { ...r, branch_name: names(r, 'branch_name'), location_name: names(r, 'location_name') };
    for (const k of ['branch_name_ar', 'branch_name_en', 'branch_name_ur', 'location_name_ar', 'location_name_en', 'location_name_ur']) delete o[k];
    o.photo_count = db.get(`SELECT COUNT(*) AS n FROM attachments WHERE entity_type = 'task' AND entity_id = ?`, r.id).n;
    o.before_count = db.get(`SELECT COUNT(*) AS n FROM attachments WHERE entity_type = 'task' AND entity_id = ? AND kind = 'before'`, r.id).n;
    o.after_count = db.get(`SELECT COUNT(*) AS n FROM attachments WHERE entity_type = 'task' AND entity_id = ? AND kind IN ('after','photo')`, r.id).n;
    o.crew = db.all(`SELECT t2.role, u.full_name, u.whatsapp FROM tasks t2 JOIN users u ON u.id = t2.assignee_id
        WHERE t2.work_order_id = ? AND t2.id <> ? AND t2.status IN ('assigned','accepted','in_progress','completed') ORDER BY t2.role = 'helper', u.full_name`, r.work_order_id, r.id);
    return o;
  });
}
