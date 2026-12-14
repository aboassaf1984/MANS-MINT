import { nowIso } from '../time.js';
import { getSetting } from '../settings.js';
import { t } from '../i18n.js';
import { config } from '../../config.js';
import { sendEmail } from './email.js';
import { sendWhatsApp } from './whatsapp.js';

/**
 * Queue notifications for users. In-app rows are delivered immediately; email and WhatsApp
 * rows are queued and delivered by the worker (retry with backoff), so a slow provider never
 * blocks or rolls back a business transaction.
 *
 * template: key under "notify." in the locale files, e.g. "request_submitted".
 */
export function notify(db, userIds, template, params = {}, entity = {}) {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (!ids.length) return;
  const emailOn = getSetting(db, 'notifications.email_enabled');
  const waOn = getSetting(db, 'notifications.whatsapp_enabled');
  const now = nowIso();
  for (const uid of ids) {
    const u = db.get('SELECT email, whatsapp, notify_email, notify_whatsapp FROM users WHERE id = ? AND active = 1', uid);
    if (!u) continue;
    const base = { user_id: uid, template, params_json: JSON.stringify(params), entity_type: entity.type ?? null, entity_id: entity.id ?? null, created_at: now };
    db.insert('notifications', { ...base, channel: 'in_app', status: 'sent', sent_at: now });
    if (emailOn && u.email && u.notify_email) db.insert('notifications', { ...base, channel: 'email', status: 'queued' });
    if (waOn && u.whatsapp && u.notify_whatsapp) db.insert('notifications', { ...base, channel: 'whatsapp', status: 'queued' });
  }
  db.onCommit(() => wake());
}

let wakeFn = () => {};
export const setWake = (fn) => { wakeFn = fn; };
const wake = () => wakeFn();

export function renderNotification(locale, template, params) {
  return {
    title: t(locale, `notify.${template}.title`, params),
    body: t(locale, `notify.${template}.body`, params),
  };
}

/** Deliver queued external notifications. Returns number processed. */
export async function deliverQueued(db, deps = { sendEmail, sendWhatsApp }) {
  const rows = db.all(`SELECT n.*, u.email, u.whatsapp, u.locale FROM notifications n JOIN users u ON u.id = n.user_id
      WHERE n.status = 'queued' AND (n.next_attempt_at IS NULL OR n.next_attempt_at <= ?) ORDER BY n.id LIMIT 50`, nowIso());
  for (const n of rows) {
    const params = JSON.parse(n.params_json);
    const msg = renderNotification(n.locale, n.template, params);
    const link = n.entity_type ? `${config.publicBaseUrl}/#/${n.entity_type === 'work_order' ? 'work-orders' : n.entity_type === 'task' ? 'tech' : 'requests'}/${n.entity_id ?? ''}` : config.publicBaseUrl;
    try {
      let result;
      if (n.channel === 'email') result = await deps.sendEmail({ to: n.email, subject: msg.title, text: `${msg.body}\n\n${link}`, locale: n.locale });
      else result = await deps.sendWhatsApp({ to: n.whatsapp, template: n.template, locale: n.locale, params, fallbackText: `${msg.title}\n${msg.body}\n${link}` });
      db.run('UPDATE notifications SET status = ?, sent_at = ?, attempts = attempts + 1, error = ? WHERE id = ?',
        result?.skipped ? 'skipped' : 'sent', nowIso(), result?.skipped ? result.reason : null, n.id);
    } catch (e) {
      const attempts = n.attempts + 1;
      const failed = attempts >= 5;
      db.run('UPDATE notifications SET status = ?, attempts = ?, error = ?, next_attempt_at = ? WHERE id = ?',
        failed ? 'failed' : 'queued', attempts, String(e.message).slice(0, 500),
        new Date(Date.now() + Math.min(3600, 30 * 2 ** attempts) * 1000).toISOString(), n.id);
    }
  }
  return rows.length;
}
