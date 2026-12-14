import { t, fmtDate } from '../i18n.js';
import { get, post } from '../api.js';
import { h, empty, add, fill } from '../dom.js';
import { refreshNotifications } from '../app.js';

const link = (n) => {
  if (n.entity_type === 'request') return `#/requests/${n.entity_id}`;
  if (n.entity_type === 'work_order') return `#/work-orders/${n.entity_id}`;
  if (n.entity_type === 'task') return n.entity_id ? `#/tech/${n.entity_id}` : '#/tech';
  return null;
};

export async function notificationsView(el, { rerender }) {
  const { items, unread } = await get('/api/notifications');
  add(el, 
    h('div.page-head', h('h1', t('nav.notifications')),
      unread ? h('button.btn', { onclick: async () => { await post('/api/notifications/read'); refreshNotifications(); rerender(); } }, t('notif.mark_all_read')) : null),
    items.length ? h('ul.notif-list', items.map((n) => {
      const href = link(n);
      return h(`li.notif${n.read_at ? '' : '.unread'}`,
        h(href ? 'a' : 'div', { href, onclick: () => { if (!n.read_at) post('/api/notifications/read', { ids: [n.id] }).then(refreshNotifications); } },
          h('strong', t(`notify.${n.template}.title`, n.params)),
          h('div', t(`notify.${n.template}.body`, n.params)),
          h('small.muted', fmtDate(n.created_at))));
    })) : empty(t('notif.empty')));
}
