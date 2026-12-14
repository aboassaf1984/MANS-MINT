import { can, has } from '../lib/rbac.js';
import { badRequest, forbidden, isoDate, oneOf, str } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { getSetting } from '../lib/settings.js';
import { nowIso, localDate, localMidnight, expandWeekly, MIN, DAY } from '../lib/time.js';
import { mustGet, names, PRIORITY_RANK } from './common.js';

/*
 * Live team board for the maintenance manager / team leaders: who is available right now, who is on
 * the way, on site or working, who has not checked in, plus the queue of work orders waiting for a
 * technician. Status precedence:
 *   unavailable (set by the manager) › on_leave › working › on_site › on_the_way › checked_out
 *   › available (checked in) › late (shift started, no check-in after grace) › not_checked_in › off_shift
 */

const FIELD_STAGE = (t) => (t.status === 'in_progress' ? 'working' : t.arrived_at ? 'on_site' : t.departed_at ? 'on_the_way' : t.status);

function boardScope(user) {
  if (!has(user, 'wo.assign') && !has(user, 'attendance.view')) throw forbidden();
}
const seesTeam = (user, teamId) => can(user, 'wo.assign', { team_id: teamId }) || can(user, 'attendance.view', { team_id: teamId });

export function technicianStates(db, user, { now = Date.now() } = {}) {
  const today = localDate(now);
  const todayStart = localMidnight(today);
  const grace = getSetting(db, 'attendance.grace_minutes') * MIN;
  const rows = db.all(`SELECT DISTINCT u.id, u.full_name, u.whatsapp, u.home_branch_id, u.availability, u.availability_note, u.availability_until
      FROM users u JOIN user_roles ur ON ur.user_id = u.id AND ur.role_code = 'technician' WHERE u.active = 1 ORDER BY u.full_name`);
  const teamName = new Map(db.all('SELECT id, name_ar, name_en, name_ur FROM teams').map((t) => [t.id, names(t)]));
  const branchName = new Map(db.all('SELECT id, name_ar, name_en, name_ur FROM branches').map((b) => [b.id, names(b)]));
  const out = [];
  for (const u of rows) {
    const teamIds = db.all('SELECT team_id FROM team_members WHERE user_id = ?', u.id).map((r) => r.team_id);
    if (!teamIds.some((t) => seesTeam(user, t)) && !can(user, 'wo.assign', { branch_id: u.home_branch_id })) continue;

    const skills = db.all('SELECT skill_code, level FROM technician_skills WHERE user_id = ? ORDER BY level DESC', u.id);
    const shiftRules = db.all('SELECT weekday, start_time, end_time FROM technician_shifts WHERE user_id = ?', u.id);
    const shiftsToday = expandWeekly(shiftRules, todayStart - DAY / 2, todayStart + DAY + DAY / 2);
    const onShiftNow = shiftsToday.some(([s, e]) => s <= now && now < e);
    const currentShift = shiftsToday.find(([s, e]) => s <= now && now < e) || shiftsToday.find(([s]) => s > now);
    const leave = db.get('SELECT reason, to_at FROM technician_leave WHERE user_id = ? AND from_at <= ? AND to_at > ?', u.id, new Date(now).toISOString(), new Date(now).toISOString());
    const att = db.all(`SELECT a.kind, a.at, a.branch_id, a.within_geofence, a.photo_id FROM attendance a WHERE a.user_id = ? AND a.at >= ? ORDER BY a.at`,
      u.id, new Date(todayStart - DAY / 2).toISOString());
    const lastAtt = att[att.length - 1] ?? null;
    const lastIn = [...att].reverse().find((a) => a.kind === 'check_in') ?? null;

    const tasks = db.all(`SELECT t.id, t.status, t.role, t.planned_start, t.planned_end, t.accepted_at, t.departed_at, t.arrived_at, t.started_at,
          t.arrival_distance_m, wo.id AS work_order_id, wo.number, wo.title, wo.priority, wo.branch_id, wo.sla_due_at
        FROM tasks t JOIN work_orders wo ON wo.id = t.work_order_id
        WHERE t.assignee_id = ? AND t.status IN ('assigned','accepted','in_progress') ORDER BY t.planned_start`, u.id);
    const stageRank = { working: 0, on_site: 1, on_the_way: 2, accepted: 3, assigned: 4 };
    const withStage = tasks.map((t) => ({ ...t, stage: FIELD_STAGE(t), branch_name: branchName.get(t.branch_id) }));
    const current = [...withStage].sort((a, b) => stageRank[a.stage] - stageRank[b.stage])[0] ?? null;
    const doneToday = db.get(`SELECT COUNT(*) AS n FROM tasks WHERE assignee_id = ? AND status = 'completed' AND completed_at >= ?`,
      u.id, new Date(todayStart).toISOString()).n;
    const plannedMin = withStage.reduce((s, t) => s + (t.planned_start && t.planned_end ? (Date.parse(t.planned_end) - Date.parse(t.planned_start)) / MIN : 0), 0);

    const manual = u.availability === 'unavailable' && (!u.availability_until || Date.parse(u.availability_until) > now);
    let status;
    if (manual) status = 'unavailable';
    else if (leave) status = 'on_leave';
    else if (current && ['working', 'on_site', 'on_the_way'].includes(current.stage)) status = current.stage;
    else if (lastAtt?.kind === 'check_out' && Date.parse(lastAtt.at) >= todayStart) status = 'checked_out';
    else if (lastAtt?.kind === 'check_in') status = 'available';
    else if (onShiftNow && currentShift && now > currentShift[0] + grace) status = 'late';
    else if (onShiftNow) status = 'not_checked_in';
    else status = 'off_shift';

    out.push({
      id: u.id, name: u.full_name, whatsapp: u.whatsapp,
      teams: teamIds.map((t) => ({ id: t, name: teamName.get(t) })), team_ids: teamIds,
      skills, status,
      availability_note: manual ? u.availability_note : null, availability_until: manual ? u.availability_until : null,
      leave_until: leave?.to_at ?? null,
      shift: currentShift ? { start: new Date(currentShift[0]).toISOString(), end: new Date(currentShift[1]).toISOString(), now: onShiftNow } : null,
      attendance: lastIn ? { at: lastIn.at, branch_name: lastIn.branch_id ? branchName.get(lastIn.branch_id) : null, within_geofence: lastIn.within_geofence, photo_id: lastIn.photo_id } : null,
      checked_out_at: lastAtt?.kind === 'check_out' ? lastAtt.at : null,
      current, queue: withStage.filter((t) => t !== current), done_today: doneToday, planned_minutes: Math.round(plannedMin),
    });
  }
  return out;
}

