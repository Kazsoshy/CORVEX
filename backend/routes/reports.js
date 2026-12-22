import express from 'express';
import { requireAuth, requireRole, requireAssignedBranch, isUnscoped, ROLE_SETS } from '../middleware/auth.js';
import {
  inventoryHealthPercent,
  rateAgainstDailyTarget,
  stockAlertsCount,
  STOCK_STATUS_CASE_SQL,
  STOCK_STATUS_CASE_SQL_BI,
} from '../lib/inventoryHealth.js';
import { parseTargetAmount, readPerformanceTargets, savePerformanceTargets, tryReadPerformanceTargets } from '../lib/performanceTargets.js';
import { resolveReportsRange, delinquencyAsOfToday, manilaToday } from '../lib/reportsDateRange.js';
import {
  loadCollectionReport,
  loadSalesReport,
  loadDelinquencyReport,
  loadInventoryReport,
  DELINQUENCY_PAGE_SIZE,
  filterDelinquencyAccounts,
  filterDelinquencyAccountsByStaff,
  buildDelinquencyFilterOptions,
} from '../lib/branchReports.js';
import { resolveReportBranchScope, describeReportScope } from '../lib/reportBranchScope.js';
import {
  loadBranchComparison,
  loadCollectionByBranch,
  loadDelinquencyByBranch,
  loadInventoryByBranch,
  loadInventoryMovementPage,
  loadSalesByBranch,
  loadStopsClosedByBranch,
  DELINQUENCY_SORT_KEYS,
  sortDelinquencyAccounts,
  stopsClosedFields,
  sumStopsClosed,
} from '../lib/reportByBranch.js';
import { buildCreditAnalysis, readCreditExposure } from '../lib/creditExposure.js';
import {
  OVERDUE_CUSTOMER_SQL,
  overdueCustomerAsOfSql,
} from '../lib/customerStanding.js';
import { requireIsoDate, optionalBranchClause } from '../lib/sqlSafety.js';
import { AUDIT_STATUS, writeAuditFromReq } from '../lib/auditLog.js';
import { recordReportExport } from '../lib/reportExportAudit.js';
import { computeOmPerformanceScore, OM_SCORE_WEIGHTS } from '../lib/omPerformanceScore.js';
import { loadOmStaffOversight } from '../lib/omStaffOversight.js';

/** Branch roles are always scoped; only OM / super_admin may see all branches. */
function branchScope(user, queryBranchId) {
  if (!isUnscoped(user)) {
    return { isBranchScoped: true, bid: user.branchId };
  }
  const parsed = queryBranchId !== undefined && queryBranchId !== '' && queryBranchId != null
    ? Number(queryBranchId)
    : null;
  return {
    isBranchScoped: false,
    bid: Number.isFinite(parsed) ? parsed : null,
  };
}

const router = express.Router();
const ORG_REPORT_PATHS = new Set([
  '/executive',
  '/operating-manager',
  '/performance-history',
  '/targets',
  '/branch-comparison',
  '/staff-oversight',
]);
const CHART_DETAILS_PATHS = new Set(['/chart-details']);

function isCreditHistoryPath(path) {
  return path === '/credit-history' || path.startsWith('/credit-history/');
}

router.use((req, res, next) => {
  const allowed = ORG_REPORT_PATHS.has(req.path)
    ? ROLE_SETS.reportsOrg
    : isCreditHistoryPath(req.path)
      ? ROLE_SETS.creditHistory
      : CHART_DETAILS_PATHS.has(req.path)
        ? [...ROLE_SETS.reportsBranch, 'sales_staff']
        : ROLE_SETS.reportsBranch;
  return requireRole(allowed)(req, res, next);
});
router.use(requireAssignedBranch);

/** Shared customer payment ledger SELECT (credit_history). */
const CREDIT_HISTORY_SELECT = `
  ch.credit_id,
  ch.customer_id,
  COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name)), ''), 'Customer') AS customer_name,
  c.customer_code,
  c.contact_phone,
  c.assigned_sales_agent_id,
  b.name AS branch_name,
  c.branch_id,
  ch.sales_id,
  si.invoice_number,
  si.total_amount AS invoice_amount,
  si.original_total_amount,
  si.discount_rate,
  si.discount_amount,
  si.final_obligation,
  si.pay_type,
  si.payment_arrangement,
  si.spot_cash_settlement,
  si.term_months,
  si.monthly_amount,
  si.first_due_date::text AS first_due_date,
  si.due_date AS invoice_due_date,
  si.invoices_date::text AS invoices_date,
  ch.collection_id,
  cp.receipt_number,
  cp.notes AS collection_notes,
  cp.status AS collection_status,
  cp.branch_id AS payment_branch_id,
  cp.reference_number,
  cp.payment_date::text AS payment_date,
  cp.payment_time::text AS payment_time,
  cp.collector_id AS received_by_id,
  pm.method_name AS payment_method,
  COALESCE(NULLIF(TRIM(collector.full_name), ''), collector.email) AS collector_name,
  COALESCE(NULLIF(TRIM(collector.full_name), ''), collector.email) AS received_by_name,
  receiver_role.slug AS received_by_role_slug,
  receiver_role.role_name AS received_by_role_name,
  CASE
    WHEN COALESCE(si.spot_cash_settlement, '') IN ('gcash_recorded', 'awaiting_pickup', 'collected')
      OR (si.pay_type = 'full' AND COALESCE(cp.notes, '') ILIKE '%Spot Cash%')
      THEN 'Spot Cash (at sale)'
    WHEN si.pay_type = 'installment'
      THEN 'Installment collection'
    ELSE 'Field collection'
  END AS payment_source,
  CASE
    WHEN receiver_role.slug = 'sales_staff' THEN 'Sales Agent'
    WHEN receiver_role.slug = 'collector' THEN 'Collector'
    WHEN receiver_role.role_name IS NOT NULL THEN receiver_role.role_name
    ELSE NULL
  END AS received_by_role_label,
  ch.previous_balance,
  ch.payment_amount,
  ch.remaining_balance,
  ch.payment_status,
  CASE
    WHEN ch.remaining_balance > 0
      AND si.due_date IS NOT NULL
      AND si.due_date < CURRENT_DATE
    THEN 'Overdue'
    WHEN ch.remaining_balance <= 0 THEN 'Paid'
    WHEN ch.payment_status = 'Paid' AND ch.remaining_balance > 0 THEN 'Partial'
    WHEN cp.status = 'Cancelled' THEN 'Void'
    WHEN cp.status = 'Pending' THEN 'Pending'
    ELSE ch.payment_status
  END AS display_status,
  CASE
    WHEN ch.remaining_balance > 0
      AND si.due_date IS NOT NULL
      AND si.due_date < CURRENT_DATE
    THEN (CURRENT_DATE - si.due_date)::int
    ELSE NULL
  END AS days_overdue,
  ch.transaction_date,
  CASE WHEN cp.payment_proof_image IS NOT NULL AND BTRIM(cp.payment_proof_image) <> '' THEN TRUE ELSE FALSE END AS has_payment_proof
`;

/** Detail-only: include proof image payload (can be large). */
const CREDIT_HISTORY_DETAIL_SELECT = `
  ${CREDIT_HISTORY_SELECT},
  cp.payment_proof_image
`;

const CREDIT_HISTORY_FROM = `
  FROM credit_history ch
  JOIN customers c ON c.customer_id = ch.customer_id
  JOIN branches b ON b.id = c.branch_id
  LEFT JOIN sales_invoices si ON si.sales_invoices_id = ch.sales_id
  LEFT JOIN collection_payment cp ON cp.collectionpayment_id = ch.collection_id
  LEFT JOIN payment_methods pm ON pm.payment_method_id = cp.payment_method_id
  LEFT JOIN users collector ON collector.id = cp.collector_id
  LEFT JOIN roles receiver_role ON receiver_role.role_id = collector.role_id
`;

/**
 * Branch + role scope for the shared payment ledger.
 * Sales: assigned customer portfolio. BM: branch customers.
 * Always require payment branch consistency when a collection_payment exists.
 */
function creditHistoryScope(user, { queryBranchId } = {}) {
  const conditions = [];
  const params = [];
  let pIdx = 1;

  const { bid: branchId } = branchScope(user, queryBranchId);
  if (branchId !== null && Number.isFinite(Number(branchId))) {
    conditions.push(`c.branch_id = $${pIdx++}`);
    params.push(Number(branchId));
  }

  if (user.roleSlug === 'sales_staff') {
    conditions.push(`c.assigned_sales_agent_id = $${pIdx++}`);
    params.push(Number(user.id));
  }

  // Do not expose payments whose collection_payment belongs to another branch.
  conditions.push(`(cp.collectionpayment_id IS NULL OR cp.branch_id = c.branch_id)`);
  if (branchId !== null && Number.isFinite(Number(branchId))) {
    conditions.push(`(cp.collectionpayment_id IS NULL OR cp.branch_id = $${pIdx++})`);
    params.push(Number(branchId));
  }

  // Spot Cash GCash writes the ledger at sale time while the invoice is still
  // Pending Review. Keep those rows off Payment History until BM acknowledges
  // (Confirmed). Non-invoice collections (sales_id null) stay visible.
  conditions.push(`(ch.sales_id IS NULL OR si.status = 'Confirmed')`);

  return { conditions, params, pIdx, branchId };
}

const MANILA_TIME_ZONE = 'Asia/Manila';
const COUNTED_INVOICE_STATUS = `status IN ('Confirmed', 'Pending Review')`;
const COUNTED_INVOICE_STATUS_SI = `si.status IN ('Confirmed', 'Pending Review')`;
/** Prefer shared overdue definition (invoice due date + unpaid balance). */
const OVERDUE_CUSTOMER = OVERDUE_CUSTOMER_SQL;

function toManilaDateString(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: MANILA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function parseDateString(value) {
  if (!value || typeof value !== 'string') return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

function dateStringToDate(value) {
  return new Date(`${value}T12:00:00Z`);
}

function addDays(value, days) {
  const date = dateStringToDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return toManilaDateString(date);
}

function diffDaysInclusive(startDate, endDate) {
  const start = dateStringToDate(startDate);
  const end = dateStringToDate(endDate);
  return Math.max(1, Math.round((end - start) / 86400000) + 1);
}

function startOfWeek(value) {
  const date = dateStringToDate(value);
  const day = date.getUTCDay();
  const offset = day === 0 ? -6 : 1 - day;
  return addDays(value, offset);
}

function startOfMonth(value) {
  const date = dateStringToDate(value);
  date.setUTCDate(1);
  return toManilaDateString(date);
}

function endOfMonth(value) {
  const date = dateStringToDate(value);
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  return toManilaDateString(date);
}

function startOfQuarter(value) {
  const date = dateStringToDate(value);
  const month = date.getUTCMonth();
  const quarterStartMonth = Math.floor(month / 3) * 3;
  date.setUTCMonth(quarterStartMonth, 1);
  return toManilaDateString(date);
}

function endOfQuarter(value) {
  const date = dateStringToDate(value);
  const month = date.getUTCMonth();
  const quarterEndMonth = Math.floor(month / 3) * 3 + 2;
  date.setUTCMonth(quarterEndMonth + 1, 0);
  return toManilaDateString(date);
}

function startOfYear(value) {
  const date = dateStringToDate(value);
  date.setUTCMonth(0, 1);
  return toManilaDateString(date);
}

function endOfYear(value) {
  const date = dateStringToDate(value);
  date.setUTCMonth(11, 31);
  return toManilaDateString(date);
}

function addMonths(value, months) {
  const date = dateStringToDate(value);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return toManilaDateString(date);
}

function addYears(value, years) {
  const date = dateStringToDate(value);
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCFullYear(date.getUTCFullYear() + years);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), month + 1, 0)).getUTCDate();
  date.setUTCMonth(month);
  date.setUTCDate(Math.min(day, lastDay));
  return toManilaDateString(date);
}

