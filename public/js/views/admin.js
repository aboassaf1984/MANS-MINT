import { t, nm, fmtList, has } from '../i18n.js';
import { get, put, post, del } from '../api.js';
import { h, card, table, field, select, modal, confirmDialog, toast, toastError, formObject, badge, add, fill } from '../dom.js';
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
    can('masterdata.manage') && ['teams', 'admin.teams'],
  ].filter(Boolean);
  if (!tabs.length) { add(el, h('p.empty', t('errors.forbidden'))); return; }
  let current = sessionStorage.getItem('mm.admin.tab');
  if (!tabs.some(([k]) => k === current)) current = tabs[0][0];
  const body = h('div');
  add(el, h('div.page-head', h('h1', t('nav.admin'))),
    h('div.tabs', { role: 'tablist' }, tabs.map(([k, label]) => h('button.tab', { role: 'tab', 'aria-selected': String(k === current), onclick: () => { sessionStorage.setItem('mm.admin.tab', k); rerender(); } }, t(label)))),
    body);
  if (current === 'settings') await settingsTab(body);
  if (current === 'roles') await rolesTab(body, rerender);
  if (current === 'users') await usersTab(body, rerender);
  if (current === 'sites') await sitesTab(body, rerender);
  if (current === 'teams') await teamsTab(body, rerender);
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

async function rolesTab(body, rerender) {
  const data = await get('/api/admin/roles');
  let roleCode = sessionStorage.getItem('mm.admin.role');
  if (!data.roles.some((r) => r.code === roleCode)) roleCode = data.roles[0].code;
  const holder = h('div');
  const roleSel = select('role', data.roles.map((r) => ({ value: r.code, label: nm(r.name) + (r.system ? '' : ` (${t('admin.custom_role')})`) })), { value: roleCode, onchange: (e) => { roleCode = e.target.value; sessionStorage.setItem('mm.admin.role', roleCode); draw(); } });
  const reopen = (code) => { if (code) sessionStorage.setItem('mm.admin.role', code); rerender(); };
  add(body,
    h('div.actions', h('button.btn.btn-primary', { onclick: () => newRoleDialog(data.roles).then((r) => r && reopen(r.code)) }, '+ ', t('admin.new_role'))),
    h('p.muted', t('admin.roles_hint')),
    h('ul.mode-help', ['all', 'scope', 'own', 'assigned'].map((m) => h('li', h('b', t(`scope_mode.${m}`)), ' — ', t(`scope_mode_help.${m}`)))),
    field(t('admin.role'), roleSel), holder);
  function draw() {
    const role = data.roles.find((r) => r.code === roleCode);
    const modules = [...new Set(data.permissions.map((p) => p.module))];
    const label = (p, m) => (p.modes.length === 1 && m === 'all' ? t('scope_mode.allowed') : t(`scope_mode.${m}`));
    const head = h('div.card.role-head',
      h('div', h('h3', nm(role.name)), h('p.muted.small', role.system ? t('admin.builtin_role') : t('admin.custom_role_hint')),
        h('p.small', h('b', t('admin.role_users', { n: role.users.length })), ' ', role.users.length ? fmtList(role.users.map((u) => u.full_name)) : t('admin.role_no_users'))),
      h('div.actions.start',
        h('button.btn.btn-sm', { type: 'button', onclick: () => renameRoleDialog(role).then((ok) => ok && reopen(role.code)) }, '✎ ', t('admin.rename_role')),
        role.system ? null : h('button.btn.btn-sm.btn-danger', { type: 'button', onclick: async () => {
          if (role.users.length) { toast(t('errors.role_in_use'), 'error'); return; }
          if (!(await confirmDialog(t('admin.delete_role'), t('admin.delete_role_confirm', { name: nm(role.name) }), { danger: true }))) return;
          try { await del(`/api/admin/roles/${role.code}`); sessionStorage.removeItem('mm.admin.role'); toast(t('common.saved'), 'success'); rerender(); } catch (er) { toastError(er); }
        } }, '🗑 ', t('admin.delete_role'))));
    const form = h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const map = {};
      for (const p of data.permissions) { const v = form.elements[p.code].value; if (v) map[p.code] = v; }
      try { const updated = await put(`/api/admin/roles/${roleCode}/permissions`, { permissions: map }); role.permissions = updated.permissions; toast(t('admin.permissions_saved'), 'success'); } catch (er) { toastError(er); }
    } },
    modules.map((m) => card(t(`perm_module.${m}`), h('div.perm-grid', data.permissions.filter((p) => p.module === m).map((p) => {
      const current = role.permissions[p.code];
      const sel = select(p.code, p.modes.map((mo) => ({ value: mo, label: label(p, mo) })), { value: p.modes.includes(current) ? current : '', placeholder: t('scope_mode.none') });
      sel.id = `perm-${p.code}`;
      return h('div.perm-row', h('label', { for: sel.id }, t(`perm.${p.code}`)), sel);
    })))),
    h('div.actions.sticky', h('button.btn.btn-primary', { type: 'submit' }, t('admin.save_permissions'))));
    fill(holder, head, form);
  }
  draw();
}

