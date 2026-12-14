import { t, nm, fmtList, has } from '../i18n.js';
import { get, post, put } from '../api.js';
import { h, card, table, badge, date, money, field, select, modal, toast, toastError, formObject, add, fill } from '../dom.js';
import { state, can } from '../state.js';

const supName = (r) => nm({ ar: r.supplier_name_ar, en: r.supplier_name_en });

export async function procurementView(el, { rerender }) {
  const tabs = [['quotations', 'proc.quotations'], ['suppliers', 'proc.suppliers'], ['orders', 'proc.material_orders']]
    .filter(([k]) => k !== 'orders' || can('material_order.manage'));
  let current = sessionStorage.getItem('mm.proc.tab') || 'quotations';
  const body = h('div');
  const tabBar = h('div.tabs', { role: 'tablist' }, tabs.map(([k, label]) => h('button.tab', { role: 'tab', 'aria-selected': String(k === current), onclick: () => { sessionStorage.setItem('mm.proc.tab', k); rerender(); } }, t(label))));
  add(el, h('div.page-head', h('h1', t('nav.procurement'))), tabBar, body);
  const suppliers = await get('/api/suppliers?active=all');

  if (current === 'suppliers') {
    add(body, 
      can('supplier.manage') ? h('div.actions', h('button.btn.btn-primary', { onclick: () => supplierDialog().then((ok) => ok && rerender()) }, '+ ', t('proc.new_supplier'))) : null,
      table([
        { label: t('fields.code'), render: (s) => h('span', { dir: 'ltr' }, s.code) },
        { label: t('fields.name'), render: (s) => nm({ ar: s.name_ar, en: s.name_en }) },
        { label: t('fields.vat_number'), render: (s) => h('span', { dir: 'ltr' }, s.vat_number || '—') },
        { label: t('fields.phone'), render: (s) => h('span', { dir: 'ltr' }, s.phone || '—') },
        { label: t('fields.categories'), render: (s) => fmtList((s.categories || '').split(',').filter(Boolean).map((c) => nm(state.lookups.categories.find((x) => x.code === c)?.name) || c)) },
        { label: t('assets.source'), render: (s) => t(`source.${s.source}`) },
      ], suppliers, { onRow: can('supplier.manage') ? (s) => supplierDialog(s).then((ok) => ok && rerender()) : null }));
  } else if (current === 'orders') {
    const rows = await get('/api/material-orders');
    add(body, 
      h('div.actions', h('button.btn.btn-primary', { onclick: () => orderDialog(suppliers).then((ok) => ok && rerender()) }, '+ ', t('proc.new_order'))),
      table([
        { label: t('fields.number'), render: (m) => h('span', { dir: 'ltr' }, m.number) },
        { label: t('fields.supplier_id'), render: supName },
        { label: t('fields.work_order_id'), render: (m) => (m.work_order_id ? h('a', { href: `#/work-orders/${m.work_order_id}`, dir: 'ltr' }, m.work_order_number) : '—') },
        { label: t('fields.total'), render: (m) => money(m.total) },
        { label: t('fields.status'), render: (m) => badge('mo_status', m.status) },
        { label: '', render: (m) => h('span.row-actions', ({ requested: ['ordered', 'cancelled'], ordered: ['received', 'cancelled'] }[m.status] || []).map((s) => h('button.btn.btn-sm', {
          onclick: async (e) => { e.stopPropagation(); try { await post(`/api/material-orders/${m.id}/status`, { status: s }); rerender(); } catch (er) { toastError(er); } },
        }, t(`mo_action.${s}`)))) },
      ], rows));
  } else {
    const rows = await get('/api/quotations');
    add(body, 
      can('quotation.manage') ? h('div.actions', h('button.btn.btn-primary', { onclick: () => quotationDialog(suppliers).then((ok) => ok && rerender()) }, '+ ', t('proc.new_quotation'))) : null,
      table([
        { label: t('fields.number'), render: (q) => h('span', { dir: 'ltr' }, q.number) },
        { label: t('fields.supplier_id'), render: supName },
        { label: t('fields.work_order_id'), render: (q) => (q.work_order_id ? h('a', { href: `#/work-orders/${q.work_order_id}`, dir: 'ltr' }, q.work_order_number) : q.request_number ? h('a', { href: `#/requests/${q.request_id}`, dir: 'ltr' }, q.request_number) : '—') },
        { label: t('fields.subtotal'), render: (q) => money(q.subtotal) },
        { label: t('fields.vat'), render: (q) => money(q.vat) },
        { label: t('fields.total'), render: (q) => money(q.total) },
        { label: t('fields.valid_until'), render: (q) => date(q.valid_until, { time: false }) },
        { label: t('fields.status'), render: (q) => badge('quote_status', q.status) },
        { label: '', render: (q) => (q.status === 'received' && can('quotation.manage') ? h('button.btn.btn-sm', { onclick: async (e) => {
          e.stopPropagation();
          try { await post(`/api/quotations/${q.id}/select`); toast(t('proc.selected_toast'), 'success'); rerender(); } catch (er) { toastError(er); }
        } }, t('proc.select')) : null) },
      ], rows));
  }
}

