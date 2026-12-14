// Client i18n: Arabic (default, RTL), English, Urdu (RTL). All UI text comes from /locales/*.json.
const TAGS = { ar: 'ar-SA', en: 'en-GB', ur: 'ur-PK' };
const RTL = new Set(['ar', 'ur']);
const TZ = 'Asia/Riyadh';
let dict = {}; let fallback = {};
let state = { locale: 'ar', calendar: 'both' };

async function fetchLocale(l) {
  const key = `mm.locale.${l}`;
  try {
    const r = await fetch(`/locales/${l}.json`, { cache: 'no-cache' });
    if (!r.ok) throw new Error(r.status);
    const d = await r.json();
    try { localStorage.setItem(key, JSON.stringify(d)); } catch { /* quota */ }
    return d;
  } catch {
    const cached = localStorage.getItem(key);
    return cached ? JSON.parse(cached) : {};
  }
}

export async function initI18n(locale, calendar) {
  state.locale = TAGS[locale] ? locale : 'ar';
  if (calendar) state.calendar = calendar;
  [dict, fallback] = await Promise.all([fetchLocale(state.locale), state.locale === 'en' ? Promise.resolve(null) : fetchLocale('en')]);
  if (!fallback) fallback = dict;
  const html = document.documentElement;
  html.lang = state.locale;
  html.dir = RTL.has(state.locale) ? 'rtl' : 'ltr';
  localStorage.setItem('mm.locale', state.locale);
  localStorage.setItem('mm.calendar', state.calendar);
  document.title = t('app.title');
}

export const getLocale = () => state.locale;
export const getCalendar = () => state.calendar;
export const isRtl = () => RTL.has(state.locale);
export function setCalendar(c) { state.calendar = c; localStorage.setItem('mm.calendar', c); }

const lookup = (d, key) => key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), d);

/** Translate a key. Params may be plain values or per-locale objects {ar,en,ur}. */
export function t(key, params = {}) {
  if (!key) return '';
  let s = lookup(dict, key) ?? lookup(fallback, key);
  if (s === undefined) { if (window.MM_DEBUG_I18N) console.warn('missing i18n', key); s = key; }
  return String(s).replace(/\{(\w+)\}/g, (_, k) => {
    const v = params?.[k];
    if (v === undefined || v === null) return '';
    return typeof v === 'object' ? nm(v) : v;
  });
}
export const has = (key) => lookup(dict, key) !== undefined || lookup(fallback, key) !== undefined;

/** Pick the localized variant of a {ar,en,ur} name object. */
export function nm(o) {
  if (!o) return '';
  if (typeof o === 'string') return o;
  return o[state.locale] || o.en || o.ar || '';
}

const tag = (cal) => `${TAGS[state.locale]}-u-ca-${cal}-nu-latn`;

/** Date display honouring the user's calendar preference (Gregorian, Hijri Umm al-Qura, or both). */
export function fmtDate(iso, { time = true, calendar = state.calendar } = {}) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const opts = { timeZone: TZ, year: 'numeric', month: 'short', day: 'numeric' };
  const topts = time ? { ...opts, hour: '2-digit', minute: '2-digit' } : opts;
  if (calendar === 'both') {
    const g = new Intl.DateTimeFormat(tag('gregory'), topts).format(d);
    const hj = new Intl.DateTimeFormat(tag('islamic-umalqura'), opts).format(d);
    return `${g} · ${hj}`;
  }
  return new Intl.DateTimeFormat(tag(calendar), topts).format(d);
}
export function fmtTime(iso) {
  if (!iso) return '—';
  return new Intl.DateTimeFormat(tag('gregory'), { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
}
export function fmtDay(iso) {
  return new Intl.DateTimeFormat(tag(state.calendar === 'islamic-umalqura' ? 'islamic-umalqura' : 'gregory'), { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(iso));
}
export function fmtMoney(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
  return new Intl.NumberFormat(`${TAGS[state.locale]}-u-nu-latn`, { style: 'currency', currency: 'SAR', minimumFractionDigits: 2 }).format(n);
}
export function fmtNum(n, digits = 0) {
  if (n === null || n === undefined) return '—';
  return new Intl.NumberFormat(`${TAGS[state.locale]}-u-nu-latn`, { maximumFractionDigits: digits }).format(n);
}
export function fmtRelative(iso) {
  const diff = (new Date(iso).getTime() - Date.now()) / 60000;
  const rtf = new Intl.RelativeTimeFormat(TAGS[state.locale], { numeric: 'auto' });
  const a = Math.abs(diff);
  if (a < 60) return rtf.format(Math.round(diff), 'minute');
  if (a < 48 * 60) return rtf.format(Math.round(diff / 60), 'hour');
  return rtf.format(Math.round(diff / 1440), 'day');
}
/** Today's date (YYYY-MM-DD) in Riyadh. */
export function todayRiyadh(offsetDays = 0) {
  return new Date(Date.now() + 3 * 3600000 + offsetDays * 86400000).toISOString().slice(0, 10);
}
/** Locale-aware list formatting (separator and conjunction per language). */
export function fmtList(items) {
  return new Intl.ListFormat(TAGS[state.locale], { style: 'narrow', type: 'unit' }).format(items.filter(Boolean).map(String));
}
