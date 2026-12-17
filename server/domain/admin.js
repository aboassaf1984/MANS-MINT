import { authorize, has, loadPrincipal } from '../lib/rbac.js';
import { badRequest, conflict, str, int, oneOf } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { getAllSettings, setSettings } from '../lib/settings.js';
import { hashPassword } from '../lib/auth.js';
import { nowIso, isHM } from '../lib/time.js';
import { toHalalas, toSar } from '../lib/money.js';
import { mustGet, names } from './common.js';
import { PERMISSION_MODES, modeAllowed } from '../db/rbac-defaults.js';

const SCOPE_MODES = ['all', 'scope', 'own', 'assigned'];
const SCOPE_TYPES = ['all', 'company', 'branch', 'team'];

// ───────────── Settings ─────────────
export function readSettings(ctx) {
  authorize(ctx.user, 'settings.manage');
  return getAllSettings(ctx.db);
}
/** Non-sensitive settings every signed-in user needs (thresholds shown in forms, SLA, VAT). */
export function publicSettings(ctx) {
  const s = getAllSettings(ctx.db);
  return {
    'approval.finance_threshold': s['approval.finance_threshold'],
    'approval.pm_threshold': s['approval.pm_threshold'],
    'sla.hours': s['sla.hours'],
    'finance.vat_pct': s['finance.vat_pct'],
    'completion.require_photo': s['completion.require_photo'],
    'field.require_diagnosis': s['field.require_diagnosis'],
    'field.require_before_photo': s['field.require_before_photo'],
    'attendance.require_selfie': s['attendance.require_selfie'],
    'ai.enabled': s['ai.enabled'],
  };
}
export function updateSettings(ctx, body) {
  const { db, user } = ctx;
  authorize(user, 'settings.manage');
  return db.tx(() => {
    const before = getAllSettings(db);
    const changed = setSettings(db, body, user.id);
    audit(db, ctx, 'settings.update', 'settings', null, Object.fromEntries(Object.keys(changed).map((k) => [k, before[k]])), changed);
    return getAllSettings(db);
  });
}

// ───────────── Roles and permissions ─────────────
export function listRoles(ctx) {
  const { db, user } = ctx;
  authorize(user, 'roles.manage');
  const perms = db.all('SELECT * FROM permissions ORDER BY module, code')
    .map((p) => ({ ...p, modes: PERMISSION_MODES[p.code] || SCOPE_MODES }));
  const roles = db.all('SELECT * FROM roles ORDER BY system DESC, rowid').map((r) => ({
    ...r, name: names(r),
    permissions: Object.fromEntries(db.all('SELECT permission_code, scope_mode FROM role_permissions WHERE role_code = ?', r.code).map((p) => [p.permission_code, p.scope_mode])),
    users: db.all(`SELECT DISTINCT u.id, u.full_name, u.active FROM user_roles ur JOIN users u ON u.id = ur.user_id
        WHERE ur.role_code = ? ORDER BY u.full_name`, r.code),
  }));
  return { permissions: perms, roles, scope_modes: SCOPE_MODES };
}

/** Replace a role's permission set: body.permissions = { "request.view": "scope", ... } */
export function setRolePermissions(ctx, roleCode, body) {
  const { db, user } = ctx;
  authorize(user, 'roles.manage');
  mustGet(db, 'SELECT code FROM roles WHERE code = ?', roleCode);
  const map = body?.permissions;
  if (!map || typeof map !== 'object') throw badRequest('errors.invalid_value', { field: 'permissions' });
  const known = new Set(db.all('SELECT code FROM permissions').map((p) => p.code));
  for (const [p, m] of Object.entries(map)) {
    if (!known.has(p)) throw badRequest('errors.invalid_value', { field: p });
    oneOf(m, p, SCOPE_MODES);
    if (!modeAllowed(p, m)) throw badRequest('errors.mode_not_allowed', { field: p });
  }
  // Safety: an admin must not remove their own ability to manage roles.
  if (roleCode === 'admin' && map['roles.manage'] !== 'all') throw conflict('errors.cannot_remove_admin_roles');
  return db.tx(() => {
    const before = Object.fromEntries(db.all('SELECT permission_code, scope_mode FROM role_permissions WHERE role_code = ?', roleCode).map((p) => [p.permission_code, p.scope_mode]));
    db.run('DELETE FROM role_permissions WHERE role_code = ?', roleCode);
    for (const [p, m] of Object.entries(map)) db.insert('role_permissions', { role_code: roleCode, permission_code: p, scope_mode: m });
    audit(db, ctx, 'role.permissions_update', 'role', roleCode, before, map);
    return listRoles(ctx).roles.find((r) => r.code === roleCode);
  });
}

