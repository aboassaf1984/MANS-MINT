import { authorize, can, has, scopeFilter } from '../lib/rbac.js';
import { badRequest, conflict, forbidden, str, int, num, oneOf } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { emit } from '../lib/events.js';
import { getSetting } from '../lib/settings.js';
import { nowIso, isHM } from '../lib/time.js';
import { toSar, toHalalas } from '../lib/money.js';
import { PRIORITIES, mustGet, names } from './common.js';

const BRANCH_TYPES = ['shop', 'mall', 'factory', 'office', 'warehouse', 'showroom'];
const ASSET_STATUS = ['operational', 'degraded', 'down', 'retired'];

/** Reference data needed by forms, limited to what the caller may see. */
export function lookups(ctx) {
  const { db, user } = ctx;
  const branchFilter = (() => {
    // Branches visible = those where the user may create requests, view requests or view assets.
    const fs = ['request.create', 'request.view', 'asset.view', 'wo.view'].map((p) => scopeFilter(user, p, { company: 'b.company_id', branch: 'b.id' }));
    if (fs.some((f) => f.sql === '1=1')) return { sql: '1=1', params: [] };
    return { sql: `(${fs.map((f) => f.sql).join(' OR ')})`, params: fs.flatMap((f) => f.params) };
  })();
  const branches = db.all(`SELECT b.* FROM branches b WHERE b.active = 1 AND ${branchFilter.sql} ORDER BY b.code`, ...branchFilter.params)
    .map((b) => ({ ...b, name: names(b), can_request: can(user, 'request.create', { company_id: b.company_id, branch_id: b.id, owner_id: user.id }) }));
  const named = (rows) => rows.map((r) => ({ ...r, name: names(r) }));
  return {
    priorities: PRIORITIES,
    branch_types: BRANCH_TYPES,
    asset_statuses: ASSET_STATUS,
    companies: named(db.all('SELECT * FROM companies WHERE active = 1')),
    branches,
    categories: named(db.all('SELECT * FROM service_categories ORDER BY code')),
    skills: named(db.all('SELECT * FROM skills ORDER BY code')),
    asset_types: named(db.all('SELECT * FROM asset_types ORDER BY code')),
    teams: named(db.all('SELECT * FROM teams WHERE active = 1 ORDER BY code')),
    materials: named(db.all('SELECT * FROM materials WHERE active = 1 ORDER BY code')).map((m) => ({ ...m, unit_cost: toSar(m.unit_cost) })),
    projects: db.all(`SELECT ref, name, status FROM project_refs WHERE COALESCE(status,'') <> 'closed' ORDER BY ref`),
    technicians: has(user, 'wo.assign') || has(user, 'wo.manage_costs')
      ? db.all(`SELECT DISTINCT u.id, u.full_name FROM users u JOIN user_roles ur ON ur.user_id = u.id AND ur.role_code = 'technician' WHERE u.active = 1 ORDER BY u.full_name`)
      : [],
  };
}

export function listLocations(ctx, branchId) {
  const { db, user } = ctx;
  const b = mustGet(db, 'SELECT * FROM branches WHERE id = ?', branchId);
  const res = { company_id: b.company_id, branch_id: b.id };
  if (!['request.create', 'request.view', 'asset.view'].some((p) => can(user, p, res))) throw forbidden();
  return db.all('SELECT * FROM locations WHERE branch_id = ? ORDER BY code', branchId).map((l) => ({ ...l, name: names(l) }));
}

// ───────────── Assets ─────────────

const assetRes = (a) => ({ company_id: a.company_id, branch_id: a.branch_id });

