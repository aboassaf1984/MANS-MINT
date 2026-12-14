import { t, nm, fmtList, has } from '../i18n.js';
import { get, put, post, del } from '../api.js';
import { h, card, table, field, select, modal, toast, toastError, formObject, badge, add, fill } from '../dom.js';
import { state, can } from '../state.js';

const SETTINGS_GROUPS = [
  ['approval', ['approval.finance_threshold', 'approval.pm_threshold', 'approval.overrun_tolerance_pct']],
  ['sla', ['sla.hours']],
  ['finance', ['finance.vat_pct', 'labor.default_hourly_rate']],
  ['field', ['field.require_diagnosis', 'field.require_before_photo', 'completion.require_photo', 'attendance.require_selfie', 'attendance.geofence_m', 'attendance.grace_minutes', 'attendance.max_backdate_hours']],
  ['ai', ['ai.enabled', 'ai.auto_triage']],
  ['scheduler', ['scheduler.weights', 'scheduler.allow_cross_team', 'scheduler.critical_ignores_access_windows', 'scheduler.default_travel_minutes', 'scheduler.avg_speed_kmh', 'scheduler.buffer_minutes']],
  ['notifications', ['notifications.email_enabled', 'notifications.whatsapp_enabled', 'masterdata.allow_local_edit']],
];

export async function adminView(el, { rerender }) {
  const tabs = [
    can('settings.manage') && ['settings', 'admin.settings'],
    can('roles.manage') && ['roles', 'admin.roles'],
    can('users.manage') && ['users', 'admin.users'],
    can('masterdata.manage') && ['sites', 'admin.sites'],
  ].filter(Boolean);
  if (!tabs.length) { add(el, h('p.empty', t('errors.forbidden'))); return; }
  let current = sessionStorage.getItem('mm.admin.tab');
  if (!tabs.some(([k]) => k === current)) current = tabs[0][0];
  const body = h('div');
  add(el, h('div.page-head', h('h1', t('nav.admin'))),
    h('div.tabs', { role: 'tablist' }, tabs.map(([k, label]) => h('button.tab', { role: 'tab', 'aria-selected': String(k === current), onclick: () => { sessionStorage.setItem('mm.admin.tab', k); rerender(); } }, t(label)))),
    body);
  if (current === 'settings') await settingsTab(body);
  if (current === 'roles') await rolesTab(body);
  if (current === 'users') await usersTab(body, rerender);
  if (current === 'sites') await sitesTab(body, rerender);
}

async function settingsTab(body) {
  const s = await get('/api/admin/settings');
  const inputFor = (key, val) => {
    if (typeof val === 'boolean') return h('input', { type: 'checkbox', name: key, checked: val });
    if (typeof val === 'object') {
      return h('div.sub-grid', Object.entries(val).map(([k, v]) => field(t(`settings_sub.${k}`), h('input', { type: 'number', step: 'any', min: 0, name: `${key}::${k}`, value: v, dir: 'ltr', required: true }))));
    }
    return h('input', { type: 'number', step: 'any', min: 0, name: key, value: val, dir: 'ltr', required: true });
  };
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const out = {};
    for (const [, keys] of SETTINGS_GROUPS) for (const k of keys) {
      const v = s[k];
      if (typeof v === 'boolean') out[k] = form.elements[k].checked;
      else if (typeof v === 'object') out[k] = Object.fromEntries(Object.keys(v).map((sk) => [sk, Number(form.elements[`${k}::${sk}`].value)]));
      else out[k] = Number(form.elements[k].value);
    }
    try { await put('/api/admin/settings', out); toast(t('common.saved'), 'success'); state.settings = await get('/api/settings/public'); } catch (er) { toastError(er); }
  } },
  SETTINGS_GROUPS.map(([g, keys]) => card(t(`settings_group.${g}`), h('div.form-grid', keys.map((k) => field(t(`settings.${k}`), inputFor(k, s[k]), has(`settings_hint.${k}`) ? t(`settings_hint.${k}`) : null))))),
  h('div.actions.sticky', h('button.btn.btn-primary', { type: 'submit' }, t('common.save'))));
  add(body, form);
}

async function rolesTab(body) {
  const data = await get('/api/admin/roles');
  let roleCode = data.roles[0].code;
  const holder = h('div');
  const roleSel = select('role', data.roles.map((r) => ({ value: r.code, label: nm(r.name) })), { value: roleCode, onchange: (e) => { roleCode = e.target.value; draw(); } });
  add(body, h('p.muted', t('admin.roles_hint')), field(t('admin.role'), roleSel), holder);
  function draw() {
    const role = data.roles.find((r) => r.code === roleCode);
    const modules = [...new Set(data.permissions.map((p) => p.module))];
    const form = h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const map = {};
      for (const p of data.permissions) { const v = form.elements[p.code].value; if (v) map[p.code] = v; }
      try { const updated = await put(`/api/admin/roles/${roleCode}/permissions`, { permissions: map }); role.permissions = updated.permissions; toast(t('common.saved'), 'success'); } catch (er) { toastError(er); }
    } },
    modules.map((m) => card(t(`perm_module.${m}`), h('div.perm-grid', data.permissions.filter((p) => p.module === m).map((p) =>
      h('div.perm-row', h('label', { for: `perm-${p.code}` }, t(`perm.${p.code}`), h('small.muted', { dir: 'ltr' }, ` ${p.code}`)),
        select(p.code, data.scope_modes.map((s) => ({ value: s, label: t(`scope_mode.${s}`) })), { value: role.permissions[p.code] || '', placeholder: t('scope_mode.none') })))))),
    h('div.actions.sticky', h('button.btn.btn-primary', { type: 'submit' }, t('common.save'))));
    form.querySelectorAll('select').forEach((s) => { s.id = `perm-${s.name}`; });
    fill(holder, form);
  }
  draw();
}

