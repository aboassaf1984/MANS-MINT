import { t, nm, fmtDate, fmtTime, fmtRelative, todayRiyadh } from '../i18n.js';
import { get, post, attachmentUrl } from '../api.js';
import { h, badge, field, modal, toast, toastError, empty, formObject, select, add, fill } from '../dom.js';
import { state, can } from '../state.js';

/*
 * Live team board: the maintenance manager sees who is available now, who is on the way, on site
 * or working, who is late or absent, and the queue of jobs waiting for a technician. Refreshes every 30 s.
 */
const REFRESH_MS = 30000;
const STATUS_ORDER = ['available', 'on_the_way', 'on_site', 'working', 'late', 'not_checked_in', 'unavailable', 'on_leave', 'checked_out', 'off_shift'];
const FREE = new Set(['available', 'not_checked_in']);

export async function teamView(el, { rerender }) {
  let board = await get('/api/team-board');
  let filter = { status: null, team: '' };
  const root = h('div');
  add(el, root);

  const draw = () => {
    const techs = board.technicians
      .filter((x) => !filter.team || x.team_ids.includes(Number(filter.team)))
      .sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.name.localeCompare(b.name));
    const shown = techs.filter((x) => !filter.status || x.status === filter.status);
    const counts = {};
    for (const x of techs) counts[x.status] = (counts[x.status] || 0) + 1;
    const teams = state.lookups.teams || [];
    fill(root,
      h('div.page-head',
        h('div', h('h1', t('team.title')), h('p.muted.small', t('team.updated', { when: fmtTime(board.generated_at) }))),
        h('div.actions',
          teams.length > 1 ? select('team', teams.map((x) => ({ value: x.id, label: nm(x.name) })), { value: filter.team, placeholder: t('team.all_teams'), onchange: (e) => { filter.team = e.target.value; draw(); } }) : null,
          h('button.btn', { onclick: refresh }, '↻ ', t('common.refresh')))),
      h('div.status-chips', STATUS_ORDER.filter((s) => counts[s]).map((s) => h('button.chip-filter', {
        class: `st-${s}`, 'aria-pressed': String(filter.status === s), onclick: () => { filter.status = filter.status === s ? null : s; draw(); },
      }, t(`team_status.${s}`), h('strong', ` ${counts[s]}`)))),
      h('div.board-layout',
        h('section.board-techs', shown.length ? h('div.tech-grid', shown.map((x) => techCard(x))) : empty(t('team.no_technicians'))),
        board.queue && can('wo.assign') ? h('aside.board-queue.card',
          h('h3.card-title', t('team.queue'), ' ', h('span.badge', String(board.queue.length))),
          board.queue.length ? board.queue.map((w) => queueItem(w)) : empty(t('team.queue_empty'))) : null));
  };

  const techCard = (x) => {
    const c = x.current;
    return h(`article.tech-card.st-${x.status}`,
      h('header',
        h('div', h('strong', x.name), h('div.muted.small', x.teams.map((tm) => nm(tm.name)).join(' · '))),
        h(`span.badge.team_status-${x.status}`, t(`team_status.${x.status}`))),
      c ? h('a.tech-job', { href: `#/work-orders/${c.work_order_id}` },
        badge('priority', c.priority), ' ', h('span', { dir: 'ltr' }, c.number), ' · ', c.title,
        h('div.muted.small', '📍 ', nm(c.branch_name), ' · ', t(`field_stage.${c.stage}`), c.role === 'helper' ? ` · ${t('team.helper')}` : '',
          stageSince(c) ? ` · ${fmtRelative(stageSince(c))}` : '')) : null,
      x.status === 'unavailable' ? h('p.small', '⛔ ', x.availability_note || t('team_status.unavailable'), x.availability_until ? ` · ${t('team.until', { time: fmtTime(x.availability_until) })}` : '') : null,
      h('div.tech-facts.small.muted',
        x.attendance ? h('span', '🕘 ', t('team.checked_in_at', { time: fmtTime(x.attendance.at) }), x.attendance.branch_name ? ` · ${nm(x.attendance.branch_name)}` : '',
          x.attendance.within_geofence === 0 ? h('span.warn-text', ` · ${t('team.outside_site')}`) : '') : null,
        x.attendance?.photo_id ? h('button.link', { onclick: () => showPhoto(x.attendance.photo_id, x.name) }, '🤳 ', t('team.selfie')) : null,
        x.shift ? h('span', '🗓 ', `${fmtTime(x.shift.start)}–${fmtTime(x.shift.end)}`) : null,
        h('span', '✔ ', t('team.done_today', { n: x.done_today })),
        x.queue.length ? h('span', '⏳ ', t('team.waiting_jobs', { n: x.queue.length })) : null),
      x.skills.length ? h('div.chips', x.skills.slice(0, 4).map((s) => h('span.chip', `${nm(state.lookups.skills?.find((k) => k.code === s.skill_code)?.name) || s.skill_code} ${s.level}`))) : null,
      h('footer.tech-actions-row',
        can('wo.assign') && board.queue?.length && !['on_leave', 'unavailable'].includes(x.status)
          ? h('button.btn.btn-sm.btn-primary', { onclick: () => pickJobFor(x) }, '+ ', t('team.give_job')) : null,
        can('wo.assign') ? h('button.btn.btn-sm', { onclick: () => availabilityDialog(x).then((ok) => ok && refresh()) },
          x.status === 'unavailable' ? t('team.make_available') : t('team.make_unavailable')) : null,
        x.whatsapp ? h('a.btn.btn-sm', { href: `https://wa.me/${x.whatsapp.replace(/\D/g, '')}`, target: '_blank', rel: 'noopener' }, '💬') : null,
        x.whatsapp ? h('a.btn.btn-sm', { href: `tel:${x.whatsapp}` }, '📞') : null));
  };

  const queueItem = (w) => h('div.queue-item',
    h('div', badge('priority', w.priority), ' ', h('span', { dir: 'ltr' }, w.number)),
    h('div', h('strong', w.title)),
    h('div.muted.small', '📍 ', nm(w.branch_name), w.sla_due_at ? ` · ${t('fields.sla_due_at')}: ${fmtRelative(w.sla_due_at)}` : ''),
    w.ai_summary ? h('div.small.ai-note', '✨ ', nm(w.ai_summary)) : null,
    h('button.btn.btn-sm.btn-primary', { onclick: () => crewAssignDialog(w, { board }).then((ok) => ok && refresh()) }, t('wo.assign')));

  const pickJobFor = (x) => modal({
    title: t('team.give_job_to', { name: x.name }),
    body: h('div.queue-pick', board.queue.map((w) => h('label.check-row',
      h('input', { type: 'radio', name: 'wo', value: w.id, required: true }),
      h('span', badge('priority', w.priority), ' ', h('span', { dir: 'ltr' }, w.number), ' · ', w.title, h('div.muted.small', nm(w.branch_name)))))),
    actions: [{ label: t('common.next'), primary: true, onClick: async (form) => {
      const w = board.queue.find((q) => q.id === Number(formObject(form).wo));
      setTimeout(() => crewAssignDialog(w, { board, leadId: x.id }).then((ok) => ok && refresh()), 0);
    } }],
  });

  async function refresh() {
    try { board = await get('/api/team-board'); draw(); } catch (e) { toastError(e); }
  }
  draw();
  const timer = setInterval(() => { if (location.hash === '#/team' && document.visibilityState === 'visible') refresh(); }, REFRESH_MS);
  const stop = () => { if (location.hash !== '#/team') { clearInterval(timer); window.removeEventListener('hashchange', stop); } };
  window.addEventListener('hashchange', stop);
}