export function listAssets(ctx, q = {}) {
  const { db, user } = ctx;
  // Requesters pick assets of their branch when raising a request, so request.create also grants listing.
  const f1 = scopeFilter(user, 'asset.view', { company: 'b.company_id', branch: 'a.branch_id' });
  const f2 = scopeFilter(user, 'request.create', { company: 'b.company_id', branch: 'a.branch_id' });
  const where = [`(${f1.sql} OR ${f2.sql})`]; const params = [...f1.params, ...f2.params];
  if (q.branch_id) { where.push('a.branch_id = ?'); params.push(Number(q.branch_id)); }
  if (q.location_id) { where.push('a.location_id = ?'); params.push(Number(q.location_id)); }
  if (q.type_code) { where.push('a.type_code = ?'); params.push(q.type_code); }
  if (q.status) { where.push('a.status = ?'); params.push(q.status); }
  if (q.q) { where.push('(a.code LIKE ? OR a.name LIKE ? OR a.serial_no LIKE ?)'); params.push(`%${q.q}%`, `%${q.q}%`, `%${q.q}%`); }
  const rows = db.all(`SELECT a.*, b.company_id, b.name_ar AS branch_name_ar, b.name_en AS branch_name_en, b.name_ur AS branch_name_ur,
        l.name_ar AS location_name_ar, l.name_en AS location_name_en, l.name_ur AS location_name_ur,
        (SELECT COUNT(*) FROM work_orders w WHERE w.asset_id = a.id) AS work_order_count
      FROM assets a JOIN branches b ON b.id = a.branch_id LEFT JOIN locations l ON l.id = a.location_id
      WHERE ${where.join(' AND ')} ORDER BY a.code LIMIT 500`, ...params);
  return rows.map(mapAsset);
}
const mapAsset = (a) => {
  const o = { ...a, branch_name: names(a, 'branch_name'), location_name: names(a, 'location_name') };
  for (const k of ['branch_name_ar', 'branch_name_en', 'branch_name_ur', 'location_name_ar', 'location_name_en', 'location_name_ur']) delete o[k];
  return o;
};

export function getAsset(ctx, id) {
  const { db, user } = ctx;
  const a = mustGet(db, `SELECT a.*, b.company_id, b.name_ar AS branch_name_ar, b.name_en AS branch_name_en, b.name_ur AS branch_name_ur,
      l.name_ar AS location_name_ar, l.name_en AS location_name_en, l.name_ur AS location_name_ur
    FROM assets a JOIN branches b ON b.id = a.branch_id LEFT JOIN locations l ON l.id = a.location_id WHERE a.id = ?`, id);
  if (!can(user, 'asset.view', assetRes(a)) && !can(user, 'request.create', assetRes(a))) throw forbidden();
  return { ...mapAsset(a), can_edit: can(user, 'asset.manage', assetRes(a)) };
}

/** Full maintenance history of an asset: every request and work order linked to it. */
export function assetHistory(ctx, id) {
  const { db, user } = ctx;
  const a = getAsset(ctx, id);
  if (!can(user, 'asset.view', assetRes(a))) throw forbidden();
  const requests = db.all(`SELECT r.id, r.number, r.title, r.status, r.priority, r.category_code, r.created_at, u.full_name AS requester_name
      FROM requests r JOIN users u ON u.id = r.requester_id WHERE r.asset_id = ? ORDER BY r.id DESC`, id);
  const workOrders = db.all(`SELECT wo.id, wo.number, wo.title, wo.status, wo.priority, wo.actual_cost, wo.approved_budget, wo.created_at,
        wo.started_at, wo.completed_at, wo.closed_at, wo.sla_due_at, rt.score AS rating,
        (SELECT GROUP_CONCAT(DISTINCT u.full_name) FROM tasks t JOIN users u ON u.id = t.assignee_id WHERE t.work_order_id = wo.id AND t.status = 'completed') AS technicians
      FROM work_orders wo LEFT JOIN ratings rt ON rt.work_order_id = wo.id WHERE wo.asset_id = ? ORDER BY wo.id DESC`, id)
    .map((w) => ({ ...w, actual_cost: toSar(w.actual_cost), approved_budget: toSar(w.approved_budget) }));
  const totals = {
    work_orders: workOrders.length,
    total_cost: workOrders.reduce((s, w) => s + (w.actual_cost || 0), 0),
    avg_rating: (() => { const r = workOrders.filter((w) => w.rating); return r.length ? r.reduce((s, w) => s + w.rating, 0) / r.length : null; })(),
  };
  return { asset: a, requests, work_orders: workOrders, totals };
}

function assertLocalEdit(db, row) {
  if (row?.source === 'master' && !getSetting(db, 'masterdata.allow_local_edit')) throw conflict('errors.master_data_readonly');
}

