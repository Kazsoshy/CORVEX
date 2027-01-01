/**
 * Branch Manager / OM staff performance scorecard metrics.
 * Period-scoped, role-separated. Asia/Manila dates. No composite score.
 */
import { manilaDateString } from './sawCollection.js';
import { COUNTED_VISIT_SQL, DONE_VISIT_SQL, OPEN_VISIT_SQL } from './fieldVisitStatuses.js';
import {
  loadStaffPerformanceTargets,
  resolveActiveBranchGoal,
} from './staffPerformanceTargets.js';
import { loadExpectedCollection, cashReceivedPct } from './expectedCollection.js';
import {
  loadCollectorRateComparisons,
  loadBranchSalesComparisons,
} from './staffPerformanceHistory.js';

/** Cash / productive closes — never includes PTP / NA / Refused. */
export const PRODUCTIVE_OUTCOMES = Object.freeze([
  'Collected',
  'Partial',
  'Early Settlement',
]);

/** Worked the stop without cash (visit_outcome). Refused is FAR-based. */
export const WORKED_NO_CASH_OUTCOMES = Object.freeze([
  'Promise to Pay',
  'Customer Unavailable',
  'Customer Not Available',
  'Customer Refused',
]);

export const CONFIRMED_LEAVE_SQL = `
  EXISTS (
    SELECT 1
    FROM collector_unavailability cu
    WHERE cu.collector_id = fv.user_id
      AND cu.status = 'Confirmed'
      AND cu.start_date <= fv.scheduled_date
      AND cu.end_date >= fv.scheduled_date
  )
`;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function addManilaDays(isoDate, days) {
  const d = new Date(`${isoDate}T12:00:00+08:00`);
  d.setDate(d.getDate() + days);
  return manilaDateString(d);
}

function startOfManilaMonth(isoDate) {
  const [y, m] = String(isoDate).slice(0, 10).split('-');
  return `${y}-${m}-01`;
}

function startOfManilaQuarter(isoDate) {
  const [y, m] = String(isoDate).slice(0, 10).split('-');
  const monthIdx = Number(m) - 1;
  const qStart = Math.floor(monthIdx / 3) * 3 + 1;
  return `${y}-${String(qStart).padStart(2, '0')}-01`;
}

function inclusiveDayCount(start, end) {
  const a = new Date(`${start}T12:00:00+08:00`);
  const b = new Date(`${end}T12:00:00+08:00`);
  return Math.floor((b - a) / 86400000) + 1;
}

