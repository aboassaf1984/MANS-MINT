// Default roles and permission matrix. Loaded by the seed; afterwards administrators edit
// it in Settings → Roles & permissions (stored in role_permissions). Scope modes:
//   all | scope (role assignment's company/branch/team) | own | assigned

export const PERMISSIONS = {
  requests: ['request.create', 'request.view', 'request.cancel', 'request.approve_team', 'request.approve_finance', 'request.approve_pm'],
  work_orders: ['wo.view', 'wo.assign', 'wo.add_material', 'wo.manage_costs', 'wo.approve_completion', 'wo.approve_overrun', 'wo.confirm', 'wo.cancel', 'schedule.run'],
  field: ['task.update', 'attendance.record', 'attendance.view'],
  assets: ['asset.view', 'asset.manage'],
  procurement: ['supplier.view', 'supplier.manage', 'quotation.view', 'quotation.manage', 'material_order.manage'],
  reporting: ['dashboard.view'],
  admin: ['settings.manage', 'roles.manage', 'users.manage', 'masterdata.manage', 'audit.view', 'integration.view'],
};

// Which scope modes make sense for each permission. Anything else is refused when saving and ignored
// at runtime (e.g. "own" on request.create would let a user create requests for any branch).
const GLOBAL = ['all'];
export const PERMISSION_MODES = {
  'request.create': ['all', 'scope'],
  'request.view': ['all', 'scope', 'own'],
  'request.cancel': ['all', 'scope', 'own'],
  'request.approve_team': ['all', 'scope'],
  'request.approve_finance': ['all', 'scope'],
  'request.approve_pm': ['all', 'scope'],
  'wo.view': ['all', 'scope', 'own', 'assigned'],
  'wo.assign': ['all', 'scope'],
  'wo.add_material': ['all', 'scope', 'assigned'],
  'wo.manage_costs': ['all', 'scope'],
  'wo.approve_completion': ['all', 'scope'],
  'wo.approve_overrun': ['all', 'scope'],
  'wo.confirm': ['all', 'scope', 'own'],
  'wo.cancel': ['all', 'scope'],
  'schedule.run': ['all', 'scope'],
  'task.update': ['all', 'scope', 'assigned'],
  'attendance.record': GLOBAL,
  'attendance.view': ['all', 'scope'],
  'asset.view': ['all', 'scope'],
  'asset.manage': ['all', 'scope'],
  'dashboard.view': ['all', 'scope'],
  'supplier.view': GLOBAL, 'supplier.manage': GLOBAL, 'quotation.view': GLOBAL, 'quotation.manage': GLOBAL,
  'material_order.manage': GLOBAL,
  'settings.manage': GLOBAL, 'roles.manage': GLOBAL, 'users.manage': GLOBAL, 'masterdata.manage': GLOBAL,
  'audit.view': GLOBAL, 'integration.view': GLOBAL,
};
export const modeAllowed = (perm, mode) => (PERMISSION_MODES[perm] || ['all', 'scope', 'own', 'assigned']).includes(mode);

export const ROLES = [
  { code: 'requester', name_ar: 'مقدم طلب', name_en: 'Requester', name_ur: 'درخواست گزار' },
  { code: 'maintenance_manager', name_ar: 'مدير الصيانة', name_en: 'Maintenance Manager', name_ur: 'مینٹیننس مینیجر' },
  { code: 'team_leader', name_ar: 'قائد فريق', name_en: 'Team Leader', name_ur: 'ٹیم لیڈر' },
  { code: 'planner', name_ar: 'مخطط / موزع', name_en: 'Planner / Dispatcher', name_ur: 'پلانر / ڈسپیچر' },
  { code: 'technician', name_ar: 'فني', name_en: 'Technician', name_ur: 'ٹیکنیشن' },
  { code: 'procurement', name_ar: 'مشتريات', name_en: 'Procurement', name_ur: 'خریداری' },
  { code: 'finance', name_ar: 'مالية', name_en: 'Finance', name_ur: 'مالیات' },
  { code: 'projects_manager', name_ar: 'مدير المشاريع', name_en: 'Projects Manager', name_ur: 'پروجیکٹس مینیجر' },
  { code: 'executive', name_ar: 'تنفيذي', name_en: 'Executive', name_ur: 'ایگزیکٹو' },
  { code: 'admin', name_ar: 'مسؤول النظام', name_en: 'System Administrator', name_ur: 'سسٹم ایڈمنسٹریٹر' },
];

export const ROLE_PERMISSIONS = {
  // Shop / branch / department / company managers: own-branch requests only (scope = their branch or company).
  requester: {
    'request.create': 'scope', 'request.view': 'scope', 'request.cancel': 'own',
    'wo.view': 'scope', 'wo.confirm': 'scope', 'asset.view': 'scope',
  },
  // Head of maintenance: everything a team leader does, for every team (given with scope "all"),
  // plus asset management. No finance / projects approvals and no system administration.
  maintenance_manager: {
    'request.view': 'scope',
    'request.approve_team': 'scope',
    'wo.view': 'scope',
    'wo.assign': 'scope',
    'wo.add_material': 'scope',
    'wo.manage_costs': 'scope',
    'wo.approve_completion': 'scope',
    'wo.cancel': 'scope',
    'schedule.run': 'scope',
    'attendance.view': 'scope',
    'asset.view': 'scope',
    'asset.manage': 'scope',
    'dashboard.view': 'scope',
    'supplier.view': 'all',
    'quotation.view': 'all',
  },
  team_leader: {
    'request.view': 'scope', 'request.approve_team': 'scope',
    'wo.view': 'scope', 'wo.assign': 'scope', 'wo.add_material': 'scope', 'wo.manage_costs': 'scope',
    'wo.approve_completion': 'scope', 'wo.cancel': 'scope', 'schedule.run': 'scope',
    'attendance.view': 'scope', 'asset.view': 'scope', 'dashboard.view': 'scope',
    'supplier.view': 'all', 'quotation.view': 'all',
  },
  planner: {
    'request.view': 'all', 'wo.view': 'all', 'wo.assign': 'all', 'schedule.run': 'all',
    'attendance.view': 'all', 'asset.view': 'all', 'dashboard.view': 'all',
  },
  technician: {
    'wo.view': 'assigned', 'task.update': 'assigned', 'wo.add_material': 'assigned', 'attendance.record': 'all',
  },
  procurement: {
    'request.view': 'all', 'wo.view': 'all', 'wo.manage_costs': 'all',
    'supplier.view': 'all', 'supplier.manage': 'all', 'quotation.view': 'all', 'quotation.manage': 'all', 'material_order.manage': 'all',
  },
  finance: {
    'request.view': 'all', 'request.approve_finance': 'scope', 'wo.view': 'all', 'dashboard.view': 'all',
    'supplier.view': 'all', 'quotation.view': 'all',
  },
  projects_manager: {
    'request.view': 'all', 'request.approve_pm': 'scope', 'wo.view': 'all', 'wo.approve_overrun': 'scope',
    'dashboard.view': 'all', 'asset.view': 'all', 'supplier.view': 'all', 'quotation.view': 'all',
  },
  executive: {
    'request.view': 'scope', 'wo.view': 'scope', 'asset.view': 'scope', 'dashboard.view': 'scope',
  },
  admin: Object.fromEntries(Object.values(PERMISSIONS).flat().map((p) => [p, 'all'])),
};
