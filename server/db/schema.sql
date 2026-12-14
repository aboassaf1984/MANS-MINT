-- Maintenance Management module schema (SQLite).
-- Money is stored as INTEGER halalas (1 SAR = 100 halalas) to avoid float errors.
-- Timestamps are ISO-8601 UTC strings. Local time-of-day values ("HH:MM") are Asia/Riyadh.

-- ───────────── Shared master data (synced from the platform master-data service) ─────────────
CREATE TABLE companies (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL, name_en TEXT NOT NULL, name_ur TEXT,
  external_ref TEXT UNIQUE,
  source TEXT NOT NULL DEFAULT 'local',          -- local | master
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE branches (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  code TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL, name_en TEXT NOT NULL, name_ur TEXT,
  type TEXT NOT NULL CHECK (type IN ('shop','mall','factory','office','warehouse','showroom')),
  city TEXT,
  lat REAL, lng REAL,
  external_ref TEXT UNIQUE,
  source TEXT NOT NULL DEFAULT 'local',
  active INTEGER NOT NULL DEFAULT 1
);

-- Site opening hours (when the site is operating). weekday: 0=Sunday … 6=Saturday.
CREATE TABLE site_hours (
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time TEXT NOT NULL, end_time TEXT NOT NULL   -- end <= start means "crosses midnight"
);

-- Windows in which maintenance staff may access the site (e.g. malls: only after closing).
-- When a branch has access windows they replace opening hours for scheduling.
CREATE TABLE site_access_windows (
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time TEXT NOT NULL, end_time TEXT NOT NULL,
  note TEXT
);

CREATE TABLE travel_times (
  from_branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  to_branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  minutes INTEGER NOT NULL CHECK (minutes >= 0),
  PRIMARY KEY (from_branch_id, to_branch_id)
);

CREATE TABLE locations (
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  parent_id INTEGER REFERENCES locations(id),
  code TEXT NOT NULL,
  name_ar TEXT NOT NULL, name_en TEXT NOT NULL, name_ur TEXT,
  kind TEXT NOT NULL DEFAULT 'zone' CHECK (kind IN ('zone','floor','room','area')),
  external_ref TEXT UNIQUE,
  UNIQUE (branch_id, code)
);

CREATE TABLE skills (
  code TEXT PRIMARY KEY,
  name_ar TEXT NOT NULL, name_en TEXT NOT NULL, name_ur TEXT
);

CREATE TABLE asset_types (
  code TEXT PRIMARY KEY,
  name_ar TEXT NOT NULL, name_en TEXT NOT NULL, name_ur TEXT,
  default_skill TEXT REFERENCES skills(code)
);

CREATE TABLE assets (
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  location_id INTEGER REFERENCES locations(id),
  type_code TEXT NOT NULL REFERENCES asset_types(code),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  manufacturer TEXT, model TEXT, serial_no TEXT,
  install_date TEXT, warranty_until TEXT,
  status TEXT NOT NULL DEFAULT 'operational' CHECK (status IN ('operational','degraded','down','retired')),
  external_ref TEXT UNIQUE,
  project_ref TEXT,                              -- set when handed over by the Project Management module
  source TEXT NOT NULL DEFAULT 'local',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX idx_assets_branch ON assets(branch_id);

-- Read-only references to projects (owned by the Project Management module).
CREATE TABLE project_refs (
  ref TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT,
  updated_at TEXT NOT NULL
);

-- ───────────── People, roles and scopes ─────────────
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  email TEXT,
  whatsapp TEXT,                                 -- E.164, e.g. +9665XXXXXXXX
  locale TEXT NOT NULL DEFAULT 'ar' CHECK (locale IN ('ar','en','ur')),
  calendar TEXT NOT NULL DEFAULT 'both' CHECK (calendar IN ('gregory','islamic-umalqura','both')),
  company_id INTEGER REFERENCES companies(id),
  home_branch_id INTEGER REFERENCES branches(id),
  hourly_rate INTEGER,                           -- halalas per hour (technicians)
  notify_email INTEGER NOT NULL DEFAULT 1,
  notify_whatsapp INTEGER NOT NULL DEFAULT 1,
  token_version INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE roles (
  code TEXT PRIMARY KEY,
  name_ar TEXT NOT NULL, name_en TEXT NOT NULL, name_ur TEXT,
  system INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE permissions (
  code TEXT PRIMARY KEY,
  module TEXT NOT NULL
);

-- scope_mode decides how a granted permission is limited:
--   all      – everything
--   scope    – limited to the scope given on the user's role assignment (company/branch/team)
--   own      – only records the user created/owns
--   assigned – only records assigned to the user (technician tasks)
CREATE TABLE role_permissions (
  role_code TEXT NOT NULL REFERENCES roles(code) ON DELETE CASCADE,
  permission_code TEXT NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
  scope_mode TEXT NOT NULL CHECK (scope_mode IN ('all','scope','own','assigned')),
  PRIMARY KEY (role_code, permission_code)
);

CREATE TABLE teams (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  code TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL, name_en TEXT NOT NULL, name_ur TEXT,
  base_branch_id INTEGER REFERENCES branches(id),
  active INTEGER NOT NULL DEFAULT 1
);

-- A user can hold several roles, each bound to a scope.
CREATE TABLE user_roles (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_code TEXT NOT NULL REFERENCES roles(code),
  scope_type TEXT NOT NULL CHECK (scope_type IN ('all','company','branch','team')),
  scope_id INTEGER,
  UNIQUE (user_id, role_code, scope_type, scope_id)
);

CREATE TABLE team_members (
  team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, user_id)
);

-- Which team handles which branch (optionally per service category). Used to route requests.
CREATE TABLE team_coverage (
  id INTEGER PRIMARY KEY,
  team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  category_code TEXT REFERENCES service_categories(code),
  UNIQUE (team_id, branch_id, category_code)
);

CREATE TABLE technician_skills (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  skill_code TEXT NOT NULL REFERENCES skills(code),
  level INTEGER NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 5),
  PRIMARY KEY (user_id, skill_code)
);

CREATE TABLE technician_shifts (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time TEXT NOT NULL, end_time TEXT NOT NULL
);

CREATE TABLE technician_leave (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_at TEXT NOT NULL, to_at TEXT NOT NULL,
  reason TEXT
);

CREATE TABLE attendance (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('check_in','check_out')),
  at TEXT NOT NULL,                  -- when it happened on the device (may be earlier than received_at when offline)
  received_at TEXT NOT NULL,
  lat REAL, lng REAL,
  branch_id INTEGER REFERENCES branches(id),
  distance_m INTEGER,
  within_geofence INTEGER,
  op_id TEXT
);
CREATE INDEX idx_attendance_user ON attendance(user_id, at);