/** New role: body = { name_ar, name_en?, name_ur?, copy_from? } (copy_from = a role whose permissions to start from). */
export function createRole(ctx, body = {}) {
  const { db, user } = ctx;
  authorize(user, 'roles.manage');
  const row = roleNames(body);
  const from = body.copy_from ? mustGet(db, 'SELECT code FROM roles WHERE code = ?', body.copy_from).code : null;
  return db.tx(() => {
    if (db.get('SELECT 1 FROM roles WHERE name_ar = ? OR name_en = ?', row.name_ar, row.name_en)) throw conflict('errors.duplicate_name', { field: 'name_ar' });
    let n = db.get("SELECT COUNT(*) AS n FROM roles WHERE system = 0").n + 1;
    while (db.get('SELECT 1 FROM roles WHERE code = ?', `custom_${n}`)) n++;
    const code = `custom_${n}`;
    db.insert('roles', { code, ...row, system: 0 });
    if (from) {
      for (const g of db.all('SELECT permission_code, scope_mode FROM role_permissions WHERE role_code = ?', from)) {
        db.insert('role_permissions', { role_code: code, permission_code: g.permission_code, scope_mode: g.scope_mode });
      }
    }
    audit(db, ctx, 'role.create', 'role', code, null, { ...row, copy_from: from });
    return listRoles(ctx).roles.find((r) => r.code === code);
  });
}

export function renameRole(ctx, code, body = {}) {
  const { db, user } = ctx;
  authorize(user, 'roles.manage');
  const before = mustGet(db, 'SELECT * FROM roles WHERE code = ?', code);
  const row = roleNames(body);
  return db.tx(() => {
    if (db.get('SELECT 1 FROM roles WHERE (name_ar = ? OR name_en = ?) AND code <> ?', row.name_ar, row.name_en, code)) throw conflict('errors.duplicate_name', { field: 'name_ar' });
    db.run('UPDATE roles SET name_ar = ?, name_en = ?, name_ur = ? WHERE code = ?', row.name_ar, row.name_en, row.name_ur, code);
    audit(db, ctx, 'role.rename', 'role', code, before, row);
    return listRoles(ctx).roles.find((r) => r.code === code);
  });
}

/** Only roles created by the organisation, and only when no user holds them. */
export function deleteRole(ctx, code) {
  const { db, user } = ctx;
  authorize(user, 'roles.manage');
  const role = mustGet(db, 'SELECT * FROM roles WHERE code = ?', code);
  if (role.system) throw conflict('errors.role_builtin');
  if (db.get('SELECT 1 FROM user_roles WHERE role_code = ?', code)) throw conflict('errors.role_in_use');
  return db.tx(() => {
    db.run('DELETE FROM role_permissions WHERE role_code = ?', code);
    db.run('DELETE FROM roles WHERE code = ?', code);
    audit(db, ctx, 'role.delete', 'role', code, role, null);
    return { ok: true };
  });
}

function roleNames(body) {
  const name_ar = str(body.name_ar, 'name_ar', { max: 100 });
  return { name_ar, name_en: str(body.name_en || name_ar, 'name_en', { max: 100 }), name_ur: str(body.name_ur, 'name_ur', { optional: true, max: 100 }) || null };
}

// ───────────── Users ─────────────
export function listUsers(ctx) {
  const { db, user } = ctx;
  authorize(user, 'users.manage');
  return db.all('SELECT id, username, full_name, email, whatsapp, locale, calendar, company_id, home_branch_id, hourly_rate, active FROM users ORDER BY id')
    .map((u) => ({
      ...u, hourly_rate: toSar(u.hourly_rate),
      roles: db.all('SELECT id, role_code, scope_type, scope_id FROM user_roles WHERE user_id = ?', u.id),
      teams: db.all('SELECT team_id FROM team_members WHERE user_id = ?', u.id).map((t) => t.team_id),
      skills: db.all('SELECT skill_code, level FROM technician_skills WHERE user_id = ?', u.id),
      shifts: db.all('SELECT weekday, start_time, end_time FROM technician_shifts WHERE user_id = ? ORDER BY weekday, start_time', u.id),
    }));
}

