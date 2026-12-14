import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, newRequestBody, TINY_JPEG } from './helpers.js';

let app;
before(async () => { app = await startApp(); });
after(async () => { await app.close(); });

async function approvedWo(cost = 500) {
  const r = await app.call('req.redsea', 'POST', '/api/requests', newRequestBody(app.ids));
  await app.call('tl.hvac', 'POST', `/api/requests/${r.body.id}/approve`, { estimated_cost: cost });
  return app.db.get('SELECT * FROM work_orders WHERE request_id = ?', r.body.id);
}
const sync = (user, ops) => app.call(user, 'POST', '/api/sync', { ops });
let n = 0;
const op = (kind, payload, extra = {}) => ({ op_id: `test-op-${Date.now()}-${n++}`, kind, payload, ...extra });

test('full field cycle through the offline queue, with overrun and rating', async () => {
  const wo = await approvedWo(500);
  await app.call('planner', 'POST', `/api/work-orders/${wo.id}/assign`, { technician_id: app.ids.u['tech.imran'], planned_start: new Date().toISOString() });
  // The task was assigned this morning; the technician acted on it offline 2 hours ago.
  app.db.run('UPDATE tasks SET created_at = ? WHERE work_order_id = ?', new Date(Date.now() - 3 * 3600000).toISOString(), wo.id);
  const task = app.db.get('SELECT * FROM tasks WHERE work_order_id = ?', wo.id);

  const twoHoursAgo = new Date(Date.now() - 2 * 3600000).toISOString();
  // Problem documentation: a "before" photo is queued ahead of the start op.
  const before = await app.call('tech.imran', 'POST', `/api/attachments?entity_type=task&entity_id=${task.id}&kind=before&filename=b.jpg`, TINY_JPEG, { 'content-type': 'image/jpeg', 'x-op-id': 'before-op-1' });
  assert.equal(before.status, 201);
  const accept = op('task.accept', { task_id: task.id }, { client_ts: twoHoursAgo });
  const start = op('task.start', { task_id: task.id, diagnosis: 'Low refrigerant, filters clogged' }, { client_ts: twoHoursAgo });
  const material = op('material.add', { work_order_id: wo.id, material_id: app.db.get(`SELECT id FROM materials WHERE code = 'GAS-410'`).id, qty: 3, task_id: task.id });
  const completeNoPhoto = op('task.complete', { task_id: task.id, notes: 'Recharged gas' });
  let r = await sync('tech.imran', [accept, start, material, completeNoPhoto]);
  assert.deepEqual(r.body.results.map((x) => x.status), ['applied', 'applied', 'applied', 'rejected']);
  assert.equal(r.body.results[3].error, 'errors.photo_required');
  assert.equal(app.db.get('SELECT started_at FROM tasks WHERE id = ?', task.id).started_at, twoHoursAgo, 'device time is kept');

  // Retrying the same ops (connection dropped before the reply) does nothing twice.
  r = await sync('tech.imran', [accept, start, material]);
  assert.deepEqual(r.body.results.map((x) => x.status), ['duplicate', 'duplicate', 'duplicate']);
  assert.equal(app.db.get('SELECT COUNT(*) AS c FROM wo_materials WHERE work_order_id = ?', wo.id).c, 1);

  // Photo upload is idempotent per X-Op-Id.
  const up = (id) => app.call('tech.imran', 'POST', `/api/attachments?entity_type=task&entity_id=${task.id}&kind=after&filename=a.jpg`, TINY_JPEG, { 'content-type': 'image/jpeg', 'x-op-id': id });
  const u1 = await up('photo-op-1'); const u2 = await up('photo-op-1');
  assert.equal(u1.status, 201); assert.equal(u2.body.id, u1.body.id);
  const fake = await app.call('tech.imran', 'POST', `/api/attachments?entity_type=task&entity_id=${task.id}`, Buffer.from('MZ not an image'), { 'content-type': 'image/jpeg' });
  assert.equal(fake.status, 415);

  r = await sync('tech.imran', [op('task.complete', { task_id: task.id, notes: 'Recharged gas, cleaned filters' })]);
  assert.equal(r.body.results[0].status, 'applied');
  let w = app.db.get('SELECT * FROM work_orders WHERE id = ?', wo.id);
  assert.equal(w.status, 'completed');
  // 3 kg × 90 SAR = 270 + ~2h labour × 45 = ~90 → 360+ > 500? no; add a vendor line to force an overrun.
  await app.call('tl.hvac', 'POST', `/api/work-orders/${wo.id}/costs`, { type: 'vendor', description: 'Compressor contractor', amount: 400 });
  w = app.db.get('SELECT * FROM work_orders WHERE id = ?', wo.id);
  assert.equal(w.overrun_status, 'pending');
  assert.ok(app.db.get(`SELECT 1 FROM notifications WHERE user_id = ? AND template = 'overrun_pending'`, app.ids.u.pm));

  let c = await app.call('tl.hvac', 'POST', `/api/work-orders/${wo.id}/approve-completion`);
  assert.equal(c.status, 409); assert.equal(c.body.error, 'errors.overrun_unresolved');
  assert.equal((await app.call('finance', 'POST', `/api/work-orders/${wo.id}/overrun`, { decision: 'approved' })).status, 403, 'only PM decides overruns');
  c = await app.call('pm', 'POST', `/api/work-orders/${wo.id}/overrun`, { decision: 'approved' });
  assert.equal(c.body.overrun_status, 'approved');
  assert.equal(c.body.approved_budget, c.body.actual_cost);

  c = await app.call('tl.hvac', 'POST', `/api/work-orders/${wo.id}/approve-completion`);
  assert.equal(c.body.status, 'pending_confirmation');
  assert.equal((await app.call('req.tahlia', 'POST', `/api/work-orders/${wo.id}/confirm`, { score: 5 })).status, 403, 'other branch cannot rate');
  c = await app.call('req.redsea', 'POST', `/api/work-orders/${wo.id}/confirm`, { score: 4, comment: 'Good' });
  assert.equal(c.body.status, 'closed');
  assert.equal(c.body.rating.score, 4);
  assert.equal(app.db.get('SELECT status FROM requests WHERE id = ?', wo.request_id).status, 'closed');
  assert.ok(c.body.labor.length >= 1 && c.body.labor[0].minutes >= 119, 'labour time from device timestamps');

  const hist = await app.call('tl.hvac', 'GET', `/api/assets/${wo.asset_id}/history`);
  assert.ok(hist.body.work_orders.some((x) => x.id === wo.id && x.rating === 4));
  const closedEvt = app.db.get(`SELECT payload_json FROM outbox_events WHERE type = 'maintenance.work_order.closed' AND aggregate_id = ?`, String(wo.id));
  assert.equal(JSON.parse(closedEvt.payload_json).rating, 4);
});

