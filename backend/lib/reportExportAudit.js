/**
 * Audit trail for exports from the Reports & Analytics page.
 * The server decides which branches an export covers (same resolver as the report endpoints), so the log can
 * never claim more or less than the caller is allowed to see. Only metadata is stored: who, which branches,
 * which tab, which date range, which format, how many rows and when (audit_logs.created_at). No row data.
 */
import { resolveReportBranchScope } from './reportBranchScope.js';
import { resolveReportsRange } from './reportsDateRange.js';
import { AUDIT_STATUS, writeAuditFromReq } from './auditLog.js';

export const EXPORT_TAB_LABELS = {
  collection: 'Collections',
  sales: 'Sales',
  delinquency: 'Delinquency',
  inventory: 'Inventory',
};

export const EXPORT_FORMATS = new Set(['pdf', 'excel']);
const MAX_ROWS = 1_000_000;

/** "All branches (Alpha, Beta) + Unassigned" or the single branch name. */
export async function describeExportBranches(pool, scope, user) {
  if (scope.mode === 'all') {
    const res = await pool.query('SELECT name, status FROM branches ORDER BY name');
    const names = res.rows.map((r) => (String(r.status) === 'Active' ? r.name : `${r.name} (deactivated)`));
    return {
      text: `All branches${names.length ? ` (${names.join(', ')})` : ''} + Unassigned`,
      branchId: null,
    };
  }
  if (scope.branchName) return { text: scope.branchName, branchId: scope.bid };
  // Branch roles: pinned to their own branch.
  const res = await pool.query('SELECT name FROM branches WHERE id = $1', [scope.bid ?? user?.branchId]);
  return { text: res.rows[0]?.name || `Branch ${scope.bid ?? user?.branchId ?? '?'}`, branchId: scope.bid ?? null };
}

/**
 * Validates the request and writes one audit_logs row.
 * @returns {Promise<{ ok: true } | { ok: false, status: number, message: string }>}
 */
export async function recordReportExport(pool, req) {
  const body = req.body || {};
  const tabLabel = EXPORT_TAB_LABELS[String(body.tab || '')];
  if (!tabLabel) return { ok: false, status: 400, message: 'Unknown report tab.' };
  const format = String(body.format || '');
  if (!EXPORT_FORMATS.has(format)) return { ok: false, status: 400, message: 'Unknown export format.' };
  const rowCount = Number(body.rows);
  if (!Number.isInteger(rowCount) || rowCount < 0 || rowCount > MAX_ROWS) {
    return { ok: false, status: 400, message: 'rows must be a whole number.' };
  }
  const detail = body.detail == null ? '' : String(body.detail).replace(/[^\p{L}\p{N} \-–·/()]/gu, '').slice(0, 60);
  // Active on-screen filters of a drill-down export (status, agent, day, search text): plain text only, never row data.
  const filters = body.filters == null ? '' : String(body.filters).replace(/[^\p{L}\p{N} \-–·/();:]/gu, '').slice(0, 120);

  const user = req.currentUser;
  const scope = await resolveReportBranchScope(pool, user, body.branch_id);
  if (!scope.ok) return { ok: false, status: scope.status, message: scope.message };
  const resolved = resolveReportsRange({ preset: body.preset, from: body.from, to: body.to });
  if (resolved.error) return { ok: false, status: 400, message: resolved.error };

  const branches = await describeExportBranches(pool, scope, user);
  const label = detail ? `${tabLabel} report — ${detail}` : `${tabLabel} report`;
  await writeAuditFromReq(pool, req, {
    module: 'Reports & Analytics',
    activity: `Exported ${label}`,
    action: `Exported ${label}`,
    status: AUDIT_STATUS.EXPORTED,
    description: `Exported ${label} as ${format === 'pdf' ? 'PDF' : 'Excel'}. `
      + `Branches: ${branches.text}. Date range: ${resolved.start} to ${resolved.end}.`
      + `${filters ? ` Filters: ${filters}.` : ''} Rows: ${rowCount}.`,
    affectedRecord: `report:${body.tab}`,
    branchId: branches.branchId,
  });
  return { ok: true };
}