export function saveUser(ctx, id, body = {}) {
  const { db, user } = ctx;
  authorize(user, 'users.manage');
  const row = {
    username: str(body.username, 'username', { max: 60 }),
    full_name: str(body.full_name, 'full_name', { max: 200 }),
    email: str(body.email, 'email', { optional: true, max: 200 }),
    whatsapp: str(body.whatsapp, 'whatsapp', { optional: true, max: 20 }),
    locale: oneOf(body.locale || 'ar', 'locale', ['ar', 'en', 'ur']),
    calendar: oneOf(body.calendar || 'both', 'calendar', ['gregory', 'islamic-umalqura', 'both']),
    company_id: int(body.company_id, 'company_id', { optional: true }),
    home_branch_id: int(body.home_branch_id, 'home_branch_id', { optional: true }),
    hourly_rate: body.hourly_rate === undefined || body.hourly_rate === null || body.hourly_rate === '' ? null : toHalalas(Number(body.hourly_rate)),
    active: body.active === false ? 0 : 1,
  };
  if (row.whatsapp && !/^\+\d{8,15}$/.test(row.whatsapp)) throw badRequest('errors.invalid_phone', { field: 'whatsapp' });
  return db.tx(() => {
    const dup = db.get('SELECT id FROM users WHERE username = ?', row.username);
    if (dup && dup.id !== id) throw conflict('errors.duplicate_code', { field: 'username' });
    let uid = id;
    if (id) {
      const before = mustGet(db, 'SELECT * FROM users WHERE id = ?', id);
      const patch = { ...row };
      if (body.password) { patch.password_hash = hashPassword(validPassword(body.password)); patch.token_version = before.token_version + 1; }
      if (!row.active && before.active) patch.token_version = before.token_version + 1;
      db.update('users', id, patch);
      audit(db, ctx, 'user.update', 'user', id, before, patch);
    } else {
      uid = db.insert('users', { ...row, password_hash: hashPassword(validPassword(body.password)), created_at: nowIso() });
      audit(db, ctx, 'user.create', 'user', uid, null, row);
    }
    if (Array.isArray(body.teams)) {
      db.run('DELETE FROM team_members WHERE user_id = ?', uid);
      for (const t of body.teams) db.insert('team_members', { team_id: int(t, 'teams'), user_id: uid });
    }
    if (Array.isArray(body.shifts)) {
      db.run('DELETE FROM technician_shifts WHERE user_id = ?', uid);
      for (const sh of body.shifts) {
        const weekday = int(sh.weekday, 'shifts', { min: 0, max: 6 });
        if (!isHM(sh.start_time) || !isHM(sh.end_time)) throw badRequest('errors.invalid_time', { field: 'shifts' });
        db.insert('technician_shifts', { user_id: uid, weekday, start_time: sh.start_time, end_time: sh.end_time });
      }
    }
    if (Array.isArray(body.skills)) {
      db.run('DELETE FROM technician_skills WHERE user_id = ?', uid);
      for (const s of body.skills) db.insert('technician_skills', { user_id: uid, skill_code: s.skill_code, level: int(s.level, 'level', { min: 1, max: 5 }) });
    }
    return { id: uid };
  });
}

function validPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) throw badRequest('errors.weak_password', { field: 'password' });
  return pw;
}

export function addUserRole(ctx, userId, body = {}) {
  const { db, user } = ctx;
  authorize(user, 'users.manage');
  mustGet(db, 'SELECT id FROM users WHERE id = ?', userId);
  const role = mustGet(db, 'SELECT code FROM roles WHERE code = ?', body.role_code).code;
  const scopeType = oneOf(body.scope_type, 'scope_type', SCOPE_TYPES);
  const scopeId = scopeType === 'all' ? null : int(body.scope_id, 'scope_id');
  const table = { company: 'companies', branch: 'branches', team: 'teams' }[scopeType];
  if (table && !db.get(`SELECT 1 FROM ${table} WHERE id = ?`, scopeId)) throw badRequest('errors.invalid_value', { field: 'scope_id' });
  return db.tx(() => {
    if (db.get('SELECT 1 FROM user_roles WHERE user_id = ? AND role_code = ? AND scope_type = ? AND scope_id IS ?', userId, role, scopeType, scopeId)) throw conflict('errors.duplicate');
    const id = db.insert('user_roles', { user_id: userId, role_code: role, scope_type: scopeType, scope_id: scopeId });
    audit(db, ctx, 'user.role_add', 'user', userId, null, { role_code: role, scope_type: scopeType, scope_id: scopeId });
    return { id };
  });
}

