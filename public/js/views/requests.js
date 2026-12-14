import { t, nm, fmtDate, fmtMoney } from '../i18n.js';
import { get, post, errorMessage } from '../api.js';
import { h, card, table, badge, date, money, kv, field, select, modal, toast, toastError, gallery, empty, formObject, add, fill } from '../dom.js';
import { state, can, lookup } from '../state.js';
import { enqueueUpload, compressImage } from '../offline.js';

const STATUSES = ['submitted', 'pending_finance', 'pending_pm', 'in_progress', 'closed', 'rejected', 'cancelled'];

export async function requestsView(el, { awaiting = false } = {}) {
  const filters = h('form.filters', { onsubmit: (e) => { e.preventDefault(); load(); } },
    h('input', { name: 'q', type: 'search', placeholder: t('common.search'), 'aria-label': t('common.search') }),
    select('status', STATUSES.map((s) => ({ value: s, label: t(`req_status.${s}`) })), { placeholder: t('common.all_statuses'), onchange: () => load() }),
    select('priority', state.lookups.priorities.map((p) => ({ value: p, label: t(`priority.${p}`) })), { placeholder: t('common.all_priorities'), onchange: () => load() }),
    select('branch_id', state.lookups.branches.map((b) => ({ value: b.id, label: nm(b.name) })), { placeholder: t('common.all_branches'), onchange: () => load() }));
  const list = h('div');
  add(el, 
    h('div.page-head', h('h1', t(awaiting ? 'nav.approvals' : 'nav.requests')),
      can('request.create') ? h('a.btn.btn-primary', { href: '#/requests/new' }, '+ ', t('req.new')) : null),
    awaiting ? h('p.muted', t('req.awaiting_hint')) : filters,
    list);

  async function load() {
    const q = new URLSearchParams(Object.entries(formObject(filters)).filter(([, v]) => v));
    if (awaiting) q.set('awaiting_me', '1');
    const data = await get(`/api/requests?${q}`);
    fill(list, table([
      { label: t('fields.number'), render: (r) => h('strong', { dir: 'ltr' }, r.number) },
      { label: t('fields.title'), key: 'title' },
      { label: t('fields.branch_id'), render: (r) => nm(r.branch_name) },
      { label: t('fields.priority'), render: (r) => badge('priority', r.priority) },
      { label: t('fields.status'), render: (r) => badge('req_status', r.status) },
      { label: t('fields.estimated_cost'), render: (r) => (r.estimated_cost === null ? '—' : money(r.estimated_cost)) },
      { label: t('fields.created_at'), render: (r) => date(r.created_at, { time: false }) },
    ], data.items, { onRow: (r) => { location.hash = `#/requests/${r.id}`; }, emptyText: t(awaiting ? 'req.nothing_awaiting' : 'common.empty') }));
  }
  await load();
}

