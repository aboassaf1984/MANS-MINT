import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeSchedule } from '../server/domain/scheduler.js';
import { expandWeekly, localMidnight, MIN, DAY } from '../server/lib/time.js';

// 2026-12-14 is a Monday (weekday 1) in Riyadh.
const DATE = '2026-12-14';
const H0 = localMidnight(DATE);
const at = (hhmm, day = 0) => { const [h, m] = hhmm.split(':').map(Number); return H0 + day * DAY + (h * 60 + m) * MIN; };
const riyadh = (ms) => new Date(ms + 3 * 3600000).toISOString().slice(11, 16);
const everyDay = (s, e) => [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_time: s, end_time: e }));

const MALL = 1, OFFICE = 2, FACTORY = 3;
function base(overrides = {}) {
  const horizonStart = H0, horizonEnd = H0 + 2 * DAY;
  return {
    now: at('06:00'), horizonStart, horizonEnd,
    sites: {
      [MALL]: { uses: 'access', windows: expandWeekly(everyDay('00:30', '07:30'), horizonStart, horizonEnd) },
      [OFFICE]: { uses: 'hours', windows: expandWeekly(everyDay('08:00', '17:00'), horizonStart, horizonEnd) },
      [FACTORY]: { uses: 'any', windows: [] },
    },
    travel: (a, b) => (a === b ? 0 : 30),
    settings: { weights: { sla: 10, travel: 1, start_hour: 2, load_hour: 3, skill: 5, cross_team: 30 }, allow_cross_team: false, critical_ignores_access_windows: false, buffer_minutes: 0 },
    technicians: [],
    workOrders: [],
    ...overrides,
  };
}
const tech = (id, skills, shift, extra = {}) => ({
  id, name: `T${id}`, team_ids: [1], skills, start_branch_id: OFFICE, busy: [], unavailable: [],
  shifts: expandWeekly(everyDay(...shift), H0, H0 + 2 * DAY), ...extra,
});
const wo = (id, branch, extra = {}) => ({ id, branch_id: branch, team_id: 1, priority: 'medium', required_skill: 'hvac', estimated_minutes: 120, sla_due: null, created: H0, ...extra });

test('mall work is only placed inside the after-closing access window', () => {
  const r = computeSchedule(base({
    technicians: [tech(1, { hvac: 3 }, ['00:00', '23:59'])],
    workOrders: [wo(10, MALL)],
  }));
  assert.equal(r.proposals.length, 1);
  const p = r.proposals[0];
  // Today's window 00:30–07:30 has passed (now 06:00 + 30 min travel → only 1h left), so tomorrow 00:30.
  assert.equal(riyadh(Date.parse(p.planned_start)), '00:30');
  assert.ok(Date.parse(p.planned_start) >= at('00:30', 1));
  assert.ok(Date.parse(p.planned_end) <= at('07:30', 1));
  assert.ok(p.reasons.some((x) => x.key === 'sched.reason_access_window'));
});

test('night-shift windows that cross midnight are honoured', () => {
  const r = computeSchedule(base({
    now: at('12:00'),
    technicians: [tech(1, { hvac: 3 }, ['22:00', '07:00'])],
    workOrders: [wo(10, MALL, { estimated_minutes: 240 })],
  }));
  const p = r.proposals[0];
  assert.equal(riyadh(Date.parse(p.planned_start)), '00:30');
  assert.equal(riyadh(Date.parse(p.planned_end)), '04:30');
});

test('skills filter technicians; missing skill is reported', () => {
  const r = computeSchedule(base({
    technicians: [tech(1, { electrical: 4 }, ['08:00', '17:00']), tech(2, { hvac: 2 }, ['08:00', '17:00'])],
    workOrders: [wo(10, OFFICE), wo(11, OFFICE, { required_skill: 'fire_safety' })],
  }));
  assert.equal(r.proposals.find((p) => p.work_order_id === 10).technician_id, 2);
  assert.deepEqual(r.unassigned, [{ work_order_id: 11, reasons: [{ key: 'sched.no_skilled_technician', params: { skill: 'fire_safety' } }] }]);
});

test('priority and SLA order the queue; travel separates consecutive jobs', () => {
  const r = computeSchedule(base({
    technicians: [tech(1, { hvac: 3 }, ['08:00', '17:00'], { start_branch_id: OFFICE })],
    workOrders: [
      wo(10, FACTORY, { priority: 'low' }),
      wo(11, FACTORY, { priority: 'critical', sla_due: at('11:00') }),
    ],
  }));
  const [first, second] = r.proposals;
  assert.equal(first.work_order_id, 11, 'critical planned first');
  assert.equal(riyadh(Date.parse(first.planned_start)), '08:30', 'shift start + 30 min travel');
  assert.equal(first.sla_risk, 'at_risk');
  assert.equal(second.work_order_id, 10);
  assert.equal(second.travel_minutes, 0, 'already at the factory');
  assert.equal(riyadh(Date.parse(second.planned_start)), '10:30');
});

test('SLA breach is flagged when no earlier slot exists', () => {
  const r = computeSchedule(base({
    technicians: [tech(1, { hvac: 3 }, ['08:00', '17:00'])],
    workOrders: [wo(11, OFFICE, { priority: 'critical', sla_due: at('09:00') })],
  }));
  assert.equal(r.proposals[0].sla_risk, 'breach');
  assert.equal(r.summary.sla_breaches, 1);
});

test('workload balancing and unavailable technicians', () => {
  const t1 = tech(1, { hvac: 3 }, ['08:00', '17:00']);
  const t2 = tech(2, { hvac: 3 }, ['08:00', '17:00'], { unavailable: [[H0, H0 + DAY]] }); // absent today
  const r = computeSchedule(base({ technicians: [t1, t2], workOrders: [wo(10, OFFICE), wo(11, OFFICE), wo(12, OFFICE)] }));
  const today = r.proposals.filter((p) => Date.parse(p.planned_start) < H0 + DAY);
  assert.ok(today.every((p) => p.technician_id === 1), 'absent technician gets nothing today');
  assert.equal(r.unassigned.length, 0);
});

test('existing planned jobs are respected (no double booking)', () => {
  const t1 = tech(1, { hvac: 3 }, ['08:00', '17:00'], { busy: [{ start: at('08:00'), end: at('12:00'), branch_id: OFFICE, work_order_id: 99 }] });
  const r = computeSchedule(base({ technicians: [t1], workOrders: [wo(10, OFFICE)] }));
  assert.equal(riyadh(Date.parse(r.proposals[0].planned_start)), '12:00');
});

test('cross-team rule from settings', () => {
  const other = tech(1, { hvac: 3 }, ['08:00', '17:00'], { team_ids: [2] });
  let r = computeSchedule(base({ technicians: [other], workOrders: [wo(10, OFFICE)] }));
  assert.equal(r.unassigned[0].reasons[0].key, 'sched.no_team_technician');
  const s = base().settings;
  r = computeSchedule(base({ technicians: [other], workOrders: [wo(10, OFFICE)], settings: { ...s, allow_cross_team: true } }));
  assert.equal(r.proposals.length, 1);
  assert.ok(r.proposals[0].reasons.some((x) => x.key === 'sched.reason_cross_team'));
});