function supplierDialog(s = {}) {
  const inp = (name, extra = {}) => h('input', { name, value: s[name] ?? '', ...extra });
  const cats = new Set((s.categories || '').split(','));
  return modal({
    title: s.id ? t('common.edit') : t('proc.new_supplier'), wide: true,
    body: h('div.form-grid',
      field(t('fields.code'), inp('code', { required: true, dir: 'ltr' })), field(t('fields.vat_number'), inp('vat_number', { dir: 'ltr', pattern: '3\\d{13}3' }), t('proc.vat_hint')),
      field(t('fields.name_ar'), inp('name_ar', { required: true, dir: 'rtl' })), field(t('fields.name_en'), inp('name_en', { required: true, dir: 'ltr' })),
      field(t('fields.cr_number'), inp('cr_number', { dir: 'ltr' })), field(t('fields.phone'), inp('phone', { dir: 'ltr', type: 'tel' })),
      field(t('fields.email'), inp('email', { dir: 'ltr', type: 'email' })),
      h('fieldset.span-2', h('legend', t('fields.categories')), state.lookups.categories.map((c) => h('label.check', h('input', { type: 'checkbox', name: `cat_${c.code}`, checked: cats.has(c.code) }), nm(c.name))))),
    actions: [{ label: t('common.save'), primary: true, onClick: async (form) => {
      const o = formObject(form);
      const categories = Object.keys(o).filter((k) => k.startsWith('cat_')).map((k) => k.slice(4));
      for (const k of Object.keys(o)) if (k.startsWith('cat_')) delete o[k];
      const body = { ...o, categories };
      if (s.id) await put(`/api/suppliers/${s.id}`, body); else await post('/api/suppliers', body);
      toast(t('common.saved'), 'success');
    } }],
  });
}

async function workOrderOptions() {
  const { items } = await get('/api/work-orders?status=open,scheduled,in_progress,completed&limit=200');
  return items.map((w) => ({ value: w.id, label: `${w.number} · ${w.title}` }));
}

async function quotationDialog(suppliers) {
  const lines = h('div.lines');
  const addLine = () => add(lines, h('div.line',
    h('input', { name: 'l_desc', placeholder: t('fields.description'), required: true }),
    h('input', { name: 'l_qty', type: 'number', min: '0.001', step: 'any', value: 1, required: true, dir: 'ltr', 'aria-label': t('fields.qty') }),
    h('input', { name: 'l_price', type: 'number', min: 0, step: '0.01', required: true, dir: 'ltr', placeholder: t('fields.unit_price') })));
  addLine();
  return modal({
    title: t('proc.new_quotation'), wide: true,
    body: h('div.form-grid',
      field(t('fields.supplier_id'), select('supplier_id', suppliers.filter((s) => s.active).map((s) => ({ value: s.id, label: nm({ ar: s.name_ar, en: s.name_en }) })), { required: true, placeholder: t('common.choose') })),
      field(t('fields.work_order_id'), select('work_order_id', await workOrderOptions(), { required: true, placeholder: t('common.choose') })),
      field(t('fields.valid_until'), h('input', { name: 'valid_until', type: 'date', dir: 'ltr' })),
      h('div.span-2', h('h4', t('proc.lines'), ' ', h('small.muted', t('wo.amount_ex_vat'))), lines, h('button.btn.btn-sm', { type: 'button', onclick: addLine }, '+ ', t('proc.add_line'))),
      h('div.span-2', field(t('fields.notes'), h('textarea', { name: 'notes', rows: 2 })))),
    actions: [{ label: t('common.save'), primary: true, onClick: async (form) => {
      const fd = new FormData(form);
      const d = fd.getAll('l_desc'), q = fd.getAll('l_qty'), p = fd.getAll('l_price');
      await post('/api/quotations', {
        supplier_id: fd.get('supplier_id'), work_order_id: fd.get('work_order_id'), valid_until: fd.get('valid_until') || null, notes: fd.get('notes') || null,
        lines: d.map((desc, i) => ({ description: desc, qty: Number(q[i]), unit_price: Number(p[i]) })),
      });
      toast(t('common.saved'), 'success');
    } }],
  });
}

async function orderDialog(suppliers) {
  return modal({
    title: t('proc.new_order'),
    body: h('div.form-grid',
      field(t('fields.supplier_id'), select('supplier_id', suppliers.filter((s) => s.active).map((s) => ({ value: s.id, label: nm({ ar: s.name_ar, en: s.name_en }) })), { required: true, placeholder: t('common.choose') })),
      field(t('fields.work_order_id'), select('work_order_id', await workOrderOptions(), { placeholder: t('common.none') })),
      field(t('fields.total'), h('input', { name: 'total', type: 'number', min: 0, step: '0.01', required: true, dir: 'ltr' })),
      h('div.span-2', field(t('fields.notes'), h('textarea', { name: 'notes', rows: 2 })))),
    actions: [{ label: t('common.save'), primary: true, onClick: async (form) => { await post('/api/material-orders', formObject(form)); toast(t('common.saved'), 'success'); } }],
  });
}