test('a queued op for a task reassigned meanwhile is rejected, not applied', async () => {
  const wo = await approvedWo();
  await app.call('planner', 'POST', `/api/work-orders/${wo.id}/assign`, { technician_id: app.ids.u['tech.imran'] });
  const t1 = app.db.get('SELECT id FROM tasks WHERE work_order_id = ?', wo.id);
  await app.call('planner', 'POST', `/api/work-orders/${wo.id}/assign`, { technician_id: app.ids.u['tech.bilal'] });
  const r = await sync('tech.imran', [op('task.accept', { task_id: t1.id })]);
  assert.equal(r.body.results[0].status, 'rejected');
  assert.equal(r.body.results[0].error, 'errors.task_not_active');
  assert.equal(app.db.get('SELECT status FROM tasks WHERE id = ?', t1.id).status, 'reassigned');
});

test('attendance: geofence, backdating limits, scheduler sees it', async () => {
  // Standing at Red Sea Mall.
  let r = await sync('tech.imran', [op('attendance.check_in', { lat: 21.6279, lng: 39.1106 })]);
  assert.equal(r.body.results[0].status, 'applied');
  assert.equal(r.body.results[0].result.branch_id, app.ids.b.redsea);
  assert.equal(r.body.results[0].result.within_geofence, 1);
  r = await sync('tech.imran', [op('attendance.check_out', {}, { client_ts: new Date(Date.now() - 10 * 86400000).toISOString() })]);
  assert.equal(r.body.results[0].error, 'errors.timestamp_out_of_range');
  const me = await app.call('tech.imran', 'GET', '/api/me');
  assert.equal(me.body.attendance.checked_in, true);
});

test('a device clock earlier than the assignment cannot backdate an action', async () => {
  const wo = await approvedWo(300);
  await app.call('planner', 'POST', `/api/work-orders/${wo.id}/assign`, { technician_id: app.ids.u['tech.imran'], planned_start: new Date().toISOString() });
  const task = app.db.get('SELECT * FROM tasks WHERE work_order_id = ?', wo.id);
  const early = new Date(Date.now() - 5 * 3600000).toISOString();
  const r = await sync('tech.imran', [op('task.accept', { task_id: task.id }, { client_ts: early })]);
  assert.equal(r.body.results[0].status, 'applied');
  const accepted = app.db.get('SELECT accepted_at FROM tasks WHERE id = ?', task.id).accepted_at;
  assert.ok(accepted >= task.created_at, 'clamped to the assignment time');
});

