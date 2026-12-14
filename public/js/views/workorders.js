import { t, nm, fmtDate, fmtMoney, fmtNum, todayRiyadh } from '../i18n.js';
import { get, post } from '../api.js';
import { h, card, table, badge, date, money, kv, field, select, modal, toast, gallery, stars, formObject, add, fill } from '../dom.js';
import { crewAssignDialog } from './team.js';
import { state, can, lookup } from '../state.js';
import { uploadButton, auditCard, reasonDialog } from './requests.js';

const STATUSES = ['open', 'scheduled', 'in_progress', 'completed', 'pending_confirmation', 'closed', 'cancelled'];

export async function workOrdersView(el) {
  const filters = h('form.filters', { onsubmit: (e) => { e.preventDefault(); load(); } },
    h('input', { name: 'q', type: 'search', placeholder: t('common.search'), 'aria-label': t('common.search') }),
    select('status', STATUSES.map((s) => ({ value: s, label: t(`wo_status.${s}`) })), { placeholder: t('common.all_statuses'), onchange: () => load() }),
    select('branch_id', state.lookups.branches.map((b) => ({ value: b.id, label: nm(b.name) })), { placeholder: t('common.all_branches'), onchange: () => load() }),
    select('team_id', state.lookups.teams.map((b) => ({ value: b.id, label: nm(b.name) })), { placeholder: t('common.all_teams'), onchange: () => load() }),
    h('label.check', h('input', { type: 'checkbox', name: 'overrun', value: '1', onchange: () => load() }), t('wo.only_overruns')));
  const list = h('div');
  add(el, h('div.page-head', h('h1', t('nav.work_orders'))), filters, list);
  async function load() {
    const q = new URLSearchParams(Object.entries(formObject(filters)).filter(([, v]) => v));
    const data = await get(`/api/work-orders?${q}`);
    fill(list, table([
      { label: t('fields.number'), render: (w) => h('strong', { dir: 'ltr' }, w.number) },
      { label: t('fields.title'), key: 'title' },
      { label: t('fields.branch_id'), render: (w) => nm(w.branch_name) },
      { label: t('fields.priority'), render: (w) => badge('priority', w.priority) },
      { label: t('fields.status'), render: (w) => [badge('wo_status', w.status), w.overrun_status === 'pending' ? badge('overrun', 'pending') : null] },
      { label: t('fields.technician_id'), render: (w) => w.technician_name || '—' },
      { label: t('fields.planned_start'), render: (w) => date(w.planned_start) },
      { label: t('fields.sla_due_at'), render: (w) => slaCell(w) },
      { label: t('wo.cost_vs_budget'), render: (w) => h('span', money(w.actual_cost), ' / ', money(w.approved_budget)) },
    ], data.items, { onRow: (w) => { location.hash = `#/work-orders/${w.id}`; } }));
  }
  await load();
}

/** Labour and material lines are described from their source rows, in the viewer's language. */
function costDescription(c, w) {
  if (c.source_table === 'labor_entries') {
    const l = w.labor.find((x) => x.id === c.source_id);
    if (l) return `${l.user_name} · ${t('common.minutes', { n: fmtNum(l.minutes) })}`;
  }
  if (c.source_table === 'wo_materials') {
    const m = w.materials.find((x) => x.id === c.source_id);
    if (m) return `${nm(m.name) || m.description} × ${fmtNum(m.qty, 3)}`;
  }
  return c.description;
}

export function slaCell(w) {
  if (!w.sla_due_at) return '—';
  const done = w.completed_at;
  const late = done ? done > w.sla_due_at : Date.now() > Date.parse(w.sla_due_at);
  return h(`span.${late ? 'sla-late' : 'sla-ok'}`, fmtDate(w.sla_due_at));
}

