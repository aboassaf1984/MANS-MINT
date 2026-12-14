import { authorize, can, has, scopeFilter, usersWithPermission } from '../lib/rbac.js';
import { badRequest, conflict, forbidden, str, int, num, oneOf } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { emit } from '../lib/events.js';
import { notify } from '../lib/notify/index.js';
import { getSetting } from '../lib/settings.js';
import { nextNumber } from '../lib/ids.js';
import { nowIso } from '../lib/time.js';
import { toHalalas, toSar } from '../lib/money.js';
import { PRIORITIES, mustGet, names, branchNames } from './common.js';

/*
 * Request lifecycle
 *
 *   submitted ──TL approve──► [pending_finance] ──► [pending_pm] ──► in_progress (work order created) ──► closed
 *       │                        │                    │
 *       └──TL reject─► rejected ◄┴──── reject ────────┘
 *
 * The chain after the team leader is computed from settings (approval.finance_threshold,
 * approval.pm_threshold) and the estimated cost entered by the team leader.
 */

export const STEPS = {
  submitted: { step: 'team_leader', perm: 'request.approve_team' },
  pending_finance: { step: 'finance', perm: 'request.approve_finance' },
  pending_pm: { step: 'projects_manager', perm: 'request.approve_pm' },
};

export const requestRes = (r) => ({ company_id: r.company_id, branch_id: r.branch_id, team_id: r.team_id, owner_id: r.requester_id });

/** Approval steps required after the team leader for a given cost (halalas). */
export function requiredSteps(db, costHalalas) {
  const sar = toSar(costHalalas) ?? 0;
  const steps = [];
  if (sar > getSetting(db, 'approval.finance_threshold')) steps.push('pending_finance');
  if (sar > getSetting(db, 'approval.pm_threshold')) steps.push('pending_pm');
  return steps;
}

function routeTeam(db, branchId, categoryCode) {
  const row = db.get(`SELECT team_id FROM team_coverage tc JOIN teams t ON t.id = tc.team_id AND t.active = 1
      WHERE tc.branch_id = ? AND (tc.category_code = ? OR tc.category_code IS NULL)
      ORDER BY tc.category_code IS NULL, tc.id LIMIT 1`, branchId, categoryCode);
  return row?.team_id ?? null;
}

export function createRequest(ctx, body) {
  const { db, user } = ctx;
  const branchId = int(body.branch_id, 'branch_id');
  const branch = db.get('SELECT id, company_id, active FROM branches WHERE id = ?', branchId);
  if (!branch || !branch.active) throw badRequest('errors.invalid_value', { field: 'branch_id' });
  authorize(user, 'request.create', { company_id: branch.company_id, branch_id: branchId, owner_id: user.id });

  const category = db.get('SELECT code, skill_code, default_minutes FROM service_categories WHERE code = ?', body.category_code);
  if (!category) throw badRequest('errors.invalid_value', { field: 'category_code' });
  const priority = oneOf(body.priority, 'priority', PRIORITIES);
  const title = str(body.title, 'title', { max: 200 });
  const description = str(body.description, 'description', { max: 4000 });

  let locationId = int(body.location_id, 'location_id', { optional: true });
  const assetId = int(body.asset_id, 'asset_id', { optional: true });
  if (assetId) {
    const asset = db.get('SELECT branch_id, location_id FROM assets WHERE id = ?', assetId);
    if (!asset || asset.branch_id !== branchId) throw badRequest('errors.asset_not_in_branch', { field: 'asset_id' });
    locationId = locationId ?? asset.location_id;
  }
  if (locationId) {
    const loc = db.get('SELECT branch_id FROM locations WHERE id = ?', locationId);
    if (!loc || loc.branch_id !== branchId) throw badRequest('errors.location_not_in_branch', { field: 'location_id' });
  }
  if (!assetId && !locationId) throw badRequest('errors.asset_or_location_required', { field: 'asset_id' });
  const projectRef = str(body.project_ref, 'project_ref', { optional: true, max: 64 });
  if (projectRef && !db.get('SELECT 1 FROM project_refs WHERE ref = ?', projectRef)) throw badRequest('errors.unknown_project', { field: 'project_ref' });

  const slaHours = getSetting(db, 'sla.hours')[priority];
  const now = nowIso();
  return db.tx(() => {
    const row = {
      number: nextNumber(db, 'MR'),
      company_id: branch.company_id,
      branch_id: branchId,
      location_id: locationId,
      asset_id: assetId,
      category_code: category.code,
      priority,
      title,
      description,
      status: 'submitted',
      requester_id: user.id,
      team_id: routeTeam(db, branchId, category.code),
      required_skill: category.skill_code,
      estimated_minutes: category.default_minutes,
      project_ref: projectRef,
      sla_due_at: new Date(Date.now() + slaHours * 3600000).toISOString(),
      created_at: now,
      updated_at: now,
    };
    const id = db.insert('requests', row);
    audit(db, ctx, 'request.create', 'request', id, null, row);
    emit(db, 'maintenance.request.created', 'request', id, {
      id, number: row.number, branch_id: branchId, asset_id: assetId, location_id: locationId,
      category: row.category_code, priority, project_ref: projectRef, sla_due_at: row.sla_due_at,
    });
    const r = { ...row, id };
    notify(db, usersWithPermission(db, 'request.approve_team', requestRes(r)), 'request_submitted',
      { number: row.number, branch: branchNames(db, branchId), title }, { type: 'request', id });
    return getRequestView(ctx, id);
  });
}

