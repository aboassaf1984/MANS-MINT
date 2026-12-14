import { authorize, can, has } from '../lib/rbac.js';
import { badRequest, conflict, str, int, num, oneOf } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { emit } from '../lib/events.js';
import { getSetting } from '../lib/settings.js';
import { nextNumber } from '../lib/ids.js';
import { nowIso } from '../lib/time.js';
import { toHalalas, toSar } from '../lib/money.js';
import { mustGet } from './common.js';
import { recomputeCost, woRes } from './workorders.js';

// Supplier and quotation records are shared with the Procurement module: suppliers synced
// from procurement carry source='master' + external_ref; every change emits an event.

export function listSuppliers(ctx, q = {}) {
  authorize(ctx.user, 'supplier.view');
  const where = ['1=1']; const params = [];
  if (q.category) { where.push(`(',' || categories || ',') LIKE ?`); params.push(`%,${q.category},%`); }
  if (q.active !== 'all') where.push('active = 1');
  return ctx.db.all(`SELECT * FROM suppliers WHERE ${where.join(' AND ')} ORDER BY code`, ...params);
}

export function saveSupplier(ctx, id, body = {}) {
  const { db, user } = ctx;
  authorize(user, 'supplier.manage');
  const row = {
    code: str(body.code, 'code', { max: 40 }),
    name_ar: str(body.name_ar, 'name_ar', { max: 200 }),
    name_en: str(body.name_en, 'name_en', { max: 200 }),
    vat_number: str(body.vat_number, 'vat_number', { optional: true, max: 20 }),
    cr_number: str(body.cr_number, 'cr_number', { optional: true, max: 20 }),
    phone: str(body.phone, 'phone', { optional: true, max: 30 }),
    email: str(body.email, 'email', { optional: true, max: 200 }),
    categories: Array.isArray(body.categories) ? body.categories.join(',') : str(body.categories, 'categories', { optional: true, max: 300 }),
    active: body.active === false ? 0 : 1,
  };
  if (row.vat_number && !/^3\d{13}3$/.test(row.vat_number)) throw badRequest('errors.invalid_vat_number', { field: 'vat_number' });
  return db.tx(() => {
    let sid = id;
    if (id) {
      const before = mustGet(db, 'SELECT * FROM suppliers WHERE id = ?', id);
      db.update('suppliers', id, row);
      audit(db, ctx, 'supplier.update', 'supplier', id, before, row);
    } else {
      sid = db.insert('suppliers', row);
      audit(db, ctx, 'supplier.create', 'supplier', sid, null, row);
    }
    emit(db, 'maintenance.supplier.upserted', 'supplier', sid, { id: sid, ...row });
    return db.get('SELECT * FROM suppliers WHERE id = ?', sid);
  });
}

const mapQuote = (q) => ({ ...q, subtotal: toSar(q.subtotal), vat: toSar(q.vat), total: toSar(q.total) });

export function listQuotations(ctx, q = {}) {
  const { db, user } = ctx;
  authorize(user, 'quotation.view');
  const where = ['1=1']; const params = [];
  if (q.work_order_id) { where.push('q.work_order_id = ?'); params.push(Number(q.work_order_id)); }
  if (q.request_id) { where.push('q.request_id = ?'); params.push(Number(q.request_id)); }
  if (q.status) { where.push('q.status = ?'); params.push(q.status); }
  return db.all(`SELECT q.*, s.name_ar AS supplier_name_ar, s.name_en AS supplier_name_en, wo.number AS work_order_number, r.number AS request_number
      FROM quotations q JOIN suppliers s ON s.id = q.supplier_id LEFT JOIN work_orders wo ON wo.id = q.work_order_id LEFT JOIN requests r ON r.id = q.request_id
      WHERE ${where.join(' AND ')} ORDER BY q.id DESC LIMIT 200`, ...params).map(mapQuote);
}