function scopeLabel(r) {
  if (r.scope_type === 'all') return t('scope_type.all');
  const list = { company: 'companies', branch: 'branches', team: 'teams' }[r.scope_type];
  return `${t(`scope_type.${r.scope_type}`)}: ${nm(state.lookups[list]?.find((x) => x.id === r.scope_id)?.name) || r.scope_id}`;
}

async function usersTab(body, rerender) {
  const [users, roles] = await Promise.all([get('/api/admin/users'), can('roles.manage') ? get('/api/admin/roles') : Promise.resolve({ roles: [] })]);
  const roleName = (c) => nm(roles.roles.find((r) => r.code === c)?.name) || c;
  add(body, 
    h('div.actions', h('button.btn.btn-primary', { onclick: () => userDialog().then((ok) => ok && rerender()) }, '+ ', t('admin.new_user'))),
    table([
      { label: t('fields.username'), render: (u) => h('span', { dir: 'ltr' }, u.username) },
      { label: t('fields.full_name'), key: 'full_name' },
      { label: t('admin.roles'), render: (u) => h('div.chips', u.roles.map((r) => h('span.chip', `${roleName(r.role_code)} — ${scopeLabel(r)}`,
        h('button.chip-x', { 'aria-label': t('common.remove'), onclick: async (e) => { e.stopPropagation(); try { await del(`/api/admin/users/${u.id}/roles/${r.id}`); rerender(); } catch (er) { toastError(er); } } }, '×'))),
      h('button.btn.btn-sm', { onclick: (e) => { e.stopPropagation(); roleDialog(u, roles.roles).then((ok) => ok && rerender()); } }, '+')) },
      { label: t('fields.status'), render: (u) => badge('active', u.active ? 'yes' : 'no') },
    ], users, { onRow: (u) => userDialog(u).then((ok) => ok && rerender()) }));
}

function userDialog(u = {}) {
  const inp = (name, extra = {}) => h('input', { name, value: u[name] ?? '', ...extra });
  const teams = new Set(u.teams || []);
  const skills = Object.fromEntries((u.skills || []).map((s) => [s.skill_code, s.level]));
  return modal({
    title: u.id ? u.full_name : t('admin.new_user'), wide: true,
    body: h('div.form-grid',
      field(t('fields.username'), inp('username', { required: true, dir: 'ltr', autocomplete: 'off' })),
      field(t('fields.full_name'), inp('full_name', { required: true })),
      field(t('fields.email'), inp('email', { type: 'email', dir: 'ltr' })),
      field(t('fields.whatsapp'), inp('whatsapp', { dir: 'ltr', placeholder: '+9665XXXXXXXX', pattern: '\\+\\d{8,15}' })),
      field(t('fields.locale'), select('locale', [['ar', 'العربية'], ['en', 'English'], ['ur', 'اردو']].map(([v, l]) => ({ value: v, label: l })), { value: u.locale || 'ar' })),
      field(t('fields.home_branch_id'), select('home_branch_id', state.lookups.branches.map((b) => ({ value: b.id, label: nm(b.name) })), { value: u.home_branch_id, placeholder: t('common.none') })),
      field(t('fields.hourly_rate'), inp('hourly_rate', { type: 'number', min: 0, step: '0.01', dir: 'ltr' })),
      field(t('fields.password'), h('input', { name: 'password', type: 'password', minLength: 8, required: !u.id, autocomplete: 'new-password', dir: 'ltr' }), u.id ? t('admin.password_keep') : null),
      h('label.check', h('input', { type: 'checkbox', name: 'active', checked: u.active !== 0 }), t('admin.active')),
      h('fieldset.span-2', h('legend', t('admin.teams')), state.lookups.teams.map((x) => h('label.check', h('input', { type: 'checkbox', name: `team_${x.id}`, checked: teams.has(x.id) }), nm(x.name)))),
      h('fieldset.span-2', h('legend', t('admin.skills')), h('div.sub-grid', state.lookups.skills.map((s) => field(nm(s.name), select(`skill_${s.code}`, [1, 2, 3, 4, 5].map((n) => ({ value: n, label: String(n) })), { value: skills[s.code], placeholder: '—' })))))),
    actions: [{ label: t('common.save'), primary: true, onClick: async (form) => {
      const o = formObject(form);
      const body = {
        username: o.username, full_name: o.full_name, email: o.email, whatsapp: o.whatsapp, locale: o.locale,
        home_branch_id: o.home_branch_id || null, hourly_rate: o.hourly_rate || null, password: o.password || undefined,
        active: form.elements.active.checked, company_id: state.lookups.companies[0]?.id,
        teams: state.lookups.teams.filter((x) => form.elements[`team_${x.id}`].checked).map((x) => x.id),
        skills: state.lookups.skills.filter((s) => o[`skill_${s.code}`]).map((s) => ({ skill_code: s.code, level: Number(o[`skill_${s.code}`]) })),
      };
      if (u.id) await put(`/api/admin/users/${u.id}`, body); else await post('/api/admin/users', body);
      toast(t('common.saved'), 'success');
    } }],
  });
}

