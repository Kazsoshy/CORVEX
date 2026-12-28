import express from 'express';
import { requireAuth, requireRole, requireAssignedBranch, isUnscoped, ROLE_SETS } from '../middleware/auth.js';
import { stripMapPayloadForOrgViewer } from '../lib/mapPayloadPrivacy.js';
import { loadDelinquencyMapMetrics } from '../lib/branchReports.js';
import {
  computeCollectorSawPriority,
  previewCollectionRoute,
  assignCollectionVisits,
  unpublishCollectionVisits,
  rebookIncompleteCollectionVisits,
  assignSpotCashPickupVisit,
  getCollectionAssignmentsForDate,
  loadDispatchRosterSawHints,
  mapSawPriorityRow,
  buildVisitReasons,
  suggestCollectorsForSpotCashPickups,
} from '../lib/sawCollectionData.js';
import { daysOverdueFromDueDate, manilaDateString } from '../lib/sawCollection.js';
import { buildCollectorSawRoad } from '../lib/sawRoad.js';
import {
  notifyAreaScheduleAssigned,
  notifyFarReopenedToSalesAgent,
  notifyFarReviewDecisionToSalesAgent,
  notifyScheduleAssigned,
} from '../lib/operationalNotifications.js';
import { loadBranchDashboardAnalytics } from '../lib/branchManagerDashboardAnalytics.js';
import {
  AREA_ASSIGNMENT_FROM,
  AREA_ASSIGNMENT_SELECT,
  AREA_ASSIGNMENT_STATUSES,
  discoverAreaCustomers,
  expireStaleAssignments,
  findAreaAssignmentConflicts,
  isValidDate,
  loadAssignmentProducts,
  positiveInteger,
  withProducts,
} from '../lib/salesAreaAssignments.js';
import { AUDIT_STATUS, writeAuditFromReq } from '../lib/auditLog.js';
import {
  OVERDUE_CUSTOMER_SQL as OVERDUE_CUSTOMER,
  paymentStandingFromFlags,
} from '../lib/customerStanding.js';
import {
  FAR_FROM_SQL,
  FAR_SELECT_COLUMNS,
  FAR_WORK_DATE_SQL,
  FAR_REVIEW_STATUSES,
  isFarEditableNow,
  mapFarRow,
} from '../lib/fieldActivityReports.js';
import { loadStaffPerformance } from '../lib/staffPerformance.js';
import { loadStaffPerformanceScorecard } from '../lib/staffPerformanceScorecard.js';
import {
  loadStaffPerformanceTargets,
  saveStaffPerformanceTargets,
  staffPerfTargetSettingKey,
  validateStaffPerformanceTargets,
} from '../lib/staffPerformanceTargets.js';
import {
  assertBranchCollector,
  findOverlappingActiveCoverage,
  parseCoverageDate,
  suggestCoveringCollectors,
} from '../lib/collectorCoverage.js';
import {
  listTerritoriesForCollector,
  listCollectorsForTerritory,
  loadTerritoriesByCollectorIds,
  replaceCollectorTerritories,
  replaceTerritoryCollectors,
} from '../lib/collectorTerritoryStaffing.js';
import { insertUserNotification } from '../lib/creditInvestigationNotifications.js';
import {
  applyCollectionPayment,
  assertBranchOfficeCustomer,
} from '../lib/collectionPayment.js';
import { notifyCustomerPaymentEvent } from '../lib/customerNotifications.js';
import { notifyRouteCompletedIfDone } from '../lib/operationalNotifications.js';

const router = express.Router();
router.use(requireRole(ROLE_SETS.branchOps), requireAssignedBranch);

function scopeUser(user) {
  const branchScoped = user.branchId != null && !isUnscoped(user);
  return { branchScoped, bid: user.branchId };
}

async function assertStaffInBranch(pool, user, staffId, roleSlug) {
  const { branchScoped, bid } = scopeUser(user);
  const params = [staffId, roleSlug];
  // Branch isolation is mandatory. Status is not required here so BM can open
  // Inactive collectors on the dispatch roster (assignment APIs still validate).
  let sql = `SELECT u.id, u.status FROM users u JOIN roles r ON r.role_id = u.role_id
             WHERE u.id = $1 AND r.slug = $2`;
  if (branchScoped) {
    sql += ' AND u.branch_id = $3';
    params.push(bid);
  }
  const found = await pool.query(sql, params);
  return found.rows.length > 0;
}

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/branch-manager/analytics
// Branch Manager Dashboard command-center payload (authorized branch only)
// ──────────────────────────────────────────────────────────────────────────────
router.get('/analytics', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped, bid } = scopeUser(user);

    if (!branchScoped || bid == null) {
      return res.status(403).json({ success: false, message: 'Assigned branch required.' });
    }

    const data = await loadBranchDashboardAnalytics(pool, bid, {
      from: req.query.from,
      to: req.query.to,
      preset: req.query.preset,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    if (err?.status === 400) {
      return res.status(400).json({ success: false, message: err.message });
    }
    console.error('[Branch Manager] GET /analytics error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch analytics.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/branch-manager/staff
// Returns staff (collectors and sales agents) for the branch with real metrics
// ──────────────────────────────────────────────────────────────────────────────
router.get('/staff', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;

    const { branchScoped: isBranchScoped, bid } = scopeUser(user);
    const dispatchDate = String(req.query.date || req.query.scheduled_date || manilaDateString()).slice(0, 10);
    await expireStaleAssignments(pool, isBranchScoped ? { branchId: bid } : {});

    // Collectors + Sales Agents: include Active/Inactive for dispatch roster filters.
    const result = await pool.query(
      `SELECT u.id, u.first_name, u.last_name, u.email, u.status, u.phone, u.employee_id,
              u.created_at, u.branch_id, b.name AS branch_name,
              r.slug AS role_slug
       FROM users u
       JOIN roles r ON u.role_id = r.role_id
       LEFT JOIN branches b ON b.id = u.branch_id
       WHERE r.slug IN ('collector', 'sales_staff')
         ${isBranchScoped ? 'AND u.branch_id = $1' : ''}
       ORDER BY r.slug, u.first_name`,
      isBranchScoped ? [bid] : []
    );

    const collectorUserRows = result.rows.filter((u) => u.role_slug === 'collector');
    const territoriesByCollector = await loadTerritoriesByCollectorIds(
      pool,
      collectorUserRows.map((u) => u.id)
    );

    const collectors = await Promise.all(
      collectorUserRows.map(async (u) => {
        const [visitsResult, collectionsResult, bookResult, todayRouteResult, unavailResult, coverAsPrimary, coverAsCovering] = await Promise.all([
          pool.query(
            `SELECT
               COUNT(*) AS assigned,
               COUNT(*) FILTER (WHERE status = 'Completed') AS visited,
               COUNT(*) FILTER (WHERE status = 'Pending') AS pending,
               COUNT(*) FILTER (WHERE status = 'Pending' AND scheduled_date < CURRENT_DATE) AS missed
             FROM field_visits
             WHERE user_id = $1`,
            [u.id]
          ),
          pool.query(
            `SELECT
               COALESCE(SUM(amount), 0) AS total_collected,
               COUNT(*) FILTER (WHERE status = 'Completed') AS completed_count
             FROM collection_payment
             WHERE collector_id = $1 AND status = 'Completed'`,
            [u.id]
          ),
          pool.query(
            `SELECT COUNT(*)::int AS book_size
             FROM customers
             WHERE account_manager_id = $1 AND status = 'Active'`,
            [u.id]
          ),
          pool.query(
            `SELECT
               COUNT(*)::int AS stops,
               COUNT(*) FILTER (WHERE status = 'Completed')::int AS completed,
               COUNT(*) FILTER (WHERE status = 'Pending')::int AS remaining
             FROM field_visits
             WHERE user_id = $1
               AND visit_type = 'Collection'
               AND scheduled_date = $2::date`,
            [u.id, dispatchDate]
          ),
          pool.query(
            `SELECT unavailability_id, start_date::text AS start_date, end_date::text AS end_date,
                    status, source, reason
             FROM collector_unavailability
             WHERE collector_id = $1
               AND status IN ('Requested', 'Confirmed')
               AND start_date <= $2::date
               AND end_date >= $2::date
             ORDER BY CASE status WHEN 'Confirmed' THEN 0 ELSE 1 END, unavailability_id
             LIMIT 3`,
            [u.id, dispatchDate]
          ),
          pool.query(
            `SELECT coverage_id, covering_collector_id,
                    start_date::text AS start_date, end_date::text AS end_date
             FROM collector_book_coverage
             WHERE primary_collector_id = $1 AND status = 'Active'
               AND start_date <= $2::date AND end_date >= $2::date
             LIMIT 3`,
            [u.id, dispatchDate]
          ),
          pool.query(
            `SELECT coverage_id, primary_collector_id,
                    start_date::text AS start_date, end_date::text AS end_date
             FROM collector_book_coverage
             WHERE covering_collector_id = $1 AND status = 'Active'
               AND start_date <= $2::date AND end_date >= $2::date
             LIMIT 3`,
            [u.id, dispatchDate]
          ),
        ]);

        const visits = visitsResult.rows[0];
        const collections = collectionsResult.rows[0];
        const assigned = Number(visits.assigned) || 0;
        const visited = Number(visits.visited) || 0;
        const compliance = assigned > 0 ? Math.round((visited / assigned) * 100) : 0;
        const recovery = assigned > 0 ? Math.round((Number(collections.completed_count) / assigned) * 100) : 0;
        const todayStops = Number(todayRouteResult.rows[0]?.stops) || 0;
        const todayCompleted = Number(todayRouteResult.rows[0]?.completed) || 0;
        const todayRemaining = Number(todayRouteResult.rows[0]?.remaining) || 0;
        const manilaToday = manilaDateString();
        let todayRouteStatus = 'No Route';
        if (todayStops > 0 && todayRemaining === 0) todayRouteStatus = 'Completed';
        else if (todayStops > 0 && todayCompleted > 0) todayRouteStatus = 'In Progress';
        else if (todayStops > 0) todayRouteStatus = 'Published';
        if (dispatchDate < manilaToday && todayStops > 0 && todayRemaining > 0) {
          todayRouteStatus = 'Needs Attention';
        }

        const territories = territoriesByCollector.get(Number(u.id)) || [];

        return {
          id: String(u.id),
          name: `${u.first_name} ${u.last_name}`,
          email: u.email || null,
          phone: u.phone || null,
          employeeCode: u.employee_id || null,
          status: u.status || 'Active',
          branchId: u.branch_id ?? null,
          branchName: u.branch_name || null,
          joinedAt: u.created_at || null,
          accountBookSize: Number(bookResult.rows[0]?.book_size) || 0,
          dispatchDate,
          todayRouteStatus,
          todayStops,
          todayCompleted,
          todayRemaining,
          unavailable: (unavailResult.rows || []).some((r) => r.status === 'Confirmed'),
          unavailabilityRequested: (unavailResult.rows || []).some((r) => r.status === 'Requested'),
          unavailability: unavailResult.rows || [],
          coveredBy: coverAsPrimary.rows || [],
          coveringFor: coverAsCovering.rows || [],
          territories,
          needsAttention: todayRouteStatus === 'Needs Attention'
            || (unavailResult.rows || []).some((r) => r.status === 'Requested'),
          hasMapStops: todayStops > 0,
          // Legacy lifetime fields kept for Scorecards / older consumers
          accountsAssigned: assigned,
          accountsVisited: visited,
          accountsPending: Number(visits.pending) || 0,
          complianceScore: compliance,
          collectionAmount: Number(collections.total_collected),
          recoveryRate: recovery,
          missedVisits: Number(visits.missed) || 0,
          collectionSuccessRate: compliance,
          route: [],
          missedAccounts: [],
        };
      })
    );

    const salesAgents = await Promise.all(
      result.rows.filter((u) => u.role_slug === 'sales_staff').map(async (u) => {
        const [
          bookResult,
          areaTodayResult,
          productsTodayResult,
          salesTodayResult,
          dayVisitsResult,
          lifetimeVisits,
          lifetimeSales,
          newCustResult,
        ] = await Promise.all([
          pool.query(
            `SELECT COUNT(*)::int AS book_size
             FROM customers
             WHERE assigned_sales_agent_id = $1
               AND status = 'Active'
               AND ($2::int IS NULL OR branch_id = $2)`,
            [u.id, u.branch_id]
          ),
          pool.query(
            `SELECT
               COUNT(*)::int AS areas,
               COUNT(*) FILTER (WHERE status = 'Done')::int AS done,
               COUNT(*) FILTER (WHERE status = 'In Progress')::int AS in_progress,
               COUNT(*) FILTER (WHERE status = 'Assigned')::int AS assigned,
               COUNT(*) FILTER (WHERE status = 'Not Started')::int AS not_started,
               COUNT(*) FILTER (WHERE status = 'Incomplete')::int AS incomplete,
               COALESCE(
                 STRING_AGG(area_name, ', ' ORDER BY assignment_id)
                   FILTER (WHERE area_name IS NOT NULL AND BTRIM(area_name) <> ''),
                 ''
               ) AS area_names,
               COALESCE(
                 STRING_AGG(DISTINCT territory_id::text, ',')
                   FILTER (WHERE territory_id IS NOT NULL),
                 ''
               ) AS territory_ids
             FROM sales_area_assignments
             WHERE sales_agent_id = $1
               AND work_date <= $2::date
               AND COALESCE(end_date, work_date) >= $2::date`,
            [u.id, dispatchDate]
          ),
          pool.query(
            `SELECT COUNT(DISTINCT sap.product_id)::int AS product_count
             FROM sales_area_assignments saa
             JOIN sales_area_assignment_products sap ON sap.assignment_id = saa.assignment_id
             WHERE saa.sales_agent_id = $1
               AND saa.work_date <= $2::date
               AND COALESCE(saa.end_date, saa.work_date) >= $2::date`,
            [u.id, dispatchDate]
          ),
          pool.query(
            `SELECT
               COUNT(*)::int AS sales_count,
               COALESCE(SUM(total_amount), 0)::float AS sales_amount
             FROM sales_invoices
             WHERE sales_agent_id = $1
               AND invoices_date = $2::date
               AND status IN ('Pending Review', 'Confirmed')`,
            [u.id, dispatchDate]
          ),
          pool.query(
            `SELECT
               COUNT(*) FILTER (WHERE visit_type = 'Sales')::int AS visits_planned,
               COUNT(*) FILTER (WHERE visit_type = 'Sales' AND status = 'Completed')::int AS visits_completed_today
             FROM field_visits
             WHERE user_id = $1
               AND scheduled_date = $2::date`,
            [u.id, dispatchDate]
          ),
          pool.query(
            `SELECT
               COUNT(DISTINCT customer_id) AS customers_assigned,
               COUNT(*) FILTER (WHERE visit_type = 'Sales') AS total_assigned,
               COUNT(*) FILTER (WHERE status = 'Completed' AND visit_type = 'Sales') AS visits_completed
             FROM field_visits
             WHERE user_id = $1`,
            [u.id]
          ),
          pool.query(
            `SELECT
               COUNT(*) AS sales_logged,
               COALESCE(SUM(total_amount), 0) AS total_sales_amount
             FROM sales_invoices
             WHERE sales_agent_id = $1
               AND status IN ('Pending Review', 'Confirmed')`,
            [u.id]
          ),
          pool.query(
            `SELECT COUNT(*)::int AS count FROM customers
             WHERE assigned_sales_agent_id = $1
               AND created_at >= CURRENT_DATE - INTERVAL '30 days'`,
            [u.id]
          ),
        ]);

        const areas = Number(areaTodayResult.rows[0]?.areas) || 0;
        const areasDone = Number(areaTodayResult.rows[0]?.done) || 0;
        const areasInProgress = Number(areaTodayResult.rows[0]?.in_progress) || 0;
        const areasNotStarted = Number(areaTodayResult.rows[0]?.not_started) || 0;
        const areasIncomplete = Number(areaTodayResult.rows[0]?.incomplete) || 0;
        const manilaToday = manilaDateString();
        let workStatus = 'Unassigned';
        if (areas > 0 && areasDone === areas) workStatus = 'Completed';
        else if (areasInProgress > 0) workStatus = 'In Progress';
        else if (areas > 0 && areasIncomplete === areas) workStatus = 'Incomplete';
        else if (areas > 0 && areasNotStarted === areas) workStatus = 'Not Started';
        else if (areas > 0 && areasIncomplete > 0 && areasDone + areasIncomplete + areasNotStarted === areas) {
          workStatus = 'Incomplete';
        } else if (areas > 0) workStatus = 'Assigned';
        if (areasIncomplete > 0 && areasDone < areas && workStatus !== 'Incomplete') {
          workStatus = 'Needs Attention';
        } else if (dispatchDate < manilaToday && areas > 0 && areasDone < areas
          && areasIncomplete === 0 && areasNotStarted === 0) {
          workStatus = 'Needs Attention';
        }

        const visits = lifetimeVisits.rows[0];
        const sales = lifetimeSales.rows[0];
        const visitsCompleted = Number(visits.visits_completed) || 0;
        const salesLogged = Number(sales.sales_logged) || 0;
        const totalSalesAmount = Number(sales.total_sales_amount) || 0;
        const visitCompletionRate = Number(visits.total_assigned) > 0
          ? Math.round((visitsCompleted / Number(visits.total_assigned)) * 100)
          : 0;
        const conversionRate = visitsCompleted > 0
          ? Math.round((salesLogged / visitsCompleted) * 100)
          : 0;
        const avgSaleValue = salesLogged > 0 ? Math.round(totalSalesAmount / salesLogged) : 0;
        const visitsPlannedToday = Number(dayVisitsResult.rows[0]?.visits_planned) || 0;
        const visitsCompletedToday = Number(dayVisitsResult.rows[0]?.visits_completed_today) || 0;

        return {
          id: String(u.id),
          name: `${u.first_name} ${u.last_name}`,
          email: u.email || null,
          phone: u.phone || null,
          employeeCode: u.employee_id || null,
          status: u.status || 'Active',
          branchId: u.branch_id ?? null,
          branchName: u.branch_name || null,
          joinedAt: u.created_at || null,
          ownedCustomers: Number(bookResult.rows[0]?.book_size) || 0,
          areasAssignedToday: areas,
          areasDoneToday: areasDone,
          areasInProgressToday: areasInProgress,
          assignedAreaNames: areaTodayResult.rows[0]?.area_names || '',
          territoryIdsToday: String(areaTodayResult.rows[0]?.territory_ids || '')
            .split(',')
            .map((v) => Number(v))
            .filter((v) => Number.isFinite(v) && v > 0),
          productsToPushToday: Number(productsTodayResult.rows[0]?.product_count) || 0,
          visitsPlannedToday,
          visitsCompletedToday,
          fieldProgressLabel: visitsPlannedToday > 0
            ? `${visitsCompletedToday}/${visitsPlannedToday}`
            : (areas > 0 ? `${areasDone}/${areas}` : null),
          workStatus,
          salesTodayCount: Number(salesTodayResult.rows[0]?.sales_count) || 0,
          salesTodayAmount: Number(salesTodayResult.rows[0]?.sales_amount) || 0,
          dispatchDate,
          // Legacy / scorecard fields
          customersAssigned: Number(bookResult.rows[0]?.book_size) || 0,
          visitsCompleted,
          salesLogged,
          totalSalesAmount,
          visitCompletionRate,
          conversionRate,
          avgSaleValue,
          newCustomersAcquired: newCustResult.rows[0]?.count || 0,
          customers: [],
          productPerformance: [],
        };
      })
    );

    const sawHints = await loadDispatchRosterSawHints(pool, {
      collectorIds: collectors.map((c) => c.id),
      workDate: dispatchDate,
    });
    const collectorsWithHints = collectors.map((c) => {
      const hint = sawHints.get(Number(c.id)) || { eligibleCount: 0, hasPtpOrFollowUp: false };
      return {
        ...c,
        eligibleCandidateCount: hint.eligibleCount,
        hasPtpOrFollowUp: hint.hasPtpOrFollowUp,
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        collectors: collectorsWithHints,
        salesAgents,
        dispatchDate,
        branchScoped: isBranchScoped,
        branchId: bid ?? null,
      },
    });
  } catch (err) {
    console.error('[Branch Manager] GET /staff error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch staff.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/branch-manager/staff-performance?period=week|month
// Period-scoped evaluation metrics (Collectors vs Sales Agents separately).
// ──────────────────────────────────────────────────────────────────────────────
router.get('/staff-performance', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped, bid } = scopeUser(user);
    const data = await loadStaffPerformance(pool, {
      branchScoped,
      bid,
      period: req.query.period,
      from: req.query.from,
      to: req.query.to,
      preset: req.query.preset,
      sort: req.query.sort,
      status: req.query.status,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) {
      console.error('[Branch Manager] GET /staff-performance error:', err.message);
    }
    return res.status(status).json({
      success: false,
      message: status === 400 ? err.message : 'Failed to load staff performance.',
    });
  }
});

// Optional BM targets for staff scorecards (system_settings JSON per branch — no new tables).
router.get('/staff-performance/targets', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const { branchScoped, bid } = scopeUser(req.currentUser);
    if (!branchScoped || bid == null) {
      return res.status(400).json({ success: false, message: 'Branch assignment is required.' });
    }
    const targets = await loadStaffPerformanceTargets(pool, bid);
    return res.status(200).json({ success: true, data: { branchId: bid, targets } });
  } catch (err) {
    console.error('[Branch Manager] GET /staff-performance/targets error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load staff performance targets.' });
  }
});

router.put('/staff-performance/targets', requireAuth, requireRole(ROLE_SETS.branchGoalWrite), async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const { branchScoped, bid } = scopeUser(req.currentUser);
    if (!branchScoped || bid == null) {
      return res.status(400).json({ success: false, message: 'Branch assignment is required.' });
    }
    const validated = validateStaffPerformanceTargets(req.body?.targets ?? req.body);
    if (validated.error) {
      return res.status(400).json({ success: false, message: validated.error });
    }
    const targets = await saveStaffPerformanceTargets(pool, bid, validated.targets);
    await writeAuditFromReq(pool, req, {
      module: 'System Configuration',
      activity: 'Update Staff Performance Targets',
      action: 'Update Staff Performance Targets',
      description: `Updated staff performance targets for branch ${bid}.`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `system_settings:${staffPerfTargetSettingKey(bid)}`,
      branchId: bid,
    });
    return res.status(200).json({
      success: true,
      message: 'Staff performance targets saved.',
      data: { branchId: bid, targets },
    });
  } catch (err) {
    console.error('[Branch Manager] PUT /staff-performance/targets error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to save staff performance targets.' });
  }
});