function formatRangeLabel(start, end, { isToDate = false } = {}) {
  const fmt = (iso) => {
    const d = new Date(`${iso}T12:00:00+08:00`);
    return d.toLocaleDateString('en-US', {
      timeZone: 'Asia/Manila',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  };
  const base = `${fmt(start)} – ${fmt(end)}`;
  return isToDate ? `${base} (to date)` : base;
}

/**
 * Legacy week/month helper (tests + callers). Prefer resolveStaffPerformanceRange.
 */
export function staffPerformancePeriodRange(periodRaw) {
  const resolved = resolveStaffPerformanceRange({
    period: periodRaw,
    preset: String(periodRaw || '').toLowerCase() === 'month' ? 'this_month' : 'this_week',
  });
  if (resolved.error) {
    return {
      period: 'week',
      start: manilaDateString(),
      end: manilaDateString(),
      label: 'This Week (to date)',
    };
  }
  return {
    period: resolved.targetsBucket || (resolved.preset === 'this_month' ? 'month' : 'week'),
    start: resolved.start,
    end: resolved.end,
    label: resolved.rangeLabel,
  };
}

/**
 * Resolve staff-performance window from from/to/preset (Asia/Manila).
 * @returns {{ start, end, preset, rangeLabel, isToDate, dayCount, targetsApplicable, targetsBucket, previousStart, previousEnd } | { error: string }}
 */
export function resolveStaffPerformanceRange(input = {}) {
  const today = manilaDateString();
  let preset = String(input.preset || '').toLowerCase().trim();
  const legacyPeriod = String(input.period || '').toLowerCase().trim();
  if (!preset && legacyPeriod === 'month') preset = 'this_month';
  if (!preset && legacyPeriod === 'week') preset = 'this_week';

  let start = null;
  let end = null;

  if (preset === 'today') {
    start = today;
    end = today;
  } else if (preset === 'last_7_days' || preset === 'last7days' || preset === 'last_7') {
    start = addManilaDays(today, -6);
    end = today;
    preset = 'last_7_days';
  } else if (preset === 'this_week' || preset === 'week') {
    start = mondayOfManilaDate(today);
    end = today;
    preset = 'this_week';
  } else if (preset === 'this_month' || preset === 'month') {
    start = startOfManilaMonth(today);
    end = today;
    preset = 'this_month';
  } else if (preset === 'last_month') {
    const thisMonthStart = startOfManilaMonth(today);
    end = addManilaDays(thisMonthStart, -1);
    start = startOfManilaMonth(end);
  } else if (preset === 'this_quarter') {
    start = startOfManilaQuarter(today);
    end = today;
  } else if (preset === 'custom' || input.from || input.to) {
    preset = 'custom';
    start = String(input.from || '').slice(0, 10);
    end = String(input.to || '').slice(0, 10);
  } else {
    // Default: this month (to date) — same as Reports / BM dashboard
    preset = 'this_month';
    start = startOfManilaMonth(today);
    end = today;
  }

  if (!ISO_DATE_RE.test(start) || !ISO_DATE_RE.test(end)) {
    return { error: 'from and to must be valid dates (YYYY-MM-DD).' };
  }
  if (start > end) {
    return { error: 'from must be on or before to.' };
  }
  if (end > today) {
    return { error: 'End date cannot be in the future.' };
  }

  const isToDate = end === today;
  const dayCount = inclusiveDayCount(start, end);
  const previousEnd = addManilaDays(start, -1);
  const previousStart = addManilaDays(previousEnd, -(dayCount - 1));

  const weekStart = mondayOfManilaDate(today);
  const monthStart = startOfManilaMonth(today);
  const lastMonthEnd = addManilaDays(monthStart, -1);
  const lastMonthStart = startOfManilaMonth(lastMonthEnd);

  let targetsApplicable = false;
  let targetsBucket = null;
  if (start === weekStart && end === today) {
    targetsApplicable = true;
    targetsBucket = 'week';
  } else if (start === monthStart && end === today) {
    targetsApplicable = true;
    targetsBucket = 'month';
  } else if (start === lastMonthStart && end === lastMonthEnd) {
    targetsApplicable = true;
    targetsBucket = 'month';
  }

  const presetLabel = {
    today: 'Today',
    last_7_days: 'Last 7 Days',
    this_week: isToDate ? 'This Week (to date)' : 'This Week',
    this_month: isToDate ? 'This Month (to date)' : 'This Month',
    last_month: 'Last Month',
    this_quarter: isToDate ? 'This Quarter (to date)' : 'This Quarter',
    custom: 'Custom Range',
  }[preset] || 'Custom Range';

  return {
    start,
    end,
    preset,
    rangeLabel: preset === 'custom' ? formatRangeLabel(start, end, { isToDate }) : presetLabel,
    displayRange: formatRangeLabel(start, end, { isToDate }),
    isToDate,
    dayCount,
    targetsApplicable,
    targetsBucket,
    previousStart,
    previousEnd,
    targetsNote: targetsApplicable ? null : 'Targets apply to week and month views',
  };
}

export function previousEqualLengthRange(start, end) {
  const dayCount = inclusiveDayCount(start, end);
  const previousEnd = addManilaDays(start, -1);
  const previousStart = addManilaDays(previousEnd, -(dayCount - 1));
  return { start: previousStart, end: previousEnd, dayCount };
}

function formatTrendDay(iso) {
  const d = new Date(`${String(iso).slice(0, 10)}T12:00:00+08:00`);
  if (Number.isNaN(d.getTime())) return String(iso || '');
  return d.toLocaleDateString('en-US', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: 'numeric',
  });
}

function formatTrendPhp(amount) {
  const n = Number(amount) || 0;
  return `PHP ${n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * @param {number} current
 * @param {number} previous
 * @param {{ previousStart?: string, previousEnd?: string }=} [opts]
 */
export function trendVsPrevious(current, previous, opts = {}) {
  const cur = Number(current);
  const prev = Number(previous);
  if (!Number.isFinite(prev) || prev <= 0) {
    return { label: 'No prior data', direction: null, pct: null };
  }
  if (!Number.isFinite(cur)) {
    return { label: 'No prior data', direction: null, pct: null };
  }
  const pct = Math.round(((cur - prev) / prev) * 100);
  const start = opts.previousStart ? String(opts.previousStart).slice(0, 10) : '';
  const end = opts.previousEnd ? String(opts.previousEnd).slice(0, 10) : '';
  const rangeBit = start && end
    ? ` vs ${formatTrendDay(start)} to ${formatTrendDay(end)} (${formatTrendPhp(prev)})`
    : ` vs previous period (${formatTrendPhp(prev)})`;
  if (pct === 0) {
    return { label: `flat${rangeBit}`, direction: 'flat', pct: 0 };
  }
  if (pct > 0) {
    return { label: `up ${pct}%${rangeBit}`, direction: 'up', pct };
  }
  return { label: `down ${Math.abs(pct)}%${rangeBit}`, direction: 'down', pct };
}

export function pctOrNull(numerator, denominator) {
  const den = Number(denominator) || 0;
  if (den <= 0) return null;
  return Math.round((Number(numerator) / den) * 100);
}

export function classifyVisitOutcomeBucket(visitOutcome, hasRefusedFar = false) {
  const outcome = String(visitOutcome || '').trim();
  if (PRODUCTIVE_OUTCOMES.includes(outcome)) return 'productive';
  if (WORKED_NO_CASH_OUTCOMES.includes(outcome) || hasRefusedFar) return 'worked_no_cash';
  if (outcome) return 'other_close';
  if (hasRefusedFar) return 'worked_no_cash';
  return 'other_close';
}

/**
 * @param {import('pg').Pool} pool
 * @param {{ branchScoped: boolean, bid: number|null, period?: string, from?: string, to?: string, preset?: string, sort?: string, status?: string }} opts
 */
export async function loadStaffPerformance(pool, opts) {
  const { branchScoped, bid } = opts;
  const resolved = resolveStaffPerformanceRange({
    from: opts.from,
    to: opts.to,
    preset: opts.preset,
    period: opts.period,
  });
  if (resolved.error) {
    const err = new Error(resolved.error);
    err.status = 400;
    throw err;
  }

  const range = {
    start: resolved.start,
    end: resolved.end,
    period: resolved.targetsBucket || 'custom',
    label: resolved.rangeLabel,
  };
  const today = manilaDateString();
  const statusFilter = String(opts.status || 'active').toLowerCase();
  let statusSql = `AND COALESCE(u.status, 'Active') = 'Active'`;
  if (statusFilter === 'inactive') {
    statusSql = `AND COALESCE(u.status, 'Active') = 'Inactive'`;
  } else if (statusFilter === 'all') {
    statusSql = '';
  }

  const staffResult = await pool.query(
    `SELECT u.id, u.first_name, u.last_name, u.status, u.employee_id,
            u.branch_id, b.name AS branch_name,
            r.slug AS role_slug
     FROM users u
     JOIN roles r ON u.role_id = r.role_id
     LEFT JOIN branches b ON b.id = u.branch_id
     WHERE r.slug IN ('collector', 'sales_staff')
       ${statusSql}
       ${branchScoped ? 'AND u.branch_id = $1' : ''}
     ORDER BY r.slug, u.first_name, u.last_name`,
    branchScoped ? [bid] : []
  );

  const collectors = [];
  const salesAgents = [];

  for (const u of staffResult.rows) {
    if (u.role_slug === 'collector') {
      collectors.push(await buildCollectorMetrics(pool, u, range, today, branchScoped, bid));
    } else {
      salesAgents.push(await buildSalesAgentMetrics(pool, u, range, today, branchScoped, bid));
    }
  }

  sortCollectors(collectors, opts.sort);
  sortSalesAgents(salesAgents, opts.sort);
  assignRanks(collectors, isRankedCollector);
  assignRanks(salesAgents, (row) => row.hasAssignments);

  const targets = bid != null
    ? await loadStaffPerformanceTargets(pool, bid)
    : null;
  // Branch goals only — never apply per person. Week blank → fall back to month.
  const cashGoal = resolved.targetsApplicable && resolved.targetsBucket
    ? resolveActiveBranchGoal(targets, { targetsBucket: resolved.targetsBucket, metric: 'cashCollected' })
    : { amount: null, period: null, fallback: false, label: null };
  const salesGoal = resolved.targetsApplicable && resolved.targetsBucket
    ? resolveActiveBranchGoal(targets, { targetsBucket: resolved.targetsBucket, metric: 'salesRevenue' })
    : { amount: null, period: null, fallback: false, label: null };
  const branchGoals = resolved.targetsApplicable && resolved.targetsBucket
    ? {
      cashCollected: cashGoal.amount,
      salesRevenue: salesGoal.amount,
      cashGoalMeta: cashGoal,
      salesGoalMeta: salesGoal,
    }
    : null;

  const expected = await loadExpectedCollection(pool, {
    branchId: bid,
    from: range.start,
    to: range.end,
    branchScoped,
    bid,
  });

  for (const c of collectors) {
    const slot = expected.collectors[String(c.id)] || {
      expected: 0,
      currentDue: 0,
      overdueCarriedIn: 0,
    };
    c.expectedCollection = slot.expected;
    c.expectedCurrentDue = slot.currentDue;
    c.expectedOverdueCarriedIn = slot.overdueCarriedIn;
    c.cashReceivedPct = cashReceivedPct(c.collectedAmount, slot.expected);
  }

  // Previous / usual rate comparisons (assigned collectors only to limit load).
  await Promise.all(
    collectors.filter((c) => c.hasAssignments).map(async (c) => {
      const cmp = await loadCollectorRateComparisons(pool, {
        collectorId: Number(c.id),
        rangeStart: range.start,
        rangeEnd: range.end,
        preset: resolved.preset,
        branchScoped,
        bid,
      });
      c.rateComparisons = cmp;
    }),
  );

  const collectorIds = collectors.map((c) => Number(c.id));
  const salesIds = salesAgents.map((a) => Number(a.id));
  const cashSeries = await loadBranchCashSeries(pool, range, branchScoped, bid, collectorIds);
  const revenueSeries = await loadBranchRevenueSeries(pool, range, branchScoped, bid, salesIds);
  const useWeekly = resolved.dayCount > 31;
  const cashSeriesWeekly = useWeekly ? bucketCashSeriesByWeek(cashSeries) : null;
  const revenueSeriesWeekly = useWeekly ? bucketCashSeriesByWeek(revenueSeries) : null;

  const totalCollected = collectors.reduce((sum, c) => sum + (Number(c.collectedAmount) || 0), 0);
  const totalConfirmedRevenue = salesAgents.reduce((sum, a) => sum + (Number(a.confirmedRevenue) || 0), 0);
  const visitsDone = collectors.reduce((sum, c) => sum + (Number(c.productiveVisits) || 0), 0);
  const visitsAssigned = collectors.reduce((sum, c) => sum + (Number(c.visitsAssigned) || 0), 0);
  const workedNoCashTotal = collectors.reduce((sum, c) => sum + (Number(c.workedNoCash) || 0), 0);
  const pastDueOpen = collectors.reduce((sum, c) => sum + (Number(c.missedVisits) || 0), 0);
  const notYetDueTotal = collectors.reduce((sum, c) => sum + (Number(c.notYetDue) || 0), 0);
  const promisesKept = collectors.reduce((sum, c) => sum + (Number(c.promisesKept) || 0), 0);
  const promisesBroken = collectors.reduce((sum, c) => sum + (Number(c.promisesBroken) || 0), 0);
  const promisesWaiting = collectors.reduce((sum, c) => sum + (Number(c.promisesWaiting) || 0), 0);
  const promisesDue = collectors.reduce((sum, c) => sum + (Number(c.promisesDue) || 0), 0);
  const leaveDaysExcluded = collectors.reduce((sum, c) => sum + (Number(c.leaveDaysExcluded) || 0), 0);
  const newCustomers = salesAgents.reduce((sum, a) => sum + (Number(a.newCustomers) || 0), 0);
  const invoices = salesAgents.reduce((sum, a) => sum + (Number(a.invoiceCount) || 0), 0);
  const prospectVisits = salesAgents.reduce((sum, a) => sum + (Number(a.prospectVisits) || 0), 0);
  const salesFieldActivities = salesAgents.reduce(
    (sum, a) => sum + (Number(a.fieldActivitiesCompleted) || 0),
    0,
  );
  const collectorFieldActivities = collectors.reduce(
    (sum, c) => sum + (Number(c.fieldActivitiesCompleted) || 0),
    0,
  );
  const avgInvoice = invoices > 0 ? Math.round((totalConfirmedRevenue / invoices) * 100) / 100 : null;

  const daysWithCollections = (cashSeries || []).filter((p) => (Number(p.amount) || 0) > 0).length;
  const peakCollection = (cashSeries || []).reduce((best, p) => {
    const amt = Number(p.amount) || 0;
    if (!best || amt > best.amount) return { day: p.day, amount: amt };
    return best;
  }, null);
  const peakCollectionDay = peakCollection && peakCollection.amount > 0 ? peakCollection : null;

  const daysWithRevenue = (revenueSeries || []).filter((p) => (Number(p.amount) || 0) > 0).length;
  const peakRevenue = (revenueSeries || []).reduce((best, p) => {
    const amt = Number(p.amount) || 0;
    if (!best || amt > best.amount) return { day: p.day, amount: amt };
    return best;
  }, null);
  const peakRevenueDay = peakRevenue && peakRevenue.amount > 0 ? peakRevenue : null;

  const collectorsWithAssignments = collectors.filter((c) => c.hasAssignments);
  let largestCollectorShare = null;
  if (collectors.length && totalCollected > 0) {
    const top = [...collectors].sort(
      (a, b) => (Number(b.collectedAmount) || 0) - (Number(a.collectedAmount) || 0),
    )[0];
    if (top && (Number(top.collectedAmount) || 0) > 0) {
      largestCollectorShare = {
        staffId: top.id,
        name: top.name,
        amount: Number(top.collectedAmount) || 0,
        pct: Math.round(((Number(top.collectedAmount) || 0) / totalCollected) * 1000) / 10,
      };
    }
  }

  const revenueByAgent = salesAgents
    .map((a) => ({
      id: a.id,
      name: a.name,
      amount: Number(a.confirmedRevenue) || 0,
    }))
    .filter((r) => r.amount > 0)
    .sort((a, b) => b.amount - a.amount);

  const stopOutcomes = {
    collected: visitsDone,
    visitedWithoutPayment: workedNoCashTotal,
    pastDueOpen,
    notYetDue: notYetDueTotal,
    total: visitsDone + workedNoCashTotal + pastDueOpen + notYetDueTotal,
  };

  const lastCollectionAt = await loadBranchLastCollectionAt(pool, branchScoped, bid);
  const lastConfirmedSaleAt = await loadBranchLastConfirmedSaleAt(pool, branchScoped, bid);

  const [previousTotals, salesComparisons] = await Promise.all([
    loadBranchPreviousTotals(pool, {
      start: resolved.previousStart,
      end: resolved.previousEnd,
      branchScoped,
      bid,
      collectorIds,
      salesIds,
    }),
    loadBranchSalesComparisons(pool, {
      rangeStart: range.start,
      rangeEnd: range.end,
      preset: resolved.preset,
      branchScoped,
      bid,
    }),
  ]);
  const collectedTrend = trendVsPrevious(totalCollected, previousTotals.totalCollected, {
    previousStart: resolved.previousStart,
    previousEnd: resolved.previousEnd,
  });
  const revenueTrend = trendVsPrevious(totalConfirmedRevenue, previousTotals.totalConfirmedRevenue, {
    previousStart: resolved.previousStart,
    previousEnd: resolved.previousEnd,
  });

  const branchExpected = Number(expected.branchExpected) || 0;

  return {
    period: range.period,
    periodLabel: resolved.rangeLabel,
    preset: resolved.preset,
    dateFrom: range.start,
    dateTo: range.end,
    displayRange: resolved.displayRange,
    isToDate: resolved.isToDate,
    dayCount: resolved.dayCount,
    targetsApplicable: resolved.targetsApplicable,
    targetsBucket: resolved.targetsBucket,
    targetsNote: resolved.targetsNote,
    previous: {
      dateFrom: resolved.previousStart,
      dateTo: resolved.previousEnd,
      totalCollected: previousTotals.totalCollected,
      totalConfirmedRevenue: previousTotals.totalConfirmedRevenue,
    },
    salesComparisons,
    branchScoped,
    branchId: bid ?? null,
    targets,
    periodTargets: branchGoals,
    branchGoals,
    expectedCollection: {
      branchExpected,
      branchCurrentDue: expected.branchCurrentDue,
      branchOverdueCarriedIn: expected.branchOverdueCarriedIn,
      unassigned: expected.unassigned,
      excludedNoScheduleAccounts: expected.excludedNoScheduleAccounts,
      excludedNoScheduleAccountList: expected.excludedNoScheduleAccountList || [],
      footnote: expected.footnote,
      cashReceivedPct: cashReceivedPct(totalCollected, branchExpected),
    },
    cashSeries,
    cashSeriesWeekly,
    revenueSeries,
    revenueSeriesWeekly,
    chartGroupBy: useWeekly ? 'week' : 'day',
    stopOutcomes,
    revenueByAgent,
    collectors,
    salesAgents,
    summary: {
      collectorCount: collectors.length,
      collectorsWithAssignments: collectorsWithAssignments.length,
      totalCollected,
      visitsDone,
      visitsAssigned,
      pastDueOpen,
      notYetDue: notYetDueTotal,
      workedNoCash: workedNoCashTotal,
      promisesKept,
      promisesBroken,
      promisesWaiting,
      promisesDue,
      leaveDaysExcluded,
      daysWithCollections,
      peakCollectionDay,
      largestCollectorShare,
      lastCollectionAt,
      salesAgentCount: salesAgents.length,
      salesWithAssignments: salesAgents.filter((a) => a.hasAssignments).length,
      agentsWithConfirmedSales: revenueByAgent.length,
      totalConfirmedRevenue,
      newCustomers,
      prospectVisits,
      salesFieldActivities,
      collectorFieldActivities,
      invoices,
      avgInvoice,
      daysWithRevenue,
      peakRevenueDay,
      lastConfirmedSaleAt,
      collectedTrend,
      revenueTrend,
      previousTotalCollected: previousTotals.totalCollected,
      previousConfirmedRevenue: previousTotals.totalConfirmedRevenue,
      branchExpected,
      cashReceivedPct: cashReceivedPct(totalCollected, branchExpected),
    },
  };
}

async function loadBranchLastCollectionAt(pool, branchScoped, bid) {
  const params = [];
  let branchSql = '';
  if (branchScoped && bid != null) {
    params.push(bid);
    branchSql = 'AND c.branch_id = $1';
  }
  const result = await pool.query(
    `SELECT MAX(cp.payment_date)::text AS last_day
     FROM collection_payment cp
     JOIN customers c ON c.customer_id = cp.customer_id
     WHERE cp.status = 'Completed'
       ${branchSql}`,
    params,
  );
  const day = result.rows[0]?.last_day;
  return day ? String(day).slice(0, 10) : null;
}

async function loadBranchLastConfirmedSaleAt(pool, branchScoped, bid) {
  const params = [];
  let branchSql = '';
  if (branchScoped && bid != null) {
    params.push(bid);
    branchSql = 'AND c.branch_id = $1';
  }
  const result = await pool.query(
    `SELECT MAX(si.invoices_date)::text AS last_day
     FROM sales_invoices si
     JOIN customers c ON c.customer_id = si.customer_id
     WHERE si.status = 'Confirmed'
       ${branchSql}`,
    params,
  );
  const day = result.rows[0]?.last_day;
  return day ? String(day).slice(0, 10) : null;
}

/** Inclusive Manila calendar days between start and end (YYYY-MM-DD). */
export function eachManilaDateInclusive(start, end) {
  const days = [];
  const cursor = new Date(`${start}T12:00:00+08:00`);
  const last = new Date(`${end}T12:00:00+08:00`);
  while (cursor <= last) {
    days.push(manilaDateString(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

export function mondayOfManilaDate(isoDate) {
  const d = new Date(`${isoDate}T12:00:00+08:00`);
  const day = d.getDay();
  const mondayOffset = day === 0 ? 6 : day - 1;
  d.setDate(d.getDate() - mondayOffset);
  return manilaDateString(d);
}

/**
 * Branch Completed collection cash by day for the staff-performance period.
 * Fills missing days with 0 so chart axes stay continuous.
 */
function staffScopeSql(params, column, ids) {
  if (!Array.isArray(ids)) return '';
  params.push(ids);
  return ` AND ${column} = ANY($${params.length}::int[])`;
}

export async function loadBranchCashSeries(pool, range, branchScoped, bid, staffIds = null) {
  const params = [range.start, range.end];
  let branchSql = '';
  if (branchScoped && bid != null) {
    params.push(bid);
    branchSql = 'AND c.branch_id = $3';
  }
  branchSql += staffScopeSql(params, 'cp.collector_id', staffIds);
  const result = await pool.query(
    `SELECT cp.payment_date::text AS day,
            COALESCE(SUM(cp.amount), 0)::float AS amount
     FROM collection_payment cp
     JOIN customers c ON c.customer_id = cp.customer_id
     WHERE cp.status = 'Completed'
       AND cp.payment_date >= $1::date
       AND cp.payment_date <= $2::date
       ${branchSql}
     GROUP BY cp.payment_date
     ORDER BY cp.payment_date`,
    params
  );
  const byDay = new Map(result.rows.map((r) => [String(r.day).slice(0, 10), Number(r.amount) || 0]));
  return eachManilaDateInclusive(range.start, range.end).map((day) => ({
    day,
    amount: byDay.get(day) || 0,
  }));
}

/** Roll daily cash into Manila week-start buckets (for month chart). */
export function bucketCashSeriesByWeek(dailySeries) {
  const map = new Map();
  for (const point of dailySeries || []) {
    const weekStart = mondayOfManilaDate(point.day);
    map.set(weekStart, (map.get(weekStart) || 0) + (Number(point.amount) || 0));
  }
  return [...map.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([weekStart, amount]) => ({ weekStart, amount }));
}

/** Branch Confirmed sales revenue by invoice date. */
export async function loadBranchRevenueSeries(pool, range, branchScoped, bid, staffIds = null) {
  const params = [range.start, range.end];
  let branchSql = '';
  if (branchScoped && bid != null) {
    params.push(bid);
    branchSql = 'AND c.branch_id = $3';
  }
  branchSql += staffScopeSql(params, 'si.sales_agent_id', staffIds);
  const result = await pool.query(
    `SELECT si.invoices_date::text AS day,
            COALESCE(SUM(si.total_amount), 0)::float AS amount
     FROM sales_invoices si
     JOIN customers c ON c.customer_id = si.customer_id
     WHERE si.status = 'Confirmed'
       AND si.invoices_date >= $1::date
       AND si.invoices_date <= $2::date
       ${branchSql}
     GROUP BY si.invoices_date
     ORDER BY si.invoices_date`,
    params
  );
  const byDay = new Map(result.rows.map((r) => [String(r.day).slice(0, 10), Number(r.amount) || 0]));
  return eachManilaDateInclusive(range.start, range.end).map((day) => ({
    day,
    amount: byDay.get(day) || 0,
  }));
}

async function loadBranchPreviousTotals(pool, { start, end, branchScoped, bid, collectorIds, salesIds }) {
  const params = [start, end];
  let branchSql = '';
  if (branchScoped && bid != null) {
    params.push(bid);
    branchSql = 'AND c.branch_id = $3';
  }
  const cashParams = [...params];
  const revenueParams = [...params];
  const cashScope = staffScopeSql(cashParams, 'cp.collector_id', collectorIds);
  const revenueScope = staffScopeSql(revenueParams, 'si.sales_agent_id', salesIds);
  const [cash, revenue] = await Promise.all([
    pool.query(
      `SELECT COALESCE(SUM(cp.amount), 0)::float AS total
       FROM collection_payment cp
       JOIN customers c ON c.customer_id = cp.customer_id
       WHERE cp.status = 'Completed'
         AND cp.payment_date >= $1::date
         AND cp.payment_date <= $2::date
         ${branchSql}${cashScope}`,
      cashParams
    ),
    pool.query(
      `SELECT COALESCE(SUM(si.total_amount), 0)::float AS total
       FROM sales_invoices si
       JOIN customers c ON c.customer_id = si.customer_id
       WHERE si.status = 'Confirmed'
         AND si.invoices_date >= $1::date
         AND si.invoices_date <= $2::date
         ${branchSql}${revenueScope}`,
      revenueParams
    ),
  ]);
  return {
    totalCollected: Number(cash.rows[0]?.total) || 0,
    totalConfirmedRevenue: Number(revenue.rows[0]?.total) || 0,
  };
}

async function buildCollectorMetrics(pool, u, range, today, branchScoped, bid) {
  const visitParams = [u.id, range.start, range.end, today];
  let visitBranchSql = '';
  let p = 5;
  if (branchScoped) {
    visitParams.push(bid);
    visitBranchSql = `AND c.branch_id = $${p}`;
    p += 1;
  }
  const productiveIdx = p;
  visitParams.push([...PRODUCTIVE_OUTCOMES]);
  p += 1;
  const workedIdx = p;
  visitParams.push([...WORKED_NO_CASH_OUTCOMES]);

  const visits = await pool.query(
    `SELECT
       COUNT(*) FILTER (
         WHERE fv.status IN (${COUNTED_VISIT_SQL})
           AND NOT (${CONFIRMED_LEAVE_SQL})
       )::int AS valid_assigned,
       COUNT(*) FILTER (
         WHERE fv.status IN (${DONE_VISIT_SQL})
           AND NOT (${CONFIRMED_LEAVE_SQL})
           AND fv.visit_outcome = ANY($${productiveIdx}::text[])
       )::int AS productive,
       COUNT(*) FILTER (
         WHERE fv.status IN (${DONE_VISIT_SQL})
           AND NOT (${CONFIRMED_LEAVE_SQL})
           AND (
             COALESCE(fv.visit_outcome, '') <> ALL($${productiveIdx}::text[])
             AND (fv.visit_outcome = ANY($${workedIdx}::text[])
             OR EXISTS (
               SELECT 1 FROM field_activity_reports far
               WHERE far.visit_id = fv.visit_id
                 AND far.user_id = fv.user_id
                 AND far.activity_type = 'Customer Refused'
                 AND COALESCE(far.is_superseded, false) = false
             ))
           )
       )::int AS worked_no_cash,
       COUNT(*) FILTER (
         WHERE fv.status IN (${COUNTED_VISIT_SQL})
           AND fv.status NOT IN (${OPEN_VISIT_SQL})
           AND NOT (${CONFIRMED_LEAVE_SQL})
           AND (fv.status NOT IN (${DONE_VISIT_SQL}) OR (COALESCE(fv.visit_outcome, '') <> ALL($${productiveIdx}::text[])
           AND COALESCE(fv.visit_outcome, '') <> ALL($${workedIdx}::text[])
           AND NOT EXISTS (
             SELECT 1 FROM field_activity_reports far
             WHERE far.visit_id = fv.visit_id
               AND far.user_id = fv.user_id
               AND far.activity_type = 'Customer Refused'
               AND COALESCE(far.is_superseded, false) = false
           )))
       )::int AS other_closes,
       COUNT(*) FILTER (
         WHERE fv.status IN (${OPEN_VISIT_SQL})
           AND fv.scheduled_date < $4::date
           AND NOT (${CONFIRMED_LEAVE_SQL})
       )::int AS missed,
       COUNT(*) FILTER (
         WHERE fv.status IN (${OPEN_VISIT_SQL})
           AND fv.scheduled_date >= $4::date
           AND NOT (${CONFIRMED_LEAVE_SQL})
       )::int AS not_yet_due
     FROM field_visits fv
     JOIN customers c ON c.customer_id = fv.customer_id
     WHERE fv.user_id = $1
       AND fv.visit_type = 'Collection'
       AND fv.scheduled_date >= $2::date
       AND fv.scheduled_date <= $3::date
       ${visitBranchSql}`,
    visitParams
  );

  const leaveParams = [u.id, range.start, range.end];
  if (branchScoped) leaveParams.push(bid);
  const leaveRes = await pool.query(
    `SELECT COUNT(*)::int AS leave_days
     FROM (
       SELECT d::date AS day
       FROM generate_series($2::date, $3::date, '1 day'::interval) d
     ) days
     WHERE EXISTS (
       SELECT 1 FROM collector_unavailability cu
       WHERE cu.collector_id = $1
         AND cu.status = 'Confirmed'
         AND cu.start_date <= days.day
         AND cu.end_date >= days.day
         ${branchScoped ? 'AND cu.branch_id = $4' : ''}
     )`,
    leaveParams
  );

  const payParams = [u.id, range.start, range.end];
  let payBranchSql = '';
  if (branchScoped) {
    payParams.push(bid);
    payBranchSql = 'AND c.branch_id = $4';
  }
  const payments = await pool.query(
    `SELECT COALESCE(SUM(cp.amount), 0)::float AS collected,
            MAX(
              (cp.payment_date::text || ' ' || COALESCE(cp.payment_time::text, '00:00:00'))::timestamp
            ) AS last_payment_at
     FROM collection_payment cp
     JOIN customers c ON c.customer_id = cp.customer_id
     WHERE cp.collector_id = $1
       AND cp.status = 'Completed'
       AND cp.payment_date >= $2::date
       AND cp.payment_date <= $3::date
       ${payBranchSql}`,
    payParams
  );

  const ptpParams = [u.id, range.start, range.end];
  if (branchScoped) ptpParams.push(bid);
  const ptp = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE far.follow_up_status = 'kept')::int AS kept,
       COUNT(*) FILTER (WHERE far.follow_up_status = 'broken')::int AS broken,
       COUNT(*) FILTER (WHERE far.follow_up_status = 'open')::int AS waiting
     FROM field_activity_reports far
     LEFT JOIN customers c ON c.customer_id = far.customer_id
     WHERE far.user_id = $1
       AND far.follow_up_reason = 'ptp'
       AND COALESCE(far.is_superseded, false) = false
       AND far.promise_date IS NOT NULL
       AND far.promise_date >= $2::date
       AND far.promise_date <= $3::date
       AND far.follow_up_status IN ('kept', 'broken', 'open')
       ${branchScoped ? 'AND c.branch_id = $4' : ''}`,
    ptpParams
  );

  const lastActivityParams = [u.id];
  let lastActivityBranch = '';
  if (branchScoped) {
    lastActivityParams.push(bid);
    lastActivityBranch = 'AND c.branch_id = $2';
  }
  const [lastPayAll, lastVisitAll] = await Promise.all([
    pool.query(
      `SELECT MAX(
         (cp.payment_date::text || ' ' || COALESCE(cp.payment_time::text, '00:00:00'))::timestamp
       ) AS last_payment_at
       FROM collection_payment cp
       JOIN customers c ON c.customer_id = cp.customer_id
       WHERE cp.collector_id = $1
         AND cp.status = 'Completed'
         ${lastActivityBranch}`,
      lastActivityParams,
    ),
    pool.query(
      `SELECT MAX(COALESCE(fv.visited_at, fv.updated_at, fv.scheduled_date::timestamp)) AS last_visit_at
       FROM field_visits fv
       JOIN customers c ON c.customer_id = fv.customer_id
       WHERE fv.user_id = $1
         AND fv.visit_type = 'Collection'
         AND fv.status IN (${DONE_VISIT_SQL})
         ${lastActivityBranch}`,
      lastActivityParams,
    ),
  ]);

  const validAssigned = Number(visits.rows[0]?.valid_assigned) || 0;
  const productive = Number(visits.rows[0]?.productive) || 0;
  const workedNoCash = Number(visits.rows[0]?.worked_no_cash) || 0;
  const otherCloses = Number(visits.rows[0]?.other_closes) || 0;
  const missed = Number(visits.rows[0]?.missed) || 0;
  const notYetDue = Number(visits.rows[0]?.not_yet_due) || 0;
  const collected = Number(payments.rows[0]?.collected) || 0;
  const leaveDaysExcluded = Number(leaveRes.rows[0]?.leave_days) || 0;
  const kept = Number(ptp.rows[0]?.kept) || 0;
  const broken = Number(ptp.rows[0]?.broken) || 0;
  const promisesWaiting = Number(ptp.rows[0]?.waiting) || 0;
  // Rate denominator stays kept+broken (unchanged formula). Display may include waiting.
  const promisesDue = kept + broken;

  const farParams = [u.id, range.start, range.end];
  let farBranchSql = '';
  if (branchScoped) {
    farParams.push(bid);
    farBranchSql = `AND EXISTS (
      SELECT 1 FROM customers c
      WHERE c.customer_id = far.customer_id AND c.branch_id = $4
    )`;
  }
  const farCompletedRes = await pool.query(
    `SELECT COUNT(*)::int AS count
     FROM field_activity_reports far
     WHERE far.user_id = $1
       AND COALESCE(far.is_superseded, FALSE) = FALSE
       AND far.review_status IN ('Submitted', 'Reviewed', 'Needs Follow-up')
       AND (COALESCE(far.created_at, far.updated_at) AT TIME ZONE 'Asia/Manila')::date >= $2::date
       AND (COALESCE(far.created_at, far.updated_at) AT TIME ZONE 'Asia/Manila')::date <= $3::date
       ${farBranchSql}`,
    farParams
  );
  const fieldActivitiesCompleted = Number(farCompletedRes.rows[0]?.count) || 0;

  const hasAssignments = validAssigned > 0;
  const lastActivityAt = laterTimestamp(
    lastPayAll.rows[0]?.last_payment_at,
    lastVisitAll.rows[0]?.last_visit_at,
  );

  return {
    id: String(u.id),
    name: `${u.first_name} ${u.last_name}`.trim(),
    employeeCode: u.employee_id || null,
    status: u.status || 'Active',
    branchId: u.branch_id ?? null,
    branchName: u.branch_name || null,
    hasAssignments,
    collectedAmount: collected,
    visitsAssigned: validAssigned,
    productiveVisits: productive,
    productiveVisitRate: pctOrNull(productive, validAssigned),
    workedNoCash,
    workedNoCashBreakdown: {
      promiseToPay: null,
      notAvailable: null,
      refused: null,
      total: workedNoCash,
    },
    otherCloses,
    missedVisits: missed,
    notYetDue,
    leaveDaysExcluded,
    promisesKept: kept,
    promisesBroken: broken,
    promisesWaiting,
    promisesDue,
    promisesKeptRate: pctOrNull(kept, promisesDue),
    fieldActivitiesCompleted,
    lastActivityAt,
    // Legacy aliases for older UI until Step 3
    visitCompletion: pctOrNull(productive, validAssigned),
    visitsCompleted: productive,
    rank: null,
  };
}