export function removeUserRole(ctx, userId, roleId) {
  const { db, user } = ctx;
  authorize(user, 'users.manage');
  return db.tx(() => {
    const r = mustGet(db, 'SELECT * FROM user_roles WHERE id = ? AND user_id = ?', roleId, userId);
    if (userId === user.id && r.role_code === 'admin') throw conflict('errors.cannot_remove_own_admin');
    db.run('DELETE FROM user_roles WHERE id = ?', roleId);
    audit(db, ctx, 'user.role_remove', 'user', userId, r, null);
    return { ok: true };
  });
}

// ───────────── Audit log ─────────────
export function listAudit(ctx, q = {}) {
  const { db, user } = ctx;
  authorize(user, 'audit.view');
  const where = ['1=1']; const params = [];
  if (q.entity_type) { where.push('a.entity_type = ?'); params.push(q.entity_type); }
  if (q.entity_id) { where.push('a.entity_id = ?'); params.push(String(q.entity_id)); }
  if (q.actor_id) { where.push('a.actor_id = ?'); params.push(Number(q.actor_id)); }
  if (q.action) { where.push('a.action LIKE ?'); params.push(`${q.action}%`); }
  if (q.from) { where.push('a.at >= ?'); params.push(q.from); }
  if (q.to) { where.push('a.at < ?'); params.push(q.to); }
  const limit = Math.min(Number(q.limit) || 100, 500), offset = Number(q.offset) || 0;
  const items = db.all(`SELECT a.*, u.full_name AS actor_name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
      WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT ? OFFSET ?`, ...params, limit, offset);
  return { items, total: db.get(`SELECT COUNT(*) AS n FROM audit_log a WHERE ${where.join(' AND ')}`, ...params).n };
}

/** Entity-level audit trail visible to anyone who can see the entity (checked by caller). */
export function entityAudit(db, entityType, entityId) {
  return db.all(`SELECT a.id, a.at, a.action, a.actor_id, u.full_name AS actor_name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
      WHERE a.entity_type = ? AND a.entity_id = ? ORDER BY a.id`, entityType, String(entityId));
}

// ───────────── Me / profile ─────────────
export function me(ctx) {
  const { user, db } = ctx;
  const p = loadPrincipal(db, user.id);
  const prefs = db.get('SELECT notify_email, notify_whatsapp FROM users WHERE id = ?', user.id);
  return {
    ...prefs,
    id: p.id, username: p.username, full_name: p.full_name, email: p.email, whatsapp: p.whatsapp,
    locale: p.locale, calendar: p.calendar, home_branch_id: p.home_branch_id,
    roles: p.roles.map((r) => ({ ...r, role_name: names(db.get('SELECT * FROM roles WHERE code = ?', r.role_code) || { name_ar: r.role_code, name_en: r.role_code }), scope_name: scopeName(db, r) })),
    teams: p.memberTeams,
    permissions: Object.fromEntries([...p.perms].map((perm) => [perm, [...new Set(p.grants.filter((g) => g.permission_code === perm).map((g) => g.scope_mode))]])),
    is_technician: p.roles.some((r) => r.role_code === 'technician'),
  };
}

function scopeName(db, r) {
  const table = { company: 'companies', branch: 'branches', team: 'teams' }[r.scope_type];
  const row = table && db.get(`SELECT name_ar, name_en, name_ur FROM ${table} WHERE id = ?`, r.scope_id);
  return row ? names(row) : null;
}

export function updateProfile(ctx, body = {}) {
  const { db, user } = ctx;
  const patch = {};
  if (body.locale !== undefined) patch.locale = oneOf(body.locale, 'locale', ['ar', 'en', 'ur']);
  if (body.calendar !== undefined) patch.calendar = oneOf(body.calendar, 'calendar', ['gregory', 'islamic-umalqura', 'both']);
  if (body.notify_email !== undefined) patch.notify_email = body.notify_email ? 1 : 0;
  if (body.notify_whatsapp !== undefined) patch.notify_whatsapp = body.notify_whatsapp ? 1 : 0;
  return db.tx(() => {
    db.update('users', user.id, patch);
    audit(db, ctx, 'user.profile_update', 'user', user.id, null, patch);
    return me(ctx);
  });
}

export const canSeeAdmin = (p) => ['settings.manage', 'roles.manage', 'users.manage', 'masterdata.manage', 'audit.view'].some((x) => has(p, x));