export async function newRequestView(el) {
  const branches = state.lookups.branches.filter((b) => b.can_request);
  const locSel = select('location_id', [], { placeholder: t('common.choose_optional') });
  const assetSel = select('asset_id', [], { placeholder: t('common.choose_optional') });
  const photos = h('input', { type: 'file', accept: 'image/*', capture: 'environment', multiple: true, name: 'photos', hidden: true });
  const preview = h('div.thumbs');
  const photoBtn = h('button.btn', { type: 'button', onclick: () => photos.click() }, '📷 ', t('common.add_photo'));
  photos.addEventListener('change', () => {
    fill(preview, ...[...photos.files].map((f) => h('img', { src: URL.createObjectURL(f), alt: f.name })));
  });

  async function onBranch(id) {
    fill(locSel, h('option', { value: '' }, t('common.choose_optional')));
    fill(assetSel, h('option', { value: '' }, t('common.choose_optional')));
    if (!id) return;
    const [locs, assets] = await Promise.all([get(`/api/branches/${id}/locations`), get(`/api/assets?branch_id=${id}`)]);
    for (const l of locs) add(locSel, h('option', { value: l.id }, nm(l.name)));
    for (const a of assets) add(assetSel, h('option', { value: a.id, dataset: { location: a.location_id ?? '' } }, `${a.code} · ${a.name}`));
  }
  assetSel.addEventListener('change', () => {
    const opt = assetSel.selectedOptions[0];
    if (opt?.dataset.location) locSel.value = opt.dataset.location;
  });
  const branchSel = select('branch_id', branches.map((b) => ({ value: b.id, label: nm(b.name) })), {
    required: true, placeholder: t('common.choose'), value: branches.length === 1 ? branches[0].id : '', onchange: (e) => onBranch(e.target.value),
  });

  const err = h('p.form-error', { role: 'alert' });
  const form = h('form.form-grid', {
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      const body = formObject(form);
      delete body.photos;
      const btn = form.querySelector('[type=submit]'); btn.disabled = true;
      try {
        const r = await post('/api/requests', body);
        for (const f of photos.files) {
          await enqueueUpload({ entity_type: 'request', entity_id: r.id, kind: 'before', blob: await compressImage(f), filename: f.name });
        }
        toast(t('req.created', { number: r.number }), 'success');
        location.hash = `#/requests/${r.id}`;
      } catch (ex) { err.textContent = errorMessage(ex); } finally { btn.disabled = false; }
    },
  },
  field(t('fields.branch_id'), branchSel),
  field(t('fields.category_code'), select('category_code', state.lookups.categories.map((c) => ({ value: c.code, label: nm(c.name) })), { required: true, placeholder: t('common.choose') })),
  field(t('fields.asset_id'), assetSel, t('req.asset_hint')),
  field(t('fields.location_id'), locSel),
  field(t('fields.priority'), select('priority', state.lookups.priorities.map((p) => ({ value: p, label: `${t(`priority.${p}`)} — ${t('req.sla_hours', { n: state.settings['sla.hours'][p] })}` })), { required: true, value: 'medium' })),
  state.lookups.projects.length ? field(t('fields.project_ref'), select('project_ref', state.lookups.projects.map((p) => ({ value: p.ref, label: `${p.ref} · ${p.name}` })), { placeholder: t('common.none') }), t('req.project_hint')) : null,
  h('div.span-2', field(t('fields.title'), h('input', { name: 'title', required: true, maxLength: 200 }))),
  h('div.span-2', field(t('fields.description'), h('textarea', { name: 'description', required: true, rows: 4, maxLength: 4000 }))),
  h('div.span-2', h('div.field', h('label', t('fields.photos')), photos, photoBtn, h('small.hint', t('req.photos_hint'))), preview),
  h('div.span-2', err, h('button.btn.btn-primary', { type: 'submit' }, t('req.submit'))));

  add(el, h('div.page-head', h('h1', t('req.new'))), card(null, form));
  if (branches.length === 1) await onBranch(branches[0].id);
}

function approvalStepper(r) {
  const steps = ['team_leader', ...r.pending_steps.map((s) => (s === 'pending_finance' ? 'finance' : 'projects_manager'))];
  if (r.current_step === 'finance' && !steps.includes('finance')) steps.push('finance');
  if (r.current_step === 'projects_manager' && !steps.includes('projects_manager')) steps.push('projects_manager');
  return h('ol.stepper', steps.map((s) => {
    const a = [...r.approvals].reverse().find((x) => x.step === s);
    const st = a ? a.decision : r.current_step === s ? 'current' : 'todo';
    return h(`li.step.step-${st}`, h('span.step-title', t(`step.${s}`)),
      a ? h('small', `${a.actor_name} · ${fmtDate(a.at)}`) : h('small', t(`step_state.${st}`)));
  }));
}

