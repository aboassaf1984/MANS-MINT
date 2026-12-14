import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp } from './helpers.js';

let app;
before(async () => { app = await startApp(); });
after(async () => { await app.close(); });

test('admin builds a real organisation: site, team with coverage, technician with role and shifts', async () => {
  // New site: gets a general area, and teams covering every site cover it too.
  const site = await app.call('admin', 'POST', '/api/admin/branches', { company_id: app.ids.company, code: 'NEW-01', name_ar: 'فرع جديد', name_en: 'New branch', type: 'shop', hours: [], access_windows: [] });
  assert.equal(site.status, 200);
  const area = app.db.get('SELECT * FROM locations WHERE branch_id = ?', site.body.id);
  assert.equal(area.code, 'GEN');
  assert.ok(app.db.get('SELECT 1 FROM team_coverage WHERE team_id = ? AND branch_id = ? AND category_code = ?', app.ids.t.hvac, site.body.id, 'hvac'), 'HVAC team covered all sites, so it covers the new one');

  // New team for plumbing only, at the new site.
  const team = await app.call('admin', 'POST', '/api/admin/teams', { code: 'TM-PLB', name_ar: 'فريق السباكة', branch_ids: [site.body.id], categories: ['plumbing'] });
  assert.equal(team.status, 200);
  const list = (await app.call('admin', 'GET', '/api/admin/teams')).body;
  const plb = list.find((x) => x.id === team.body.id);
  assert.deepEqual(plb.branch_ids, [site.body.id]);
  assert.deepEqual(plb.categories, ['plumbing']);
  assert.equal(plb.name_en, 'فريق السباكة', 'English name falls back to Arabic');
  assert.equal((await app.call('admin', 'POST', '/api/admin/teams', { code: 'TM-PLB', name_ar: 'x' })).status, 409);
  assert.equal((await app.call('admin', 'POST', '/api/admin/teams', { code: 'TM-X', name_ar: 'x', categories: ['nope'] })).status, 400);
  assert.equal((await app.call('tl.hvac', 'GET', '/api/admin/teams')).status, 403);

  // Technician with shifts, then requester at the new site whose plumbing request is routed to the new team.
  const tech = await app.call('admin', 'POST', '/api/admin/users', {
    username: 'tech.new', full_name: 'فني جديد', password: 'Secret123', teams: [team.body.id],
    skills: [{ skill_code: 'plumbing', level: 3 }],
    shifts: [{ weekday: 0, start_time: '07:30', end_time: '16:30' }, { weekday: 1, start_time: '07:30', end_time: '16:30' }],
  });
  assert.equal(tech.status, 200);
  assert.equal(app.db.get('SELECT COUNT(*) c FROM technician_shifts WHERE user_id = ?', tech.body.id).c, 2);
  assert.equal((await app.call('admin', 'PUT', `/api/admin/users/${tech.body.id}`, { username: 'tech.new', full_name: 'فني جديد', shifts: [{ weekday: 9, start_time: '07:30', end_time: '16:30' }] })).status, 400);
  const listed = (await app.call('admin', 'GET', '/api/admin/users')).body.find((u) => u.id === tech.body.id);
  assert.equal(listed.shifts.length, 2);

  const req = await app.call('admin', 'POST', '/api/admin/users', { username: 'req.new', full_name: 'مدير الفرع', password: 'Secret123' });
  await app.call('admin', 'POST', `/api/admin/users/${req.body.id}/roles`, { role_code: 'requester', scope_type: 'branch', scope_id: site.body.id });
  const login = await fetch(`${app.base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'req.new', password: 'Secret123' }) }).then((r) => r.json());
  const r = await fetch(`${app.base}/api/requests`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` },
    body: JSON.stringify({ branch_id: site.body.id, location_id: area.id, category_code: 'plumbing', priority: 'medium', title: 'تسرب', description: 'تسرب تحت المغسلة' }),
  });
  assert.equal(r.status, 201);
  const { id } = await r.json();
  assert.equal(app.db.get('SELECT team_id FROM requests WHERE id = ?', id).team_id, team.body.id);
});

test('clean start backs up the old data and leaves only the company and one admin', async () => {
  const { freshStart } = await import('../server/db/fresh.js');
  const { openDb } = await import('../server/lib/db.js');
  const { seedReference, seedDemo } = await import('../server/db/seed.js');
  const root = mkdtempSync(join(tmpdir(), 'mm-fresh-'));
  const dbFile = join(root, 'data', 'maintenance.db');
  const uploadDir = join(root, 'data', 'uploads');
  const old = openDb(dbFile); seedReference(old); await seedDemo(old, { withActivity: false }); old.close();
  writeFileSync(join(root, 'data', 'marker.txt'), 'x');

  assert.throws(() => freshStart({ dbFile, uploadDir, password: 'short' }), /weak_password/);
  const out = freshStart({ dbFile, uploadDir, password: 'NewPass123', now: new Date('2026-12-14T08:30:00Z') });
  assert.ok(out.backupDir.endsWith('data-backup-20261214-0830'));
  assert.ok(existsSync(join(out.backupDir, 'maintenance.db')) && readdirSync(out.backupDir).includes('marker.txt'));

  const db = openDb(dbFile);
  const count = (tbl) => db.get(`SELECT COUNT(*) c FROM ${tbl}`).c;
  assert.equal(count('users'), 1);
  assert.equal(count('companies'), 1);
  for (const tbl of ['branches', 'teams', 'requests', 'work_orders', 'assets']) assert.equal(count(tbl), 0, tbl);
  assert.ok(count('roles') > 0 && count('service_categories') > 0);
  assert.equal(db.get(`SELECT role_code FROM user_roles`).role_code, 'admin');
  db.close();
});

test('any user can change their own password; other devices are signed out', async () => {
  const login = (pw) => fetch(`${app.base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'tech.saeed', password: pw }) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const other = (await login('Passw0rd!')).body.token; // e.g. a phone
  const me = (await login('Passw0rd!')).body.token;
  const change = (tok, body) => fetch(`${app.base}/api/auth/change-password`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

  assert.equal((await change(me, { current_password: 'wrong', new_password: 'NewSecret1' })).body.error, 'errors.wrong_current_password');
  assert.equal((await change(me, { current_password: 'Passw0rd!', new_password: 'short' })).body.error, 'errors.weak_password');
  const ok = await change(me, { current_password: 'Passw0rd!', new_password: 'NewSecret1' });
  assert.equal(ok.status, 200);
  const meStatus = (tok) => fetch(`${app.base}/api/me`, { headers: { authorization: `Bearer ${tok}` } }).then((r) => r.status);
  assert.equal(await meStatus(ok.body.token), 200, 'this device keeps working with the new token');
  assert.equal(await meStatus(other), 401, 'other devices are signed out');
  assert.equal((await login('Passw0rd!')).status, 401);
  assert.equal((await login('NewSecret1')).status, 200);
});
