import { t, nm } from '../i18n.js';
import { patch, post, get } from '../api.js';
import { h, card, kv, toast, toastError, add, fill } from '../dom.js';
import { state } from '../state.js';
import { logout } from '../app.js';
import { pendingCount, flush } from '../offline.js';

export async function profileView(el) {
  const me = state.me;
  const pending = await pendingCount();
  const roleLine = (r) => `${t(`role.${r.role_code}`)} — ${t(`scope_type.${r.scope_type}`)}${r.scope_id ? ` #${r.scope_id}` : ''}`;
  const toggle = (key, label) => h('label.check', h('input', { type: 'checkbox', checked: me[key] !== 0 && me[key] !== false, onchange: async (e) => {
    try { await patch('/api/me', { [key]: e.target.checked }); toast(t('common.saved'), 'success'); } catch (er) { toastError(er); }
  } }), label);
  add(el, 
    h('div.page-head', h('h1', me.full_name)),
    card(t('profile.account'), kv([
      [t('fields.username'), h('span', { dir: 'ltr' }, me.username)],
      [t('fields.email'), me.email || '—'],
      [t('fields.whatsapp'), h('span', { dir: 'ltr' }, me.whatsapp || '—')],
      [t('admin.roles'), h('ul', me.roles.map((r) => h('li', roleLine(r))))],
    ])),
    card(t('profile.notifications'), toggle('notify_email', t('profile.notify_email')), toggle('notify_whatsapp', t('profile.notify_whatsapp'))),
    card(t('profile.offline'), h('p', t('offline.pending', { n: pending }) || t('offline.none')),
      h('button.btn', { onclick: async () => { await flush(); toast(t('offline.synced'), 'success'); } }, t('offline.sync_now'))),
    h('div.actions',
      h('button.btn', { onclick: async () => { try { await post('/api/auth/logout-all'); } catch { /* ignore */ } logout(); } }, t('profile.logout_all')),
      h('button.btn.btn-danger', { onclick: logout }, t('profile.logout'))));
}