export async function requestDetailView(el, { params: [id], rerender }) {
  const r = await get(`/api/requests/${id}`);
  const actions = h('div.actions');
  if (r.allowed.decide) {
    add(actions, 
      h('button.btn.btn-primary', { onclick: () => approveDialog(r).then((ok) => ok && rerender()) }, t('req.approve')),
      h('button.btn.btn-danger', { onclick: () => rejectDialog(r).then((ok) => ok && rerender()) }, t('req.reject')));
  }
  if (r.allowed.cancel) add(actions, h('button.btn', { onclick: () => reasonDialog(t('req.cancel'), `/api/requests/${id}/cancel`, false).then((ok) => ok && rerender()) }, t('req.cancel')));
  if (r.work_order) add(actions, h('a.btn', { href: `#/work-orders/${r.work_order.id}` }, t('req.open_work_order', { number: r.work_order.number })));

  const thresholds = h('p.muted.small', t('req.thresholds', { a: fmtMoney(state.settings['approval.finance_threshold']), b: fmtMoney(state.settings['approval.pm_threshold']) }));

  add(el, 
    h('div.page-head', h('div', h('h1', r.title), h('p.muted', { dir: 'ltr' }, r.number)), h('div.head-badges', badge('priority', r.priority), badge('req_status', r.status))),
    actions,
    h('div.grid-2',
      card(t('req.details'), kv([
        [t('fields.branch_id'), nm(r.branch_name)],
        [t('fields.location_id'), nm(r.location_name) || '—'],
        [t('fields.asset_id'), r.asset_id ? h('a', { href: `#/assets/${r.asset_id}` }, `${r.asset_code} · ${r.asset_name}`) : '—'],
        [t('fields.category_code'), nm(lookup('categories', r.category_code, 'code')?.name)],
        [t('fields.requester'), r.requester_name],
        [t('fields.team_id'), nm(r.team_name) || '—'],
        [t('fields.estimated_cost'), r.estimated_cost === null ? '—' : money(r.estimated_cost)],
        [t('fields.sla_due_at'), date(r.sla_due_at)],
        r.project_ref && [t('fields.project_ref'), h('span', { dir: 'ltr' }, r.project_ref)],
        [t('fields.created_at'), date(r.created_at)],
        r.rejection_reason && [t('fields.reason'), r.rejection_reason],
      ]), h('h4', t('fields.description')), h('p.prewrap', r.description)),
      card(t('req.approval_flow'), approvalStepper(r), thresholds,
        r.approvals.length ? h('ul.timeline', r.approvals.map((a) => h('li',
          h('strong', t(`step.${a.step}`), ' — ', t(`step_state.${a.decision}`)),
          h('div.muted.small', `${a.actor_name} · ${fmtDate(a.at)}${a.amount !== null ? ` · ${fmtMoney(a.amount)}` : ''}`),
          a.reason ? h('div', a.reason) : null))) : null)),
    r.allowed.ai_triage ? aiTriageCard(r, rerender) : null,
    card(t('common.attachments'), gallery(r.attachments),
      r.allowed.upload ? uploadButton('request', r.id, rerender) : null),
    auditCard(`/api/requests/${id}/audit`));
}

/** AI triage suggestion (approvers/dispatchers only). The team leader decides; "use" only pre-fills the approval form. */
function aiTriageCard(r, rerender) {
  const a = r.ai_triage;
  const run = h('button.btn', { onclick: async () => {
    run.disabled = true; run.textContent = t('ai.thinking');
    try { await post(`/api/requests/${r.id}/ai-triage`); rerender(); } catch (e) { toastError(e); run.disabled = false; run.textContent = t(a ? 'ai.rerun' : 'ai.run'); }
  } }, '✨ ', t(a ? 'ai.rerun' : 'ai.run'));
  const list = (items) => (items?.length ? h('ul', items.map((x) => h('li', nm(x)))) : null);
  return h('section.card.ai-card',
    h('h3.card-title', '✨ ', t('ai.triage_title'), a ? h('span.badge', ` ${t(`ai.confidence_${a.confidence}`)}`) : null),
    a ? h('div',
      h('p', h('strong', nm(a.summary))),
      kv([
        [t('fields.priority'), h('span', badge('priority', a.priority), ' ', h('span.muted.small', nm(a.priority_reason)))],
        [t('fields.category_code'), nm(lookup('categories', a.category_code, 'code')?.name) || a.category_code],
        [t('fields.required_skill'), nm(lookup('skills', a.required_skill, 'code')?.name) || a.required_skill],
        [t('fields.estimated_minutes'), t('common.minutes', { n: a.estimated_minutes })],
        [t('fields.estimated_cost'), `${fmtMoney(a.estimated_cost_min_sar)} – ${fmtMoney(a.estimated_cost_max_sar)}`],
        [t('ai.crew_size'), String(a.crew_size)],
      ]),
      a.likely_causes?.length ? [h('h4', t('ai.likely_causes')), list(a.likely_causes)] : null,
      a.safety_notes?.length ? [h('h4', '⚠️ ', t('ai.safety')), list(a.safety_notes)] : null,
      a.suggested_materials?.length ? [h('h4', t('ai.materials')), h('p.small', a.suggested_materials.join(' · '))] : null,
      a.questions_for_requester?.length ? [h('h4', t('ai.questions')), list(a.questions_for_requester)] : null,
      h('p.muted.small', t('ai.disclaimer'), a.at ? ` · ${fmtDate(a.at)}` : '')) : h('p.muted', t('ai.none_yet')),
    h('div.actions', run,
      a && r.allowed.decide && r.current_step === 'team_leader'
        ? h('button.btn.btn-primary', { onclick: () => approveDialog(r, a).then((ok) => ok && rerender()) }, t('ai.use_in_approval')) : null));
}