// Scorecard detail — role must be collector|sales (not "targets").
router.get('/staff-performance/:role/:id', requireAuth, async (req, res) => {
  try {
    const roleRaw = String(req.params.role || '').toLowerCase();
    if (roleRaw !== 'collector' && roleRaw !== 'sales') {
      return res.status(404).json({ success: false, message: 'Scorecard not found.' });
    }
    const staffId = Number(req.params.id);
    if (!Number.isFinite(staffId) || staffId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid staff id.' });
    }
    const pool = req.app.locals.pool;
    const { branchScoped, bid } = scopeUser(req.currentUser);
    // OM / Super Admin carry the branch they were looking at; it must be the person's own branch. A Branch Manager's
    // own scope always wins and the parameter is ignored.
    let expectBranchId = null;
    if (!branchScoped && req.query.branch_id != null && req.query.branch_id !== '') {
      expectBranchId = Number(req.query.branch_id);
      if (!Number.isInteger(expectBranchId) || expectBranchId <= 0) {
        return res.status(400).json({ success: false, message: 'Invalid branch id.' });
      }
    }
    const data = await loadStaffPerformanceScorecard(pool, {
      role: roleRaw,
      staffId,
      branchScoped,
      bid,
      expectBranchId,
      period: req.query.period,
      from: req.query.from,
      to: req.query.to,
      preset: req.query.preset,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    const status = err.status || 500;
    if (status !== 404 && status !== 400) {
      console.error('[Branch Manager] GET /staff-performance/:role/:id error:', err.message);
    }
    return res.status(status).json({
      success: false,
      message: (status === 404 || status === 400) ? err.message : 'Failed to load staff scorecard.',
    });
  }
});

function mapPeriodRange(period) {
  const today = manilaDateString();
  if (period === 'today') return { start: today, end: today };
  if (period === 'week') {
    const current = new Date(`${today}T12:00:00+08:00`);
    const day = current.getDay();
    const mondayOffset = day === 0 ? 6 : day - 1;
    current.setDate(current.getDate() - mondayOffset);
    return { start: manilaDateString(current), end: today };
  }
  const [year, month] = today.split('-');
  return { start: `${year}-${month}-01`, end: today };
}

function validCoord(lat, lng) {
  const a = Number(lat);
  const b = Number(lng);
  return Number.isFinite(a) && Number.isFinite(b) && !(a === 0 && b === 0);
}

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/branch-manager/map
// GIS payload for Leaflet layers: accounts, visits, territories, staff, depot
// Query: period=today|week|month
// ──────────────────────────────────────────────────────────────────────────────
router.get('/map', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped, bid } = scopeUser(user);
    const period = String(req.query.period || 'today').toLowerCase();
    const { start, end } = mapPeriodRange(period);
    const today = manilaDateString();
    const branchSql = branchScoped ? 'AND branch_id = $3' : '';
    const customerBranchSql = branchScoped ? 'AND c.branch_id = $3' : '';
    // Visits must match both staff branch and customer branch so BM maps never
    // pull another branch's accounts via cross-assigned field visits.
    const visitBranchSql = branchScoped ? 'AND u.branch_id = $3 AND c.branch_id = $3' : '';
    const rangeParams = branchScoped ? [start, end, bid] : [start, end];

    const areaDate = period === 'today' ? today : end;
    const areaParams = branchScoped ? [areaDate, bid] : [areaDate];
    const areaBranchSql = branchScoped ? 'AND saa.branch_id = $2' : '';

    const [branchResult, staffResult, customerResult, visitResult, territoryResult, areaAssignResult] = await Promise.all([
      pool.query(
        `SELECT b.id, b.name, b.latitude, b.longitude, b.address,
                COALESCE(
                  NULLIF(TRIM(bm.full_name), ''),
                  NULLIF(TRIM(CONCAT_WS(' ', bm.first_name, bm.last_name)), ''),
                  NULLIF(TRIM(linked.full_name), ''),
                  NULLIF(TRIM(CONCAT_WS(' ', linked.first_name, linked.last_name)), '')
                ) AS manager_name
         FROM branches b
         LEFT JOIN LATERAL (
           SELECT u.id, u.full_name, u.first_name, u.last_name
             FROM users u
             JOIN roles r ON r.role_id = u.role_id
            WHERE r.slug = 'branch_manager'
              AND u.status = 'Active'
              AND u.branch_id = b.id
            ORDER BY
              CASE WHEN b.manager_id IS NOT NULL AND u.id = b.manager_id THEN 0 ELSE 1 END,
              u.id
            LIMIT 1
         ) bm ON TRUE
         LEFT JOIN users linked ON linked.id = b.manager_id AND linked.status = 'Active'
         WHERE b.status = 'Active' ${branchScoped ? 'AND b.id = $1' : ''}
         ORDER BY b.name`,
        branchScoped ? [bid] : []
      ),
      pool.query(
        `SELECT u.id, u.first_name, u.last_name, r.slug AS role_slug,
                u.branch_id, b.name AS branch_name
         FROM users u
         JOIN roles r ON r.role_id = u.role_id
         LEFT JOIN branches b ON b.id = u.branch_id
         WHERE u.status = 'Active'
           AND r.slug IN ('collector', 'sales_staff')
           ${branchScoped ? 'AND u.branch_id = $1' : ''}
         ORDER BY b.name NULLS LAST, r.slug, u.first_name`,
        branchScoped ? [bid] : []
      ),
      pool.query(
        `SELECT c.customer_id, c.customer_code, c.first_name, c.last_name, c.address,
                c.latitude, c.longitude, c.territory_id, c.branch_id,
                b.name AS branch_name,
                c.account_manager_id, c.assigned_sales_agent_id,
                t.territory_name, t.branch_id AS territory_branch_id,
                COALESCE(NULLIF(TRIM(mgr.full_name), ''), TRIM(mgr.first_name || ' ' || mgr.last_name)) AS collector_name,
                COALESCE(NULLIF(TRIM(agent.full_name), ''), TRIM(agent.first_name || ' ' || agent.last_name)) AS sales_agent_name,
                COALESCE(ca.outstanding_balance, 0) AS outstanding_balance,
                COALESCE(ca.purchase_volume, 0) AS purchase_volume,
                ca.last_collection_date, ca.last_sales_visit,
                COALESCE(pay.period_collected, 0) AS period_collected,
                COALESCE(sales.period_sales, 0) AS period_sales,
                (${OVERDUE_CUSTOMER}) AS has_overdue_invoice
         FROM customers c
         JOIN branches b ON b.id = c.branch_id
         LEFT JOIN territories t ON t.territory_id = c.territory_id
         LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
         LEFT JOIN users mgr ON mgr.id = c.account_manager_id
         LEFT JOIN users agent ON agent.id = c.assigned_sales_agent_id
         LEFT JOIN (
           SELECT customer_id, SUM(amount) AS period_collected
           FROM collection_payment
           WHERE payment_date BETWEEN $1::date AND $2::date
             AND status = 'Completed'
             ${branchSql}
           GROUP BY customer_id
         ) pay ON pay.customer_id = c.customer_id
         LEFT JOIN (
           SELECT customer_id, SUM(total_amount) AS period_sales
           FROM sales_invoices
           WHERE invoices_date BETWEEN $1::date AND $2::date
             AND status <> 'Cancelled'
             ${branchSql}
           GROUP BY customer_id
         ) sales ON sales.customer_id = c.customer_id
         WHERE c.status = 'Active' ${customerBranchSql}
         ORDER BY b.name, c.last_name, c.first_name`,
        rangeParams
      ),
      pool.query(
        `SELECT fv.visit_id, fv.scheduled_date, fv.status, fv.visit_type,
                fv.visit_outcome, fv.visit_remarks,
                fv.user_id AS staff_id, fv.customer_id,
                c.first_name || ' ' || c.last_name AS customer_name,
                c.latitude, c.longitude, c.branch_id,
                b.name AS branch_name,
                COALESCE(NULLIF(TRIM(u.full_name), ''), TRIM(u.first_name || ' ' || u.last_name)) AS staff_name,
                r.slug AS role_slug
         FROM field_visits fv
         JOIN customers c ON c.customer_id = fv.customer_id
         JOIN branches b ON b.id = c.branch_id
         JOIN users u ON u.id = fv.user_id
         JOIN roles r ON r.role_id = u.role_id
         WHERE fv.scheduled_date BETWEEN $1::date AND $2::date
           ${visitBranchSql}
         ORDER BY fv.user_id, fv.scheduled_date, fv.visit_id
         LIMIT 2000`,
        rangeParams
      ),
      pool.query(
        `SELECT
           t.territory_id, t.territory_name, t.coverage_area,
           t.branch_id, b.name AS branch_name,
           COALESCE(t.status, 'Active') AS status,
           t.latitude::FLOAT AS latitude,
           t.longitude::FLOAT AS longitude,
           COALESCE(t.radius_meters, 800) AS radius_meters,
           t.barangay_code,
           t.barangay_name
         FROM territories t
         JOIN branches b ON b.id = t.branch_id
         WHERE COALESCE(t.status, 'Active') = 'Active'
           ${branchScoped ? 'AND t.branch_id = $1' : ''}
         ORDER BY b.name, t.territory_name`,
        branchScoped ? [bid] : []
      ),
      pool.query(
        `SELECT saa.assignment_id, saa.sales_agent_id, saa.area_name, saa.status,
                saa.work_date::text AS work_date, saa.latitude, saa.longitude, saa.radius_meters,
                saa.territory_id, t.territory_name, saa.branch_id, b.name AS branch_name,
                TRIM(CONCAT_WS(' ', u.first_name, u.last_name)) AS sales_agent_name
         FROM sales_area_assignments saa
         JOIN users u ON u.id = saa.sales_agent_id
         JOIN branches b ON b.id = saa.branch_id
         LEFT JOIN territories t ON t.territory_id = saa.territory_id
         WHERE saa.work_date = $1::date
           AND saa.status IN ('Assigned', 'In Progress', 'Done')
           ${areaBranchSql}
         ORDER BY saa.sales_agent_id, saa.assignment_id
         LIMIT 500`,
        areaParams
      ),
    ]);

    const collectors = [];
    const salesAgents = [];
    staffResult.rows.forEach((row) => {
      const person = {
        id: String(row.id),
        name: `${row.first_name} ${row.last_name}`.trim(),
        role: row.role_slug,
        branchId: row.branch_id != null ? Number(row.branch_id) : null,
        branchName: row.branch_name || null,
      };
      if (row.role_slug === 'collector') collectors.push(person);
      else salesAgents.push(person);
    });

    const allActiveCustomers = customerResult.rows;
    const mapCustomerRow = (row, { includeCoords }) => {
      const balance = Number(row.outstanding_balance) || 0;
      const hasOverdueInvoice = Boolean(row.has_overdue_invoice);
      const paymentStatus = paymentStandingFromFlags({
        outstandingBalance: balance,
        hasOverdueInvoice,
      });
      const mapped = {
        id: String(row.customer_id),
        customerCode: row.customer_code || null,
        customerName: `${row.first_name} ${row.last_name}`.trim(),
        address: row.address,
        balance,
        purchaseVolume: Number(row.purchase_volume) || 0,
        periodCollected: Number(row.period_collected) || 0,
        periodSales: Number(row.period_sales) || 0,
        hasOverdueInvoice,
        paymentStatus,
        lastVisit: row.last_collection_date || row.last_sales_visit || null,
        lastCollection: row.last_collection_date,
        lastSalesVisit: row.last_sales_visit,
        collectorId: row.account_manager_id ? String(row.account_manager_id) : null,
        collectorName: row.collector_name || null,
        salesAgentId: row.assigned_sales_agent_id ? String(row.assigned_sales_agent_id) : null,
        salesAgentName: row.sales_agent_name || null,
        assignedStaff: [row.collector_name, row.sales_agent_name].filter(Boolean).join(' · ') || 'Unassigned',
        territoryId: row.territory_id,
        territoryName: row.territory_name,
        territoryBranchMismatch: row.territory_id != null
          && row.territory_branch_id != null
          && Number(row.territory_branch_id) !== Number(row.branch_id),
        branchId: row.branch_id != null ? Number(row.branch_id) : null,
        branchName: row.branch_name || null,
        hasMapLocation: false,
      };
      if (includeCoords) {
        mapped.lat = Number(row.latitude);
        mapped.lng = Number(row.longitude);
        mapped.hasMapLocation = true;
      }
      return mapped;
    };
    const delinquency = await loadDelinquencyMapMetrics(pool, {
      asOf: today,
      branchScoped,
      bid,
    });
    const delinquencyByCustomer = delinquency.customerById || {};
    const delinquencyByTerritory = new Map(
      (delinquency.territories || []).map((row) => [
        row.territoryId == null ? `unassigned:${row.branchId ?? 'none'}` : String(row.territoryId),
        row,
      ])
    );
    const delinquencyByBranch = new Map(
      (delinquency.branches || []).map((row) => [
        row.branchId == null ? 'none' : String(row.branchId),
        row,
      ])
    );

    const applyDelinquencyStanding = (mapped, customerId) => {
      const metric = delinquencyByCustomer[String(customerId)];
      const installmentOverdue = Boolean(metric?.isOverdue);
      const paymentStatus = paymentStandingFromFlags({
        outstandingBalance: mapped.balance,
        hasOverdueInvoice: installmentOverdue,
      });
      return {
        ...mapped,
        hasOverdueInvoice: installmentOverdue,
        paymentStatus,
        daysOverdue: installmentOverdue ? Number(metric?.daysOverdue) || 0 : null,
        installmentPortfolio: Number(metric?.portfolioBalance) || 0,
        installmentOverdueAmount: Number(metric?.overdueExposure) || 0,
      };
    };

    const accounts = allActiveCustomers
      .filter((row) => validCoord(row.latitude, row.longitude))
      .map((row) => applyDelinquencyStanding(
        mapCustomerRow(row, { includeCoords: true }),
        row.customer_id
      ));
    const accountsMissingLocation = allActiveCustomers
      .filter((row) => !validCoord(row.latitude, row.longitude))
      .map((row) => applyDelinquencyStanding(
        mapCustomerRow(row, { includeCoords: false }),
        row.customer_id
      ));
    const missingLocationCount = accountsMissingLocation.length;

    const visits = visitResult.rows
      .filter((row) => validCoord(row.latitude, row.longitude))
      .map((row) => {
        let status = row.status;
        if (row.status === 'Pending' && row.scheduled_date < today) status = 'Missed';
        return {
          visitId: row.visit_id,
          staffId: String(row.staff_id),
          staffName: row.staff_name,
          roleSlug: row.role_slug,
          customerId: String(row.customer_id),
          customerName: row.customer_name,
          visitType: row.visit_type,
          scheduledDate: row.scheduled_date,
          status,
          visitOutcome: row.visit_outcome || null,
          visitRemarks: row.visit_remarks || null,
          lat: Number(row.latitude),
          lng: Number(row.longitude),
          branchId: row.branch_id != null ? Number(row.branch_id) : null,
          branchName: row.branch_name || null,
        };
      });

    const territories = territoryResult.rows.map((row) => {
      const hasPin = validCoord(row.latitude, row.longitude);
      const metrics = delinquencyByTerritory.get(String(row.territory_id)) || {
        portfolioAccounts: 0,
        portfolioBalance: 0,
        overdueExposure: 0,
        overdueAccounts: 0,
        parPct: 0,
      };
      return {
        id: row.territory_id,
        name: row.territory_name,
        coverageArea: row.coverage_area,
        status: row.status || 'Active',
        lat: hasPin ? Number(row.latitude) : null,
        lng: hasPin ? Number(row.longitude) : null,
        radiusMeters: Number(row.radius_meters) || 800,
        hasMapLocation: hasPin,
        barangayCode: row.barangay_code || null,
        barangayName: row.barangay_name || null,
        defaultSalesAgentId: null,
        defaultCollectorId: null,
        assignedUserIds: [],
        assignedNames: [],
        branchId: row.branch_id != null ? Number(row.branch_id) : null,
        branchName: row.branch_name || null,
        activeAccounts: metrics.portfolioAccounts,
        portfolioBalance: metrics.portfolioBalance,
        overdueExposure: metrics.overdueExposure,
        overdueAccounts: metrics.overdueAccounts,
        parPct: metrics.parPct,
      };
    });

    const areaAssignments = areaAssignResult.rows.map((row) => {
      const hasPin = validCoord(row.latitude, row.longitude);
      return {
        assignmentId: row.assignment_id,
        salesAgentId: String(row.sales_agent_id),
        salesAgentName: row.sales_agent_name,
        areaName: row.area_name,
        territoryId: row.territory_id,
        territoryName: row.territory_name || null,
        workDate: row.work_date,
        status: row.status,
        lat: hasPin ? Number(row.latitude) : null,
        lng: hasPin ? Number(row.longitude) : null,
        radiusMeters: Number(row.radius_meters) || 800,
        hasMapLocation: hasPin,
        branchId: row.branch_id != null ? Number(row.branch_id) : null,
        branchName: row.branch_name || null,
      };
    });

    const unassignedByBranch = new Map(
      (delinquency.territories || [])
        .filter((row) => row.territoryId == null)
        .map((row) => [row.branchId == null ? 'none' : String(row.branchId), row])
    );

    const fullData = {
      period,
      range: { start, end },
      branches: branchResult.rows.map((row) => {
        const metrics = delinquencyByBranch.get(String(row.id)) || {
          portfolioAccounts: 0,
          portfolioBalance: 0,
          overdueExposure: 0,
          overdueAccounts: 0,
          parPct: 0,
        };
        const unassigned = unassignedByBranch.get(String(row.id)) || {
          portfolioAccounts: 0,
          portfolioBalance: 0,
          overdueExposure: 0,
        };
        return {
          id: row.id,
          name: row.name,
          lat: row.latitude != null ? Number(row.latitude) : null,
          lng: row.longitude != null ? Number(row.longitude) : null,
          address: row.address,
          managerName: row.manager_name || null,
          activeAccounts: metrics.portfolioAccounts,
          portfolioBalance: metrics.portfolioBalance,
          overdueExposure: metrics.overdueExposure,
          overdueAccounts: metrics.overdueAccounts,
          parPct: metrics.parPct,
          unassignedAccounts: unassigned.portfolioAccounts,
          unassignedPortfolioBalance: unassigned.portfolioBalance,
          unassignedOverdueExposure: unassigned.overdueExposure,
        };
      }),
      staff: { collectors, salesAgents },
      accounts,
      accountsMissingLocation,
      visits,
      territories,
      areaAssignments,
      summary: {
        customersOnMap: accounts.length,
        customersMissingLocation: missingLocationCount,
        totalActiveCustomers: allActiveCustomers.length,
        areaAssignments: areaAssignments.length,
        areaAssignmentsWithPin: areaAssignments.filter((a) => a.hasMapLocation).length,
        asOf: today,
        delinquencyAsOf: delinquency.asOf,
        delinquencyDefinition: delinquency.definition,
        overdueAmount: delinquency.summary.overdueAmount,
        overdueAccounts: delinquency.summary.overdueAccounts,
        portfolioBalance: delinquency.summary.portfolioBalance,
        portfolioAccounts: delinquency.summary.portfolioAccounts,
        parPct: delinquency.summary.parPct,
        overdueOnMap: delinquency.summary.overdueOnMap,
        overdueMissingLocation: delinquency.summary.overdueMissingLocation,
      },
      delinquency,
    };

    // OM / Super Admin: aggregates only — no customer names, codes, or per-account pins.
    const data = branchScoped ? fullData : stripMapPayloadForOrgViewer(fullData);

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (err) {
    console.error('[Branch Manager] GET /map error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load map data.' });
  }
});

function parseMapDate(value) {
  if (value == null || String(value).trim() === '') return manilaDateString();
  const text = String(value).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const [year, month, day] = text.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) {
    return null;
  }
  return text;
}

// GET /api/branch-manager/map/saw-roads
// OSRM road geometry for each collector's SAW order on a date.
router.get('/map/saw-roads', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped, bid } = scopeUser(user);
    const scheduledDate = parseMapDate(req.query.date);
    if (!scheduledDate) {
      return res.status(400).json({ success: false, message: 'date must be YYYY-MM-DD.' });
    }

    const collectorId = req.query.collector_id != null && req.query.collector_id !== '' && req.query.collector_id !== 'all'
      ? Number(req.query.collector_id)
      : null;
    if (collectorId != null && !Number.isFinite(collectorId)) {
      return res.status(400).json({ success: false, message: 'Invalid collector.' });
    }

    const requestedBranch = req.query.branch_id != null && req.query.branch_id !== '' && req.query.branch_id !== 'all'
      ? Number(req.query.branch_id)
      : null;
    const branchId = branchScoped ? bid : requestedBranch;

    const params = [];
    let sql = `
      SELECT u.id, u.branch_id,
             TRIM(CONCAT_WS(' ', u.first_name, u.last_name)) AS name
      FROM users u
      JOIN roles r ON r.role_id = u.role_id
      WHERE u.status = 'Active' AND r.slug = 'collector' AND u.branch_id IS NOT NULL
    `;
    if (branchId != null) {
      params.push(branchId);
      sql += ` AND u.branch_id = $${params.length}`;
    }
    if (collectorId != null) {
      params.push(collectorId);
      sql += ` AND u.id = $${params.length}`;
    }
    sql += ' ORDER BY u.first_name, u.last_name LIMIT 8';

    const collectors = await pool.query(sql, params);
    const roads = [];
    for (const collector of collectors.rows) {
      const road = await buildCollectorSawRoad(pool, {
        collectorId: collector.id,
        collectorName: collector.name,
        branchId: collector.branch_id,
        scheduledDate,
      });
      if (road?.positions?.length >= 2) roads.push(road);
    }

    return res.status(200).json({
      success: true,
      data: roads,
      meta: { scheduledDate, count: roads.length },
    });
  } catch (err) {
    console.error('[Branch Manager] GET /map/saw-roads error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to build SAW road routes.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/branch-manager/customers
// Returns customers for the branch
// ──────────────────────────────────────────────────────────────────────────────
router.get('/customers', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;

    const { branchScoped: isBranchScoped, bid } = scopeUser(user);
    const agentFilter = positiveInteger(req.query.agent || req.query.assigned_sales_agent_id);
    const conditions = [];
    const params = [];
    if (isBranchScoped) {
      params.push(bid);
      conditions.push(`c.branch_id = $${params.length}`);
    }
    if (agentFilter) {
      params.push(agentFilter);
      conditions.push(`c.assigned_sales_agent_id = $${params.length}`);
    }
    const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const result = await pool.query(
      `SELECT c.customer_id, c.customer_code, c.first_name, c.last_name, c.contact_phone, c.status,
              c.latitude, c.longitude, c.address,
              c.contact_person_fname, c.contact_person_lname, c.contact_person_phone,
              c.account_manager_id, c.assigned_sales_agent_id, c.territory_id, c.created_at,
              b.name AS branch_name,
              t.territory_name,
              COALESCE(t.status, 'Active') AS territory_status,
              mgr.full_name AS account_manager_name,
              agent.first_name || ' ' || agent.last_name AS assigned_sales_agent_name,
              COALESCE(ca.outstanding_balance, 0) AS outstanding_balance,
              COALESCE(ca.purchase_volume, 0) AS purchase_volume,
              ca.last_collection_date, ca.last_sales_visit,
              (${OVERDUE_CUSTOMER}) AS has_overdue_invoice
       FROM customers c
       JOIN branches b ON b.id = c.branch_id
       LEFT JOIN territories t ON t.territory_id = c.territory_id
       LEFT JOIN customer_activity ca ON c.customer_id = ca.customer_id
       LEFT JOIN users mgr ON mgr.id = c.account_manager_id
       LEFT JOIN users agent ON agent.id = c.assigned_sales_agent_id
       ${whereSql}
       ORDER BY c.last_name, c.first_name`,
      params
    );

    const customers = result.rows.map((c) => {
      const outstanding = Number(c.outstanding_balance) || 0;
      const hasOverdueInvoice = Boolean(c.has_overdue_invoice);
      const paymentStatus = paymentStandingFromFlags({
        outstandingBalance: outstanding,
        hasOverdueInvoice,
      });
      return {
        customer_id: c.customer_id,
        id: String(c.customer_id),
        customer_code: c.customer_code || null,
        first_name: c.first_name,
        last_name: c.last_name,
        customerName: `${c.first_name} ${c.last_name}`,
        address: c.address,
        contact_phone: c.contact_phone,
        contact_person_fname: c.contact_person_fname,
        contact_person_lname: c.contact_person_lname,
        contact_person_phone: c.contact_person_phone,
        status: c.status,
        branch_name: c.branch_name,
        account_manager_id: c.account_manager_id,
        account_manager_name: c.account_manager_name || '—',
        assigned_sales_agent_id: c.assigned_sales_agent_id,
        assigned_sales_agent_name: c.assigned_sales_agent_name?.trim() || '—',
        territory_id: c.territory_id,
        territory_name: c.territory_name || null,
        territory_status: c.territory_status || null,
        customer_since: c.created_at,
        outstanding_balance: outstanding,
        purchase_volume: Number(c.purchase_volume),
        last_collection_date: c.last_collection_date,
        last_sales_visit: c.last_sales_visit,
        hasOverdueInvoice,
        paymentStatus,
        lat: Number.isFinite(Number(c.latitude)) ? Number(c.latitude) : null,
        lng: Number.isFinite(Number(c.longitude)) ? Number(c.longitude) : null,
      };
    });

    const mapAccounts = customers.map((c) => ({
      id: c.id,
      customerName: c.customerName,
      balance: c.outstanding_balance,
      paymentStatus: c.paymentStatus,
      lastVisit: c.last_sales_visit || c.last_collection_date || 'N/A',
      assignedStaff: [c.account_manager_name !== '—' ? c.account_manager_name : null, c.assigned_sales_agent_name !== '—' ? c.assigned_sales_agent_name : null].filter(Boolean).join(' · ') || 'Unassigned',
      lat: c.lat,
      lng: c.lng,
    }));

    return res.status(200).json({
      success: true,
      data: { customers, mapAccounts },
    });
  } catch (err) {
    console.error('[Branch Manager] GET /customers error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch customers.' });
  }
});