export function saveAsset(ctx, id, body = {}) {
  const { db, user } = ctx;
  const branchId = int(body.branch_id, 'branch_id');
  const branch = mustGet(db, 'SELECT * FROM branches WHERE id = ?', branchId);
  authorize(user, 'asset.manage', { company_id: branch.company_id, branch_id: branchId });
  const locationId = int(body.location_id, 'location_id', { optional: true });
  if (locationId && db.get('SELECT branch_id FROM locations WHERE id = ?', locationId)?.branch_id !== branchId) throw badRequest('errors.location_not_in_branch', { field: 'location_id' });
  if (!db.get('SELECT 1 FROM asset_types WHERE code = ?', body.type_code)) throw badRequest('errors.invalid_value', { field: 'type_code' });
  const row = {
    branch_id: branchId, location_id: locationId, type_code: body.type_code,
    code: str(body.code, 'code', { max: 40 }), name: str(body.name, 'name', { max: 200 }),
    manufacturer: str(body.manufacturer, 'manufacturer', { optional: true, max: 100 }),
    model: str(body.model, 'model', { optional: true, max: 100 }),
    serial_no: str(body.serial_no, 'serial_no', { optional: true, max: 100 }),
    install_date: str(body.install_date, 'install_date', { optional: true, max: 10 }),
    warranty_until: str(body.warranty_until, 'warranty_until', { optional: true, max: 10 }),
    status: oneOf(body.status || 'operational', 'status', ASSET_STATUS),
    updated_at: nowIso(),
  };
  return db.tx(() => {
    const dup = db.get('SELECT id FROM assets WHERE code = ?', row.code);
    if (dup && dup.id !== id) throw conflict('errors.duplicate_code', { field: 'code' });
    let assetId = id;
    if (id) {
      const before = mustGet(db, 'SELECT a.*, b.company_id FROM assets a JOIN branches b ON b.id = a.branch_id WHERE a.id = ?', id);
      authorize(user, 'asset.manage', assetRes(before));
      assertLocalEdit(db, before);
      db.update('assets', id, row);
      audit(db, ctx, 'asset.update', 'asset', id, before, row);
    } else {
      assetId = db.insert('assets', { ...row, created_at: row.updated_at });
      audit(db, ctx, 'asset.create', 'asset', assetId, null, row);
    }
    emit(db, 'maintenance.asset.upserted', 'asset', assetId, { id: assetId, ...row });
    return getAsset(ctx, assetId);
  });
}

// ───────────── Branches, locations, site windows (admin) ─────────────

export function listBranchesAdmin(ctx) {
  const { db, user } = ctx;
  authorize(user, 'masterdata.manage');
  return db.all('SELECT * FROM branches ORDER BY code').map((b) => ({
    ...b, name: names(b),
    hours: db.all('SELECT weekday, start_time, end_time FROM site_hours WHERE branch_id = ? ORDER BY weekday, start_time', b.id),
    access_windows: db.all('SELECT weekday, start_time, end_time, note FROM site_access_windows WHERE branch_id = ? ORDER BY weekday, start_time', b.id),
    locations: db.all('SELECT * FROM locations WHERE branch_id = ? ORDER BY code', b.id).map((l) => ({ ...l, name: names(l) })),
  }));
}

function validWindows(list, field) {
  if (!Array.isArray(list)) throw badRequest('errors.invalid_value', { field });
  return list.map((w) => {
    const wd = int(w.weekday, field, { min: 0, max: 6 });
    if (!isHM(w.start_time) || !isHM(w.end_time)) throw badRequest('errors.invalid_time', { field });
    return { weekday: wd, start_time: w.start_time, end_time: w.end_time, note: w.note ? String(w.note).slice(0, 200) : null };
  });
}