function resolveAnalyticsWindow(query = {}) {
  const now = toManilaDateString();
  let preset = (query.preset || query.range || 'this_month').toLowerCase();
  const requestedStart = parseDateString(
    query.start_date || query.startDate || query.from,
  );
  const requestedEnd = parseDateString(
    query.end_date || query.endDate || query.to,
  ) || requestedStart;

  let startDate = requestedStart;
  let endDate = requestedEnd;
  let label = 'Custom Range';
  const namedPreset = preset && preset !== 'custom';
  // Named presets keep calendar comparison even when the client also sends from/to.
  const usesPresetComparison = namedPreset && [
    'this_week', 'thisweek',
    'this_month', 'thismonth',
    'this_quarter', 'thisquarter',
    'this_year', 'thisyear',
  ].includes(preset);

  if (!startDate || !endDate) {
    switch (preset) {
      case 'today':
        startDate = now;
        endDate = now;
        label = 'Today';
        break;
      case 'yesterday':
        startDate = addDays(now, -1);
        endDate = addDays(now, -1);
        label = 'Yesterday';
        break;
      case 'this_week':
      case 'thisweek':
        startDate = startOfWeek(now);
        endDate = now;
        label = 'This Week';
        preset = 'this_week';
        break;
      case 'last_week':
      case 'lastweek': {
        const thisWeekStart = startOfWeek(now);
        startDate = addDays(thisWeekStart, -7);
        endDate = addDays(thisWeekStart, -1);
        label = 'Last Week';
        preset = 'last_week';
        break;
      }
      case 'this_month':
      case 'thismonth':
        startDate = startOfMonth(now);
        endDate = now;
        label = 'This Month';
        preset = 'this_month';
        break;
      case 'last_month':
      case 'lastmonth': {
        const thisMonthStart = startOfMonth(now);
        startDate = startOfMonth(addDays(thisMonthStart, -1));
        endDate = addDays(thisMonthStart, -1);
        label = 'Last Month';
        preset = 'last_month';
        break;
      }
      case 'this_quarter':
      case 'thisquarter':
        startDate = startOfQuarter(now);
        endDate = now;
        label = 'This Quarter';
        preset = 'this_quarter';
        break;
      case 'last_quarter':
      case 'lastquarter': {
        const thisQuarterStart = startOfQuarter(now);
        endDate = addDays(thisQuarterStart, -1);
        startDate = startOfQuarter(endDate);
        label = 'Last Quarter';
        preset = 'last_quarter';
        break;
      }
      case 'this_year':
      case 'thisyear':
        startDate = startOfYear(now);
        endDate = now;
        label = 'This Year';
        preset = 'this_year';
        break;
      case 'last_year':
      case 'lastyear': {
        const thisYearStart = startOfYear(now);
        endDate = addDays(thisYearStart, -1);
        startDate = startOfYear(endDate);
        label = 'Last Year';
        preset = 'last_year';
        break;
      }
      case 'last_7_days':
      case 'last7days':
      case 'last_7':
        startDate = addDays(now, -6);
        endDate = now;
        label = 'Last 7 Days';
        preset = 'last_7_days';
        break;
      case 'last_month_to_date':
        startDate = startOfMonth(addDays(now, -30));
        endDate = now;
        label = 'Last Month to Date';
        break;
      case 'custom':
      default:
        startDate = startDate || startOfMonth(now);
        endDate = endDate || now;
        preset = preset === 'custom' ? 'custom' : (preset || 'custom');
        break;
    }
  } else if (namedPreset) {
    // Client sent dates with a named preset — keep the preset label (never "Custom Range").
    const presetLabels = {
      today: 'Today',
      yesterday: 'Yesterday',
      this_week: 'This Week',
      thisweek: 'This Week',
      last_week: 'Last Week',
      lastweek: 'Last Week',
      this_month: 'This Month',
      thismonth: 'This Month',
      last_month: 'Last Month',
      lastmonth: 'Last Month',
      this_quarter: 'This Quarter',
      thisquarter: 'This Quarter',
      last_quarter: 'Last Quarter',
      lastquarter: 'Last Quarter',
      this_year: 'This Year',
      thisyear: 'This Year',
      last_year: 'Last Year',
      lastyear: 'Last Year',
      last_7_days: 'Last 7 Days',
      last7days: 'Last 7 Days',
      last_7: 'Last 7 Days',
      last_month_to_date: 'Last Month to Date',
    };
    label = presetLabels[preset] || label;
    if (preset === 'thisweek') preset = 'this_week';
    if (preset === 'thismonth') preset = 'this_month';
    if (preset === 'thisquarter') preset = 'this_quarter';
    if (preset === 'thisyear') preset = 'this_year';
    if (preset === 'lastweek') preset = 'last_week';
    if (preset === 'lastmonth') preset = 'last_month';
    if (preset === 'last7days' || preset === 'last_7') preset = 'last_7_days';
  }

  if (!startDate) startDate = startOfMonth(now);
  if (!endDate) endDate = now;

  if (dateStringToDate(endDate) < dateStringToDate(startDate)) {
    const swap = startDate;
    startDate = endDate;
    endDate = swap;
  }

  const isToDate = endDate === now;
  if (isToDate) {
    if (preset === 'this_week') label = 'This Week (to date)';
    else if (preset === 'this_month') label = 'This Month (to date)';
    else if (preset === 'this_quarter') label = 'This Quarter (to date)';
    else if (preset === 'this_year') label = 'This Year (to date)';
  }

  const displayRange = `${new Intl.DateTimeFormat('en-PH', {
    timeZone: MANILA_TIME_ZONE,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(dateStringToDate(startDate))} – ${new Intl.DateTimeFormat('en-PH', {
    timeZone: MANILA_TIME_ZONE,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(dateStringToDate(endDate))}${isToDate ? ' (to date)' : ''}`;

  const comparisonEnabled = String(query.compare_to_previous ?? query.compareToPrevious ?? 'true') !== 'false';
  const duration = diffDaysInclusive(startDate, endDate);
  let compareStartDate;
  let compareEndDate;

  if (usesPresetComparison) {
    if (preset === 'this_week' || preset === 'thisweek') {
      compareStartDate = addDays(startDate, -7);
      compareEndDate = addDays(endDate, -7);
    } else if (preset === 'this_month' || preset === 'thismonth') {
      compareStartDate = addMonths(startDate, -1);
      compareEndDate = addMonths(endDate, -1);
    } else if (preset === 'this_quarter' || preset === 'thisquarter') {
      compareStartDate = addMonths(startDate, -3);
      compareEndDate = addMonths(endDate, -3);
    } else if (preset === 'this_year' || preset === 'thisyear') {
      compareStartDate = addYears(startDate, -1);
      compareEndDate = addYears(endDate, -1);
    }
  }

  if (compareStartDate === undefined || compareEndDate === undefined) {
    compareEndDate = addDays(startDate, -1);
    compareStartDate = addDays(compareEndDate, -(duration - 1));
  }

  return {
    preset,
    label,
    displayRange,
    isToDate,
    startDate,
    endDate,
    comparisonEnabled,
    compareStartDate,
    compareEndDate,
    compareLabel: `Previous ${label.toLowerCase()}`,
  };
}

function buildDateSeries(startDate, endDate, rows, valueKey = 'amount', targetValue = 0) {
  const lookup = new Map(rows.map((row) => [row.day || row.date, Number(row[valueKey] || 0)]));
  const points = [];
  let cursor = dateStringToDate(startDate);
  const finish = dateStringToDate(endDate);

  while (cursor <= finish) {
    const day = toManilaDateString(cursor);
    points.push({
      day,
      label: new Intl.DateTimeFormat('en-PH', { month: 'short', day: 'numeric', timeZone: MANILA_TIME_ZONE }).format(cursor),
      amount: lookup.get(day) || 0,
      target: targetValue,
    });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return points;
}

function ratio(part, total) {
  if (!total) return 0;
  return Math.round((Number(part) / Number(total)) * 100);
}

router.get('/targets', requireAuth, async (req, res) => {
  try {
    const targets = await readPerformanceTargets(req.app.locals.pool);
    return res.status(200).json({ success: true, data: targets });
  } catch (err) {
    console.error('[Reports] GET /targets error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load targets.' });
  }
});

router.patch('/targets', requireAuth, async (req, res) => {
  try {
    const collection = parseTargetAmount(req.body?.collectionDaily, 'Collection target');
    const sales = parseTargetAmount(req.body?.salesDaily, 'Sales target');
    if (collection.error || sales.error) {
      return res.status(400).json({ success: false, message: collection.error || sales.error });
    }
    const targets = await savePerformanceTargets(req.app.locals.pool, collection.amount, sales.amount);
    return res.status(200).json({ success: true, data: targets, message: 'Targets saved.' });
  } catch (err) {
    console.error('[Reports] PATCH /targets error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to save targets.' });
  }
});

// GET /api/reports/staff-oversight — OM / Super Admin only. Read-only staff oversight aggregates.
router.get('/staff-oversight', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const scope = await resolveReportBranchScope(pool, user, req.query.branch_id);
    if (!scope.ok) return res.status(scope.status).json({ success: false, message: scope.message });
    if (!isUnscoped(user)) {
      return res.status(403).json({ success: false, message: 'Staff oversight is available for organization roles only.' });
    }
    const data = await loadOmStaffOversight(pool, {
      from: req.query.from,
      to: req.query.to,
      preset: req.query.preset,
      period: req.query.period,
      branch_id: scope.mode === 'branch' ? scope.bid : undefined,
      directoryRole: req.query.directory_role,
      directoryPage: req.query.directory_page,
      directoryPageSize: req.query.directory_page_size,
      sort: req.query.sort,
    });
    return res.status(200).json({
      success: true,
      data: { ...data, scope: describeReportScope(scope) },
    });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('[Reports] GET /staff-oversight error:', err.message);
    return res.status(status).json({
      success: false,
      message: status === 400 ? err.message : 'Failed to fetch staff oversight.',
    });
  }
});