function roleDialog(u, roles) {
  const idSel = select('scope_id', [], {});
  const fill = (type) => {
    const list = { company: 'companies', branch: 'branches', team: 'teams' }[type];
    fill(idSel, ...(list ? state.lookups[list].map((x) => h('option', { value: x.id }, nm(x.name))) : []));
    idSel.disabled = !list; idSel.required = !!list;
  };
  const typeSel = select('scope_type', ['all', 'company', 'branch', 'team'].map((s) => ({ value: s, label: t(`scope_type.${s}`) })), { value: 'branch', onchange: (e) => fill(e.target.value) });
  fill('branch');
  return modal({
    title: `${t('admin.add_role')} — ${u.full_name}`,
    body: h('div.form-grid', field(t('admin.role'), select('role_code', roles.map((r) => ({ value: r.code, label: nm(r.name) })), { required: true })), field(t('admin.scope_type'), typeSel), field(t('admin.scope'), idSel)),
    actions: [{ label: t('common.add'), primary: true, onClick: async (form) => { await post(`/api/admin/users/${u.id}/roles`, formObject(form)); } }],
  });
}

async function sitesTab(body, rerender) {
  const branches = await get('/api/admin/branches');
  const winText = (list) => fmtList(list.map((w) => `${t(`weekday_short.${w.weekday}`)} ${w.start_time}–${w.end_time}`));
  add(body, h('p.muted', t('admin.sites_hint')), table([
    { label: t('fields.code'), render: (b) => h('span', { dir: 'ltr' }, b.code) },
    { label: t('fields.name'), render: (b) => nm(b.name) },
    { label: t('fields.type'), render: (b) => t(`branch_type.${b.type}`) },
    { label: t('admin.hours'), render: (b) => h('small', winText(b.hours) || t('admin.always_open')) },
    { label: t('admin.access_windows'), render: (b) => h('small', winText(b.access_windows) || '—') },
    { label: t('assets.source'), render: (b) => t(`source.${b.source}`) },
  ], branches, { onRow: (b) => windowsDialog(b).then((ok) => ok && rerender()) }));
}

function windowsDialog(b) {
  const editor = (list, name) => {
    const box = h('div.windows');
    const add = (w = { weekday: 0, start_time: '08:00', end_time: '17:00' }) => add(box, h('div.line',
      select(`${name}_wd`, [0, 1, 2, 3, 4, 5, 6].map((d) => ({ value: d, label: t(`weekday.${d}`) })), { value: w.weekday }),
      h('input', { type: 'time', name: `${name}_s`, value: w.start_time, required: true, dir: 'ltr' }),
      h('input', { type: 'time', name: `${name}_e`, value: w.end_time, required: true, dir: 'ltr' }),
      h('button.btn.btn-sm', { type: 'button', 'aria-label': t('common.remove'), onclick: (e) => e.target.closest('.line').remove() }, '×')));
    list.forEach(add);
    return h('div', box, h('button.btn.btn-sm', { type: 'button', onclick: () => add() }, '+ ', t('admin.add_window')));
  };
  const read = (fd, name) => fd.getAll(`${name}_wd`).map((wd, i) => ({ weekday: Number(wd), start_time: fd.getAll(`${name}_s`)[i], end_time: fd.getAll(`${name}_e`)[i] }));
  return modal({
    title: nm(b.name), wide: true,
    body: h('div', h('h4', t('admin.hours')), h('p.muted.small', t('admin.hours_hint')), editor(b.hours, 'h'),
      h('h4', t('admin.access_windows')), h('p.muted.small', t('admin.access_hint')), editor(b.access_windows, 'a')),
    actions: [{ label: t('common.save'), primary: true, onClick: async (form) => {
      const fd = new FormData(form);
      await put(`/api/admin/branches/${b.id}`, {
        company_id: b.company_id, code: b.code, name_ar: b.name_ar, name_en: b.name_en, name_ur: b.name_ur, type: b.type, city: b.city, lat: b.lat, lng: b.lng,
        hours: read(fd, 'h'), access_windows: read(fd, 'a'),
      });
      toast(t('common.saved'), 'success');
    } }],
  });
}