export async function workOrderDetailView(el, { params: [id], rerender }) {
  const w = await get(`/api/work-orders/${id}`);
  const A = w.allowed;
  const actions = h('div.actions',
    A.assign ? h('button.btn.btn-primary', { onclick: () => crewAssignDialog(w).then((ok) => ok && rerender()) }, t(w.tasks.some((x) => ['assigned', 'accepted', 'in_progress'].includes(x.status)) ? 'wo.reassign' : 'wo.assign')) : null,
    A.approve_completion ? h('button.btn.btn-primary', { onclick: () => post(`/api/work-orders/${id}/approve-completion`).then(() => { toast(t('common.saved'), 'success'); rerender(); }).catch((e) => toast(t(e.code), 'error')) }, t('wo.approve_completion')) : null,
    A.approve_completion ? h('button.btn.btn-danger', { onclick: () => reasonDialog(t('wo.reject_completion'), `/api/work-orders/${id}/reject-completion`, true).then((ok) => ok && rerender()) }, t('wo.reject_completion')) : null,
    A.decide_overrun ? h('button.btn.btn-primary', { onclick: () => overrunDialog(w).then((ok) => ok && rerender()) }, t('wo.decide_overrun')) : null,
    A.confirm ? h('button.btn.btn-primary', { onclick: () => confirmDialog(w).then((ok) => ok && rerender()) }, t('wo.confirm_and_rate')) : null,
    A.confirm ? h('button.btn', { onclick: () => reasonDialog(t('wo.dispute'), `/api/work-orders/${id}/dispute`, true).then((ok) => ok && rerender()) }, t('wo.dispute')) : null,
    A.cancel ? h('button.btn.btn-danger', { onclick: () => reasonDialog(t('wo.cancel'), `/api/work-orders/${id}/cancel`, true).then((ok) => ok && rerender()) }, t('wo.cancel')) : null,
    h('a.btn', { href: `#/requests/${w.request_id}` }, t('wo.view_request', { number: w.request_number })));

  const overrunBanner = w.overrun_status === 'pending'
    ? h('div.banner.warn', t('wo.overrun_banner', { amount: fmtMoney(w.overrun_amount), budget: fmtMoney(w.approved_budget) }))
    : w.overrun_status === 'rejected' ? h('div.banner.bad', t('wo.overrun_rejected_banner', { reason: w.overrun_reason || '' })) : null;

  add(el, 
    h('div.page-head', h('div', h('h1', w.title), h('p.muted', { dir: 'ltr' }, w.number)),
      h('div.head-badges', badge('priority', w.priority), badge('wo_status', w.status))),
    overrunBanner, actions,
    h('div.grid-2',
      card(t('wo.details'), kv([
        [t('fields.branch_id'), nm(w.branch_name)],
        [t('fields.location_id'), nm(w.location_name) || '—'],
        [t('fields.asset_id'), w.asset_id ? h('a', { href: `#/assets/${w.asset_id}` }, `${w.asset_code} · ${w.asset_name}`) : '—'],
        [t('fields.team_id'), nm(lookup('teams', w.team_id)?.name) || '—'],
        [t('fields.required_skill'), nm(lookup('skills', w.required_skill, 'code')?.name) || '—'],
        [t('fields.estimated_minutes'), t('common.minutes', { n: w.estimated_minutes })],
        [t('fields.planned_start'), date(w.planned_start)],
        [t('fields.sla_due_at'), slaCell(w)],
        [t('fields.started_at'), date(w.started_at)],
        [t('fields.completed_at'), date(w.completed_at)],
        [t('fields.requester'), w.requester_name],
        w.project_ref && [t('fields.project_ref'), h('span', { dir: 'ltr' }, w.project_ref)],
      ]), h('h4', t('fields.description')), h('p.prewrap', w.description),
      w.completion_notes ? [h('h4', t('wo.completion_notes')), h('p.prewrap', w.completion_notes)] : null,
      w.rating ? [h('h4', t('wo.rating')), stars(w.rating.score), w.rating.comment ? h('p', w.rating.comment) : null] : null),
      card(t('wo.costs'), kv([
        [t('fields.approved_budget'), money(w.approved_budget)],
        [t('fields.actual_cost'), money(w.actual_cost)],
        [t('wo.vat', { pct: w.vat_pct }), money(w.vat_amount)],
        [t('wo.total_with_vat'), money(w.total_with_vat)],
        [t('fields.overrun_status'), badge('overrun', w.overrun_status)],
      ]), table([
        { label: t('fields.type'), render: (c) => t(`cost_type.${c.type}`) },
        { label: t('fields.description'), render: (c) => costDescription(c, w) },
        { label: t('fields.amount'), render: (c) => money(c.amount) },
        { label: t('fields.created_at'), render: (c) => date(c.created_at, { time: false }) },
      ], w.cost_lines),
      h('div.actions',
        A.add_material ? h('button.btn', { onclick: () => materialDialog(w.id).then((ok) => ok && rerender()) }, '+ ', t('wo.add_material')) : null,
        A.manage_costs ? h('button.btn', { onclick: () => laborDialog(w).then((ok) => ok && rerender()) }, '+ ', t('wo.add_labor')) : null,
        A.manage_costs ? h('button.btn', { onclick: () => costDialog(w.id).then((ok) => ok && rerender()) }, '+ ', t('wo.add_cost')) : null))),
    card(t('wo.tasks'), table([
      { label: t('fields.technician_id'), render: (x) => h('span', x.assignee_name, x.role === 'helper' ? h('span.muted.small', ` (${t('team.helper')})`) : null) },
      { label: t('fields.status'), render: (x) => badge('task_status', x.status) },
      { label: t('fields.planned_start'), render: (x) => date(x.planned_start) },
      { label: t('wo.timeline'), render: (x) => fieldTimeline(x) },
      { label: t('fields.diagnosis'), render: (x) => x.diagnosis || '—' },
      { label: t('fields.notes'), render: (x) => x.decline_reason || x.notes || '—' },
    ], w.tasks)),
    h('div.grid-2',
      card(t('wo.materials'), table([
        { label: t('fields.material_id'), render: (m) => nm(m.name) || m.description },
        { label: t('fields.qty'), render: (m) => `${fmtNum(m.qty, 3)} ${m.unit || ''}` },
        { label: t('fields.unit_cost'), render: (m) => money(m.unit_cost) },
        { label: t('fields.amount'), render: (m) => money(m.total) },
        { label: t('fields.added_by'), key: 'added_by_name' },
      ], w.materials)),
      card(t('wo.labor'), table([
        { label: t('fields.technician_id'), key: 'user_name' },
        { label: t('fields.started_at'), render: (l) => date(l.started_at) },
        { label: t('fields.minutes'), render: (l) => fmtNum(l.minutes) },
        { label: t('fields.amount'), render: (l) => money(l.cost) },
      ], w.labor))),
    w.quotations?.length ? card(t('proc.quotations'), table([
      { label: t('fields.number'), render: (q) => h('span', { dir: 'ltr' }, q.number) },
      { label: t('fields.supplier_id'), render: (q) => nm({ ar: q.supplier_name_ar, en: q.supplier_name_en }) },
      { label: t('fields.status'), render: (q) => badge('quote_status', q.status) },
      { label: t('fields.total'), render: (q) => money(q.total) },
    ], w.quotations)) : null,
    card(t('common.attachments'), gallery(w.attachments), A.upload ? uploadButton('work_order', w.id, rerender) : null),
    auditCard(`/api/work-orders/${id}/audit`));
}

