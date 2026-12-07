import express from 'express';
import { requireRole, ROLE_SETS } from '../middleware/auth.js';
import { SAW_WEIGHTS, manilaDateString } from '../lib/sawCollection.js';
import {
  ensureSawResultsFreshForManilaDate,
  getSawRefreshState,
  isSawResultsStale,
} from '../lib/sawRefresh.js';

const router = express.Router();

/** Read roles for persisted SAW Results (collection priority). */
const SAW_READ_ROLES = [...ROLE_SETS.receipts, 'branch_manager'];
/** Org recompute / force refresh — never branch_manager. */
const SAW_RECOMPUTE_ROLES = ROLE_SETS.org;

const SAW_FROM = `
  FROM saw_results sr
  LEFT JOIN customers c ON c.customer_id = sr.customer_id
  LEFT JOIN branches b ON b.id = c.branch_id
  LEFT JOIN territories t ON t.territory_id = c.territory_id
  LEFT JOIN users mgr ON mgr.id = c.account_manager_id
`;

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/saw-results — Org SAW ranking (OM / super_admin); BM = own branch only
// Query: search, branch_id, page, limit
// ──────────────────────────────────────────────────────────────────────────────
router.get('/', requireRole(SAW_READ_ROLES), async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const actor = req.currentUser;
    const isBm = actor?.roleSlug === 'branch_manager';
    const {
      search,
      branch_id: branchId,
      page = 1,
      limit = 100,
      force_refresh: forceRefreshRaw,
    } = req.query;
    const forceRefreshRequested = ['1', 'true', 'yes'].includes(String(forceRefreshRaw || '').toLowerCase());
    const canForceRefresh = SAW_RECOMPUTE_ROLES.includes(String(actor?.roleSlug || ''));

    if (forceRefreshRequested && !canForceRefresh) {
      return res.status(403).json({
        success: false,
        message: 'Only Operating Managers can force an org-wide SAW recompute.',
      });
    }

    let refreshMeta = { refreshed: false, asOf: manilaDateString() };
    try {
      if ((forceRefreshRequested && canForceRefresh) || await isSawResultsStale(pool)) {
        refreshMeta = await ensureSawResultsFreshForManilaDate(pool, { force: true });
      } else {
        const state = await getSawRefreshState(pool);
        refreshMeta = {
          refreshed: false,
          asOf: state?.asOf || manilaDateString(),
          saved: state?.saved,
          completedAt: state?.completedAt || null,
        };
      }
    } catch (refreshErr) {
      console.warn('[SawResults] freshness refresh skipped:', refreshErr.message);
    }

    let scopedBranchId = null;
    if (isBm) {
      if (actor.branchId == null) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: no branch is assigned to this account.',
        });
      }
      const requested = branchId !== undefined && branchId !== '' && branchId !== 'all'
        ? Number(branchId)
        : null;
      if (requested != null && requested !== Number(actor.branchId)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: you can only access data for your assigned branch.',
        });
      }
      scopedBranchId = Number(actor.branchId);
    }

    const conditions = ['COALESCE(sr.days_overdue, 0) >= 0'];
    const params = [];
    let pIdx = 1;

    if (search) {
      conditions.push(`(
        c.first_name ILIKE $${pIdx}
        OR c.last_name ILIKE $${pIdx}
        OR CONCAT(COALESCE(c.first_name, ''), ' ', COALESCE(c.last_name, '')) ILIKE $${pIdx}
        OR b.name ILIKE $${pIdx}
        OR t.territory_name ILIKE $${pIdx}
      )`);
      params.push(`%${search}%`);
      pIdx += 1;
    }

    const selectedBranchId = scopedBranchId != null
      ? scopedBranchId
      : (branchId !== undefined && branchId !== '' && branchId !== 'all' ? Number(branchId) : null);
    let branchParamIndex = null;
    if (selectedBranchId != null) {
      branchParamIndex = pIdx;
      conditions.push(`c.branch_id = $${pIdx++}`);
      params.push(selectedBranchId);
    }

    const branchRankJoin = scopedBranchId != null
      ? `JOIN (
           SELECT sr2.result_id,
                  ROW_NUMBER() OVER (ORDER BY sr2.score DESC NULLS LAST, sr2.customer_id ASC) AS branch_rank
           FROM saw_results sr2
           JOIN customers c2 ON c2.customer_id = sr2.customer_id
           WHERE c2.branch_id = $${branchParamIndex}
             AND COALESCE(sr2.days_overdue, 0) >= 0
         ) br ON br.result_id = sr.result_id`
      : '';

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const filterParams = [...params];
    const offset = (Number(page) - 1) * Number(limit);
    const limitIdx = pIdx++;
    const offsetIdx = pIdx++;
    params.push(Number(limit), offset);

    const branchListSql = isBm
      ? `SELECT
           b.id AS branch_id,
           b.name AS branch_name,
           COUNT(sr.result_id)::int AS ranked_count,
           COALESCE(AVG(sr.score), 0)::float AS avg_score,
           COALESCE(MAX(sr.score), 0)::float AS top_score
         FROM branches b
         LEFT JOIN customers c ON c.branch_id = b.id
         LEFT JOIN saw_results sr ON sr.customer_id = c.customer_id
           AND COALESCE(sr.days_overdue, 0) >= 0
         WHERE b.id = $1
         GROUP BY b.id, b.name
         ORDER BY ranked_count DESC, b.name`
      : `SELECT
           b.id AS branch_id,
           b.name AS branch_name,
           COUNT(sr.result_id)::int AS ranked_count,
           COALESCE(AVG(sr.score), 0)::float AS avg_score,
           COALESCE(MAX(sr.score), 0)::float AS top_score
         FROM branches b
         LEFT JOIN customers c ON c.branch_id = b.id
         LEFT JOIN saw_results sr ON sr.customer_id = c.customer_id
           AND COALESCE(sr.days_overdue, 0) >= 0
         WHERE COALESCE(b.status, 'Active') = 'Active'
         GROUP BY b.id, b.name
         ORDER BY ranked_count DESC, b.name`;

    const [result, summaryResult, branchResult] = await Promise.all([
      pool.query(
        `SELECT
           sr.result_id,
           sr.customer_id,
           COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), 'Customer') AS customer_name,
           c.address,
           c.latitude,
           c.longitude,
           c.branch_id,
           b.name AS branch_name,
           t.territory_name,
           sr.outstanding_balance::float AS outstanding_balance,
           sr.days_overdue,
           sr.distance_km::float AS distance_km,
           sr.balance_norm::float AS balance_norm,
           sr.days_norm::float AS days_norm,
           sr.distance_norm::float AS distance_norm,
           sr.cohort_max_balance::float AS cohort_max_balance,
           sr.cohort_max_days,
           sr.cohort_min_distance::float AS cohort_min_distance,
           sr.weight_balance::float AS weight_balance,
           sr.weight_days::float AS weight_days,
           sr.weight_distance::float AS weight_distance,
           COALESCE(NULLIF(TRIM(mgr.full_name), ''), TRIM(CONCAT_WS(' ', mgr.first_name, mgr.last_name))) AS collector_name,
           sr.score::float AS score,
           ${scopedBranchId != null ? 'br.branch_rank' : 'sr.ranking'} AS ranking,
           sr.generated_at
         ${SAW_FROM}
         ${branchRankJoin}
         ${where}
         ORDER BY ${scopedBranchId != null
           ? 'br.branch_rank ASC'
           : 'sr.ranking ASC NULLS LAST, sr.score DESC NULLS LAST, sr.generated_at DESC'}
         LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        params
      ),
      pool.query(
        `SELECT
           COUNT(*)::int AS total,
           COALESCE(AVG(sr.score), 0)::float AS avg_score,
           COALESCE(MAX(sr.score), 0)::float AS top_score,
           COALESCE(MIN(sr.score), 0)::float AS low_score,
           MAX(sr.generated_at) AS last_generated_at,
           COUNT(DISTINCT c.branch_id)::int AS branches_covered,
           COUNT(*) FILTER (WHERE sr.balance_norm IS NULL)::int AS missing_factors
         ${SAW_FROM}
         ${where}`,
        filterParams
      ),
      pool.query(
        branchListSql,
        isBm ? [Number(actor.branchId)] : []
      ),
    ]);

    const summary = summaryResult.rows[0] || {};
    const workDate = refreshMeta.asOf || manilaDateString();
    const today = manilaDateString();
    const state = await getSawRefreshState(pool);
    return res.status(200).json({
      success: true,
      data: result.rows,
      count: result.rows.length,
      summary: {
        total: Number(summary.total) || 0,
        avgScore: Number(summary.avg_score) || 0,
        topScore: Number(summary.top_score) || 0,
        lowScore: Number(summary.low_score) || 0,
        lastGeneratedAt: summary.last_generated_at || state?.completedAt || null,
        calculatedFor: workDate,
        savedAt: state?.completedAt || summary.last_generated_at || null,
        isFreshToday: String(workDate).slice(0, 10) === today,
        branchesCovered: Number(summary.branches_covered) || 0,
        missingFactors: Number(summary.missing_factors) || 0,
      },
      byBranch: branchResult.rows.map((row) => ({
        branchId: Number(row.branch_id),
        branchName: row.branch_name,
        rankedCount: Number(row.ranked_count) || 0,
        avgScore: Number(row.avg_score) || 0,
        topScore: Number(row.top_score) || 0,
      })),
      weights: SAW_WEIGHTS,
      scope: isBm ? 'branch' : 'organization',
      branchId: scopedBranchId,
      meta: {
        branchLocked: isBm,
        allowRecompute: canForceRefresh,
        normalizationScope: 'org',
        normalizationNote:
          'Company-wide normalization — branch filters change the list, not the stored score.',
        refreshedOnOpen: Boolean(refreshMeta.refreshed),
      },
    });
  } catch (err) {
    console.error('[SawResults] GET / error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch SAW results.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// POST /api/saw-results/recompute — Org-wide SAW refresh (OM / super_admin only)
// ──────────────────────────────────────────────────────────────────────────────
router.post('/recompute', requireRole(SAW_RECOMPUTE_ROLES), async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const result = await ensureSawResultsFreshForManilaDate(pool, { force: true });

    return res.status(200).json({
      success: true,
      message: result.saved
        ? `Org SAW refreshed for ${result.saved} customer(s) across ${result.branches || 0} branch(es).`
        : 'No eligible customers for org SAW ranking.',
      meta: {
        asOf: result.asOf,
        stats: { branches: result.branches },
        saved: result.saved,
      },
    });
  } catch (err) {
    console.error('[SawResults] POST /recompute error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to recompute org SAW results.' });
  }
});

export default router;