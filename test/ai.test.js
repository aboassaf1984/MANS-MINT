import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import Anthropic from '@anthropic-ai/sdk';
import { startApp, newRequestBody } from './helpers.js';
import { setAiClientForTests } from '../server/lib/ai.js';

// A local stand-in for the Anthropic API: records each request and answers with a canned JSON reply.
let app, mock, seen = [], reply = null;
before(async () => {
  app = await startApp({ withActivity: true });
  mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
      const out = typeof reply === 'function' ? reply(JSON.parse(body)) : reply;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: out.stop_reason || 'end_turn',
        content: [{ type: 'text', text: JSON.stringify(out.json ?? {}) }], usage: { input_tokens: 10, output_tokens: 10 },
      }));
    });
  });
  await new Promise((r) => mock.listen(0, r));
  setAiClientForTests(new Anthropic({ apiKey: 'test-key', baseURL: `http://127.0.0.1:${mock.address().port}`, maxRetries: 0 }));
});
after(async () => { setAiClientForTests(null); mock.close(); await app.close(); });

const ml = (s) => ({ ar: s, en: s, ur: s });

test('AI triage: structured request, stored as a suggestion, hidden from the requester', async () => {
  const r = await app.call('req.redsea', 'POST', '/api/requests', newRequestBody(app.ids, { title: 'Water dripping from AC onto the cash desk' }));
  reply = { json: {
    summary: ml('AC drain blocked'), category_code: 'hvac', priority: 'critical', priority_reason: ml('Water near electrics'), required_skill: 'hvac',
    estimated_minutes: 9999, estimated_cost_min_sar: 300, estimated_cost_max_sar: 100, crew_size: 2,
    likely_causes: [ml('Blocked drain line')], safety_notes: [ml('Isolate power to the till')], suggested_materials: ['Drain pan tablets'],
    questions_for_requester: [], confidence: 'high',
  } };
  const t = await app.call('tl.hvac', 'POST', `/api/requests/${r.body.id}/ai-triage`);
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.equal(t.body.priority, 'critical');
  assert.equal(t.body.estimated_minutes, 1440, 'clamped to one day');
  assert.equal(t.body.estimated_cost_max_sar, 300, 'max ≥ min');

  const call = seen.at(-1);
  assert.match(call.url, /^\/v1\/messages/);
  assert.equal(call.body.model, 'claude-opus-5-5');
  assert.equal(call.body.fallbacks, 'default');
  assert.match(call.headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
  assert.equal(call.body.output_config.format.type, 'json_schema');
  assert.ok(call.body.output_config.format.schema.properties.category_code.enum.includes('hvac'));
  assert.match(JSON.stringify(call.body.messages), /Water dripping/);

  const asTl = await app.call('tl.hvac', 'GET', `/api/requests/${r.body.id}`);
  assert.equal(asTl.body.ai_triage.priority, 'critical');
  const asReq = await app.call('req.redsea', 'GET', `/api/requests/${r.body.id}`);
  assert.equal(asReq.body.ai_triage, null);
  assert.equal((await app.call('req.redsea', 'POST', `/api/requests/${r.body.id}/ai-triage`)).status, 403);
  const list = await app.call('req.redsea', 'GET', '/api/requests');
  assert.ok(list.body.items.every((x) => x.ai_triage === undefined));
});

test('AI refusal and bad output become clear errors', async () => {
  const r = await app.call('req.redsea', 'POST', '/api/requests', newRequestBody(app.ids));
  reply = { stop_reason: 'refusal', json: {} };
  assert.equal((await app.call('tl.hvac', 'POST', `/api/requests/${r.body.id}/ai-triage`)).body.error, 'errors.ai_refused');
});

test('AI dispatch guides the scheduler but cannot break its rules', async () => {
  const board = await app.call('planner', 'GET', '/api/team-board');
  const open = board.body.queue;
  assert.ok(open.length >= 2);
  const techs = board.body.technicians;
  reply = (body) => {
    const input = JSON.parse(body.messages[0].content[0].text);
    const jobs = input.jobs;
    return { json: {
      overview: ml('Door first, then cooling.'),
      order: [...jobs].reverse().map((j) => j.id).concat([999999]),
      picks: jobs.map((j) => ({ work_order_id: j.id, technician_id: j.candidates[0] ?? 0, urgency: 'today', reason: ml(`pick ${j.number}`) }))
        .concat([{ work_order_id: jobs[0].id, technician_id: 424242, urgency: 'now', reason: ml('invalid tech') }]),
    } };
  };
  const r = await app.call('planner', 'POST', '/api/schedule/ai', { days: 3 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.ai.overview.en);
  assert.ok(!r.body.ai.order.includes(999999), 'unknown ids dropped');
  for (const p of r.body.proposals) {
    assert.ok(techs.some((t) => t.id === p.technician_id), 'only real technicians');
    assert.ok(p.reasons.some((x) => x.key.startsWith('sched.reason_ai')), 'reason explains AI influence');
  }
  assert.ok(seen.at(-1).body.system.includes('dispatch'));
});