export function saveBranch(ctx, id, body = {}) {
  const { db, user } = ctx;
  authorize(user, 'masterdata.manage');
  const row = {
    company_id: int(body.company_id, 'company_id'),
    code: str(body.code, 'code', { max: 40 }),
    name_ar: str(body.name_ar, 'name_ar', { max: 200 }),
    name_en: str(body.name_en, 'name_en', { max: 200 }),
    name_ur: str(body.name_ur, 'name_ur', { optional: true, max: 200 }),
    type: oneOf(body.type, 'type', BRANCH_TYPES),
    city: str(body.city, 'city', { optional: true, max: 100 }),
    lat: num(body.lat, 'lat', { min: -90, max: 90, optional: true }),
    lng: num(body.lng, 'lng', { min: -180, max: 180, optional: true }),
    active: body.active === false ? 0 : 1,
  };
  const hours = body.hours !== undefined ? validWindows(body.hours, 'hours') : null;
  const access = body.access_windows !== undefined ? validWindows(body.access_windows, 'access_windows') : null;
  return db.tx(() => {
    let bid = id;
    if (id) {
      const before = mustGet(db, 'SELECT * FROM branches WHERE id = ?', id);
      assertLocalEdit(db, before);
      db.update('branches', id, row);
      audit(db, ctx, 'branch.update', 'branch', id, before, row);
    } else {
      const others = db.all('SELECT id FROM branches WHERE active = 1').map((r) => r.id);
      bid = db.insert('branches', row);
      audit(db, ctx, 'branch.create', 'branch', bid, null, row);
      // Every site starts with a general area, so requests can be raised before areas are defined.
      db.insert('locations', { branch_id: bid, code: 'GEN', name_ar: 'الموقع العام', name_en: 'General area', name_ur: 'عمومی جگہ', kind: 'area' });
      // A team that already covers every site also covers the new one, with the same categories.
      if (others.length) {
        for (const t of db.all('SELECT id FROM teams WHERE active = 1')) {
          const covered = new Set(db.all('SELECT DISTINCT branch_id FROM team_coverage WHERE team_id = ?', t.id).map((r) => r.branch_id));
          if (!others.every((b) => covered.has(b))) continue;
          const cats = db.all('SELECT category_code FROM team_coverage WHERE team_id = ? AND branch_id = ?', t.id, others[0]);
          for (const c of cats) db.insert('team_coverage', { team_id: t.id, branch_id: bid, category_code: c.category_code });
        }
      }
    }
    if (hours) {
      db.run('DELETE FROM site_hours WHERE branch_id = ?', bid);
      for (const h of hours) db.insert('site_hours', { branch_id: bid, weekday: h.weekday, start_time: h.start_time, end_time: h.end_time });
      audit(db, ctx, 'branch.hours_update', 'branch', bid, null, hours);
    }
    if (access) {
      db.run('DELETE FROM site_access_windows WHERE branch_id = ?', bid);
      for (const h of access) db.insert('site_access_windows', { branch_id: bid, ...h });
      audit(db, ctx, 'branch.access_windows_update', 'branch', bid, null, access);
    }
    return { id: bid };
  });
}

export function saveLocation(ctx, id, body = {}) {
  const { db, user } = ctx;
  authorize(user, 'masterdata.manage');
  const row = {
    branch_id: int(body.branch_id, 'branch_id'),
    parent_id: int(body.parent_id, 'parent_id', { optional: true }),
    code: str(body.code, 'code', { max: 40 }),
    name_ar: str(body.name_ar, 'name_ar', { max: 200 }),
    name_en: str(body.name_en, 'name_en', { max: 200 }),
    name_ur: str(body.name_ur, 'name_ur', { optional: true, max: 200 }),
    kind: oneOf(body.kind || 'zone', 'kind', ['zone', 'floor', 'room', 'area']),
  };
  return db.tx(() => {
    if (id) {
      const before = mustGet(db, 'SELECT * FROM locations WHERE id = ?', id);
      db.update('locations', id, row);
      audit(db, ctx, 'location.update', 'location', id, before, row);
      return { id };
    }
    const lid = db.insert('locations', row);
    audit(db, ctx, 'location.create', 'location', lid, null, row);
    return { id: lid };
  });
}