export function listRequests(ctx, q = {}) {
  const { db, user } = ctx;
  const f = scopeFilter(user, 'request.view', { company: 'r.company_id', branch: 'r.branch_id', team: 'r.team_id', owner: 'r.requester_id' });
  const where = [f.sql]; const params = [...f.params];
  if (q.status) { where.push(`r.status IN (${q.status.split(',').map(() => '?').join(',')})`); params.push(...q.status.split(',')); }
  if (q.branch_id) { where.push('r.branch_id = ?'); params.push(Number(q.branch_id)); }
  if (q.priority) { where.push('r.priority = ?'); params.push(q.priority); }
  if (q.asset_id) { where.push('r.asset_id = ?'); params.push(Number(q.asset_id)); }
  if (q.q) { where.push('(r.number LIKE ? OR r.title LIKE ?)'); params.push(`%${q.q}%`, `%${q.q}%`); }
  if (q.awaiting_me === '1') {
    // Only requests at a step the caller can decide.
    const ors = [];
    for (const [status, s] of Object.entries(STEPS)) {
      const sf = scopeFilter(user, s.perm, { company: 'r.company_id', branch: 'r.branch_id', team: 'r.team_id' });
      if (sf.sql !== '0=1') { ors.push(`(r.status = ? AND ${sf.sql})`); params.push(status, ...sf.params); }
    }
    where.push(ors.length ? `(${ors.join(' OR ')})` : '0=1');
  }
  const limit = Math.min(Number(q.limit) || 50, 200), offset = Number(q.offset) || 0;
  const rows = db.all(`SELECT r.*, b.name_ar AS branch_name_ar, b.name_en AS branch_name_en, b.name_ur AS branch_name_ur,
        u.full_name AS requester_name, a.name AS asset_name, wo.id AS work_order_id, wo.number AS work_order_number
      FROM requests r JOIN branches b ON b.id = r.branch_id JOIN users u ON u.id = r.requester_id
      LEFT JOIN assets a ON a.id = r.asset_id LEFT JOIN work_orders wo ON wo.request_id = r.id
      WHERE ${where.join(' AND ')} ORDER BY r.id DESC LIMIT ? OFFSET ?`, ...params, limit, offset);
  const total = db.get(`SELECT COUNT(*) AS n FROM requests r WHERE ${where.join(' AND ')}`, ...params).n;
  return { total, items: rows.map(mapRequest) };
}

export function mapRequest(r) {
  return {
    ...r,
    branch_name: names(r, 'branch_name'),
    estimated_cost: toSar(r.estimated_cost),
    branch_name_ar: undefined, branch_name_en: undefined, branch_name_ur: undefined,
    ai_triage: undefined, ai_triage_at: undefined,
  };
}

