import { badRequest } from './http.js';
import { nowIso } from './time.js';

/**
 * Business settings. Stored in the `settings` table and editable by admins (settings.manage).
 * Every key has a default and a validator; nothing here is used as a hardcoded business rule.
 */
const isNum = (min, max) => (v) => typeof v === 'number' && Number.isFinite(v) && v >= min && (max === undefined || v <= max);
const isBool = (v) => typeof v === 'boolean';

export const SETTINGS_SCHEMA = {
  // Approval thresholds in SAR. Estimated cost above A → Finance approval; above B → Projects Manager.
  'approval.finance_threshold': { def: 5000, valid: isNum(0) },
  'approval.pm_threshold': { def: 25000, valid: isNum(0) },
  // Cost overrun: actual cost above approved budget × (1 + tolerance%) needs Projects Manager approval.
  'approval.overrun_tolerance_pct': { def: 0, valid: isNum(0, 100) },
  // SLA (hours to resolution) per priority.
  'sla.hours': {
    def: { critical: 4, high: 24, medium: 72, low: 168 },
    valid: (v) => v && ['critical', 'high', 'medium', 'low'].every((k) => isNum(0.25, 2000)(v[k])),
  },
  'finance.vat_pct': { def: 15, valid: isNum(0, 100) },
  'labor.default_hourly_rate': { def: 60, valid: isNum(0) },
  'completion.require_photo': { def: true, valid: isBool },
  // Problem documentation when the lead technician starts work on site.
  'field.require_diagnosis': { def: true, valid: isBool },
  'field.require_before_photo': { def: true, valid: isBool },
  // AI assistance (needs ANTHROPIC_API_KEY on the server). Suggestions only: a person always decides.
  'ai.enabled': { def: true, valid: isBool },
  'ai.auto_triage': { def: true, valid: isBool },
  'attendance.geofence_m': { def: 300, valid: isNum(10, 50000) },
  'attendance.grace_minutes': { def: 30, valid: isNum(0, 600) },
  'attendance.max_backdate_hours': { def: 72, valid: isNum(1, 720) },
  // Technicians take a selfie on site when they check in (shown to the manager on the team board).
  'attendance.require_selfie': { def: true, valid: isBool },
  'scheduler.weights': {
    def: { sla: 10, travel: 1, start_hour: 2, load_hour: 3, skill: 5, cross_team: 30, ai_preference: 40 },
    valid: (v) => v && ['sla', 'travel', 'start_hour', 'load_hour', 'skill', 'cross_team'].every((k) => isNum(0, 1000)(v[k]))
      && (v.ai_preference === undefined || isNum(0, 1000)(v.ai_preference)),
  },
  'scheduler.allow_cross_team': { def: false, valid: isBool },
  'scheduler.critical_ignores_access_windows': { def: false, valid: isBool },
  'scheduler.default_travel_minutes': { def: 30, valid: isNum(0, 600) },
  'scheduler.avg_speed_kmh': { def: 35, valid: isNum(5, 150) },
  'scheduler.buffer_minutes': { def: 10, valid: isNum(0, 240) },
  'notifications.email_enabled': { def: true, valid: isBool },
  'notifications.whatsapp_enabled': { def: true, valid: isBool },
  'masterdata.allow_local_edit': { def: true, valid: isBool },
};

export function getSetting(db, key) {
  const spec = SETTINGS_SCHEMA[key];
  if (!spec) throw new Error(`unknown setting ${key}`);
  const row = db.get('SELECT value_json FROM settings WHERE key = ?', key);
  if (!row) return structuredClone(spec.def);
  const v = JSON.parse(row.value_json);
  if (spec.def && typeof spec.def === 'object') return { ...spec.def, ...v };
  return v;
}

export function getAllSettings(db) {
  const out = {};
  for (const k of Object.keys(SETTINGS_SCHEMA)) out[k] = getSetting(db, k);
  return out;
}

export function setSettings(db, values, userId) {
  const changed = {};
  for (const [k, v] of Object.entries(values || {})) {
    const spec = SETTINGS_SCHEMA[k];
    if (!spec) throw badRequest('errors.unknown_setting', { field: k });
    if (!spec.valid(v)) throw badRequest('errors.invalid_value', { field: k });
    changed[k] = v;
  }
  const merged = { ...getAllSettings(db), ...changed };
  if (merged['approval.pm_threshold'] < merged['approval.finance_threshold']) {
    throw badRequest('errors.pm_threshold_below_finance', { field: 'approval.pm_threshold' });
  }
  for (const [k, v] of Object.entries(changed)) {
    db.run(`INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES (?,?,?,?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    k, JSON.stringify(v), userId, nowIso());
  }
  return changed;
}
