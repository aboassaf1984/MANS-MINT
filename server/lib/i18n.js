import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Server and browser share the same locale files (shared/locales). The server uses them
// for notification texts (email / WhatsApp fallback / in-app) rendered in each user's language.
const here = dirname(fileURLToPath(import.meta.url));
export const LOCALES = ['ar', 'en', 'ur'];
const dicts = Object.fromEntries(LOCALES.map((l) => [l, JSON.parse(readFileSync(join(here, '../../shared/locales', `${l}.json`), 'utf8'))]));

function lookup(dict, key) {
  return key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), dict);
}
/** Params may be plain values or per-locale objects {ar,en,ur} (e.g. branch names). */
export function localizeParams(params, locale) {
  const out = {};
  for (const [k, v] of Object.entries(params || {})) {
    out[k] = v && typeof v === 'object' && ('ar' in v || 'en' in v) ? (v[locale] || v.en || v.ar) : v;
  }
  return out;
}
export function t(locale, key, params = {}) {
  const p = localizeParams(params, locale);
  const s = lookup(dicts[locale] || dicts.ar, key) ?? lookup(dicts.en, key) ?? key;
  return String(s).replace(/\{(\w+)\}/g, (_, k) => (p[k] ?? `{${k}}`));
}
export const isRtl = (locale) => locale === 'ar' || locale === 'ur';
