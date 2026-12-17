import { fileURLToPath } from 'node:url';
import { openDb } from '../lib/db.js';
import { hashPassword } from '../lib/auth.js';
import { loadPrincipal } from '../lib/rbac.js';
import { nowIso } from '../lib/time.js';
import { config } from '../config.js';
import { PERMISSIONS, ROLES, ROLE_PERMISSIONS } from './rbac-defaults.js';

/** Roles, permissions, catalogues. Safe to run on an empty database only. */
export function seedReference(db) {
  db.tx(() => {
    for (const [module, list] of Object.entries(PERMISSIONS)) for (const code of list) db.insert('permissions', { code, module });
    for (const r of ROLES) db.insert('roles', r);
    for (const [role, perms] of Object.entries(ROLE_PERMISSIONS)) {
      for (const [p, mode] of Object.entries(perms)) db.insert('role_permissions', { role_code: role, permission_code: p, scope_mode: mode });
    }
    const skills = [
      ['hvac', 'تكييف وتبريد', 'HVAC', 'ایئر کنڈیشننگ'],
      ['electrical', 'كهرباء', 'Electrical', 'بجلی'],
      ['plumbing', 'سباكة', 'Plumbing', 'پلمبنگ'],
      ['carpentry', 'نجارة وأبواب', 'Carpentry & doors', 'بڑھئی اور دروازے'],
      ['generator', 'مولدات', 'Generators', 'جنریٹر'],
      ['fire_safety', 'أنظمة الحريق', 'Fire safety', 'فائر سیفٹی'],
      ['civil', 'أعمال مدنية', 'Civil works', 'سول ورکس'],
    ];
    for (const [code, ar, en, ur] of skills) db.insert('skills', { code, name_ar: ar, name_en: en, name_ur: ur });
    const types = [
      ['ac_unit', 'وحدة تكييف', 'AC unit', 'اے سی یونٹ', 'hvac'],
      ['chiller', 'تشيلر', 'Chiller', 'چلر', 'hvac'],
      ['electrical_panel', 'لوحة كهربائية', 'Electrical panel', 'برقی پینل', 'electrical'],
      ['lighting', 'إنارة', 'Lighting', 'روشنی', 'electrical'],
      ['generator', 'مولد كهربائي', 'Generator', 'جنریٹر', 'generator'],
      ['fire_system', 'نظام حريق', 'Fire system', 'فائر سسٹم', 'fire_safety'],
      ['door', 'باب', 'Door', 'دروازہ', 'carpentry'],
      ['plumbing_fixture', 'تمديدات صحية', 'Plumbing fixture', 'پلمبنگ فکسچر', 'plumbing'],
      ['escalator', 'سلم كهربائي', 'Escalator', 'ایسکلیٹر', 'electrical'],
    ];
    for (const [code, ar, en, ur, skill] of types) db.insert('asset_types', { code, name_ar: ar, name_en: en, name_ur: ur, default_skill: skill });
    const cats = [
      ['hvac', 'تكييف', 'Air conditioning', 'ایئر کنڈیشننگ', 'hvac', 120],
      ['electrical', 'كهرباء', 'Electrical', 'بجلی', 'electrical', 90],
      ['lighting', 'إنارة', 'Lighting', 'روشنی', 'electrical', 60],
      ['plumbing', 'سباكة', 'Plumbing', 'پلمبنگ', 'plumbing', 90],
      ['doors', 'أبواب وأقفال', 'Doors & locks', 'دروازے اور تالے', 'carpentry', 60],
      ['generator', 'مولدات', 'Generator', 'جنریٹر', 'generator', 180],
      ['fire_system', 'أنظمة الحريق', 'Fire system', 'فائر سسٹم', 'fire_safety', 120],
      ['civil', 'أعمال مدنية', 'Civil works', 'سول ورکس', 'civil', 240],
      ['other', 'أخرى', 'Other', 'دیگر', null, 120],
    ];
    for (const [code, ar, en, ur, skill, mins] of cats) db.insert('service_categories', { code, name_ar: ar, name_en: en, name_ur: ur, skill_code: skill, default_minutes: mins });
  });
}

const TINY_JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