export function materialDialog(woId, { taskId, onSubmit } = {}) {
  const mats = state.lookups.materials;
  const matSel = select('material_id', mats.map((m) => ({ value: m.id, label: `${nm(m.name)} (${m.unit}) — ${fmtMoney(m.unit_cost)}` })), { placeholder: t('wo.other_material') });
  const custom = h('div.form-grid.span-2',
    field(t('fields.description'), h('input', { name: 'description' })),
    field(t('fields.unit_cost'), h('input', { name: 'unit_cost', type: 'number', min: 0, step: '0.01', dir: 'ltr' })));
  matSel.addEventListener('change', () => { custom.hidden = !!matSel.value; });
  return modal({
    title: t('wo.add_material'),
    body: h('div.form-grid', field(t('fields.material_id'), matSel), field(t('fields.qty'), h('input', { name: 'qty', type: 'number', min: '0.001', step: 'any', required: true, value: 1, dir: 'ltr' })), custom),
    actions: [{ label: t('common.add'), primary: true, onClick: async (form) => {
      const o = formObject(form);
      const body = { material_id: o.material_id || null, qty: Number(o.qty), description: o.description || null, unit_cost: o.material_id ? undefined : o.unit_cost, task_id: taskId };
      if (onSubmit) return onSubmit(body);
      await post(`/api/work-orders/${woId}/materials`, body);
      toast(t('common.saved'), 'success');
    } }],
  });
}

