import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, newRequestBody } from './helpers.js';

let app;
before(async () => { app = await startApp(); });
after(async () => { await app.close(); });

async function raise(overrides) {
  const r = await app.call('req.redsea', 'POST', '/api/requests', newRequestBody(app.ids, overrides));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

test('cost below threshold A: team leader approval creates the work order', async () => {
  const r = await raise();
  assert.equal(r.status, 'submitted');
  assert.equal(r.team_id, app.ids.t.hvac, 'routed to HVAC team by category coverage');
  const a = await app.call('tl.hvac', 'POST', `/api/requests/${r.id}/approve`, { estimated_cost: 1200 });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body.status, 'in_progress');
  assert.ok(a.body.work_order?.number.startsWith('WO-'));
  const wo = app.db.get('SELECT * FROM work_orders WHERE request_id = ?', r.id);
  assert.equal(wo.approved_budget, 120000, 'stored in halalas');
  assert.equal(wo.status, 'open');
  const events = app.db.all('SELECT type FROM outbox_events WHERE aggregate_id IN (?, ?)', String(r.id), String(wo.id)).map((e) => e.type);
  assert.ok(events.includes('maintenance.request.created'));
  assert.ok(events.includes('maintenance.work_order.created'));
  const audit = app.db.all(`SELECT action FROM audit_log WHERE entity_type = 'request' AND entity_id = ?`, String(r.id)).map((x) => x.action);
  assert.deepEqual(audit, ['request.create', 'request.approve']);
});

test('cost between A and B goes to Finance; above B goes Finance → Projects Manager', async () => {
  const mid = await raise();
  let a = await app.call('tl.hvac', 'POST', `/api/requests/${mid.id}/approve`, { estimated_cost: 8000 });
  assert.equal(a.body.status, 'pending_finance');
  assert.equal((await app.call('pm', 'POST', `/api/requests/${mid.id}/approve`, {})).status, 403, 'PM cannot act at the finance step');
  a = await app.call('finance', 'POST', `/api/requests/${mid.id}/approve`, {});
  assert.equal(a.body.status, 'in_progress');

  const big = await raise();
  a = await app.call('tl.hvac', 'POST', `/api/requests/${big.id}/approve`, { estimated_cost: 40000 });
  assert.equal(a.body.status, 'pending_finance');
  a = await app.call('finance', 'POST', `/api/requests/${big.id}/approve`, {});
  assert.equal(a.body.status, 'pending_pm');
  a = await app.call('pm', 'POST', `/api/requests/${big.id}/approve`, {});
  assert.equal(a.body.status, 'in_progress');
  assert.deepEqual(a.body.approvals.map((x) => x.step), ['team_leader', 'finance', 'projects_manager']);
});

test('thresholds come from settings, not code', async () => {
  const s = await app.call('admin', 'PUT', '/api/admin/settings', { 'approval.finance_threshold': 100, 'approval.pm_threshold': 500 });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const r = await raise();
  const a = await app.call('tl.hvac', 'POST', `/api/requests/${r.id}/approve`, { estimated_cost: 600 });
  assert.equal(a.body.status, 'pending_finance');
  assert.deepEqual(a.body.pending_steps, ['pending_finance', 'pending_pm']);
  const bad = await app.call('admin', 'PUT', '/api/admin/settings', { 'approval.pm_threshold': 50 });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'errors.pm_threshold_below_finance');
  const audit = app.db.get(`SELECT * FROM audit_log WHERE action = 'settings.update' ORDER BY id DESC LIMIT 1`);
  assert.match(audit.after_json, /finance_threshold/);
  await app.call('admin', 'PUT', '/api/admin/settings', { 'approval.finance_threshold': 5000, 'approval.pm_threshold': 25000 });
});

test('rejection needs a reason and notifies the requester on every channel', async () => {
  const r = await raise();
  const noReason = await app.call('tl.hvac', 'POST', `/api/requests/${r.id}/reject`, {});
  assert.equal(noReason.status, 400);
  assert.equal(noReason.body.details.field, 'reason');
  const ok = await app.call('tl.hvac', 'POST', `/api/requests/${r.id}/reject`, { reason: 'Duplicate of MR-1' });
  assert.equal(ok.body.status, 'rejected');
  const n = app.db.all(`SELECT channel, status FROM notifications WHERE user_id = ? AND template = 'request_rejected'`, app.ids.u['req.redsea']);
  assert.deepEqual(n.map((x) => x.channel).sort(), ['email', 'in_app', 'whatsapp']);
  assert.equal(n.find((x) => x.channel === 'whatsapp').status, 'queued');
});

test('team leader must enter an estimated cost; nobody approves their own request', async () => {
  const r = await raise();
  const missing = await app.call('tl.hvac', 'POST', `/api/requests/${r.id}/approve`, {});
  assert.equal(missing.status, 400);
  assert.equal(missing.body.details.field, 'estimated_cost');
  // The HQ requester has company scope; give them team-leader rights and try self-approval.
  const own = await app.call('req.hq', 'POST', '/api/requests', newRequestBody(app.ids, { branch_id: app.ids.b.hq, asset_id: app.ids.a['hq.srvac'] }));
  app.db.run(`INSERT INTO user_roles (user_id, role_code, scope_type, scope_id) VALUES (?, 'team_leader', 'team', ?)`, app.ids.u['req.hq'], app.ids.t.hvac);
  const self = await app.call('req.hq', 'POST', `/api/requests/${own.body.id}/approve`, { estimated_cost: 10 });
  assert.equal(self.status, 403);
  assert.equal(self.body.error, 'errors.self_approval');
});
