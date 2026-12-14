import { authorize, can, scopeFilter } from '../lib/rbac.js';
import { badRequest, int, str } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { getSetting } from '../lib/settings.js';
import {
  MIN, DAY, localDate, localMidnight, expandWeekly, intersectIntervals, subtractIntervals, haversineM, parseHM, weekday, nowIso,
} from '../lib/time.js';
import { PRIORITY_RANK, names } from './common.js';
import { assignWorkOrder, woRes } from './workorders.js';

/**
 * Rule-based scheduler (greedy, explainable).
 *
 * Inputs considered: priority, SLA deadline, technician skills (and level), team membership,
 * technician location (today's check-in branch, else home/team base), travel time between sites,
 * site working hours, site access windows (e.g. malls only after closing), technician shifts,
 * leave and today's attendance (absent after the grace period ⇒ unavailable today), and work
 * already planned for each technician.
 *
 * Algorithm:
 *  1. Order work orders by priority, then SLA deadline, then age.
 *  2. For each work order, for each eligible technician, find the earliest feasible slot where
 *     the technician is on shift, the site allows access, the technician can travel from the
 *     previous job (and still reach the next one), and the job fits entirely.
 *  3. Score each candidate (lower is better):
 *       sla·lateMinutes + travel·travelMinutes + start_hour·hoursFromHorizonStart
 *       + load_hour·plannedHoursOfTech − skill·(skillLevel−1) + cross_team (if not team member)
 *     Weights live in settings (scheduler.weights).
 *  4. Commit the best slot to that technician's timeline and continue.
 *
 * Output: a proposal per work order with technician, planned start/end, travel minutes,
 * SLA risk, score breakdown, human-readable reasons (i18n keys) and the next best alternatives,
 * plus a list of work orders that could not be placed with the reasons why.
 * Nothing is saved until a dispatcher applies (all or some of) the proposal.
 */