// GET /api/reports/branch-comparison — OM / Super Admin only (ORG_REPORT_PATHS).
// Shared loaders only; no composite score. Branch Managers cannot call this path.
router.get('/branch-comparison', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    // Org-wide only: a branch_id query is ignored so BM-style scoping cannot slip in via query.
    const scope = await resolveReportBranchScope(pool, user, undefined);
    if (!scope.ok) return res.status(scope.status).json({ success: false, message: scope.message });
    if (scope.mode !== 'all') {
      return res.status(403).json({ success: false, message: 'Branch Comparison is available for organization scope only.' });
    }
    const resolved = resolveReportsRange(req.query);
    if (resolved.error) {
      return res.status(400).json({ success: false, message: resolved.error });
    }
    const data = await loadBranchComparison(pool, { resolved });
    return res.status(200).json({
      success: true,
      data: { ...data, scope: describeReportScope(scope) },
    });
  } catch (err) {
    console.error('[Reports] GET /branch-comparison error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch branch comparison.' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/reports/collection
// Returns daily collection data for the branch
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
router.get('/collection', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const scope = await resolveReportBranchScope(pool, user, req.query.branch_id);
    if (!scope.ok) return res.status(scope.status).json({ success: false, message: scope.message });
    const resolved = resolveReportsRange(req.query);
    if (resolved.error) {
      return res.status(400).json({ success: false, message: resolved.error });
    }
    // "All branches" is one row per branch: collector rows are loaded only once a branch is chosen.
    const data = await loadCollectionReport(pool, {
      resolved,
      branchScoped: scope.branchScoped,
      bid: scope.bid,
      includeStaff: scope.mode !== 'all',
    });
    // All-branches view (OM / Super Admin only): one row per branch + Unassigned.
    const byBranch = scope.mode === 'all'
      ? await loadCollectionByBranch(pool, { resolved, orgExpected: data.expectedCollection.branchExpected })
      : undefined;
    return res.status(200).json({
      success: true,
      data: { ...data, scope: describeReportScope(scope), ...(byBranch ? { byBranch } : {}) },
    });
  } catch (err) {
    console.error('[Reports] GET /collection error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch collection data.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /api/reports/sales
// Returns weekly sales data for the branch
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
router.get('/sales', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const scope = await resolveReportBranchScope(pool, user, req.query.branch_id);
    if (!scope.ok) return res.status(scope.status).json({ success: false, message: scope.message });
    const resolved = resolveReportsRange(req.query);
    if (resolved.error) {
      return res.status(400).json({ success: false, message: resolved.error });
    }
    const data = await loadSalesReport(pool, {
      resolved,
      branchScoped: scope.branchScoped,
      bid: scope.bid,
      includeStaff: scope.mode !== 'all', // see /collection: staff rows only after a branch is chosen
    });
    const byBranch = scope.mode === 'all' ? await loadSalesByBranch(pool, { resolved }) : undefined;
    return res.status(200).json({
      success: true,
      data: { ...data, scope: describeReportScope(scope), ...(byBranch ? { byBranch } : {}) },
    });
  } catch (err) {
    console.error('[Reports] GET /sales error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch sales data.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /api/reports/inventory
// Returns inventory status breakdown for the branch
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
router.get('/inventory', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const scope = await resolveReportBranchScope(pool, user, req.query.branch_id);
    if (!scope.ok) return res.status(scope.status).json({ success: false, message: scope.message });
    const resolved = resolveReportsRange(req.query);
    if (resolved.error) {
      return res.status(400).json({ success: false, message: resolved.error });
    }
    const data = await loadInventoryReport(pool, {
      resolved,
      branchScoped: scope.branchScoped,
      bid: scope.bid,
    });
    const byBranch = scope.mode === 'all' ? await loadInventoryByBranch(pool, { resolved }) : undefined;
    return res.status(200).json({
      success: true,
      data: { ...data, scope: describeReportScope(scope), ...(byBranch ? { byBranch } : {}) },
    });
  } catch (err) {
    console.error('[Reports] GET /inventory error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch inventory data.' });
  }
});

// GET /api/reports/inventory/movement
// Product movement per product AND branch, server-paged (fixed page size).
// Branch roles are pinned to their own branch. OM / Super Admin: all branches, or one via
// ?movement_branch_id= (the table's Branch filter) or ?branch_id= (the page's branch selector).
router.get('/inventory/movement', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const scope = await resolveReportBranchScope(pool, user, req.query.branch_id);
    if (!scope.ok) return res.status(scope.status).json({ success: false, message: scope.message });
    const resolved = resolveReportsRange(req.query);
    if (resolved.error) {
      return res.status(400).json({ success: false, message: resolved.error });
    }
    let page = 1;
    if (req.query.page !== undefined) {
      if (!/^\d{1,6}$/.test(String(req.query.page)) || Number(req.query.page) < 1) {
        return res.status(400).json({ success: false, message: 'page must be a positive whole number.' });
      }
      page = Number(req.query.page);
    }
    let branchId = scope.branchScoped && scope.bid != null ? scope.bid : null;
    if (scope.mode === 'all' && req.query.movement_branch_id !== undefined && req.query.movement_branch_id !== '') {
      const filter = await resolveReportBranchScope(pool, user, req.query.movement_branch_id);
      if (!filter.ok) return res.status(filter.status).json({ success: false, message: filter.message });
      branchId = filter.branchScoped && filter.bid != null ? filter.bid : null;
    }
    const data = await loadInventoryMovementPage(pool, { resolved, branchId, page });
    return res.status(200).json({
      success: true,
      data: {
        ...data,
        asOf: resolved.end,
        rangeNote: 'Units sold follow the date range. On hand and status are as of today.',
        scope: describeReportScope(scope),
        filterBranchId: scope.mode === 'all' && branchId != null ? branchId : null,
      },
    });
  } catch (err) {
    console.error('[Reports] GET /inventory/movement error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch product movement.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /api/reports/delinquency
// Returns delinquency trend data for the branch
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
router.get('/delinquency', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const scope = await resolveReportBranchScope(pool, user, req.query.branch_id);
    if (!scope.ok) return res.status(scope.status).json({ success: false, message: scope.message });
    const resolved = resolveReportsRange(req.query);
    if (resolved.error) {
      return res.status(400).json({ success: false, message: resolved.error });
    }
    // Optional server-side paging of the overdue accounts list (fixed page size). Without ?page the full
    // list is returned exactly as before, which is what the Branch Manager page expects.
    let page = null;
    if (req.query.page !== undefined) {
      if (!/^\d{1,6}$/.test(String(req.query.page)) || Number(req.query.page) < 1) {
        return res.status(400).json({ success: false, message: 'page must be a positive whole number.' });
      }
      page = Number(req.query.page);
    }
    // Optional sort of the overdue accounts list (applies before paging and to the full list alike).
    const sort = req.query.sort === undefined ? null : String(req.query.sort);
    if (sort != null && !Object.hasOwn(DELINQUENCY_SORT_KEYS, sort)) {
      return res.status(400).json({ success: false, message: 'Unknown sort column.' });
    }
    const dir = req.query.dir === undefined ? 'desc' : String(req.query.dir);
    if (dir !== 'asc' && dir !== 'desc') {
      return res.status(400).json({ success: false, message: 'dir must be asc or desc.' });
    }
    const agingRaw = req.query.aging === undefined ? 'all' : String(req.query.aging).trim().toLowerCase();
    const agingAllowed = new Set(['all', 'long', 'severe', '1-30', '31-60', '61-90', '90+']);
    if (!agingAllowed.has(agingRaw)) {
      return res.status(400).json({ success: false, message: 'Unknown aging filter.' });
    }
    const collectorId = req.query.collector_id != null && String(req.query.collector_id).trim() !== ''
      ? String(req.query.collector_id).trim()
      : null;
    const salesAgentId = req.query.sales_agent_id != null && String(req.query.sales_agent_id).trim() !== ''
      ? String(req.query.sales_agent_id).trim()
      : null;
    const reasonCode = req.query.reason_code != null && String(req.query.reason_code).trim() !== ''
      ? String(req.query.reason_code).trim()
      : null;
    const data = await loadDelinquencyReport(pool, {
      resolved,
      branchScoped: scope.branchScoped,
      bid: scope.bid,
    });
    // Aging filter applies only to the overdue accounts list (KPIs / by-branch stay full-scope).
    let listAccounts = filterDelinquencyAccounts(data.accounts, agingRaw);
    const accountFilterOptions = buildDelinquencyFilterOptions(listAccounts);
    listAccounts = filterDelinquencyAccountsByStaff(listAccounts, {
      collectorId,
      salesAgentId,
      reasonCode,
    });
    if (sort != null) listAccounts = sortDelinquencyAccounts(listAccounts, sort, dir);
    else if (agingRaw !== 'all' || collectorId || salesAgentId || reasonCode) {
      // Keep default days-desc order after filtering.
      listAccounts = sortDelinquencyAccounts(listAccounts, 'days', 'desc');
    }
    // KPI strip: overdue exposure as of TODAY, same loader and scope as the BM dashboard's "Overdue exposure"
    // card. Aging, trend, by-branch rows and the accounts list stay as of the range end.
    const todayReport = await loadDelinquencyReport(pool, {
      resolved: delinquencyAsOfToday(resolved),
      branchScoped: scope.branchScoped,
      bid: scope.bid,
    });
    const pointInTime = {
      asOf: todayReport.asOf,
      overdueAmount: todayReport.summary?.overdueAmount ?? 0,
      overdueAccounts: todayReport.summary?.overdueAccounts ?? 0,
      parPct: todayReport.summary?.parPct ?? 0,
      portfolio: todayReport.summary?.portfolio ?? 0,
    };
    const byBranch = scope.mode === 'all'
      ? await loadDelinquencyByBranch(pool, { resolved, org: data.summary })
      : undefined;
    // Credit analysis uses the full overdue list (before aging / staff filters and paging).
    const creditAnalysis = await buildCreditAnalysis(pool, {
      accounts: data.accounts,
      branchId: scope.branchScoped ? scope.bid : null,
    });
    let pagedAccounts = listAccounts;
    let accountsPagination;
    if (page != null) {
      const total = listAccounts.length;
      const totalPages = Math.max(1, Math.ceil(total / DELINQUENCY_PAGE_SIZE));
      const current = Math.min(page, totalPages);
      pagedAccounts = listAccounts.slice((current - 1) * DELINQUENCY_PAGE_SIZE, current * DELINQUENCY_PAGE_SIZE);
      accountsPagination = {
        page: current,
        pageSize: DELINQUENCY_PAGE_SIZE,
        total,
        totalPages,
        aging: agingRaw,
      };
    }
    return res.status(200).json({
      success: true,
      data: {
        ...data,
        accounts: pagedAccounts,
        ...(accountsPagination ? { accountsPagination } : {}),
        accountFilterOptions,
        staffFilters: {
          collectorId,
          salesAgentId,
          reasonCode,
        },
        pointInTime,
        creditAnalysis,
        scope: describeReportScope(scope),
        ...(byBranch ? { byBranch } : {}),
      },
    });
  } catch (err) {
    console.error('[Reports] GET /delinquency error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch delinquency data.' });
  }
});

// POST /api/reports/export-audit
// One audit_logs row per export from the Reports & Analytics page (who, branches, tab, range, format, rows).
// Metadata only. Branches are resolved here with the same scope rules as the report endpoints.
router.post('/export-audit', requireAuth, async (req, res) => {
  try {
    const result = await recordReportExport(req.app.locals.pool, req);
    if (!result.ok) return res.status(result.status).json({ success: false, message: result.message });
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('[Reports] POST /export-audit error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to record the export.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /api/reports/compliance
// Returns weekly compliance trend per collector for the branch
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
router.get('/compliance', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { isBranchScoped, bid } = branchScope(user, req.query.branch_id);

    const collectorsResult = await pool.query(
      `SELECT u.id, u.first_name || ' ' || u.last_name AS name
       FROM users u
       JOIN roles r ON u.role_id = r.role_id
       WHERE r.slug = 'collector' AND u.status = 'Active'
         ${isBranchScoped ? 'AND u.branch_id = $1' : ''}
       ORDER BY u.first_name`,
      isBranchScoped ? [bid] : []
    );

    const compliance = [];
    const weekLabels = [];
    const today = toManilaDateString();

    for (let i = 3; i >= 0; i--) {
      const weekEndDate = new Date(`${today}T12:00:00+08:00`);
      weekEndDate.setDate(weekEndDate.getDate() - (i * 7));
      const weekStartDate = new Date(weekEndDate);
      weekStartDate.setDate(weekStartDate.getDate() - 6);
      const weekStart = toManilaDateString(weekStartDate);
      const weekEnd = toManilaDateString(weekEndDate);
      weekLabels.push(weekEnd);

      for (const collector of collectorsResult.rows) {
        let entry = compliance.find((c) => c.name === collector.name);
        if (!entry) {
          entry = { name: collector.name, data: [] };
          compliance.push(entry);
        }

        const result = await pool.query(
          `SELECT
             COUNT(*) FILTER (WHERE status IN ('Pending', 'Completed')) AS assigned,
             COUNT(*) FILTER (WHERE status = 'Completed') AS completed
           FROM field_visits
           WHERE user_id = $1
             AND visit_type = 'Collection'
             AND scheduled_date >= $2::date
             AND scheduled_date <= $3::date`,
          [collector.id, weekStart, weekEnd]
        );

        const row = result.rows[0];
        const assigned = Number(row.assigned) || 0;
        const completed = Number(row.completed) || 0;
        const rate = assigned > 0 ? Math.round((completed / assigned) * 100) : null;
        entry.data.push({ week: weekEnd, weekStart, weekEnd, rate, assigned, completed });
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        compliance,
        weeks: weekLabels,
        metric: 'visit_completion',
        metricLabel: 'Visit Completion Rate',
      },
    });
  } catch (err) {
    console.error('[Reports] GET /compliance error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch compliance data.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /api/reports/kpi
// Returns overall KPI summary for the branch
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
router.get('/kpi', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { isBranchScoped, bid } = branchScope(user, req.query.branch_id);
    const resolved = resolveReportsRange(req.query);
    if (resolved.error) {
      return res.status(400).json({ success: false, message: resolved.error });
    }

    const branchOnly = isBranchScoped ? [bid] : [];
    const rangeBranchParams = isBranchScoped ? [resolved.start, resolved.end, bid] : [resolved.start, resolved.end];

    const [
      staffResult,
      customerResult,
      inventoryResult,
      collectionResult,
      salesResult,
    ] = await Promise.all([
      pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE r.slug = 'collector') AS active_collectors,
           COUNT(*) FILTER (WHERE r.slug = 'sales_staff') AS active_sales_agents
         FROM users u
         JOIN roles r ON u.role_id = r.role_id
         WHERE u.status = 'Active'
           ${isBranchScoped ? 'AND u.branch_id = $1' : ''}`,
        branchOnly
      ),
      pool.query(
        `SELECT
           COUNT(*) AS total_customers,
           COUNT(*) FILTER (WHERE c.status = 'Active') AS active_customers,
           COALESCE(SUM(ca.outstanding_balance), 0) AS total_outstanding,
           COUNT(*) FILTER (WHERE ${OVERDUE_CUSTOMER}) AS overdue_count
         FROM customers c
         LEFT JOIN customer_activity ca ON c.customer_id = ca.customer_id
         ${isBranchScoped ? 'WHERE c.branch_id = $1' : ''}`,
        branchOnly
      ),
      pool.query(
        `SELECT
           COUNT(*) AS product_count,
           COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL}) = 'Out of Stock') AS stockout_count,
           COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL}) = 'Low Stock') AS low_stock_count,
           COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL}) = 'Critical Stock') AS critical_count,
           COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL}) = 'Sufficient') AS sufficient_count
         FROM branch_inventory
         ${isBranchScoped ? 'WHERE branch_id = $1' : ''}`,
        branchOnly
      ),
      pool.query(
        `SELECT
           COUNT(*) AS total_collections,
           COALESCE(SUM(amount), 0) AS total_amount_collected
         FROM collection_payment
         WHERE payment_date >= $1::date
           AND payment_date <= $2::date
           AND status = 'Completed'
           ${isBranchScoped ? 'AND branch_id = $3' : ''}`,
        rangeBranchParams
      ),
      pool.query(
        `SELECT
           COUNT(*) AS total_invoices,
           COALESCE(SUM(total_amount), 0) AS total_sales_amount
         FROM sales_invoices
         WHERE invoices_date >= $1::date
           AND invoices_date <= $2::date
           AND ${COUNTED_INVOICE_STATUS}
           ${isBranchScoped ? 'AND branch_id = $3' : ''}`,
        rangeBranchParams
      ),
    ]);

    const staff = staffResult.rows[0];
    const customers = customerResult.rows[0];
    const inventory = inventoryResult.rows[0];
    const collections = collectionResult.rows[0];
    const sales = salesResult.rows[0];

    const targets = await tryReadPerformanceTargets(pool);
    const credit = await readCreditExposure(pool, isBranchScoped ? bid : null);
    const collectionRate = Number.isFinite(Number(targets.collectionDaily))
      ? rateAgainstDailyTarget(
        collections.total_amount_collected,
        targets.collectionDaily,
        resolved.dayCount,
      )
      : null;
    const salesEfficiency = Number.isFinite(Number(targets.salesDaily))
      ? rateAgainstDailyTarget(
        sales.total_sales_amount,
        targets.salesDaily,
        resolved.dayCount,
      )
      : null;
    const alerts = stockAlertsCount({
      low: inventory.low_stock_count,
      critical: inventory.critical_count,
      outOfStock: inventory.stockout_count,
    });

    return res.status(200).json({
      success: true,
      data: {
        // Opaque composite removed — expose clear indicators instead.
        activeCollectors: Number(staff.active_collectors) || 0,
        activeSalesAgents: Number(staff.active_sales_agents) || 0,
        totalCustomers: Number(customers.total_customers) || 0,
        activeCustomers: Number(customers.active_customers) || 0,
        overdueCount: Number(customers.overdue_count) || 0,
        totalOutstanding: Number(customers.total_outstanding) || 0,
        stockAlertsCount: alerts,
        totalCollectionsWeek: Number(collections.total_collections) || 0,
        totalCollectionsAmount: Number(collections.total_amount_collected) || 0,
        totalSalesWeek: Number(sales.total_invoices) || 0,
        totalSalesAmount: Number(sales.total_sales_amount) || 0,
        collectionRate,
        salesEfficiency,
        inventoryHealth: inventoryHealthPercent(
          inventory.sufficient_count,
          inventory.product_count
        ),
        totalCreditLimit: credit.totalCreditLimit,
        creditUsed: credit.creditUsed,
        creditRemaining: credit.creditRemaining,
        periodDays: resolved.dayCount,
        periodLabel: resolved.rangeLabel,
        dateFrom: resolved.start,
        dateTo: resolved.end,
        displayRange: resolved.displayRange,
      },
    });
  } catch (err) {
    console.error('[Reports] GET /kpi error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch KPI data.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /api/reports/executive
// Executive Dashboard â€” all descriptive analytics metrics in one request.
// Equations 5, 6, 7, 8, 9 from Section 2.3.3.2. Table 14 branch comparison.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// ──────────────────────────────────────────────────────────────────────────────
// GET /api/reports/executive
// Executive Dashboard — all descriptive analytics metrics in one request.
// Equations 5, 6, 7, 8, 9 from Section 2.3.3.2. Table 14 branch comparison.
//
// Root-cause fixes applied:
//   1. Timezone: uses NOW() AT TIME ZONE 'Asia/Manila' so month boundary is
//      correct for Philippine Standard Time (UTC+8).
//   2. Cartesian product: branch_summary uses correlated subqueries instead of
//      multi-table LEFT JOINs, eliminating row-multiplication on SUM/COUNT.
// ──────────────────────────────────────────────────────────────────────────────
router.get('/executive', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const dateWindow = resolveAnalyticsWindow(req.query);
    if (req.query.branch_id !== undefined && req.query.branch_id !== '') {
      const parsedBranch = Number(req.query.branch_id);
      if (!Number.isInteger(parsedBranch) || parsedBranch <= 0) {
        return res.status(400).json({ success: false, message: 'Choose a valid branch.' });
      }
    }
    const { bid } = branchScope(user, req.query.branch_id);

    const branchParam = Number.isFinite(bid) ? [bid] : [];
    const branchWhere = Number.isFinite(bid) ? 'AND branch_id = $1' : '';
    const custBranchWhere = Number.isFinite(bid) ? 'AND c.branch_id = $1' : '';
    const userBranchWhere = Number.isFinite(bid) ? 'AND u.branch_id = $1' : '';
    const inventoryBranchWhere = Number.isFinite(bid) ? 'AND bi.branch_id = $1' : '';
    const selectedBranch = Number.isFinite(bid) ? 'AND b.id = $1' : '';
    const periodStart = `'${dateWindow.startDate}'::date`;
    const periodEnd = `'${dateWindow.endDate}'::date`;
    const compareStart = `'${dateWindow.compareStartDate}'::date`;
    const compareEnd = `'${dateWindow.compareEndDate}'::date`;

    const [
      collectionsCurrentResult,
      collectionsPreviousResult,
      salesCurrentResult,
      salesPreviousResult,
      outstandingResult,
      customerResult,
      staffResult,
      visitResult,
      collectionTrendResult,
      salesTrendResult,
      branchSummaryResult,
      inventoryBranchResult,
      branchListResult,
    ] = await Promise.all([

      // Equation 5 — TC = SUM(Ci), current month
      pool.query(
        `SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS count
         FROM collection_payment
         WHERE payment_date >= ${periodStart}
           AND payment_date <= ${periodEnd}
           ${branchWhere}`,
        branchParam
      ),

      // TC previous month
      pool.query(
        `SELECT COALESCE(SUM(amount), 0) AS total
         FROM collection_payment
         WHERE payment_date >= ${compareStart}
           AND payment_date <= ${compareEnd}
           ${branchWhere}`,
        branchParam
      ),

      // Equation 6 — TS = SUM(Si), current month
      pool.query(
        `SELECT COALESCE(SUM(total_amount), 0) AS total, COUNT(*) AS count
         FROM sales_invoices
         WHERE invoices_date >= ${periodStart}
           AND invoices_date <= ${periodEnd}
           AND ${COUNTED_INVOICE_STATUS}
           ${branchWhere}`,
        branchParam
      ),

      // TS previous month
      pool.query(
        `SELECT COALESCE(SUM(total_amount), 0) AS total
         FROM sales_invoices
         WHERE invoices_date >= ${compareStart}
           AND invoices_date <= ${compareEnd}
           AND ${COUNTED_INVOICE_STATUS}
           ${branchWhere}`,
        branchParam
      ),

      // Equation 9 — TOB = SUM(OBi) — from customer_activity directly
      pool.query(
        `SELECT COALESCE(SUM(ca.outstanding_balance), 0) AS total,
                COUNT(*) FILTER (WHERE ${OVERDUE_CUSTOMER}) AS overdue_count,
                COUNT(*) AS total_customers
         FROM customer_activity ca
         JOIN customers c ON c.customer_id = ca.customer_id
         WHERE 1=1 ${custBranchWhere}`,
        branchParam
      ),

      // Customer counts — current snapshot, branch scope only
      pool.query(
        `SELECT COUNT(*) AS total,
                COUNT(*) FILTER (WHERE status = 'Active') AS active
         FROM customers
         WHERE 1=1 ${custBranchWhere.replace('c.branch_id', 'branch_id')}`,
        branchParam
      ),

      // Staff counts — current snapshot
      pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE r.slug = 'collector')   AS collectors,
           COUNT(*) FILTER (WHERE r.slug = 'sales_staff') AS sales_agents
         FROM users u
         JOIN roles r ON u.role_id = r.role_id
         WHERE u.status = 'Active'
           ${userBranchWhere}`,
        branchParam
      ),

      // Route compliance follows the selected dates
      pool.query(
        `SELECT
           COUNT(*) AS total_visits,
           COUNT(*) FILTER (WHERE fv.status = 'Completed') AS completed_visits,
           COUNT(*) FILTER (WHERE fv.visit_type = 'Sales' AND fv.status = 'Completed') AS sales_completed,
           COUNT(*) FILTER (WHERE fv.visit_type = 'Sales') AS sales_total
         FROM field_visits fv
         JOIN users u ON u.id = fv.user_id
         WHERE fv.scheduled_date >= ${periodStart}
           AND fv.scheduled_date <= ${periodEnd}
           ${userBranchWhere}`,
        branchParam
      ),

      pool.query(
        `SELECT payment_date::text AS day,
                COALESCE(SUM(amount), 0) AS amount
         FROM collection_payment
         WHERE payment_date >= ${periodStart}
           AND payment_date <= ${periodEnd}
           ${branchWhere}
         GROUP BY payment_date
         ORDER BY payment_date`,
        branchParam
      ),

      pool.query(
        `SELECT invoices_date::text AS day,
                COALESCE(SUM(total_amount), 0) AS amount,
                COUNT(*) AS invoices
         FROM sales_invoices
         WHERE invoices_date >= ${periodStart}
           AND invoices_date <= ${periodEnd}
           AND ${COUNTED_INVOICE_STATUS}
           ${branchWhere}
         GROUP BY invoices_date
         ORDER BY invoices_date`,
        branchParam
      ),

      pool.query(
        `SELECT
           b.id,
           b.name AS branch_name,
           (SELECT COALESCE(SUM(cp.amount), 0)
            FROM collection_payment cp
            WHERE cp.branch_id = b.id
              AND cp.payment_date >= ${periodStart}
              AND cp.payment_date <= ${periodEnd}
           ) AS total_collections,
           (SELECT COALESCE(SUM(si.total_amount), 0)
            FROM sales_invoices si
            WHERE si.branch_id = b.id
              AND si.invoices_date >= ${periodStart}
              AND si.invoices_date <= ${periodEnd}
              AND ${COUNTED_INVOICE_STATUS_SI}
           ) AS total_sales,
           (SELECT COALESCE(SUM(ca.outstanding_balance), 0)
            FROM customers c2
            JOIN customer_activity ca ON ca.customer_id = c2.customer_id
            WHERE c2.branch_id = b.id
           ) AS total_outstanding,
           (SELECT COUNT(*) FROM customers c3 WHERE c3.branch_id = b.id) AS customer_count,
           (SELECT COUNT(*) FROM customers c4 WHERE c4.branch_id = b.id AND c4.status = 'Active') AS active_customers
         FROM branches b
         WHERE b.status = 'Active' ${selectedBranch}
         ORDER BY b.name`,
        branchParam
      ),

      pool.query(
        `SELECT b.name AS branch_name, b.id AS branch_id,
                COUNT(*) AS product_count,
                COALESCE(SUM(bi.available_stock), 0) AS total_available,
                COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL_BI}) = 'Out of Stock') AS out_of_stock,
                COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL_BI}) = 'Low Stock') AS low_stock,
                COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL_BI}) = 'Critical Stock') AS critical_stock,
                COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL_BI}) = 'Sufficient') AS sufficient
         FROM branch_inventory bi
         JOIN branches b ON b.id = bi.branch_id
         WHERE 1=1 ${inventoryBranchWhere}
         GROUP BY b.id, b.name
         ORDER BY b.name`,
        branchParam
      ),

      pool.query(
        `SELECT id AS branch_id, name AS branch_name
         FROM branches
         WHERE status = 'Active'
         ORDER BY name`
      ),
    ]);

    // Scalar calculations
    const Tc     = Number(collectionsCurrentResult.rows[0].total);
    const TcPrev = Number(collectionsPreviousResult.rows[0].total);
    const Ts     = Number(salesCurrentResult.rows[0].total);
    const TsPrev = Number(salesPreviousResult.rows[0].total);
    const Tob    = Number(outstandingResult.rows[0].total);

    const salesGrowthRate = TsPrev > 0
      ? Math.round(((Ts - TsPrev) / TsPrev) * 100 * 10) / 10 : null;
    const collectionGrowthRate = TcPrev > 0
      ? Math.round(((Tc - TcPrev) / TcPrev) * 100 * 10) / 10 : null;

    const totalVisits     = Number(visitResult.rows[0].total_visits)     || 0;
    const completedVisits = Number(visitResult.rows[0].completed_visits)  || 0;
    const salesTotal      = Number(visitResult.rows[0].sales_total)       || 0;
    const salesCompleted  = Number(visitResult.rows[0].sales_completed)   || 0;
    const routeCompliance      = totalVisits > 0 ? Math.round((completedVisits / totalVisits) * 100) : 0;
    const salesVisitCompletion = salesTotal  > 0 ? Math.round((salesCompleted  / salesTotal)  * 100) : 0;

    const targets = await tryReadPerformanceTargets(pool);
    const credit = await readCreditExposure(pool, Number.isFinite(bid) ? bid : null);
    const collectionTrend = buildDateSeries(
      dateWindow.startDate,
      dateWindow.endDate,
      collectionTrendResult.rows,
      'amount',
      Number.isFinite(Number(targets.collectionDaily)) && Number(targets.collectionDaily) > 0
        ? targets.collectionDaily
        : null,
    );
    const salesTrend = buildDateSeries(
      dateWindow.startDate,
      dateWindow.endDate,
      salesTrendResult.rows,
      'amount',
      Number.isFinite(Number(targets.salesDaily)) && Number(targets.salesDaily) > 0
        ? targets.salesDaily
        : null,
    );

    const invBranches     = inventoryBranchResult.rows;
    const totalProducts   = invBranches.reduce((s, b) => s + Number(b.product_count), 0);
    const totalSufficient = invBranches.reduce((s, b) => s + Number(b.sufficient), 0);
    const inventoryHealth = inventoryHealthPercent(totalSufficient, totalProducts);
    const stockAlerts     = invBranches.reduce(
      (s, b) => s + stockAlertsCount({
        low: b.low_stock,
        critical: b.critical_stock,
        outOfStock: b.out_of_stock,
      }),
      0
    );

    return res.status(200).json({
      success: true,
      data: {
        totalCollections:        Tc,
        totalCollectionsCount:   Number(collectionsCurrentResult.rows[0].count),
        totalCollectionsPrevious: TcPrev,
        collectionGrowthRate,
        totalSales:              Ts,
        totalSalesCount:         Number(salesCurrentResult.rows[0].count),
        totalSalesPrevious:      TsPrev,
        salesGrowthRate,
        totalOutstandingBalance: Tob,
        totalCreditLimit: credit.totalCreditLimit,
        creditUsed: credit.creditUsed,
        creditRemaining: credit.creditRemaining,
        overdueCount:            Number(outstandingResult.rows[0].overdue_count),
        totalCustomersWithActivity: Number(outstandingResult.rows[0].total_customers),
        totalCustomers:  Number(customerResult.rows[0].total),
        activeCustomers: Number(customerResult.rows[0].active),
        activeCollectors:      Number(staffResult.rows[0].collectors),
        activeSalesAgents:     Number(staffResult.rows[0].sales_agents),
        routeCompliance,
        salesVisitCompletion,
        inventoryHealth,
        stockAlerts,
        inventoryByBranch: invBranches.map((b) => ({
          branchId:       Number(b.branch_id),
          branchName:     b.branch_name,
          totalAvailable: Number(b.total_available),
          productCount:   Number(b.product_count),
          outOfStock:     Number(b.out_of_stock),
          lowStock:       Number(b.low_stock),
        })),
        collectionTrend,
        salesTrend,
        targets,
        branchSummary: branchSummaryResult.rows.map((b) => ({
          branchId:         Number(b.id),
          branchName:       b.branch_name,
          totalCollections: Number(b.total_collections),
          totalSales:       Number(b.total_sales),
          totalOutstanding: Number(b.total_outstanding),
          customerCount:    Number(b.customer_count),
          activeCustomers:  Number(b.active_customers),
        })),
        branches: branchListResult.rows.map((branch) => ({
          branchId: Number(branch.branch_id),
          branchName: branch.branch_name,
        })),
        filters: dateWindow,
        period: dateWindow.label,
        generatedAt: new Date().toISOString(),
      },
    });
  } catch (err) {
    console.error('[Reports] GET /executive error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch executive dashboard data.' });
  }
});
// ──────────────────────────────────────────────────────────────────────────────
router.get('/invoices', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const scope = await resolveReportBranchScope(pool, user, req.query.branch_id);
    if (!scope.ok) return res.status(scope.status).json({ success: false, message: scope.message });
    const { branchScoped: isBranchScoped, bid } = scope;
    const {
      status,
      page = 1,
      limit = 50,
      search,
      sales_agent_id: salesAgentId,
      day,
    } = req.query;

    const conditions = [];
    const params = [];
    let pIdx = 1;

    // Branch scope: customers.branch_id (same rule as Sales / Inventory movement).
    if (isBranchScoped) {
      conditions.push(`c.branch_id = $${pIdx++}`);
      params.push(bid);
    }
    if (status && status !== 'All' && String(status).toLowerCase() !== 'all') {
      conditions.push(`si.status = $${pIdx++}`);
      params.push(status);
    }

    const resolved = resolveReportsRange(req.query);
    if (!resolved.error) {
      // Optional day filter (chart click) overrides range for invoices_date equality.
      if (day && /^\d{4}-\d{2}-\d{2}$/.test(String(day).slice(0, 10))) {
        conditions.push(`si.invoices_date = $${pIdx++}::date`);
        params.push(String(day).slice(0, 10));
      } else if (req.query.from || req.query.to || req.query.preset) {
        conditions.push(`si.invoices_date >= $${pIdx++}::date`);
        params.push(resolved.start);
        conditions.push(`si.invoices_date <= $${pIdx++}::date`);
        params.push(resolved.end);
      }
    } else if (req.query.from || req.query.to || req.query.preset) {
      return res.status(400).json({ success: false, message: resolved.error });
    }

    if (salesAgentId != null && String(salesAgentId).trim() !== '') {
      const agentId = Number(salesAgentId);
      if (Number.isFinite(agentId)) {
        conditions.push(`si.sales_agent_id = $${pIdx++}`);
        params.push(agentId);
      }
    }

    const q = String(search || '').trim();
    if (q) {
      conditions.push(`(
        si.invoice_number ILIKE $${pIdx}
        OR COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '') ILIKE $${pIdx}
        OR COALESCE(agent.first_name, '') || ' ' || COALESCE(agent.last_name, '') ILIKE $${pIdx}
      )`);
      params.push(`%${q}%`);
      pIdx += 1;
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.min(200, Math.max(1, Number(limit) || 50));
    const offset = (pageNum - 1) * limitNum;

    const result = await pool.query(
      `SELECT
         si.sales_invoices_id,
         si.invoice_number,
         si.total_amount,
         si.status,
         si.invoices_date,
         si.due_date,
         si.notes,
         si.created_at,
         si.updated_at,
         si.customer_id,
         si.sales_agent_id,
         si.branch_id,
         si.payment_method_id,
         si.pay_type,
         c.first_name || ' ' || c.last_name AS customer_name,
         TRIM(COALESCE(agent.first_name, '') || ' ' || COALESCE(agent.last_name, '')) AS sales_agent_name,
         b.name                               AS branch_name,
         pm.method_name                       AS payment_method
       FROM sales_invoices si
       JOIN customers c ON c.customer_id = si.customer_id
       LEFT JOIN users agent ON agent.id = si.sales_agent_id
       LEFT JOIN branches b ON b.id = c.branch_id
       LEFT JOIN payment_methods pm ON pm.payment_method_id = si.payment_method_id
       ${where}
       ORDER BY si.invoices_date DESC, si.sales_invoices_id DESC
       LIMIT $${pIdx++} OFFSET $${pIdx++}`,
      [...params, limitNum, offset]
    );

    const countResult = await pool.query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE si.status = 'Confirmed')::int AS confirmed,
         COUNT(*) FILTER (WHERE si.status = 'Pending Review')::int AS pending_review,
         COALESCE(SUM(si.total_amount), 0)::float AS total_value
       FROM sales_invoices si
       JOIN customers c ON c.customer_id = si.customer_id
       LEFT JOIN users agent ON agent.id = si.sales_agent_id
       ${where}`,
      params
    );
    const totals = countResult.rows[0] || {};
    const total = Number(totals.total) || 0;

    return res.status(200).json({
      success: true,
      data: result.rows,
      summary: {
        total,
        confirmed: Number(totals.confirmed) || 0,
        pendingReview: Number(totals.pending_review) || 0,
        totalValue: Number(totals.total_value) || 0,
      },
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.max(1, Math.ceil(total / limitNum)),
      },
    });
  } catch (err) {
    console.error('[Reports] GET /invoices error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch invoices.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/reports/performance-history
// Historical branch performance from performance_summary table.
// Returns total_sales, total_collections, inventory_accuracy grouped by branch
// and date — used for the Executive Dashboard historical trend chart.
// ──────────────────────────────────────────────────────────────────────────────
router.get('/performance-history', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { isBranchScoped, bid } = branchScope(user, req.query.branch_id);
    const dateWindow = resolveAnalyticsWindow(req.query);

    const conditions = [];
    const params = [];
    let pIdx = 1;

    if (isBranchScoped) {
      conditions.push(`ps.branch_id = $${pIdx++}`);
      params.push(bid);
    } else if (Number.isFinite(bid)) {
      conditions.push(`ps.branch_id = $${pIdx++}`);
      params.push(bid);
    }

    if (req.query.start_date || req.query.startDate || req.query.end_date || req.query.endDate || req.query.preset || req.query.range) {
      conditions.push(`ps.generated_at::date BETWEEN $${pIdx++} AND $${pIdx++}`);
      params.push(dateWindow.startDate, dateWindow.endDate);
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const result = await pool.query(
      `SELECT
         ps.branch_id,
         b.name AS branch_name,
         TO_CHAR(ps.generated_at, 'Mon DD') AS period,
         ps.generated_at,
         ps.total_sales,
         ps.total_collections,
         ps.inventory_accuracy
       FROM performance_summary ps
       JOIN branches b ON b.id = ps.branch_id
       ${whereClause}
       ORDER BY ps.generated_at DESC
       LIMIT 30`,
      params
    );

    const branches = [...new Set(result.rows.map((row) => row.branch_name))];
    const periods = [...new Set(result.rows.map((row) => row.period))].reverse();

    const byBranch = branches.map((branchName) => {
      const rows = result.rows.filter((row) => row.branch_name === branchName).reverse();
      return {
        branchName,
        data: rows.map((row) => ({
          period: row.period,
          totalSales: Number(row.total_sales),
          totalCollections: Number(row.total_collections),
          inventoryAccuracy: Number(row.inventory_accuracy),
        })),
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        periods,
        byBranch,
        raw: result.rows,
      },
    });
  } catch (err) {
    console.error('[Reports] GET /performance-history error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch performance history.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/reports/operating-manager
// Filtered descriptive analytics payload for the Operations Manager dashboard.
// ──────────────────────────────────────────────────────────────────────────────
router.get('/operating-manager', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const dateWindow = resolveAnalyticsWindow(req.query);

    const { bid: branchId } = branchScope(user, req.query.branch_id);

    if (Number.isNaN(branchId)) {
      return res.status(400).json({ success: false, message: 'branch_id must be numeric.' });
    }

    const startDate = requireIsoDate(dateWindow.startDate, 'startDate');
    const endDate = requireIsoDate(dateWindow.endDate, 'endDate');
    const compareStartDate = requireIsoDate(dateWindow.compareStartDate, 'compareStartDate');
    const compareEndDate = requireIsoDate(dateWindow.compareEndDate, 'compareEndDate');
    const branchScopeLabel = Number.isFinite(branchId) ? 'Selected Branch' : 'All Branches';

    const currentRange = [startDate, endDate];
    const previousRange = [compareStartDate, compareEndDate];
    const branchOn = (column, startIndex = 3) => optionalBranchClause(column, branchId, startIndex);

    const paymentCurrent = branchOn('branch_id');
    const paymentPrevious = branchOn('branch_id');
    const invoiceCurrent = branchOn('branch_id');
    const invoicePrevious = branchOn('branch_id');
    const customerBranch = branchOn('c.branch_id', 1);
    const userBranch = branchOn('u.branch_id', 1);
    const inventoryBranch = branchOn('bi.branch_id', 1);
    const visitUserBranch = branchOn('u.branch_id', 3);
    const branchIdClause = branchOn('b.id', 3);
    const visitCustomerBranch = branchOn('c.branch_id', 3);
    const productBranch = branchOn('si.branch_id');

    const [
      collectionCurrentResult,
      collectionPreviousResult,
      salesCurrentResult,
      salesPreviousResult,
      outstandingResult,
      customerResult,
      staffResult,
      visitResult,
      collectionTrendResult,
      collectionPreviousTrendResult,
      salesTrendResult,
      salesPreviousTrendResult,
      branchSummaryResult,
      inventorySummaryResult,
      topCustomersResult,
      topProductsResult,
      topCategoriesResult,
      visitExceptionResult,
      lowStockResult,
      overdueAgingResult,
    ] = await Promise.all([
      pool.query(
        `SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS count FROM collection_payment WHERE status = 'Completed' AND payment_date >= $1::date AND payment_date <= $2::date${paymentCurrent.sql}`,
        [...currentRange, ...paymentCurrent.params],
      ),
      pool.query(
        `SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS count FROM collection_payment WHERE status = 'Completed' AND payment_date >= $1::date AND payment_date <= $2::date${paymentPrevious.sql}`,
        [...previousRange, ...paymentPrevious.params],
      ),
      // Confirmed-only — same definition as BM Sales KPI / loadSalesReport
      pool.query(
        `SELECT COALESCE(SUM(total_amount), 0) AS total, COUNT(*)::int AS count FROM sales_invoices WHERE invoices_date >= $1::date AND invoices_date <= $2::date AND status = 'Confirmed'${invoiceCurrent.sql}`,
        [...currentRange, ...invoiceCurrent.params],
      ),
      pool.query(
        `SELECT COALESCE(SUM(total_amount), 0) AS total, COUNT(*)::int AS count FROM sales_invoices WHERE invoices_date >= $1::date AND invoices_date <= $2::date AND status = 'Confirmed'${invoicePrevious.sql}`,
        [...previousRange, ...invoicePrevious.params],
      ),
      pool.query(
        `SELECT COALESCE(SUM(ca.outstanding_balance), 0) AS total, COUNT(*) FILTER (WHERE ${OVERDUE_CUSTOMER}) AS overdue_count, COUNT(*) AS customer_count FROM customer_activity ca JOIN customers c ON c.customer_id = ca.customer_id WHERE 1=1${customerBranch.sql}`,
        customerBranch.params,
      ),
      pool.query(
        `SELECT COUNT(*) AS total_customers, COUNT(*) FILTER (WHERE c.status = 'Active') AS active_customers, COUNT(*) FILTER (WHERE c.status = 'Inactive') AS inactive_customers FROM customers c WHERE 1=1${customerBranch.sql}`,
        customerBranch.params,
      ),
      pool.query(
        `SELECT COUNT(*) FILTER (WHERE r.slug = 'collector') AS active_collectors, COUNT(*) FILTER (WHERE r.slug = 'sales_staff') AS active_sales_agents, COUNT(*) FILTER (WHERE r.slug = 'branch_manager') AS branch_managers, COUNT(*) FILTER (WHERE r.slug = 'inventory_staff') AS inventory_staff FROM users u JOIN roles r ON r.role_id = u.role_id WHERE u.status = 'Active'${userBranch.sql}`,
        userBranch.params,
      ),
      pool.query(
        `SELECT COUNT(*) AS total_visits, COUNT(*) FILTER (WHERE fv.status = 'Completed') AS completed_visits, COUNT(*) FILTER (WHERE fv.visit_type = 'Collection') AS collection_visits, COUNT(*) FILTER (WHERE fv.visit_type = 'Sales') AS sales_visits, COUNT(*) FILTER (WHERE fv.visit_type = 'Collection' AND fv.status = 'Completed') AS completed_collection_visits, COUNT(*) FILTER (WHERE fv.visit_type = 'Sales' AND fv.status = 'Completed') AS completed_sales_visits FROM field_visits fv JOIN users u ON u.id = fv.user_id WHERE fv.scheduled_date >= $1::date AND fv.scheduled_date <= $2::date${visitUserBranch.sql}`,
        [...currentRange, ...visitUserBranch.params],
      ),
      pool.query(
        `SELECT TO_CHAR(payment_date, 'YYYY-MM-DD') AS day, COALESCE(SUM(amount), 0) AS amount FROM collection_payment WHERE status = 'Completed' AND payment_date >= $1::date AND payment_date <= $2::date${paymentCurrent.sql} GROUP BY TO_CHAR(payment_date, 'YYYY-MM-DD') ORDER BY day`,
        [...currentRange, ...paymentCurrent.params],
      ),
      pool.query(
        `SELECT TO_CHAR(payment_date, 'YYYY-MM-DD') AS day, COALESCE(SUM(amount), 0) AS amount FROM collection_payment WHERE status = 'Completed' AND payment_date >= $1::date AND payment_date <= $2::date${paymentPrevious.sql} GROUP BY TO_CHAR(payment_date, 'YYYY-MM-DD') ORDER BY day`,
        [...previousRange, ...paymentPrevious.params],
      ),
      pool.query(
        `SELECT TO_CHAR(invoices_date, 'YYYY-MM-DD') AS day, COALESCE(SUM(total_amount), 0) AS amount, COUNT(*) AS invoices FROM sales_invoices WHERE invoices_date >= $1::date AND invoices_date <= $2::date AND ${COUNTED_INVOICE_STATUS}${invoiceCurrent.sql} GROUP BY TO_CHAR(invoices_date, 'YYYY-MM-DD') ORDER BY day`,
        [...currentRange, ...invoiceCurrent.params],
      ),
      pool.query(
        `SELECT TO_CHAR(invoices_date, 'YYYY-MM-DD') AS day, COALESCE(SUM(total_amount), 0) AS amount, COUNT(*) AS invoices FROM sales_invoices WHERE invoices_date >= $1::date AND invoices_date <= $2::date AND ${COUNTED_INVOICE_STATUS}${invoicePrevious.sql} GROUP BY TO_CHAR(invoices_date, 'YYYY-MM-DD') ORDER BY day`,
        [...previousRange, ...invoicePrevious.params],
      ),
      pool.query(
        `SELECT b.id, b.name AS branch_name,
          COALESCE((SELECT SUM(cp.amount) FROM collection_payment cp WHERE cp.status = 'Completed' AND cp.branch_id = b.id AND cp.payment_date >= $1::date AND cp.payment_date <= $2::date), 0) AS total_collections,
          COALESCE((SELECT SUM(si.total_amount) FROM sales_invoices si WHERE si.branch_id = b.id AND si.invoices_date >= $1::date AND si.invoices_date <= $2::date AND si.status = 'Confirmed'), 0) AS total_sales,
          COALESCE((SELECT SUM(ca.outstanding_balance) FROM customers c2 JOIN customer_activity ca ON ca.customer_id = c2.customer_id WHERE c2.branch_id = b.id), 0) AS total_outstanding,
          (SELECT COUNT(*) FROM customers c3 WHERE c3.branch_id = b.id) AS customer_count,
          (SELECT COUNT(*) FROM customers c4 WHERE c4.branch_id = b.id AND c4.status = 'Active') AS active_customers,
          (SELECT COUNT(*) FROM branch_inventory bi WHERE bi.branch_id = b.id AND bi.available_stock <= bi.reorder_level) AS stock_alerts,
          (SELECT COUNT(*) FROM branch_inventory bi WHERE bi.branch_id = b.id AND bi.available_stock <= 0) AS stockouts,
          (SELECT COUNT(*) FROM field_visits fv JOIN users u ON u.id = fv.user_id WHERE u.branch_id = b.id AND fv.scheduled_date >= $1::date AND fv.scheduled_date <= $2::date) AS total_visits,
          (SELECT COUNT(*) FROM field_visits fv JOIN users u ON u.id = fv.user_id WHERE u.branch_id = b.id AND fv.status = 'Completed' AND fv.scheduled_date >= $1::date AND fv.scheduled_date <= $2::date) AS completed_visits
         FROM branches b WHERE b.status = 'Active'${branchIdClause.sql} ORDER BY b.name`,
        [...currentRange, ...branchIdClause.params],
      ),
      pool.query(
        `SELECT b.id AS branch_id, b.name AS branch_name, COUNT(*) AS product_count, COALESCE(SUM(bi.available_stock), 0) AS total_available, COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL_BI}) = 'Out of Stock') AS out_of_stock, COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL_BI}) = 'Low Stock') AS low_stock, COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL_BI}) = 'Critical Stock') AS critical_stock, COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL_BI}) = 'Sufficient') AS sufficient FROM branch_inventory bi JOIN branches b ON b.id = bi.branch_id WHERE 1=1${inventoryBranch.sql} GROUP BY b.id, b.name ORDER BY b.name`,
        inventoryBranch.params,
      ),
      pool.query(
        `SELECT c.customer_id, c.first_name || ' ' || c.last_name AS customer_name, b.name AS branch_name, ca.outstanding_balance, ca.purchase_volume, ca.last_collection_date, ca.last_sales_visit, COALESCE(CURRENT_DATE - ca.last_collection_date, 0) AS days_since_collection FROM customer_activity ca JOIN customers c ON c.customer_id = ca.customer_id JOIN branches b ON b.id = c.branch_id WHERE ca.outstanding_balance > 0${customerBranch.sql} ORDER BY ca.outstanding_balance DESC LIMIT 10`,
        customerBranch.params,
      ),
      pool.query(
        `SELECT p.id AS product_id, p.name AS product_name, COALESCE(pc.category_name, 'Uncategorized') AS category_name, SUM(sii.quantity) AS quantity_sold, COALESCE(SUM(sii.line_total), 0) AS revenue FROM sales_invoice_items sii JOIN sales_invoices si ON si.sales_invoices_id = sii.invoices_id JOIN products p ON p.id = sii.product_id LEFT JOIN product_categories pc ON pc.category_id = p.category_id WHERE si.invoices_date >= $1::date AND si.invoices_date <= $2::date AND ${COUNTED_INVOICE_STATUS_SI}${productBranch.sql} GROUP BY p.id, p.name, pc.category_name ORDER BY revenue DESC LIMIT 10`,
        [...currentRange, ...productBranch.params],
      ),
      pool.query(
        `SELECT COALESCE(pc.category_name, 'Uncategorized') AS category_name, SUM(sii.quantity) AS quantity_sold, COALESCE(SUM(sii.line_total), 0) AS revenue FROM sales_invoice_items sii JOIN sales_invoices si ON si.sales_invoices_id = sii.invoices_id JOIN products p ON p.id = sii.product_id LEFT JOIN product_categories pc ON pc.category_id = p.category_id WHERE si.invoices_date >= $1::date AND si.invoices_date <= $2::date AND ${COUNTED_INVOICE_STATUS_SI}${productBranch.sql} GROUP BY pc.category_name ORDER BY revenue DESC`,
        [...currentRange, ...productBranch.params],
      ),
      pool.query(
        `SELECT fv.visit_id, fv.customer_id, fv.user_id, fv.visit_type, fv.scheduled_date, fv.status, c.first_name || ' ' || c.last_name AS customer_name, u.first_name || ' ' || u.last_name AS staff_name, b.name AS branch_name FROM field_visits fv JOIN customers c ON c.customer_id = fv.customer_id JOIN users u ON u.id = fv.user_id JOIN branches b ON b.id = c.branch_id WHERE fv.status = 'Pending' AND fv.scheduled_date >= $1::date AND fv.scheduled_date <= $2::date${visitCustomerBranch.sql} ORDER BY fv.scheduled_date ASC LIMIT 15`,
        [...currentRange, ...visitCustomerBranch.params],
      ),
      pool.query(
        `SELECT p.name AS product_name, b.name AS branch_name, bi.available_stock, bi.reorder_level, CASE WHEN bi.available_stock <= 0 THEN 'Out of Stock' WHEN bi.available_stock <= bi.reorder_level THEN 'Low Stock' ELSE 'Sufficient' END AS status FROM branch_inventory bi JOIN products p ON p.id = bi.product_id JOIN branches b ON b.id = bi.branch_id WHERE bi.available_stock <= bi.reorder_level${inventoryBranch.sql} ORDER BY bi.available_stock ASC LIMIT 20`,
        inventoryBranch.params,
      ),
      pool.query(
        `SELECT bucket, customer_count, total_balance
        FROM (
          SELECT
            CASE
              WHEN ca.last_collection_date IS NULL THEN 'Never Collected'
              WHEN CURRENT_DATE - ca.last_collection_date <= 30 THEN '0-30 Days'
              WHEN CURRENT_DATE - ca.last_collection_date <= 60 THEN '31-60 Days'
              WHEN CURRENT_DATE - ca.last_collection_date <= 90 THEN '61-90 Days'
              ELSE '90+ Days'
            END AS bucket,
            COUNT(*) AS customer_count,
            COALESCE(SUM(ca.outstanding_balance), 0) AS total_balance
          FROM customer_activity ca
          JOIN customers c ON c.customer_id = ca.customer_id
          WHERE ca.outstanding_balance > 0${customerBranch.sql}
          GROUP BY 1
        ) aging
        ORDER BY CASE bucket
          WHEN 'Never Collected' THEN 1
          WHEN '0-30 Days' THEN 2
          WHEN '31-60 Days' THEN 3
          WHEN '61-90 Days' THEN 4
          ELSE 5
        END`,
        customerBranch.params,
      ),
    ]);

    const collectionCurrent = Number(collectionCurrentResult.rows[0]?.total || 0);
    const collectionPrevious = Number(collectionPreviousResult.rows[0]?.total || 0);
    const salesCurrent = Number(salesCurrentResult.rows[0]?.total || 0);
    const salesPrevious = Number(salesPreviousResult.rows[0]?.total || 0);
    const invoiceCount = Number(salesCurrentResult.rows[0]?.count || 0);
    const outstandingTotal = Number(outstandingResult.rows[0]?.total || 0);
    const overdueCount = Number(outstandingResult.rows[0]?.overdue_count || 0);
    const totalCustomers = Number(customerResult.rows[0]?.total_customers || 0);
    const activeCustomers = Number(customerResult.rows[0]?.active_customers || 0);
    const activeCollectors = Number(staffResult.rows[0]?.active_collectors || 0);
    const activeSalesAgents = Number(staffResult.rows[0]?.active_sales_agents || 0);

    const todayIso = manilaToday();
    const delinquencyResolved = delinquencyAsOfToday({
      start: todayIso,
      end: todayIso,
      previousStart: todayIso,
      previousEnd: todayIso,
      dayCount: 1,
    });
    const delinquencyToday = await loadDelinquencyReport(pool, {
      resolved: delinquencyResolved,
      branchScoped: Number.isFinite(branchId),
      bid: Number.isFinite(branchId) ? branchId : null,
    });
    // loadDelinquencyByBranch returns { rows, totals } — never treat the object as an array.
    let delinquencyByBranchRows;
    if (Number.isFinite(branchId)) {
      delinquencyByBranchRows = [{
        branchId,
        overdueAmount: Number(delinquencyToday.summary?.overdueAmount || 0),
        overdueAccounts: Number(delinquencyToday.summary?.overdueAccounts || 0),
        parPct: delinquencyToday.summary?.parPct ?? null,
        portfolio: Number(delinquencyToday.summary?.portfolio || 0),
      }];
    } else {
      const delinquencyByBranch = await loadDelinquencyByBranch(pool, {
        resolved: delinquencyResolved,
        org: delinquencyToday.summary || {},
      });
      delinquencyByBranchRows = Array.isArray(delinquencyByBranch?.rows)
        ? delinquencyByBranch.rows
        : [];
    }
    const managersResult = await pool.query(
      `SELECT b.id AS branch_id,
              TRIM(CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, ''))) AS manager_name
       FROM branches b
       LEFT JOIN LATERAL (
         SELECT u2.first_name, u2.last_name
         FROM users u2
         JOIN roles r ON r.role_id = u2.role_id
         WHERE u2.branch_id = b.id
           AND u2.status = 'Active'
           AND r.slug = 'branch_manager'
         ORDER BY u2.id
         LIMIT 1
       ) u ON TRUE
       WHERE b.status = 'Active'`
    );
    const managerByBranch = new Map(
      managersResult.rows.map((row) => [Number(row.branch_id), String(row.manager_name || '').trim() || null])
    );
    const delinquencyMap = new Map(
      delinquencyByBranchRows
        .filter((row) => row.branchId != null)
        .map((row) => [Number(row.branchId), row])
    );
    const routeCompliance = Number(visitResult.rows[0]?.total_visits || 0) > 0 ? Math.round((Number(visitResult.rows[0]?.completed_visits || 0) / Number(visitResult.rows[0]?.total_visits || 1)) * 100) : 0;
    const salesVisitCompletion = Number(visitResult.rows[0]?.sales_visits || 0) > 0 ? Math.round((Number(visitResult.rows[0]?.completed_sales_visits || 0) / Number(visitResult.rows[0]?.sales_visits || 1)) * 100) : 0;
    // "Stops closed" is the one field-execution measure shown to OMs (same definition as Staff Performance and
    // the Reports page); it also drives the performance score. routeCompliance above is kept in the response only
    // for older consumers and no longer feeds the score.
    const stopsByBranch = await loadStopsClosedByBranch(pool, { start: startDate, end: endDate });
    const stopsSummary = sumStopsClosed(stopsByBranch, Number.isFinite(branchId) ? branchId : null);

    const targets = await tryReadPerformanceTargets(pool);
    const credit = await readCreditExposure(pool, Number.isFinite(branchId) ? branchId : null);
    const collectionDaily = Number.isFinite(Number(targets.collectionDaily)) && Number(targets.collectionDaily) > 0
      ? targets.collectionDaily
      : null;
    const salesDaily = Number.isFinite(Number(targets.salesDaily)) && Number(targets.salesDaily) > 0
      ? targets.salesDaily
      : null;
    const collectionSeries = buildDateSeries(dateWindow.startDate, dateWindow.endDate, collectionTrendResult.rows, 'amount', collectionDaily);
    const comparisonCollectionSeries = dateWindow.comparisonEnabled
      ? buildDateSeries(dateWindow.compareStartDate, dateWindow.compareEndDate, collectionPreviousTrendResult.rows, 'amount', collectionDaily)
      : [];
    const salesSeries = buildDateSeries(dateWindow.startDate, dateWindow.endDate, salesTrendResult.rows, 'amount', salesDaily);
    const comparisonSalesSeries = dateWindow.comparisonEnabled
      ? buildDateSeries(dateWindow.compareStartDate, dateWindow.compareEndDate, salesPreviousTrendResult.rows, 'amount', salesDaily)
      : [];

    const branchSummary = branchSummaryResult.rows.map((row) => {
      const collections = Number(row.total_collections || 0);
      const sales = Number(row.total_sales || 0);
      const outstanding = Number(row.total_outstanding || 0);
      const visits = Number(row.total_visits || 0);
      const completedVisits = Number(row.completed_visits || 0);
      const compliance = visits > 0 ? Math.round((completedVisits / visits) * 100) : 0;
      const inventoryRow = inventorySummaryResult.rows.find((entry) => Number(entry.branch_id) === Number(row.id));
      const inventoryHealth = inventoryRow
        ? inventoryHealthPercent(inventoryRow.sufficient, inventoryRow.product_count)
        : 0;

      const stops = stopsClosedFields(stopsByBranch.get(Number(row.id)));
      const delinquency = delinquencyMap.get(Number(row.id));
      const performanceScore = computeOmPerformanceScore({
        stopsClosedPct: stops.stopsClosedPct,
        salesVisitCompletion: compliance,
        inventoryHealth,
        overdueCount: Number(delinquency?.overdueAccounts || 0),
        stockAlerts: Number(row.stock_alerts || 0),
      });
      return {
        branchId: Number(row.id),
        branchName: row.branch_name,
        branchManagerName: managerByBranch.get(Number(row.id)) || null,
        totalCollections: collections,
        totalSales: sales,
        totalOutstanding: outstanding,
        overdueAmount: Number(delinquency?.overdueAmount || 0),
        overdueAccounts: Number(delinquency?.overdueAccounts || 0),
        parPct: delinquency?.parPct ?? null,
        customerCount: Number(row.customer_count || 0),
        activeCustomers: Number(row.active_customers || 0),
        routeCompliance: compliance,
        ...stops,
        inventoryHealth,
        stockAlerts: Number(row.stock_alerts || 0),
        stockouts: Number(row.stockouts || 0),
        totalVisits: visits,
        completedVisits,
        performanceScore,
      };
    });

    const totalProducts = inventorySummaryResult.rows.reduce((sum, row) => sum + Number(row.product_count || 0), 0);
    const totalSufficient = inventorySummaryResult.rows.reduce((sum, row) => sum + Number(row.sufficient || 0), 0);
    const inventoryHealth = inventoryHealthPercent(totalSufficient, totalProducts);
    const stockAlerts = inventorySummaryResult.rows.reduce((sum, row) => sum + Number(row.low_stock || 0) + Number(row.out_of_stock || 0), 0);
    const collectionsGrowthRate = dateWindow.comparisonEnabled && collectionPrevious > 0 ? Math.round((((collectionCurrent - collectionPrevious) / collectionPrevious) * 100) * 10) / 10 : null;
    const salesGrowthRate = dateWindow.comparisonEnabled && salesPrevious > 0 ? Math.round((((salesCurrent - salesPrevious) / salesPrevious) * 100) * 10) / 10 : null;
    const performanceScore = computeOmPerformanceScore({
      stopsClosedPct: stopsSummary.stopsClosedPct,
      salesVisitCompletion,
      inventoryHealth,
      overdueCount,
      stockAlerts,
    });

    return res.status(200).json({
      success: true,
      data: {
        filters: dateWindow,
        scope: branchScopeLabel,
        summary: {
          totalCollections: collectionCurrent,
          totalCollectionsPrevious: collectionPrevious,
          collectionGrowthRate: collectionsGrowthRate,
          totalSales: salesCurrent,
          totalSalesPrevious: salesPrevious,
          salesGrowthRate,
          invoiceCount,
          // Portfolio (installment outstanding) aligns overdue ÷ outstanding PAR with BM.
          totalOutstandingBalance: Number(
            delinquencyToday.summary?.portfolio ?? outstandingTotal,
          ),
          portfolio: Number(delinquencyToday.summary?.portfolio || 0),
          overdueCount,
          overdueAmount: Number(delinquencyToday.summary?.overdueAmount || 0),
          overdueAccounts: Number(delinquencyToday.summary?.overdueAccounts || overdueCount || 0),
          parPct: delinquencyToday.summary?.parPct ?? null,
          totalCustomers,
          activeCustomers,
          activeCollectors,
          activeSalesAgents,
          activeBranches: branchSummary.length,
          routeCompliance,
          ...stopsSummary,
          salesVisitCompletion,
          inventoryHealth,
          stockAlerts,
          performanceScore,
          performanceScoreTooltip: [
            `Stops closed ${Math.round(OM_SCORE_WEIGHTS.stopsClosed * 100)}%`,
            `Sales visit completion ${Math.round(OM_SCORE_WEIGHTS.salesVisitCompletion * 100)}%`,
            `Inventory health ${Math.round(OM_SCORE_WEIGHTS.inventoryHealth * 100)}%`,
            `Overdue control ${Math.round(OM_SCORE_WEIGHTS.overdueControl * 100)}%`,
            `Stock control ${Math.round(OM_SCORE_WEIGHTS.stockControl * 100)}%`,
            'Healthy ≥ 80',
            'Watch 50–79',
            'Needs Attention < 50',
          ].join(' · '),
          totalCreditLimit: credit.totalCreditLimit,
          creditUsed: credit.creditUsed,
          creditRemaining: credit.creditRemaining,
        },
        comparison: {
          collectionsChange: collectionsGrowthRate,
          salesChange: salesGrowthRate,
          routeCompliance,
          salesVisitCompletion,
          inventoryHealth,
          outstandingBalance: outstandingTotal,
        },
        trends: {
          collections: collectionSeries,
          collectionsPrevious: comparisonCollectionSeries,
          sales: salesSeries,
          salesPrevious: comparisonSalesSeries,
        },
        branchSummary,
        inventoryByBranch: inventorySummaryResult.rows.map((row) => ({
          branchId: Number(row.branch_id),
          branchName: row.branch_name,
          totalAvailable: Number(row.total_available || 0),
          productCount: Number(row.product_count || 0),
          outOfStock: Number(row.out_of_stock || 0),
          lowStock: Number(row.low_stock || 0),
        })),
        topCustomers: topCustomersResult.rows.map((row) => ({
          customerId: Number(row.customer_id),
          customerName: row.customer_name,
          branchName: row.branch_name,
          outstandingBalance: Number(row.outstanding_balance || 0),
          purchaseVolume: Number(row.purchase_volume || 0),
          lastCollectionDate: row.last_collection_date,
          lastSalesVisit: row.last_sales_visit,
          daysSinceCollection: Number(row.days_since_collection || 0),
        })),
        topProducts: topProductsResult.rows.map((row) => ({
          productId: Number(row.product_id),
          productName: row.product_name,
          categoryName: row.category_name,
          quantitySold: Number(row.quantity_sold || 0),
          revenue: Number(row.revenue || 0),
        })),
        topCategories: topCategoriesResult.rows.map((row) => ({
          categoryName: row.category_name,
          quantitySold: Number(row.quantity_sold || 0),
          revenue: Number(row.revenue || 0),
        })),
        pendingVisits: visitExceptionResult.rows.map((row) => ({
          visitId: Number(row.visit_id),
          customerName: row.customer_name,
          staffName: row.staff_name,
          branchName: row.branch_name,
          visitType: row.visit_type,
          scheduledDate: row.scheduled_date,
          status: row.status,
        })),
        lowStockItems: lowStockResult.rows.map((row) => ({
          productName: row.product_name,
          branchName: row.branch_name,
          availableStock: Number(row.available_stock || 0),
          reorderLevel: Number(row.reorder_level || 0),
          status: row.status,
        })),
        overdueAging: overdueAgingResult.rows.map((row) => ({
          bucket: row.bucket,
          customerCount: Number(row.customer_count || 0),
          totalBalance: Number(row.total_balance || 0),
        })),
        generatedAt: new Date().toISOString(),
      },
    });
  } catch (err) {
    if (err.statusCode === 400) {
      return res.status(400).json({ success: false, message: err.message });
    }
    console.error('[Reports] GET /operating-manager error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch operating manager analytics.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/reports/credit-history
// Returns all credit_history rows with joins for customer name,
// sales invoice number, and collection receipt number.
// Branch-scoped automatically for branch-level roles.
// ──────────────────────────────────────────────────────────────────────────────
/**
 * GET /api/reports/chart-details
 * Returns underlying records for a clicked chart slice.
 * Query: type, day|date|status|branch_id|metric|name|period, optional analytics window params.
 */
router.get('/chart-details', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const type = String(req.query.type || '').trim();
    const { isBranchScoped, bid } = branchScope(user, req.query.branch_id);
    const branchId = isBranchScoped ? bid : (req.query.branch_id ? Number(req.query.branch_id) : null);
    const day = String(req.query.day || '').trim();
    const date = String(req.query.date || '').trim();
    const asOf = String(req.query.asOf || '').trim();
    const status = String(req.query.status || '').trim();
    const metric = String(req.query.metric || '').trim();
    const name = String(req.query.name || '').trim();
    const period = String(req.query.period || '').trim();
    const dateWindow = resolveAnalyticsWindow(req.query);

    const branchSql = (alias = '') => {
      const col = alias ? `${alias}.branch_id` : 'branch_id';
      if (Number.isFinite(Number(branchId))) return { sql: `AND ${col} = $BID`, bid: Number(branchId) };
      return { sql: '', bid: null };
    };

    if (type === 'collection_day') {
      const scope = branchSql('cp');
      const params = [];
      let p = 1;
      let dayFilter = '';
      if (day) {
        dayFilter = `AND TO_CHAR(cp.payment_date, 'Dy') = $${p++}`;
        params.push(day);
      }
      let bidSql = '';
      if (scope.bid != null) {
        bidSql = `AND cp.branch_id = $${p++}`;
        params.push(scope.bid);
      }
      const result = await pool.query(
        `SELECT cp.collectionpayment_id, cp.receipt_number, cp.amount, cp.payment_date::text AS payment_date,
                cp.status, COALESCE(pm.method_name, '—') AS payment_method,
                COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') AS customer_name,
                COALESCE(NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), 'Collector') AS collector_name,
                b.name AS branch_name
         FROM collection_payment cp
         JOIN customers c ON c.customer_id = cp.customer_id
         JOIN users u ON u.id = cp.collector_id
         JOIN branches b ON b.id = cp.branch_id
         LEFT JOIN payment_methods pm ON pm.payment_method_id = cp.payment_method_id
         WHERE cp.payment_date >= (CURRENT_TIMESTAMP AT TIME ZONE '+08')::DATE - INTERVAL '7 days'
           ${dayFilter} ${bidSql}
         ORDER BY cp.payment_date DESC, cp.collectionpayment_id DESC
         LIMIT 500`,
        params
      );
      const total = result.rows.reduce((s, r) => s + Number(r.amount || 0), 0);
      return res.json({
        success: true,
        data: {
          title: 'Collection records',
          category: day ? `Day: ${day}` : 'Last 7 days',
          dateRange: 'Last 7 days',
          rows: result.rows,
          totals: [
            { label: 'Payments', value: result.rows.length },
            { label: 'Total amount', value: total },
          ],
        },
      });
    }

    if (type === 'sales_day' || type === 'sales_period' || type === 'sales_product' || type === 'sales_customer') {
      const params = [];
      let p = 1;
      const conditions = [`${COUNTED_INVOICE_STATUS_SI}`];
      if (user.roleSlug === 'sales_staff') {
        conditions.push(`si.sales_agent_id = $${p++}`);
        params.push(user.id);
      } else if (Number.isFinite(Number(branchId))) {
        conditions.push(`si.branch_id = $${p++}`);
        params.push(Number(branchId));
      }
      if (type === 'sales_day' && day) {
        conditions.push(`TO_CHAR(si.invoices_date, 'Dy') = $${p++}`);
        params.push(day);
        conditions.push(`si.invoices_date >= (CURRENT_TIMESTAMP AT TIME ZONE '+08')::DATE - INTERVAL '7 days'`);
      } else if (type === 'sales_period') {
        const todayExpr = `(CURRENT_TIMESTAMP AT TIME ZONE '+08')::DATE`;
        if (period === 'daily') conditions.push(`si.invoices_date = ${todayExpr}`);
        else if (period === 'weekly') conditions.push(`si.invoices_date >= ${todayExpr} - 6`);
        else if (period === 'monthly') conditions.push(`si.invoices_date >= date_trunc('month', ${todayExpr})::date`);
      } else if (type === 'sales_product' && name) {
        conditions.push(`EXISTS (
          SELECT 1 FROM sales_invoice_items sii
          JOIN products p ON p.id = sii.product_id
          WHERE sii.invoices_id = si.sales_invoices_id AND p.name = $${p++}
        )`);
        params.push(name);
        conditions.push(`si.invoices_date >= (CURRENT_TIMESTAMP AT TIME ZONE '+08')::DATE - 30`);
      } else if (type === 'sales_customer' && name) {
        conditions.push(`COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') = $${p++}`);
        params.push(name);
        conditions.push(`si.invoices_date >= (CURRENT_TIMESTAMP AT TIME ZONE '+08')::DATE - 90`);
      }
      const result = await pool.query(
        `SELECT si.sales_invoices_id, si.invoice_number, si.total_amount, si.status,
                si.invoices_date::text AS invoices_date,
                COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') AS customer_name,
                agent.full_name AS sales_agent_name, b.name AS branch_name
         FROM sales_invoices si
         LEFT JOIN customers c ON c.customer_id = si.customer_id
         LEFT JOIN users agent ON agent.id = si.sales_agent_id
         LEFT JOIN branches b ON b.id = si.branch_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY si.invoices_date DESC, si.sales_invoices_id DESC
         LIMIT 500`,
        params
      );
      const total = result.rows.reduce((s, r) => s + Number(r.total_amount || 0), 0);
      return res.json({
        success: true,
        data: {
          title: 'Sales invoices',
          category: name || day || period || 'Sales',
          dateRange: type === 'sales_day' ? 'Last 7 days' : type === 'sales_product' ? 'Last 30 days' : type === 'sales_customer' ? 'Last 90 days' : period || '',
          rows: result.rows,
          totals: [
            { label: 'Invoices', value: result.rows.length },
            { label: 'Total amount', value: total },
          ],
        },
      });
    }

    if (type === 'inventory_status') {
      const params = [];
      let p = 1;
      let bidSql = '';
      if (Number.isFinite(Number(branchId))) {
        bidSql = `AND bi.branch_id = $${p++}`;
        params.push(Number(branchId));
      }
      let statusSql = '';
      if (status === 'Sufficient') {
        statusSql = `AND (${STOCK_STATUS_CASE_SQL_BI}) = 'Sufficient'`;
      } else if (status === 'Low Stock') {
        statusSql = `AND (${STOCK_STATUS_CASE_SQL_BI}) = 'Low Stock'`;
      } else if (status === 'Critical' || status === 'Critical Stock') {
        statusSql = `AND (${STOCK_STATUS_CASE_SQL_BI}) = 'Critical Stock'`;
      } else if (status === 'Out of Stock') {
        statusSql = `AND (${STOCK_STATUS_CASE_SQL_BI}) = 'Out of Stock'`;
      } else if (status) {
        statusSql = `AND (${STOCK_STATUS_CASE_SQL_BI}) = $${p++}`;
        params.push(status);
      }
      const result = await pool.query(
        `SELECT p.name AS product_name, p.sku, bi.available_stock, bi.reorder_level,
                (${STOCK_STATUS_CASE_SQL_BI}) AS status, b.name AS branch_name
         FROM branch_inventory bi
         JOIN products p ON p.id = bi.product_id
         JOIN branches b ON b.id = bi.branch_id
         WHERE 1=1 ${bidSql} ${statusSql}
         ORDER BY bi.available_stock ASC, p.name
         LIMIT 500`,
        params
      );
      return res.json({
        success: true,
        data: {
          title: 'Inventory records',
          category: status || 'All statuses',
          dateRange: 'Current stock',
          rows: result.rows,
          totals: [{ label: 'Products', value: result.rows.length }],
        },
      });
    }

    if (type === 'delinquency') {
      const params = [];
      let p = 1;
      const useAsOf = /^\d{4}-\d{2}-\d{2}$/.test(asOf);
      let overdueSql = OVERDUE_CUSTOMER;
      if (useAsOf) {
        overdueSql = overdueCustomerAsOfSql(p);
        params.push(asOf);
        p += 1;
      }
      let bidSql = '';
      if (Number.isFinite(Number(branchId))) {
        bidSql = `AND c.branch_id = $${p++}`;
        params.push(Number(branchId));
      }
      const earliestDueCutoff = useAsOf
        ? '$1::date'
        : `(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date`;
      const result = await pool.query(
        `SELECT c.customer_id,
                COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') AS customer_name,
                b.name AS branch_name,
                COALESCE(ca.outstanding_balance, 0) AS outstanding_balance,
                ca.last_collection_date::text AS last_collection_date,
                (
                  SELECT MIN(si.due_date)::text FROM sales_invoices si
                  WHERE si.customer_id = c.customer_id AND ${COUNTED_INVOICE_STATUS_SI}
                    AND si.due_date IS NOT NULL
                    AND si.due_date < ${earliestDueCutoff}
                ) AS earliest_due_date
         FROM customers c
         JOIN branches b ON b.id = c.branch_id
         LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
         WHERE c.status = 'Active' AND ${overdueSql}
           ${bidSql}
         ORDER BY ca.outstanding_balance DESC NULLS LAST
         LIMIT 500`,
        params
      );
      const total = result.rows.reduce((s, r) => s + Number(r.outstanding_balance || 0), 0);
      return res.json({
        success: true,
        data: {
          title: 'Overdue accounts',
          category: useAsOf ? `As of ${asOf}` : 'Current overdue',
          dateRange: useAsOf ? asOf : 'Current',
          rows: result.rows,
          totals: [
            { label: 'Accounts', value: result.rows.length },
            { label: 'Outstanding', value: total },
          ],
        },
      });
    }

    if (type === 'om_collections' || type === 'om_sales') {
      const params = [];
      let p = 1;
      const isCollections = type === 'om_collections';
      let bidSql = '';
      if (Number.isFinite(Number(branchId))) {
        bidSql = isCollections ? `AND cp.branch_id = $${p++}` : `AND si.branch_id = $${p++}`;
        params.push(Number(branchId));
      }
      let dateSql = '';
      if (date) {
        dateSql = isCollections ? `AND cp.payment_date = $${p++}::date` : `AND si.invoices_date = $${p++}::date`;
        params.push(date);
      } else {
        dateSql = isCollections
          ? `AND cp.payment_date >= $${p++}::date AND cp.payment_date <= $${p++}::date`
          : `AND si.invoices_date >= $${p++}::date AND si.invoices_date <= $${p++}::date`;
        params.push(dateWindow.startDate, dateWindow.endDate);
      }
      if (isCollections) {
        const result = await pool.query(
          `SELECT cp.collectionpayment_id, cp.receipt_number, cp.amount, cp.payment_date::text AS payment_date,
                  cp.status, COALESCE(pm.method_name, '—') AS payment_method,
                  COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') AS customer_name,
                  b.name AS branch_name
           FROM collection_payment cp
           JOIN customers c ON c.customer_id = cp.customer_id
           JOIN branches b ON b.id = cp.branch_id
           LEFT JOIN payment_methods pm ON pm.payment_method_id = cp.payment_method_id
           WHERE 1=1 ${bidSql} ${dateSql}
           ORDER BY cp.payment_date DESC, cp.collectionpayment_id DESC
           LIMIT 500`,
          params
        );
        const total = result.rows.reduce((s, r) => s + Number(r.amount || 0), 0);
        return res.json({
          success: true,
          data: {
            title: 'Collection records',
            category: date || 'Selected period',
            dateRange: date || `${dateWindow.startDate} – ${dateWindow.endDate}`,
            rows: result.rows,
            totals: [
              { label: 'Payments', value: result.rows.length },
              { label: 'Total amount', value: total },
            ],
          },
        });
      }
      const result = await pool.query(
        `SELECT si.sales_invoices_id, si.invoice_number, si.total_amount, si.status,
                si.invoices_date::text AS invoices_date,
                COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') AS customer_name,
                agent.full_name AS sales_agent_name, b.name AS branch_name
         FROM sales_invoices si
         LEFT JOIN customers c ON c.customer_id = si.customer_id
         LEFT JOIN users agent ON agent.id = si.sales_agent_id
         LEFT JOIN branches b ON b.id = si.branch_id
         WHERE ${COUNTED_INVOICE_STATUS_SI} ${bidSql} ${dateSql}
         ORDER BY si.invoices_date DESC, si.sales_invoices_id DESC
         LIMIT 500`,
        params
      );
      const total = result.rows.reduce((s, r) => s + Number(r.total_amount || 0), 0);
      return res.json({
        success: true,
        data: {
          title: 'Sales invoices',
          category: date || 'Selected period',
          dateRange: date || `${dateWindow.startDate} – ${dateWindow.endDate}`,
          rows: result.rows,
          totals: [
            { label: 'Invoices', value: result.rows.length },
            { label: 'Total amount', value: total },
          ],
        },
      });
    }

    if (type === 'om_branch') {
      const targetBranch = Number(req.query.detail_branch_id || branchId);
      if (!Number.isFinite(targetBranch)) {
        return res.status(400).json({ success: false, message: 'detail_branch_id is required.' });
      }
      if (metric === 'Outstanding' || metric === 'Customers') {
        const result = await pool.query(
          `SELECT c.customer_id,
                  COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') AS customer_name,
                  COALESCE(ca.outstanding_balance, 0) AS outstanding_balance,
                  ca.last_collection_date::text AS last_collection_date,
                  c.status
           FROM customers c
           LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
           WHERE c.branch_id = $1
             ${metric === 'Outstanding' ? 'AND COALESCE(ca.outstanding_balance, 0) > 0' : ''}
           ORDER BY ca.outstanding_balance DESC NULLS LAST
           LIMIT 500`,
          [targetBranch]
        );
        const total = result.rows.reduce((s, r) => s + Number(r.outstanding_balance || 0), 0);
        return res.json({
          success: true,
          data: {
            title: metric === 'Outstanding' ? 'Outstanding balances' : 'Branch customers',
            category: name || `Branch #${targetBranch}`,
            dateRange: 'Current',
            rows: result.rows,
            totals: [
              { label: 'Customers', value: result.rows.length },
              { label: 'Outstanding', value: total },
            ],
          },
        });
      }
      if (metric === 'Sales') {
        req.query.type = 'om_sales';
        req.query.branch_id = String(targetBranch);
        // fall through by recursive logic — inline instead
        const result = await pool.query(
          `SELECT si.sales_invoices_id, si.invoice_number, si.total_amount, si.status,
                  si.invoices_date::text AS invoices_date,
                  COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') AS customer_name,
                  agent.full_name AS sales_agent_name
           FROM sales_invoices si
           LEFT JOIN customers c ON c.customer_id = si.customer_id
           LEFT JOIN users agent ON agent.id = si.sales_agent_id
           WHERE ${COUNTED_INVOICE_STATUS_SI}
             AND si.branch_id = $1
             AND si.invoices_date >= $2::date AND si.invoices_date <= $3::date
           ORDER BY si.invoices_date DESC
           LIMIT 500`,
          [targetBranch, dateWindow.startDate, dateWindow.endDate]
        );
        const total = result.rows.reduce((s, r) => s + Number(r.total_amount || 0), 0);
        return res.json({
          success: true,
          data: {
            title: 'Branch sales invoices',
            category: name || `Branch #${targetBranch}`,
            dateRange: `${dateWindow.startDate} – ${dateWindow.endDate}`,
            rows: result.rows,
            totals: [
              { label: 'Invoices', value: result.rows.length },
              { label: 'Total amount', value: total },
            ],
          },
        });
      }
      // default Collections
      const result = await pool.query(
        `SELECT cp.collectionpayment_id, cp.receipt_number, cp.amount, cp.payment_date::text AS payment_date,
                cp.status,
                COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') AS customer_name
         FROM collection_payment cp
         JOIN customers c ON c.customer_id = cp.customer_id
         WHERE cp.branch_id = $1
           AND cp.payment_date >= $2::date AND cp.payment_date <= $3::date
         ORDER BY cp.payment_date DESC
         LIMIT 500`,
        [targetBranch, dateWindow.startDate, dateWindow.endDate]
      );
      const total = result.rows.reduce((s, r) => s + Number(r.amount || 0), 0);
      return res.json({
        success: true,
        data: {
          title: 'Branch collections',
          category: name || `Branch #${targetBranch}`,
          dateRange: `${dateWindow.startDate} – ${dateWindow.endDate}`,
          rows: result.rows,
          totals: [
            { label: 'Payments', value: result.rows.length },
            { label: 'Total amount', value: total },
          ],
        },
      });
    }

    return res.status(400).json({ success: false, message: `Unsupported chart detail type: ${type || '(empty)'}` });
  } catch (err) {
    console.error('[Reports] GET /chart-details error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch chart details.' });
  }
});

