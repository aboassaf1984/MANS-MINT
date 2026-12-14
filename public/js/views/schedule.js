import { t, nm, fmtTime, fmtDay, fmtNum, todayRiyadh, fmtList } from '../i18n.js';
import { post } from '../api.js';
import { h, card, table, badge, field, select, toast, toastError, empty, formObject, add, fill } from '../dom.js';
import { state } from '../state.js';

const reason = (r, ctx) => {
  const p = { ...(r.params || {}) };
  if (p.skill) p.skill = nm(state.lookups.skills.find((s) => s.code === p.skill)?.name) || p.skill;
  if (p.from) p.from = nm(ctx.from_branch_name) || '';
  return t(r.key, p);
};

export async function scheduleView(el) {
  const form = h('form.filters', { onsubmit: (e) => { e.preventDefault(); run(); } },
    field(t('sched.date'), h('input', { type: 'date', name: 'date', value: todayRiyadh(1), required: true, dir: 'ltr' })),
    field(t('sched.days'), select('days', [1, 2, 3, 7].map((d) => ({ value: d, label: t('sched.n_days', { n: d }) })), { value: 1 })),
    field(t('fields.team_id'), select('team_id', state.lookups.teams.map((x) => ({ value: x.id, label: nm(x.name) })), { placeholder: t('common.all_teams') })),
    h('label.check', h('input', { type: 'checkbox', name: 'include_scheduled', value: '1' }), t('sched.include_scheduled')),
    h('button.btn.btn-primary', { type: 'submit' }, t('sched.run')),
    state.settings['ai.enabled'] ? h('button.btn.ai-btn', { type: 'button', onclick: () => run(true) }, '✨ ', t('ai.smart_schedule')) : null);
  const out = h('div');
  add(el, h('div.page-head', h('h1', t('nav.schedule'))), h('p.muted', t('sched.intro')), card(null, form), out);

  let last = null;
  async function run(useAi = false) {
    const o = formObject(form);
    fill(out, h('div.loading', t(useAi ? 'ai.thinking' : 'common.loading')));
    try {
      last = await post(useAi ? '/api/schedule/ai' : '/api/schedule/propose', { date: o.date, days: Number(o.days), team_id: o.team_id || null, include_scheduled: !!o.include_scheduled });
      renderResult(last);
    } catch (e) { fill(out, ); toastError(e); }
  }

  function renderResult(res) {
    const s = res.summary;
    const checks = new Map();
    const rows = res.proposals.map((p) => {
      const cb = h('input', { type: 'checkbox', checked: true, 'aria-label': p.number });
      checks.set(p, cb);
      return p;
    });
    const apply = async () => {
      const chosen = rows.filter((p) => checks.get(p).checked);
      if (!chosen.length) return;
      try {
        const r = await post('/api/schedule/apply', { assignments: chosen.map((p) => ({ work_order_id: p.work_order_id, technician_id: p.technician_id, planned_start: p.planned_start, planned_end: p.planned_end, travel_minutes: p.travel_minutes })) });
        toast(t('sched.applied', { n: r.applied }), 'success');
        run();
      } catch (e) { toastError(e); }
    };
    const ai = res.ai;
    fill(out, 
      ai ? h('section.card.ai-card', h('h3.card-title', '✨ ', t('ai.dispatch_title')), h('p', nm(ai.overview)), h('p.muted.small', t('ai.dispatch_note'))) : null,
      h('div.stats',
        h('div.stat', h('div.stat-label', t('sched.work_orders')), h('div.stat-value', fmtNum(s.work_orders))),
        h('div.stat', h('div.stat-label', t('sched.scheduled')), h('div.stat-value', fmtNum(s.scheduled))),
        h('div.stat' + (s.unassigned ? '.tone-warn' : ''), h('div.stat-label', t('sched.unassigned')), h('div.stat-value', fmtNum(s.unassigned))),
        h('div.stat' + (s.sla_breaches ? '.tone-bad' : ''), h('div.stat-label', t('sched.sla_breaches')), h('div.stat-value', fmtNum(s.sla_breaches)), h('div.stat-sub', t('sched.at_risk_n', { n: s.sla_at_risk }))),
        h('div.stat', h('div.stat-label', t('sched.travel')), h('div.stat-value', t('common.minutes', { n: fmtNum(s.travel_minutes) })))),
      card(t('sched.timeline'), timeline(res)),
      card(t('sched.proposals'),
        rows.length ? h('div.actions', h('button.btn.btn-primary', { onclick: apply }, t('sched.apply_selected'))) : null,
        table([
          { label: '', render: (p) => checks.get(p) },
          { label: t('fields.number'), render: (p) => h('a', { href: `#/work-orders/${p.work_order_id}`, dir: 'ltr' }, p.number) },
          { label: t('fields.priority'), render: (p) => badge('priority', p.priority) },
          { label: t('fields.branch_id'), render: (p) => nm(p.branch_name) },
          { label: t('fields.technician_id'), key: 'technician_name' },
          { label: t('sched.slot'), render: (p) => h('span', { dir: 'ltr' }, `${fmtDay(p.planned_start)} ${fmtTime(p.planned_start)}–${fmtTime(p.planned_end)}`) },
          { label: t('sched.travel'), render: (p) => t('common.minutes', { n: p.travel_minutes }) },
          { label: t('sched.sla'), render: (p) => badge('sla', p.sla_risk) },
          ai ? { label: t('ai.recommendation'), render: (p) => {
            const x = ai.reasons[p.work_order_id];
            return x ? h('div.small', h(`span.badge.urgency-${x.urgency}`, t(`ai.urgency_${x.urgency}`)), ' ', nm(x.reason)) : '—';
          } } : null,
          { label: t('sched.why'), render: (p) => h('details', h('summary', `${t('sched.score')} ${fmtNum(p.score, 1)}`),
            h('ul.small', p.reasons.map((r) => h('li', reason(r, p)))),
            p.alternatives.length ? h('p.small.muted', t('sched.alternatives'), ': ', fmtList(p.alternatives.map((a) => `${a.technician_name} (${fmtNum(a.score, 1)})`))) : null) },
        ].filter(Boolean), rows, { emptyText: t('sched.nothing') })),
      res.unassigned.length ? card(t('sched.unassigned'), table([
        { label: t('fields.number'), render: (u) => h('a', { href: `#/work-orders/${u.work_order_id}`, dir: 'ltr' }, u.number) },
        { label: t('fields.priority'), render: (u) => badge('priority', u.priority) },
        { label: t('fields.branch_id'), render: (u) => nm(u.branch_name) },
        { label: t('sched.reason'), render: (u) => u.reasons.map((r) => reason(r, u)).join(' · ') },
      ], res.unassigned)) : null);
  }
}