export function computeSchedule(input) {
  const { now, horizonStart, horizonEnd, workOrders, technicians, sites, travel, settings } = input;
  const w = settings.weights;
  const buffer = (settings.buffer_minutes ?? 0) * MIN;
  const startTs = Math.max(now, horizonStart);

  const state = new Map(technicians.map((t) => [t.id, {
    busy: [...(t.busy || [])].sort((a, b) => a.start - b.start),
    loadMin: (t.busy || []).reduce((s, b) => s + (b.end - b.start) / MIN, 0),
    available: subtractIntervals(t.shifts, t.unavailable || []),
  }]));

  // Optional AI guidance: an order of work (most urgent first) and a preferred technician per work order.
  // It only changes the order and adds a bonus; every hard rule (skills, shifts, site windows) still applies.
  const aiRank = new Map((input.aiOrder || []).map((id, i) => [id, i]));
  const preferred = input.preferred || {};
  const rankOf = (wo) => (aiRank.has(wo.id) ? aiRank.get(wo.id) : Infinity);
  const ordered = [...workOrders].sort((a, b) =>
    (aiRank.size ? rankOf(a) - rankOf(b) : 0)
    || (PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority])
    || ((a.sla_due ?? Infinity) - (b.sla_due ?? Infinity))
    || (a.created - b.created));

  const proposals = []; const unassigned = [];

  for (const wo of ordered) {
    const dur = Math.max(15, wo.estimated_minutes || 120) * MIN;
    const site = sites[wo.branch_id] || { windows: [], uses: 'any' };
    const ignoreWindows = wo.priority === 'critical' && settings.critical_ignores_access_windows;
    const siteWindows = ignoreWindows || site.uses === 'any' ? [[horizonStart, horizonEnd]] : site.windows;
    const reasonsOut = [];

    if (!siteWindows.length) { unassigned.push({ work_order_id: wo.id, reasons: [{ key: 'sched.no_site_window' }] }); continue; }

    let cands = technicians;
    if (wo.required_skill) cands = cands.filter((t) => t.skills[wo.required_skill]);
    if (!cands.length) { unassigned.push({ work_order_id: wo.id, reasons: [{ key: 'sched.no_skilled_technician', params: { skill: wo.required_skill } }] }); continue; }
    if (!settings.allow_cross_team && wo.team_id) {
      cands = cands.filter((t) => t.team_ids.includes(wo.team_id));
      if (!cands.length) { unassigned.push({ work_order_id: wo.id, reasons: [{ key: 'sched.no_team_technician' }] }); continue; }
    }

    const options = [];
    let anyShift = false;
    for (const t of cands) {
      const st = state.get(t.id);
      if (!st.available.length) continue;
      anyShift = true;
      const slot = findSlot({ tech: t, st, wo, dur, siteWindows, travel, startTs, buffer });
      if (!slot) continue;
      const lateMin = wo.sla_due ? Math.max(0, (slot.end - wo.sla_due) / MIN) : 0;
      const level = t.skills[wo.required_skill] || 1;
      const inTeam = !wo.team_id || t.team_ids.includes(wo.team_id);
      const parts = {
        sla: w.sla * lateMin,
        travel: w.travel * slot.travel,
        start: w.start_hour * ((slot.start - horizonStart) / 3600000),
        load: w.load_hour * (st.loadMin / 60),
        skill: -w.skill * (level - 1),
        cross_team: inTeam ? 0 : w.cross_team,
        ai: preferred[wo.id] === t.id ? -(w.ai_preference ?? 0) : 0,
      };
      const score = Object.values(parts).reduce((a, b) => a + b, 0);
      options.push({ t, slot, score, parts, lateMin, level, inTeam });
    }

    if (!options.length) {
      unassigned.push({ work_order_id: wo.id, reasons: [{ key: anyShift ? 'sched.no_capacity' : 'sched.technicians_unavailable' }] });
      continue;
    }
    options.sort((a, b) => a.score - b.score);
    const best = options[0];
    const st = state.get(best.t.id);
    st.busy.push({ start: best.slot.start, end: best.slot.end, branch_id: wo.branch_id, work_order_id: wo.id });
    st.busy.sort((a, b) => a.start - b.start);
    st.loadMin += dur / MIN;

    let slaRisk = 'none';
    if (wo.sla_due) {
      if (best.slot.end > wo.sla_due) slaRisk = 'breach';
      else if (wo.sla_due - best.slot.end < Math.max(2 * 3600000, 0.2 * (wo.sla_due - wo.created))) slaRisk = 'at_risk';
      else slaRisk = 'on_track';
    }
    if (wo.required_skill) reasonsOut.push({ key: 'sched.reason_skill', params: { skill: wo.required_skill, level: best.level } });
    reasonsOut.push({ key: best.slot.travel ? 'sched.reason_travel' : 'sched.reason_no_travel', params: { minutes: best.slot.travel, from: best.slot.from_branch_id } });
    if (site.uses === 'access' && !ignoreWindows) reasonsOut.push({ key: 'sched.reason_access_window' });
    if (!best.inTeam) reasonsOut.push({ key: 'sched.reason_cross_team' });
    if (preferred[wo.id] !== undefined) reasonsOut.push({ key: preferred[wo.id] === best.t.id ? 'sched.reason_ai_pick' : 'sched.reason_ai_overruled' });
    if (slaRisk === 'breach') reasonsOut.push({ key: 'sched.reason_sla_breach', params: { minutes: Math.round(best.lateMin) } });
    else if (slaRisk !== 'none') reasonsOut.push({ key: 'sched.reason_sla_ok' });
    if (options.length > 1) reasonsOut.push({ key: 'sched.reason_best_of', params: { count: options.length } });

    proposals.push({
      work_order_id: wo.id,
      technician_id: best.t.id,
      planned_start: new Date(best.slot.start).toISOString(),
      planned_end: new Date(best.slot.end).toISOString(),
      travel_minutes: best.slot.travel,
      from_branch_id: best.slot.from_branch_id,
      sla_due_at: wo.sla_due ? new Date(wo.sla_due).toISOString() : null,
      sla_risk: slaRisk,
      score: Math.round(best.score * 10) / 10,
      score_parts: Object.fromEntries(Object.entries(best.parts).map(([k, v]) => [k, Math.round(v * 10) / 10])),
      reasons: reasonsOut,
      alternatives: options.slice(1, 4).map((o) => ({
        technician_id: o.t.id, planned_start: new Date(o.slot.start).toISOString(), score: Math.round(o.score * 10) / 10,
      })),
    });
  }

  const travelTotal = proposals.reduce((s, p) => s + p.travel_minutes, 0);
  return {
    proposals,
    unassigned,
    summary: {
      work_orders: workOrders.length,
      scheduled: proposals.length,
      unassigned: unassigned.length,
      sla_breaches: proposals.filter((p) => p.sla_risk === 'breach').length,
      sla_at_risk: proposals.filter((p) => p.sla_risk === 'at_risk').length,
      travel_minutes: travelTotal,
    },
  };
}