function newRoleDialog(roles) {
  return modal({
    title: t('admin.new_role'),
    body: h('div.form-grid',
      field(t('fields.name_ar'), h('input', { name: 'name_ar', required: true, placeholder: t('admin.role_example') })),
      field(t('fields.name_en'), h('input', { name: 'name_en', dir: 'ltr' }), t('admin.optional_copy')),
      field(t('fields.name_ur'), h('input', { name: 'name_ur' })),
      field(t('admin.copy_from'), select('copy_from', roles.map((r) => ({ value: r.code, label: nm(r.name) })), { placeholder: t('admin.start_empty') }), t('admin.copy_from_hint'))),
    actions: [{ label: t('common.add'), primary: true, onClick: async (form) => {
      const o = formObject(form);
      return post('/api/admin/roles', { name_ar: o.name_ar, name_en: o.name_en, name_ur: o.name_ur, copy_from: o.copy_from || undefined });
    } }],
  });
}

function renameRoleDialog(role) {
  const inp = (name, extra = {}) => h('input', { name, value: role[name] ?? '', ...extra });
  return modal({
    title: t('admin.rename_role'),
    body: h('div.form-grid',
      field(t('fields.name_ar'), inp('name_ar', { required: true })),
      field(t('fields.name_en'), inp('name_en', { dir: 'ltr' })),
      field(t('fields.name_ur'), inp('name_ur'))),
    actions: [{ label: t('common.save'), primary: true, onClick: async (form) => { await put(`/api/admin/roles/${role.code}`, formObject(form)); } }],
  });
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
    h('div.actions', h('button.btn.btn-primary', { onclick: () => userDialog({}, roles.roles).then((ok) => ok && rerender()) }, '+ ', t('admin.new_user'))),
    table([
      { label: t('fields.username'), render: (u) => h('span', { dir: 'ltr' }, u.username) },
      { label: t('fields.full_name'), key: 'full_name' },
      { label: t('admin.roles'), render: (u) => h('div.chips', u.roles.map((r) => h('span.chip', `${roleName(r.role_code)} — ${scopeLabel(r)}`,
        h('button.chip-x', { 'aria-label': t('common.remove'), onclick: async (e) => {
        e.stopPropagation();
        if (!(await confirmDialog(t('admin.remove_role'), t('admin.remove_role_confirm', { role: roleName(r.role_code), name: u.full_name }), { danger: true }))) return;
        try { await del(`/api/admin/users/${u.id}/roles/${r.id}`); rerender(); } catch (er) { toastError(er); }
      } }, '×'))),
      h('button.btn.btn-sm', { onclick: (e) => { e.stopPropagation(); roleDialog(u, roles.roles).then((ok) => ok && rerender()); } }, '+')) },
      { label: t('fields.status'), render: (u) => badge('active', u.active ? 'yes' : 'no') },
    ], users, { onRow: (u) => userDialog(u).then((ok) => ok && rerender()) }));
}