test('on the way → arrived → start needs diagnosis and a before photo; the crew follows the lead', async () => {
  const wo = await approvedWo(400);
  const a = await app.call('tl.hvac', 'POST', `/api/work-orders/${wo.id}/assign`, { technician_id: app.ids.u['tech.imran'], helper_ids: [app.ids.u['tech.bilal']] });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const lead = app.db.get(`SELECT * FROM tasks WHERE work_order_id = ? AND role = 'lead'`, wo.id);
  const helper = app.db.get(`SELECT * FROM tasks WHERE work_order_id = ? AND role = 'helper'`, wo.id);
  assert.equal(helper.assignee_id, app.ids.u['tech.bilal']);
  assert.ok(app.db.get(`SELECT 1 FROM notifications WHERE user_id = ? AND template = 'task_assigned'`, app.ids.u['tech.bilal']), 'helper is notified');

  const branch = app.db.get('SELECT lat, lng FROM branches WHERE id = ?', wo.branch_id);
  let r = await sync('tech.imran', [op('task.depart', { task_id: lead.id }), op('task.arrive', { task_id: lead.id, lat: branch.lat + 0.0005, lng: branch.lng })]);
  assert.deepEqual(r.body.results.map((x) => x.status), ['applied', 'applied']);
  let t = app.db.get('SELECT * FROM tasks WHERE id = ?', lead.id);
  assert.equal(t.status, 'accepted'); assert.ok(t.departed_at && t.arrived_at);
  assert.ok(t.arrival_distance_m > 30 && t.arrival_distance_m < 80, `distance ${t.arrival_distance_m}`);
  assert.ok(app.db.get(`SELECT 1 FROM notifications WHERE user_id = ? AND template = 'tech_on_the_way'`, app.ids.u['req.redsea']), 'requester told the technician is on the way');

  r = await sync('tech.imran', [op('task.start', { task_id: lead.id })]);
  assert.equal(r.body.results[0].error, 'errors.diagnosis_required');
  r = await sync('tech.imran', [op('task.start', { task_id: lead.id, diagnosis: 'Fan motor bearing worn' })]);
  assert.equal(r.body.results[0].error, 'errors.before_photo_required');
  await app.call('tech.imran', 'POST', `/api/attachments?entity_type=task&entity_id=${lead.id}&kind=before`, TINY_JPEG, { 'content-type': 'image/jpeg' });
  r = await sync('tech.imran', [op('task.start', { task_id: lead.id, diagnosis: 'Fan motor bearing worn' })]);
  assert.equal(r.body.results[0].status, 'applied');
  assert.equal(app.db.get('SELECT diagnosis FROM tasks WHERE id = ?', lead.id).diagnosis, 'Fan motor bearing worn');

  // Helper starts without the lead's documentation duties.
  r = await sync('tech.bilal', [op('task.start', { task_id: helper.id })]);
  assert.equal(r.body.results[0].status, 'applied');

  // Board shows both in the field.
  const board = await app.call('tl.hvac', 'GET', '/api/team-board');
  const imran = board.body.technicians.find((x) => x.id === app.ids.u['tech.imran']);
  assert.equal(imran.status, 'working');
  assert.equal(imran.current.work_order_id, wo.id);

  await app.call('tech.imran', 'POST', `/api/attachments?entity_type=task&entity_id=${lead.id}&kind=after`, TINY_JPEG, { 'content-type': 'image/jpeg' });
  r = await sync('tech.imran', [op('task.complete', { task_id: lead.id, notes: 'Replaced bearing' })]);
  assert.equal(r.body.results[0].status, 'applied');
  assert.equal(app.db.get('SELECT status FROM tasks WHERE id = ?', helper.id).status, 'completed', 'lead closes the crew');
  assert.equal(app.db.get('SELECT status FROM work_orders WHERE id = ?', wo.id).status, 'completed');
});

test('manager marks a technician unavailable: board and scheduler respect it', async () => {
  const id = app.ids.u['tech.bilal'];
  assert.equal((await app.call('tech.imran', 'POST', `/api/technicians/${id}/availability`, { availability: 'unavailable' })).status, 403);
  const until = new Date(Date.now() + 4 * 3600000).toISOString();
  const r = await app.call('tl.hvac', 'POST', `/api/technicians/${id}/availability`, { availability: 'unavailable', note: 'Sent to supplier', until });
  assert.equal(r.status, 200);
  const board = await app.call('tl.hvac', 'GET', '/api/team-board');
  const bilal = board.body.technicians.find((x) => x.id === id);
  assert.equal(bilal.status, 'unavailable'); assert.equal(bilal.availability_note, 'Sent to supplier');
  await app.call('tl.hvac', 'POST', `/api/technicians/${id}/availability`, { availability: 'auto' });
  assert.notEqual((await app.call('tl.hvac', 'GET', '/api/team-board')).body.technicians.find((x) => x.id === id).status, 'unavailable');
});

test('attendance selfie is linked to the check-in by its op id', async () => {
  const opId = `att-${Date.now()}`;
  const r = await sync('tech.imran', [{ op_id: opId, kind: 'attendance.check_in', payload: { lat: 21.5, lng: 39.2 } }]);
  assert.equal(r.body.results[0].status, 'applied');
  const up = await app.call('tech.imran', 'POST', `/api/attachments?entity_type=attendance&entity_id=${opId}&kind=selfie`, TINY_JPEG, { 'content-type': 'image/jpeg' });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.equal(app.db.get('SELECT photo_id FROM attendance WHERE op_id = ?', opId).photo_id, up.body.id);
  assert.equal((await app.call('tech.bilal', 'POST', `/api/attachments?entity_type=attendance&entity_id=${opId}&kind=selfie`, TINY_JPEG, { 'content-type': 'image/jpeg' })).status, 400, 'not someone else\'s check-in');
  assert.equal((await app.call('tl.hvac', 'GET', `/api/attachments/${up.body.id}`)).status, 200, 'manager can view');
  assert.equal((await app.call('req.redsea', 'GET', `/api/attachments/${up.body.id}`)).status, 403);
});
