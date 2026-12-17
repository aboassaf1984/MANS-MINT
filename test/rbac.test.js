import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, newRequestBody } from './helpers.js';

let app;
before(async () => { app = await startApp({ withActivity: true }); });
after(async () => { await app.close(); });

test('no token → 401 on every protected route', async () => {
  for (const p of ['/api/requests', '/api/work-orders', '/api/me', '/api/admin/settings']) {
    assert.equal((await app.call(null, 'GET', p)).status, 401, p);
  }
});

test('requester: own branch only, enforced by the API', async () => {
  const other = await app.call('req.redsea', 'POST', '/api/requests', newRequestBody(app.ids, { branch_id: app.ids.b.factory, asset_id: app.ids.a['factory.gen'] }));
  assert.equal(other.status, 403);
  const list = await app.call('req.redsea', 'GET', '/api/requests');
  assert.ok(list.body.items.length > 0);
  assert.ok(list.body.items.every((r) => r.branch_id === app.ids.b.redsea));
  const factoryReq = app.db.get('SELECT id FROM requests WHERE branch_id = ?', app.ids.b.factory);
  assert.equal((await app.call('req.redsea', 'GET', `/api/requests/${factoryReq.id}`)).status, 403);
  const factoryWo = app.db.get('SELECT id FROM work_orders WHERE branch_id = ?', app.ids.b.factory);
  assert.equal((await app.call('req.redsea', 'GET', `/api/work-orders/${factoryWo.id}`)).status, 403);
  // Asset from another branch can't be attached to an own-branch request.
  const mixed = await app.call('req.redsea', 'POST', '/api/requests', newRequestBody(app.ids, { asset_id: app.ids.a['factory.gen'] }));
  assert.equal(mixed.status, 400);
  assert.equal(mixed.body.error, 'errors.asset_not_in_branch');
});

test('company-scoped requester sees all branches of the company', async () => {
  const r = await app.call('req.hq', 'GET', '/api/requests');
  const branches = new Set(r.body.items.map((x) => x.branch_id));
  assert.ok(branches.size > 1);
});

test('team leader acts only inside their team scope', async () => {
  const elecReq = app.db.get(`SELECT id FROM requests WHERE team_id = ? AND status = 'submitted'`, app.ids.t.general)
    ?? (await app.call('req.redsea', 'POST', '/api/requests', newRequestBody(app.ids, { category_code: 'doors', asset_id: app.ids.a['redsea.door'] }))).body;
  const r = await app.call('tl.hvac', 'POST', `/api/requests/${elecReq.id}/approve`, { estimated_cost: 100 });
  assert.equal(r.status, 403);
  const list = await app.call('tl.hvac', 'GET', '/api/requests');
  assert.ok(list.body.items.every((x) => x.team_id === app.ids.t.hvac));
});

test('technician sees only own tasks and cannot touch others', async () => {
  const wo = app.db.get(`SELECT id FROM work_orders WHERE status = 'open' LIMIT 1`);
  const a = await app.call('planner', 'POST', `/api/work-orders/${wo.id}/assign`, { technician_id: app.ids.u['tech.imran'], planned_start: new Date(Date.now() + 3600000).toISOString() });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const imran = await app.call('tech.imran', 'GET', '/api/work-orders');
  assert.deepEqual(imran.body.items.map((x) => x.id), [wo.id]);
  assert.equal((await app.call('tech.bilal', 'GET', `/api/work-orders/${wo.id}`)).status, 403);
  const task = app.db.get(`SELECT id FROM tasks WHERE work_order_id = ? AND status = 'assigned'`, wo.id);
  const sync = await app.call('tech.bilal', 'POST', '/api/sync', { ops: [{ op_id: 'op-bilal-0001', kind: 'task.accept', payload: { task_id: task.id } }] });
  assert.equal(sync.body.results[0].status, 'rejected');
  assert.equal(sync.body.results[0].error, 'errors.forbidden');
  assert.equal((await app.call('tech.imran', 'POST', `/api/work-orders/${wo.id}/approve-completion`)).status, 403);
  assert.equal((await app.call('tech.imran', 'GET', '/api/requests')).body.total, 0);
});

test('executive is read-only', async () => {
  assert.equal((await app.call('exec', 'GET', '/api/dashboard')).status, 200);
  assert.equal((await app.call('exec', 'POST', '/api/requests', newRequestBody(app.ids))).status, 403);
  assert.equal((await app.call('exec', 'PUT', '/api/admin/settings', { 'finance.vat_pct': 10 })).status, 403);
});

test('permissions are configurable per role at runtime', async () => {
  const roles = await app.call('admin', 'GET', '/api/admin/roles');
  const requester = roles.body.roles.find((r) => r.code === 'requester');
  const without = { ...requester.permissions }; delete without['request.create'];
  assert.equal((await app.call('admin', 'PUT', '/api/admin/roles/requester/permissions', { permissions: without })).status, 200);
  assert.equal((await app.call('req.redsea', 'POST', '/api/requests', newRequestBody(app.ids))).status, 403);
  await app.call('admin', 'PUT', '/api/admin/roles/requester/permissions', { permissions: requester.permissions });
  assert.equal((await app.call('req.redsea', 'POST', '/api/requests', newRequestBody(app.ids))).status, 201);
  const guard = await app.call('admin', 'PUT', '/api/admin/roles/admin/permissions', { permissions: {} });
  assert.equal(guard.body.error, 'errors.cannot_remove_admin_roles');
});

