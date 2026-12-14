import { t, fmtDate, fmtMoney } from './i18n.js';
import { errorMessage, attachmentUrl } from './api.js';

/** Hyperscript helper. Text is always inserted as text nodes (no innerHTML ⇒ no XSS). */
export function h(tag, attrs, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { children.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = [el.className, v].filter(Boolean).join(' ');
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && !['list', 'form', 'type'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}
function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}
export const $ = (s, r = document) => r.querySelector(s);
export const clear = (el) => { while (el.firstChild) el.firstChild.remove(); return el; };

export function toast(message, type = 'info') {
  let box = $('#toasts');
  if (!box) { box = h('div', { id: 'toasts', 'aria-live': 'polite' }); document.body.append(box); }
  const el = h(`div.toast.toast-${type}`, { role: type === 'error' ? 'alert' : 'status' }, message);
  box.append(el);
  setTimeout(() => el.remove(), type === 'error' ? 7000 : 3500);
}
export const toastError = (e) => toast(errorMessage(e), 'error');

/** Modal dialog. Resolves with the action's return value or null on cancel. */
export function modal({ title, body, actions = [], wide = false }) {
  return new Promise((resolve) => {
    const dlg = h('dialog.modal' + (wide ? '.wide' : ''));
    const close = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    const form = h('form', { method: 'dialog', onsubmit: (e) => e.preventDefault() },
      h('header', h('h2', title), h('button.icon-btn', { type: 'button', 'aria-label': t('common.close'), onclick: () => close(null) }, '✕')),
      h('div.modal-body', body),
      h('footer',
        h('button.btn', { type: 'button', onclick: () => close(null) }, t('common.cancel')),
        actions.map((a) => h(`button.btn${a.primary ? '.btn-primary' : ''}${a.danger ? '.btn-danger' : ''}`, {
          type: a.primary ? 'submit' : 'button',
          onclick: async (e) => {
            e.preventDefault();
            if (a.primary && !form.reportValidity()) return;
            const btn = e.currentTarget; btn.disabled = true;
            try { const v = await a.onClick?.(form); if (v !== false) close(v ?? true); } catch (err) { toastError(err); } finally { btn.disabled = false; }
          },
        }, a.label))));
    dlg.append(form);
    dlg.addEventListener('cancel', () => resolve(null));
    document.body.append(dlg);
    dlg.showModal();
  });
}

export const confirmDialog = (title, message, { danger } = {}) =>
  modal({ title, body: h('p', message), actions: [{ label: t('common.confirm'), primary: true, danger }] });

export function field(label, input, hint) {
  const id = input.id || `f-${Math.random().toString(36).slice(2, 8)}`;
  input.id = id;
  return h('div.field', h('label', { for: id }, label, input.required ? h('span.req', ' *') : null), input, hint ? h('small.hint', hint) : null);
}
export function select(name, options, { value, required, placeholder, onchange } = {}) {
  const s = h('select', { name, required, onchange });
  if (placeholder !== undefined) s.append(h('option', { value: '' }, placeholder));
  for (const o of options) s.append(h('option', { value: o.value, selected: String(o.value) === String(value ?? '') }, o.label));
  return s;
}
export function formObject(form) {
  const o = {};
  for (const [k, v] of new FormData(form).entries()) if (!(v instanceof File)) o[k] = v;
  return o;
}

export const badge = (kind, value) => h(`span.badge.${kind}-${value}`, t(`${kind}.${value}`));
export const money = (v) => h('span.money', { dir: 'ltr' }, fmtMoney(v));
export const date = (iso, opts) => h('time', { datetime: iso || '' }, fmtDate(iso, opts));

export function kv(pairs) {
  return h('dl.kv', pairs.filter(Boolean).map(([k, v]) => [h('dt', k), h('dd', v ?? '—')]));
}
export function card(title, ...content) {
  return h('section.card', title ? h('h3.card-title', title) : null, ...content);
}
export function empty(msg) { return h('p.empty', msg || t('common.empty')); }
export function loading() { return h('div.loading', { role: 'status' }, t('common.loading')); }

export function table(columns, rows, { onRow, emptyText } = {}) {
  if (!rows.length) return empty(emptyText);
  return h('div.table-wrap', h('table',
    h('thead', h('tr', columns.map((c) => h('th', c.label)))),
    h('tbody', rows.map((r) => h('tr', { class: onRow ? 'clickable' : '', tabIndex: onRow ? 0 : null, onclick: onRow ? () => onRow(r) : null, onkeydown: onRow ? (e) => { if (e.key === 'Enter') onRow(r); } : null },
      columns.map((c) => h('td', { dataset: { label: c.label } }, c.render ? c.render(r) : r[c.key])))))));
}

export function gallery(attachments) {
  if (!attachments?.length) return empty(t('common.no_attachments'));
  return h('div.gallery', attachments.map((a) => {
    if (!a.mime.startsWith('image/')) {
      const link = h('a', { href: '#', onclick: async (e) => { e.preventDefault(); window.open(await attachmentUrl(a.id)); } }, a.filename);
      return h('div.doc', '📄 ', link);
    }
    const img = h('img', { alt: a.filename, loading: 'lazy' });
    attachmentUrl(a.id).then((u) => { img.src = u; }).catch(() => { img.alt = t('errors.not_found'); });
    return h('figure', img, h('figcaption', t(`attachment_kind.${a.kind}`)));
  }));
}

export function stars(score) {
  return h('span.stars', { 'aria-label': t('wo.rating_value', { score }) }, '★'.repeat(score) + '☆'.repeat(5 - score));
}

const kids = (list) => list.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false);
/** append() that skips null/false (DOM append would insert the text "null"). */
export function add(el, ...children) { el.append(...kids(children)); return el; }
/** replaceChildren() that skips null/false. */
export function fill(el, ...children) { el.replaceChildren(...kids(children)); return el; }
