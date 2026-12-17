import { timingSafeEqual } from 'node:crypto';
import { Router, badRequest, unauthorized, forbidden, str, int } from '../lib/http.js';
import { hashPassword, verifyPassword, issueToken, checkLoginRate, recordLoginFailure, clearLoginFailures } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { has, can } from '../lib/rbac.js';
import { verifySignature } from '../lib/events.js';
import { config } from '../config.js';
import * as requests from '../domain/requests.js';
import * as wo from '../domain/workorders.js';
import * as field from '../domain/field.js';
import * as scheduler from '../domain/scheduler.js';
import * as md from '../domain/masterdata.js';
import * as proc from '../domain/procurement.js';
import * as admin from '../domain/admin.js';
import { dashboard } from '../domain/dashboard.js';
import * as integration from '../domain/integration.js';
import * as team from '../domain/team.js';
import * as ai from '../domain/ai.js';
import { mustGet } from '../domain/common.js';

/** Routes that do not require a signed-in user. */
export const PUBLIC = new Set(['POST /api/auth/login', 'GET /api/health', 'POST /api/integration/inbound', 'GET /api/integration/events']);

export function buildRouter() {
  const r = new Router();
  const id = (ctx, k = 'id') => int(ctx.params[k], k, { min: 1 });

  r.get('/api/health', ({ db }) => ({ ok: true, db: !!db.get('SELECT 1 AS x') }));

  // ── Auth & profile ──
  r.post('/api/auth/login', (ctx) => {
    const { db, body, ip } = ctx;
    const username = str(body.username, 'username', { max: 60 });
    const password = str(body.password, 'password', { max: 200 });
    const key = `${username}|${ip}`;
    if (!checkLoginRate(key)) throw unauthorized('errors.too_many_attempts');
    const u = db.get('SELECT * FROM users WHERE username = ? AND active = 1', username);
    if (!u || !verifyPassword(password, u.password_hash)) {
      recordLoginFailure(key);
      throw unauthorized('errors.invalid_credentials');
    }
    clearLoginFailures(key);
    db.tx(() => audit(db, { user: { id: u.id }, ip }, 'auth.login', 'user', u.id));
    return { token: issueToken(u) };
  });
  r.post('/api/auth/logout-all', (ctx) => {
    ctx.db.tx(() => {
      ctx.db.run('UPDATE users SET token_version = token_version + 1 WHERE id = ?', ctx.user.id);
      audit(ctx.db, ctx, 'auth.logout_all', 'user', ctx.user.id);
    });
    return { ok: true };
  });
  r.post('/api/auth/change-password', (ctx) => {
    const { db, user, body, ip } = ctx;
    const current = str(body.current_password, 'current_password', { max: 200 });
    const next = str(body.new_password, 'new_password', { max: 200 });
    const key = `pw|${user.id}|${ip}`;
    if (!checkLoginRate(key)) throw unauthorized('errors.too_many_attempts');
    const u = db.get('SELECT * FROM users WHERE id = ?', user.id);
    if (!verifyPassword(current, u.password_hash)) {
      recordLoginFailure(key);
      throw badRequest('errors.wrong_current_password', { field: 'current_password' });
    }
    clearLoginFailures(key);
    if (next.length < 8) throw badRequest('errors.weak_password', { field: 'new_password' });
    if (next === current) throw badRequest('errors.same_password', { field: 'new_password' });
    // Signs out every other device; this device gets a fresh token.
    return db.tx(() => {
      db.run('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?', hashPassword(next), u.id);
      audit(db, ctx, 'auth.password_change', 'user', u.id);
      return { token: issueToken(db.get('SELECT * FROM users WHERE id = ?', u.id)) };
    });
  });
  r.get('/api/me', (ctx) => ({ ...admin.me(ctx), attendance: field.attendanceStatus(ctx.db, ctx.user.id) }));
  r.patch('/api/me', (ctx) => admin.updateProfile(ctx, ctx.body));
  r.get('/api/lookups', (ctx) => md.lookups(ctx));
  r.get('/api/settings/public', (ctx) => admin.publicSettings(ctx));

  // ── Requests ──
  r.get('/api/requests', (ctx) => requests.listRequests(ctx, ctx.query));
  r.post('/api/requests', (ctx) => {
    ctx.status = 201;
    const out = requests.createRequest(ctx, ctx.body);
    ai.scheduleAutoTriage(ctx.db, out.id);
    return out;
  });
  r.get('/api/requests/:id', (ctx) => requests.getRequestView(ctx, id(ctx)));
  r.post('/api/requests/:id/approve', (ctx) => requests.approveRequest(ctx, id(ctx), ctx.body));
  r.post('/api/requests/:id/reject', (ctx) => requests.rejectRequest(ctx, id(ctx), ctx.body));
  r.post('/api/requests/:id/cancel', (ctx) => requests.cancelRequest(ctx, id(ctx), ctx.body));
  r.get('/api/requests/:id/audit', (ctx) => {
    requests.getRequestView(ctx, id(ctx)); // authorizes
    return admin.entityAudit(ctx.db, 'request', id(ctx));
  });

  // ── Work orders ──
  r.get('/api/work-orders', (ctx) => wo.listWorkOrders(ctx, ctx.query));
  r.get('/api/work-orders/:id', (ctx) => ({ ...wo.getWorkOrderView(ctx, id(ctx)), quotations: proc.quotationsForWorkOrder(ctx, id(ctx)) }));
  r.get('/api/work-orders/:id/audit', (ctx) => {
    const v = wo.getWorkOrderView(ctx, id(ctx));
    const taskIds = v.tasks.map((t) => t.id);
    return [...admin.entityAudit(ctx.db, 'work_order', id(ctx)), ...taskIds.flatMap((t) => admin.entityAudit(ctx.db, 'task', t))]
      .sort((a, b) => a.id - b.id);
  });
  r.post('/api/work-orders/:id/assign', (ctx) => { wo.assignWorkOrder(ctx, id(ctx), ctx.body); return wo.getWorkOrderView(ctx, id(ctx)); });
  r.post('/api/work-orders/:id/materials', (ctx) => { wo.addMaterial(ctx, id(ctx), ctx.body); return wo.getWorkOrderView(ctx, id(ctx)); });
  r.post('/api/work-orders/:id/labor', (ctx) => { wo.addLabor(ctx, id(ctx), ctx.body); return wo.getWorkOrderView(ctx, id(ctx)); });
  r.post('/api/work-orders/:id/costs', (ctx) => { wo.addCostLine(ctx, id(ctx), ctx.body); return wo.getWorkOrderView(ctx, id(ctx)); });
  r.post('/api/work-orders/:id/overrun', (ctx) => wo.decideOverrun(ctx, id(ctx), ctx.body));
  r.post('/api/work-orders/:id/approve-completion', (ctx) => wo.approveCompletion(ctx, id(ctx)));
  r.post('/api/work-orders/:id/reject-completion', (ctx) => wo.rejectCompletion(ctx, id(ctx), ctx.body));
  r.post('/api/work-orders/:id/confirm', (ctx) => wo.confirmWorkOrder(ctx, id(ctx), ctx.body));
  r.post('/api/work-orders/:id/dispute', (ctx) => wo.disputeWorkOrder(ctx, id(ctx), ctx.body));
  r.post('/api/work-orders/:id/cancel', (ctx) => wo.cancelWorkOrder(ctx, id(ctx), ctx.body));

  // ── Technician (mobile). Mutations go through /api/sync so online and offline share one path. ──
  r.get('/api/my/tasks', (ctx) => wo.myTasks(ctx, ctx.query));
  r.post('/api/sync', (ctx) => field.applyOps(ctx, ctx.body?.ops));
  r.get('/api/attendance', (ctx) => field.listAttendance(ctx, ctx.query));

  // ── Attachments (raw body upload; resumable per file via X-Op-Id idempotency) ──
  r.post('/api/attachments', (ctx) => {
    if (!Buffer.isBuffer(ctx.body)) throw badRequest('errors.unsupported_file_type');
    ctx.status = 201;
    return field.uploadAttachment(ctx, {
      entityType: ctx.query.entity_type, entityId: ctx.query.entity_id, kind: ctx.query.kind,
      filename: ctx.query.filename, mime: ctx.contentType, data: ctx.body, opId: ctx.req.headers['x-op-id'] || null,
    });
  });
  r.get('/api/attachments/:id', (ctx) => { ctx.file = field.getAttachment(ctx, id(ctx)); });

  // ── Team board (live availability) ──
  r.get('/api/team-board', (ctx) => team.teamBoard(ctx));
  r.post('/api/technicians/:id/availability', (ctx) => team.setAvailability(ctx, id(ctx), ctx.body));

  // ── AI assistance (suggestions only) ──
  r.get('/api/ai/status', (ctx) => ai.getAiStatus(ctx));
  r.post('/api/requests/:id/ai-triage', (ctx) => ai.triageRequestFor(ctx, id(ctx)));
  r.post('/api/schedule/ai', (ctx) => ai.aiDispatch(ctx, ctx.body));

  // ── Scheduling ──
  r.post('/api/schedule/propose', (ctx) => scheduler.proposeSchedule(ctx, ctx.body));
  r.post('/api/schedule/apply', (ctx) => scheduler.applySchedule(ctx, ctx.body));

  // ── Assets & master data ──
  r.get('/api/assets', (ctx) => md.listAssets(ctx, ctx.query));
  r.post('/api/assets', (ctx) => { ctx.status = 201; return md.saveAsset(ctx, null, ctx.body); });
  r.get('/api/assets/:id', (ctx) => md.getAsset(ctx, id(ctx)));
  r.put('/api/assets/:id', (ctx) => md.saveAsset(ctx, id(ctx), ctx.body));
  r.get('/api/assets/:id/history', (ctx) => md.assetHistory(ctx, id(ctx)));
  r.get('/api/branches/:id/locations', (ctx) => md.listLocations(ctx, id(ctx)));
  r.get('/api/admin/branches', (ctx) => md.listBranchesAdmin(ctx));
  r.post('/api/admin/branches', (ctx) => md.saveBranch(ctx, null, ctx.body));
  r.put('/api/admin/branches/:id', (ctx) => md.saveBranch(ctx, id(ctx), ctx.body));
  r.post('/api/admin/locations', (ctx) => md.saveLocation(ctx, null, ctx.body));
  r.put('/api/admin/locations/:id', (ctx) => md.saveLocation(ctx, id(ctx), ctx.body));
  r.get('/api/admin/teams', (ctx) => md.listTeamsAdmin(ctx));
  r.post('/api/admin/teams', (ctx) => md.saveTeam(ctx, null, ctx.body));
  r.put('/api/admin/teams/:id', (ctx) => md.saveTeam(ctx, id(ctx), ctx.body));
  r.post('/api/admin/materials', (ctx) => md.saveMaterial(ctx, null, ctx.body));
  r.put('/api/admin/materials/:id', (ctx) => md.saveMaterial(ctx, id(ctx), ctx.body));

  // ── Procurement ──
  r.get('/api/suppliers', (ctx) => proc.listSuppliers(ctx, ctx.query));
  r.post('/api/suppliers', (ctx) => proc.saveSupplier(ctx, null, ctx.body));
  r.put('/api/suppliers/:id', (ctx) => proc.saveSupplier(ctx, id(ctx), ctx.body));
  r.get('/api/quotations', (ctx) => proc.listQuotations(ctx, ctx.query));
  r.post('/api/quotations', (ctx) => { ctx.status = 201; return proc.createQuotation(ctx, ctx.body); });
  r.get('/api/quotations/:id', (ctx) => proc.getQuotation(ctx, id(ctx)));
  r.post('/api/quotations/:id/select', (ctx) => proc.selectQuotation(ctx, id(ctx)));
  r.get('/api/material-orders', (ctx) => proc.listMaterialOrders(ctx, ctx.query));
  r.post('/api/material-orders', (ctx) => { ctx.status = 201; return proc.createMaterialOrder(ctx, ctx.body); });
  r.post('/api/material-orders/:id/status', (ctx) => proc.updateMaterialOrderStatus(ctx, id(ctx), ctx.body));

  // ── Dashboard, notifications ──
  r.get('/api/dashboard', (ctx) => dashboard(ctx, ctx.query));
  r.get('/api/notifications', (ctx) => {
    const items = ctx.db.all(`SELECT id, template, params_json, entity_type, entity_id, created_at, read_at FROM notifications
        WHERE user_id = ? AND channel = 'in_app' ORDER BY id DESC LIMIT 50`, ctx.user.id)
      .map((n) => ({ ...n, params: JSON.parse(n.params_json), params_json: undefined }));
    const unread = ctx.db.get(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND channel = 'in_app' AND read_at IS NULL`, ctx.user.id).n;
    return { unread, items };
  });
  r.post('/api/notifications/read', (ctx) => {
    const ids = Array.isArray(ctx.body?.ids) ? ctx.body.ids.map(Number) : null;
    const now = new Date().toISOString();
    if (ids) for (const n of ids) ctx.db.run(`UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL`, now, n, ctx.user.id);
    else ctx.db.run(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND channel = 'in_app' AND read_at IS NULL`, now, ctx.user.id);
    return { ok: true };
  });

  // ── Administration ──
  r.get('/api/admin/settings', (ctx) => admin.readSettings(ctx));
  r.put('/api/admin/settings', (ctx) => admin.updateSettings(ctx, ctx.body));
  r.get('/api/admin/roles', (ctx) => admin.listRoles(ctx));
  r.post('/api/admin/roles', (ctx) => { ctx.status = 201; return admin.createRole(ctx, ctx.body); });
  r.put('/api/admin/roles/:code', (ctx) => admin.renameRole(ctx, ctx.params.code, ctx.body));
  r.delete('/api/admin/roles/:code', (ctx) => admin.deleteRole(ctx, ctx.params.code));
  r.put('/api/admin/roles/:code/permissions', (ctx) => admin.setRolePermissions(ctx, ctx.params.code, ctx.body));
  r.get('/api/admin/users', (ctx) => admin.listUsers(ctx));
  r.post('/api/admin/users', (ctx) => admin.saveUser(ctx, null, ctx.body));
  r.put('/api/admin/users/:id', (ctx) => admin.saveUser(ctx, id(ctx), ctx.body));
  r.post('/api/admin/users/:id/roles', (ctx) => admin.addUserRole(ctx, id(ctx), ctx.body));
  r.delete('/api/admin/users/:id/roles/:roleId', (ctx) => admin.removeUserRole(ctx, id(ctx), id(ctx, 'roleId')));
  r.get('/api/admin/audit', (ctx) => admin.listAudit(ctx, ctx.query));

  // ── Integration (Project Management module, master data, procurement) ──
  r.post('/api/integration/inbound', (ctx) => {
    if (!verifySignature(ctx.rawBody, ctx.req.headers['x-signature'])) throw unauthorized('errors.bad_signature');
    return integration.handleInbound(ctx, ctx.body);
  });
  r.get('/api/integration/events', (ctx) => {
    const key = String(ctx.req.headers['x-integration-key'] || '');
    const secret = config.integration.secret;
    const keyOk = key.length === secret.length && timingSafeEqual(Buffer.from(key), Buffer.from(secret));
    if (!keyOk && !(ctx.user && has(ctx.user, 'integration.view'))) throw keyOk === false && !ctx.user ? unauthorized() : forbidden();
    return { events: integration.eventFeed(ctx.db, ctx.query.after, ctx.query.limit) };
  });

  return r;
}

// Re-exported for tests that need to resolve entities directly.
export { mustGet, can };
