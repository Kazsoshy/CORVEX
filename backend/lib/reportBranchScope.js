/**
 * Branch scope for the Reports & Analytics endpoints.
 *
 * - Branch roles (branch_manager, inventory_staff, ...) are ALWAYS pinned to their own branch.
 *   Any `branch_id` they send is ignored (never an error, never honored).
 * - super_admin / operating_manager have no branch of their own:
 *     no `branch_id` (or "all")  -> every branch, no filter. Never throws, never needs a branch.
 *     `branch_id=<id>`          -> that one branch; it must exist and be Active, else 400.
 *
 * "All branches" is deliberately an unfiltered org total: history that belongs to a branch that was
 * later deactivated stays in the total instead of silently disappearing. A single branch can only
 * be chosen while it is Active.
 */
import { isUnscoped } from '../middleware/auth.js';

const MAX_INT4 = 2147483647;

export async function resolveReportBranchScope(pool, user, rawBranch) {
  if (!isUnscoped(user)) {
    return {
      ok: true,
      mode: 'branch',
      branchScoped: true,
      bid: user?.branchId ?? null,
      branchName: null,
    };
  }

  const first = Array.isArray(rawBranch) ? rawBranch[0] : rawBranch;
  const raw = first == null ? '' : String(first).trim();
  if (raw === '' || raw.toLowerCase() === 'all') {
    return { ok: true, mode: 'all', branchScoped: false, bid: null, branchName: null };
  }

  if (!/^\d{1,10}$/.test(raw) || Number(raw) < 1 || Number(raw) > MAX_INT4) {
    return { ok: false, status: 400, message: 'Invalid branch.' };
  }
  const id = Number(raw);
  const result = await pool.query('SELECT id, name, status FROM branches WHERE id = $1', [id]);
  const row = result.rows[0];
  if (!row) return { ok: false, status: 400, message: 'Branch not found.' };
  if (String(row.status) !== 'Active') {
    return { ok: false, status: 400, message: 'Branch is not active.' };
  }
  return { ok: true, mode: 'branch', branchScoped: true, bid: id, branchName: row.name };
}

/** Shape echoed back to the client so the page can show which scope the numbers describe. */
export function describeReportScope(scope) {
  return {
    mode: scope.mode,
    branchId: scope.bid != null ? Number(scope.bid) : null,
    branchName: scope.branchName || null,
  };
}