// GET /api/branch-manager/customers/:id
// Returns a single customer for the branch manager's branch
// ──────────────────────────────────────────────────────────────────────────────
router.get('/customers/:id', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;

    const { branchScoped: isBranchScoped, bid } = scopeUser(user);

    let customerQuery = `SELECT c.customer_id, c.customer_code, c.first_name, c.middle_name, c.last_name,
              c.mothers_maiden_name, c.civil_status, c.address, c.latitude, c.longitude,
              c.address_region, c.address_province, c.address_city, c.address_barangay, c.address_street, c.address_zip,
              c.contact_phone, c.contact_person_fname, c.contact_person_mname, c.contact_person_lname,
              c.contact_person_phone, c.contact_person_relationship,
              c.secondary_contact_fname, c.secondary_contact_lname, c.secondary_contact_phone, c.secondary_contact_relationship,
              c.id_type, c.id_number, c.id_verification_status,
              c.status, c.created_at, c.updated_at, c.branch_id,
              c.account_manager_id, c.assigned_sales_agent_id, c.territory_id,
              b.name AS branch_name,
              mgr.full_name AS account_manager_name,
              COALESCE(NULLIF(TRIM(agent.full_name), ''), TRIM(agent.first_name || ' ' || agent.last_name)) AS assigned_sales_agent_name,
              t.territory_name,
              NULL::int AS default_sales_agent_id,
              (
                SELECT ta.user_id
                FROM territory_assignments ta
                WHERE ta.territory_id = t.territory_id
                ORDER BY ta.assignment_id
                LIMIT 1
              ) AS default_collector_id,
              NULL::text AS territory_default_sales_agent_name,
              (
                SELECT TRIM(CONCAT_WS(' ', u.first_name, u.last_name))
                FROM territory_assignments ta
                JOIN users u ON u.id = ta.user_id
                WHERE ta.territory_id = t.territory_id
                ORDER BY ta.assignment_id
                LIMIT 1
              ) AS territory_default_collector_name,
              (${OVERDUE_CUSTOMER}) AS has_overdue_invoice
       FROM customers c
       JOIN branches b ON b.id = c.branch_id
       LEFT JOIN users mgr ON mgr.id = c.account_manager_id
       LEFT JOIN users agent ON agent.id = c.assigned_sales_agent_id
       LEFT JOIN territories t ON t.territory_id = c.territory_id
       WHERE c.customer_id = $1`;
    const params = [req.params.id];
    if (isBranchScoped) {
      customerQuery += ` AND c.branch_id = $2`;
      params.push(bid);
    }

    const customerResult = await pool.query(customerQuery, params);

    if (customerResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }

    const customer = customerResult.rows[0];

    const [activityResult, creditResult, unpaidCountResult] = await Promise.all([
      pool.query(`SELECT * FROM customer_activity WHERE customer_id = $1`, [req.params.id]),
      pool.query(
        `SELECT cci.*, u.full_name AS approved_by_name
         FROM customer_credit_info cci
         LEFT JOIN users u ON u.id = cci.approved_by
         WHERE cci.customer_id = $1`,
        [req.params.id]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS unpaid_count
         FROM sales_invoices si
         LEFT JOIN (
           SELECT sales_id, SUM(payment_amount) AS paid
           FROM credit_history
           WHERE sales_id IS NOT NULL
           GROUP BY sales_id
         ) paid ON paid.sales_id = si.sales_invoices_id
         WHERE si.customer_id = $1
           AND si.status IN ('Confirmed', 'Pending Review')
           AND COALESCE(paid.paid, 0) < COALESCE(si.final_obligation, si.total_amount)`,
        [req.params.id]
      ),
    ]);

    const activity = activityResult.rows[0] || null;
    const hasOverdueInvoice = Boolean(customer.has_overdue_invoice);
    const outstanding = Number(activity?.outstanding_balance || 0);
    const paymentStatus = paymentStandingFromFlags({
      outstandingBalance: outstanding,
      hasOverdueInvoice,
    });

    return res.status(200).json({
      success: true,
      data: {
        ...customer,
        hasOverdueInvoice,
        paymentStatus,
        unpaidInvoiceCount: unpaidCountResult.rows[0]?.unpaid_count || 0,
        activity,
        creditInfo: creditResult.rows[0] || null,
      },
    });
  } catch (err) {
    console.error('[Branch Manager] GET /customers/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch customer.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/branch-manager/alerts
// Returns alerts for the branch
// ──────────────────────────────────────────────────────────────────────────────
router.get('/alerts', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped: isBranchScoped, bid } = scopeUser(user);
    const { listOperationalAlerts, sortAlertsForDashboard } = await import('../lib/operationalAlerts.js');

    const rows = await listOperationalAlerts(pool, {
      branchId: isBranchScoped ? bid : null,
      openOnly: true,
      criticalFirst: true,
      limit: 50,
    });
    const sorted = sortAlertsForDashboard(rows);
    const alerts = sorted.map((row) => ({
      id: row.alert_id,
      type: row.alert_type,
      category: row.category || row.alert_type,
      title: row.title,
      message: row.message,
      severity: row.severity,
      status: row.status,
      time: row.created_at,
      assignedToName: row.assigned_to_name || null,
      entityType: row.entity_type || null,
      entityId: row.entity_id || null,
      linkPath: row.link_path || null,
      escalated: Boolean(row.escalated_at),
    }));

    return res.status(200).json({
      success: true,
      data: {
        alerts,
        openCount: alerts.length,
        criticalCount: alerts.filter((a) => a.severity === 'Critical').length,
      },
    });
  } catch (err) {
    console.error('[Branch Manager] GET /alerts error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch alerts.' });
  }
});

// GET /api/branch-manager/audit-logs — Branch Activity (affected-branch scope)
router.get('/audit-logs', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped, bid } = scopeUser(user);
    const {
      listBranchActivity,
      BM_ACTIVITY_MODULE_GROUPS,
      formatBranchActivityLabel,
    } = await import('../lib/branchActivityAudit.js');

    // BM must always be branch-scoped. Unscoped OM/SA using the ops mirror
    // may omit branch_id to see org-wide branch activity of the same modules.
    const branchId = branchScoped ? bid : (
      req.query.branch_id != null && req.query.branch_id !== ''
        ? Number(req.query.branch_id)
        : null
    );
    if (branchScoped && (branchId == null || !Number.isFinite(branchId))) {
      return res.status(403).json({ success: false, message: 'Branch not assigned.' });
    }

    const rows = await listBranchActivity(pool, {
      branchId: Number.isFinite(branchId) ? branchId : null,
      moduleGroup: String(req.query.module || 'all').toLowerCase(),
      search: req.query.search || '',
      actor: req.query.actor || '',
      dateFrom: req.query.date_from || '',
      dateTo: req.query.date_to || '',
      limit: Math.min(Number(req.query.limit) || 200, 500),
    });

    // listBranchActivity already presents BM-safe fields (sentence, category, no IP).
    const data = rows.map((row) => ({
      ...row,
      activity_label: row.activity_label || formatBranchActivityLabel(row),
    }));

    return res.status(200).json({
      success: true,
      data,
      meta: {
        moduleGroups: {
          all: 'All',
          ...Object.fromEntries(
            Object.entries(BM_ACTIVITY_MODULE_GROUPS)
              .filter(([key]) => key !== 'all')
              .map(([key, value]) => [key, value?.label || key])
          ),
        },
        scope: branchId != null ? 'branch' : 'organization',
        branchId,
      },
    });
  } catch (err) {
    console.error('[Branch Manager] GET /audit-logs error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch audit logs.' });
  }
});

// GET /api/branch-manager/staff/collectors/:id/territories — zones this collector covers
router.get('/staff/collectors/:id/territories', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const collectorId = Number(req.params.id);
    if (!Number.isFinite(collectorId)) {
      return res.status(400).json({ success: false, message: 'Invalid collector ID.' });
    }
    const allowed = await assertStaffInBranch(pool, user, collectorId, 'collector');
    if (!allowed) {
      return res.status(404).json({ success: false, message: 'Collector not found.' });
    }
    const branchRow = await pool.query(`SELECT branch_id FROM users WHERE id = $1`, [collectorId]);
    const branchId = branchRow.rows[0]?.branch_id ?? user.branchId;
    const territories = await listTerritoriesForCollector(pool, { collectorId, branchId });
    return res.status(200).json({ success: true, data: territories });
  } catch (err) {
    console.error('[Branch Manager] GET collector territories error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load collector territories.' });
  }
});

// PUT /api/branch-manager/staff/collectors/:id/territories — replace zone set
router.put('/staff/collectors/:id/territories', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const collectorId = Number(req.params.id);
    if (!Number.isFinite(collectorId)) {
      return res.status(400).json({ success: false, message: 'Invalid collector ID.' });
    }
    const allowed = await assertStaffInBranch(pool, user, collectorId, 'collector');
    if (!allowed) {
      return res.status(404).json({ success: false, message: 'Collector not found.' });
    }
    const branchRow = await pool.query(`SELECT branch_id FROM users WHERE id = $1`, [collectorId]);
    const branchId = branchRow.rows[0]?.branch_id ?? user.branchId;
    if (branchId == null) {
      return res.status(400).json({ success: false, message: 'Collector has no branch assignment.' });
    }
    const territoryIds = Array.isArray(req.body.territory_ids) ? req.body.territory_ids : [];
    const result = await replaceCollectorTerritories(pool, {
      collectorId,
      branchId,
      territoryIds,
    });
    if (!result.ok) {
      return res.status(result.status || 400).json({ success: false, message: result.message });
    }
    await writeAuditFromReq(pool, req, {
      module: 'Field Operations',
      activity: 'Collector Territory Staffing',
      action: 'Update Collector Territories',
      description: `Collector #${collectorId}: ${result.territories.length} territory assignment(s).`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `collector:${collectorId}:territories`,
      branchId,
    });
    return res.status(200).json({
      success: true,
      message: 'Collector territory assignments updated.',
      data: result.territories,
    });
  } catch (err) {
    console.error('[Branch Manager] PUT collector territories error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update collector territories.' });
  }
});

// GET /api/branch-manager/territories/:id/collectors
router.get('/territories/:id/collectors', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped, bid } = scopeUser(user);
    const territoryId = Number(req.params.id);
    if (!Number.isFinite(territoryId)) {
      return res.status(400).json({ success: false, message: 'Invalid territory ID.' });
    }
    const t = await pool.query(
      `SELECT territory_id, branch_id, territory_name FROM territories WHERE territory_id = $1`,
      [territoryId]
    );
    if (!t.rows.length) {
      return res.status(404).json({ success: false, message: 'Territory not found.' });
    }
    if (branchScoped && Number(t.rows[0].branch_id) !== Number(bid)) {
      return res.status(404).json({ success: false, message: 'Territory not found.' });
    }
    const collectors = await listCollectorsForTerritory(pool, {
      territoryId,
      branchId: t.rows[0].branch_id,
    });
    return res.status(200).json({ success: true, data: collectors });
  } catch (err) {
    console.error('[Branch Manager] GET territory collectors error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load territory collectors.' });
  }
});

// PUT /api/branch-manager/territories/:id/collectors — replace collectors covering this zone
router.put('/territories/:id/collectors', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped, bid } = scopeUser(user);
    const territoryId = Number(req.params.id);
    if (!Number.isFinite(territoryId)) {
      return res.status(400).json({ success: false, message: 'Invalid territory ID.' });
    }
    const t = await pool.query(
      `SELECT territory_id, branch_id, territory_name FROM territories WHERE territory_id = $1`,
      [territoryId]
    );
    if (!t.rows.length) {
      return res.status(404).json({ success: false, message: 'Territory not found.' });
    }
    if (branchScoped && Number(t.rows[0].branch_id) !== Number(bid)) {
      return res.status(404).json({ success: false, message: 'Territory not found.' });
    }
    const collectorIds = Array.isArray(req.body.collector_ids) ? req.body.collector_ids : [];
    const result = await replaceTerritoryCollectors(pool, {
      territoryId,
      branchId: t.rows[0].branch_id,
      collectorIds,
    });
    if (!result.ok) {
      return res.status(result.status || 400).json({ success: false, message: result.message });
    }
    await writeAuditFromReq(pool, req, {
      module: 'Territories',
      activity: 'Territory Collector Staffing',
      action: 'Update Territory Collectors',
      description: `Territory #${territoryId}: ${result.collectors.length} collector(s).`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `territory:${territoryId}:collectors`,
      branchId: t.rows[0].branch_id,
    });
    return res.status(200).json({
      success: true,
      message: 'Territory collector assignments updated.',
      data: result.collectors,
    });
  } catch (err) {
    console.error('[Branch Manager] PUT territory collectors error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update territory collectors.' });
  }
});

// GET /api/branch-manager/staff/collectors/:id/saw-priority — prioritized eligible candidates
router.get('/staff/collectors/:id/saw-priority', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const collectorId = Number(req.params.id);
    if (!Number.isFinite(collectorId)) {
      return res.status(400).json({ success: false, message: 'Invalid collector ID.' });
    }
    const allowed = await assertStaffInBranch(pool, user, collectorId, 'collector');
    if (!allowed) {
      return res.status(404).json({ success: false, message: 'Collector not found.' });
    }

    const branchRow = await pool.query(`SELECT branch_id FROM users WHERE id = $1`, [collectorId]);
    const branchId = branchRow.rows[0]?.branch_id ?? user.branchId;
    const scheduledDate = req.query.scheduled_date || manilaDateString();

    // When opening today's Dispatch with stale persisted SAW, refresh before responding.
    let sawPersistedRefresh = null;
    if (String(scheduledDate).slice(0, 10) === manilaDateString()) {
      try {
        const { isSawResultsStale, ensureSawResultsFreshForManilaDate } = await import('../lib/sawRefresh.js');
        if (await isSawResultsStale(pool)) {
          sawPersistedRefresh = await ensureSawResultsFreshForManilaDate(pool, {
            asOfDate: manilaDateString(),
            force: true,
          });
        }
      } catch (refreshErr) {
        console.warn('[Branch Manager] SAW freshness refresh skipped:', refreshErr.message);
      }
    }

    const {
      asOf,
      ranked,
      stats,
      bookStats,
      activeCovers,
      excludedNoGps,
      incompletePending,
    } = await computeCollectorSawPriority(pool, {
      collectorId,
      branchId,
      asOfDate: scheduledDate,
      scheduledDate,
    });

    const { listBmNeedsDecision, listBmWaitingFollowUp, repairOpenFollowUpConsistency } = await import('../lib/collectionFollowUp.js');
    await repairOpenFollowUpConsistency(pool, { asOfDate: scheduledDate });
    const [needsDecision, waitingFollowUp] = await Promise.all([
      listBmNeedsDecision(pool, { branchId, limit: 100 }),
      listBmWaitingFollowUp(pool, { branchId, limit: 100, asOfDate: scheduledDate }),
    ]);

    const assignments = await getCollectionAssignmentsForDate(pool, collectorId, scheduledDate);
    const assignedIds = new Set(assignments.map((a) => Number(a.customer_id)));
    const emptyOwnBook = (Number(bookStats?.ownBook) || 0) === 0;
    const hasCoverage = (Number(bookStats?.coverage) || 0) > 0;
    const emptyBook = emptyOwnBook && !hasCoverage;

    return res.status(200).json({
      success: true,
      data: ranked.map(mapSawPriorityRow),
      meta: {
        asOf,
        stats,
        bookStats,
        activeCovers: activeCovers || [],
        excludedNoGps: excludedNoGps || [],
        incompletePending: incompletePending || [],
        needsDecision: needsDecision || [],
        waitingFollowUp: waitingFollowUp || [],
        scheduledDate,
        assignedCustomerIds: [...assignedIds],
        emptyBook,
        emptyBookMessage: emptyBook
          ? 'No customers are currently assigned to this Collector\'s permanent collection portfolio. Assign this Collector as Primary Collector on customer records, then refresh.'
          : (emptyOwnBook && hasCoverage
            ? 'This collector has no permanent book customers eligible today, but temporary whole-book coverage customers are listed below.'
            : null),
        sawPersistedRefresh,
      },
    });
  } catch (err) {
    console.error('[Branch Manager] GET /staff/collectors/:id/saw-priority error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load priority list.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// Collection follow-up (Needs decision / On hold / Waiting) — no auto-assign
// OM may read; only branch_manager + super_admin may acknowledge / decide.
// ──────────────────────────────────────────────────────────────────────────────
const collectionCaseWriteRoles = requireRole(['branch_manager', 'super_admin']);

router.get('/collection-follow-up/needs-decision', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const { branchScoped: isBranchScoped, bid } = scopeUser(req.currentUser);
    const {
      listBmNeedsDecision,
      escalateOverdueCollectionCases,
      repairOpenFollowUpConsistency,
    } = await import('../lib/collectionFollowUp.js');
    const asOfDate = String(req.query.as_of || req.query.date || '').slice(0, 10) || undefined;
    await repairOpenFollowUpConsistency(pool, { asOfDate });
    try {
      await escalateOverdueCollectionCases(pool, { asOfDate: asOfDate || null });
    } catch (escErr) {
      console.warn('[Branch Manager] escalate overdue collection cases skipped:', escErr.message);
    }
    const rows = await listBmNeedsDecision(pool, {
      branchId: isBranchScoped ? bid : null,
      limit: Math.min(200, Math.max(1, Number(req.query.limit) || 100)),
    });
    return res.status(200).json({ success: true, data: rows, count: rows.length });
  } catch (err) {
    console.error('[Branch Manager] GET /collection-follow-up/needs-decision error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load Needs decision list.' });
  }
});

router.get('/collection-follow-up/on-hold', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const { branchScoped: isBranchScoped, bid } = scopeUser(req.currentUser);
    const {
      listBmOnHold,
      escalateOverdueCollectionCases,
      repairOpenFollowUpConsistency,
    } = await import('../lib/collectionFollowUp.js');
    const asOfDate = String(req.query.as_of || req.query.date || '').slice(0, 10) || undefined;
    await repairOpenFollowUpConsistency(pool, { asOfDate });
    try {
      await escalateOverdueCollectionCases(pool, { asOfDate: asOfDate || null });
    } catch (escErr) {
      console.warn('[Branch Manager] escalate overdue collection cases skipped:', escErr.message);
    }
    const rows = await listBmOnHold(pool, {
      branchId: isBranchScoped ? bid : null,
      limit: Math.min(200, Math.max(1, Number(req.query.limit) || 100)),
    });
    return res.status(200).json({ success: true, data: rows, count: rows.length });
  } catch (err) {
    console.error('[Branch Manager] GET /collection-follow-up/on-hold error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load On-hold list.' });
  }
});

router.get('/collection-follow-up/waiting', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const { branchScoped: isBranchScoped, bid } = scopeUser(req.currentUser);
    const { listBmWaitingFollowUp, repairOpenFollowUpConsistency } = await import('../lib/collectionFollowUp.js');
    const asOfDate = String(req.query.as_of || req.query.date || '').slice(0, 10) || null;
    await repairOpenFollowUpConsistency(pool, { asOfDate: asOfDate || undefined });
    const rows = await listBmWaitingFollowUp(pool, {
      branchId: isBranchScoped ? bid : null,
      limit: Math.min(200, Math.max(1, Number(req.query.limit) || 100)),
      asOfDate,
    });
    return res.status(200).json({ success: true, data: rows, count: rows.length });
  } catch (err) {
    console.error('[Branch Manager] GET /collection-follow-up/waiting error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load Waiting follow-up list.' });
  }
});

router.post('/collection-follow-up/:reportId/acknowledge', requireAuth, collectionCaseWriteRoles, async (req, res) => {
  const pool = req.app.locals.pool;
  const reportId = Number(req.params.reportId);
  if (!Number.isFinite(reportId) || reportId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid report id.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { branchScoped: isBranchScoped, bid } = scopeUser(req.currentUser);
    if (isBranchScoped) {
      const owned = await client.query(
        `SELECT far.report_id
         FROM field_activity_reports far
         JOIN customers c ON c.customer_id = far.customer_id
         WHERE far.report_id = $1 AND c.branch_id = $2`,
        [reportId, bid]
      );
      if (!owned.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Follow-up not found in your branch.' });
      }
    }

    const { acknowledgeBmFollowUp } = await import('../lib/collectionFollowUp.js');
    const result = await acknowledgeBmFollowUp(client, {
      reportId,
      actorUserId: req.currentUser.id,
      note: req.body?.note || null,
    });

    if (!result.alreadyAcknowledged) {
      await writeAuditFromReq(client, req, {
        module: 'Collections',
        activity: 'Follow-up acknowledgement',
        action: 'BM acknowledge follow-up',
        description: `Report #${reportId} · Customer #${result.customerId}`,
        status: AUDIT_STATUS.SUCCESS,
        affectedRecord: `field_activity_reports:${reportId}`,
        branchId: req.currentUser.branchId ?? bid ?? null,
      });
    }

    await client.query('COMMIT');
    return res.status(200).json({
      success: true,
      message: result.alreadyAcknowledged
        ? 'Already acknowledged.'
        : 'Follow-up acknowledged.',
      data: result,
    });
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* ignore */
    }
    const status = Number(err.status) || 500;
    if (status < 500) {
      return res.status(status).json({ success: false, message: err.message });
    }
    console.error('[Branch Manager] POST /collection-follow-up/:reportId/acknowledge error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to acknowledge follow-up.' });
  } finally {
    client.release();
  }
});

