import { t, fmtDate } from '../i18n.js';
import { get } from '../api.js';
import { h, table, formObject, select, add, fill } from '../dom.js';

const ENTITY_TYPES = ['request', 'work_order', 'task', 'asset', 'attendance', 'quotation', 'supplier', 'settings', 'role', 'user', 'branch', 'schedule', 'integration'];

export async function auditView(el) {
  const filters = h('form.filters', { onsubmit: (e) => { e.preventDefault(); load(); } },
    select('entity_type', ENTITY_TYPES.map((x) => ({ value: x, label: t(`entity.${x}`) })), { placeholder: t('audit.all_entities'), onchange: () => load() }),
    h('input', { name: 'entity_id', placeholder: t('audit.entity_id'), dir: 'ltr', size: 8 }),
    h('input', { name: 'action', placeholder: t('audit.action_prefix'), dir: 'ltr' }),
    h('button.btn', { type: 'submit' }, t('common.search')));
  const list = h('div');
  add(el, h('div.page-head', h('h1', t('nav.audit'))), filters, list);
  async function load() {
    const q = new URLSearchParams(Object.entries(formObject(filters)).filter(([, v]) => v));
    const { items } = await get(`/api/admin/audit?${q}`);
    fill(list, table([
      { label: t('audit.at'), render: (a) => fmtDate(a.at) },
      { label: t('audit.actor'), render: (a) => a.actor_name || t('audit.system') },
      { label: t('audit.action'), render: (a) => h('span', t(`audit_action.${a.action}`), h('small.muted', { dir: 'ltr' }, ` ${a.action}`)) },
      { label: t('audit.entity'), render: (a) => `${t(`entity.${a.entity_type}`)} ${a.entity_id ?? ''}` },
      { label: t('audit.changes'), render: (a) => (a.after_json || a.before_json ? h('details', h('summary', t('audit.view_changes')),
        a.before_json ? h('pre.json', { dir: 'ltr' }, `${t('audit.before')}: ${pretty(a.before_json)}`) : null,
        a.after_json ? h('pre.json', { dir: 'ltr' }, `${t('audit.after')}: ${pretty(a.after_json)}`) : null) : '—') },
      { label: 'IP', render: (a) => h('small', { dir: 'ltr' }, a.ip || '') },
    ], items));
  }
  await load();
}
const pretty = (s) => { try { return JSON.stringify(JSON.parse(s), null, 1); } catch { return s; } };