export function saveMaterial(ctx, id, body = {}) {
  const { db, user } = ctx;
  authorize(user, 'masterdata.manage');
  const row = {
    code: str(body.code, 'code', { max: 40 }),
    name_ar: str(body.name_ar, 'name_ar', { max: 200 }),
    name_en: str(body.name_en, 'name_en', { max: 200 }),
    name_ur: str(body.name_ur, 'name_ur', { optional: true, max: 200 }),
    unit: str(body.unit, 'unit', { max: 20 }),
    unit_cost: toHalalas(num(body.unit_cost, 'unit_cost', { min: 0 })),
    active: body.active === false ? 0 : 1,
  };
  return db.tx(() => {
    if (id) {
      const before = mustGet(db, 'SELECT * FROM materials WHERE id = ?', id);
      db.update('materials', id, row);
      audit(db, ctx, 'material.update', 'material', id, before, row);
      return { id };
    }
    const mid = db.insert('materials', row);
    audit(db, ctx, 'material.create', 'material', mid, null, row);
    return { id: mid };
  });
}

// ───────────── Teams ─────────────

export function listTeamsAdmin(ctx) {
  const { db, user } = ctx;
  authorize(user, 'masterdata.manage');
  return db.all('SELECT * FROM teams ORDER BY code').map((t) => {
    const cov = db.all('SELECT branch_id, category_code FROM team_coverage WHERE team_id = ?', t.id);
    const cats = [...new Set(cov.map((c) => c.category_code))];
    return {
      ...t, name: names(t),
      branch_ids: [...new Set(cov.map((c) => c.branch_id))],
      // null = every category
      categories: cats.includes(null) || !cats.length ? null : cats,
      members: db.all(`SELECT u.id, u.full_name FROM team_members tm JOIN users u ON u.id = tm.user_id WHERE tm.team_id = ? AND u.active = 1 ORDER BY u.full_name`, t.id),
      leaders: db.all(`SELECT u.id, u.full_name FROM user_roles ur JOIN users u ON u.id = ur.user_id
          WHERE ur.role_code = 'team_leader' AND ur.scope_type = 'team' AND ur.scope_id = ? AND u.active = 1`, t.id),
    };
  });
}

export function saveTeam(ctx, id, body = {}) {
  const { db, user } = ctx;
  authorize(user, 'masterdata.manage');
  const company = db.get('SELECT id FROM companies WHERE active = 1 ORDER BY id LIMIT 1');
  const row = {
    company_id: int(body.company_id ?? company?.id, 'company_id'),
    code: str(body.code, 'code', { max: 40 }),
    name_ar: str(body.name_ar, 'name_ar', { max: 200 }),
    name_en: str(body.name_en || body.name_ar, 'name_en', { max: 200 }),
    name_ur: str(body.name_ur, 'name_ur', { optional: true, max: 200 }),
    base_branch_id: int(body.base_branch_id, 'base_branch_id', { optional: true }),
    active: body.active === false ? 0 : 1,
  };
  const branchIds = Array.isArray(body.branch_ids) ? [...new Set(body.branch_ids.map((b) => int(b, 'branch_ids')))] : null;
  let cats = body.categories;
  if (cats !== undefined && cats !== null) {
    if (!Array.isArray(cats)) throw badRequest('errors.invalid_value', { field: 'categories' });
    cats = [...new Set(cats.map(String))];
    const known = new Set(db.all('SELECT code FROM service_categories').map((c) => c.code));
    if (cats.some((c) => !known.has(c))) throw badRequest('errors.invalid_value', { field: 'categories' });
    if (!cats.length) cats = null;
  }
  return db.tx(() => {
    const dup = db.get('SELECT id FROM teams WHERE code = ?', row.code);
    if (dup && dup.id !== id) throw conflict('errors.duplicate_code', { field: 'code' });
    for (const b of branchIds || []) mustGet(db, 'SELECT id FROM branches WHERE id = ?', b);
    let tid = id;
    if (id) {
      const before = mustGet(db, 'SELECT * FROM teams WHERE id = ?', id);
      db.update('teams', id, row);
      audit(db, ctx, 'team.update', 'team', id, before, row);
    } else {
      tid = db.insert('teams', row);
      audit(db, ctx, 'team.create', 'team', tid, null, row);
    }
    if (branchIds) {
      db.run('DELETE FROM team_coverage WHERE team_id = ?', tid);
      for (const b of branchIds) {
        for (const c of cats || [null]) db.insert('team_coverage', { team_id: tid, branch_id: b, category_code: c });
      }
      audit(db, ctx, 'team.coverage_update', 'team', tid, null, { branch_ids: branchIds, categories: cats || null });
    }
    return { id: tid };
  });
}