router.post('/collection-follow-up/:reportId/resolve', requireAuth, collectionCaseWriteRoles, async (req, res) => {
  const pool = req.app.locals.pool;
  const reportId = Number(req.params.reportId);
  if (!Number.isFinite(reportId) || reportId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid report id.' });
  }
  const action = String(req.body?.action || '').trim();
  const allowedActions = [
    'return_visit', 'send_collector', 'hold', 'close',
    'retry_date', 'reassign_note', // compat → return_visit / send_collector
  ];
  if (!allowedActions.includes(action)) {
    return res.status(400).json({
      success: false,
      message: 'action must be return_visit, send_collector, hold, or close.',
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { branchScoped: isBranchScoped, bid } = scopeUser(req.currentUser);
    if (isBranchScoped) {
      const owned = await client.query(
        `SELECT far.report_id
         FROM field_activity_reports far
         JOIN customers c ON c.customer_id = far.customer_id
         WHERE far.report_id = $1 AND c.branch_id = $2`,
        [reportId, bid]
      );
      if (!owned.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Follow-up not found in your branch.' });
      }
    }

    const { resolveBmFollowUp, resolveLinkedFieldIncidentAlert } = await import('../lib/collectionFollowUp.js');
    const result = await resolveBmFollowUp(client, {
      reportId,
      actorUserId: req.currentUser.id,
      action,
      retryDate: req.body?.retry_date || req.body?.retryDate || null,
      nextVisitDate: req.body?.next_visit_date || req.body?.nextVisitDate || null,
      reviewBy: req.body?.review_by || req.body?.reviewBy || null,
      note: req.body?.note || req.body?.review_notes || null,
      reassignCollectorId: req.body?.reassign_collector_id || req.body?.reassignCollectorId || null,
      assigneeCollectorId: req.body?.assignee_collector_id || req.body?.assigneeCollectorId || null,
      balanceChecked: req.body?.balance_checked ?? req.body?.balanceChecked ?? null,
      closingReason: req.body?.closing_reason || req.body?.closingReason || null,
    });

    await resolveLinkedFieldIncidentAlert(client, {
      reportId,
      actorUserId: req.currentUser.id,
      action: result.action || action,
    });

    await writeAuditFromReq(client, req, {
      module: 'Collections',
      activity: 'Follow-up decision',
      action: `BM follow-up ${result.action || action}`,
      description: [
        `Report #${reportId}`,
        `Customer #${result.customerId}`,
        result.action === 'return_visit' ? `Return visit ${result.nextVisitDate}` : null,
        result.action === 'send_collector' && result.assigneeCollectorId
          ? `Send collector #${result.assigneeCollectorId}`
          : null,
        result.action === 'hold' && result.reviewBy ? `Hold until ${result.reviewBy}` : null,
        result.action === 'close' && result.closingReason ? `Close: ${result.closingReason}` : null,
        String(req.body?.note || req.body?.review_notes || '').trim(),
      ].filter(Boolean).join(' · '),
      status: AUDIT_STATUS.SUCCESS,
      affectedRecord: `field_activity_reports:${reportId}`,
      branchId: req.currentUser.branchId ?? bid ?? null,
    });

    await client.query('COMMIT');

    try {
      const { notifyCollectorOfFollowUpDecision } = await import('../lib/fieldOutcomeNotifications.js');
      const meta = await pool.query(
        `SELECT far.user_id AS collector_id,
                far.assignee_collector_id,
                c.customer_code,
                COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name)), ''), 'Customer')
                  AS customer_name
         FROM field_activity_reports far
         LEFT JOIN customers c ON c.customer_id = far.customer_id
         WHERE far.report_id = $1`,
        [reportId]
      );
      const row = meta.rows[0];
      const decidedAction = result.action || action;
      const note = req.body?.note || req.body?.review_notes || null;
      const customerName = row?.customer_name;
      const customerCode = row?.customer_code;

      if (decidedAction === 'return_visit') {
        await notifyCollectorOfFollowUpDecision(pool, {
          collectorUserId: result.assigneeCollectorId || result.collectorId || row?.collector_id,
          reportId,
          customerName,
          customerCode,
          action: decidedAction,
          nextVisitDate: result.nextVisitDate || null,
          note,
        });
      } else if (decidedAction === 'send_collector') {
        await notifyCollectorOfFollowUpDecision(pool, {
          collectorUserId: result.assigneeCollectorId || result.reassignCollectorId,
          reportId,
          customerName,
          customerCode,
          action: decidedAction,
          nextVisitDate: result.nextVisitDate || null,
          note,
          forSelectedCollector: true,
        });
      } else {
        // hold / close → original recorder
        await notifyCollectorOfFollowUpDecision(pool, {
          collectorUserId: result.collectorId || row?.collector_id,
          reportId,
          customerName,
          customerCode,
          action: decidedAction,
          note,
        });
      }
    } catch (notifyErr) {
      console.error('[Branch Manager] follow-up decision notify:', notifyErr.message);
    }

    const decidedAction = result.action || action;
    return res.status(200).json({
      success: true,
      message: decidedAction === 'return_visit'
        ? `Return visit set to ${result.nextVisitDate}. Publish manually when ready.`
        : decidedAction === 'send_collector'
          ? `Collector #${result.assigneeCollectorId} assigned for ${result.nextVisitDate}. Publish manually when ready.`
          : decidedAction === 'hold'
            ? `Case held until ${result.reviewBy} (excluded from SAW until resolved).`
            : decidedAction === 'close'
              ? `Case closed (${result.closingReason}).`
              : 'Decision saved. Confirm & Publish remains manual — no auto-assign.',
      data: result,
    });
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* ignore */
    }
    const status = Number(err.status) || 500;
    if (status < 500) {
      return res.status(status).json({ success: false, message: err.message });
    }
    console.error('[Branch Manager] POST /collection-follow-up/:reportId/resolve error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to save follow-up decision.' });
  } finally {
    client.release();
  }
});

// POST /api/branch-manager/staff/collectors/:id/route-preview — optimize selected stops before publish
router.post('/staff/collectors/:id/route-preview', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const collectorId = Number(req.params.id);
    if (!Number.isFinite(collectorId)) {
      return res.status(400).json({ success: false, message: 'Invalid collector ID.' });
    }
    const allowed = await assertStaffInBranch(pool, user, collectorId, 'collector');
    if (!allowed) {
      return res.status(404).json({ success: false, message: 'Collector not found.' });
    }

    const branchRow = await pool.query(`SELECT branch_id FROM users WHERE id = $1`, [collectorId]);
    const branchId = branchRow.rows[0]?.branch_id ?? user.branchId;
    const scheduledDate = req.body.scheduled_date || manilaDateString();
    const customerIds = Array.isArray(req.body.customer_ids) ? req.body.customer_ids : [];
    if (!customerIds.length) {
      return res.status(400).json({ success: false, message: 'Provide customer_ids to preview.' });
    }

    const preserveOrder = Boolean(req.body.preserve_order);
    const preview = await previewCollectionRoute(pool, {
      collectorId,
      branchId,
      customerIds,
      scheduledDate,
      asOfDate: scheduledDate,
      preserveOrder,
    });

    return res.status(200).json({
      success: true,
      data: preview.ranked.map(mapSawPriorityRow),
      meta: {
        asOf: preview.asOf,
        stats: preview.stats,
        scheduledDate: preview.scheduledDate,
        published: false,
        preserveOrder,
        roadProvider: preview.stats?.roadProvider || null,
        routeEstimate: preview.stats?.routeEstimate || null,
        routePolyline: preview.routePolyline || null,
        geometryAvailable: Boolean(preview.stats?.geometryAvailable),
        depot: preview.depot || null,
      },
    });
  } catch (err) {
    console.error('[Branch Manager] POST route-preview error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to preview route.' });
  }
});

// POST /api/branch-manager/staff/collectors/:id/collection-assignments — publish collection visits
router.post('/staff/collectors/:id/collection-assignments', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const collectorId = Number(req.params.id);
    if (!Number.isFinite(collectorId)) {
      return res.status(400).json({ success: false, message: 'Invalid collector ID.' });
    }
    const allowed = await assertStaffInBranch(pool, user, collectorId, 'collector');
    if (!allowed) {
      return res.status(404).json({ success: false, message: 'Collector not found.' });
    }

    const branchRow = await pool.query(`SELECT branch_id FROM users WHERE id = $1`, [collectorId]);
    const branchId = branchRow.rows[0]?.branch_id ?? user.branchId;
    if (branchId == null) {
      return res.status(400).json({ success: false, message: 'Collector has no branch assignment.' });
    }

    const scheduledDate = req.body.scheduled_date || manilaDateString();
    const unavailableCheck = await pool.query(
      `SELECT unavailability_id
       FROM collector_unavailability
       WHERE collector_id = $1
         AND status = 'Confirmed'
         AND start_date <= $2::date
         AND end_date >= $2::date
       LIMIT 1`,
      [collectorId, scheduledDate]
    );
    if (unavailableCheck.rows.length) {
      return res.status(409).json({
        success: false,
        message: 'This collector is confirmed unavailable for that work date. Assign temporary cover and publish the covering collector instead.',
      });
    }
    let customerIds = Array.isArray(req.body.customer_ids) ? req.body.customer_ids : [];

    const topN = Number(req.body.assign_top_n);
    if (Number.isFinite(topN) && topN > 0) {
      const { ranked } = await computeCollectorSawPriority(pool, {
        collectorId,
        branchId,
        asOfDate: scheduledDate,
        scheduledDate,
      });
      customerIds = ranked
        .filter((r) => !r.assignment_block)
        .slice(0, topN)
        .map((r) => r.customer_id);
    }

    if (!customerIds.length) {
      return res.status(400).json({
        success: false,
        message: 'Provide customer_ids or assign_top_n with eligible unblocked customers.',
      });
    }

    if (!req.body.preserve_order && customerIds.length > 1) {
      const preview = await previewCollectionRoute(pool, {
        collectorId,
        branchId,
        customerIds,
        scheduledDate,
        asOfDate: scheduledDate,
        preserveOrder: false,
        includeGeometry: false,
      });
      const optimizedIds = preview.ranked.map((row) => Number(row.customer_id));
      const seen = new Set(optimizedIds);
      customerIds = [...optimizedIds, ...customerIds.map(Number).filter((id) => !seen.has(id))];
    }

    const result = await assignCollectionVisits(pool, {
      collectorId,
      branchId,
      customerIds,
      scheduledDate,
    });

    const otherConflicts = (result.skipped || []).filter(
      (s) => s.reason === 'assigned_to_other_collector' || s.reason === 'assignment_conflict'
    );

    if (result.created.length) {
      const ids = result.created.map((row) => Number(row.customer_id));
      const names = await pool.query(
        `SELECT customer_id,
                COALESCE(NULLIF(TRIM(CONCAT_WS(' ', first_name, last_name)), ''), 'Customer') AS customer_name
         FROM customers
         WHERE customer_id = ANY($1::int[])`,
        [ids]
      );
      const byId = new Map(names.rows.map((row) => [Number(row.customer_id), row.customer_name]));
      await notifyScheduleAssigned(pool, {
        userId: collectorId,
        scheduledDate: result.scheduledDate,
        visitType: 'Collection',
        customerNames: ids.map((id) => byId.get(id) || 'Customer'),
      });
    }

    if (!result.created.length && otherConflicts.length) {
      return res.status(409).json({
        success: false,
        message: 'One or more customers are already assigned to another collector for this date.',
        data: result,
      });
    }

    const skippedEarlier = (result.skipped || []).filter((s) => s.reason === 'open_pending_earlier');
    const skippedEligible = (result.skipped || []).filter((s) => (
      ['not_overdue', 'no_balance', 'not_in_book', 'inactive_customer', 'not_in_branch', 'not_eligible']
        .includes(s.reason)
    ));

    let message = 'No new visits created (selected customers were already scheduled).';
    if (result.created.length) {
      message = `Published ${result.created.length} collection visit(s) for ${result.scheduledDate}.`;
      if (skippedEligible.length) {
        message += ` ${skippedEligible.length} skipped (no longer overdue, unpaid, or in this collector's book/cover).`;
      }
      if (skippedEarlier.length) {
        message += ` ${skippedEarlier.length} skipped (still have an earlier open Pending visit — clear or rebook first).`;
      }
    } else if (skippedEarlier.length && !otherConflicts.length) {
      message = 'No visits published — one or more customers still have an earlier open Pending collection visit. Use Rebook incomplete or clear the earlier date first.';
    } else if (skippedEligible.length && !otherConflicts.length) {
      message = 'No visits published — selected customers are not eligible for SAW dispatch on this work date (must be overdue with open balance in this collector\'s book or cover).';
    }

    return res.status(201).json({
      success: true,
      message,
      data: result,
    });
  } catch (err) {
    console.error('[Branch Manager] POST collection-assignments error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to assign collection visits.' });
  }
});

// DELETE /api/branch-manager/staff/collectors/:id/collection-assignments — remove Pending general Collection stops
router.delete('/staff/collectors/:id/collection-assignments', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const collectorId = Number(req.params.id);
    if (!Number.isFinite(collectorId)) {
      return res.status(400).json({ success: false, message: 'Invalid collector ID.' });
    }
    const allowed = await assertStaffInBranch(pool, user, collectorId, 'collector');
    if (!allowed) {
      return res.status(404).json({ success: false, message: 'Collector not found.' });
    }

    const scheduledDate = req.body?.scheduled_date || req.query?.scheduled_date || manilaDateString();
    const customerIds = Array.isArray(req.body?.customer_ids) ? req.body.customer_ids : null;

    const result = await unpublishCollectionVisits(pool, {
      collectorId,
      scheduledDate,
      customerIds,
    });

    return res.status(200).json({
      success: true,
      message: result.removedCount
        ? `Removed ${result.removedCount} pending stop(s) from ${result.scheduledDate}. Completed and Spot Cash visits were not changed.`
        : 'No pending general Collection stops to remove for that date.',
      data: result,
    });
  } catch (err) {
    console.error('[Branch Manager] DELETE collection-assignments error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to unpublish collection visits.' });
  }
});

// POST /api/branch-manager/staff/collectors/:id/collection-rebook-incomplete
// Clear earlier Pending stops for this collector and return candidates for the target date (no auto-publish).
router.post('/staff/collectors/:id/collection-rebook-incomplete', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const collectorId = Number(req.params.id);
    if (!Number.isFinite(collectorId)) {
      return res.status(400).json({ success: false, message: 'Invalid collector ID.' });
    }
    const allowed = await assertStaffInBranch(pool, user, collectorId, 'collector');
    if (!allowed) {
      return res.status(404).json({ success: false, message: 'Collector not found.' });
    }

    const branchRow = await pool.query(`SELECT branch_id FROM users WHERE id = $1`, [collectorId]);
    const branchId = branchRow.rows[0]?.branch_id ?? user.branchId;
    if (branchId == null) {
      return res.status(400).json({ success: false, message: 'Collector has no branch assignment.' });
    }

    const targetDate = req.body?.target_date || req.body?.scheduled_date || manilaDateString();
    const fromDates = Array.isArray(req.body?.from_dates) ? req.body.from_dates : null;

    const result = await rebookIncompleteCollectionVisits(pool, {
      collectorId,
      branchId,
      targetDate,
      fromDates,
    });

    let message = 'No earlier pending stops to clear for this collector.';
    if (result.removedCount) {
      const handoffN = Number(result.handoffClearedCount) || 0;
      message = handoffN > 0
        ? `Cleared ${result.removedCount} earlier pending stop(s) (${handoffN} returned from expired cover). Ownership stays with this Primary Collector.`
        : `Cleared ${result.removedCount} earlier pending stop(s).`;
      if (result.candidateCustomerIds?.length) {
        message += ` ${result.candidateCustomerIds.length} ready to select for ${result.targetDate} — review SAW order, then Confirm & Publish.`;
      } else {
        message += ' None are currently eligible to publish on the target date (check Blocked / eligibility).';
      }
    }

    return res.status(200).json({
      success: true,
      message,
      data: result,
    });
  } catch (err) {
    console.error('[Branch Manager] POST collection-rebook-incomplete error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to rebook incomplete collection visits.' });
  }
});

// GET /api/branch-manager/spot-cash-pickups — Cash Spot Cash invoices awaiting same-day pickup
router.get('/spot-cash-pickups', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const branchId = isUnscoped(user) ? (Number(req.query.branch_id) || null) : user.branchId;
    if (branchId == null) {
      return res.status(400).json({ success: false, message: 'Branch scope is required.' });
    }
    const today = manilaDateString();
    const result = await pool.query(
      `SELECT si.sales_invoices_id,
              si.invoice_number,
              si.customer_id,
              si.total_amount::float AS amount_due,
              si.final_obligation::float AS final_obligation,
              si.invoices_date::text AS invoices_date,
              si.due_date::text AS due_date,
              si.spot_cash_settlement,
              si.status AS invoice_status,
              si.notes,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), 'Customer') AS customer_name,
              c.contact_phone,
              c.customer_code,
              c.account_manager_id,
              c.latitude::float AS cust_lat,
              c.longitude::float AS cust_lon,
              b.latitude::float AS branch_lat,
              b.longitude::float AS branch_lon,
              sa.full_name AS sales_agent_name,
              fv.visit_id,
              fv.user_id AS assigned_collector_id,
              fv.status AS visit_status,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', col.first_name, col.last_name)), ''), col.full_name) AS assigned_collector_name
       FROM sales_invoices si
       JOIN customers c ON c.customer_id = si.customer_id
       JOIN branches b ON b.id = si.branch_id
       LEFT JOIN users sa ON sa.id = si.sales_agent_id
       LEFT JOIN field_visits fv
         ON fv.visit_id = si.spot_cash_pickup_visit_id
        AND fv.visit_type = 'Collection'
        AND fv.status IN ('Pending', 'Completed')
       LEFT JOIN users col ON col.id = fv.user_id
       WHERE si.branch_id = $1
         AND si.pay_type = 'full'
         AND si.spot_cash_settlement = 'awaiting_pickup'
         AND si.status = 'Confirmed'
       ORDER BY si.invoices_date DESC, si.sales_invoices_id DESC`,
      [branchId]
    );

    const suggestions = await suggestCollectorsForSpotCashPickups(pool, {
      branchId,
      scheduledDate: today,
      pickups: result.rows,
    });

    const data = result.rows.map((row) => {
      const hint = suggestions.get(Number(row.customer_id)) || null;
      return {
        ...row,
        suggested_collector: hint?.suggested || null,
        suggested_collectors: hint?.alternatives || [],
      };
    });

    return res.status(200).json({
      success: true,
      data,
      meta: { today, branchId, count: data.length },
    });
  } catch (err) {
    console.error('[Branch Manager] GET /spot-cash-pickups error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load Spot Cash pickups.' });
  }
});

// POST /api/branch-manager/spot-cash-pickups/:invoiceId/assign — same-day collector pickup
router.post('/spot-cash-pickups/:invoiceId/assign', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const invoiceId = Number(req.params.invoiceId);
    const collectorId = Number(req.body.collector_id);
    const scheduledDate = req.body.scheduled_date || manilaDateString();
    if (!Number.isFinite(invoiceId) || !Number.isFinite(collectorId)) {
      return res.status(400).json({ success: false, message: 'Valid invoiceId and collector_id are required.' });
    }
    if (scheduledDate !== manilaDateString()) {
      return res.status(400).json({
        success: false,
        message: 'Spot Cash Cash pickups must be assigned for today (same-day).',
      });
    }

    const invoice = await pool.query(
      `SELECT si.sales_invoices_id, si.invoice_number, si.customer_id, si.branch_id,
              si.spot_cash_settlement, si.pay_type, si.status,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), 'Customer') AS customer_name
       FROM sales_invoices si
       JOIN customers c ON c.customer_id = si.customer_id
       WHERE si.sales_invoices_id = $1`,
      [invoiceId]
    );
    if (!invoice.rows.length) {
      return res.status(404).json({ success: false, message: 'Invoice not found.' });
    }
    const inv = invoice.rows[0];
    if (!isUnscoped(user) && Number(inv.branch_id) !== Number(user.branchId)) {
      return res.status(403).json({ success: false, message: 'Invoice is outside your branch.' });
    }
    if (inv.spot_cash_settlement !== 'awaiting_pickup' || inv.pay_type !== 'full') {
      return res.status(400).json({
        success: false,
        message: 'Only Spot Cash invoices awaiting pickup can be assigned.',
      });
    }
    if (String(inv.status || '') !== 'Confirmed') {
      return res.status(400).json({
        success: false,
        message: 'Acknowledge the sales invoice in Approval Center before assigning a same-day pickup.',
      });
    }

    const allowed = await assertStaffInBranch(pool, user, collectorId, 'collector');
    if (!allowed) {
      return res.status(404).json({ success: false, message: 'Collector not found in your branch.' });
    }

    const unavailableSpot = await pool.query(
      `SELECT unavailability_id
       FROM collector_unavailability
       WHERE collector_id = $1
         AND status = 'Confirmed'
         AND start_date <= $2::date
         AND end_date >= $2::date
       LIMIT 1`,
      [collectorId, scheduledDate]
    );
    if (unavailableSpot.rows.length) {
      return res.status(409).json({
        success: false,
        message: 'This collector is confirmed unavailable today and cannot take Spot Cash pickups.',
      });
    }

    const result = await assignSpotCashPickupVisit(pool, {
      collectorId,
      branchId: inv.branch_id,
      customerId: inv.customer_id,
      invoiceId,
      scheduledDate,
    });

    if (!result.ok) {
      const reason = result.reason || 'assignment_conflict';
      return res.status(409).json({
        success: false,
        message: reason === 'assigned_to_other_collector'
          ? `Already assigned to ${result.assigned_collector_name || 'another collector'} for today.`
          : reason === 'not_in_branch'
            ? 'Customer is outside this branch.'
            : 'Could not create a same-day pickup visit (duplicate assignment).',
        data: result,
      });
    }

    if (result.created) {
      await notifyScheduleAssigned(pool, {
        userId: collectorId,
        scheduledDate: result.scheduledDate,
        visitType: 'Collection',
        customerNames: [inv.customer_name],
      });
    }

    await writeAuditFromReq(pool, req, {
      module: 'Collections and Payments',
      activity: 'Assign Spot Cash pickup',
      action: 'Assign Spot Cash pickup',
      description: `${inv.invoice_number} → collector ${collectorId} for ${scheduledDate}`.slice(0, 150),
      status: AUDIT_STATUS.CREATED,
      affectedRecord: `invoice:${invoiceId}`,
      branchId: inv.branch_id,
    });

    return res.status(result.created ? 201 : 200).json({
      success: true,
      message: result.created
        ? `Assigned same-day Spot Cash pickup for ${inv.invoice_number}.`
        : `Pickup for ${inv.invoice_number} is already assigned to this collector.`,
      data: {
        ...result,
        invoice_number: inv.invoice_number,
        customer_id: inv.customer_id,
      },
    });
  } catch (err) {
    console.error('[Branch Manager] POST /spot-cash-pickups/:invoiceId/assign error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to assign Spot Cash pickup.' });
  }
});

// GET /api/branch-manager/spot-cash-missed — flagged missed pickups (ops fault; never auto-cancelled)
router.get('/spot-cash-missed', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const branchId = isUnscoped(user) ? (req.query.branch_id ? Number(req.query.branch_id) : null) : user.branchId;
    if (branchId == null) {
      return res.status(400).json({ success: false, message: 'Branch scope is required.' });
    }
    const today = manilaDateString();
    const result = await pool.query(
      `SELECT si.sales_invoices_id,
              si.invoice_number,
              si.customer_id,
              si.total_amount::float AS amount_due,
              si.invoices_date::text AS invoices_date,
              si.due_date::text AS due_date,
              si.spot_cash_settlement,
              si.spot_cash_missed_kind,
              si.spot_cash_missed_at,
              si.delay_fault,
              si.spot_cash_bm_due_date::text AS spot_cash_bm_due_date,
              si.spot_cash_escalated_at,
              si.status AS invoice_status,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), 'Customer') AS customer_name,
              c.contact_phone,
              c.customer_code,
              fv.visit_id,
              fv.user_id AS assigned_collector_id,
              fv.status AS visit_status,
              fv.scheduled_date::text AS visit_scheduled_date,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', col.first_name, col.last_name)), ''), col.full_name) AS assigned_collector_name,
              GREATEST(
                0,
                ($2::date - COALESCE(si.spot_cash_missed_at::date, si.invoices_date, si.due_date))
              )::int AS days_missed
       FROM sales_invoices si
       JOIN customers c ON c.customer_id = si.customer_id
       LEFT JOIN field_visits fv ON fv.visit_id = si.spot_cash_pickup_visit_id
       LEFT JOIN users col ON col.id = fv.user_id
       WHERE si.branch_id = $1
         AND si.pay_type = 'full'
         AND si.spot_cash_settlement = 'awaiting_pickup'
         AND si.spot_cash_missed_kind IS NOT NULL
         AND si.status IN ('Confirmed', 'Pending Review')
       ORDER BY si.spot_cash_missed_at ASC NULLS LAST, si.sales_invoices_id ASC`,
      [branchId, today]
    );
    return res.status(200).json({
      success: true,
      data: result.rows,
      meta: { today, branchId, count: result.rows.length },
    });
  } catch (err) {
    console.error('[Branch Manager] GET /spot-cash-missed error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load missed Spot Cash pickups.' });
  }
});