export function getRequestView(ctx, id) {
  const { db, user } = ctx;
  const r = mustGet(db, `SELECT r.*, b.name_ar AS branch_name_ar, b.name_en AS branch_name_en, b.name_ur AS branch_name_ur,
      u.full_name AS requester_name, a.name AS asset_name, a.code AS asset_code,
      l.name_ar AS location_name_ar, l.name_en AS location_name_en, l.name_ur AS location_name_ur,
      t.name_ar AS team_name_ar, t.name_en AS team_name_en, t.name_ur AS team_name_ur
    FROM requests r JOIN branches b ON b.id = r.branch_id JOIN users u ON u.id = r.requester_id
    LEFT JOIN assets a ON a.id = r.asset_id LEFT JOIN locations l ON l.id = r.location_id LEFT JOIN teams t ON t.id = r.team_id
    WHERE r.id = ?`, id);
  authorize(user, 'request.view', requestRes(r));
  const approvals = db.all(`SELECT ra.*, u.full_name AS actor_name FROM request_approvals ra JOIN users u ON u.id = ra.actor_id
      WHERE request_id = ? ORDER BY ra.id`, id).map((a) => ({ ...a, amount: toSar(a.amount) }));
  const attachments = db.all(`SELECT id, kind, filename, mime, size, created_at FROM attachments WHERE entity_type = 'request' AND entity_id = ?`, id);
  const wo = db.get('SELECT id, number, status FROM work_orders WHERE request_id = ?', id);
  const step = STEPS[r.status];
  const allowed = {
    decide: !!step && can(user, step.perm, requestRes(r)) && r.requester_id !== user.id,
    cancel: r.status === 'submitted' && can(user, 'request.cancel', requestRes(r)),
    upload: ['submitted', 'pending_finance', 'pending_pm'].includes(r.status) && can(user, 'request.create', requestRes(r)),
  };
  // AI triage is a suggestion for approvers and dispatchers, not shown to the requester.
  const seesAi = ['request.approve_team', 'request.approve_finance', 'request.approve_pm', 'wo.assign', 'schedule.run'].some((p) => has(user, p));
  allowed.ai_triage = seesAi && !['closed', 'cancelled', 'rejected'].includes(r.status);
  return {
    ...mapRequest(r),
    location_name: names(r, 'location_name'),
    team_name: names(r, 'team_name'),
    location_name_ar: undefined, location_name_en: undefined, location_name_ur: undefined,
    team_name_ar: undefined, team_name_en: undefined, team_name_ur: undefined,
    approvals, attachments, work_order: wo ?? null,
    ai_triage: seesAi && r.ai_triage ? { ...JSON.parse(r.ai_triage), at: r.ai_triage_at } : null, ai_triage_at: undefined,
    current_step: step?.step ?? null,
    pending_steps: r.estimated_cost !== null ? requiredSteps(db, r.estimated_cost) : [],
    allowed,
  };
}

/**
 * Approve the request at its current step.
 * Team leader must provide estimated_cost (SAR); may override team, skill and duration.
 */
export function approveRequest(ctx, id, body = {}) {
  const { db, user } = ctx;
  return db.tx(() => {
    const r = mustGet(db, 'SELECT * FROM requests WHERE id = ?', id);
    const step = STEPS[r.status];
    if (!step) throw conflict('errors.invalid_state');
    authorize(user, step.perm, requestRes(r));
    if (r.requester_id === user.id) throw forbidden('errors.self_approval');
    const before = { ...r };
    const now = nowIso();
    const patch = { updated_at: now };

    if (step.step === 'team_leader') {
      patch.estimated_cost = toHalalas(num(body.estimated_cost, 'estimated_cost', { min: 0, max: 100000000 }));
      if (body.team_id !== undefined && body.team_id !== null && body.team_id !== '') {
        const teamId = int(body.team_id, 'team_id');
        if (!db.get('SELECT 1 FROM teams WHERE id = ? AND active = 1', teamId)) throw badRequest('errors.invalid_value', { field: 'team_id' });
        patch.team_id = teamId;
      }
      if (!patch.team_id && !r.team_id) throw badRequest('errors.required', { field: 'team_id' });
      if (body.required_skill) {
        if (!db.get('SELECT 1 FROM skills WHERE code = ?', body.required_skill)) throw badRequest('errors.invalid_value', { field: 'required_skill' });
        patch.required_skill = body.required_skill;
      }
      const mins = int(body.estimated_minutes, 'estimated_minutes', { min: 15, max: 7 * 1440, optional: true });
      if (mins) patch.estimated_minutes = mins;
      if (body.priority) patch.priority = oneOf(body.priority, 'priority', PRIORITIES);
    }
    const cost = patch.estimated_cost ?? r.estimated_cost;
    db.insert('request_approvals', {
      request_id: id, step: step.step, decision: 'approved', actor_id: user.id, amount: cost,
      reason: str(body.comment, 'comment', { optional: true, max: 1000 }), at: now,
    });

    // Next step: the first required step strictly after the current one.
    const chain = ['submitted', ...requiredSteps(db, cost)];
    const idx = chain.indexOf(r.status);
    const nextStatus = idx >= 0 && idx < chain.length - 1 ? chain[idx + 1] : null;

    if (nextStatus) {
      patch.status = nextStatus;
      db.update('requests', id, patch);
      const updated = { ...r, ...patch };
      const tpl = nextStatus === 'pending_finance' ? 'request_pending_finance' : 'request_pending_pm';
      notify(db, usersWithPermission(db, STEPS[nextStatus].perm, requestRes(updated)), tpl,
        { number: r.number, amount: toSar(cost) }, { type: 'request', id });
    } else {
      patch.status = 'in_progress';
      db.update('requests', id, patch);
      const updated = { ...r, ...patch };
      createWorkOrder(ctx, updated);
      notify(db, [r.requester_id], 'request_approved', { number: r.number }, { type: 'request', id });
    }
    audit(db, ctx, 'request.approve', 'request', id, before, { ...before, ...patch, step: step.step });
    emit(db, 'maintenance.request.approved', 'request', id, { id, number: r.number, step: step.step, status: patch.status, estimated_cost: toSar(cost) });
    return getRequestView(ctx, id);
  });
}

