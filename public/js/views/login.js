import { t, initI18n, getLocale } from '../i18n.js';
import { post, setToken, errorMessage } from '../api.js';
import { h, add, fill } from '../dom.js';

export function loginView(el, { onLogin }) {
  const err = h('p.form-error', { role: 'alert' });
  const form = h('form.login-card', {
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      const btn = form.querySelector('button[type=submit]'); btn.disabled = true;
      try {
        const { token } = await post('/api/auth/login', { username: form.username.value.trim(), password: form.password.value });
        setToken(token);
        location.hash = '#/';
        await onLogin();
      } catch (ex) { err.textContent = errorMessage(ex); } finally { btn.disabled = false; }
    },
  },
  h('div.login-brand', h('div.login-hero', h('img.login-logo', { src: '/brand/logo-white.svg', alt: t('app.company') })), h('h1', t('app.title')), h('p.muted', t('app.company'))),
  h('label', { for: 'u' }, t('login.username')), h('input', { id: 'u', name: 'username', autocomplete: 'username', required: true, dir: 'ltr' }),
  h('label', { for: 'p' }, t('login.password')), h('input', { id: 'p', name: 'password', type: 'password', autocomplete: 'current-password', required: true, dir: 'ltr' }),
  err,
  h('button.btn.btn-primary.block', { type: 'submit' }, t('login.submit')),
  h('div.lang-switch', [['ar', 'العربية'], ['en', 'English'], ['ur', 'اردو']].map(([l, label]) =>
    h('button.link', { type: 'button', 'aria-pressed': String(l === getLocale()), onclick: async () => { await initI18n(l); fill(el, ); loginView(el, { onLogin }); } }, label))));
  add(el, h('div.login-page', form));
}
