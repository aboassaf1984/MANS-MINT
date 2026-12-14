import { t, nm, fmtNum, fmtMoney } from '../i18n.js';
import { get } from '../api.js';
import { h, card, table, money, empty, add, fill } from '../dom.js';
import { lookup } from '../state.js';

function stat(label, value, sub, tone = '') {
  return h(`div.stat${tone ? `.tone-${tone}` : ''}`, h('div.stat-label', label), h('div.stat-value', value), sub ? h('div.stat-sub', sub) : null);
}

/** Horizontal bars: one hue, value labels at the bar end. */
function bars(rows, { valueFmt = (v) => fmtNum(v) } = {}) {
  if (!rows.length) return empty();
  const max = Math.max(...rows.map((r) => r.value), 1);
  return h('div.bars', rows.map((r) => h('div.bar-row',
    h('span.bar-label', r.label),
    h('span.bar-track', h('span.bar-fill', { style: { inlineSize: `${(r.value / max) * 100}%` } })),
    h('span.bar-value', valueFmt(r.value)))));
}

export async function dashboardView(el) {
  const range = h('select', { 'aria-label': t('dash.range'), onchange: () => load() },
    [[7, 'dash.last_7'], [30, 'dash.last_30'], [90, 'dash.last_90'], [365, 'dash.last_365']].map(([d, k]) => h('option', { value: d, selected: d === 30 }, t(k))));
  const body = h('div');
  add(el, h('div.page-head', h('h1', t('nav.dashboard')), range), body);

  async function load() {
    const from = new Date(Date.now() - Number(range.value) * 86400000).toISOString();
    const d = await get(`/api/dashboard?from=${encodeURIComponent(from)}`);
    const open = ['open', 'scheduled', 'in_progress', 'completed', 'pending_confirmation'].reduce((s, k) => s + (d.work_orders_by_status[k] || 0), 0);
    fill(body, 
      h('div.stats',
        stat(t('dash.open_work_orders'), fmtNum(open)),
        stat(t('dash.pending_approvals'), fmtNum(d.pending_approvals)),
        stat(t('dash.overdue'), fmtNum(d.overdue), t('dash.overdue_hint'), d.overdue ? 'bad' : ''),
        stat(t('dash.sla_compliance'), d.sla_compliance_pct === null ? '—' : `${fmtNum(d.sla_compliance_pct, 1)}%`, t('dash.closed_n', { n: d.closed })),
        stat(t('dash.avg_resolution'), d.avg_resolution_hours === null ? '—' : t('dash.hours', { n: fmtNum(d.avg_resolution_hours, 1) })),
        stat(t('dash.avg_rating'), d.avg_rating === null ? '—' : `${fmtNum(d.avg_rating, 1)} / 5`, t('dash.ratings_n', { n: d.ratings })),
        stat(t('dash.cost_actual'), fmtMoney(d.cost_actual), `${t('dash.budget')}: ${fmtMoney(d.cost_budget)}`),
        stat(t('dash.pending_overruns'), fmtNum(d.pending_overruns), null, d.pending_overruns ? 'warn' : '')),
      h('div.grid-2',
        card(t('dash.work_orders_by_status'), bars(Object.entries(d.work_orders_by_status).map(([k, v]) => ({ label: t(`wo_status.${k}`), value: v })))),
        card(t('dash.by_category'), bars(d.by_category.map((c) => ({ label: nm(lookup('categories', c.category_code, 'code')?.name) || c.category_code, value: c.n }))))),
      card(t('dash.by_branch'), table([
        { label: t('fields.branch_id'), render: (r) => nm(r.name) },
        { label: t('dash.total'), render: (r) => fmtNum(r.total) },
        { label: t('dash.open'), render: (r) => fmtNum(r.open) },
        { label: t('dash.cost'), render: (r) => money(r.cost) },
        { label: t('dash.rating'), render: (r) => (r.rating ? fmtNum(r.rating, 1) : '—') },
      ], d.by_branch)),
      h('div.grid-2',
        card(t('dash.top_assets'), table([
          { label: t('fields.asset_id'), render: (r) => h('a', { href: `#/assets/${r.id}` }, `${r.code} · ${r.name}`) },
          { label: t('dash.work_orders'), render: (r) => fmtNum(r.n) },
          { label: t('dash.cost'), render: (r) => money(r.cost) },
        ], d.top_assets)),
        card(t('dash.technicians'), table([
          { label: t('fields.technician_id'), key: 'full_name' },
          { label: t('dash.completed'), render: (r) => fmtNum(r.completed) },
          { label: t('dash.hours_worked'), render: (r) => fmtNum((r.minutes || 0) / 60, 1) },
          { label: t('dash.rating'), render: (r) => (r.rating ? fmtNum(r.rating, 1) : '—') },
        ], d.technicians))));
  }
  await load();
}
