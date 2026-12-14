import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startApp } from './helpers.js';

let app;
before(async () => { app = await startApp({ withActivity: true }); });
after(async () => { await app.close(); });

const sign = (body) => 'sha256=' + createHmac('sha256', 'dev-integration-secret').update(body).digest('hex');
async function send(evt, sig) {
  const body = JSON.stringify(evt);
  const r = await fetch(`${app.base}/api/integration/inbound`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-signature': sig ?? sign(body) }, body });
  return { status: r.status, body: await r.json() };
}

test('inbound events must be signed', async () => {
  const r = await send({ event_id: 'e0', type: 'projects.project.upserted', data: { ref: 'P1', name: 'x' } }, 'sha256=bad');
  assert.equal(r.status, 401);
});

test('master data sync and project asset hand-over are idempotent', async () => {
  const branch = { event_id: 'evt-br-1', type: 'masterdata.branch.upserted', occurred_at: new Date().toISOString(),
    data: { ref: 'MD-BR-NEW', company_ref: 'MD-CO-001', code: 'OBH-01', name_ar: 'معرض أبحر', name_en: 'Obhur Store', type: 'shop', lat: 21.75, lng: 39.12 } };
  let r = await send(branch);
  assert.equal(r.body.status, 'applied');
  r = await send(branch);
  assert.equal(r.body.status, 'duplicate');
  assert.equal(app.db.get(`SELECT COUNT(*) AS c FROM branches WHERE external_ref = 'MD-BR-NEW'`).c, 1);

  r = await send({ event_id: 'evt-ho-1', type: 'projects.asset.handed_over', data: {
    ref: 'PRJ-ASSET-77', project_ref: 'PRJ-2026-030', project_name: 'Obhur store fit-out', branch_ref: 'MD-BR-NEW',
    type_code: 'ac_unit', code: 'OBH-AC-01', name: 'Cassette AC 3 ton', warranty_until: '2028-01-01' } });
  assert.equal(r.body.status, 'applied', JSON.stringify(r.body));
  const asset = app.db.get(`SELECT * FROM assets WHERE external_ref = 'PRJ-ASSET-77'`);
  assert.equal(asset.project_ref, 'PRJ-2026-030');
  assert.equal(asset.source, 'master');
  assert.ok(app.db.get(`SELECT 1 FROM project_refs WHERE ref = 'PRJ-2026-030'`));

  r = await send({ event_id: 'evt-bad', type: 'masterdata.asset.upserted', data: { ref: 'X', branch_ref: 'NOPE', type_code: 'ac_unit', code: 'X', name: 'X' } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'errors.unknown_reference');
});

test('outbound event feed: integration key or permission required', async () => {
  let r = await fetch(`${app.base}/api/integration/events`);
  assert.equal(r.status, 401);
  r = await fetch(`${app.base}/api/integration/events?after=0&limit=500`, { headers: { 'x-integration-key': 'dev-integration-secret' } });
  const { events } = await r.json();
  assert.ok(events.length > 5);
  const types = new Set(events.map((e) => e.type));
  for (const t of ['maintenance.request.created', 'maintenance.work_order.created', 'maintenance.work_order.closed']) assert.ok(types.has(t), t);
  assert.ok(events.every((e, i) => i === 0 || e.id > events[i - 1].id), 'ordered');
  const page2 = await (await fetch(`${app.base}/api/integration/events?after=${events[2].id}`, { headers: { 'x-integration-key': 'dev-integration-secret' } })).json();
  assert.equal(page2.events[0].id, events[3].id);
  assert.equal((await app.call('req.redsea', 'GET', '/api/integration/events')).status, 403);
  assert.equal((await app.call('admin', 'GET', '/api/integration/events')).status, 200);
});
