/**
 * Read-only access to persisted SAW ranks (saw_results) for the Customer module.
 * Exclusive to Branch Managers; rank is within the manager's own branch, using
 * the same ordering as GET /api/saw-results (score DESC, customer_id ASC).
 */

export const SAW_RANK_VIEW_ROLES = ['branch_manager'];

export function canViewCustomerSawRank(roleSlug) {
  return SAW_RANK_VIEW_ROLES.includes(String(roleSlug || ''));
}

/** Derived table: one row per ranked customer with branch-scoped rank. */
export const BRANCH_SAW_RANK_SUBQUERY = `
  SELECT sr.customer_id,
         sr.score::float AS score,
         sr.generated_at,
         ROW_NUMBER() OVER (
           PARTITION BY c2.branch_id
           ORDER BY sr.score DESC NULLS LAST, sr.customer_id ASC
         )::int AS branch_rank,
         COUNT(*) OVER (PARTITION BY c2.branch_id)::int AS branch_total
  FROM saw_results sr
  JOIN customers c2 ON c2.customer_id = sr.customer_id
  WHERE COALESCE(sr.days_overdue, 0) >= 0
`;

export function mapSawRankRow(row) {
  if (!row || row.branch_rank == null) return null;
  return {
    rank: Number(row.branch_rank),
    total: Number(row.branch_total),
    scope: 'branch',
    score: row.score != null ? Number(row.score) : null,
    generatedAt: row.generated_at || null,
  };
}

export async function loadCustomerSawRank(pool, customerId, { roleSlug } = {}) {
  if (!canViewCustomerSawRank(roleSlug)) return null;
  const { rows } = await pool.query(
    `SELECT * FROM (${BRANCH_SAW_RANK_SUBQUERY}) ranked WHERE customer_id = $1 LIMIT 1`,
    [customerId]
  );
  return mapSawRankRow(rows[0]);
}
