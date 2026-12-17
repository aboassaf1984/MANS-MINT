import { forbidden } from './http.js';
import { modeAllowed } from '../db/rbac-defaults.js';

/**
 * Scope-based authorization.
 *
 * A user holds role assignments (user_roles), each bound to a scope:
 *   all | company:<id> | branch:<id> | team:<id>
 * A role grants permissions (role_permissions), each with a scope_mode:
 *   all      – unrestricted
 *   scope    – restricted to the scope of the role assignment
 *   own      – only records the user owns (requester_id / created_by)
 *   assigned – only records assigned to the user (technician tasks)
 * Both tables are editable by administrators, so permissions are configurable per role
 * and per scope. Every API handler calls `authorize()` / `scopeFilter()`: the UI only hides
 * what the API would refuse anyway.
 */
export function loadPrincipal(db, userId) {
  const user = db.get(`SELECT id, username, full_name, email, whatsapp, locale, calendar, company_id, home_branch_id,
      token_version, active FROM users WHERE id = ?`, userId);
  if (!user || !user.active) return null;
  const grants = db.all(`SELECT ur.role_code, ur.scope_type, ur.scope_id, rp.permission_code, rp.scope_mode
      FROM user_roles ur JOIN role_permissions rp ON rp.role_code = ur.role_code WHERE ur.user_id = ?`, userId)
    .filter((g) => modeAllowed(g.permission_code, g.scope_mode));
  const roles = db.all('SELECT role_code, scope_type, scope_id FROM user_roles WHERE user_id = ?', userId);
  // Branches served by each team in scope (team scope also covers team branches for branch-level data, e.g. assets).
  const teamIds = [...new Set(roles.filter((r) => r.scope_type === 'team').map((r) => r.scope_id))];
  const teamBranches = new Map();
  for (const t of teamIds) {
    teamBranches.set(t, new Set(db.all('SELECT DISTINCT branch_id FROM team_coverage WHERE team_id = ?', t).map((r) => r.branch_id)));
  }
  const memberTeams = db.all('SELECT team_id FROM team_members WHERE user_id = ?', userId).map((r) => r.team_id);
  return {
    ...user,
    roles,
    grants,
    teamBranches,
    memberTeams,
    perms: new Set(grants.map((g) => g.permission_code)),
  };
}

function grantCovers(p, g, res) {
  switch (g.scope_mode) {
    case 'all': return true;
    case 'own': return !!res && res.owner_id === p.id;
    case 'assigned': return !!res && Array.isArray(res.assignee_ids) && res.assignee_ids.includes(p.id);
    case 'scope': {
      if (!res) return false;
      switch (g.scope_type) {
        case 'all': return true;
        case 'company': return res.company_id === g.scope_id;
        case 'branch': return res.branch_id === g.scope_id;
        case 'team':
          if (res.team_id !== undefined && res.team_id !== null) return res.team_id === g.scope_id;
          return res.branch_id !== undefined && !!p.teamBranches.get(g.scope_id)?.has(res.branch_id);
        default: return false;
      }
    }
    default: return false;
  }
}

/** Does the principal hold `perm` at all (any scope)? */
export const has = (p, perm) => !!p && p.perms.has(perm);

/**
 * Does the principal hold `perm` for a resource?
 * res: { company_id, branch_id, team_id, owner_id, assignee_ids }
 */
export function can(p, perm, res) {
  if (!p) return false;
  for (const g of p.grants) if (g.permission_code === perm && grantCovers(p, g, res)) return true;
  return false;
}

export function authorize(p, perm, res) {
  if (res === undefined ? !has(p, perm) : !can(p, perm, res)) throw forbidden();
}

/**
 * Build a SQL predicate limiting a list query to rows the principal may see with `perm`.
 * cols: { company, branch, team, owner, assigned: (param placeholder) => sql }
 * Returns { sql, params }. With no grant, returns a predicate that matches nothing.
 */
export function scopeFilter(p, perm, cols) {
  const parts = []; const params = [];
  for (const g of p.grants) {
    if (g.permission_code !== perm) continue;
    if (g.scope_mode === 'all') return { sql: '1=1', params: [] };
    if (g.scope_mode === 'own' && cols.owner) { parts.push(`${cols.owner} = ?`); params.push(p.id); }
    if (g.scope_mode === 'assigned' && cols.assigned) { parts.push(cols.assigned('?')); params.push(p.id); }
    if (g.scope_mode === 'scope') {
      if (g.scope_type === 'all') return { sql: '1=1', params: [] };
      if (g.scope_type === 'company' && cols.company) { parts.push(`${cols.company} = ?`); params.push(g.scope_id); }
      if (g.scope_type === 'branch' && cols.branch) { parts.push(`${cols.branch} = ?`); params.push(g.scope_id); }
      if (g.scope_type === 'team') {
        if (cols.team) { parts.push(`${cols.team} = ?`); params.push(g.scope_id); }
        else if (cols.branch) { parts.push(`${cols.branch} IN (SELECT branch_id FROM team_coverage WHERE team_id = ?)`); params.push(g.scope_id); }
      }
    }
  }
  if (!parts.length) return { sql: '0=1', params: [] };
  return { sql: `(${parts.join(' OR ')})`, params };
}

/** Users holding a permission that covers a resource – used to pick notification recipients. */
export function usersWithPermission(db, perm, res) {
  const rows = db.all(`SELECT DISTINCT ur.user_id FROM user_roles ur
      JOIN role_permissions rp ON rp.role_code = ur.role_code
      JOIN users u ON u.id = ur.user_id AND u.active = 1
      WHERE rp.permission_code = ?`, perm);
  const out = [];
  for (const { user_id } of rows) {
    const p = loadPrincipal(db, user_id);
    if (p && can(p, perm, res)) out.push(user_id);
  }
  return out;
}