// GET /api/branch-manager/spot-cash-missed/report — by cause and collector
router.get('/spot-cash-missed/report', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const branchId = isUnscoped(user) ? (req.query.branch_id ? Number(req.query.branch_id) : null) : user.branchId;
    if (branchId == null) {
      return res.status(400).json({ success: false, message: 'Branch scope is required.' });
    }
    const byCause = await pool.query(
      `SELECT COALESCE(si.spot_cash_missed_kind, 'unknown') AS cause,
              COUNT(*)::int AS count,
              COALESCE(SUM(si.total_amount), 0)::float AS amount
       FROM sales_invoices si
       WHERE si.branch_id = $1
         AND si.pay_type = 'full'
         AND si.spot_cash_missed_kind IS NOT NULL
         AND (
           si.spot_cash_settlement = 'awaiting_pickup'
           OR si.spot_cash_missed_at >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila') - INTERVAL '30 days'
         )
       GROUP BY COALESCE(si.spot_cash_missed_kind, 'unknown')
       ORDER BY count DESC`,
      [branchId]
    );
    const byCollector = await pool.query(
      `SELECT fv.user_id AS collector_id,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.full_name, 'Unassigned') AS collector_name,
              COUNT(*)::int AS count,
              COALESCE(SUM(si.total_amount), 0)::float AS amount
       FROM sales_invoices si
       LEFT JOIN field_visits fv ON fv.visit_id = si.spot_cash_pickup_visit_id
       LEFT JOIN users u ON u.id = fv.user_id
       WHERE si.branch_id = $1
         AND si.pay_type = 'full'
         AND si.spot_cash_missed_kind = 'assigned_not_closed'
         AND (
           si.spot_cash_settlement = 'awaiting_pickup'
           OR si.spot_cash_missed_at >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila') - INTERVAL '30 days'
         )
       GROUP BY fv.user_id, u.first_name, u.last_name, u.full_name
       ORDER BY count DESC`,
      [branchId]
    );
    return res.status(200).json({
      success: true,
      data: {
        by_cause: byCause.rows,
        by_collector: byCollector.rows,
      },
    });
  } catch (err) {
    console.error('[Branch Manager] GET /spot-cash-missed/report error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load missed Spot Cash report.' });
  }
});

router.post('/spot-cash-missed/:invoiceId/reassign', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const invoiceId = Number(req.params.invoiceId);
    const collectorId = Number(req.body.collector_id);
    const scheduledDate = req.body.scheduled_date || manilaDateString();
    if (!Number.isFinite(invoiceId) || !Number.isFinite(collectorId)) {
      return res.status(400).json({ success: false, message: 'Valid invoiceId and collector_id are required.' });
    }
    const invCheck = await pool.query(
      `SELECT branch_id FROM sales_invoices WHERE sales_invoices_id = $1`,
      [invoiceId]
    );
    if (!invCheck.rows.length) {
      return res.status(404).json({ success: false, message: 'Invoice not found.' });
    }
    if (!isUnscoped(user) && Number(invCheck.rows[0].branch_id) !== Number(user.branchId)) {
      return res.status(403).json({ success: false, message: 'Invoice is outside your branch.' });
    }
    const allowed = await assertStaffInBranch(pool, user, collectorId, 'collector');
    if (!allowed) {
      return res.status(404).json({ success: false, message: 'Collector not found in your branch.' });
    }
    const { reassignOrScheduleMissedSpotCash } = await import('../lib/spotCashMissedPickup.js');
    const result = await reassignOrScheduleMissedSpotCash(pool, {
      invoiceId,
      collectorId,
      scheduledDate,
      actorUserId: user.id,
      note: req.body.note,
      lateReason: req.body.late_reason,
      action: 'reassign',
      ipAddress: req.ip || '127.0.0.1',
    });
    await notifyScheduleAssigned(pool, {
      userId: collectorId,
      scheduledDate: result.scheduledDate,
      visitType: 'Collection',
      customerNames: [result.customer_name],
    });
    return res.status(200).json({
      success: true,
      message: `Reassigned Spot Cash pickup ${result.invoice_number} for ${result.scheduledDate}.`,
      data: result,
    });
  } catch (err) {
    if (err?.name === 'ApplyError') {
      return res.status(err.status || 400).json({ success: false, message: err.message });
    }
    console.error('[Branch Manager] POST /spot-cash-missed/:invoiceId/reassign error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to reassign missed Spot Cash pickup.' });
  }
});

router.post('/spot-cash-missed/:invoiceId/schedule-next-day', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const invoiceId = Number(req.params.invoiceId);
    const collectorId = Number(req.body.collector_id);
    const today = manilaDateString();
    const [y, m, d] = today.split('-').map(Number);
    const next = new Date(Date.UTC(y, m - 1, d + 1, 12)).toISOString().slice(0, 10);
    const scheduledDate = req.body.scheduled_date || next;
    if (!Number.isFinite(invoiceId) || !Number.isFinite(collectorId)) {
      return res.status(400).json({ success: false, message: 'Valid invoiceId and collector_id are required.' });
    }
    const invCheck = await pool.query(
      `SELECT branch_id FROM sales_invoices WHERE sales_invoices_id = $1`,
      [invoiceId]
    );
    if (!invCheck.rows.length) {
      return res.status(404).json({ success: false, message: 'Invoice not found.' });
    }
    if (!isUnscoped(user) && Number(invCheck.rows[0].branch_id) !== Number(user.branchId)) {
      return res.status(403).json({ success: false, message: 'Invoice is outside your branch.' });
    }
    const allowed = await assertStaffInBranch(pool, user, collectorId, 'collector');
    if (!allowed) {
      return res.status(404).json({ success: false, message: 'Collector not found in your branch.' });
    }
    const { reassignOrScheduleMissedSpotCash } = await import('../lib/spotCashMissedPickup.js');
    const result = await reassignOrScheduleMissedSpotCash(pool, {
      invoiceId,
      collectorId,
      scheduledDate,
      actorUserId: user.id,
      note: req.body.note,
      lateReason: req.body.late_reason,
      action: 'schedule_next_day',
      ipAddress: req.ip || '127.0.0.1',
    });
    await notifyScheduleAssigned(pool, {
      userId: collectorId,
      scheduledDate: result.scheduledDate,
      visitType: 'Collection',
      customerNames: [result.customer_name],
    });
    return res.status(200).json({
      success: true,
      message: `Scheduled next-day Spot Cash pickup ${result.invoice_number} for ${result.scheduledDate}. Full amount + Spot Cash rules still apply.`,
      data: result,
    });
  } catch (err) {
    if (err?.name === 'ApplyError') {
      return res.status(err.status || 400).json({ success: false, message: err.message });
    }
    console.error('[Branch Manager] POST /spot-cash-missed/:invoiceId/schedule-next-day error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to schedule next-day Spot Cash pickup.' });
  }
});

router.post('/spot-cash-missed/:invoiceId/void', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const invoiceId = Number(req.params.invoiceId);
    if (!Number.isFinite(invoiceId)) {
      return res.status(400).json({ success: false, message: 'Valid invoiceId is required.' });
    }
    const invCheck = await pool.query(
      `SELECT branch_id, invoice_number FROM sales_invoices WHERE sales_invoices_id = $1`,
      [invoiceId]
    );
    if (!invCheck.rows.length) {
      return res.status(404).json({ success: false, message: 'Invoice not found.' });
    }
    if (!isUnscoped(user) && Number(invCheck.rows[0].branch_id) !== Number(user.branchId)) {
      return res.status(403).json({ success: false, message: 'Invoice is outside your branch.' });
    }
    const { voidMissedSpotCashSale } = await import('../lib/spotCashMissedPickup.js');
    const { publishStockAlerts } = await import('../lib/operationalNotifications.js');
    const cancelled = await voidMissedSpotCashSale(pool, {
      invoiceId,
      actorUserId: user.id,
      note: req.body.note,
      lateReason: req.body.late_reason,
      ipAddress: req.ip || '127.0.0.1',
    });
    if (cancelled?.stockAlerts?.length) {
      try { await publishStockAlerts(pool, cancelled.stockAlerts); } catch { /* ignore */ }
    }
    return res.status(200).json({
      success: true,
      message: `Spot Cash sale ${cancelled?.invoiceNumber || invCheck.rows[0].invoice_number} voided. Stock returned and charge reversed.`,
      data: cancelled,
    });
  } catch (err) {
    if (err?.name === 'ApplyError') {
      return res.status(err.status || 400).json({ success: false, message: err.message });
    }
    console.error('[Branch Manager] POST /spot-cash-missed/:invoiceId/void error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to void missed Spot Cash sale.' });
  }
});

router.post('/spot-cash-missed/:invoiceId/release-goods', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const invoiceId = Number(req.params.invoiceId);
    if (!Number.isFinite(invoiceId)) {
      return res.status(400).json({ success: false, message: 'Valid invoiceId is required.' });
    }
    const invCheck = await pool.query(
      `SELECT branch_id FROM sales_invoices WHERE sales_invoices_id = $1`,
      [invoiceId]
    );
    if (!invCheck.rows.length) {
      return res.status(404).json({ success: false, message: 'Invoice not found.' });
    }
    if (!isUnscoped(user) && Number(invCheck.rows[0].branch_id) !== Number(user.branchId)) {
      return res.status(403).json({ success: false, message: 'Invoice is outside your branch.' });
    }
    const { markSpotCashGoodsReleased } = await import('../lib/spotCashMissedPickup.js');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await markSpotCashGoodsReleased(client, {
        invoiceId,
        actorUserId: user.id,
        note: req.body.note || 'Goods released after Spot Cash payment collected.',
        lateReason: req.body.late_reason || 'other',
      });
      await client.query('COMMIT');
      return res.status(200).json({
        success: true,
        message: result.alreadyReleased
          ? 'Goods were already marked released.'
          : 'Goods released after payment.',
        data: result,
      });
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    if (err?.name === 'ApplyError') {
      return res.status(err.status || 400).json({ success: false, message: err.message });
    }
    console.error('[Branch Manager] POST /spot-cash-missed/:invoiceId/release-goods error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to release Spot Cash goods.' });
  }
});

// GET /api/branch-manager/staff/collectors/:id — profile + published route for selected date
router.get('/staff/collectors/:id', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const collectorId = Number(req.params.id);
    if (!Number.isFinite(collectorId)) {
      return res.status(400).json({ success: false, message: 'Invalid collector ID.' });
    }
    const allowed = await assertStaffInBranch(pool, user, collectorId, 'collector');
    if (!allowed) {
      return res.status(404).json({ success: false, message: 'Collector not found.' });
    }

    const scheduledDate = String(req.query.scheduled_date || req.query.date || manilaDateString()).slice(0, 10);

    const profileRes = await pool.query(
      `SELECT u.id, u.first_name, u.last_name, u.email, u.phone, u.employee_id,
              u.status, u.created_at, u.branch_id, b.name AS branch_name
       FROM users u
       LEFT JOIN branches b ON b.id = u.branch_id
       WHERE u.id = $1`,
      [collectorId]
    );
    const profile = profileRes.rows[0];
    if (!profile) {
      return res.status(404).json({ success: false, message: 'Collector not found.' });
    }

    const [bookRes, publishedRes, historyRes, unavailRes] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS book_size
         FROM customers
         WHERE account_manager_id = $1 AND status = 'Active'`,
        [collectorId]
      ),
      // Fast published-route read — no OSRM. Priority candidates come from saw-priority.
      pool.query(
        `SELECT fv.visit_id, fv.status, fv.visit_outcome, fv.scheduled_date,
                fv.sales_invoice_id,
                fv.dispatch_snapshot_json,
                c.customer_id, c.customer_code, c.address,
                c.latitude, c.longitude, c.account_manager_id,
                t.territory_name,
                COALESCE(ca.outstanding_balance, 0)::float AS current_outstanding_balance,
                COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), 'Customer') AS customer_name,
                COALESCE(NULLIF(TRIM(CONCAT_WS(' ', am.first_name, am.last_name)), ''), am.full_name) AS account_manager_name,
                (
                  SELECT MIN(si.due_date)::text
                  FROM sales_invoices si
                  WHERE si.customer_id = c.customer_id
                    AND si.status IN ('Confirmed', 'Pending Review')
                    AND si.due_date IS NOT NULL
                ) AS due_date
         FROM field_visits fv
         JOIN customers c ON c.customer_id = fv.customer_id
         LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
         LEFT JOIN users am ON am.id = c.account_manager_id
         LEFT JOIN territories t ON t.territory_id = c.territory_id
         WHERE fv.user_id = $1
           AND fv.visit_type = 'Collection'
           AND fv.scheduled_date = $2::date
           AND fv.status <> 'Cancelled'
         ORDER BY fv.route_sequence ASC NULLS LAST, fv.visit_id ASC`,
        [collectorId, scheduledDate]
      ),
      pool.query(
        `SELECT fv.visit_id, fv.scheduled_date, fv.status,
                c.customer_id, c.first_name || ' ' || c.last_name AS customer_name,
                c.address, COALESCE(ca.outstanding_balance, 0)::float AS outstanding_balance
         FROM field_visits fv
         JOIN customers c ON c.customer_id = fv.customer_id
         LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
         WHERE fv.user_id = $1
           AND fv.visit_type = 'Collection'
           AND fv.scheduled_date < $2::date
         ORDER BY fv.scheduled_date DESC, fv.visit_id DESC
         LIMIT 30`,
        [collectorId, scheduledDate]
      ),
      pool.query(
        `SELECT unavailability_id, start_date::text AS start_date, end_date::text AS end_date,
                status, reason, review_notes
         FROM collector_unavailability
         WHERE collector_id = $1
           AND status = 'Confirmed'
           AND start_date <= $2::date
           AND end_date >= $2::date
         ORDER BY unavailability_id
         LIMIT 1`,
        [collectorId, scheduledDate]
      ),
    ]);
    const unavailable = Boolean(unavailRes.rows[0]);

    const publishedStops = publishedRes.rows.map((row, idx) => {
      const snap = row.dispatch_snapshot_json && typeof row.dispatch_snapshot_json === 'object'
        ? row.dispatch_snapshot_json
        : (typeof row.dispatch_snapshot_json === 'string'
          ? (() => { try { return JSON.parse(row.dispatch_snapshot_json); } catch { return {}; } })()
          : {});
      const hasSnap = snap && (
        Array.isArray(snap.visit_reasons)
        || snap.outstanding_balance != null
        || snap.due_date
      );
      const dueDate = hasSnap && snap.due_date ? snap.due_date : row.due_date;
      const daysOverdue = hasSnap && snap.days_overdue != null
        ? Number(snap.days_overdue)
        : daysOverdueFromDueDate(scheduledDate, dueDate);
      // Pre-visit reason/balance from publish snapshot. Do not recompute live follow-up
      // chips onto Completed Route (those are post-visit outcomes).
      const visitReasons = hasSnap && Array.isArray(snap.visit_reasons) && snap.visit_reasons.length
        ? snap.visit_reasons
        : buildVisitReasons({
          days_overdue: daysOverdue,
          due_date: dueDate,
          invoice_status: dueDate ? 'Unpaid' : null,
          sales_invoice_id: row.sales_invoice_id,
        });
      const outstandingBalance = hasSnap && snap.outstanding_balance != null
        ? Number(snap.outstanding_balance)
        : Number(row.current_outstanding_balance) || 0;
      return {
        stopNumber: idx + 1,
        visitId: row.visit_id,
        customerId: row.customer_id,
        customerCode: row.customer_code,
        account: row.customer_name,
        customerName: row.customer_name,
        address: row.address,
        territoryName: row.territory_name || null,
        outstandingBalance,
        currentOutstandingBalance: Number(row.current_outstanding_balance) || 0,
        dueDate: dueDate || null,
        daysOverdue,
        follow_up_chip: hasSnap ? (snap.follow_up_chip || null) : null,
        follow_up_reason: hasSnap ? (snap.follow_up_reason || null) : null,
        followup_remark: hasSnap ? (snap.followup_remark || null) : null,
        ptp_remark: hasSnap ? (snap.ptp_remark || null) : null,
        status: row.status || 'Pending',
        visitOutcome: row.visit_outcome || null,
        visitReasons,
        dispatchSnapshot: hasSnap ? snap : null,
        scheduledDate,
        accountManagerId: row.account_manager_id != null ? Number(row.account_manager_id) : null,
        accountManagerName: row.account_manager_name || null,
        bookSource: Number(row.account_manager_id) === Number(collectorId)
          ? 'own_book'
          : (row.account_manager_id != null ? 'coverage' : 'own_book'),
        priorityScore: null,
        priorityRank: null,
        lat: row.latitude != null ? Number(row.latitude) : null,
        lng: row.longitude != null ? Number(row.longitude) : null,
        latitude: row.latitude != null ? Number(row.latitude) : null,
        longitude: row.longitude != null ? Number(row.longitude) : null,
        amount: null,
      };
    });

    const completed = publishedStops.filter((s) => s.status === 'Completed').length;
    const pending = publishedStops.filter((s) => s.status === 'Pending').length;
    const manilaToday = manilaDateString();
    let todayRouteStatus = 'No Route';
    if (publishedStops.length && pending === 0) todayRouteStatus = 'Completed';
    else if (publishedStops.length && completed > 0) todayRouteStatus = 'In Progress';
    else if (publishedStops.length) todayRouteStatus = 'Published';
    if (scheduledDate < manilaToday && publishedStops.length && pending > 0) {
      todayRouteStatus = 'Needs Attention';
    }

    const mapMarkers = publishedStops
      .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng) && !(r.lat === 0 && r.lng === 0))
      .map((r) => {
        const outcome = String(r.visitOutcome || '').trim().toLowerCase();
        const remarks = String(r.ptp_remark || '');
        let color = '#153450';
        if (r.status === 'Completed') {
          if (
            outcome === 'early settlement'
            || outcome === 'settled in full'
            || /early settlement/i.test(remarks)
          ) {
            color = '#047857';
          } else if (
            outcome === 'promise to pay'
            || outcome.includes('promise')
            || /promised pay date/i.test(remarks)
          ) {
            color = '#2563eb';
          } else if (outcome === 'partial' || outcome.includes('partial')) {
            color = '#d97706';
          } else if (
            outcome === 'collected'
            || outcome === 'paid'
            || !outcome
          ) {
            color = '#10b981';
          } else {
            color = '#94a3b8';
          }
        }
        const outcomeLabel = r.visitOutcome ? ` · ${r.visitOutcome}` : '';
        return {
          id: `stop-${r.visitId || r.customerId}`,
          position: [r.lat, r.lng],
          label: String(r.stopNumber),
          color,
          popup: `#${r.stopNumber} ${r.customerName} (${r.status}${outcomeLabel})`,
        };
      });

    // Published route road line — OSRM only (full route, then pairwise legs). No straight connectors.
    let polylines = [];
    let roadProvider = null;
    const orderedMapStops = publishedStops.filter(
      (r) => Number.isFinite(r.lat) && Number.isFinite(r.lng) && !(r.lat === 0 && r.lng === 0)
    );
    if (orderedMapStops.length >= 1 && profile.branch_id != null) {
      try {
        const branchRes = await pool.query(
          `SELECT latitude::float AS latitude, longitude::float AS longitude
           FROM branches WHERE id = $1`,
          [profile.branch_id]
        );
        const depotLat = Number(branchRes.rows[0]?.latitude);
        const depotLon = Number(branchRes.rows[0]?.longitude);
        const hasDepot = Number.isFinite(depotLat) && Number.isFinite(depotLon)
          && !(depotLat === 0 && depotLon === 0);
        const waypoints = [
          ...(hasDepot ? [[depotLon, depotLat]] : []),
          ...orderedMapStops.map((s) => [s.lng, s.lat]),
        ];
        if (waypoints.length >= 2) {
          const { osrmDrivingRouteReliable } = await import('../lib/osrm.js');
          const road = await osrmDrivingRouteReliable(waypoints, { timeoutMs: 12000 });
          if (road?.positions?.length >= 2) {
            polylines = [{
              id: 'published-road-route',
              positions: road.positions,
              color: '#1d4ed8',
              weight: 5,
              opacity: 0.9,
            }];
            roadProvider = road.provider || 'osrm';
          }
        }
      } catch (roadErr) {
        console.warn(
          '[Branch Manager] published route geometry unavailable:',
          roadErr?.message || roadErr
        );
      }
    }

    const territories = await listTerritoriesForCollector(pool, {
      collectorId,
      branchId: profile.branch_id,
    });

    return res.status(200).json({
      success: true,
      data: {
        profile: {
          id: String(profile.id),
          name: `${profile.first_name} ${profile.last_name}`,
          email: profile.email || null,
          phone: profile.phone || null,
          employeeCode: profile.employee_id || null,
          status: profile.status || 'Active',
          branchId: profile.branch_id ?? null,
          branchName: profile.branch_name || null,
          joinedAt: profile.created_at || null,
          accountBookSize: Number(bookRes.rows[0]?.book_size) || 0,
          todayRouteStatus,
          unavailable,
          unavailability: unavailRes.rows[0] || null,
          territories,
        },
        scheduledDate,
        publishedRoute: publishedStops,
        route: publishedStops,
        routeStats: {
          eligibleCustomers: null,
          customersInBook: Number(bookRes.rows[0]?.book_size) || 0,
          portfolioCustomers: Number(bookRes.rows[0]?.book_size) || 0,
          alreadyAssignedToday: publishedStops.length,
          publishedStops: publishedStops.length,
          completed,
          remaining: pending,
          blockedAssignments: null,
        },
        // Visit-level history remains available for API consumers but is no longer
        // the primary BM history UI (use GET /collection-routes instead).
        history: historyRes.rows.map((row) => ({
          visitId: row.visit_id,
          customerId: row.customer_id,
          account: row.customer_name,
          address: row.address,
          status: row.status,
          scheduledDate: row.scheduled_date,
          outstandingBalance: Number(row.outstanding_balance) || 0,
        })),
        mapMarkers,
        polylines,
        roadProvider,
        published: publishedStops.length > 0,
        candidateCount: null,
      },
    });
  } catch (err) {
    console.error('[Branch Manager] GET /staff/collectors/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load collector detail.' });
  }
});

function deriveCollectionRouteStatus(planned, completed, remaining, workDate, manilaToday) {
  if (!planned) return 'No Route';
  let status = 'Published';
  if (remaining === 0) status = 'Completed';
  else if (completed > 0) status = 'In Progress';
  if (workDate < manilaToday && remaining > 0) status = 'Needs Attention';
  return status;
}

async function queryCollectionRoutes(pool, {
  branchScoped,
  bid,
  collectorId = null,
  from = null,
  to = null,
  status = null,
  search = '',
  limit = 200,
}) {
  const params = [];
  const where = [`fv.visit_type = 'Collection'`];
  let p = 1;

  if (branchScoped && bid != null) {
    where.push(`u.branch_id = $${p++}`);
    params.push(bid);
  }
  if (collectorId) {
    where.push(`fv.user_id = $${p++}`);
    params.push(collectorId);
  }
  if (from) {
    where.push(`fv.scheduled_date >= $${p++}::date`);
    params.push(String(from).slice(0, 10));
  }
  if (to) {
    where.push(`fv.scheduled_date <= $${p++}::date`);
    params.push(String(to).slice(0, 10));
  }
  if (search && String(search).trim()) {
    where.push(`(
      CONCAT(u.first_name, ' ', u.last_name) ILIKE $${p}
      OR COALESCE(u.employee_id, '') ILIKE $${p}
      OR COALESCE(u.email, '') ILIKE $${p}
    )`);
    params.push(`%${String(search).trim()}%`);
    p += 1;
  }

  const lim = Math.min(Math.max(Number(limit) || 200, 1), 500);
  params.push(lim);

  const result = await pool.query(
    `SELECT
       fv.user_id AS collector_id,
       CONCAT(u.first_name, ' ', u.last_name) AS collector_name,
       u.employee_id AS collector_employee_id,
       u.branch_id,
       b.name AS branch_name,
       fv.scheduled_date::text AS work_date,
       COUNT(*)::int AS planned_stops,
       COUNT(*) FILTER (WHERE fv.status = 'Completed')::int AS completed,
       COUNT(*) FILTER (WHERE fv.status = 'Pending')::int AS remaining,
       MAX(fv.visited_at) AS completed_at,
       MIN(fv.created_at) AS published_at
     FROM field_visits fv
     JOIN users u ON u.id = fv.user_id
     JOIN roles r ON r.role_id = u.role_id AND r.slug = 'collector'
     LEFT JOIN branches b ON b.id = u.branch_id
     WHERE ${where.join(' AND ')}
     GROUP BY fv.user_id, u.first_name, u.last_name, u.employee_id, u.branch_id, b.name, fv.scheduled_date
     ORDER BY fv.scheduled_date DESC, collector_name ASC
     LIMIT $${p}`,
    params
  );

  const manilaToday = manilaDateString();
  let rows = result.rows.map((row) => {
    const planned = Number(row.planned_stops) || 0;
    const completed = Number(row.completed) || 0;
    const remaining = Number(row.remaining) || 0;
    const routeStatus = deriveCollectionRouteStatus(planned, completed, remaining, row.work_date, manilaToday);
    return {
      collector_id: String(row.collector_id),
      collector_name: row.collector_name,
      collector_employee_id: row.collector_employee_id || null,
      branch_id: row.branch_id,
      branch_name: row.branch_name || null,
      work_date: row.work_date,
      planned_stops: planned,
      completed,
      remaining,
      route_status: routeStatus,
      published_by: null,
      published_at: row.published_at || null,
      completed_at: remaining === 0 ? row.completed_at : null,
    };
  });

  if (status && status !== 'all') {
    const wanted = String(status);
    rows = rows.filter((row) => {
      if (wanted === 'Done') return row.route_status === 'Completed';
      return row.route_status === wanted;
    });
  }
  return rows;
}