export function uploadButton(entityType, entityId, after, kind = 'photo') {
  const input = h('input', { type: 'file', accept: 'image/*,application/pdf', capture: 'environment', multiple: true, hidden: true,
    onchange: async () => {
      for (const f of input.files) {
        await enqueueUpload({ entity_type: entityType, entity_id: entityId, kind: f.type === 'application/pdf' ? 'document' : kind, blob: await compressImage(f), filename: f.name });
      }
      toast(t('offline.queued_upload', { n: input.files.length }), 'success');
      setTimeout(after, 1500);
    } });
  return h('div', input, h('button.btn', { type: 'button', onclick: () => input.click() }, '📷 ', t('common.add_photo')));
}

export function auditCard(path) {
  const body = h('div', h('button.btn.link', { type: 'button', onclick: async () => {
    try {
      const rows = await get(path);
      fill(body, rows.length ? h('ul.timeline.small', rows.map((a) => h('li', h('span', t(`audit_action.${a.action}`)), ' · ', h('span.muted', `${a.actor_name || t('audit.system')} · ${fmtDate(a.at)}`)))) : empty());
    } catch (e) { toastError(e); }
  } }, t('audit.show')));
  return card(t('audit.title'), body);
}

async function approveDialog(r, ai = null) {
  const isTL = r.current_step === 'team_leader';
  const teams = state.lookups.teams;
  // With an AI suggestion the form is pre-filled (upper end of the cost range); the team leader can change anything.
  const body = h('div.form-grid',
    ai ? h('p.small.ai-note.span-2', '✨ ', t('ai.prefilled')) : null,
    isTL ? field(t('fields.estimated_cost'), h('input', { name: 'estimated_cost', type: 'number', min: 0, step: '0.01', required: true, dir: 'ltr', value: ai ? ai.estimated_cost_max_sar : '' }), t('req.cost_hint')) : null,
    isTL ? field(t('fields.estimated_minutes'), h('input', { name: 'estimated_minutes', type: 'number', min: 15, step: 15, value: ai?.estimated_minutes || r.estimated_minutes || 120, dir: 'ltr' })) : null,
    isTL ? field(t('fields.team_id'), select('team_id', teams.map((x) => ({ value: x.id, label: nm(x.name) })), { value: r.team_id, required: true })) : null,
    isTL ? field(t('fields.required_skill'), select('required_skill', state.lookups.skills.map((s) => ({ value: s.code, label: nm(s.name) })), { value: ai?.required_skill || r.required_skill, placeholder: t('common.none') })) : null,
    isTL ? field(t('fields.priority'), select('priority', state.lookups.priorities.map((p) => ({ value: p, label: t(`priority.${p}`) })), { value: ai?.priority || r.priority })) : null,
    !isTL ? kv([[t('fields.estimated_cost'), money(r.estimated_cost)]]) : null,
    h('div.span-2', field(t('fields.comment'), h('textarea', { name: 'comment', rows: 2 }))));
  return modal({
    title: `${t('req.approve')} — ${t(`step.${r.current_step}`)}`, body,
    actions: [{ label: t('req.approve'), primary: true, onClick: async (form) => {
      await post(`/api/requests/${r.id}/approve`, formObject(form));
      toast(t('req.approved_toast'), 'success');
    } }],
  });
}
const rejectDialog = (r) => reasonDialog(t('req.reject'), `/api/requests/${r.id}/reject`, true);

export function reasonDialog(title, url, danger, extra = {}) {
  return modal({
    title, body: field(t('fields.reason'), h('textarea', { name: 'reason', rows: 3, required: true })),
    actions: [{ label: t('common.confirm'), primary: true, danger, onClick: async (form) => {
      await post(url, { ...extra, ...formObject(form) });
      toast(t('common.saved'), 'success');
    } }],
  });
}