const stageSince = (c) => (c.stage === 'working' ? c.started_at : c.stage === 'on_site' ? c.arrived_at : c.stage === 'on_the_way' ? c.departed_at : null);

async function showPhoto(id, name) {
  const img = h('img.selfie-full', { alt: name });
  attachmentUrl(id).then((u) => { img.src = u; }).catch(() => {});
  return modal({ title: name, body: img });
}

function availabilityDialog(x) {
  if (x.status === 'unavailable') {
    return post(`/api/technicians/${x.id}/availability`, { availability: 'auto' }).then(() => { toast(t('common.saved'), 'success'); return true; }).catch((e) => { toastError(e); return false; });
  }
  return modal({
    title: t('team.make_unavailable'),
    body: h('div.form-grid',
      field(t('fields.reason'), h('input', { name: 'note', maxLength: 300 })),
      field(t('team.until_label'), h('input', { type: 'time', name: 'until', dir: 'ltr' }), t('team.until_hint'))),
    actions: [{ label: t('common.save'), primary: true, onClick: async (form) => {
      const o = formObject(form);
      const until = o.until ? `${todayRiyadh()}T${o.until}:00+03:00` : null;
      await post(`/api/technicians/${x.id}/availability`, { availability: 'unavailable', note: o.note || null, until });
      toast(t('common.saved'), 'success');
    } }],
  });
}