async function queryCollectionRouteDetail(pool, {
  branchScoped,
  bid,
  collectorId,
  workDate,
}) {
  const params = [collectorId, String(workDate).slice(0, 10)];
  let branchSql = '';
  if (branchScoped && bid != null) {
    branchSql = ' AND u.branch_id = $3';
    params.push(bid);
  }

  const headerRes = await pool.query(
    `SELECT
       u.id AS collector_id,
       CONCAT(u.first_name, ' ', u.last_name) AS collector_name,
       u.employee_id AS collector_employee_id,
       u.branch_id,
       b.name AS branch_name
     FROM users u
     JOIN roles r ON r.role_id = u.role_id AND r.slug = 'collector'
     LEFT JOIN branches b ON b.id = u.branch_id
     WHERE u.id = $1${branchSql}`,
    params
  );
  const header = headerRes.rows[0];
  if (!header) return null;

  const stopsRes = await pool.query(
    `SELECT
       fv.visit_id,
       fv.status,
       fv.visit_outcome,
       fv.visit_remarks,
       fv.visited_at,
       fv.scheduled_date::text AS scheduled_date,
       fv.created_at,
       c.customer_id,
       c.customer_code,
       c.address,
       c.latitude,
       c.longitude,
       COALESCE(ca.outstanding_balance, 0)::float AS outstanding_balance,
       COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), 'Customer') AS customer_name,
       (
         SELECT COUNT(*)::int FROM field_activity_reports far
         WHERE far.visit_id = fv.visit_id
       ) AS field_report_count,
       (
         SELECT COALESCE(SUM(cp.amount), 0)::float
         FROM collection_payment cp
         WHERE cp.customer_id = fv.customer_id
           AND cp.collector_id = fv.user_id
           AND cp.payment_date::date = fv.scheduled_date
           AND cp.status IN ('Completed', 'Pending Review', 'Pending')
       ) AS payment_amount
     FROM field_visits fv
     JOIN customers c ON c.customer_id = fv.customer_id
     LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
     WHERE fv.user_id = $1
       AND fv.visit_type = 'Collection'
       AND fv.scheduled_date = $2::date
     ORDER BY fv.route_sequence ASC NULLS LAST, fv.visit_id ASC`,
    [collectorId, String(workDate).slice(0, 10)]
  );

  const stops = stopsRes.rows.map((row, idx) => ({
    stop_number: idx + 1,
    visit_id: row.visit_id,
    customer_id: row.customer_id,
    customer_code: row.customer_code || null,
    customer_name: row.customer_name,
    address: row.address || null,
    status: row.status || 'Pending',
    visit_outcome: row.visit_outcome || null,
    visit_remarks: row.visit_remarks || null,
    visited_at: row.visited_at || null,
    outstanding_balance: Number(row.outstanding_balance) || 0,
    field_report_count: Number(row.field_report_count) || 0,
    payment_amount: Number(row.payment_amount) || 0,
    latitude: row.latitude != null ? Number(row.latitude) : null,
    longitude: row.longitude != null ? Number(row.longitude) : null,
  }));

  const planned = stops.length;
  const completed = stops.filter((s) => s.status === 'Completed').length;
  const remaining = stops.filter((s) => s.status === 'Pending').length;
  const manilaToday = manilaDateString();
  const routeStatus = deriveCollectionRouteStatus(
    planned,
    completed,
    remaining,
    String(workDate).slice(0, 10),
    manilaToday
  );

  return {
    collector_id: String(header.collector_id),
    collector_name: header.collector_name,
    collector_employee_id: header.collector_employee_id || null,
    branch_id: header.branch_id,
    branch_name: header.branch_name || null,
    work_date: String(workDate).slice(0, 10),
    planned_stops: planned,
    completed,
    remaining,
    route_status: routeStatus,
    published_by: null,
    published_at: stopsRes.rows[0]?.created_at || null,
    completed_at: remaining === 0
      ? stops.reduce((max, s) => (s.visited_at && (!max || s.visited_at > max) ? s.visited_at : max), null)
      : null,
    stops,
  };
}

// Branch-wide synthetic collection route history (grouped field_visits)
router.get('/collection-routes', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped, bid } = scopeUser(user);
    const collectorId = positiveInteger(req.query.collector_id || req.query.collectorId);
    const rows = await queryCollectionRoutes(pool, {
      branchScoped,
      bid,
      collectorId,
      from: req.query.from,
      to: req.query.to,
      status: req.query.status ? String(req.query.status) : null,
      search: req.query.search || '',
      limit: req.query.limit,
    });
    return res.status(200).json({ success: true, data: rows });
  } catch (err) {
    console.error('[Branch Manager] GET /collection-routes error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load collection route history.' });
  }
});

router.get('/collection-routes/:collectorId/:workDate', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const collectorId = positiveInteger(req.params.collectorId);
    const workDate = String(req.params.workDate || '').slice(0, 10);
    if (!collectorId || !isValidDate(workDate)) {
      return res.status(400).json({ success: false, message: 'Invalid collector or work date.' });
    }
    const allowed = await assertStaffInBranch(pool, user, collectorId, 'collector');
    if (!allowed) {
      return res.status(404).json({ success: false, message: 'Collector not found.' });
    }
    const { branchScoped, bid } = scopeUser(user);
    const detail = await queryCollectionRouteDetail(pool, {
      branchScoped,
      bid,
      collectorId,
      workDate,
    });
    if (!detail) {
      return res.status(404).json({ success: false, message: 'Route not found.' });
    }
    return res.status(200).json({ success: true, data: detail });
  } catch (err) {
    console.error('[Branch Manager] GET /collection-routes/:collectorId/:workDate error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load route detail.' });
  }
});

// GET /api/branch-manager/staff/sales/:id — profile, date-scoped areas, owned customer book
router.get('/staff/sales/:id', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const agentId = Number(req.params.id);
    if (!Number.isFinite(agentId)) {
      return res.status(400).json({ success: false, message: 'Invalid sales agent ID.' });
    }
    const allowed = await assertStaffInBranch(pool, user, agentId, 'sales_staff');
    if (!allowed) {
      return res.status(404).json({ success: false, message: 'Sales agent not found.' });
    }

    const workDate = String(req.query.work_date || req.query.date || manilaDateString()).slice(0, 10);
    await expireStaleAssignments(pool, { salesAgentId: agentId });

    const profileRes = await pool.query(
      `SELECT u.id, u.first_name, u.last_name, u.email, u.phone, u.employee_id,
              u.status, u.created_at, u.branch_id, b.name AS branch_name
       FROM users u
       LEFT JOIN branches b ON b.id = u.branch_id
       WHERE u.id = $1`,
      [agentId]
    );
    const profile = profileRes.rows[0];
    if (!profile) {
      return res.status(404).json({ success: false, message: 'Sales agent not found.' });
    }

    const [bookRes, areasRes, farRes, salesTodayRes, dayVisitsRes, dayActivityRes] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS book_size
         FROM customers
         WHERE assigned_sales_agent_id = $1
           AND status = 'Active'
           AND ($2::int IS NULL OR branch_id = $2)`,
        [agentId, profile.branch_id]
      ),
      pool.query(
        `SELECT ${AREA_ASSIGNMENT_SELECT}
         ${AREA_ASSIGNMENT_FROM}
         WHERE saa.sales_agent_id = $1
           AND saa.work_date <= $2::date
           AND COALESCE(saa.end_date, saa.work_date) >= $2::date
         ORDER BY saa.assignment_id ASC`,
        [agentId, workDate]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS count
         FROM field_activity_reports far
         LEFT JOIN sales_area_assignments saa ON saa.assignment_id = far.assignment_id
         WHERE far.user_id = $1
           AND (
             (saa.work_date <= $2::date AND COALESCE(saa.end_date, saa.work_date) >= $2::date)
             OR (far.created_at AT TIME ZONE 'Asia/Manila')::date = $2::date
           )`,
        [agentId, workDate]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS count, COALESCE(SUM(total_amount), 0)::float AS amount
         FROM sales_invoices
         WHERE sales_agent_id = $1
           AND invoices_date = $2::date
           AND status IN ('Pending Review', 'Confirmed')`,
        [agentId, workDate]
      ),
      pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE visit_type = 'Sales')::int AS visits_planned,
           COUNT(*) FILTER (WHERE visit_type = 'Sales' AND status = 'Completed')::int AS visits_completed
         FROM field_visits
         WHERE user_id = $1
           AND scheduled_date = $2::date`,
        [agentId, workDate]
      ),
      pool.query(
        `SELECT far.report_id, far.activity_type, far.remarks, far.created_at,
                fv.visit_id, fv.status AS visit_status, fv.scheduled_date::text AS scheduled_date,
                COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), NULL) AS customer_name
         FROM field_activity_reports far
         LEFT JOIN sales_area_assignments saa ON saa.assignment_id = far.assignment_id
         LEFT JOIN field_visits fv ON fv.visit_id = far.visit_id
         LEFT JOIN customers c ON c.customer_id = fv.customer_id
         WHERE far.user_id = $1
           AND (
             (saa.work_date <= $2::date AND COALESCE(saa.end_date, saa.work_date) >= $2::date)
             OR (far.created_at AT TIME ZONE 'Asia/Manila')::date = $2::date
             OR fv.scheduled_date = $2::date
           )
         ORDER BY far.created_at DESC
         LIMIT 50`,
        [agentId, workDate]
      ),
    ]);

    const productsByAssignment = await loadAssignmentProducts(
      pool,
      areasRes.rows.map((row) => row.assignment_id)
    );
    const areas = areasRes.rows.map((row) => withProducts(row, productsByAssignment));
    const areasDone = areas.filter((a) => a.status === 'Done').length;
    const areasInProgress = areas.filter((a) => a.status === 'In Progress').length;
    const areasNotStarted = areas.filter((a) => a.status === 'Not Started').length;
    const areasIncomplete = areas.filter((a) => a.status === 'Incomplete').length;
    const manilaToday = manilaDateString();
    let workStatus = 'Unassigned';
    if (areas.length && areasDone === areas.length) workStatus = 'Completed';
    else if (areasInProgress > 0) workStatus = 'In Progress';
    else if (areas.length && areasIncomplete === areas.length) workStatus = 'Incomplete';
    else if (areas.length && areasNotStarted === areas.length) workStatus = 'Not Started';
    else if (areas.length && areasIncomplete > 0
      && areasDone + areasIncomplete + areasNotStarted === areas.length) {
      workStatus = 'Incomplete';
    } else if (areas.length) workStatus = 'Assigned';
    if (areasIncomplete > 0 && areasDone < areas.length && workStatus !== 'Incomplete') {
      workStatus = 'Needs Attention';
    } else if (workDate < manilaToday && areas.length && areasDone < areas.length
      && areasIncomplete === 0 && areasNotStarted === 0) {
      workStatus = 'Needs Attention';
    }

    const productsAssigned = new Set();
    areas.forEach((area) => {
      (area.products_to_push || []).forEach((p) => productsAssigned.add(p.product_id));
    });

    const visitsPlanned = Number(dayVisitsRes.rows[0]?.visits_planned) || 0;
    const visitsCompleted = Number(dayVisitsRes.rows[0]?.visits_completed) || 0;

    return res.status(200).json({
      success: true,
      data: {
        profile: {
          id: String(profile.id),
          name: `${profile.first_name} ${profile.last_name}`,
          email: profile.email || null,
          phone: profile.phone || null,
          employeeCode: profile.employee_id || null,
          status: profile.status || 'Active',
          branchId: profile.branch_id ?? null,
          branchName: profile.branch_name || null,
          joinedAt: profile.created_at || null,
          ownedCustomers: Number(bookRes.rows[0]?.book_size) || 0,
          workStatus,
        },
        workDate,
        areas,
        fieldActivity: dayActivityRes.rows.map((row) => ({
          reportId: row.report_id,
          activityType: row.activity_type,
          remarks: row.remarks,
          createdAt: row.created_at,
          visitId: row.visit_id,
          visitStatus: row.visit_status,
          scheduledDate: row.scheduled_date,
          customerName: row.customer_name,
        })),
        dispatchStats: {
          areasAssigned: areas.length,
          areasCompleted: areasDone,
          areasInProgress,
          fieldReports: Number(farRes.rows[0]?.count) || 0,
          productsAssigned: productsAssigned.size,
          visitsPlanned,
          visitsCompleted,
          areasWithMapLocation: areas.filter((a) => Number.isFinite(Number(a.latitude)) && Number.isFinite(Number(a.longitude))).length,
          salesLoggedToday: Number(salesTodayRes.rows[0]?.count) || 0,
          salesAmountToday: Number(salesTodayRes.rows[0]?.amount) || 0,
        },
        // Kept for compatibility; Daily Dispatch UI links out instead of embedding the book.
        customerBook: [],
        customers: [],
        productPerformance: [],
      },
    });
  } catch (err) {
    console.error('[Branch Manager] GET /staff/sales/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load sales agent detail.' });
  }
});

function manilaWeekStart(today = manilaDateString()) {
  const [y, m, d] = String(today).split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  // Manila weekday: Sunday=0 … Saturday=6 (same as JS getUTCDay for calendar date)
  const dow = utc.getUTCDay();
  utc.setUTCDate(utc.getUTCDate() - dow);
  return utc.toISOString().slice(0, 10);
}

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/branch-manager/field-activity-reports
// Sales + Collector field reports for BM review. Filters: scope, role, severity,
// activity_type, staff_id, search. Work date = assignment work_date / visit scheduled_date.
// ──────────────────────────────────────────────────────────────────────────────
router.get('/field-activity-reports', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped: isBranchScoped, bid } = scopeUser(user);

    const scope = String(req.query.scope || 'today').toLowerCase();
    const role = String(req.query.role || 'all').toLowerCase();
    const severity = String(req.query.severity || 'all').trim();
    const activityType = String(req.query.activity_type || '').trim();
    const staffId = req.query.staff_id != null && req.query.staff_id !== ''
      ? Number(req.query.staff_id)
      : null;
    const search = String(req.query.search || '').trim();
    const customerId = req.query.customer_id != null && req.query.customer_id !== ''
      ? Number(req.query.customer_id)
      : (req.query.customerId != null && req.query.customerId !== ''
        ? Number(req.query.customerId)
        : null);
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
    const offset = (page - 1) * limit;

    const conditions = [];
    const params = [];
    let p = 1;

    if (isBranchScoped) {
      conditions.push(`u.branch_id = $${p++}`);
      params.push(bid);
    }

    const today = manilaDateString();
    if (scope === 'today') {
      conditions.push(`${FAR_WORK_DATE_SQL} = $${p++}::date`);
      params.push(today);
    } else if (scope === 'week') {
      conditions.push(`${FAR_WORK_DATE_SQL} BETWEEN $${p++}::date AND $${p++}::date`);
      params.push(manilaWeekStart(today), today);
    }

    if (role === 'collector') {
      conditions.push(`r.slug = 'collector'`);
    } else if (role === 'sales' || role === 'sales_staff') {
      conditions.push(`r.slug = 'sales_staff'`);
    }

    if (severity && severity.toLowerCase() !== 'all') {
      conditions.push(`far.severity ILIKE $${p++}`);
      params.push(severity);
    }

    if (activityType && activityType.toLowerCase() !== 'all') {
      conditions.push(`far.activity_type = $${p++}`);
      params.push(activityType);
    }

    if (Number.isInteger(staffId) && staffId > 0) {
      conditions.push(`u.id = $${p++}`);
      params.push(staffId);
      if (isBranchScoped) {
        // Extra guard: staff must belong to BM branch (already implied by u.branch_id).
      }
    }

    if (Number.isInteger(customerId) && customerId > 0) {
      conditions.push(`(
        linked_c.customer_id = $${p}
        OR visit_c.customer_id = $${p}
        OR far.customer_id = $${p}
      )`);
      params.push(customerId);
      p += 1;
    }

    if (search) {
      conditions.push(`(
        CONCAT_WS(' ', u.first_name, u.last_name) ILIKE $${p}
        OR COALESCE(saa.area_name, '') ILIKE $${p}
        OR COALESCE(far.remarks, '') ILIKE $${p}
        OR COALESCE(far.activity_type, '') ILIKE $${p}
        OR COALESCE(linked_c.first_name || ' ' || linked_c.last_name, '') ILIKE $${p}
        OR COALESCE(visit_c.first_name || ' ' || visit_c.last_name, '') ILIKE $${p}
        OR COALESCE(linked_c.customer_code, '') ILIKE $${p}
        OR COALESCE(visit_c.customer_code, '') ILIKE $${p}
        OR COALESCE(b.name, '') ILIKE $${p}
      )`);
      params.push(`%${search}%`);
      p += 1;
    }

    const includeSuperseded = String(req.query.include_superseded || '') === '1'
      || String(req.query.include_superseded || '').toLowerCase() === 'true';
    if (!includeSuperseded) {
      conditions.push(`COALESCE(far.is_superseded, FALSE) = FALSE`);
    }

    const reviewStatus = String(req.query.review_status || '').trim();
    if (reviewStatus && reviewStatus.toLowerCase() !== 'all' && FAR_REVIEW_STATUSES.includes(reviewStatus)) {
      conditions.push(`far.review_status = $${p++}`);
      params.push(reviewStatus);
    }

    const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const result = await pool.query(
      `SELECT ${FAR_SELECT_COLUMNS}, COUNT(*) OVER() AS total_count
       ${FAR_FROM_SQL}
       ${whereSql}
       ORDER BY
         CASE WHEN far.severity ILIKE 'Critical' THEN 0
              WHEN far.severity ILIKE 'High' THEN 1
              ELSE 2 END,
         ${FAR_WORK_DATE_SQL} DESC NULLS LAST,
         far.created_at DESC
       LIMIT $${p++} OFFSET $${p++}`,
      [...params, limit, offset]
    );

    const total = result.rows.length ? Number(result.rows[0].total_count) : 0;

    // Compact summary for the default "today" desk (same branch scope, no other filters).
    const summaryParams = isBranchScoped ? [bid, today] : [today];
    const summaryBranch = isBranchScoped ? 'AND u.branch_id = $1' : '';
    const summaryDateParam = isBranchScoped ? '$2' : '$1';
    const summaryResult = await pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE ${FAR_WORK_DATE_SQL} = ${summaryDateParam}::date)::int AS today_count,
         COUNT(*) FILTER (
           WHERE far.follow_up_status = 'open'
             AND far.follow_up_reason IN ('bm_review', 'dispute_hold')
             AND COALESCE(far.is_superseded, false) = false
         )::int AS incident_attention_count,
         COUNT(*) FILTER (
           WHERE ${FAR_WORK_DATE_SQL} = ${summaryDateParam}::date AND r.slug = 'sales_staff'
         )::int AS sales_today_count,
         COUNT(*) FILTER (
           WHERE ${FAR_WORK_DATE_SQL} = ${summaryDateParam}::date AND r.slug = 'collector'
         )::int AS collector_today_count
       ${FAR_FROM_SQL}
       WHERE 1=1 ${summaryBranch}`,
      summaryParams
    );

    return res.status(200).json({
      success: true,
      data: result.rows.map((row) => mapFarRow(row)),
      count: result.rows.length,
      total,
      page,
      limit,
      summary: summaryResult.rows[0] || {
        today_count: 0,
        incident_attention_count: 0,
        sales_today_count: 0,
        collector_today_count: 0,
      },
    });
  } catch (err) {
    console.error('[Branch Manager] GET /field-activity-reports error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load field activity reports.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/branch-manager/field-activity-reports/:id
// Full report, including photo evidence. Branch-scoped for BM.
// ──────────────────────────────────────────────────────────────────────────────
router.get('/field-activity-reports/:id', requireAuth, async (req, res) => {
  const reportId = Number(req.params.id);
  if (!Number.isInteger(reportId) || reportId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid report id.' });
  }

  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped: isBranchScoped, bid } = scopeUser(user);
    const params = isBranchScoped ? [bid, reportId] : [reportId];
    const whereSql = isBranchScoped
      ? 'WHERE u.branch_id = $1 AND far.report_id = $2'
      : 'WHERE far.report_id = $1';

    const result = await pool.query(
      `SELECT ${FAR_SELECT_COLUMNS}, far.photo
       ${FAR_FROM_SQL}
       ${whereSql}`,
      params
    );

    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Field activity report not found.' });
    }

    return res.status(200).json({
      success: true,
      data: mapFarRow(result.rows[0], { includePhoto: true }),
    });
  } catch (err) {
    console.error('[Branch Manager] GET /field-activity-reports/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load field activity report.' });
  }
});

// PATCH /api/branch-manager/field-activity-reports/:id/review — review only (no approval gate)
router.patch('/field-activity-reports/:id/review', requireAuth, async (req, res) => {
  const reportId = Number(req.params.id);
  if (!Number.isInteger(reportId) || reportId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid report id.' });
  }
  const reviewStatus = String(req.body?.review_status || '').trim();
  const reviewNotes = String(req.body?.review_notes || '').trim();
  if (!['Reviewed', 'Needs Follow-up'].includes(reviewStatus)) {
    return res.status(400).json({
      success: false,
      message: 'review_status must be Reviewed or Needs Follow-up.',
    });
  }
  if (reviewStatus === 'Needs Follow-up' && !reviewNotes) {
    return res.status(400).json({
      success: false,
      message: 'Review notes are required when marking Needs Follow-up.',
    });
  }

  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped: isBranchScoped, bid } = scopeUser(user);
    const params = isBranchScoped ? [bid, reportId] : [reportId];
    const whereSql = isBranchScoped
      ? 'WHERE u.branch_id = $1 AND far.report_id = $2'
      : 'WHERE far.report_id = $1';

    const existing = await pool.query(
      `SELECT far.report_id, far.assignment_id, far.is_superseded, far.visit_id, far.user_id, far.review_status
       ${FAR_FROM_SQL}
       ${whereSql}`,
      params
    );
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: 'Field activity report not found.' });
    }
    const currentStatus = String(existing.rows[0].review_status || 'Submitted');
    if (existing.rows[0].is_superseded) {
      return res.status(400).json({ success: false, message: 'Superseded reports cannot be reviewed.' });
    }
    if (currentStatus === 'Reviewed') {
      return res.status(409).json({
        success: false,
        message: 'This report is already acknowledged (Reviewed) and is locked from further review updates.',
      });
    }
    if (reviewStatus === 'Reviewed' && currentStatus !== 'Submitted') {
      return res.status(409).json({
        success: false,
        message: 'Acknowledge is only available after the sales agent resubmits (status Submitted).',
      });
    }
    if (reviewStatus === 'Needs Follow-up' && !['Submitted', 'Needs Follow-up'].includes(currentStatus)) {
      return res.status(409).json({
        success: false,
        message: 'Needs Follow-up can only be set from Submitted or Needs Follow-up.',
      });
    }

    const updated = await pool.query(
      `UPDATE field_activity_reports
       SET review_status = $1,
           review_notes = $2,
           reviewed_at = CURRENT_TIMESTAMP,
           reviewed_by = $3,
           followup_edit_used = CASE WHEN $1 = 'Needs Follow-up' THEN FALSE ELSE followup_edit_used END,
           updated_at = CURRENT_TIMESTAMP
       WHERE report_id = $4
       RETURNING report_id`,
      [reviewStatus, reviewNotes || null, user.id, reportId]
    );

    await writeAuditFromReq(pool, req, {
      module: 'Branch Manager',
      activity: 'Review Field Report',
      action: 'Review Field Report',
      description: `Marked FAR #${reportId} as ${reviewStatus}.`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `field_report:${reportId}`,
    });
    await notifyFarReviewDecisionToSalesAgent(pool, {
      salesAgentId: existing.rows[0].user_id,
      reportId,
      reviewStatus,
      reviewNotes,
    });

    const detail = await pool.query(
      `SELECT ${FAR_SELECT_COLUMNS}, far.photo
       ${FAR_FROM_SQL}
       WHERE far.report_id = $1`,
      [updated.rows[0].report_id]
    );

    return res.status(200).json({
      success: true,
      message: reviewStatus === 'Reviewed' ? 'Report marked as Reviewed.' : 'Report marked as Needs Follow-up.',
      data: mapFarRow(detail.rows[0], { includePhoto: true }),
    });
  } catch (err) {
    console.error('[Branch Manager] PATCH /field-activity-reports/:id/review error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update field activity report review.' });
  }
});