test('audit log is only for auditors', async () => {
  assert.equal((await app.call('planner', 'GET', '/api/admin/audit')).status, 403);
  const r = await app.call('admin', 'GET', '/api/admin/audit?entity_type=request');
  assert.ok(r.body.items.length > 0);
});

test('custom roles: create from a copy, rename, permissions limited to sensible options, delete only when unused', async () => {
  const created = await app.call('admin', 'POST', '/api/admin/roles', { name_ar: 'مشرف الفروع', copy_from: 'team_leader' });
  assert.equal(created.status, 201);
  const code = created.body.code;
  assert.match(code, /^custom_\d+$/);
  assert.equal(created.body.system, 0);
  assert.equal(created.body.permissions['wo.assign'], 'scope', 'copied from team leader');
  assert.equal((await app.call('admin', 'POST', '/api/admin/roles', { name_ar: 'مشرف الفروع' })).status, 409, 'duplicate name');

  // "own" makes no sense for creating requests: refused when saving.
  const bad = await app.call('admin', 'PUT', `/api/admin/roles/${code}/permissions`, { permissions: { 'request.create': 'own' } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'errors.mode_not_allowed');
  const ok = await app.call('admin', 'PUT', `/api/admin/roles/${code}/permissions`, { permissions: { 'wo.view': 'all', 'wo.assign': 'all', 'dashboard.view': 'all' } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.permissions, { 'wo.view': 'all', 'wo.assign': 'all', 'dashboard.view': 'all' });

  const renamed = await app.call('admin', 'PUT', `/api/admin/roles/${code}`, { name_ar: 'مشرف الفروع العام', name_en: 'Head of branches' });
  assert.equal(renamed.body.name_en, 'Head of branches');

  // Give it to a user: the user sees all work orders at once.
  const uid = app.ids.u['req.tahlia'];
  const added = await app.call('admin', 'POST', `/api/admin/users/${uid}/roles`, { role_code: code, scope_type: 'all' });
  assert.equal(added.status, 200);
  const me = await app.call('req.tahlia', 'GET', '/api/me');
  assert.ok(me.body.permissions['wo.assign']);
  assert.equal(me.body.roles.find((r) => r.role_code === code).role_name.en, 'Head of branches');
  assert.equal((await app.call('admin', 'DELETE', `/api/admin/roles/${code}`)).status, 409, 'in use');
  await app.call('admin', 'DELETE', `/api/admin/users/${uid}/roles/${added.body.id}`);
  assert.equal((await app.call('admin', 'DELETE', `/api/admin/roles/${code}`)).status, 200);
  assert.equal((await app.call('admin', 'DELETE', '/api/admin/roles/requester')).status, 409, 'built-in roles stay');
  assert.equal((await app.call('tl.hvac', 'POST', '/api/admin/roles', { name_ar: 'x' })).status, 403);
});

test('a nonsensical grant already stored in the database is ignored', async () => {
  // e.g. "own" on request.create would have allowed creating requests for any branch.
  app.db.run("INSERT INTO roles (code, name_ar, name_en, system) VALUES ('legacy_bad', 'قديم', 'Legacy', 0)");
  app.db.run("INSERT INTO role_permissions (role_code, permission_code, scope_mode) VALUES ('legacy_bad', 'request.create', 'own')");
  app.db.run("INSERT INTO user_roles (user_id, role_code, scope_type, scope_id) VALUES (?, 'legacy_bad', 'all', NULL)", app.ids.u['tech.saeed']);
  const r = await app.call('tech.saeed', 'POST', '/api/requests', { branch_id: app.ids.b.redsea, asset_id: app.ids.a['redsea.ac1'], category_code: 'hvac', priority: 'low', title: 'x', description: 'y' });
  assert.equal(r.status, 403);
});

test('profile shows role and scope names, not numbers', async () => {
  const me = await app.call('req.redsea', 'GET', '/api/me');
  const r = me.body.roles[0];
  assert.equal(r.role_name.en, 'Requester');
  assert.equal(r.scope_name.en, 'Red Sea Mall Store');
});

test('maintenance manager: every team and branch, but no finance approval or administration', async () => {
  const board = await app.call('mm.manager', 'GET', '/api/team-board');
  assert.equal(board.status, 200);
  assert.ok(board.body.technicians.length >= 6, 'sees the technicians of every team');

  const r = await app.call('req.factory', 'POST', '/api/requests', newRequestBody(app.ids, { branch_id: app.ids.b.factory, asset_id: undefined, location_id: app.db.get('SELECT id FROM locations WHERE branch_id = ?', app.ids.b.factory).id, category_code: 'plumbing' }));
  assert.equal(r.status, 201);
  const ok = await app.call('mm.manager', 'POST', `/api/requests/${r.body.id}/approve`, { estimated_cost: 300 });
  assert.equal(ok.status, 200, 'approves requests of any team');
  const wo = app.db.get('SELECT * FROM work_orders WHERE request_id = ?', r.body.id);
  const assigned = await app.call('mm.manager', 'POST', `/api/work-orders/${wo.id}/assign`, { technician_id: app.ids.u['tech.saeed'], planned_start: new Date().toISOString() });
  assert.equal(assigned.status, 200, 'assigns work in any team');

  assert.equal((await app.call('mm.manager', 'GET', '/api/admin/users')).status, 403);
  assert.equal((await app.call('mm.manager', 'GET', '/api/admin/settings')).status, 403);
  const me = (await app.call('mm.manager', 'GET', '/api/me')).body;
  assert.ok(!me.permissions['request.approve_finance'] && !me.permissions['request.approve_pm']);
  assert.ok(me.permissions['asset.manage'] && me.permissions['schedule.run']);
});