/**
 * Assign a job to a lead technician and optional helpers (a crew). Technicians are listed with their
 * live status, skilled and free ones first. Used from the team board and from the work order page.
 */
export async function crewAssignDialog(w, { board = null, leadId = null } = {}) {
  if (!board) { try { board = await get('/api/team-board'); } catch { board = { technicians: [] }; } }
  const live = new Map(board.technicians.map((x) => [x.id, x]));
  const techs = (state.lookups.technicians || []).map((x) => ({ ...x, live: live.get(x.id) }));
  const skillOf = (x) => (w.required_skill ? (x.live?.skills.find((s) => s.skill_code === w.required_skill)?.level ?? 0) : 1);
  techs.sort((a, b) => (skillOf(b) > 0) - (skillOf(a) > 0)
    || (FREE.has(b.live?.status) - FREE.has(a.live?.status))
    || STATUS_ORDER.indexOf(a.live?.status) - STATUS_ORDER.indexOf(b.live?.status)
    || skillOf(b) - skillOf(a));
  const label = (x) => {
    const st = x.live ? t(`team_status.${x.live.status}`) : '';
    const sk = w.required_skill ? (skillOf(x) ? ` · ${t('team.skill_level', { n: skillOf(x) })}` : ` · ${t('team.no_skill')}`) : '';
    return `${x.full_name}${st ? ` — ${st}` : ''}${sk}`;
  };
  const now = new Date(Date.now() + 3 * 3600000 + 10 * 60000).toISOString().slice(0, 16);
  const start = h('input', { type: 'datetime-local', name: 'planned_start', required: true, dir: 'ltr', value: now });
  const helpers = h('div.helper-list', techs.map((x) => h('label.check-row',
    h('input', { type: 'checkbox', name: 'helper', value: x.id }), h('span', label(x)))));
  const crewHint = w.ai_crew_size > 1 ? h('p.small.ai-note', '✨ ', t('team.ai_crew', { n: w.ai_crew_size })) : null;
  return modal({
    title: `${t('wo.assign')} · ${w.number}`, wide: true,
    body: h('div.form-grid',
      field(t('team.lead'), select('technician_id', techs.map((x) => ({ value: x.id, label: label(x) })), { required: true, value: leadId ?? '', placeholder: t('common.choose') })),
      field(t('fields.planned_start'), start, t('wo.riyadh_time')),
      h('fieldset.span-2', h('legend', t('team.helpers'), ' ', h('span.muted.small', t('common.optional'))), crewHint, helpers)),
    actions: [{ label: t('wo.assign'), primary: true, onClick: async (form) => {
      const o = formObject(form);
      const helperIds = [...form.querySelectorAll('input[name=helper]:checked')].map((i) => Number(i.value)).filter((id) => id !== Number(o.technician_id));
      await post(`/api/work-orders/${w.id}/assign`, { technician_id: Number(o.technician_id), helper_ids: helperIds, planned_start: `${o.planned_start}:00+03:00` });
      toast(t('common.saved'), 'success');
    } }],
  });
}