-- ───────────── Catalogues ─────────────
CREATE TABLE service_categories (
  code TEXT PRIMARY KEY,
  name_ar TEXT NOT NULL, name_en TEXT NOT NULL, name_ur TEXT,
  skill_code TEXT REFERENCES skills(code),
  default_minutes INTEGER NOT NULL DEFAULT 120
);

CREATE TABLE materials (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL, name_en TEXT NOT NULL, name_ur TEXT,
  unit TEXT NOT NULL DEFAULT 'pcs',
  unit_cost INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

-- ───────────── Requests and approvals ─────────────
CREATE TABLE requests (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  location_id INTEGER REFERENCES locations(id),
  asset_id INTEGER REFERENCES assets(id),
  category_code TEXT NOT NULL REFERENCES service_categories(code),
  priority TEXT NOT NULL CHECK (priority IN ('critical','high','medium','low')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('submitted','pending_finance','pending_pm','in_progress','closed','rejected','cancelled')),
  requester_id INTEGER NOT NULL REFERENCES users(id),
  team_id INTEGER REFERENCES teams(id),
  estimated_cost INTEGER,
  required_skill TEXT REFERENCES skills(code),
  estimated_minutes INTEGER,
  project_ref TEXT,                              -- optional link to a project (read-only reference)
  rejection_reason TEXT,
  sla_due_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_requests_branch ON requests(branch_id, status);
CREATE INDEX idx_requests_team ON requests(team_id, status);

CREATE TABLE request_approvals (
  id INTEGER PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  step TEXT NOT NULL CHECK (step IN ('team_leader','finance','projects_manager')),
  decision TEXT NOT NULL CHECK (decision IN ('approved','rejected')),
  actor_id INTEGER NOT NULL REFERENCES users(id),
  amount INTEGER,
  reason TEXT,
  at TEXT NOT NULL
);

-- ───────────── Work orders ─────────────
CREATE TABLE work_orders (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  request_id INTEGER NOT NULL UNIQUE REFERENCES requests(id),
  company_id INTEGER NOT NULL REFERENCES companies(id),
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  location_id INTEGER REFERENCES locations(id),
  asset_id INTEGER REFERENCES assets(id),
  team_id INTEGER REFERENCES teams(id),
  requester_id INTEGER NOT NULL REFERENCES users(id),
  category_code TEXT NOT NULL,
  priority TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','scheduled','in_progress','completed','pending_confirmation','closed','cancelled')),
  required_skill TEXT,
  estimated_minutes INTEGER NOT NULL DEFAULT 120,
  approved_budget INTEGER NOT NULL DEFAULT 0,    -- grows when overruns are approved
  actual_cost INTEGER NOT NULL DEFAULT 0,        -- cached SUM(cost_lines.amount)
  overrun_status TEXT NOT NULL DEFAULT 'none' CHECK (overrun_status IN ('none','pending','approved','rejected')),
  overrun_amount INTEGER,
  overrun_reason TEXT,
  planned_start TEXT, planned_end TEXT,
  sla_due_at TEXT,
  started_at TEXT, completed_at TEXT, completion_approved_at TEXT, closed_at TEXT,
  completion_notes TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX idx_wo_status ON work_orders(status);
CREATE INDEX idx_wo_branch ON work_orders(branch_id);
CREATE INDEX idx_wo_asset ON work_orders(asset_id);

CREATE TABLE tasks (
  id INTEGER PRIMARY KEY,
  work_order_id INTEGER NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  assignee_id INTEGER NOT NULL REFERENCES users(id),
  team_id INTEGER REFERENCES teams(id),
  status TEXT NOT NULL CHECK (status IN ('assigned','accepted','declined','in_progress','completed','reassigned','cancelled')),
  planned_start TEXT, planned_end TEXT,
  travel_minutes INTEGER,
  accepted_at TEXT, started_at TEXT, completed_at TEXT,
  progress_pct INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  decline_reason TEXT,
  assigned_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX idx_tasks_assignee ON tasks(assignee_id, status);
CREATE INDEX idx_tasks_wo ON tasks(work_order_id);

CREATE TABLE wo_materials (
  id INTEGER PRIMARY KEY,
  work_order_id INTEGER NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  task_id INTEGER REFERENCES tasks(id),
  material_id INTEGER REFERENCES materials(id),
  description TEXT,
  qty REAL NOT NULL CHECK (qty > 0),
  unit_cost INTEGER NOT NULL,
  added_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE labor_entries (
  id INTEGER PRIMARY KEY,
  work_order_id INTEGER NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  task_id INTEGER REFERENCES tasks(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  started_at TEXT NOT NULL, ended_at TEXT NOT NULL,
  minutes INTEGER NOT NULL CHECK (minutes >= 0),
  hourly_rate INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE cost_lines (
  id INTEGER PRIMARY KEY,
  work_order_id INTEGER NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('material','labor','vendor','other')),
  source_table TEXT, source_id INTEGER,
  description TEXT NOT NULL,
  amount INTEGER NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_cost_lines_wo ON cost_lines(work_order_id);

CREATE TABLE ratings (
  work_order_id INTEGER PRIMARY KEY REFERENCES work_orders(id) ON DELETE CASCADE,
  score INTEGER NOT NULL CHECK (score BETWEEN 1 AND 5),
  comment TEXT,
  rated_by INTEGER NOT NULL REFERENCES users(id),
  at TEXT NOT NULL
);

CREATE TABLE attachments (
  id INTEGER PRIMARY KEY,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('request','work_order','task','quotation')),
  entity_id INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'photo' CHECK (kind IN ('photo','before','after','document')),
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  storage_path TEXT NOT NULL,
  uploaded_by INTEGER NOT NULL REFERENCES users(id),
  op_id TEXT UNIQUE,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_attachments_entity ON attachments(entity_type, entity_id);

-- ───────────── Procurement (shared) ─────────────
CREATE TABLE suppliers (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL, name_en TEXT NOT NULL,
  vat_number TEXT, cr_number TEXT,
  phone TEXT, email TEXT,
  categories TEXT,                               -- comma separated service category codes
  rating REAL,
  external_ref TEXT UNIQUE,
  source TEXT NOT NULL DEFAULT 'local',
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE quotations (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  request_id INTEGER REFERENCES requests(id),
  work_order_id INTEGER REFERENCES work_orders(id),
  status TEXT NOT NULL CHECK (status IN ('draft','received','selected','rejected')),
  subtotal INTEGER NOT NULL DEFAULT 0,
  vat INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  valid_until TEXT,
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE quotation_lines (
  id INTEGER PRIMARY KEY,
  quotation_id INTEGER NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  qty REAL NOT NULL CHECK (qty > 0),
  unit_price INTEGER NOT NULL
);

CREATE TABLE material_orders (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  work_order_id INTEGER REFERENCES work_orders(id),
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  quotation_id INTEGER REFERENCES quotations(id),
  status TEXT NOT NULL CHECK (status IN ('requested','ordered','received','cancelled')),
  total INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

-- ───────────── Cross-cutting ─────────────
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  actor_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,                          -- e.g. request.create, request.approve, settings.update
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  before_json TEXT,
  after_json TEXT,
  ip TEXT
);
CREATE INDEX idx_audit_entity ON audit_log(entity_type, entity_id);
CREATE INDEX idx_audit_at ON audit_log(at);

CREATE TABLE notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('in_app','email','whatsapp')),
  template TEXT NOT NULL,
  params_json TEXT NOT NULL DEFAULT '{}',
  entity_type TEXT, entity_id INTEGER,
  status TEXT NOT NULL CHECK (status IN ('queued','sent','failed','skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  error TEXT,
  created_at TEXT NOT NULL, sent_at TEXT, read_at TEXT
);
CREATE INDEX idx_notifications_user ON notifications(user_id, channel, read_at);
CREATE INDEX idx_notifications_queue ON notifications(status, next_attempt_at);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL
);

CREATE TABLE sequences (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);

-- Transactional outbox: domain events for the Project Management module and other consumers.
CREATE TABLE outbox_events (
  id INTEGER PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  published_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_error TEXT
);

-- Inbound events already processed (idempotency for master-data sync).
CREATE TABLE inbox_events (
  event_id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  received_at TEXT NOT NULL,
  result TEXT
);

-- Offline operations already applied (idempotency for the technician offline queue).
CREATE TABLE client_ops (
  op_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  result_json TEXT,
  received_at TEXT NOT NULL
);
