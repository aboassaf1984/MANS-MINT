-- Field execution detail, crews, attendance selfies, manual availability and AI suggestions.

-- Tasks: crew role and the on-site timeline (on the way → arrived → diagnosed/started → completed).
ALTER TABLE tasks ADD COLUMN role TEXT NOT NULL DEFAULT 'lead' CHECK (role IN ('lead','helper'));
ALTER TABLE tasks ADD COLUMN departed_at TEXT;
ALTER TABLE tasks ADD COLUMN arrived_at TEXT;
ALTER TABLE tasks ADD COLUMN arrival_lat REAL;
ALTER TABLE tasks ADD COLUMN arrival_lng REAL;
ALTER TABLE tasks ADD COLUMN arrival_distance_m INTEGER;
ALTER TABLE tasks ADD COLUMN diagnosis TEXT;

-- Manual availability set by the maintenance manager (overrides the automatic status).
ALTER TABLE users ADD COLUMN availability TEXT NOT NULL DEFAULT 'auto' CHECK (availability IN ('auto','unavailable'));
ALTER TABLE users ADD COLUMN availability_note TEXT;
ALTER TABLE users ADD COLUMN availability_until TEXT;

-- AI triage suggestion stored with the request (JSON), never applied without a person.
ALTER TABLE requests ADD COLUMN ai_triage TEXT;
ALTER TABLE requests ADD COLUMN ai_triage_at TEXT;

-- Attendance selfie on site.
ALTER TABLE attendance ADD COLUMN photo_id INTEGER;

-- Attachments may now belong to attendance records (selfies); rebuild to widen the CHECK constraints.
CREATE TABLE attachments_new (
  id INTEGER PRIMARY KEY,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('request','work_order','task','quotation','attendance')),
  entity_id INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'photo' CHECK (kind IN ('photo','before','after','document','selfie')),
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  storage_path TEXT NOT NULL,
  uploaded_by INTEGER NOT NULL REFERENCES users(id),
  op_id TEXT UNIQUE,
  created_at TEXT NOT NULL
);
INSERT INTO attachments_new SELECT id, entity_type, entity_id, kind, filename, mime, size, storage_path, uploaded_by, op_id, created_at FROM attachments;
DROP TABLE attachments;
ALTER TABLE attachments_new RENAME TO attachments;
CREATE INDEX idx_attachments_entity ON attachments(entity_type, entity_id);