/** Earliest feasible slot for one technician, honouring travel before and after neighbours. */
function findSlot({ tech, st, wo, dur, siteWindows, travel, startTs, buffer }) {
  const free = intersectIntervals(st.available, siteWindows);
  let best = null;
  for (const [fs, fe] of free) {
    if (fe <= startTs) continue;
    const shift = st.available.find(([s, e]) => s <= fs && fe <= e) || [fs, fe];
    // Gaps between already planned jobs; the first gap starts from the technician's start location.
    const jobs = st.busy;
    for (let i = 0; i <= jobs.length; i++) {
      const prev = jobs[i - 1]; const next = jobs[i];
      let fromBranch, readyAt;
      if (prev && prev.end > shift[0]) { fromBranch = prev.branch_id; readyAt = prev.end + buffer; }
      else { fromBranch = tech.start_branch_id; readyAt = Math.max(shift[0], startTs); }
      if (next && next.start <= readyAt) continue;
      const tIn = fromBranch ? travel(fromBranch, wo.branch_id) : 0;
      const earliest = Math.max(fs, startTs, readyAt + tIn * MIN);
      let latestEnd = fe;
      if (next) latestEnd = Math.min(latestEnd, next.start - travel(wo.branch_id, next.branch_id) * MIN - buffer);
      // Align to 5 minutes for readable plans.
      const start = Math.ceil(earliest / (5 * MIN)) * 5 * MIN;
      if (start + dur <= latestEnd) {
        if (!best || start < best.start) best = { start, end: start + dur, travel: tIn, from_branch_id: fromBranch };
        break;
      }
    }
  }
  return best;
}

// ───────────── Data loading and applying ─────────────

export function buildTravelFn(db) {
  const table = new Map(db.all('SELECT * FROM travel_times').map((r) => [`${r.from_branch_id}:${r.to_branch_id}`, r.minutes]));
  const coords = new Map(db.all('SELECT id, lat, lng FROM branches').map((b) => [b.id, b]));
  const speed = getSetting(db, 'scheduler.avg_speed_kmh');
  const fallback = getSetting(db, 'scheduler.default_travel_minutes');
  return (a, b) => {
    if (!a || !b || a === b) return 0;
    const v = table.get(`${a}:${b}`) ?? table.get(`${b}:${a}`);
    if (v !== undefined) return v;
    const A = coords.get(a), B = coords.get(b);
    if (A?.lat != null && B?.lat != null) {
      // Road distance ≈ 1.3 × straight line.
      return Math.round((haversineM(A.lat, A.lng, B.lat, B.lng) * 1.3 / 1000) / speed * 60);
    }
    return fallback;
  };
}