function userDialog(u = {}, roles = []) {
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
      u.id || !roles.length ? null : h('fieldset.span-2', h('legend', t('admin.role')), h('div.form-grid', ...rolePicker(roles, { optional: true }))),
      h('fieldset.span-2', h('legend', t('admin.teams')), state.lookups.teams.map((x) => h('label.check', h('input', { type: 'checkbox', name: `team_${x.id}`, checked: teams.has(x.id) }), nm(x.name)))),
      h('fieldset.span-2', h('legend', t('admin.shifts')), h('p.muted.small', t('admin.shifts_hint')),
        weekEditor(u.shifts || [], 'sh', { presets: [[t('admin.preset_day_shift'), SUN_THU, '07:30', '16:30'], [t('admin.preset_night_shift'), [6, 0, 1, 2, 3, 4], '22:00', '07:00']] })),
      h('fieldset.span-2', h('legend', t('admin.skills')), h('div.sub-grid', state.lookups.skills.map((s) => field(nm(s.name), select(`skill_${s.code}`, [1, 2, 3, 4, 5].map((n) => ({ value: n, label: String(n) })), { value: skills[s.code], placeholder: '—' })))))),
    actions: [{ label: t('common.save'), primary: true, onClick: async (form) => {
      const o = formObject(form);
      const body = {
        username: o.username, full_name: o.full_name, email: o.email, whatsapp: o.whatsapp, locale: o.locale,
        home_branch_id: o.home_branch_id || null, hourly_rate: o.hourly_rate || null, password: o.password || undefined,
        active: form.elements.active.checked, company_id: state.lookups.companies[0]?.id,
        teams: state.lookups.teams.filter((x) => form.elements[`team_${x.id}`].checked).map((x) => x.id),
        skills: state.lookups.skills.filter((s) => o[`skill_${s.code}`]).map((s) => ({ skill_code: s.code, level: Number(o[`skill_${s.code}`]) })),
        shifts: readWeek(new FormData(form), 'sh'),
      };
      if (u.id) await put(`/api/admin/users/${u.id}`, body);
      else {
        const { id: newId } = await post('/api/admin/users', body);
        if (o.role_code) await post(`/api/admin/users/${newId}/roles`, { role_code: o.role_code, scope_type: o.scope_type, scope_id: o.scope_id });
      }
      toast(t('common.saved'), 'success');
    } }],
  });
}

// Role + scope fields. The scope follows the role: a requester works for a site, a team leader for a team, others for all.
const ROLE_SCOPE = { requester: 'branch', team_leader: 'team', executive: 'company' };
function rolePicker(roles, { optional = false } = {}) {
  const idSel = select('scope_id', [], {});
  const fillScope = (type) => {
    const list = { company: 'companies', branch: 'branches', team: 'teams' }[type];
    fill(idSel, ...(list ? (state.lookups[list] || []).map((x) => h('option', { value: x.id }, nm(x.name))) : []));
    idSel.disabled = !list; idSel.required = !!list;
  };
  const typeSel = select('scope_type', ['all', 'company', 'branch', 'team'].map((s) => ({ value: s, label: t(`scope_type.${s}`) })), { value: 'all', onchange: (e) => fillScope(e.target.value) });
  const roleSel = select('role_code', roles.map((r) => ({ value: r.code, label: nm(r.name) })), {
    required: !optional, placeholder: optional ? t('common.none') : undefined,
    onchange: (e) => { typeSel.value = ROLE_SCOPE[e.target.value] || 'all'; fillScope(typeSel.value); },
  });
  fillScope('all');
  return [field(t('admin.role'), roleSel), field(t('admin.scope_type'), typeSel), field(t('admin.scope'), idSel)];
}

function roleDialog(u, roles) {
  return modal({
    title: `${t('admin.add_role')} — ${u.full_name}`,
    body: h('div.form-grid', ...rolePicker(roles)),
    actions: [{ label: t('common.add'), primary: true, onClick: async (form) => { await post(`/api/admin/users/${u.id}/roles`, formObject(form)); } }],
  });
}

// Reload the shared lists (sites, teams…) after a change, so other screens see it at once.
async function refreshLookups() {
  try {
    state.lookups = await get('/api/lookups');
    const cached = JSON.parse(localStorage.getItem('mm.me') || '{}');
    localStorage.setItem('mm.me', JSON.stringify({ ...cached, lookups: state.lookups }));
  } catch { /* keep the old lists */ }
}