router.get('/credit-history', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const scope = creditHistoryScope(user, { queryBranchId: req.query.branch_id });
    const conditions = [...scope.conditions];
    const params = [...scope.params];
    let pIdx = scope.pIdx;

    if (req.query.customer_id) {
      conditions.push(`ch.customer_id = $${pIdx++}`);
      params.push(Number(req.query.customer_id));
    }
    if (req.query.payment_status && req.query.payment_status !== 'All') {
      const status = String(req.query.payment_status).trim();
      if (status === 'Overdue') {
        conditions.push(`ch.remaining_balance > 0 AND si.due_date IS NOT NULL AND si.due_date < CURRENT_DATE`);
      } else if (status === 'Partial') {
        conditions.push(`ch.remaining_balance > 0 AND (
          ch.payment_status = 'Partial'
          OR (ch.payment_status = 'Paid' AND ch.remaining_balance > 0)
        )`);
      } else if (status === 'Paid') {
        conditions.push(`ch.remaining_balance <= 0`);
      } else {
        conditions.push(`ch.payment_status = $${pIdx++}`);
        params.push(status);
      }
    }
    if (req.query.date_from) {
      conditions.push(`ch.transaction_date >= $${pIdx++}`);
      params.push(req.query.date_from);
    }
    if (req.query.date_to) {
      conditions.push(`ch.transaction_date <= $${pIdx++}`);
      params.push(req.query.date_to);
    }
    if (req.query.payment_method) {
      conditions.push(`LOWER(COALESCE(pm.method_name, '')) = LOWER($${pIdx++})`);
      params.push(String(req.query.payment_method).trim());
    }
    if (req.query.received_by_id) {
      conditions.push(`cp.collector_id = $${pIdx++}`);
      params.push(Number(req.query.received_by_id));
    }
    if (req.query.received_by) {
      const receiver = String(req.query.received_by).trim();
      if (receiver) {
        conditions.push(`COALESCE(NULLIF(TRIM(collector.full_name), ''), collector.email, '') ILIKE $${pIdx++}`);
        params.push(`%${receiver}%`);
      }
    }
    if (req.query.payment_source) {
      const source = String(req.query.payment_source).trim().toLowerCase();
      if (source === 'spot_cash' || source === 'spot cash (at sale)') {
        conditions.push(`(
          COALESCE(si.spot_cash_settlement, '') IN ('gcash_recorded', 'awaiting_pickup', 'collected')
          OR (si.pay_type = 'full' AND COALESCE(cp.notes, '') ILIKE '%Spot Cash%')
        )`);
      } else if (source === 'installment' || source === 'installment collection') {
        conditions.push(`si.pay_type = 'installment'`);
      } else if (source === 'field' || source === 'field collection') {
        conditions.push(`(
          COALESCE(si.pay_type, '') IS DISTINCT FROM 'installment'
          AND COALESCE(si.spot_cash_settlement, '') NOT IN ('gcash_recorded', 'awaiting_pickup', 'collected')
          AND COALESCE(cp.notes, '') NOT ILIKE '%Spot Cash%'
        )`);
      }
    }
    if (req.query.q || req.query.search) {
      const q = String(req.query.q || req.query.search).trim();
      if (q) {
        conditions.push(`(
          CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name) ILIKE $${pIdx}
          OR COALESCE(c.customer_code, '') ILIKE $${pIdx}
          OR COALESCE(si.invoice_number, '') ILIKE $${pIdx}
          OR COALESCE(cp.receipt_number, '') ILIKE $${pIdx}
          OR COALESCE(cp.reference_number, '') ILIKE $${pIdx}
          OR COALESCE(NULLIF(TRIM(collector.full_name), ''), collector.email, '') ILIKE $${pIdx}
        )`);
        params.push(`%${q}%`);
        pIdx += 1;
      }
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.min(Math.max(Number(req.query.limit) || 500, 1), 1000);
    const page = Math.max(1, Number(req.query.page) || 1);
    const offset = (page - 1) * limit;

    const sortKey = String(req.query.sort || 'date').toLowerCase();
    const sortDir = String(req.query.sort_dir || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    const sortMap = {
      date: `ch.transaction_date ${sortDir}, ch.credit_id ${sortDir}`,
      paid: `ch.payment_amount ${sortDir}, ch.credit_id ${sortDir}`,
      remaining: `ch.remaining_balance ${sortDir}, ch.credit_id ${sortDir}`,
      status: `display_status ${sortDir}, ch.credit_id ${sortDir}`,
    };
    const orderBy = sortMap[sortKey] || sortMap.date;

    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total,
              COALESCE(SUM(ch.payment_amount), 0)::float AS total_collected,
              COALESCE(SUM(CASE WHEN ch.remaining_balance > 0 THEN ch.remaining_balance ELSE 0 END), 0)::float AS total_outstanding,
              COUNT(*) FILTER (
                WHERE ch.remaining_balance > 0
                  AND si.due_date IS NOT NULL
                  AND si.due_date < CURRENT_DATE
              )::int AS overdue_count
       ${CREDIT_HISTORY_FROM} ${where}`,
      params
    );
    const total = Number(countResult.rows[0]?.total) || 0;
    const summary = {
      total_collected: Number(countResult.rows[0]?.total_collected) || 0,
      total_outstanding: Number(countResult.rows[0]?.total_outstanding) || 0,
      overdue_count: Number(countResult.rows[0]?.overdue_count) || 0,
      filtered_count: total,
    };

    const result = await pool.query(
      `SELECT ${CREDIT_HISTORY_SELECT}
       ${CREDIT_HISTORY_FROM}
       ${where}
       ORDER BY ${orderBy}
       LIMIT $${pIdx++} OFFSET $${pIdx++}`,
      [...params, limit, offset]
    );

    return res.status(200).json({
      success: true,
      data: result.rows,
      count: result.rows.length,
      summary,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 0,
      },
    });
  } catch (err) {
    console.error('[Reports] GET /credit-history error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch payment history.' });
  }
});

router.get('/credit-history/:id', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const creditId = Number(req.params.id);
    if (!Number.isFinite(creditId) || creditId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid payment record id.' });
    }

    const scope = creditHistoryScope(user, { queryBranchId: req.query.branch_id });
    const conditions = [...scope.conditions, `ch.credit_id = $${scope.pIdx}`];
    const params = [...scope.params, creditId];
    const where = `WHERE ${conditions.join(' AND ')}`;

    const result = await pool.query(
      `SELECT ${CREDIT_HISTORY_DETAIL_SELECT}
       ${CREDIT_HISTORY_FROM}
       ${where}
       LIMIT 1`,
      params
    );

    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Payment record not found.' });
    }

    const row = result.rows[0];
    // Branch-scoped proof: only return image when payment belongs to caller's branch (already enforced by scope).
    if (row.payment_proof_image) {
      try {
        await writeAuditFromReq(pool, req, {
          module: 'Payment History',
          activity: 'Viewed payment proof',
          action: 'Viewed payment proof',
          status: AUDIT_STATUS.SUCCESS,
          description: `Viewed proof for credit_id=${creditId}, receipt=${row.receipt_number || '—'}`,
          affectedRecord: `credit_history:${creditId}`,
          branchId: row.payment_branch_id || row.branch_id || user.branchId,
        });
      } catch (auditErr) {
        console.warn('[Reports] proof view audit failed:', auditErr.message);
      }
    }
    return res.status(200).json({ success: true, data: row });
  } catch (err) {
    console.error('[Reports] GET /credit-history/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch payment record.' });
  }
});

router.post('/credit-history/:id/proof-access', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const creditId = Number(req.params.id);
    if (!Number.isFinite(creditId) || creditId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid payment record id.' });
    }
    const scope = creditHistoryScope(user, { queryBranchId: req.query.branch_id });
    const conditions = [...scope.conditions, `ch.credit_id = $${scope.pIdx}`];
    const params = [...scope.params, creditId];
    const where = `WHERE ${conditions.join(' AND ')}`;
    const result = await pool.query(
      `SELECT ch.credit_id, cp.receipt_number, cp.branch_id AS payment_branch_id, c.branch_id,
              CASE WHEN cp.payment_proof_image IS NOT NULL AND BTRIM(cp.payment_proof_image) <> '' THEN TRUE ELSE FALSE END AS has_proof
       ${CREDIT_HISTORY_FROM}
       ${where}
       LIMIT 1`,
      params
    );
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Payment record not found.' });
    }
    const row = result.rows[0];
    if (!row.has_proof) {
      return res.status(404).json({ success: false, message: 'No proof on this payment.' });
    }
    const action = String(req.body?.action || 'download').toLowerCase() === 'view' ? 'view' : 'download';
    await writeAuditFromReq(pool, req, {
      module: 'Payment History',
      activity: action === 'view' ? 'Viewed payment proof' : 'Downloaded payment proof',
      action: action === 'view' ? 'Viewed payment proof' : 'Downloaded payment proof',
      status: AUDIT_STATUS.SUCCESS,
      description: `${action} proof for credit_id=${creditId}, receipt=${row.receipt_number || '—'}`,
      affectedRecord: `credit_history:${creditId}`,
      branchId: row.payment_branch_id || row.branch_id || user.branchId,
    });
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('[Reports] POST /credit-history/:id/proof-access error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to log proof access.' });
  }
});

router.post('/credit-history/:id/void-request', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const creditId = Number(req.params.id);
    const reason = String(req.body?.reason || '').trim();
    if (!Number.isFinite(creditId) || creditId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid payment record id.' });
    }
    if (reason.length < 8) {
      return res.status(400).json({ success: false, message: 'A reason of at least 8 characters is required.' });
    }
    const scope = creditHistoryScope(user, { queryBranchId: req.query.branch_id });
    const conditions = [...scope.conditions, `ch.credit_id = $${scope.pIdx}`];
    const params = [...scope.params, creditId];
    const where = `WHERE ${conditions.join(' AND ')}`;
    const result = await pool.query(
      `SELECT ch.credit_id, cp.receipt_number, cp.status AS collection_status,
              cp.branch_id AS payment_branch_id, c.branch_id
       ${CREDIT_HISTORY_FROM}
       ${where}
       LIMIT 1`,
      params
    );
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Payment record not found.' });
    }
    const row = result.rows[0];
    await writeAuditFromReq(pool, req, {
      module: 'Payment History',
      activity: 'Requested void/correction',
      action: 'Requested void/correction',
      status: AUDIT_STATUS.UPDATED,
      description: `Void/correction requested for credit_id=${creditId}, receipt=${row.receipt_number || '—'}. Reason: ${reason}`,
      affectedRecord: `credit_history:${creditId}`,
      branchId: row.payment_branch_id || row.branch_id || user.branchId,
    });
    return res.status(200).json({
      success: true,
      message: 'Void/correction request recorded. Payment was not changed.',
    });
  } catch (err) {
    console.error('[Reports] POST /credit-history/:id/void-request error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to record void/correction request.' });
  }
});

export default router;