/** Work orders waiting for a technician, most urgent first. */
export function dispatchQueue(db, user) {
  const rows = db.all(`SELECT wo.id, wo.number, wo.title, wo.priority, wo.status, wo.branch_id, wo.team_id, wo.required_skill, wo.estimated_minutes,
        wo.sla_due_at, wo.created_at, wo.company_id, wo.requester_id, r.description, r.ai_triage,
        b.name_ar, b.name_en, b.name_ur, a.name AS asset_name
      FROM work_orders wo JOIN requests r ON r.id = wo.request_id JOIN branches b ON b.id = wo.branch_id LEFT JOIN assets a ON a.id = wo.asset_id
      WHERE wo.status = 'open'`);
  return rows
    .filter((w) => can(user, 'wo.assign', { company_id: w.company_id, branch_id: w.branch_id, team_id: w.team_id, owner_id: w.requester_id, assignee_ids: [] }))
    .map((w) => {
      const ai = w.ai_triage ? JSON.parse(w.ai_triage) : null;
      return {
        id: w.id, number: w.number, title: w.title, priority: w.priority, branch_id: w.branch_id, branch_name: names(w),
        team_id: w.team_id, required_skill: w.required_skill, estimated_minutes: w.estimated_minutes, sla_due_at: w.sla_due_at,
        created_at: w.created_at, asset_name: w.asset_name, description: w.description,
        ai_summary: ai?.summary ?? null, ai_crew_size: ai?.crew_size ?? null,
      };
    })
    .sort((a, b) => (PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]) || ((a.sla_due_at || '9') < (b.sla_due_at || '9') ? -1 : 1));
}

export function teamBoard(ctx) {
  const { db, user } = ctx;
  boardScope(user);
  const techs = technicianStates(db, user);
  const counts = {};
  for (const t of techs) counts[t.status] = (counts[t.status] || 0) + 1;
  return { generated_at: nowIso(), technicians: techs, counts, queue: has(user, 'wo.assign') ? dispatchQueue(db, user) : [] };
}

/** Manager marks a technician unavailable (e.g. sent on an errand) or back to automatic status. */
export function setAvailability(ctx, userId, body = {}) {
  const { db, user } = ctx;
  const tech = mustGet(db, 'SELECT id, availability, availability_note, availability_until FROM users WHERE id = ?', userId);
  const teams = db.all('SELECT team_id FROM team_members WHERE user_id = ?', userId).map((r) => r.team_id);
  if (!teams.some((t) => can(user, 'wo.assign', { team_id: t }))) throw forbidden();
  const availability = oneOf(body.availability, 'availability', ['auto', 'unavailable']);
  const patch = availability === 'auto'
    ? { availability, availability_note: null, availability_until: null }
    : { availability, availability_note: str(body.note, 'note', { optional: true, max: 300 }), availability_until: isoDate(body.until, 'until', { optional: true }) };
  if (patch.availability_until && Date.parse(patch.availability_until) <= Date.now()) throw badRequest('errors.invalid_date', { field: 'until' });
  return db.tx(() => {
    db.update('users', userId, patch);
    audit(db, ctx, 'user.availability', 'user', userId,
      { availability: tech.availability, note: tech.availability_note, until: tech.availability_until }, patch);
    return { id: userId, ...patch };
  });
}