// POST /api/branch-manager/field-activity-reports/:id/reopen-edit
router.post('/field-activity-reports/:id/reopen-edit', requireAuth, async (req, res) => {
  const reportId = Number(req.params.id);
  if (!Number.isInteger(reportId) || reportId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid report id.' });
  }
  const hours = Math.min(168, Math.max(1, Number(req.body?.hours) || 24));

  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped: isBranchScoped, bid } = scopeUser(user);
    const params = isBranchScoped ? [bid, reportId] : [reportId];
    const whereSql = isBranchScoped
      ? 'WHERE u.branch_id = $1 AND far.report_id = $2'
      : 'WHERE far.report_id = $1';

    const reopenNotes = String(req.body?.review_notes || req.body?.notes || '').trim();
    if (!reopenNotes) {
      return res.status(400).json({
        success: false,
        message: 'A note describing what to change is required to reopen editing.',
      });
    }

    const existing = await pool.query(
      `SELECT far.report_id, far.assignment_id, far.is_superseded, far.visit_id, far.user_id,
              far.review_status, far.edit_reopened_until, far.followup_edit_used,
              saa.work_date::text AS assignment_work_date,
              saa.end_date::text AS assignment_end_date
       ${FAR_FROM_SQL}
       ${whereSql}`,
      params
    );
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: 'Field activity report not found.' });
    }
    const row = existing.rows[0];
    if (!row.assignment_id) {
      return res.status(400).json({
        success: false,
        message: 'Only Sales Agent assignment reports can be reopened for editing.',
      });
    }
    if (row.is_superseded) {
      return res.status(400).json({ success: false, message: 'Superseded reports cannot be reopened.' });
    }
    if (String(row.review_status || '') === 'Reviewed') {
      return res.status(409).json({
        success: false,
        message: 'Acknowledged reports cannot be reopened for editing.',
      });
    }
    if (isFarEditableNow({
      workDate: row.assignment_work_date,
      endDate: row.assignment_end_date,
      editReopenedUntil: row.edit_reopened_until,
      reviewStatus: row.review_status,
      followupEditUsed: Boolean(row.followup_edit_used),
    })) {
      return res.status(409).json({
        success: false,
        message: 'Editing is still open for the sales agent. Reopen is only available after that window closes or the one-time follow-up edit is used.',
      });
    }

    const until = new Date(Date.now() + hours * 60 * 60 * 1000);
    await pool.query(
      `UPDATE field_activity_reports
       SET edit_reopened_until = $1,
           followup_edit_used = FALSE,
           review_status = 'Needs Follow-up',
           review_notes = $2,
           reviewed_at = CURRENT_TIMESTAMP,
           reviewed_by = $3,
           updated_at = CURRENT_TIMESTAMP
       WHERE report_id = $4`,
      [until.toISOString(), reopenNotes, user.id, reportId]
    );

    await writeAuditFromReq(pool, req, {
      module: 'Branch Manager',
      activity: 'Reopen Field Report Edit',
      action: 'Reopen Field Report Edit',
      description: `Reopened FAR #${reportId} for editing until ${until.toISOString()}.`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `field_report:${reportId}`,
    });
    await notifyFarReopenedToSalesAgent(pool, {
      salesAgentId: row.user_id,
      reportId,
      reopenUntilIso: until.toISOString(),
    });
    await notifyFarReviewDecisionToSalesAgent(pool, {
      salesAgentId: row.user_id,
      reportId,
      reviewStatus: 'Needs Follow-up',
      reviewNotes: reopenNotes,
    });

    const detail = await pool.query(
      `SELECT ${FAR_SELECT_COLUMNS}, far.photo
       ${FAR_FROM_SQL}
       WHERE far.report_id = $1`,
      [reportId]
    );

    return res.status(200).json({
      success: true,
      message: `Editing reopened for ${hours} hour(s). Sales agent can edit once, then await acknowledgement.`,
      data: mapFarRow(detail.rows[0], { includePhoto: true }),
    });
  } catch (err) {
    console.error('[Branch Manager] POST /field-activity-reports/:id/reopen-edit error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to reopen field activity report editing.' });
  }
});

// ── Sales area / canvass assignments (BM assigns WHERE SA works) ──────────────

async function querySalesAreaAssignments(pool, {
  branchScoped,
  bid,
  agentId = null,
  from = null,
  to = null,
  territoryId = null,
  status = null,
  search = '',
  limit = 200,
}) {
  const conditions = [];
  const params = [];
  let p = 1;

  if (branchScoped) {
    conditions.push(`saa.branch_id = $${p++}`);
    params.push(bid);
  }
  if (agentId) {
    conditions.push(`saa.sales_agent_id = $${p++}`);
    params.push(agentId);
  }
  if (from && isValidDate(String(from))) {
    // Overlap with [from, to]: end_date >= from
    conditions.push(`COALESCE(saa.end_date, saa.work_date) >= $${p++}::date`);
    params.push(String(from).slice(0, 10));
  }
  if (to && isValidDate(String(to))) {
    conditions.push(`saa.work_date <= $${p++}::date`);
    params.push(String(to).slice(0, 10));
  }
  if (territoryId) {
    conditions.push(`saa.territory_id = $${p++}`);
    params.push(territoryId);
  }
  if (status && AREA_ASSIGNMENT_STATUSES.has(status)) {
    conditions.push(`saa.status = $${p++}`);
    params.push(status);
  }
  const q = String(search || '').trim();
  if (q) {
    conditions.push(`(
      saa.area_name ILIKE $${p}
      OR t.territory_name ILIKE $${p}
      OR agent.employee_id ILIKE $${p}
      OR TRIM(CONCAT_WS(' ', agent.first_name, agent.last_name)) ILIKE $${p}
    )`);
    params.push(`%${q}%`);
    p += 1;
  }

  const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.min(500, Math.max(1, Number(limit) || 200));
  params.push(safeLimit);

  const result = await pool.query(
    `SELECT ${AREA_ASSIGNMENT_SELECT},
            (
              SELECT COUNT(*)::int FROM field_activity_reports far
              WHERE far.assignment_id = saa.assignment_id OR (
                far.user_id = saa.sales_agent_id
                AND (far.created_at AT TIME ZONE 'Asia/Manila')::date = saa.work_date
              )
            ) AS field_report_count,
            (
              SELECT COUNT(*)::int FROM field_visits fv
              WHERE fv.user_id = saa.sales_agent_id
                AND fv.scheduled_date >= saa.work_date
                AND fv.scheduled_date <= COALESCE(saa.end_date, saa.work_date)
                AND fv.visit_type = 'Sales'
            ) AS visits_planned,
            (
              SELECT COUNT(*)::int FROM field_visits fv
              WHERE fv.user_id = saa.sales_agent_id
                AND fv.scheduled_date >= saa.work_date
                AND fv.scheduled_date <= COALESCE(saa.end_date, saa.work_date)
                AND fv.visit_type = 'Sales'
                AND fv.status = 'Completed'
            ) AS visits_completed
     ${AREA_ASSIGNMENT_FROM}
     ${whereSql}
     ORDER BY saa.work_date DESC, saa.assignment_id DESC
     LIMIT $${p}`,
    params
  );

  const productsByAssignment = await loadAssignmentProducts(
    pool,
    result.rows.map((row) => row.assignment_id)
  );
  return result.rows.map((row) => ({
    ...withProducts(row, productsByAssignment),
    sales_agent_employee_id: row.sales_agent_employee_id || null,
    field_report_count: Number(row.field_report_count) || 0,
    visits_planned: Number(row.visits_planned) || 0,
    visits_completed: Number(row.visits_completed) || 0,
  }));
}

// Branch-wide history (read-only)
router.get('/sales-area-assignments', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped, bid } = scopeUser(user);
    await expireStaleAssignments(pool, branchScoped ? { branchId: bid } : {});
    const agentId = positiveInteger(req.query.agent_id || req.query.agentId);
    const territoryId = positiveInteger(req.query.territory_id || req.query.territoryId);
    const rows = await querySalesAreaAssignments(pool, {
      branchScoped,
      bid,
      agentId,
      from: req.query.from,
      to: req.query.to,
      territoryId,
      status: req.query.status ? String(req.query.status) : null,
      search: req.query.search || '',
      limit: req.query.limit,
    });
    return res.status(200).json({ success: true, data: rows });
  } catch (err) {
    console.error('[Branch Manager] GET /sales-area-assignments error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load assignment history.' });
  }
});

router.get('/staff/sales/:id/area-assignments', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const agentId = positiveInteger(req.params.id);
    if (!agentId) {
      return res.status(400).json({ success: false, message: 'Invalid sales agent ID.' });
    }
    const allowed = await assertStaffInBranch(pool, user, agentId, 'sales_staff');
    if (!allowed) {
      return res.status(404).json({ success: false, message: 'Sales agent not found.' });
    }

    const { branchScoped, bid } = scopeUser(user);
    const territoryId = positiveInteger(req.query.territory_id || req.query.territoryId);
    const rows = await querySalesAreaAssignments(pool, {
      branchScoped,
      bid,
      agentId,
      from: req.query.from,
      to: req.query.to,
      territoryId,
      status: req.query.status ? String(req.query.status) : null,
      search: req.query.search || '',
      limit: req.query.limit || 200,
    });
    return res.status(200).json({ success: true, data: rows });
  } catch (err) {
    console.error('[Branch Manager] GET sales area-assignments error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load area assignments.' });
  }
});

// Read-only: referred customers, assigned book, and coverage prospects for one
// sales area assignment (same discovery the sales agent sees).
router.get('/staff/sales/:id/area-assignments/:assignmentId/customers', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const agentId = positiveInteger(req.params.id);
    const assignmentId = positiveInteger(req.params.assignmentId);
    if (!agentId || !assignmentId) {
      return res.status(400).json({ success: false, message: 'Invalid sales agent or assignment ID.' });
    }
    const allowed = await assertStaffInBranch(pool, user, agentId, 'sales_staff');
    if (!allowed) {
      return res.status(404).json({ success: false, message: 'Sales agent not found.' });
    }

    const { branchScoped, bid } = scopeUser(user);
    const params = [assignmentId, agentId];
    let branchSql = '';
    if (branchScoped) {
      params.push(bid);
      branchSql = ' AND saa.branch_id = $3';
    }
    const assignment = await pool.query(
      `SELECT ${AREA_ASSIGNMENT_SELECT}
       ${AREA_ASSIGNMENT_FROM}
       WHERE saa.assignment_id = $1 AND saa.sales_agent_id = $2${branchSql}`,
      params
    );
    if (!assignment.rows.length) {
      return res.status(404).json({ success: false, message: 'Area assignment not found.' });
    }

    const customers = await discoverAreaCustomers(pool, assignment.rows[0], agentId);
    return res.status(200).json({
      success: true,
      data: customers,
      count: customers.length,
      meta: {
        read_only: true,
        territory_id: assignment.rows[0].territory_id,
        radius_meters: assignment.rows[0].radius_meters,
      },
    });
  } catch (err) {
    console.error('[Branch Manager] GET sales area-assignment customers error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load area customers.' });
  }
});

router.post('/staff/sales/:id/area-assignments', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const agentId = positiveInteger(req.params.id);
    if (!agentId) {
      return res.status(400).json({ success: false, message: 'Invalid sales agent ID.' });
    }
    const allowed = await assertStaffInBranch(pool, user, agentId, 'sales_staff');
    if (!allowed) {
      return res.status(404).json({ success: false, message: 'Sales agent not found.' });
    }

    const workDate = req.body?.work_date || manilaDateString();
    if (!isValidDate(String(workDate))) {
      return res.status(400).json({ success: false, message: 'work_date must be YYYY-MM-DD.' });
    }
    const endDateRaw = req.body?.end_date || req.body?.endDate || workDate;
    if (!isValidDate(String(endDateRaw))) {
      return res.status(400).json({ success: false, message: 'end_date must be YYYY-MM-DD.' });
    }
    const endDate = String(endDateRaw).slice(0, 10);
    if (endDate < String(workDate).slice(0, 10)) {
      return res.status(400).json({ success: false, message: 'end_date must be on or after work_date.' });
    }

    const territoryId = positiveInteger(req.body?.territory_id);
    let areaName = typeof req.body?.area_name === 'string' ? req.body.area_name.trim() : '';
    let coverageNotes = typeof req.body?.coverage_notes === 'string' ? req.body.coverage_notes.trim() : '';
    let latitude = req.body?.latitude != null && req.body.latitude !== '' ? Number(req.body.latitude) : null;
    let longitude = req.body?.longitude != null && req.body.longitude !== '' ? Number(req.body.longitude) : null;
    const productIds = Array.isArray(req.body?.product_ids)
      ? [...new Set(req.body.product_ids.map((id) => positiveInteger(id)).filter(Boolean))]
      : [];

    const agentResult = await pool.query(
      `SELECT u.id, u.branch_id, b.latitude AS branch_lat, b.longitude AS branch_lng, b.name AS branch_name
       FROM users u
       JOIN branches b ON b.id = u.branch_id
       WHERE u.id = $1`,
      [agentId]
    );
    if (!agentResult.rows.length || agentResult.rows[0].branch_id == null) {
      return res.status(400).json({ success: false, message: 'Sales agent has no branch.' });
    }
    const agent = agentResult.rows[0];

    let territoryRadius = null;
    if (territoryId) {
      const territory = await pool.query(
        `SELECT territory_id, territory_name, coverage_area, branch_id,
                COALESCE(status, 'Active') AS status,
                latitude, longitude, radius_meters
         FROM territories
         WHERE territory_id = $1`,
        [territoryId]
      );
      if (!territory.rows.length || Number(territory.rows[0].branch_id) !== Number(agent.branch_id)) {
        return res.status(400).json({ success: false, message: 'Territory not found in this branch.' });
      }
      if (territory.rows[0].status !== 'Active') {
        return res.status(400).json({
          success: false,
          message: 'Inactive territories cannot receive new Sales daily assignments.',
        });
      }
      if (!areaName) areaName = territory.rows[0].territory_name;
      if (!coverageNotes) coverageNotes = territory.rows[0].coverage_area || '';
      territoryRadius = Number(territory.rows[0].radius_meters) || null;
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        if (Number.isFinite(Number(territory.rows[0].latitude))
          && Number.isFinite(Number(territory.rows[0].longitude))) {
          latitude = Number(territory.rows[0].latitude);
          longitude = Number(territory.rows[0].longitude);
        }
      }
    }

    if (!areaName) {
      return res.status(400).json({ success: false, message: 'Choose an Active territory (or provide an exception area name).' });
    }

    // Do not silently fall back to the branch depot — missing pins stay null.
    const hasCoords = Number.isFinite(latitude) && Number.isFinite(longitude);
    if ((latitude != null || longitude != null) && !hasCoords) {
      return res.status(400).json({
        success: false,
        message: 'latitude and longitude must both be valid numbers, or both omitted.',
      });
    }
    if (!hasCoords) {
      latitude = null;
      longitude = null;
    }
    const effectiveRadius = positiveInteger(req.body?.radius_meters)
      || territoryRadius
      || 800;

    if (productIds.length) {
      const productCheck = await pool.query(
        `SELECT id FROM products WHERE id = ANY($1::int[]) AND status = 'Active'`,
        [productIds]
      );
      if (productCheck.rows.length !== productIds.length) {
        return res.status(400).json({
          success: false,
          message: 'One or more selected products are invalid or inactive.',
        });
      }
    }

    const allowOverlap = req.body?.confirm_spatial_overlap === true
      || req.body?.confirm_spatial_overlap === 'true'
      || req.body?.confirm_spatial_overlap === 1;
    const conflictCheck = await findAreaAssignmentConflicts(pool, {
      branchId: agent.branch_id,
      salesAgentId: agentId,
      workDate,
      endDate,
      territoryId,
      areaName,
      latitude,
      longitude,
      radiusMeters: effectiveRadius,
    });
    if (conflictCheck.conflicts.length) {
      return res.status(409).json({
        success: false,
        message: conflictCheck.conflicts[0].message,
        data: {
          conflicts: conflictCheck.conflicts,
          warnings: conflictCheck.warnings,
        },
      });
    }
    if (conflictCheck.warnings.length && !allowOverlap) {
      return res.status(409).json({
        success: false,
        message: `${conflictCheck.warnings[0].message} Confirm to proceed.`,
        data: {
          conflicts: [],
          warnings: conflictCheck.warnings,
          requiresConfirmation: true,
        },
      });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Re-check inside the transaction against concurrent inserts.
      const locked = await findAreaAssignmentConflicts(client, {
        branchId: agent.branch_id,
        salesAgentId: agentId,
        workDate,
        endDate,
        territoryId,
        areaName,
        latitude,
        longitude,
        radiusMeters: effectiveRadius,
      });
      if (locked.conflicts.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          success: false,
          message: locked.conflicts[0].message,
          data: { conflicts: locked.conflicts, warnings: locked.warnings },
        });
      }

      const inserted = await client.query(
        `INSERT INTO sales_area_assignments (
           branch_id, sales_agent_id, assigned_by, territory_id, area_name, coverage_notes,
           work_date, end_date, status, latitude, longitude, radius_meters
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8::date, 'Assigned', $9, $10, $11)
         RETURNING assignment_id`,
        [
          agent.branch_id,
          agentId,
          user.id,
          territoryId,
          areaName,
          coverageNotes || null,
          workDate,
          endDate,
          latitude,
          longitude,
          Math.min(20000, Math.max(100, effectiveRadius)),
        ]
      );
      const assignmentId = inserted.rows[0].assignment_id;

      // Products are optional legacy join rows; BM dispatch no longer requires them.
      for (const productId of productIds) {
        await client.query(
          `INSERT INTO sales_area_assignment_products (assignment_id, product_id)
           VALUES ($1, $2)
           ON CONFLICT DO NOTHING`,
          [assignmentId, productId]
        );
      }

      await client.query('COMMIT');

      const detail = await pool.query(
        `SELECT ${AREA_ASSIGNMENT_SELECT}
         ${AREA_ASSIGNMENT_FROM}
         WHERE saa.assignment_id = $1`,
        [assignmentId]
      );
      const productsByAssignment = await loadAssignmentProducts(pool, [assignmentId]);
      await notifyAreaScheduleAssigned(pool, {
        userId: agentId,
        workDate,
        areaName,
      });
      await writeAuditFromReq(pool, req, {
        action: 'sales_area_assignment.create',
        entityType: 'sales_area_assignment',
        entityId: assignmentId,
        details: { sales_agent_id: agentId, work_date: workDate, end_date: endDate, area_name: areaName },
      });

      const windowLabel = endDate === String(workDate).slice(0, 10)
        ? workDate
        : `${workDate}–${endDate}`;
      return res.status(201).json({
        success: true,
        message: `Assigned ${areaName} for ${windowLabel}.`,
        data: withProducts(detail.rows[0], productsByAssignment),
        meta: {
          hasMapLocation: hasCoords,
          warnings: conflictCheck.warnings,
        },
      });
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('[Branch Manager] POST sales area-assignments error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to create area assignment.' });
  }
});

// PATCH extend end_date or reassign sales agent (auto-closed / active incomplete allowed)
router.patch('/staff/sales/:id/area-assignments/:assignmentId', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const agentId = positiveInteger(req.params.id);
    const assignmentId = positiveInteger(req.params.assignmentId);
    if (!agentId || !assignmentId) {
      return res.status(400).json({ success: false, message: 'Invalid sales agent or assignment ID.' });
    }
    const allowed = await assertStaffInBranch(pool, user, agentId, 'sales_staff');
    if (!allowed) {
      return res.status(404).json({ success: false, message: 'Sales agent not found.' });
    }

    await expireStaleAssignments(pool, { salesAgentId: agentId });

    const existing = await pool.query(
      `SELECT ${AREA_ASSIGNMENT_SELECT}
       ${AREA_ASSIGNMENT_FROM}
       WHERE saa.assignment_id = $1 AND saa.sales_agent_id = $2`,
      [assignmentId, agentId]
    );
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: 'Assignment not found.' });
    }
    const row = existing.rows[0];
    if (row.status === 'Done') {
      return res.status(400).json({
        success: false,
        message: 'Completed assignments cannot be extended or reassigned through dispatch controls.',
      });
    }

    const isAutoClosed = row.status === 'Not Started' || row.status === 'Incomplete' || row.status === 'Expired';
    const action = String(req.body?.action || '').toLowerCase();
    let nextEndDate = row.end_date || row.work_date;
    let nextAgentId = Number(row.sales_agent_id);
    let nextStatus = isAutoClosed ? 'Assigned' : row.status;

    if (action === 'extend' || req.body?.end_date || req.body?.endDate) {
      const endRaw = req.body?.end_date || req.body?.endDate;
      if (!isValidDate(String(endRaw))) {
        return res.status(400).json({ success: false, message: 'end_date must be YYYY-MM-DD.' });
      }
      nextEndDate = String(endRaw).slice(0, 10);
      if (nextEndDate < String(row.work_date).slice(0, 10)) {
        return res.status(400).json({ success: false, message: 'end_date must be on or after work_date.' });
      }
      if (isAutoClosed) nextStatus = 'Assigned';
    }

    if (action === 'reassign' || req.body?.sales_agent_id || req.body?.salesAgentId) {
      const targetAgent = positiveInteger(req.body?.sales_agent_id || req.body?.salesAgentId);
      if (!targetAgent) {
        return res.status(400).json({ success: false, message: 'sales_agent_id is required to reassign.' });
      }
      const targetAllowed = await assertStaffInBranch(pool, user, targetAgent, 'sales_staff');
      if (!targetAllowed) {
        return res.status(404).json({ success: false, message: 'Target sales agent not found.' });
      }
      nextAgentId = targetAgent;
      if (isAutoClosed) nextStatus = 'Assigned';
    }

    if (action !== 'extend' && action !== 'reassign'
      && !req.body?.end_date && !req.body?.endDate
      && !req.body?.sales_agent_id && !req.body?.salesAgentId) {
      return res.status(400).json({
        success: false,
        message: 'Provide action=extend|reassign with end_date and/or sales_agent_id.',
      });
    }

    const conflictCheck = await findAreaAssignmentConflicts(pool, {
      branchId: row.branch_id,
      salesAgentId: nextAgentId,
      workDate: row.work_date,
      endDate: nextEndDate,
      territoryId: row.territory_id,
      areaName: row.area_name,
      latitude: row.latitude,
      longitude: row.longitude,
      radiusMeters: row.radius_meters,
      excludeAssignmentId: assignmentId,
    });
    if (conflictCheck.conflicts.length) {
      return res.status(409).json({
        success: false,
        message: conflictCheck.conflicts[0].message,
        data: { conflicts: conflictCheck.conflicts, warnings: conflictCheck.warnings },
      });
    }

    await pool.query(
      `UPDATE sales_area_assignments
       SET sales_agent_id = $2,
           end_date = $3::date,
           status = $4,
           started_at = CASE WHEN $5::boolean THEN NULL ELSE started_at END,
           completed_at = CASE WHEN $5::boolean THEN NULL ELSE completed_at END,
           closure_notes = CASE WHEN $5::boolean THEN NULL ELSE closure_notes END,
           closeout_report_id = CASE WHEN $5::boolean THEN NULL ELSE closeout_report_id END,
           updated_at = CURRENT_TIMESTAMP
       WHERE assignment_id = $1`,
      [assignmentId, nextAgentId, nextEndDate, nextStatus, isAutoClosed && nextStatus === 'Assigned']
    );

    await writeAuditFromReq(pool, req, {
      action: action === 'reassign' ? 'sales_area_assignment.reassign' : 'sales_area_assignment.extend',
      entityType: 'sales_area_assignment',
      entityId: assignmentId,
      details: {
        from_agent_id: row.sales_agent_id,
        to_agent_id: nextAgentId,
        work_date: row.work_date,
        end_date: nextEndDate,
        previous_status: row.status,
        status: nextStatus,
      },
    });

    const detail = await pool.query(
      `SELECT ${AREA_ASSIGNMENT_SELECT}
       ${AREA_ASSIGNMENT_FROM}
       WHERE saa.assignment_id = $1`,
      [assignmentId]
    );
    const productsByAssignment = await loadAssignmentProducts(pool, [assignmentId]);
    return res.status(200).json({
      success: true,
      message: action === 'reassign' ? 'Assignment reassigned.' : 'Assignment extended.',
      data: withProducts(detail.rows[0], productsByAssignment),
    });
  } catch (err) {
    console.error('[Branch Manager] PATCH sales area-assignments error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update area assignment.' });
  }
});

