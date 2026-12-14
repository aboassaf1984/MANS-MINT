import { t, nm, fmtNum } from '../i18n.js';
import { get, post, put } from '../api.js';
import { h, card, table, badge, date, money, kv, field, select, modal, toast, stars, formObject, add, fill } from '../dom.js';
import { state, can, lookup } from '../state.js';

export async function assetsView(el, { rerender }) {
  const filters = h('form.filters', { onsubmit: (e) => { e.preventDefault(); load(); } },
    h('input', { name: 'q', type: 'search', placeholder: t('common.search'), 'aria-label': t('common.search') }),
    select('branch_id', state.lookups.branches.map((b) => ({ value: b.id, label: nm(b.name) })), { placeholder: t('common.all_branches'), onchange: () => load() }),
    select('type_code', state.lookups.asset_types.map((a) => ({ value: a.code, label: nm(a.name) })), { placeholder: t('assets.all_types'), onchange: () => load() }),
    select('status', state.lookups.asset_statuses.map((s) => ({ value: s, label: t(`asset_status.${s}`) })), { placeholder: t('common.all_statuses'), onchange: () => load() }));
  const list = h('div');
  add(el, h('div.page-head', h('h1', t('nav.assets')),
    can('asset.manage') ? h('button.btn.btn-primary', { onclick: () => assetDialog().then((ok) => ok && rerender()) }, '+ ', t('assets.new')) : null), filters, list);
  async function load() {
    const q = new URLSearchParams(Object.entries(formObject(filters)).filter(([, v]) => v));
    const rows = await get(`/api/assets?${q}`);
    fill(list, table([
      { label: t('fields.code'), render: (a) => h('strong', { dir: 'ltr' }, a.code) },
      { label: t('fields.name'), key: 'name' },
      { label: t('fields.type_code'), render: (a) => nm(lookup('asset_types', a.type_code, 'code')?.name) },
      { label: t('fields.branch_id'), render: (a) => nm(a.branch_name) },
      { label: t('fields.location_id'), render: (a) => nm(a.location_name) || '—' },
      { label: t('fields.status'), render: (a) => badge('asset_status', a.status) },
      { label: t('dash.work_orders'), render: (a) => fmtNum(a.work_order_count) },
    ], rows, { onRow: (a) => { location.hash = `#/assets/${a.id}`; } }));
  }
  await load();
}

export async function assetDetailView(el, { params: [id], rerender }) {
  const hst = await get(`/api/assets/${id}/history`);
  const a = hst.asset;
  add(el, 
    h('div.page-head', h('div', h('h1', a.name), h('p.muted', { dir: 'ltr' }, a.code)), h('div.head-badges', badge('asset_status', a.status)),
      a.can_edit ? h('button.btn', { onclick: () => assetDialog(a).then((ok) => ok && rerender()) }, t('common.edit')) : null),
    h('div.grid-2',
      card(t('assets.details'), kv([
        [t('fields.type_code'), nm(lookup('asset_types', a.type_code, 'code')?.name)],
        [t('fields.branch_id'), nm(a.branch_name)],
        [t('fields.location_id'), nm(a.location_name) || '—'],
        [t('fields.manufacturer'), a.manufacturer], [t('fields.model'), a.model], [t('fields.serial_no'), a.serial_no],
        [t('fields.install_date'), date(a.install_date, { time: false })],
        [t('fields.warranty_until'), date(a.warranty_until, { time: false })],
        a.project_ref && [t('fields.project_ref'), h('span', { dir: 'ltr' }, a.project_ref)],
        [t('assets.source'), t(`source.${a.source}`)],
      ])),
      card(t('assets.summary'), kv([
        [t('dash.work_orders'), fmtNum(hst.totals.work_orders)],
        [t('assets.total_cost'), money(hst.totals.total_cost)],
        [t('dash.avg_rating'), hst.totals.avg_rating ? fmtNum(hst.totals.avg_rating, 1) : '—'],
      ]), can('request.create') ? h('a.btn.btn-primary', { href: '#/requests/new' }, '+ ', t('req.new')) : null)),
    card(t('assets.history_work_orders'), table([
      { label: t('fields.number'), render: (w) => h('a', { href: `#/work-orders/${w.id}`, dir: 'ltr' }, w.number) },
      { label: t('fields.title'), key: 'title' },
      { label: t('fields.status'), render: (w) => badge('wo_status', w.status) },
      { label: t('fields.technician_id'), render: (w) => w.technicians || '—' },
      { label: t('fields.completed_at'), render: (w) => date(w.completed_at) },
      { label: t('fields.actual_cost'), render: (w) => money(w.actual_cost) },
      { label: t('wo.rating'), render: (w) => (w.rating ? stars(w.rating) : '—') },
    ], hst.work_orders)),
    card(t('assets.history_requests'), table([
      { label: t('fields.number'), render: (r) => h('a', { href: `#/requests/${r.id}`, dir: 'ltr' }, r.number) },
      { label: t('fields.title'), key: 'title' },
      { label: t('fields.priority'), render: (r) => badge('priority', r.priority) },
      { label: t('fields.status'), render: (r) => badge('req_status', r.status) },
      { label: t('fields.requester'), key: 'requester_name' },
      { label: t('fields.created_at'), render: (r) => date(r.created_at, { time: false }) },
    ], hst.requests)));
}

function assetDialog(a = {}) {
  const locSel = select('location_id', [], { placeholder: t('common.none') });
  const loadLocs = async (b) => {
    fill(locSel, h('option', { value: '' }, t('common.none')));
    if (!b) return;
    for (const l of await get(`/api/branches/${b}/locations`)) add(locSel, h('option', { value: l.id, selected: l.id === a.location_id }, nm(l.name)));
  };
  if (a.branch_id) loadLocs(a.branch_id);
  const inp = (name, extra = {}) => h('input', { name, value: a[name] ?? '', ...extra });
  return modal({
    title: a.id ? t('common.edit') : t('assets.new'), wide: true,
    body: h('div.form-grid',
      field(t('fields.branch_id'), select('branch_id', state.lookups.branches.map((b) => ({ value: b.id, label: nm(b.name) })), { value: a.branch_id, required: true, placeholder: t('common.choose'), onchange: (e) => loadLocs(e.target.value) })),
      field(t('fields.location_id'), locSel),
      field(t('fields.type_code'), select('type_code', state.lookups.asset_types.map((x) => ({ value: x.code, label: nm(x.name) })), { value: a.type_code, required: true, placeholder: t('common.choose') })),
      field(t('fields.status'), select('status', state.lookups.asset_statuses.map((s) => ({ value: s, label: t(`asset_status.${s}`) })), { value: a.status || 'operational' })),
      field(t('fields.code'), inp('code', { required: true, dir: 'ltr' })),
      field(t('fields.name'), inp('name', { required: true })),
      field(t('fields.manufacturer'), inp('manufacturer')), field(t('fields.model'), inp('model')),
      field(t('fields.serial_no'), inp('serial_no', { dir: 'ltr' })),
      field(t('fields.install_date'), inp('install_date', { type: 'date', dir: 'ltr' })),
      field(t('fields.warranty_until'), inp('warranty_until', { type: 'date', dir: 'ltr' }))),
    actions: [{ label: t('common.save'), primary: true, onClick: async (form) => {
      const body = formObject(form);
      if (a.id) await put(`/api/assets/${a.id}`, body); else await post('/api/assets', body);
      toast(t('common.saved'), 'success');
    } }],
  });
}