function laborDialog(w) {
  const techs = state.lookups.technicians;
  return modal({
    title: t('wo.add_labor'),
    body: h('div.form-grid',
      field(t('fields.technician_id'), select('user_id', techs.map((x) => ({ value: x.id, label: x.full_name })), { required: true, placeholder: t('common.choose') })),
      h('span'),
      field(t('fields.started_at'), h('input', { type: 'datetime-local', name: 'started_at', required: true, dir: 'ltr' })),
      field(t('fields.ended_at'), h('input', { type: 'datetime-local', name: 'ended_at', required: true, dir: 'ltr' }))),
    actions: [{ label: t('common.add'), primary: true, onClick: async (form) => {
      const o = formObject(form);
      await post(`/api/work-orders/${w.id}/labor`, { user_id: o.user_id, started_at: `${o.started_at}:00+03:00`, ended_at: `${o.ended_at}:00+03:00` });
    } }],
  });
}

function costDialog(woId) {
  return modal({
    title: t('wo.add_cost'),
    body: h('div.form-grid',
      field(t('fields.type'), select('type', ['vendor', 'other'].map((x) => ({ value: x, label: t(`cost_type.${x}`) })), { required: true })),
      field(t('fields.amount'), h('input', { name: 'amount', type: 'number', step: '0.01', required: true, dir: 'ltr' }), t('wo.amount_ex_vat')),
      h('div.span-2', field(t('fields.description'), h('input', { name: 'description', required: true })))),
    actions: [{ label: t('common.add'), primary: true, onClick: async (form) => { await post(`/api/work-orders/${woId}/costs`, formObject(form)); } }],
  });
}

function overrunDialog(w) {
  const reason = h('textarea', { name: 'reason', rows: 3 });
  const send = (decision) => async (form) => {
    if (decision === 'rejected' && !reason.value.trim()) { reason.focus(); toast(t('errors.required'), 'error'); return false; }
    await post(`/api/work-orders/${w.id}/overrun`, { decision, reason: formObject(form).reason });
    toast(t('common.saved'), 'success');
  };
  return modal({
    title: t('wo.decide_overrun'),
    body: h('div', kv([[t('fields.approved_budget'), money(w.approved_budget)], [t('fields.actual_cost'), money(w.overrun_amount)]]), field(t('fields.reason'), reason)),
    actions: [{ label: t('decision.rejected'), danger: true, onClick: send('rejected') }, { label: t('decision.approved'), primary: true, onClick: send('approved') }],
  });
}

function confirmDialog(w) {
  let score = 0;
  const btns = [1, 2, 3, 4, 5].map((n) => h('button.star', { type: 'button', 'aria-label': t('wo.rating_value', { score: n }), onclick: () => { score = n; btns.forEach((b, i) => b.classList.toggle('on', i < n)); } }, '★'));
  return modal({
    title: t('wo.confirm_and_rate'),
    body: h('div', h('p', t('wo.confirm_hint')), h('div.star-input', btns), field(t('fields.comment'), h('textarea', { name: 'comment', rows: 3 }))),
    actions: [{ label: t('wo.confirm_and_rate'), primary: true, onClick: async (form) => {
      if (!score) { toast(t('wo.rating_required'), 'error'); return false; }
      await post(`/api/work-orders/${w.id}/confirm`, { score, comment: formObject(form).comment });
      toast(t('wo.thanks_rating'), 'success');
    } }],
  });
}

/** On-site timeline of a task: on the way → arrived (distance from site) → started → completed, with durations. */
function fieldTimeline(x) {
  const mins = (a, b) => (a && b ? Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 60000)) : null);
  const step = (label, at, extra) => (at ? h('li', h('span.muted', label), ' ', date(at), extra ? h('span.muted.small', ` · ${extra}`) : null) : null);
  const travel = mins(x.departed_at, x.arrived_at);
  const work = mins(x.started_at, x.completed_at);
  return h('ul.timeline-mini',
    step(t('field_stage.on_the_way'), x.departed_at),
    step(t('field_stage.on_site'), x.arrived_at, [
      travel !== null ? t('wo.travel_took', { n: travel }) : null,
      x.arrival_distance_m !== null && x.arrival_distance_m !== undefined ? t('wo.distance_from_site', { n: x.arrival_distance_m }) : null,
    ].filter(Boolean).join(' · ')),
    step(t('field_stage.working'), x.started_at),
    step(t('task_status.completed'), x.completed_at, work !== null ? t('wo.work_took', { n: work }) : null));
}