export function getQuotation(ctx, id) {
  authorize(ctx.user, 'quotation.view');
  const q = mustGet(ctx.db, `SELECT q.*, s.name_ar AS supplier_name_ar, s.name_en AS supplier_name_en FROM quotations q JOIN suppliers s ON s.id = q.supplier_id WHERE q.id = ?`, id);
  const lines = ctx.db.all('SELECT * FROM quotation_lines WHERE quotation_id = ? ORDER BY id', id).map((l) => ({ ...l, unit_price: toSar(l.unit_price), total: toSar(Math.round(l.qty * l.unit_price)) }));
  return { ...mapQuote(q), lines };
}

export function createQuotation(ctx, body = {}) {
  const { db, user } = ctx;
  authorize(user, 'quotation.manage');
  const supplierId = int(body.supplier_id, 'supplier_id');
  if (!db.get('SELECT 1 FROM suppliers WHERE id = ? AND active = 1', supplierId)) throw badRequest('errors.invalid_value', { field: 'supplier_id' });
  const woId = int(body.work_order_id, 'work_order_id', { optional: true });
  const reqId = int(body.request_id, 'request_id', { optional: true });
  if (!woId && !reqId) throw badRequest('errors.required', { field: 'work_order_id' });
  if (woId) mustGet(db, 'SELECT id FROM work_orders WHERE id = ?', woId);
  if (reqId) mustGet(db, 'SELECT id FROM requests WHERE id = ?', reqId);
  if (!Array.isArray(body.lines) || !body.lines.length) throw badRequest('errors.required', { field: 'lines' });
  const lines = body.lines.map((l) => ({
    description: str(l.description, 'description', { max: 300 }),
    qty: num(l.qty, 'qty', { min: 0.001 }),
    unit_price: toHalalas(num(l.unit_price, 'unit_price', { min: 0 })),
  }));
  const subtotal = lines.reduce((s, l) => s + Math.round(l.qty * l.unit_price), 0);
  const vat = Math.round(subtotal * getSetting(db, 'finance.vat_pct') / 100);
  return db.tx(() => {
    const now = nowIso();
    const row = {
      number: nextNumber(db, 'QT'), supplier_id: supplierId, request_id: reqId, work_order_id: woId, status: 'received',
      subtotal, vat, total: subtotal + vat,
      valid_until: str(body.valid_until, 'valid_until', { optional: true, max: 10 }),
      notes: str(body.notes, 'notes', { optional: true, max: 2000 }),
      created_by: user.id, created_at: now, updated_at: now,
    };
    const id = db.insert('quotations', row);
    for (const l of lines) db.insert('quotation_lines', { quotation_id: id, ...l });
    audit(db, ctx, 'quotation.create', 'quotation', id, null, { ...row, lines });
    emit(db, 'maintenance.quotation.received', 'quotation', id, { id, number: row.number, supplier_id: supplierId, work_order_id: woId, request_id: reqId, total: toSar(row.total) });
    return getQuotation(ctx, id);
  });
}

/**
 * Select a quotation: the others for the same work order are rejected and, when linked to a
 * work order, a vendor cost line (excl. VAT) is added – which may trigger an overrun approval.
 */
export function selectQuotation(ctx, id) {
  const { db, user } = ctx;
  authorize(user, 'quotation.manage');
  return db.tx(() => {
    const q = mustGet(db, 'SELECT * FROM quotations WHERE id = ?', id);
    if (q.status !== 'received') throw conflict('errors.invalid_state');
    const now = nowIso();
    db.update('quotations', id, { status: 'selected', updated_at: now });
    if (q.work_order_id) {
      db.run(`UPDATE quotations SET status = 'rejected', updated_at = ? WHERE work_order_id = ? AND id <> ? AND status = 'received'`, now, q.work_order_id, id);
      const wo = mustGet(db, 'SELECT * FROM work_orders WHERE id = ?', q.work_order_id);
      if (['closed', 'cancelled'].includes(wo.status)) throw conflict('errors.invalid_state');
      db.insert('cost_lines', { work_order_id: wo.id, type: 'vendor', source_table: 'quotations', source_id: id, description: q.number, amount: q.subtotal, created_by: user.id, created_at: now });
      recomputeCost(ctx, wo.id);
    } else if (q.request_id) {
      db.run(`UPDATE quotations SET status = 'rejected', updated_at = ? WHERE request_id = ? AND id <> ? AND status = 'received'`, now, q.request_id, id);
    }
    audit(db, ctx, 'quotation.select', 'quotation', id, { status: q.status }, { status: 'selected' });
    emit(db, 'maintenance.quotation.selected', 'quotation', id, { id, number: q.number, supplier_id: q.supplier_id, work_order_id: q.work_order_id, total: toSar(q.total) });
    return getQuotation(ctx, id);
  });
}