function laterTimestamp(a, b) {
  const ta = a ? new Date(a).getTime() : NaN;
  const tb = b ? new Date(b).getTime() : NaN;
  if (!Number.isFinite(ta) && !Number.isFinite(tb)) return null;
  if (!Number.isFinite(ta)) return new Date(tb).toISOString();
  if (!Number.isFinite(tb)) return new Date(ta).toISOString();
  return new Date(Math.max(ta, tb)).toISOString();
}

async function buildSalesAgentMetrics(pool, u, range, today, branchScoped, bid) {
  const visitParams = [u.id, range.start, range.end];
  let visitBranchSql = '';
  if (branchScoped) {
    visitParams.push(bid);
    visitBranchSql = 'AND c.branch_id = $4';
  }

  const visits = await pool.query(
    `SELECT
       COUNT(*) FILTER (
         WHERE fv.status IN (${COUNTED_VISIT_SQL})
       )::int AS valid_assigned,
       COUNT(*) FILTER (WHERE fv.status IN (${DONE_VISIT_SQL}))::int AS completed,
       COUNT(DISTINCT fv.customer_id) FILTER (
         WHERE fv.status IN (${DONE_VISIT_SQL})
           AND NOT EXISTS (
             SELECT 1 FROM sales_invoices si
             WHERE si.customer_id = fv.customer_id
               AND si.status = 'Confirmed'
               AND si.invoices_date < fv.scheduled_date
           )
       )::int AS prospect_visits
     FROM field_visits fv
     JOIN customers c ON c.customer_id = fv.customer_id
     WHERE fv.user_id = $1
       AND fv.visit_type = 'Sales'
       AND fv.scheduled_date >= $2::date
       AND fv.scheduled_date <= $3::date
       ${visitBranchSql}`,
    visitParams
  );

  const farParams = [u.id, range.start, range.end];
  let farBranchSql = '';
  if (branchScoped) {
    farParams.push(bid);
    farBranchSql = `AND EXISTS (
      SELECT 1 FROM users agent
      WHERE agent.id = far.user_id AND agent.branch_id = $4
    )`;
  }
  const farCompletedRes = await pool.query(
    `SELECT COUNT(*)::int AS count
     FROM field_activity_reports far
     WHERE far.user_id = $1
       AND COALESCE(far.is_superseded, FALSE) = FALSE
       AND far.review_status IN ('Submitted', 'Reviewed', 'Needs Follow-up')
       AND (COALESCE(far.created_at, far.updated_at) AT TIME ZONE 'Asia/Manila')::date >= $2::date
       AND (COALESCE(far.created_at, far.updated_at) AT TIME ZONE 'Asia/Manila')::date <= $3::date
       ${farBranchSql}`,
    farParams
  );

  const invParams = [u.id, range.start, range.end];
  let invBranchSql = '';
  if (branchScoped) {
    invParams.push(bid);
    invBranchSql = 'AND c.branch_id = $4';
  }

  const invoices = await pool.query(
    `SELECT
       COALESCE(SUM(si.total_amount), 0)::float AS revenue,
       COUNT(*)::int AS invoice_count,
       MAX(si.invoices_date::timestamp) AS last_invoice_at
     FROM sales_invoices si
     JOIN customers c ON c.customer_id = si.customer_id
     WHERE si.sales_agent_id = $1
       AND si.status = 'Confirmed'
       AND si.invoices_date >= $2::date
       AND si.invoices_date <= $3::date
       ${invBranchSql}`,
    invParams
  );

  const custParams = [u.id, range.start, range.end];
  let custBranchSql = '';
  if (branchScoped) {
    custParams.push(bid);
    custBranchSql = 'AND branch_id = $4';
  }

  const newCustomers = await pool.query(
    `SELECT COUNT(*)::int AS count
     FROM customers
     WHERE assigned_sales_agent_id = $1
       AND (created_at AT TIME ZONE 'Asia/Manila')::date >= $2::date
       AND (created_at AT TIME ZONE 'Asia/Manila')::date <= $3::date
       ${custBranchSql}`,
    custParams
  );

  const lastActivityParams = [u.id];
  let lastActivityBranch = '';
  if (branchScoped) {
    lastActivityParams.push(bid);
    lastActivityBranch = 'AND c.branch_id = $2';
  }
  const [lastInvAll, lastVisitAll] = await Promise.all([
    pool.query(
      `SELECT MAX(si.invoices_date::timestamp) AS last_invoice_at
       FROM sales_invoices si
       JOIN customers c ON c.customer_id = si.customer_id
       WHERE si.sales_agent_id = $1
         AND si.status = 'Confirmed'
         ${lastActivityBranch}`,
      lastActivityParams,
    ),
    pool.query(
      `SELECT MAX(COALESCE(fv.visited_at, fv.updated_at, fv.scheduled_date::timestamp)) AS last_visit_at
       FROM field_visits fv
       JOIN customers c ON c.customer_id = fv.customer_id
       WHERE fv.user_id = $1
         AND fv.visit_type = 'Sales'
         AND fv.status IN (${DONE_VISIT_SQL})
         ${lastActivityBranch}`,
      lastActivityParams,
    ),
  ]);

  const validAssigned = Number(visits.rows[0]?.valid_assigned) || 0;
  const completed = Number(visits.rows[0]?.completed) || 0;
  const prospectVisits = Number(visits.rows[0]?.prospect_visits) || 0;
  const fieldActivitiesCompleted = Number(farCompletedRes.rows[0]?.count) || 0;
  const confirmedRevenue = Number(invoices.rows[0]?.revenue) || 0;
  const invoiceCount = Number(invoices.rows[0]?.invoice_count) || 0;
  const newCust = Number(newCustomers.rows[0]?.count) || 0;
  const hasSalesVisits = validAssigned > 0;
  const hasAssignments = hasSalesVisits || confirmedRevenue > 0 || newCust > 0 || invoiceCount > 0
    || fieldActivitiesCompleted > 0;
  const lastActivityAt = laterTimestamp(
    lastInvAll.rows[0]?.last_invoice_at,
    lastVisitAll.rows[0]?.last_visit_at,
  );

  return {
    id: String(u.id),
    name: `${u.first_name} ${u.last_name}`.trim(),
    employeeCode: u.employee_id || null,
    status: u.status || 'Active',
    branchId: u.branch_id ?? null,
    branchName: u.branch_name || null,
    hasAssignments,
    hasSalesVisits,
    confirmedRevenue,
    invoiceCount,
    newCustomers: newCust,
    visitsAssigned: validAssigned,
    visitsCompleted: completed,
    prospectVisits,
    fieldActivitiesCompleted,
    lastActivityAt,
    // null when no Sales field_visits — UI hides the column for that agent
    visitCompletion: hasSalesVisits ? pctOrNull(completed, validAssigned) : null,
    rank: null,
  };
}