// Editor for weekly time windows (site hours, access windows, technician shifts).
function weekEditor(list, name, { presets = [] } = {}) {
  const box = h('div.windows');
  const addLine = (w = { weekday: 0, start_time: '08:00', end_time: '17:00' }) => add(box, h('div.line',
    select(`${name}_wd`, [0, 1, 2, 3, 4, 5, 6].map((d) => ({ value: d, label: t(`weekday.${d}`) })), { value: w.weekday }),
    h('input', { type: 'time', name: `${name}_s`, value: w.start_time, required: true, dir: 'ltr', 'aria-label': t('admin.from') }),
    h('input', { type: 'time', name: `${name}_e`, value: w.end_time, required: true, dir: 'ltr', 'aria-label': t('admin.to') }),
    h('button.btn.btn-sm', { type: 'button', 'aria-label': t('common.remove'), onclick: (e) => e.target.closest('.line').remove() }, '×')));
  list.forEach((w) => addLine(w));
  const preset = ([label, days, s, e]) => h('button.btn.btn-sm', { type: 'button', onclick: () => { fill(box); days.forEach((d) => addLine({ weekday: d, start_time: s, end_time: e })); } }, label);
  return h('div', box, h('div.actions.start', h('button.btn.btn-sm', { type: 'button', onclick: () => addLine() }, '+ ', t('admin.add_window')), presets.map(preset)));
}
const readWeek = (fd, name) => fd.getAll(`${name}_wd`).map((wd, i) => ({ weekday: Number(wd), start_time: fd.getAll(`${name}_s`)[i], end_time: fd.getAll(`${name}_e`)[i] }));
const SUN_THU = [0, 1, 2, 3, 4];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

// ───────────── Sites ─────────────

async function sitesTab(body, rerender) {
  const branches = await get('/api/admin/branches');
  const winText = (list) => fmtList(list.map((w) => `${t(`weekday_short.${w.weekday}`)} ${w.start_time}–${w.end_time}`));
  add(body,
    h('div.actions', h('button.btn.btn-primary', { onclick: () => branchDialog().then((ok) => ok && refreshLookups().then(rerender)) }, '+ ', t('admin.new_site'))),
    h('p.muted', t('admin.sites_hint')),
    branches.length ? table([
      { label: t('fields.code'), render: (b) => h('span', { dir: 'ltr' }, b.code) },
      { label: t('fields.name'), render: (b) => nm(b.name) },
      { label: t('fields.type'), render: (b) => t(`branch_type.${b.type}`) },
      { label: t('admin.areas'), render: (b) => h('small', fmtList(b.locations.map((l) => nm(l.name))) || '—') },
      { label: t('admin.hours'), render: (b) => h('small', winText(b.hours) || t('admin.always_open')) },
      { label: t('admin.access_windows'), render: (b) => h('small', winText(b.access_windows) || '—') },
      { label: t('fields.status'), render: (b) => badge('active', b.active ? 'yes' : 'no') },
    ], branches, { onRow: (b) => branchDialog(b).then((ok) => ok && refreshLookups().then(rerender)) }) : h('p.empty', t('admin.no_sites')));
}