/** One lane per technician: existing jobs (grey) and proposed jobs (coloured by SLA risk). */
function timeline(res) {
  if (!res.technicians.length) return empty(t('sched.no_technicians'));
  const start = new Date(`${res.date}T00:00:00+03:00`).getTime();
  const span = res.days * 86400000;
  const pos = (iso) => Math.max(0, Math.min(100, ((Date.parse(iso) - start) / span) * 100));
  const ticks = [];
  const step = res.days === 1 ? 3 : res.days <= 3 ? 12 : 24;
  for (let hh = 0; hh < res.days * 24; hh += step) ticks.push(hh);
  return h('div.timeline-chart', { dir: 'ltr' },
    h('div.tl-row.tl-axis', h('span.tl-name'), h('div.tl-lane', ticks.map((hh) => h('span.tl-tick', { style: { left: `${(hh / (res.days * 24)) * 100}%` } }, res.days === 1 ? `${String(hh % 24).padStart(2, '0')}:00` : fmtDay(new Date(start + hh * 3600000).toISOString()))))),
    res.technicians.map((tech) => h('div.tl-row',
      h('span.tl-name', tech.name, tech.attendance !== 'unknown' ? h('small', ` · ${t(`attendance.${tech.attendance}`)}`) : null),
      h('div.tl-lane',
        tech.busy.map((b) => h('span.tl-bar.existing', { style: { left: `${pos(b.start)}%`, width: `${Math.max(0.6, pos(b.end) - pos(b.start))}%` }, title: t('sched.existing') })),
        res.proposals.filter((p) => p.technician_id === tech.id).map((p) => h(`span.tl-bar.sla-${p.sla_risk}`, {
          style: { left: `${pos(p.planned_start)}%`, width: `${Math.max(0.6, pos(p.planned_end) - pos(p.planned_start))}%` },
          title: `${p.number} · ${fmtTime(p.planned_start)}–${fmtTime(p.planned_end)}`,
        }, p.number.slice(-4)))))));
}