function compareNullablePctDesc(a, b) {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return b - a;
}

/** Collectors with stops or completed collections in the period take part in ranking. */
export function isRankedCollector(row) {
  return Boolean(row.hasAssignments) || Number(row.collectedAmount) > 0;
}

export function sortCollectors(rows, sortKey = 'collected') {
  const key = String(sortKey || 'collected').toLowerCase();
  rows.sort((a, b) => {
    if (isRankedCollector(a) !== isRankedCollector(b)) {
      return isRankedCollector(a) ? -1 : 1;
    }
    if (key === 'productive' || key === 'visits') {
      if (key === 'visits' && b.productiveVisits !== a.productiveVisits) {
        return b.productiveVisits - a.productiveVisits;
      }
      const byRate = compareNullablePctDesc(a.productiveVisitRate, b.productiveVisitRate);
      if (byRate !== 0) return byRate;
    } else if (key === 'missed') {
      if (a.missedVisits !== b.missedVisits) return a.missedVisits - b.missedVisits;
    } else if (key === 'promises') {
      const byPtp = compareNullablePctDesc(a.promisesKeptRate, b.promisesKeptRate);
      if (byPtp !== 0) return byPtp;
    } else if (key === 'activities') {
      if (b.fieldActivitiesCompleted !== a.fieldActivitiesCompleted) {
        return b.fieldActivitiesCompleted - a.fieldActivitiesCompleted;
      }
    }
    if (b.collectedAmount !== a.collectedAmount) return b.collectedAmount - a.collectedAmount;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
  return rows;
}

export function sortSalesAgents(rows, sortKey = 'revenue') {
  const key = String(sortKey || 'revenue').toLowerCase();
  rows.sort((a, b) => {
    if (Boolean(a.hasAssignments) !== Boolean(b.hasAssignments)) {
      return a.hasAssignments ? -1 : 1;
    }
    if (key === 'customers') {
      if (b.newCustomers !== a.newCustomers) return b.newCustomers - a.newCustomers;
    } else if (key === 'invoices') {
      if (b.invoiceCount !== a.invoiceCount) return b.invoiceCount - a.invoiceCount;
    } else if (key === 'visits' || key === 'completion') {
      if (key === 'visits' && b.visitsCompleted !== a.visitsCompleted) {
        return b.visitsCompleted - a.visitsCompleted;
      }
      const byCompletion = compareNullablePctDesc(a.visitCompletion, b.visitCompletion);
      if (byCompletion !== 0) return byCompletion;
    } else if (key === 'prospects') {
      if (b.prospectVisits !== a.prospectVisits) return b.prospectVisits - a.prospectVisits;
    } else if (key === 'activities') {
      if (b.fieldActivitiesCompleted !== a.fieldActivitiesCompleted) {
        return b.fieldActivitiesCompleted - a.fieldActivitiesCompleted;
      }
    }
    if (b.confirmedRevenue !== a.confirmedRevenue) return b.confirmedRevenue - a.confirmedRevenue;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
  return rows;
}

/** Rank only staff with assignments; others keep rank = null. */
export function assignRanks(rows, hasAssignmentsFn) {
  let rank = 0;
  for (const row of rows) {
    if (hasAssignmentsFn(row)) {
      rank += 1;
      row.rank = rank;
    } else {
      row.rank = null;
    }
  }
  return rows;
}