function branchDialog(b = { hours: [], access_windows: [], locations: [], active: 1, type: 'shop', city: 'Jeddah' }) {
  const inp = (name, extra = {}) => h('input', { name, value: b[name] ?? '', ...extra });
  const lat = inp('lat', { type: 'number', step: 'any', dir: 'ltr' });
  const lng = inp('lng', { type: 'number', step: 'any', dir: 'ltr' });
  const here = h('button.btn.btn-sm', { type: 'button', onclick: () => navigator.geolocation?.getCurrentPosition(
    (p) => { lat.value = p.coords.latitude.toFixed(6); lng.value = p.coords.longitude.toFixed(6); },
    () => toast(t('admin.location_failed'), 'error'), { enableHighAccuracy: true, timeout: 15000 }) }, '📍 ', t('admin.use_my_location'));
  const areas = h('div');
  const editArea = (l) => locationDialog(b, l).then(async (ok) => {
    if (!ok) return;
    b.locations = (await get('/api/admin/branches')).find((x) => x.id === b.id)?.locations || b.locations;
    drawAreas();
  });
  const drawAreas = () => fill(areas, ...(b.id ? [
    h('h4', t('admin.areas')), h('p.muted.small', t('admin.areas_hint')),
    b.locations.length ? h('div.chips', b.locations.map((l) => h('button.chip', { type: 'button', onclick: () => editArea(l) }, nm(l.name)))) : h('p.muted.small', '—'),
    h('button.btn.btn-sm', { type: 'button', onclick: () => editArea() }, '+ ', t('admin.add_area'))]
    : [h('p.muted.small', t('admin.areas_after_save'))]));
  drawAreas();
  return modal({
    title: b.id ? nm(b.name) : t('admin.new_site'), wide: true,
    body: h('div',
      h('div.form-grid',
        field(t('fields.name_ar'), inp('name_ar', { required: true })),
        field(t('fields.name_en'), inp('name_en', { dir: 'ltr' }), t('admin.optional_copy')),
        field(t('fields.name_ur'), inp('name_ur')),
        field(t('fields.code'), inp('code', { required: true, dir: 'ltr', placeholder: 'JED-01' }), t('admin.code_hint')),
        field(t('fields.type'), select('type', state.lookups.branch_types.map((x) => ({ value: x, label: t(`branch_type.${x}`) })), { value: b.type })),
        field(t('fields.city'), inp('city')),
        field(t('fields.lat'), lat), field(t('fields.lng'), lng),
        h('div.field', h('label', ' '), here),
        h('label.check', h('input', { type: 'checkbox', name: 'active', checked: b.active !== 0 }), t('admin.active'))),
      h('h4', t('admin.hours')), h('p.muted.small', t('admin.hours_hint')),
      weekEditor(b.hours, 'h', { presets: [[t('admin.preset_sun_thu'), SUN_THU, '08:00', '17:00'], [t('admin.preset_every_day'), ALL_DAYS, '10:00', '23:00']] }),
      h('h4', t('admin.access_windows')), h('p.muted.small', t('admin.access_hint')),
      weekEditor(b.access_windows, 'a', { presets: [[t('admin.preset_mall_nights'), ALL_DAYS, '00:30', '07:30']] }),
      areas),
    actions: [{ label: t('common.save'), primary: true, onClick: async (form) => {
      const fd = new FormData(form); const o = formObject(form);
      await (b.id ? put : post)(b.id ? `/api/admin/branches/${b.id}` : '/api/admin/branches', {
        company_id: b.company_id || state.lookups.companies[0]?.id, code: o.code, name_ar: o.name_ar, name_en: o.name_en || o.name_ar, name_ur: o.name_ur,
        type: o.type, city: o.city, lat: o.lat === '' ? null : Number(o.lat), lng: o.lng === '' ? null : Number(o.lng), active: form.elements.active.checked,
        hours: readWeek(fd, 'h'), access_windows: readWeek(fd, 'a'),
      });
      toast(t('common.saved'), 'success');
    } }],
  });
}

function locationDialog(b, l = { kind: 'area' }) {
  const inp = (name, extra = {}) => h('input', { name, value: l[name] ?? '', ...extra });
  return modal({
    title: l.id ? nm(l.name) : `${t('admin.add_area')} — ${nm(b.name)}`,
    body: h('div.form-grid',
      field(t('fields.name_ar'), inp('name_ar', { required: true, placeholder: t('admin.area_example') })),
      field(t('fields.name_en'), inp('name_en', { dir: 'ltr' }), t('admin.optional_copy')),
      field(t('fields.code'), inp('code', { required: true, dir: 'ltr', placeholder: 'F1' })),
      field(t('fields.type'), select('kind', ['area', 'floor', 'room', 'zone'].map((k) => ({ value: k, label: t(`location_kind.${k}`) })), { value: l.kind }))),
    actions: [{ label: t('common.save'), primary: true, onClick: async (form) => {
      const o = formObject(form);
      const bodyOut = { branch_id: b.id, code: o.code, name_ar: o.name_ar, name_en: o.name_en || o.name_ar, kind: o.kind };
      if (l.id) await put(`/api/admin/locations/${l.id}`, bodyOut); else await post('/api/admin/locations', bodyOut);
      toast(t('admin.area_saved'), 'success');
    } }],
  });
}

// ───────────── Teams ─────────────