export function listMaterialOrders(ctx, q = {}) {
  authorize(ctx.user, 'material_order.manage');
  const where = ['1=1']; const params = [];
  if (q.work_order_id) { where.push('mo.work_order_id = ?'); params.push(Number(q.work_order_id)); }
  return ctx.db.all(`SELECT mo.*, s.name_ar AS supplier_name_ar, s.name_en AS supplier_name_en, wo.number AS work_order_number
      FROM material_orders mo JOIN suppliers s ON s.id = mo.supplier_id LEFT JOIN work_orders wo ON wo.id = mo.work_order_id
      WHERE ${where.join(' AND ')} ORDER BY mo.id DESC LIMIT 200`, ...params).map((m) => ({ ...m, total: toSar(m.total) }));
}

export function createMaterialOrder(ctx, body = {}) {
  const { db, user } = ctx;
  authorize(user, 'material_order.manage');
  const supplierId = int(body.supplier_id, 'supplier_id');
  if (!db.get('SELECT 1 FROM suppliers WHERE id = ?', supplierId)) throw badRequest('errors.invalid_value', { field: 'supplier_id' });
  const woId = int(body.work_order_id, 'work_order_id', { optional: true });
  if (woId) mustGet(db, 'SELECT id FROM work_orders WHERE id = ?', woId);
  const quotationId = int(body.quotation_id, 'quotation_id', { optional: true });
  return db.tx(() => {
    const now = nowIso();
    const row = {
      number: nextNumber(db, 'MO'), work_order_id: woId, supplier_id: supplierId, quotation_id: quotationId, status: 'requested',
      total: toHalalas(num(body.total, 'total', { min: 0 })), notes: str(body.notes, 'notes', { optional: true, max: 2000 }),
      created_by: user.id, created_at: now, updated_at: now,
    };
    const id = db.insert('material_orders', row);
    audit(db, ctx, 'material_order.create', 'material_order', id, null, row);
    emit(db, 'maintenance.material_order.requested', 'material_order', id, { id, number: row.number, supplier_id: supplierId, work_order_id: woId, total: toSar(row.total) });
    return { id, number: row.number };
  });
}

const MO_FLOW = { requested: ['ordered', 'cancelled'], ordered: ['received', 'cancelled'], received: [], cancelled: [] };

export function updateMaterialOrderStatus(ctx, id, body = {}) {
  const { db, user } = ctx;
  authorize(user, 'material_order.manage');
  const status = oneOf(body.status, 'status', ['ordered', 'received', 'cancelled']);
  return db.tx(() => {
    const mo = mustGet(db, 'SELECT * FROM material_orders WHERE id = ?', id);
    if (!MO_FLOW[mo.status].includes(status)) throw conflict('errors.invalid_state');
    db.update('material_orders', id, { status, updated_at: nowIso() });
    audit(db, ctx, 'material_order.status', 'material_order', id, { status: mo.status }, { status });
    emit(db, `maintenance.material_order.${status}`, 'material_order', id, { id, number: mo.number, status });
    return { id, status };
  });
}

export function quotationsForWorkOrder(ctx, woId) {
  const wo = mustGet(ctx.db, 'SELECT * FROM work_orders WHERE id = ?', woId);
  if (!can(ctx.user, 'wo.view', woRes(ctx.db, wo))) return [];
  if (!has(ctx.user, 'quotation.view')) return [];
  return listQuotations(ctx, { work_order_id: woId });
}