export function rejectRequest(ctx, id, body = {}) {
  const { db, user } = ctx;
  const reason = str(body.reason, 'reason', { max: 1000 });
  return db.tx(() => {
    const r = mustGet(db, 'SELECT * FROM requests WHERE id = ?', id);
    const step = STEPS[r.status];
    if (!step) throw conflict('errors.invalid_state');
    authorize(user, step.perm, requestRes(r));
    if (r.requester_id === user.id) throw forbidden('errors.self_approval');
    const now = nowIso();
    db.insert('request_approvals', { request_id: id, step: step.step, decision: 'rejected', actor_id: user.id, amount: r.estimated_cost, reason, at: now });
    db.update('requests', id, { status: 'rejected', rejection_reason: reason, updated_at: now });
    audit(db, ctx, 'request.reject', 'request', id, r, { ...r, status: 'rejected', rejection_reason: reason, step: step.step });
    emit(db, 'maintenance.request.rejected', 'request', id, { id, number: r.number, step: step.step, reason });
    notify(db, [r.requester_id], 'request_rejected', { number: r.number, reason }, { type: 'request', id });
    return getRequestView(ctx, id);
  });
}

export function cancelRequest(ctx, id, body = {}) {
  const { db, user } = ctx;
  return db.tx(() => {
    const r = mustGet(db, 'SELECT * FROM requests WHERE id = ?', id);
    authorize(user, 'request.cancel', requestRes(r));
    if (r.status !== 'submitted') throw conflict('errors.invalid_state');
    const reason = str(body.reason, 'reason', { optional: true, max: 1000 });
    db.update('requests', id, { status: 'cancelled', rejection_reason: reason, updated_at: nowIso() });
    audit(db, ctx, 'request.cancel', 'request', id, r, { status: 'cancelled', reason });
    emit(db, 'maintenance.request.cancelled', 'request', id, { id, number: r.number });
    return getRequestView(ctx, id);
  });
}

/** Called inside the approval transaction once all required approvals are in. */
export function createWorkOrder(ctx, r) {
  const { db } = ctx;
  const now = nowIso();
  const row = {
    number: nextNumber(db, 'WO'),
    request_id: r.id,
    company_id: r.company_id,
    branch_id: r.branch_id,
    location_id: r.location_id,
    asset_id: r.asset_id,
    team_id: r.team_id,
    requester_id: r.requester_id,
    category_code: r.category_code,
    priority: r.priority,
    title: r.title,
    status: 'open',
    required_skill: r.required_skill,
    estimated_minutes: r.estimated_minutes || 120,
    approved_budget: r.estimated_cost || 0,
    sla_due_at: r.sla_due_at,
    created_at: now,
    updated_at: now,
  };
  const id = db.insert('work_orders', row);
  audit(db, ctx, 'work_order.create', 'work_order', id, null, row);
  emit(db, 'maintenance.work_order.created', 'work_order', id, {
    id, number: row.number, request_id: r.id, branch_id: r.branch_id, asset_id: r.asset_id,
    priority: r.priority, approved_budget: toSar(row.approved_budget), sla_due_at: r.sla_due_at, project_ref: r.project_ref,
  });
  const res = { company_id: r.company_id, branch_id: r.branch_id, team_id: r.team_id };
  notify(db, usersWithPermission(db, 'wo.assign', res), 'work_order_created',
    { number: row.number, branch: branchNames(db, r.branch_id) }, { type: 'work_order', id });
  return id;
}