async function teamsTab(body, rerender) {
  const teams = await get('/api/admin/teams');
  const catName = (c) => nm(state.lookups.categories.find((x) => x.code === c)?.name) || c;
  add(body,
    h('div.actions', h('button.btn.btn-primary', { onclick: () => teamDialog().then((ok) => ok && refreshLookups().then(rerender)) }, '+ ', t('admin.new_team'))),
    h('p.muted', t('admin.teams_hint')),
    teams.length ? table([
      { label: t('fields.code'), render: (x) => h('span', { dir: 'ltr' }, x.code) },
      { label: t('fields.name'), render: (x) => nm(x.name) },
      { label: t('admin.team_leader'), render: (x) => fmtList(x.leaders.map((u) => u.full_name)) || h('small.muted', t('admin.no_leader')) },
      { label: t('admin.members'), render: (x) => x.members.length ? h('small', fmtList(x.members.map((u) => u.full_name))) : h('small.muted', '—') },
      { label: t('admin.covers_sites'), render: (x) => String(x.branch_ids.length) },
      { label: t('admin.covers_work'), render: (x) => h('small', x.categories ? fmtList(x.categories.map(catName)) : t('admin.all_work')) },
      { label: t('fields.status'), render: (x) => badge('active', x.active ? 'yes' : 'no') },
    ], teams, { onRow: (x) => teamDialog(x).then((ok) => ok && refreshLookups().then(rerender)) }) : h('p.empty', t('admin.no_teams')));
}

async function teamDialog(x = { branch_ids: null, categories: null, active: 1 }) {
  const branches = (await get('/api/admin/branches')).filter((b) => b.active);
  const covered = new Set(x.branch_ids ?? branches.map((b) => b.id)); // new team: every site by default
  const cats = new Set(x.categories || []);
  const inp = (name, extra = {}) => h('input', { name, value: x[name] ?? '', ...extra });
  const siteBoxes = branches.map((b) => h('label.check', h('input', { type: 'checkbox', name: `b_${b.id}`, checked: covered.has(b.id) }), nm(b.name)));
  const allBtn = h('button.btn.btn-sm', { type: 'button', onclick: () => siteBoxes.forEach((l) => { l.querySelector('input').checked = true; }) }, t('admin.select_all'));
  const catList = h('div.check-row', state.lookups.categories.map((c) => h('label.check', h('input', { type: 'checkbox', name: `c_${c.code}`, checked: cats.has(c.code) }), nm(c.name))));
  const allWork = h('input', { type: 'checkbox', name: 'all_work', checked: !x.categories, onchange: (e) => { catList.hidden = e.target.checked; } });
  catList.hidden = !x.categories;
  return modal({
    title: x.id ? nm(x.name) : t('admin.new_team'), wide: true,
    body: h('div',
      h('div.form-grid',
        field(t('fields.name_ar'), inp('name_ar', { required: true, placeholder: t('admin.team_example') })),
        field(t('fields.name_en'), inp('name_en', { dir: 'ltr' }), t('admin.optional_copy')),
        field(t('fields.name_ur'), inp('name_ur')),
        field(t('fields.code'), inp('code', { required: true, dir: 'ltr', placeholder: 'TM-HVAC' })),
        field(t('admin.base_site'), select('base_branch_id', branches.map((b) => ({ value: b.id, label: nm(b.name) })), { value: x.base_branch_id, placeholder: t('common.none') }), t('admin.base_site_hint')),
        h('label.check', h('input', { type: 'checkbox', name: 'active', checked: x.active !== 0 }), t('admin.active'))),
      h('fieldset', h('legend', t('admin.covers_sites')), branches.length ? h('div', h('div.check-row', siteBoxes), allBtn) : h('p.muted.small', t('admin.no_sites'))),
      h('fieldset', h('legend', t('admin.covers_work')), h('label.check', allWork, t('admin.all_work')), catList),
      h('p.muted.small', t('admin.team_members_hint'))),
    actions: [{ label: t('common.save'), primary: true, onClick: async (form) => {
      const o = formObject(form);
      const chosenCats = form.elements.all_work.checked ? null : state.lookups.categories.filter((c) => form.elements[`c_${c.code}`].checked).map((c) => c.code);
      if (chosenCats && !chosenCats.length) { toast(t('admin.pick_work'), 'error'); return false; }
      await (x.id ? put : post)(x.id ? `/api/admin/teams/${x.id}` : '/api/admin/teams', {
        code: o.code, name_ar: o.name_ar, name_en: o.name_en || o.name_ar, name_ur: o.name_ur, base_branch_id: o.base_branch_id || null,
        active: form.elements.active.checked,
        branch_ids: branches.filter((b) => form.elements[`b_${b.id}`].checked).map((b) => b.id),
        categories: chosenCats,
      });
      toast(t('common.saved'), 'success');
    } }],
  });
}
