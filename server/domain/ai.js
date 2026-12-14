import { authorize, has } from '../lib/rbac.js';
import { badRequest, forbidden, conflict, HttpError, int } from '../lib/http.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { audit } from '../lib/audit.js';
import { config } from '../config.js';
import { getSetting } from '../lib/settings.js';
import { nowIso, localDate } from '../lib/time.js';
import { askJson, aiStatus, AiError, obj, strT, intT, enumT, arr, ml } from '../lib/ai.js';
import { mustGet, PRIORITIES } from './common.js';
import { requestRes } from './requests.js';
import { loadScheduleInput, proposeSchedule } from './scheduler.js';
import { technicianStates } from './team.js';

/*
 * AI assistance with Claude. Two uses:
 *  1. Triage a maintenance request: summary, priority, skill, duration, cost range, likely causes,
 *     safety notes, crew size. Stored on the request and shown to approvers as a suggestion.
 *  2. Smart dispatch: Claude reads the open work orders and the live team status, then returns an
 *     order of work and a preferred technician per job with reasons. The rule-based scheduler then
 *     builds the actual schedule with that guidance, so skills, shifts and site windows still hold.
 * Nothing is applied automatically: an approver or dispatcher reviews and decides.
 */

const toHttp = (e) => {
  if (e instanceof AiError) return new HttpError(e.code === 'ai_disabled' || e.code === 'ai_not_configured' || e.code === 'ai_sdk_missing' ? 409 : 502, `errors.${e.code}`);
  return e;
};

const canSeeAi = (user) => ['request.approve_team', 'request.approve_finance', 'request.approve_pm', 'wo.assign', 'schedule.run'].some((p) => has(user, p));

export async function getAiStatus(ctx) {
  if (!canSeeAi(ctx.user)) throw forbidden();
  return aiStatus(ctx.db);
}

// ───────────── 1. Request triage ─────────────

function lookupsForPrompt(db) {
  return {
    categories: db.all('SELECT code, name_en, skill_code FROM service_categories'),
    skills: db.all('SELECT code, name_en FROM skills'),
    sla_hours: getSetting(db, 'sla.hours'),
    labour_rate_sar_per_hour: getSetting(db, 'labor.default_hourly_rate'),
  };
}

const TRIAGE_SYSTEM = `You are the maintenance triage assistant of Mansour Holding Group in Jeddah, Saudi Arabia.
Sites are shops, malls, showrooms, offices, warehouses and a factory. A branch manager reported a problem.
Read the report (and photos, when given) and prepare a triage suggestion for the maintenance team leader.

Priority guide:
- critical: risk to people or security, fire/electrical hazard, water leak spreading, store cannot trade, server room or cold chain at risk.
- high: customer-facing comfort or operations clearly degraded (e.g. no cooling in a sales floor), risk of damage if left for a day.
- medium: fault with a workaround; schedule within the SLA.
- low: cosmetic or planned work.
Estimate realistic time on site for one visit and a cost range in SAR excluding VAT (labour + likely materials, Saudi market prices).
Pick category_code and required_skill only from the lists given. Write every text in three languages: Arabic (ar), English (en) and Urdu (ur),
short and practical, for technicians. If the report is unclear, say what to ask the requester. Do not invent facts that are not in the report.`;

function triageSchema(db) {
  const L = lookupsForPrompt(db);
  return obj({
    summary: ml,
    category_code: enumT(L.categories.map((c) => c.code)),
    priority: enumT(PRIORITIES),
    priority_reason: ml,
    required_skill: enumT(L.skills.map((s) => s.code)),
    estimated_minutes: intT,
    estimated_cost_min_sar: intT,
    estimated_cost_max_sar: intT,
    crew_size: intT,
    likely_causes: arr(ml),
    safety_notes: arr(ml),
    suggested_materials: arr(strT),
    questions_for_requester: arr(ml),
    confidence: enumT(['low', 'medium', 'high']),
  });
}

function imageBlocks(db, requestId) {
  const rows = db.all(`SELECT storage_path, mime FROM attachments WHERE entity_type = 'request' AND entity_id = ?
      AND mime IN ('image/jpeg','image/png','image/webp') ORDER BY id LIMIT 3`, requestId);
  const out = [];
  for (const a of rows) {
    try {
      out.push({ type: 'image', source: { type: 'base64', media_type: a.mime, data: readFileSync(join(config.uploadDir, a.storage_path)).toString('base64') } });
    } catch { /* file missing on disk: skip */ }
  }
  return out;
}