export function loadScheduleInput(ctx, { date, days = 1, teamId = null, workOrderIds = null, includeScheduled = false }) {
  const { db, user } = ctx;
  const horizonStart = localMidnight(date);
  const horizonEnd = horizonStart + days * DAY;
  const now = Date.now();

  const f = scopeFilter(user, 'schedule.run', { company: 'wo.company_id', branch: 'wo.branch_id', team: 'wo.team_id' });
  const where = [f.sql, `wo.status IN (${includeScheduled ? "'open','scheduled'" : "'open'"})`];
  const params = [...f.params];
  if (teamId) { where.push('wo.team_id = ?'); params.push(teamId); }
  if (workOrderIds?.length) { where.push(`wo.id IN (${workOrderIds.map(() => '?').join(',')})`); params.push(...workOrderIds); }
  const wos = db.all(`SELECT wo.* FROM work_orders wo WHERE ${where.join(' AND ')}`, ...params);
  const woIds = new Set(wos.map((w) => w.id));

  const sites = {};
  for (const b of db.all('SELECT id FROM branches WHERE active = 1')) {
    const access = db.all('SELECT weekday, start_time, end_time FROM site_access_windows WHERE branch_id = ?', b.id);
    const hours = db.all('SELECT weekday, start_time, end_time FROM site_hours WHERE branch_id = ?', b.id);
    if (access.length) sites[b.id] = { uses: 'access', windows: expandWeekly(access, horizonStart, horizonEnd) };
    else if (hours.length) sites[b.id] = { uses: 'hours', windows: expandWeekly(hours, horizonStart, horizonEnd) };
    else sites[b.id] = { uses: 'any', windows: [] };
  }

  const techRows = db.all(`SELECT DISTINCT u.id, u.full_name, u.home_branch_id, u.availability, u.availability_until FROM users u
      JOIN user_roles ur ON ur.user_id = u.id AND ur.role_code = 'technician' WHERE u.active = 1`);
  const grace = getSetting(db, 'attendance.grace_minutes') * MIN;
  const today = localDate(now);
  const todayStart = localMidnight(today);
  const technicians = [];
  for (const u of techRows) {
    const teamIds = db.all('SELECT team_id FROM team_members WHERE user_id = ?', u.id).map((r) => r.team_id);
    // Dispatchers only plan technicians they may assign (team scope for team leaders).
    if (!teamIds.some((t) => can(user, 'schedule.run', { team_id: t })) && !can(user, 'schedule.run', { branch_id: u.home_branch_id })) continue;
    const skills = Object.fromEntries(db.all('SELECT skill_code, level FROM technician_skills WHERE user_id = ?', u.id).map((s) => [s.skill_code, s.level]));
    const shiftRules = db.all('SELECT weekday, start_time, end_time FROM technician_shifts WHERE user_id = ?', u.id);
    const shifts = expandWeekly(shiftRules, horizonStart, horizonEnd);
    const unavailable = db.all('SELECT from_at, to_at FROM technician_leave WHERE user_id = ? AND to_at > ? AND from_at < ?',
      u.id, new Date(horizonStart).toISOString(), new Date(horizonEnd).toISOString())
      .map((l) => [Date.parse(l.from_at), Date.parse(l.to_at)]);
    // Marked unavailable by the maintenance manager (until a time, or until cleared).
    if (u.availability === 'unavailable' && (!u.availability_until || Date.parse(u.availability_until) > now)) {
      unavailable.push([Math.min(now, horizonStart), u.availability_until ? Date.parse(u.availability_until) : horizonEnd]);
    }

    // Attendance today: checked in ⇒ start from that branch; shift started > grace ago without check-in ⇒ absent today.
    let startBranch = u.home_branch_id;
    if (!startBranch) {
      const tb = teamIds.length ? db.get('SELECT base_branch_id FROM teams WHERE id = ?', teamIds[0]) : null;
      startBranch = tb?.base_branch_id ?? null;
    }
    let attendance = 'unknown';
    if (horizonStart <= now && now < horizonEnd) {
      const lastIn = db.get(`SELECT kind, branch_id FROM attendance WHERE user_id = ? AND at >= ? ORDER BY at DESC LIMIT 1`,
        u.id, new Date(todayStart).toISOString());
      const wd = weekday(today);
      const todayShift = shiftRules.filter((s) => s.weekday === wd).map((s) => todayStart + parseHM(s.start_time) * MIN).sort((a, b) => a - b)[0];
      if (lastIn?.kind === 'check_in') { attendance = 'present'; if (lastIn.branch_id) startBranch = lastIn.branch_id; }
      else if (lastIn?.kind === 'check_out') { attendance = 'checked_out'; unavailable.push([todayStart, todayStart + DAY]); }
      else if (todayShift !== undefined && now > todayShift + grace) { attendance = 'absent'; unavailable.push([todayStart, todayStart + DAY]); }
    }

    const busy = db.all(`SELECT t.planned_start, t.planned_end, wo.branch_id, wo.id AS work_order_id FROM tasks t JOIN work_orders wo ON wo.id = t.work_order_id
        WHERE t.assignee_id = ? AND t.status IN ('assigned','accepted','in_progress') AND t.planned_start IS NOT NULL
          AND t.planned_end > ? AND t.planned_start < ?`, u.id, new Date(horizonStart).toISOString(), new Date(horizonEnd).toISOString())
      .filter((b) => !woIds.has(b.work_order_id))
      .map((b) => ({ start: Date.parse(b.planned_start), end: Date.parse(b.planned_end), branch_id: b.branch_id, work_order_id: b.work_order_id }));

    technicians.push({ id: u.id, name: u.full_name, team_ids: teamIds, skills, shifts, unavailable, start_branch_id: startBranch, busy, attendance });
  }

  return {
    now, horizonStart, horizonEnd, sites, technicians,
    travel: buildTravelFn(db),
    workOrders: wos.map((w) => ({
      id: w.id, number: w.number, branch_id: w.branch_id, team_id: w.team_id, priority: w.priority,
      required_skill: w.required_skill, estimated_minutes: w.estimated_minutes,
      sla_due: w.sla_due_at ? Date.parse(w.sla_due_at) : null, created: Date.parse(w.created_at),
    })),
    settings: {
      weights: getSetting(db, 'scheduler.weights'),
      allow_cross_team: getSetting(db, 'scheduler.allow_cross_team'),
      critical_ignores_access_windows: getSetting(db, 'scheduler.critical_ignores_access_windows'),
      buffer_minutes: getSetting(db, 'scheduler.buffer_minutes'),
    },
  };
}

