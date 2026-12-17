import { t, nm } from '../i18n.js';
import { patch, post, get, setToken } from '../api.js';
import { h, card, kv, field, toast, toastError, add, fill } from '../dom.js';
import { state } from '../state.js';
import { logout } from '../app.js';
import { pendingCount, flush } from '../offline.js';

export async function profileView(el) {
  const me = state.me;
  const pending = await pendingCount();
  const roleLine = (r) => `${nm(r.role_name) || r.role_code} — ${t(`scope_type.${r.scope_type}`)}${r.scope_name ? `: ${nm(r.scope_name)}` : ''}`;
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
    passwordCard(),
    card(t('profile.notifications'), toggle('notify_email', t('profile.notify_email')), toggle('notify_whatsapp', t('profile.notify_whatsapp'))),
    card(t('profile.offline'), h('p', t('offline.pending', { n: pending }) || t('offline.none')),
      h('button.btn', { onclick: async () => { await flush(); toast(t('offline.synced'), 'success'); } }, t('offline.sync_now'))),
    h('div.actions',
      h('button.btn', { onclick: async () => { try { await post('/api/auth/logout-all'); } catch { /* ignore */ } logout(); } }, t('profile.logout_all')),
      h('button.btn.btn-danger', { onclick: logout }, t('profile.logout'))));
}

function passwordCard() {
  const pw = (name, auto) => h('input', { type: 'password', name, required: true, minLength: name === 'current_password' ? 1 : 8, autocomplete: auto, dir: 'ltr' });
  const form = h('form.form-grid', {
    onsubmit: async (e) => {
      e.preventDefault();
      const f = e.target.elements;
      if (f.new_password.value !== f.confirm_password.value) { toast(t('errors.passwords_differ'), 'error'); return; }
      const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
      try {
        const { token } = await post('/api/auth/change-password', { current_password: f.current_password.value, new_password: f.new_password.value });
        setToken(token);
        e.target.reset();
        toast(t('profile.password_changed'), 'success');
      } catch (er) { toastError(er); } finally { btn.disabled = false; }
    },
  },
  field(t('fields.current_password'), pw('current_password', 'current-password')),
  field(t('fields.new_password'), pw('new_password', 'new-password'), t('profile.password_hint')),
  field(t('profile.confirm_password'), pw('confirm_password', 'new-password')),
  h('div.actions.start', h('button.btn.btn-primary', { type: 'submit' }, t('profile.change_password'))));
  return card(t('profile.change_password'), form);
}