// ── Collector unavailability + whole-book temporary coverage ─────────────────

router.get('/collector-unavailability', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const { branchScoped, bid } = scopeUser(req.currentUser);
    const workDate = parseCoverageDate(req.query.date) || manilaDateString();
    const status = String(req.query.status || '').trim();
    const params = [];
    const conditions = [];
    if (branchScoped) {
      params.push(bid);
      conditions.push(`cu.branch_id = $${params.length}`);
    }
    if (status && ['Requested', 'Confirmed', 'Cancelled', 'Rejected'].includes(status)) {
      params.push(status);
      conditions.push(`cu.status = $${params.length}`);
    } else {
      conditions.push(`cu.status IN ('Requested', 'Confirmed')`);
    }
    params.push(workDate);
    conditions.push(`cu.start_date <= $${params.length}::date AND cu.end_date >= $${params.length}::date`);

    const result = await pool.query(
      `SELECT cu.unavailability_id, cu.branch_id, cu.collector_id,
              cu.start_date::text AS start_date, cu.end_date::text AS end_date,
              cu.status, cu.source, cu.reason, cu.review_notes, cu.created_at,
              CASE
                WHEN cu.evidence_photo IS NOT NULL AND BTRIM(cu.evidence_photo) <> '' THEN TRUE
                ELSE FALSE
              END AS has_evidence,
              cu.evidence_photo,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.full_name, 'Collector') AS collector_name
       FROM collector_unavailability cu
       JOIN users u ON u.id = cu.collector_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY cu.status ASC, cu.start_date ASC, cu.unavailability_id DESC`,
      params
    );
    return res.status(200).json({ success: true, data: result.rows, meta: { date: workDate } });
  } catch (err) {
    console.error('[Branch Manager] GET /collector-unavailability error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load unavailability.' });
  }
});

router.post('/collector-unavailability', requireAuth, async (_req, res) => {
  return res.status(403).json({
    success: false,
    message: 'Branch Managers cannot mark collectors unavailable. The collector must submit a request from My Availability; confirm it here, then assign cover.',
  });
});

router.patch('/collector-unavailability/:id', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped, bid } = scopeUser(user);
    const id = Number(req.params.id);
    const nextStatus = String(req.body.status || '').trim();
    const reviewNotes = String(req.body.review_notes || '').trim().slice(0, 500) || null;
    if (!Number.isFinite(id) || !['Confirmed', 'Rejected'].includes(nextStatus)) {
      return res.status(400).json({ success: false, message: 'Valid id and status (Confirmed|Rejected) are required.' });
    }
    if (nextStatus === 'Rejected' && !reviewNotes) {
      return res.status(400).json({ success: false, message: 'Rejection reason (review_notes) is required.' });
    }
    const existing = await pool.query(
      `SELECT * FROM collector_unavailability WHERE unavailability_id = $1`,
      [id]
    );
    const row = existing.rows[0];
    if (!row) return res.status(404).json({ success: false, message: 'Unavailability not found.' });
    if (branchScoped && Number(row.branch_id) !== Number(bid)) {
      return res.status(404).json({ success: false, message: 'Unavailability not found.' });
    }
    if (row.status !== 'Requested') {
      return res.status(400).json({
        success: false,
        message: 'Only Requested collector submissions can be confirmed or rejected.',
      });
    }
    if (String(row.source || '') !== 'self') {
      return res.status(400).json({
        success: false,
        message: 'Only collector self-requests can be reviewed. Collectors must submit from My Availability.',
      });
    }
    const updated = await pool.query(
      `UPDATE collector_unavailability
       SET status = $2,
           review_notes = COALESCE($4, review_notes),
           reviewed_by = $3,
           reviewed_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE unavailability_id = $1
       RETURNING unavailability_id, branch_id, collector_id,
                 start_date::text AS start_date, end_date::text AS end_date,
                 status, source, reason, review_notes`,
      [id, nextStatus, user.id, reviewNotes]
    );
    await writeAuditFromReq(pool, req, {
      module: 'Field Operations',
      activity: 'Collector Unavailability',
      action: nextStatus === 'Confirmed' ? 'Confirm Unavailability' : 'Reject Unavailability',
      description: nextStatus === 'Rejected'
        ? `Rejected unavailability #${id}: ${reviewNotes}`
        : `Confirmed unavailability #${id}.`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `unavailability:${id}`,
    });
    const dateRange = `${String(row.start_date).slice(0, 10)}–${String(row.end_date).slice(0, 10)}`;
    if (nextStatus === 'Confirmed') {
      await insertUserNotification(pool, {
        userId: row.collector_id,
        title: 'Unavailability confirmed',
        message: `Your Branch Manager confirmed you are unavailable ${dateRange}.`,
        category: 'Schedule',
        relatedEntity: 'unavailability',
        relatedId: String(id),
      });
    } else if (nextStatus === 'Rejected') {
      await insertUserNotification(pool, {
        userId: row.collector_id,
        title: 'Unavailability rejected',
        message: `Your unavailability request for ${dateRange} was rejected: ${reviewNotes}`,
        category: 'Schedule',
        relatedEntity: 'unavailability',
        relatedId: String(id),
      });
    }
    return res.status(200).json({
      success: true,
      data: updated.rows[0],
      message: nextStatus === 'Confirmed' ? 'Unavailability confirmed.' : 'Unavailability rejected.',
    });
  } catch (err) {
    console.error('[Branch Manager] PATCH /collector-unavailability error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update unavailability.' });
  }
});

router.get('/collector-book-coverage', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const { branchScoped, bid } = scopeUser(req.currentUser);
    const workDate = parseCoverageDate(req.query.date) || manilaDateString();
    const params = [workDate];
    let branchSql = '';
    if (branchScoped) {
      params.push(bid);
      branchSql = ` AND cbc.branch_id = $${params.length}`;
    }
    const result = await pool.query(
      `SELECT cbc.coverage_id, cbc.branch_id, cbc.primary_collector_id, cbc.covering_collector_id,
              cbc.zone_id, cbc.start_date::text AS start_date, cbc.end_date::text AS end_date,
              cbc.status, cbc.notes, cbc.unavailability_id,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', p.first_name, p.last_name)), ''), p.full_name, 'Collector') AS primary_collector_name,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), c.full_name, 'Collector') AS covering_collector_name,
              (
                SELECT COUNT(*)::int
                FROM field_visits fv
                WHERE fv.user_id = cbc.covering_collector_id
                  AND fv.visit_type = 'Collection'
                  AND fv.scheduled_date >= cbc.start_date
                  AND fv.scheduled_date <= cbc.end_date
                  AND fv.status IN ('Pending', 'Completed')
              ) AS covering_published_stops
       FROM collector_book_coverage cbc
       JOIN users p ON p.id = cbc.primary_collector_id
       JOIN users c ON c.id = cbc.covering_collector_id
       WHERE cbc.status = 'Active'
         AND cbc.start_date <= $1::date AND cbc.end_date >= $1::date
         ${branchSql}
       ORDER BY cbc.start_date ASC, cbc.coverage_id DESC`,
      params
    );
    return res.status(200).json({ success: true, data: result.rows, meta: { date: workDate } });
  } catch (err) {
    console.error('[Branch Manager] GET /collector-book-coverage error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load book coverage.' });
  }
});

router.get('/collector-book-coverage/suggestions', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped, bid } = scopeUser(user);
    const branchId = branchScoped ? bid : Number(req.query.branch_id || user.branchId);
    const primaryId = Number(req.query.primary_collector_id);
    const workDate = parseCoverageDate(req.query.date || req.query.start_date) || manilaDateString();
    if (!branchId || !Number.isFinite(primaryId)) {
      return res.status(400).json({
        success: false,
        message: 'branch_id and primary_collector_id are required.',
      });
    }
    const data = await suggestCoveringCollectors(pool, {
      branchId,
      primaryCollectorId: primaryId,
      workDate,
      limit: 3,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    console.error('[Branch Manager] GET /collector-book-coverage/suggestions error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load cover suggestions.' });
  }
});

router.post('/collector-book-coverage', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped, bid } = scopeUser(user);
    const branchId = branchScoped ? bid : Number(req.body.branch_id || user.branchId);
    if (!branchId) {
      return res.status(400).json({ success: false, message: 'Branch is required.' });
    }
    const primaryId = Number(req.body.primary_collector_id);
    const coveringId = Number(req.body.covering_collector_id);
    const startDate = parseCoverageDate(req.body.start_date);
    const endDate = parseCoverageDate(req.body.end_date) || startDate;
    const notes = String(req.body.notes || '').trim().slice(0, 500) || null;
    const zoneId = req.body.zone_id != null && req.body.zone_id !== ''
      ? Number(req.body.zone_id)
      : null;
    const unavailabilityId = req.body.unavailability_id != null ? Number(req.body.unavailability_id) : null;
    if (!Number.isFinite(primaryId) || !Number.isFinite(coveringId) || !startDate || !endDate) {
      return res.status(400).json({
        success: false,
        message: 'primary_collector_id, covering_collector_id, start_date, and end_date are required.',
      });
    }
    if (!Number.isFinite(unavailabilityId)) {
      return res.status(400).json({
        success: false,
        message: 'unavailability_id is required. Confirm a collector request first, then assign cover against that request.',
      });
    }
    if (primaryId === coveringId) {
      return res.status(400).json({ success: false, message: 'Covering collector must be different from the Primary Collector.' });
    }
    if (endDate < startDate) {
      return res.status(400).json({ success: false, message: 'end_date must be on or after start_date.' });
    }
    const [primaryCheck, coveringCheck] = await Promise.all([
      assertBranchCollector(pool, primaryId, branchId),
      assertBranchCollector(pool, coveringId, branchId),
    ]);
    if (!primaryCheck.ok) return res.status(400).json({ success: false, message: primaryCheck.message });
    if (!coveringCheck.ok) return res.status(400).json({ success: false, message: coveringCheck.message });

    const unavailResult = await pool.query(
      `SELECT unavailability_id, collector_id, branch_id, status,
              start_date::text AS start_date, end_date::text AS end_date
       FROM collector_unavailability
       WHERE unavailability_id = $1`,
      [unavailabilityId]
    );
    const unavail = unavailResult.rows[0];
    if (!unavail) {
      return res.status(400).json({ success: false, message: 'Confirmed unavailability request not found.' });
    }
    if (branchScoped && Number(unavail.branch_id) !== Number(bid)) {
      return res.status(400).json({ success: false, message: 'Confirmed unavailability request not found.' });
    }
    if (Number(unavail.branch_id) !== Number(branchId)) {
      return res.status(400).json({ success: false, message: 'Unavailability request is not in this branch.' });
    }
    if (unavail.status !== 'Confirmed') {
      return res.status(400).json({
        success: false,
        message: 'Confirm the collector unavailability request before assigning cover.',
      });
    }
    if (Number(unavail.collector_id) !== Number(primaryId)) {
      return res.status(400).json({
        success: false,
        message: 'Primary collector must match the confirmed unavailability request.',
      });
    }
    if (startDate < String(unavail.start_date).slice(0, 10) || endDate > String(unavail.end_date).slice(0, 10)) {
      return res.status(400).json({
        success: false,
        message: 'Coverage dates must fall within the confirmed unavailability range.',
      });
    }

    if (zoneId != null && !Number.isFinite(zoneId)) {
      return res.status(400).json({ success: false, message: 'zone_id must be a valid territory id when provided.' });
    }

    const overlaps = await findOverlappingActiveCoverage(pool, {
      primaryCollectorId: primaryId,
      startDate,
      endDate,
      zoneId,
    });
    if (overlaps.length) {
      return res.status(409).json({
        success: false,
        message: zoneId == null
          ? 'An active whole-book cover already overlaps these dates for this Primary Collector.'
          : 'An active cover already overlaps these dates for this Primary Collector and zone.',
        data: { overlaps },
      });
    }

    const inserted = await pool.query(
      `INSERT INTO collector_book_coverage
         (branch_id, primary_collector_id, covering_collector_id, zone_id, start_date, end_date, status, notes, unavailability_id, created_by)
       VALUES ($1, $2, $3, $4, $5::date, $6::date, 'Active', $7, $8, $9)
       RETURNING coverage_id, branch_id, primary_collector_id, covering_collector_id, zone_id,
                 start_date::text AS start_date, end_date::text AS end_date, status, notes, unavailability_id`,
      [branchId, primaryId, coveringId, zoneId, startDate, endDate, notes, unavailabilityId, user.id]
    );

    await writeAuditFromReq(pool, req, {
      module: 'Field Operations',
      activity: 'Collector Book Coverage',
      action: 'Create Coverage',
      description: `Temporary whole-book cover: primary #${primaryId} → covering #${coveringId} (${startDate}–${endDate}).`,
      status: AUDIT_STATUS.CREATED,
      affectedRecord: `coverage:${inserted.rows[0].coverage_id}`,
    });

    await Promise.all([
      insertUserNotification(pool, {
        userId: coveringId,
        title: 'Temporary collection cover assigned',
        message: `You may receive another collector's book in Dispatch for ${startDate}–${endDate}. Review and publish a route for those dates.`,
        category: 'Schedule',
        relatedEntity: 'coverage',
        relatedId: String(inserted.rows[0].coverage_id),
      }),
      insertUserNotification(pool, {
        userId: primaryId,
        title: 'Temporary cover on your book',
        message: `Another collector will cover your collection book for ${startDate}–${endDate}. Your Primary Collector ownership is unchanged.`,
        category: 'Schedule',
        relatedEntity: 'coverage',
        relatedId: String(inserted.rows[0].coverage_id),
      }),
    ]);

    return res.status(201).json({
      success: true,
      data: inserted.rows[0],
      message: 'Temporary whole-book coverage created. Open the covering collector in Dispatch to publish routes.',
    });
  } catch (err) {
    console.error('[Branch Manager] POST /collector-book-coverage error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to create book coverage.' });
  }
});

router.patch('/collector-book-coverage/:id', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branchScoped, bid } = scopeUser(user);
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || String(req.body.status || '').trim() !== 'Cancelled') {
      return res.status(400).json({ success: false, message: 'Only status Cancelled is supported.' });
    }
    const existing = await pool.query(
      `SELECT * FROM collector_book_coverage WHERE coverage_id = $1`,
      [id]
    );
    const row = existing.rows[0];
    if (!row) return res.status(404).json({ success: false, message: 'Coverage not found.' });
    if (branchScoped && Number(row.branch_id) !== Number(bid)) {
      return res.status(404).json({ success: false, message: 'Coverage not found.' });
    }
    if (row.status !== 'Active') {
      return res.status(409).json({ success: false, message: 'Coverage is already cancelled.' });
    }
    const publishedOnCover = await pool.query(
      `SELECT COUNT(*)::int AS stops
       FROM field_visits
       WHERE user_id = $1
         AND visit_type = 'Collection'
         AND scheduled_date >= $2::date
         AND scheduled_date <= $3::date
         AND status IN ('Pending', 'Completed')`,
      [row.covering_collector_id, row.start_date, row.end_date]
    );
    if (Number(publishedOnCover.rows[0]?.stops) > 0) {
      return res.status(409).json({
        success: false,
        message: 'Cannot cancel cover after the covering collector already has a published route in this date range.',
      });
    }
    const updated = await pool.query(
      `UPDATE collector_book_coverage
       SET status = 'Cancelled', updated_at = CURRENT_TIMESTAMP
       WHERE coverage_id = $1
       RETURNING coverage_id, primary_collector_id, covering_collector_id,
                 start_date::text AS start_date, end_date::text AS end_date, status`,
      [id]
    );
    await writeAuditFromReq(pool, req, {
      module: 'Field Operations',
      activity: 'Collector Book Coverage',
      action: 'Cancel Coverage',
      description: `Cancelled whole-book coverage #${id}.`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `coverage:${id}`,
    });
    return res.status(200).json({ success: true, data: updated.rows[0], message: 'Coverage cancelled.' });
  } catch (err) {
    console.error('[Branch Manager] PATCH /collector-book-coverage error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to cancel coverage.' });
  }
});

const officeCollectionWriteRoles = requireRole(['branch_manager', 'super_admin']);

router.get('/office-collections/candidates', requireAuth, officeCollectionWriteRoles, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    if (user.branchId == null) {
      return res.status(403).json({ success: false, message: 'No branch assigned.' });
    }
    const today = manilaDateString();
    const result = await pool.query(
      `SELECT c.customer_id, c.customer_code, c.first_name, c.middle_name, c.last_name,
              c.contact_phone, c.status, c.account_manager_id,
              mgr.full_name AS account_manager_name,
              COALESCE(ca.outstanding_balance, 0) AS outstanding_balance,
              EXISTS (
                SELECT 1 FROM field_visits fv
                WHERE fv.customer_id = c.customer_id
                  AND fv.visit_type = 'Collection'
                  AND fv.status NOT IN ('Completed', 'Cancelled')
                  AND fv.scheduled_date <= $2::date
                  AND fv.sales_invoice_id IS NULL
              ) AS pending_collection
       FROM customers c
       LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
       LEFT JOIN users mgr ON mgr.id = c.account_manager_id
       WHERE c.branch_id = $1
         AND c.status = 'Active'
         AND COALESCE(ca.outstanding_balance, 0) > 0
       ORDER BY pending_collection DESC, c.last_name, c.first_name`,
      [user.branchId, today]
    );
    const members = result.rows.map((row) => ({
      customer_id: row.customer_id,
      customer_code: row.customer_code,
      first_name: row.first_name,
      middle_name: row.middle_name,
      last_name: row.last_name,
      contact_phone: row.contact_phone,
      account_manager_id: row.account_manager_id,
      account_manager_name: row.account_manager_name || null,
      outstanding_balance: Number(row.outstanding_balance) || 0,
      pending_collection: Boolean(row.pending_collection),
    }));
    return res.status(200).json({
      success: true,
      data: {
        members,
        pending: members.filter((row) => row.pending_collection),
      },
    });
  } catch (err) {
    console.error('[Branch Manager] GET /office-collections/candidates error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load office collection members.' });
  }
});

router.post('/office-collections/batch', requireAuth, officeCollectionWriteRoles, async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const lines = Array.isArray(req.body?.lines) ? req.body.lines : [];
  const sharedMethod = req.body?.payment_method || 'Cash';

  if (user.branchId == null) {
    return res.status(403).json({ success: false, message: 'No branch assigned.' });
  }
  if (!lines.length) {
    return res.status(400).json({ success: false, message: 'Add at least one member payment line.' });
  }
  if (lines.length > 40) {
    return res.status(400).json({ success: false, message: 'At most 40 member lines per office batch.' });
  }

  const normalized = [];
  for (const line of lines) {
    const customerId = Number(line.customer_id);
    const amount = Number(line.amount);
    if (!Number.isFinite(customerId) || !Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Each line needs a valid customer_id and amount greater than zero.',
      });
    }
    normalized.push({
      customer_id: customerId,
      amount,
      notes: line.notes,
      payment_method: line.payment_method || sharedMethod,
      reference_number: line.reference_number ?? line.gcash_reference,
      payment_proof_image: line.payment_proof_image ?? line.gcash_payment_proof,
      generate_receipt: line.generate_receipt !== false,
    });
  }

  const seen = new Set();
  for (const line of normalized) {
    if (seen.has(line.customer_id)) {
      return res.status(400).json({
        success: false,
        message: 'Duplicate customer on the batch. Enter one amount per member.',
      });
    }
    seen.add(line.customer_id);
  }

  const methodKey = String(sharedMethod || '').trim().toLowerCase();
  if ((methodKey === 'gcash' || methodKey === 'mobile money') && normalized.length > 1) {
    return res.status(400).json({
      success: false,
      message: 'GCash office batches are limited to one member. Use Cash for multiple members, or submit separate GCash payments.',
    });
  }

  const client = await pool.connect();
  const results = [];
  const collectorIds = new Set();
  try {
    await client.query('BEGIN');
    for (const line of normalized) {
      const gate = await assertBranchOfficeCustomer(client, user, line.customer_id);
      if (!gate.ok) {
        await client.query('ROLLBACK');
        return res.status(gate.status).json({
          success: false,
          message: gate.message,
          customer_id: line.customer_id,
        });
      }
      const applied = await applyCollectionPayment(
        client,
        user,
        { ...line, collection_channel: 'office', visit_id: null },
        req.ip
      );
      if (applied.collectorId) collectorIds.add(Number(applied.collectorId));
      for (const id of applied.closedVisitCollectorIds || []) collectorIds.add(Number(id));
      results.push({
        customer_id: applied.customerId,
        receipt_number: applied.payment?.receipt_number,
        amount: applied.payment?.amount,
        previous_balance: applied.previousBalance,
        remaining_balance: applied.remainingBalance,
        receipts_id: applied.receiptsId,
      });
    }
    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* already finished */ }
    if (error.status || error.conflict) {
      return res.status(error.status || 409).json({
        success: false,
        message: error.message,
        conflict: Boolean(error.conflict),
      });
    }
    console.error('[Branch Manager] POST /office-collections/batch error:', error);
    return res.status(500).json({ success: false, message: 'Failed to record office collections.' });
  } finally {
    client.release();
  }

  for (const row of results) {
    try {
      await notifyCustomerPaymentEvent(pool, {
        customerId: row.customer_id,
        receiptNumber: row.receipt_number,
        amount: row.amount,
        kind: 'submitted',
      });
    } catch (notifyErr) {
      console.warn('[Branch Manager] office-batch notify skipped:', notifyErr.message);
    }
  }

  const today = manilaDateString();
  for (const collectorId of collectorIds) {
    try {
      await notifyRouteCompletedIfDone(pool, {
        collectorId,
        branchId: user.branchId,
        scheduledDate: today,
      });
    } catch (notifyErr) {
      console.warn('[Branch Manager] route-complete notify skipped:', notifyErr.message);
    }
  }

  return res.status(201).json({
    success: true,
    message: `Recorded ${results.length} office collection${results.length === 1 ? '' : 's'} to individual member accounts.`,
    data: { lines: results, count: results.length },
  });
});

export default router;