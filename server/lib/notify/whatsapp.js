import { config } from '../../config.js';
import { localizeParams } from '../i18n.js';

// WhatsApp Business Cloud API. Business-initiated messages must use pre-approved templates;
// one template per notification type and language: <prefix><template>, e.g. mm_request_submitted
// approved in ar, en and ur. Template body variables are sent in a stable order (see PARAM_ORDER).
export const PARAM_ORDER = {
  request_submitted: ['number', 'branch', 'title'],
  request_pending_finance: ['number', 'amount'],
  request_pending_pm: ['number', 'amount'],
  request_approved: ['number'],
  request_rejected: ['number', 'reason'],
  work_order_created: ['number', 'branch'],
  task_assigned: ['number', 'branch', 'start'],
  task_declined: ['number', 'technician', 'reason'],
  task_completed: ['number', 'technician'],
  tech_on_the_way: ['number', 'technician'],
  completion_approved: ['number'],
  completion_rejected: ['number', 'reason'],
  work_order_closed: ['number', 'score'],
  work_order_reopened: ['number', 'reason'],
  overrun_pending: ['number', 'amount', 'budget'],
  overrun_decided: ['number', 'decision'],
};

const LANG = { ar: 'ar', en: 'en', ur: 'ur' };

export async function sendWhatsApp({ to, template, locale, params }, fetchImpl = fetch) {
  const { token, phoneNumberId, apiBase, templatePrefix } = config.whatsapp;
  if (!token || !phoneNumberId) {
    console.log(`[whatsapp:dry-run] to=${to} template=${templatePrefix}${template} lang=${locale}`);
    return { skipped: true, reason: 'whatsapp_not_configured' };
  }
  params = localizeParams(params, locale);
  const order = PARAM_ORDER[template] || Object.keys(params);
  const body = {
    messaging_product: 'whatsapp',
    to: String(to).replace(/[^\d]/g, ''),
    type: 'template',
    template: {
      name: `${templatePrefix}${template}`,
      language: { code: LANG[locale] || 'ar' },
      components: [{ type: 'body', parameters: order.map((k) => ({ type: 'text', text: String(params[k] ?? '-') })) }],
    },
  };
  const r = await fetchImpl(`${apiBase}/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`whatsapp HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}
