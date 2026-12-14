import { authorize, scopeFilter } from '../lib/rbac.js';
import { toSar } from '../lib/money.js';
import { names } from './common.js';

/** KPIs for managers and executives, limited to the caller's dashboard scope. */
export function dashboard(ctx, q = {}) {
  const { db, user } = ctx;
  authorize(user, 'dashboard.view');
  const f = scopeFilter(user, 'dashboard.view', { company: 'wo.company_id', branch: 'wo.branch_id', team: 'wo.team_id' });
  const fr = scopeFilter(user, 'dashboard.view', { company: 'r.company_id', branch: 'r.branch_id', team: 'r.team_id' });
  const from = q.from || new Date(Date.now() - 30 * 86400000).toISOString();
  const to = q.to || new Date(Date.now() + 86400000).toISOString();

  const reqByStatus = db.all(`SELECT status, COUNT(*) AS n FROM requests r WHERE ${fr.sql} AND r.created_at >= ? AND r.created_at < ? GROUP BY status`, ...fr.params, from, to);
  const woByStatus = db.all(`SELECT status, COUNT(*) AS n FROM work_orders wo WHERE ${f.sql} GROUP BY status`, ...f.params);
  const closed = db.get(`SELECT COUNT(*) AS n,
        SUM(CASE WHEN wo.completed_at <= wo.sla_due_at THEN 1 ELSE 0 END) AS within_sla,
        AVG((julianday(wo.completed_at) - julianday(wo.created_at)) * 24) AS avg_hours,
        SUM(wo.actual_cost) AS cost, SUM(wo.approved_budget) AS budget
      FROM work_orders wo WHERE ${f.sql} AND wo.status = 'closed' AND wo.closed_at >= ? AND wo.closed_at < ?`, ...f.params, from, to);
  const rating = db.get(`SELECT AVG(rt.score) AS avg, COUNT(*) AS n FROM ratings rt JOIN work_orders wo ON wo.id = rt.work_order_id
      WHERE ${f.sql} AND rt.at >= ? AND rt.at < ?`, ...f.params, from, to);
  const overdue = db.get(`SELECT COUNT(*) AS n FROM work_orders wo WHERE ${f.sql}
      AND wo.status IN ('open','scheduled','in_progress') AND wo.sla_due_at < ?`, ...f.params, new Date().toISOString()).n;
  const pendingOverruns = db.get(`SELECT COUNT(*) AS n FROM work_orders wo WHERE ${f.sql} AND wo.overrun_status = 'pending'`, ...f.params).n;
  const pendingApprovals = db.get(`SELECT COUNT(*) AS n FROM requests r WHERE ${fr.sql} AND r.status IN ('submitted','pending_finance','pending_pm')`, ...fr.params).n;

  const byBranch = db.all(`SELECT wo.branch_id, b.name_ar, b.name_en, b.name_ur, COUNT(*) AS total,
        SUM(CASE WHEN wo.status IN ('open','scheduled','in_progress','completed','pending_confirmation') THEN 1 ELSE 0 END) AS open,
        SUM(wo.actual_cost) AS cost, AVG(rt.score) AS rating
      FROM work_orders wo JOIN branches b ON b.id = wo.branch_id LEFT JOIN ratings rt ON rt.work_order_id = wo.id
      WHERE ${f.sql} AND wo.created_at >= ? AND wo.created_at < ? GROUP BY wo.branch_id ORDER BY total DESC`, ...f.params, from, to)
    .map((r) => ({ branch_id: r.branch_id, name: names(r), total: r.total, open: r.open, cost: toSar(r.cost || 0), rating: r.rating }));
  const byCategory = db.all(`SELECT wo.category_code, COUNT(*) AS n, SUM(wo.actual_cost) AS cost FROM work_orders wo
      WHERE ${f.sql} AND wo.created_at >= ? AND wo.created_at < ? GROUP BY wo.category_code ORDER BY n DESC`, ...f.params, from, to)
    .map((r) => ({ ...r, cost: toSar(r.cost || 0) }));
  const topAssets = db.all(`SELECT a.id, a.code, a.name, COUNT(*) AS n, SUM(wo.actual_cost) AS cost FROM work_orders wo JOIN assets a ON a.id = wo.asset_id
      WHERE ${f.sql} AND wo.created_at >= ? AND wo.created_at < ? GROUP BY a.id ORDER BY n DESC, cost DESC LIMIT 5`, ...f.params, from, to)
    .map((r) => ({ ...r, cost: toSar(r.cost || 0) }));
  const technicians = db.all(`SELECT u.id, u.full_name, COUNT(*) AS completed, AVG(rt.score) AS rating, SUM(le.minutes) AS minutes
      FROM tasks t JOIN users u ON u.id = t.assignee_id JOIN work_orders wo ON wo.id = t.work_order_id
      LEFT JOIN ratings rt ON rt.work_order_id = wo.id
      LEFT JOIN (SELECT task_id, SUM(minutes) AS minutes FROM labor_entries GROUP BY task_id) le ON le.task_id = t.id
      WHERE ${f.sql} AND t.status = 'completed' AND t.completed_at >= ? AND t.completed_at < ? GROUP BY u.id ORDER BY completed DESC LIMIT 10`, ...f.params, from, to);

  return {
    from, to,
    requests_by_status: Object.fromEntries(reqByStatus.map((r) => [r.status, r.n])),
    work_orders_by_status: Object.fromEntries(woByStatus.map((r) => [r.status, r.n])),
    closed: closed.n || 0,
    sla_compliance_pct: closed.n ? Math.round((closed.within_sla / closed.n) * 1000) / 10 : null,
    avg_resolution_hours: closed.avg_hours ? Math.round(closed.avg_hours * 10) / 10 : null,
    cost_actual: toSar(closed.cost || 0),
    cost_budget: toSar(closed.budget || 0),
    avg_rating: rating.avg ? Math.round(rating.avg * 10) / 10 : null,
    ratings: rating.n,
    overdue,
    pending_overruns: pendingOverruns,
    pending_approvals: pendingApprovals,
    by_branch: byBranch,
    by_category: byCategory,
    top_assets: topAssets,
    technicians,
  };
}
