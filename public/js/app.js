import { initI18n, t, getLocale, getCalendar, setCalendar } from './i18n.js';
import { get, patch, setToken, getToken } from './api.js';
import { h, $, clear, toast, loading, toastError, add, fill } from './dom.js';
import { state, can } from './state.js';
import { startOfflineSync, onQueueChange, flush } from './offline.js';

import { loginView } from './views/login.js';
import { dashboardView } from './views/dashboard.js';
import { requestsView, newRequestView, requestDetailView } from './views/requests.js';
import { workOrdersView, workOrderDetailView } from './views/workorders.js';
import { scheduleView } from './views/schedule.js';
import { techView, techTaskView } from './views/tech.js';
import { assetsView, assetDetailView } from './views/assets.js';
import { procurementView } from './views/procurement.js';
import { adminView } from './views/admin.js';
import { auditView } from './views/audit.js';
import { notificationsView } from './views/notifications.js';
import { profileView } from './views/profile.js';
import { teamView } from './views/team.js';

const ROUTES = [
  [/^\/login$/, loginView, { public: true }],
  [/^\/dashboard$/, dashboardView, { perm: 'dashboard.view' }],
  [/^\/requests$/, requestsView, { perm: 'request.view' }],
  [/^\/approvals$/, (el) => requestsView(el, { awaiting: true })],
  [/^\/requests\/new$/, newRequestView, { perm: 'request.create' }],
  [/^\/requests\/(\d+)$/, requestDetailView],
  [/^\/work-orders$/, workOrdersView, { perm: 'wo.view' }],
  [/^\/work-orders\/(\d+)$/, workOrderDetailView],
  [/^\/schedule$/, scheduleView, { perm: 'schedule.run' }],
  [/^\/team$/, teamView],
  [/^\/tech$/, techView, { perm: 'task.update' }],
  [/^\/tech\/(\d+)$/, techTaskView, { perm: 'task.update' }],
  [/^\/assets$/, assetsView, { perm: 'asset.view' }],
  [/^\/assets\/(\d+)$/, assetDetailView],
  [/^\/procurement$/, procurementView, { perm: 'supplier.view' }],
  [/^\/admin$/, adminView],
  [/^\/audit$/, auditView, { perm: 'audit.view' }],
  [/^\/notifications$/, notificationsView],
  [/^\/profile$/, profileView],
];

function navItems() {
  const approvals = ['request.approve_team', 'request.approve_finance', 'request.approve_pm'].some(can);
  return [
    state.me.is_technician && can('task.update') && ['#/tech', 'nav.my_tasks', '🧰'],
    can('dashboard.view') && ['#/dashboard', 'nav.dashboard', '📊'],
    (can('wo.assign') || can('attendance.view')) && !state.me.is_technician && ['#/team', 'nav.team_board', '👥'],
    can('request.view') && ['#/requests', 'nav.requests', '📝'],
    approvals && ['#/approvals', 'nav.approvals', '✅'],
    can('wo.view') && !state.me.is_technician && ['#/work-orders', 'nav.work_orders', '🛠️'],
    can('schedule.run') && ['#/schedule', 'nav.schedule', '🗓️'],
    can('asset.view') && ['#/assets', 'nav.assets', '🏷️'],
    can('supplier.view') && ['#/procurement', 'nav.procurement', '📦'],
    ['settings.manage', 'roles.manage', 'users.manage', 'masterdata.manage'].some(can) && ['#/admin', 'nav.admin', '⚙️'],
    can('audit.view') && ['#/audit', 'nav.audit', '🧾'],
    ['#/profile', 'nav.profile', '👤'],
  ].filter(Boolean);
}

function homeRoute() {
  if (state.me.is_technician && can('task.update')) return '#/tech';
  if (can('dashboard.view')) return '#/dashboard';
  if (can('request.view')) return '#/requests';
  return '#/notifications';
}

let unread; // undefined until the first fetch, so existing notifications do not alert
async function refreshNotifications() {
  if (!state.me) return;
  const before = unread;
  try { unread = (await get('/api/notifications')).unread; } catch { return; }
  if (before !== undefined && unread > before) alertNew(unread - before);
  const b = $('#bell-count');
  if (b) { b.textContent = unread ? String(unread) : ''; b.hidden = !unread; }
}

/** New notifications arrived (e.g. a job assigned to a technician): vibrate, system notification, refresh the task list. */
function alertNew(n) {
  try { navigator.vibrate?.([200, 100, 200]); } catch { /* not supported */ }
  if ('Notification' in window && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
    try { new Notification(t('app.title'), { body: t('notif.new_count', { n }), icon: '/brand/icon-192.png', tag: 'mm-new' }); } catch { /* ignore */ }
  }
  toast(t('notif.new_count', { n }), 'info');
  if (location.hash.startsWith('#/tech')) render();
}
export function askNotificationPermission() {
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
}