function clampTriage(t) {
  const n = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(v) || 0)));
  t.estimated_minutes = n(t.estimated_minutes, 15, 24 * 60);
  t.estimated_cost_min_sar = n(t.estimated_cost_min_sar, 0, 10_000_000);
  t.estimated_cost_max_sar = Math.max(t.estimated_cost_min_sar, n(t.estimated_cost_max_sar, 0, 10_000_000));
  t.crew_size = n(t.crew_size, 1, 10);
  for (const k of ['likely_causes', 'safety_notes', 'questions_for_requester']) t[k] = (t[k] || []).slice(0, 6);
  t.suggested_materials = (t.suggested_materials || []).slice(0, 10).map((s) => String(s).slice(0, 120));
  return t;
}

/** Run (or re-run) triage for one request. Used by approvers, and in the background after a request is submitted. */
export async function triageRequest(db, requestId) {
  const r = mustGet(db, `SELECT r.*, b.name_en AS branch_name, b.type AS branch_type, a.name AS asset_name, a.code AS asset_code,
      l.name_en AS location_name FROM requests r JOIN branches b ON b.id = r.branch_id
      LEFT JOIN assets a ON a.id = r.asset_id LEFT JOIN locations l ON l.id = r.location_id WHERE r.id = ?`, requestId);
  const report = {
    number: r.number, site: r.branch_name, site_type: r.branch_type, location: r.location_name, asset: r.asset_name ? `${r.asset_code} ${r.asset_name}` : null,
    category_chosen_by_requester: r.category_code, priority_chosen_by_requester: r.priority, title: r.title, description: r.description,
  };
  const content = [
    ...imageBlocks(db, r.id),
    { type: 'text', text: `Reference data:\n${JSON.stringify(lookupsForPrompt(db))}\n\nMaintenance request:\n${JSON.stringify(report)}` },
  ];
  const result = clampTriage(await askJson(db, { system: TRIAGE_SYSTEM, content, schema: triageSchema(db), effort: 'medium' }));
  const at = nowIso();
  db.tx(() => {
    db.run('UPDATE requests SET ai_triage = ?, ai_triage_at = ? WHERE id = ?', JSON.stringify(result), at, r.id);
    audit(db, { user: null, ip: 'ai' }, 'request.ai_triage', 'request', r.id, null, { priority: result.priority, category_code: result.category_code, confidence: result.confidence });
  });
  return { ...result, at };
}

export async function triageRequestFor(ctx, id) {
  const { db, user } = ctx;
  const r = mustGet(db, 'SELECT * FROM requests WHERE id = ?', id);
  authorize(user, 'request.view', requestRes(r));
  if (!canSeeAi(user)) throw forbidden();
  if (['closed', 'cancelled', 'rejected'].includes(r.status)) throw conflict('errors.invalid_state');
  try { return await triageRequest(db, id); } catch (e) { throw toHttp(e); }
}

/** Called after a request is submitted (photos are usually uploaded seconds later, so wait a little). */
export function scheduleAutoTriage(db, requestId, delayMs = 15000) {
  if (!config.ai.apiKey || !getSetting(db, 'ai.enabled') || !getSetting(db, 'ai.auto_triage')) return;
  setTimeout(() => {
    triageRequest(db, requestId).catch((e) => console.error('[ai] auto triage failed:', e.code || e.message));
  }, delayMs).unref?.();
}

// ───────────── 2. Smart dispatch ─────────────

const DISPATCH_SYSTEM = `You are the dispatch assistant of the maintenance department of Mansour Holding Group in Jeddah.
You receive the work orders waiting for a technician, the live status of each technician, and a baseline plan from the rule-based scheduler.
Decide the order in which the jobs should be handled (most urgent first) and, for each job, the technician you would send.

Weigh: safety and security first; business impact (a store or mall that cannot trade, customer comfort on a sales floor, server rooms, factory lines);
SLA due time and how long the job has waited; the technician's skill level for the job; who is checked in and free now versus on the way or busy;
travel (group jobs in the same area); a fair load across the team. Mall jobs can only be done inside the access window; the scheduler enforces it.
Only choose a technician whose id is listed in the job's "candidates"; use 0 when nobody listed is suitable.
Explain each decision in one short sentence in Arabic (ar), English (en) and Urdu (ur), written for the maintenance manager.
Also give a two-sentence overview of the day's dispatch in the three languages.`;