export function proposeSchedule(ctx, body = {}, guidance = null) {
  const { db, user } = ctx;
  authorize(user, 'schedule.run');
  const date = body.date || localDate(Date.now());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest('errors.invalid_date', { field: 'date' });
  const days = int(body.days ?? 1, 'days', { min: 1, max: 14 });
  const input = loadScheduleInput(ctx, {
    date, days,
    teamId: int(body.team_id, 'team_id', { optional: true }),
    workOrderIds: Array.isArray(body.work_order_ids) ? body.work_order_ids.map(Number) : null,
    includeScheduled: !!body.include_scheduled,
  });
  if (guidance) Object.assign(input, guidance);
  const result = computeSchedule(input);

  // Enrich for display.
  const woInfo = new Map(db.all(`SELECT wo.id, wo.number, wo.title, wo.priority, wo.estimated_minutes, wo.branch_id,
      b.name_ar, b.name_en, b.name_ur FROM work_orders wo JOIN branches b ON b.id = wo.branch_id`).map((r) => [r.id, r]));
  const branchName = new Map(db.all('SELECT id, name_ar, name_en, name_ur FROM branches').map((b) => [b.id, names(b)]));
  const techName = new Map(input.technicians.map((t) => [t.id, t.name]));
  const enrich = (x) => {
    const w = woInfo.get(x.work_order_id);
    return { ...x, number: w.number, title: w.title, priority: w.priority, estimated_minutes: w.estimated_minutes, branch_id: w.branch_id, branch_name: names(w) };
  };
  return {
    date, days,
    generated_at: nowIso(),
    proposals: result.proposals.map((p) => ({
      ...enrich(p),
      technician_name: techName.get(p.technician_id),
      from_branch_name: p.from_branch_id ? branchName.get(p.from_branch_id) : null,
      alternatives: p.alternatives.map((a) => ({ ...a, technician_name: techName.get(a.technician_id) })),
    })),
    unassigned: result.unassigned.map(enrich),
    technicians: input.technicians.map((t) => ({
      id: t.id, name: t.name, attendance: t.attendance, team_ids: t.team_ids, skills: t.skills,
      start_branch_id: t.start_branch_id,
      busy: t.busy.map((b) => ({ start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString(), work_order_id: b.work_order_id })),
    })),
    summary: result.summary,
  };
}

/** Apply (some of) a proposal: creates tasks through the same path as manual assignment. */
export function applySchedule(ctx, body = {}) {
  const { db, user } = ctx;
  authorize(user, 'schedule.run');
  const items = body.assignments;
  if (!Array.isArray(items) || !items.length || items.length > 500) throw badRequest('errors.invalid_value', { field: 'assignments' });
  const note = str(body.note, 'note', { optional: true, max: 500 });
  return db.tx(() => {
    const results = [];
    for (const a of items) {
      const woId = int(a.work_order_id, 'work_order_id');
      const w = db.get('SELECT * FROM work_orders WHERE id = ?', woId);
      if (!w || !can(user, 'schedule.run', woRes(db, w))) throw badRequest('errors.forbidden_work_order', { work_order_id: woId });
      results.push({ work_order_id: woId, ...assignWorkOrder(ctx, woId, a) });
    }
    audit(db, ctx, 'schedule.apply', 'schedule', null, null, { count: results.length, note, assignments: items });
    return { applied: results.length, results };
  });
}