/** Demo organisation: Mansour Holding Group, Jeddah. */
export async function seedDemo(db, { password = 'Passw0rd!', withActivity = true } = {}) {
  const now = nowIso();
  const ids = {};
  db.tx(() => {
    ids.company = db.insert('companies', { code: 'MHG', name_ar: 'مجموعة منصور القابضة', name_en: 'Mansour Holding Group', name_ur: 'منصور ہولڈنگ گروپ', external_ref: 'MD-CO-001', source: 'master' });

    const branches = [
      ['hq', 'HQ-JED', 'المقر الرئيسي - الروضة', 'Head Office – Al Rawdah', 'ہیڈ آفس – الروضہ', 'office', 21.5636, 39.1500],
      ['redsea', 'RSM-01', 'معرض رد سي مول', 'Red Sea Mall Store', 'ریڈ سی مال اسٹور', 'mall', 21.6278, 39.1105],
      ['arabia', 'MOA-01', 'معرض مول العرب', 'Mall of Arabia Store', 'مال آف عریبیہ اسٹور', 'mall', 21.6339, 39.1556],
      ['andalus', 'AND-01', 'معرض الأندلس مول', 'Al Andalus Mall Store', 'الاندلس مال اسٹور', 'mall', 21.5197, 39.1739],
      ['tahlia', 'THL-01', 'صالة عرض التحلية', 'Tahlia Street Showroom', 'تحلیہ اسٹریٹ شوروم', 'showroom', 21.5487, 39.1621],
      ['factory', 'FAC-01', 'المصنع - المدينة الصناعية الثانية', 'Factory – 2nd Industrial City', 'فیکٹری – سیکنڈ انڈسٹریل سٹی', 'factory', 21.3700, 39.2280],
      ['warehouse', 'WH-01', 'المستودع - الخمرة', 'Warehouse – Al Khumrah', 'گودام – الخمرہ', 'warehouse', 21.4100, 39.2100],
    ];
    ids.b = {};
    for (const [k, code, ar, en, ur, type, lat, lng] of branches) {
      ids.b[k] = db.insert('branches', { company_id: ids.company, code, name_ar: ar, name_en: en, name_ur: ur, type, city: 'Jeddah', lat, lng, external_ref: `MD-BR-${code}`, source: 'master' });
    }
    // Opening hours. Saudi weekend: Friday (5) & Saturday (6).
    for (let wd = 0; wd < 7; wd++) {
      for (const k of ['redsea', 'arabia', 'andalus']) {
        db.insert('site_hours', { branch_id: ids.b[k], weekday: wd, start_time: '10:00', end_time: '00:00' });
        // Malls: maintenance access only after closing.
        db.insert('site_access_windows', { branch_id: ids.b[k], weekday: wd, start_time: '00:30', end_time: '07:30', note: 'After mall closing – security escort at gate 3' });
      }
      db.insert('site_hours', { branch_id: ids.b.tahlia, weekday: wd, start_time: '09:00', end_time: '23:00' });
      if (wd <= 4) {
        db.insert('site_hours', { branch_id: ids.b.hq, weekday: wd, start_time: '07:30', end_time: '17:00' });
        db.insert('site_hours', { branch_id: ids.b.warehouse, weekday: wd, start_time: '07:00', end_time: '19:00' });
      }
      // Factory runs 24/7: no hours rows ⇒ accessible any time.
    }
    const travel = [
      ['hq', 'redsea', 20], ['hq', 'arabia', 20], ['hq', 'andalus', 15], ['hq', 'tahlia', 10], ['hq', 'factory', 40], ['hq', 'warehouse', 30],
      ['redsea', 'arabia', 15], ['redsea', 'andalus', 30], ['redsea', 'tahlia', 20], ['redsea', 'factory', 55], ['redsea', 'warehouse', 45],
      ['arabia', 'andalus', 25], ['arabia', 'tahlia', 20], ['arabia', 'factory', 50], ['arabia', 'warehouse', 40],
      ['andalus', 'tahlia', 12], ['andalus', 'factory', 30], ['andalus', 'warehouse', 22],
      ['tahlia', 'factory', 40], ['tahlia', 'warehouse', 30], ['factory', 'warehouse', 15],
    ];
    for (const [a, b, m] of travel) {
      db.insert('travel_times', { from_branch_id: ids.b[a], to_branch_id: ids.b[b], minutes: m });
      db.insert('travel_times', { from_branch_id: ids.b[b], to_branch_id: ids.b[a], minutes: m });
    }

    // Locations
    ids.loc = {};
    const locs = [
      ['redsea', 'SALES', 'صالة البيع', 'Sales floor', 'سیلز فلور', 'zone'],
      ['redsea', 'STORE', 'المخزن الخلفي', 'Back store', 'بیک اسٹور', 'room'],
      ['arabia', 'SALES', 'صالة البيع', 'Sales floor', 'سیلز فلور', 'zone'],
      ['andalus', 'SALES', 'صالة البيع', 'Sales floor', 'سیلز فلور', 'zone'],
      ['tahlia', 'SHOW', 'صالة العرض', 'Showroom floor', 'شوروم فلور', 'zone'],
      ['hq', 'F1', 'الدور الأول', 'First floor', 'پہلی منزل', 'floor'],
      ['hq', 'SRV', 'غرفة الخوادم', 'Server room', 'سرور روم', 'room'],
      ['hq', 'ROOF', 'السطح', 'Roof', 'چھت', 'area'],
      ['factory', 'PROD', 'خط الإنتاج', 'Production hall', 'پروڈکشن ہال', 'zone'],
      ['factory', 'UTIL', 'غرفة المرافق', 'Utility room', 'یوٹیلیٹی روم', 'room'],
      ['warehouse', 'DOCK', 'منطقة التحميل', 'Loading dock', 'لوڈنگ ڈاک', 'area'],
    ];
    for (const [b, code, ar, en, ur, kind] of locs) ids.loc[`${b}.${code}`] = db.insert('locations', { branch_id: ids.b[b], code, name_ar: ar, name_en: en, name_ur: ur, kind });

    // Assets
    ids.a = {};
    const assets = [
      ['redsea.ac1', 'redsea', 'redsea.SALES', 'ac_unit', 'RSM-AC-01', 'Split AC 5 ton – sales floor', 'Zamil', 'ZS-60'],
      ['redsea.ac2', 'redsea', 'redsea.STORE', 'ac_unit', 'RSM-AC-02', 'Split AC 2 ton – back store', 'Zamil', 'ZS-24'],
      ['redsea.door', 'redsea', 'redsea.SALES', 'door', 'RSM-DR-01', 'Glass entrance door', 'Dorma', 'ED100'],
      ['redsea.light', 'redsea', 'redsea.SALES', 'lighting', 'RSM-LT-01', 'Track lighting circuit A', 'Philips', 'StyliD'],
      ['arabia.ac1', 'arabia', 'arabia.SALES', 'ac_unit', 'MOA-AC-01', 'Ducted AC – sales floor', 'Carrier', '40RU'],
      ['arabia.panel', 'arabia', 'arabia.SALES', 'electrical_panel', 'MOA-EP-01', 'Sub-distribution board', 'Schneider', 'Prisma'],
      ['andalus.ac1', 'andalus', 'andalus.SALES', 'ac_unit', 'AND-AC-01', 'Split AC 4 ton', 'LG', 'ABNQ'],
      ['tahlia.light', 'tahlia', 'tahlia.SHOW', 'lighting', 'THL-LT-01', 'Showroom LED panels', 'Philips', 'CoreLine'],
      ['tahlia.door', 'tahlia', 'tahlia.SHOW', 'door', 'THL-DR-01', 'Automatic sliding door', 'Geze', 'Slimdrive'],
      ['hq.chiller', 'hq', 'hq.ROOF', 'chiller', 'HQ-CH-01', 'Air-cooled chiller 120 TR', 'York', 'YVAA'],
      ['hq.srvac', 'hq', 'hq.SRV', 'ac_unit', 'HQ-AC-SRV', 'Precision AC – server room', 'Vertiv', 'Liebert'],
      ['hq.fire', 'hq', 'hq.F1', 'fire_system', 'HQ-FS-01', 'Fire alarm panel', 'Notifier', 'NFS2'],
      ['factory.gen', 'factory', 'factory.UTIL', 'generator', 'FAC-GN-01', 'Diesel generator 500 kVA', 'Caterpillar', 'C15'],
      ['factory.panel', 'factory', 'factory.UTIL', 'electrical_panel', 'FAC-EP-01', 'Main distribution board', 'ABB', 'MNS'],
      ['factory.fire', 'factory', 'factory.PROD', 'fire_system', 'FAC-FS-01', 'Sprinkler system zone 1', 'Viking', 'VK'],
      ['warehouse.door', 'warehouse', 'warehouse.DOCK', 'door', 'WH-DR-01', 'Rolling shutter dock 2', 'Hörmann', 'Decotherm'],
    ];
    for (const [k, b, l, type, code, name, mf, model] of assets) {
      ids.a[k] = db.insert('assets', {
        branch_id: ids.b[b], location_id: ids.loc[l], type_code: type, code, name, manufacturer: mf, model,
        serial_no: `SN-${code}`, install_date: '2022-03-01', warranty_until: '2027-03-01', status: 'operational', created_at: now, updated_at: now,
      });
    }

    // Teams and routing
    const teams = [
      ['hvac', 'TM-HVAC', 'فريق التكييف', 'HVAC Team', 'ایچ وی اے سی ٹیم', 'hq'],
      ['elec', 'TM-ELEC', 'فريق الكهرباء', 'Electrical Team', 'الیکٹریکل ٹیم', 'factory'],
      ['general', 'TM-GEN', 'فريق الأعمال العامة', 'General Works Team', 'جنرل ورکس ٹیم', 'warehouse'],
    ];
    ids.t = {};
    for (const [k, code, ar, en, ur, base] of teams) ids.t[k] = db.insert('teams', { company_id: ids.company, code, name_ar: ar, name_en: en, name_ur: ur, base_branch_id: ids.b[base] });
    for (const b of Object.values(ids.b)) {
      db.insert('team_coverage', { team_id: ids.t.hvac, branch_id: b, category_code: 'hvac' });
      for (const c of ['electrical', 'lighting', 'generator', 'fire_system']) db.insert('team_coverage', { team_id: ids.t.elec, branch_id: b, category_code: c });
      db.insert('team_coverage', { team_id: ids.t.general, branch_id: b, category_code: null });
    }

    // Users
    const pw = hashPassword(password);
    ids.u = {};
    const user = (k, full, extra = {}) => {
      ids.u[k] = db.insert('users', {
        username: k, password_hash: pw, full_name: full, company_id: ids.company, created_at: now,
        email: `${k.replace(/\W/g, '')}@mansour.example`, locale: 'ar', ...extra,
      });
    };
    const role = (k, roleCode, scopeType, scopeId = null) => db.insert('user_roles', { user_id: ids.u[k], role_code: roleCode, scope_type: scopeType, scope_id: scopeId });

    user('admin', 'مدير النظام', { locale: 'en' }); role('admin', 'admin', 'all');
    user('req.redsea', 'سارة الغامدي', { whatsapp: '+966500000101', home_branch_id: ids.b.redsea }); role('req.redsea', 'requester', 'branch', ids.b.redsea);
    user('req.tahlia', 'فهد العتيبي', { home_branch_id: ids.b.tahlia }); role('req.tahlia', 'requester', 'branch', ids.b.tahlia);
    user('req.factory', 'Ahmed Siddiqui', { locale: 'ur', home_branch_id: ids.b.factory }); role('req.factory', 'requester', 'branch', ids.b.factory);
    user('req.hq', 'نورة الشهري', { home_branch_id: ids.b.hq }); role('req.hq', 'requester', 'company', ids.company);
    user('tl.hvac', 'خالد الحربي', { whatsapp: '+966500000201' }); role('tl.hvac', 'team_leader', 'team', ids.t.hvac);
    user('tl.elec', 'ماجد القحطاني'); role('tl.elec', 'team_leader', 'team', ids.t.elec);
    user('tl.general', 'Rashid Mahmood', { locale: 'ur' }); role('tl.general', 'team_leader', 'team', ids.t.general);
    user('mm.manager', 'سامي الغامدي'); role('mm.manager', 'maintenance_manager', 'all');
    user('planner', 'عبدالله الزهراني', { locale: 'ar' }); role('planner', 'planner', 'all');
    user('procurement', 'ريم باعشن', { locale: 'en' }); role('procurement', 'procurement', 'all');
    user('finance', 'تركي المالكي'); role('finance', 'finance', 'all');
    user('pm', 'م. سلطان المنصور', { locale: 'en' }); role('pm', 'projects_manager', 'all');
    user('exec', 'منصور بن عبدالعزيز'); role('exec', 'executive', 'company', ids.company);

    const techs = [
      ['tech.imran', 'Imran Khan', 'ur', 'hvac', [['hvac', 4]], 'night', 'hq', 4500],
      ['tech.bilal', 'Bilal Ahmed', 'ur', 'hvac', [['hvac', 3], ['electrical', 2]], 'day', 'hq', 4000],
      ['tech.yousef', 'يوسف الشمري', 'ar', 'elec', [['electrical', 4], ['generator', 4], ['fire_safety', 3]], 'day', 'factory', 5000],
      ['tech.rizwan', 'Rizwan Ali', 'ur', 'elec', [['electrical', 3], ['fire_safety', 2]], 'night', 'tahlia', 4000],
      ['tech.joseph', 'Joseph Mathew', 'en', 'general', [['carpentry', 4], ['plumbing', 3], ['civil', 2]], 'night', 'warehouse', 3500],
      ['tech.saeed', 'سعيد اليامي', 'ar', 'general', [['plumbing', 4], ['civil', 3], ['carpentry', 2]], 'day', 'warehouse', 3500],
    ];
    for (const [k, full, locale, team, skills, shift, home, rate] of techs) {
      user(k, full, { locale, home_branch_id: ids.b[home], hourly_rate: rate, whatsapp: `+9665000003${String(Object.keys(ids.u).length).padStart(2, '0')}` });
      role(k, 'technician', 'all');
      db.insert('team_members', { team_id: ids.t[team], user_id: ids.u[k] });
      for (const [s, lvl] of skills) db.insert('technician_skills', { user_id: ids.u[k], skill_code: s, level: lvl });
      for (let wd = 0; wd < 7; wd++) {
        if (shift === 'day' && wd <= 4) db.insert('technician_shifts', { user_id: ids.u[k], weekday: wd, start_time: '07:30', end_time: '16:30' });
        // Night shift covers mall access windows (Sat–Thu nights).
        if (shift === 'night' && wd !== 5) db.insert('technician_shifts', { user_id: ids.u[k], weekday: wd, start_time: '22:00', end_time: '07:00' });
      }
    }

    // Materials, suppliers, project references
    const mats = [
      ['FLT-AC', 'فلتر مكيف', 'AC filter', 'اے سی فلٹر', 'pcs', 4500],
      ['GAS-410', 'غاز فريون R410A', 'Refrigerant R410A', 'ریفریجرینٹ R410A', 'kg', 9000],
      ['CAP-45', 'مكثف 45 مايكرو', 'Capacitor 45µF', 'کپیسٹر 45µF', 'pcs', 6500],
      ['BRK-32', 'قاطع 32 أمبير', 'Breaker 32A', 'بریکر 32A', 'pcs', 12000],
      ['LED-60', 'لوحة LED 60×60', 'LED panel 60×60', 'ایل ای ڈی پینل 60×60', 'pcs', 15000],
      ['CBL-25', 'كيبل 2.5 مم', 'Cable 2.5mm²', 'کیبل 2.5mm²', 'm', 450],
      ['DCL-01', 'ذراع إغلاق باب', 'Door closer', 'ڈور کلوزر', 'pcs', 28000],
      ['EXT-RF', 'تعبئة طفاية', 'Extinguisher refill', 'آگ بجھانے والا ری فل', 'pcs', 7500],
    ];
    for (const [code, ar, en, ur, unit, cost] of mats) db.insert('materials', { code, name_ar: ar, name_en: en, name_ur: ur, unit, unit_cost: cost });
    db.insert('suppliers', { code: 'SUP-001', name_ar: 'شركة الزامل للتكييف', name_en: 'Zamil Air Conditioners', vat_number: '300012345600003', cr_number: '4030001234', phone: '+966126000001', categories: 'hvac', external_ref: 'PR-SUP-001', source: 'master' });
    db.insert('suppliers', { code: 'SUP-002', name_ar: 'مؤسسة النور للكهرباء', name_en: 'Al Noor Electrical Est.', vat_number: '310098765400003', cr_number: '4030005678', phone: '+966126000002', categories: 'electrical,lighting,generator', external_ref: 'PR-SUP-002', source: 'master' });
    db.insert('suppliers', { code: 'SUP-003', name_ar: 'شركة الحماية لأنظمة الحريق', name_en: 'Al Himaya Fire Systems', vat_number: '311122233300003', cr_number: '4030009012', phone: '+966126000003', categories: 'fire_system', external_ref: 'PR-SUP-003', source: 'master' });
    db.insert('project_refs', { ref: 'PRJ-2026-014', name: 'Red Sea Mall store refurbishment', status: 'handover', updated_at: now });
    db.insert('project_refs', { ref: 'PRJ-2026-021', name: 'Factory line 3 expansion', status: 'execution', updated_at: now });
  });

  if (withActivity) await seedActivity(db, ids);
  return ids;
}