const dispatchSchema = obj({
  overview: ml,
  order: arr(intT),
  picks: arr(obj({ work_order_id: intT, technician_id: intT, urgency: enumT(['now', 'today', 'this_week', 'can_wait']), reason: ml })),
});

export async function aiDispatch(ctx, body = {}) {
  const { db, user } = ctx;
  authorize(user, 'schedule.run');
  const date = body.date || localDate(Date.now());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest('errors.invalid_date', { field: 'date' });
  const days = int(body.days ?? 1, 'days', { min: 1, max: 14 });
  const teamId = int(body.team_id, 'team_id', { optional: true });
  const input = loadScheduleInput(ctx, { date, days, teamId, includeScheduled: !!body.include_scheduled });
  if (!input.workOrders.length) return { ...proposeSchedule(ctx, body), ai: null };

  const baseline = proposeSchedule(ctx, body);
  const states = new Map(technicianStates(db, user).map((t) => [t.id, t]));
  const details = new Map(db.all(`SELECT wo.id, wo.title, wo.created_at, r.description, r.ai_triage, b.name_en AS site, b.type AS site_type, a.name AS asset
      FROM work_orders wo JOIN requests r ON r.id = wo.request_id JOIN branches b ON b.id = wo.branch_id LEFT JOIN assets a ON a.id = wo.asset_id`).map((x) => [x.id, x]));
  const hoursFromNow = (ms) => (ms ? Math.round((ms - Date.now()) / 360000) / 10 : null);

  const jobs = input.workOrders.map((w) => {
    const d = details.get(w.id);
    const triage = d.ai_triage ? JSON.parse(d.ai_triage) : null;
    const candidates = input.technicians.filter((t) => (!w.required_skill || t.skills[w.required_skill])
      && (getSetting(db, 'scheduler.allow_cross_team') || !w.team_id || t.team_ids.includes(w.team_id))).map((t) => t.id);
    const base = baseline.proposals.find((p) => p.work_order_id === w.id);
    return {
      id: w.id, number: w.number, title: d.title, description: String(d.description || '').slice(0, 600), site: d.site, site_type: d.site_type,
      asset: d.asset, priority: w.priority, required_skill: w.required_skill, estimated_minutes: w.estimated_minutes,
      sla_due_in_hours: hoursFromNow(w.sla_due), waiting_hours: Math.round((Date.now() - w.created) / 360000) / 10,
      ai_triage_summary: triage?.summary?.en ?? null, crew_size: triage?.crew_size ?? null,
      candidates,
      baseline: base ? { technician_id: base.technician_id, start_in_hours: hoursFromNow(Date.parse(base.planned_start)), sla_risk: base.sla_risk }
        : { unplaced: baseline.unassigned.find((u) => u.work_order_id === w.id)?.reasons?.map((r) => r.key) ?? [] },
    };
  });
  const technicians = input.technicians.map((t) => {
    const s = states.get(t.id);
    return {
      id: t.id, name: t.name, skills: t.skills, team_ids: t.team_ids, status_now: s?.status ?? t.attendance,
      current_job: s?.current ? `${s.current.number} (${s.current.stage})` : null, queued_jobs: s?.queue?.length ?? 0,
      done_today: s?.done_today ?? 0, planned_hours: Math.round((s?.planned_minutes ?? 0) / 6) / 10,
    };
  });

  let ai;
  try {
    ai = await askJson(db, {
      system: DISPATCH_SYSTEM,
      content: [{ type: 'text', text: JSON.stringify({ now_riyadh: new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 16), planning_date: date, days, jobs, technicians }) }],
      schema: dispatchSchema, effort: 'medium',
    });
  } catch (e) { throw toHttp(e); }

  // Keep only valid guidance: known jobs, listed candidates.
  const known = new Map(jobs.map((j) => [j.id, j]));
  const order = [...new Set((ai.order || []).filter((id) => known.has(id)))];
  const preferred = {};
  const reasons = {};
  for (const p of ai.picks || []) {
    const j = known.get(p.work_order_id);
    if (!j) continue;
    if (p.technician_id && j.candidates.includes(p.technician_id)) preferred[j.id] = p.technician_id;
    reasons[j.id] = { reason: p.reason, urgency: p.urgency, technician_id: p.technician_id || null };
  }
  const guided = proposeSchedule(ctx, body, { aiOrder: order, preferred });
  audit(db, ctx, 'schedule.ai_dispatch', 'schedule', null, null, { date, days, jobs: jobs.length, order, preferred });
  return { ...guided, ai: { overview: ai.overview, order, reasons, model: config.ai.model } };
}

