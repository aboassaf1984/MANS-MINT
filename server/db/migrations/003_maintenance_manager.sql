-- Built-in "Maintenance Manager" role for databases created before it existed.
-- On a brand-new database the roles table is still empty here; the seed adds the role later.
INSERT INTO roles (code, name_ar, name_en, name_ur, system)
SELECT 'maintenance_manager', 'مدير الصيانة', 'Maintenance Manager', 'مینٹیننس مینیجر', 1
WHERE EXISTS (SELECT 1 FROM roles) AND NOT EXISTS (SELECT 1 FROM roles WHERE code = 'maintenance_manager');

INSERT OR IGNORE INTO role_permissions (role_code, permission_code, scope_mode)
SELECT 'maintenance_manager', v.column1, v.column2
FROM (VALUES
  ('request.view', 'scope'),
  ('request.approve_team', 'scope'),
  ('wo.view', 'scope'),
  ('wo.assign', 'scope'),
  ('wo.add_material', 'scope'),
  ('wo.manage_costs', 'scope'),
  ('wo.approve_completion', 'scope'),
  ('wo.cancel', 'scope'),
  ('schedule.run', 'scope'),
  ('attendance.view', 'scope'),
  ('asset.view', 'scope'),
  ('asset.manage', 'scope'),
  ('dashboard.view', 'scope'),
  ('supplier.view', 'all'),
  ('quotation.view', 'all')
) AS v
JOIN permissions p ON p.code = v.column1
WHERE EXISTS (SELECT 1 FROM roles WHERE code = 'maintenance_manager');