function shell() {
  const app = $('#app');
  clear(app);
  const nav = h('nav.sidebar', { 'aria-label': t('nav.main') },
    navItems().map(([href, key, icon]) => h('a.nav-link', { href, dataset: { route: href } }, h('span.nav-icon', { 'aria-hidden': 'true' }, icon), h('span', t(key)))));
  const langSel = h('select.lang', { 'aria-label': t('common.language'), onchange: async (e) => {
    try { await patch('/api/me', { locale: e.target.value }); } catch { /* offline: still switch locally */ }
    await initI18n(e.target.value, getCalendar()); state.me.locale = e.target.value; shell(); render();
  } }, [['ar', 'العربية'], ['en', 'English'], ['ur', 'اردو']].map(([v, l]) => h('option', { value: v, selected: v === getLocale() }, l)));
  const calSel = h('select.lang', { 'aria-label': t('common.calendar'), onchange: async (e) => {
    setCalendar(e.target.value);
    try { await patch('/api/me', { calendar: e.target.value }); } catch { /* ignore */ }
    shell(); render();
  } }, ['both', 'gregory', 'islamic-umalqura'].map((v) => h('option', { value: v, selected: v === getCalendar() }, t(`calendar.${v}`))));
  const header = h('header.topbar',
    h('button.icon-btn.menu-btn', { 'aria-label': t('nav.menu'), onclick: () => document.body.classList.toggle('nav-open') }, '☰'),
    h('a.brand', { href: homeRoute() }, h('img.brand-logo', { src: '/brand/mark.svg', alt: t('app.company') }), h('span.brand-text', t('app.title'))),
    h('div.topbar-actions',
      h('span.net-status', { id: 'net' }),
      langSel, calSel,
      h('a.icon-btn.bell', { href: '#/notifications', 'aria-label': t('nav.notifications') }, '🔔', h('span.count', { id: 'bell-count', hidden: true })),
      h('a.user-chip', { href: '#/profile' }, state.me.full_name)));
  const main = h('main', { id: 'view', tabIndex: -1 });
  add(app, header, h('div.layout', nav, main), h('div.scrim', { onclick: () => document.body.classList.remove('nav-open') }));
  updateNet();
  refreshNotifications();
}

let pending = 0;
function updateNet() {
  const el = $('#net');
  if (!el) return;
  const online = navigator.onLine;
  el.className = `net-status ${online ? (pending ? 'syncing' : 'online') : 'offline'}`;
  el.textContent = !online ? t('offline.offline', { n: pending }) : pending ? t('offline.pending', { n: pending }) : '';
  el.title = el.textContent;
}

async function render() {
  const hash = location.hash.replace(/^#/, '') || '/';
  if (!getToken()) {
    if (hash !== '/login') { location.hash = '#/login'; return; }
    const app = $('#app'); clear(app);
    return loginView(app, { onLogin: boot });
  }
  if (!state.me) return boot();
  if (hash === '/' || hash === '/login') { location.hash = homeRoute(); return; }
  if (!$('#view')) shell();
  const view = $('#view');
  document.body.classList.remove('nav-open');
  for (const a of document.querySelectorAll('.nav-link')) a.classList.toggle('active', `#${hash}`.startsWith(a.dataset.route));
  const route = ROUTES.find(([re]) => re.test(hash));
  clear(view);
  if (!route) { add(view, h('p.empty', t('errors.not_found'))); return; }
  const [re, fn, opts = {}] = route;
  if (opts.perm && !can(opts.perm)) { add(view, h('p.empty', t('errors.forbidden'))); return; }
  add(view, loading());
  try {
    const m = hash.match(re);
    const content = h('div.view');
    await fn(content, { params: m.slice(1), rerender: render });
    add(clear(view), content);
    view.focus({ preventScroll: true });
  } catch (e) {
    add(clear(view), h('p.empty.error', e.code ? t(e.code) : t('errors.internal')));
    if (!e.code) console.error(e);
  }
}

async function boot() {
  try {
    const cachedMe = localStorage.getItem('mm.me');
    try {
      state.me = await get('/api/me', { timeout: 10000 });
      state.lookups = await get('/api/lookups');
      state.settings = await get('/api/settings/public');
      localStorage.setItem('mm.me', JSON.stringify({ me: state.me, lookups: state.lookups, settings: state.settings }));
    } catch (e) {
      if (!cachedMe || !(e.code === 'errors.network' || e.code === 'errors.timeout')) throw e;
      Object.assign(state, JSON.parse(cachedMe)); // offline start (technicians in the field)
      toast(t('offline.started_offline'), 'warn');
    }
    await initI18n(state.me.locale, state.me.calendar);
    clear($('#app'));
    shell();
    render();
  } catch (e) {
    setToken(null);
    location.hash = '#/login';
    render();
  }
}

export function logout() {
  setToken(null);
  state.me = null;
  localStorage.removeItem('mm.me');
  for (const k of Object.keys(localStorage)) if (k.startsWith('mm.cache.')) localStorage.removeItem(k);
  location.hash = '#/login';
  clear($('#app'));
  render();
}

window.addEventListener('hashchange', render);
window.addEventListener('online', updateNet);
window.addEventListener('offline', updateNet);
window.addEventListener('mm:unauthorized', () => { state.me = null; location.hash = '#/login'; render(); });
onQueueChange(({ pending: n, rejected }) => {
  pending = n; updateNet();
  for (const r of rejected || []) toast(`${t('offline.rejected')}: ${t(r.error || 'errors.internal')}`, 'error');
});
setInterval(refreshNotifications, 30000);

if ('serviceWorker' in navigator) {
  // When a new version of the app is installed, reload once so the user sees it straight away.
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded) { reloaded = true; location.reload(); }
  });
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((r) => r.update()).catch(() => {});
}

(async () => {
  await initI18n(localStorage.getItem('mm.locale') || 'ar', localStorage.getItem('mm.calendar') || 'both');
  startOfflineSync();
  render();
})();

export { render, flush, refreshNotifications };