/** A few requests in different states, created through the domain layer (audit + events included). */
async function seedActivity(db, ids) {
  const { createRequest, approveRequest, rejectRequest } = await import('../domain/requests.js');
  const { assignWorkOrder, departTask, arriveTask, startTask, completeTask, approveCompletion, confirmWorkOrder, addMaterial } = await import('../domain/workorders.js');
  const { uploadAttachment, recordAttendance } = await import('../domain/field.js');
  const ctx = (k) => ({ db, user: loadPrincipal(db, ids.u[k]), ip: 'seed' });
  const plus = (h) => new Date(Date.now() + h * 3600000).toISOString();

  const r1 = createRequest(ctx('req.redsea'), { branch_id: ids.b.redsea, asset_id: ids.a['redsea.ac1'], category_code: 'hvac', priority: 'high', title: 'المكيف لا يبرد في صالة البيع', description: 'درجة الحرارة في صالة البيع 29 درجة رغم تشغيل المكيف على أقصى تبريد.' });
  approveRequest(ctx('tl.hvac'), r1.id, { estimated_cost: 1800, estimated_minutes: 120 });

  // A crew job in the field right now (lead + helper), so the team board has live activity.
  const r7 = createRequest(ctx('req.hq'), { branch_id: ids.b.hq, location_id: ids.loc['hq.F1'], category_code: 'plumbing', priority: 'high', title: 'تسرب مياه في دورة مياه الطابق الثاني', description: 'تسرب من خط التغذية أسفل المغاسل، والمياه تصل إلى الممر.' });
  approveRequest(ctx('tl.general'), r7.id, { estimated_cost: 450, estimated_minutes: 60 });
  const wo7 = db.get('SELECT id FROM work_orders WHERE request_id = ?', r7.id).id;
  const hq = db.get('SELECT lat, lng FROM branches WHERE id = ?', ids.b.hq);
  const crew = assignWorkOrder(ctx('tl.general'), wo7, { technician_id: ids.u['tech.joseph'], helper_ids: [ids.u['tech.rizwan']], planned_start: plus(-0.5) });
  db.run('UPDATE tasks SET created_at = ? WHERE work_order_id = ?', plus(-1), wo7);
  for (const k of ['tech.joseph', 'tech.rizwan']) {
    try { recordAttendance(ctx(k), { kind: 'check_in', lat: hq.lat, lng: hq.lng, client_ts: plus(-0.9) }); } catch { /* outside backdate window */ }
  }
  departTask(ctx('tech.joseph'), crew.task_id, { client_ts: plus(-0.6) });
  arriveTask(ctx('tech.joseph'), crew.task_id, { lat: hq.lat + 0.0003, lng: hq.lng, client_ts: plus(-0.35) });
  uploadAttachment(ctx('tech.joseph'), { entityType: 'task', entityId: crew.task_id, kind: 'before', filename: 'leak-before.jpg', mime: 'image/jpeg', data: TINY_JPEG });
  startTask(ctx('tech.joseph'), crew.task_id, { diagnosis: 'وصلة مرنة متآكلة أسفل المغسلة الثالثة؛ تم إغلاق المحبس الفرعي.', client_ts: plus(-0.3) });

  const r2 = createRequest(ctx('req.factory'), { branch_id: ids.b.factory, asset_id: ids.a['factory.gen'], category_code: 'generator', priority: 'medium', title: 'Generator overhaul – 6000 h service', description: 'Generator reached 6000 running hours; full service and injector replacement needed.', project_ref: 'PRJ-2026-021' });
  approveRequest(ctx('tl.elec'), r2.id, { estimated_cost: 32000, estimated_minutes: 480 });
  approveRequest(ctx('finance'), r2.id, { comment: 'Within annual maintenance budget' }); // → pending PM

  const r3 = createRequest(ctx('req.tahlia'), { branch_id: ids.b.tahlia, asset_id: ids.a['tahlia.door'], category_code: 'doors', priority: 'critical', title: 'الباب الأوتوماتيكي عالق مفتوحاً', description: 'الباب الرئيسي لا يغلق، مما يؤثر على التكييف والأمن.' });
  approveRequest(ctx('tl.general'), r3.id, { estimated_cost: 900, estimated_minutes: 90 });

  const r4 = createRequest(ctx('req.hq'), { branch_id: ids.b.hq, asset_id: ids.a['hq.srvac'], category_code: 'hvac', priority: 'critical', title: 'إنذار حرارة في غرفة الخوادم', description: 'جهاز التكييف الدقيق يعطي إنذار ضغط عالٍ.' });
  approveRequest(ctx('tl.hvac'), r4.id, { estimated_cost: 7500, estimated_minutes: 180 }); // → pending finance

  const r5 = createRequest(ctx('req.redsea'), { branch_id: ids.b.redsea, asset_id: ids.a['redsea.light'], category_code: 'lighting', priority: 'low', title: 'استبدال إضاءة معطلة', description: 'ثلاث وحدات إنارة معطلة فوق رفوف العرض.' });
  rejectRequest(ctx('tl.elec'), r5.id, { reason: 'Covered by the PRJ-2026-014 refurbishment scope – handled by the project contractor.' });

  createRequest(ctx('req.redsea'), { branch_id: ids.b.redsea, asset_id: ids.a['redsea.door'], category_code: 'doors', priority: 'medium', title: 'صوت احتكاك في باب المدخل', description: 'الباب الزجاجي يصدر صوتاً عند الفتح.' });

  // One work order completed end-to-end (with photo, material and rating).
  const r6 = createRequest(ctx('req.factory'), { branch_id: ids.b.factory, asset_id: ids.a['factory.panel'], category_code: 'electrical', priority: 'high', title: 'Breaker tripping on MDB', description: 'Outgoing breaker for line 2 trips under load.' });
  approveRequest(ctx('tl.elec'), r6.id, { estimated_cost: 600, estimated_minutes: 90 });
  const wo6 = db.get('SELECT id FROM work_orders WHERE request_id = ?', r6.id).id;
  // Demo history: this one was raised this morning.
  db.run('UPDATE requests SET created_at = ?, sla_due_at = ? WHERE id = ?', plus(-9), plus(15), r6.id);
  db.run('UPDATE work_orders SET created_at = ?, sla_due_at = ? WHERE id = ?', plus(-8.5), plus(15), wo6);
  const { task_id } = assignWorkOrder(ctx('planner'), wo6, { technician_id: ids.u['tech.yousef'], planned_start: plus(-6), planned_end: plus(-4.5) });
  db.run('UPDATE tasks SET created_at = ? WHERE id = ?', plus(-8), task_id);
  const yousef = ctx('tech.yousef');
  const factory = db.get('SELECT lat, lng FROM branches WHERE id = ?', ids.b.factory);
  departTask(yousef, task_id, { client_ts: plus(-6.2) });
  arriveTask(yousef, task_id, { lat: factory.lat, lng: factory.lng + 0.0004, client_ts: plus(-5.7) });
  uploadAttachment(yousef, { entityType: 'task', entityId: task_id, kind: 'before', filename: 'mdb-before.jpg', mime: 'image/jpeg', data: TINY_JPEG });
  startTask(yousef, task_id, { diagnosis: 'Line 2 breaker overheating, loose terminal on phase B; insulation test OK.', client_ts: plus(-5.5) });
  addMaterial(yousef, wo6, { material_id: db.get(`SELECT id FROM materials WHERE code = 'BRK-32'`).id, qty: 1, task_id });
  uploadAttachment(yousef, { entityType: 'task', entityId: task_id, kind: 'after', filename: 'mdb-after.jpg', mime: 'image/jpeg', data: TINY_JPEG });
  completeTask(yousef, task_id, { notes: 'Replaced faulty 32A breaker, re-torqued terminals, load test OK.', client_ts: plus(-4.2) });
  approveCompletion(ctx('tl.elec'), wo6);
  confirmWorkOrder(ctx('req.factory'), wo6, { score: 5, comment: 'Fast and clean work.' });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const db = openDb(config.dbFile);
  if (db.get('SELECT 1 FROM roles LIMIT 1')) {
    console.log('Database already seeded:', config.dbFile);
  } else {
    seedReference(db);
    await seedDemo(db);
    console.log(`Seeded ${config.dbFile}. Demo users (password Passw0rd!): admin, req.redsea, req.tahlia, req.factory, req.hq, mm.manager, tl.hvac, tl.elec, tl.general, planner, procurement, finance, pm, exec, tech.imran, tech.bilal, tech.yousef, tech.rizwan, tech.joseph, tech.saeed`);
  }
  db.close();
}
