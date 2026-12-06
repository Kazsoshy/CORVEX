/**
 * Branch Manager Dashboard analytics — range-driven, sectioned payload.
 * Descriptive Analytics layers: headline KPIs → trends → breakdowns/queue.
 */

import {
  inventoryHealthPercent,
  STOCK_STATUS_CASE_SQL,
  STOCK_STATUS_CASE_SQL_BI,
} from './inventoryHealth.js';
import { resolveReportsRange, buildDailySeries, manilaToday, addManilaDays } from './reportsDateRange.js';
import {
  loadCollectionReport,
  loadSalesReport,
  loadDelinquencyReport,
} from './branchReports.js';
import { loadStaffPerformance } from './staffPerformance.js';
import { listBmNeedsDecision } from './collectionFollowUp.js';
import { listOperationalAlerts } from './operationalAlerts.js';

const HEALTH_WEIGHTS = Object.freeze({
  collections: 0.25,
  stopsClosed: 0.25,
  overdueControl: 0.25,
  stockHealth: 0.25,
});

function sectionOk(data) {
  return { status: 'ok', data };
}

function sectionError(err) {
  return {
    status: 'error',
    error: err?.message || String(err) || 'Section unavailable.',
  };
}

async function settle(label, fn) {
  try {
    return sectionOk(await fn());
  } catch (err) {
    console.error(`[BM Dashboard] section ${label}:`, err?.message || err);
    return sectionError(err);
  }
}

function moneyLabel(n) {
  return `₱${Number(n || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function peakDay(series) {
  let best = null;
  for (const row of series || []) {
    const amount = Number(row.amount) || 0;
    if (!best || amount > best.amount) {
      best = { day: row.day || row.weekStart || null, amount };
    }
  }
  if (!best || best.amount <= 0) return null;
  return best;
}

/** Plain-English callout aligned with OM descriptive analytics tone. */
export function buildTrendCallout({ total, trend, series, label, previousTotal }) {
  const daysWithActivity = (series || []).filter((d) => (Number(d.amount) || 0) > 0).length;
  if (!daysWithActivity && !(Number(total) > 0)) {
    return {
      empty: true,
      text: `No ${label} were recorded in the selected period.`,
    };
  }
  const peak = peakDay(series);
  const cur = Number(total) || 0;
  const prev = Number(previousTotal);
  let changeSentence;
  if (!Number.isFinite(prev) || prev <= 0 || trend?.direction == null || trend?.label === 'No prior data') {
    changeSentence = 'No prior period data recorded for comparison.';
  } else if (trend.direction === 'flat' || Number(trend.pct) === 0) {
    changeSentence = `Unchanged versus the previous equivalent period (${moneyLabel(prev)}).`;
  } else if (trend.direction === 'up') {
    changeSentence = `Up ${Math.abs(Number(trend.pct) || 0)}% versus the previous equivalent period (${moneyLabel(prev)} → ${moneyLabel(cur)}).`;
  } else {
    changeSentence = `Down ${Math.abs(Number(trend.pct) || 0)}% versus the previous equivalent period (${moneyLabel(prev)} → ${moneyLabel(cur)}).`;
  }
  const peakSentence = peak
    ? `Peak activity on ${peak.day} at ${moneyLabel(peak.amount)}.`
    : 'No single peak day stood out.';
  const takeaway = trend?.direction === 'down'
    ? 'Momentum softened versus the prior window — review field coverage and follow-ups.'
    : trend?.direction === 'up'
      ? 'Momentum improved versus the prior window.'
      : 'Watch daily fluctuations for early signals.';
  return {
    empty: false,
    text: `Recorded ${label} totaled ${moneyLabel(cur)} in the selected period. ${changeSentence} ${peakSentence} ${takeaway}`,
    peak,
    takeaway,
  };
}

function alignPreviousSeries(currentSeries, previousSeries) {
  const prev = previousSeries || [];
  return (currentSeries || []).map((row, index) => ({
    day: row.day || row.weekStart,
    amount: Number(row.amount) || 0,
    previous: Number(prev[index]?.amount) || 0,
  }));
}

/**
 * Branch Health Score 0–100 (equal weights).
 * Components: collections momentum, stops closed rate, overdue control (100−PAR), stock health %.
 */
export function computeBranchHealthScore({
  collectionsTrend,
  stopsClosed,
  stopsAssigned,
  parPct,
  stockHealthPct,
}) {
  let collectionsScore = 60;
  if (collectionsTrend?.direction === 'up') {
    collectionsScore = Math.min(100, 70 + Math.abs(Number(collectionsTrend.pct) || 0));
  } else if (collectionsTrend?.direction === 'down') {
    collectionsScore = Math.max(0, 70 - Math.abs(Number(collectionsTrend.pct) || 0));
  } else if (collectionsTrend?.direction === 'flat') {
    collectionsScore = 75;
  }

  const assigned = Number(stopsAssigned) || 0;
  const closed = Number(stopsClosed) || 0;
  const stopsScore = assigned <= 0 ? 70 : Math.round(Math.min(100, (closed / assigned) * 100));

  const par = Math.max(0, Number(parPct) || 0);
  const overdueScore = Math.max(0, Math.min(100, Math.round(100 - par)));

  const stockScore = Math.max(0, Math.min(100, Math.round(Number(stockHealthPct) || 0)));

  const score = Math.round(
    collectionsScore * HEALTH_WEIGHTS.collections
    + stopsScore * HEALTH_WEIGHTS.stopsClosed
    + overdueScore * HEALTH_WEIGHTS.overdueControl
    + stockScore * HEALTH_WEIGHTS.stockHealth,
  );

  let band = 'red';
  let status = 'Needs Attention';
  if (score >= 80) {
    band = 'green';
    status = 'Healthy';
  } else if (score >= 50) {
    band = 'amber';
    status = 'Watch';
  }

  return {
    score,
    band,
    status,
    weights: { ...HEALTH_WEIGHTS },
    components: {
      collections: collectionsScore,
      stopsClosed: stopsScore,
      overdueControl: overdueScore,
      stockHealth: stockScore,
    },
    tooltip: 'Equal weights — Collections momentum 25%, Stops closed 25%, Overdue control (100−PAR) 25%, Stock health 25%',
  };
}

export function buildExecutiveSummary({
  collectionsTrend,
  pastDueStops,
  bmDecisions,
  outOfStock,
}) {
  const parts = [];
  if (collectionsTrend?.direction === 'down' && collectionsTrend.pct != null) {
    parts.push(`Collections are down ${Math.abs(collectionsTrend.pct)}% vs. the prior period`);
  } else if (collectionsTrend?.direction === 'up' && collectionsTrend.pct != null) {
    parts.push(`Collections are up ${Math.abs(collectionsTrend.pct)}% vs. the prior period`);
  } else if (collectionsTrend?.direction === 'flat') {
    parts.push('Collections are flat vs. the prior period');
  } else {
    parts.push('Collections have no prior-period comparison');
  }

  const z = Number(pastDueStops) || 0;
  parts.push(`${z} past-due stop${z === 1 ? '' : 's'} open`);

  const d = Number(bmDecisions) || 0;
  parts.push(`${d} BM decision${d === 1 ? '' : 's'} waiting`);

  const o = Number(outOfStock) || 0;
  parts.push(`${o} out-of-stock item${o === 1 ? '' : 's'}`);

  const head = parts[0];
  const rest = parts.slice(1);
  if (rest.length === 0) return `${head}.`;
  if (rest.length === 1) return `${head}, with ${rest[0]}.`;
  return `${head}, with ${rest.slice(0, -1).join(', ')}, and ${rest[rest.length - 1]}.`;
}

export function humanizeQueueLabel(raw) {
  const value = String(raw || '').trim();
  if (!value) return { label: 'Open', tone: 'neutral' };
  const key = value.toLowerCase().replace(/\s+/g, '_');
  const map = {
    bm_review: { label: 'BM Review', tone: 'amber' },
    dispute_hold: { label: 'Dispute Hold', tone: 'amber' },
    promise_to_pay: { label: 'Promise to Pay', tone: 'blue' },
    'promise to pay': { label: 'Promise to Pay', tone: 'blue' },
    customer_unavailable: { label: 'Customer Unavailable', tone: 'blue' },
    'customer unavailable': { label: 'Customer Unavailable', tone: 'blue' },
    customer_refused: { label: 'Customer Refused', tone: 'amber' },
    'customer refused': { label: 'Customer Refused', tone: 'amber' },
    out_of_stock: { label: 'Out of Stock', tone: 'red' },
    'out of stock': { label: 'Out of Stock', tone: 'red' },
    low_stock: { label: 'Low Stock', tone: 'amber' },
    'low stock': { label: 'Low Stock', tone: 'amber' },
    critical_stock: { label: 'Critical Stock', tone: 'amber' },
    'critical stock': { label: 'Critical Stock', tone: 'amber' },
    submitted: { label: 'Submitted', tone: 'blue' },
    critical: { label: 'Critical', tone: 'red' },
    high: { label: 'High', tone: 'amber' },
    warning: { label: 'Warning', tone: 'amber' },
  };
  if (map[key]) return map[key];
  if (map[value.toLowerCase()]) return map[value.toLowerCase()];
  // Title-case fallback
  const label = value
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
  return { label, tone: 'neutral' };
}

async function loadApprovalsSummary(pool, branchId) {
  const params = [branchId];
  const [
    ciPending,
    transfersPending,
    invoicesPending,
    collectionsPending,
    restocksPending,
    countsPending,
    customerChangesPending,
    identityPending,
  ] = await Promise.all([
    pool.query(
      `SELECT COUNT(*)::int AS count
       FROM credit_investigations ci
       WHERE ci.status IN ('Pending', 'Revision Requested') AND ci.branch_id = $1`,
      params,
    ),
    pool.query(
      `SELECT COUNT(*)::int AS count FROM inventory_transfers it
       WHERE it.status IN ('Pending Approval', 'Submitted')
         AND (it.source_branch_id = $1 OR it.destination_branch_id = $1)`,
      params,
    ),
    pool.query(
      `SELECT COUNT(*)::int AS count
       FROM sales_invoices si
       WHERE si.status = 'Pending Review' AND si.branch_id = $1`,
      params,
    ),
    pool.query(
      `SELECT COUNT(*)::int AS count
       FROM collection_payment cp
       WHERE cp.status = 'Pending' AND cp.branch_id = $1`,
      params,
    ),
    pool.query(
      `SELECT COUNT(*)::int AS count FROM restock_headers h
       WHERE h.status = 'Pending Approval' AND h.branch_id = $1`,
      params,
    ),
    pool.query(
      `SELECT COUNT(*)::int AS count FROM stock_count_headers h
       WHERE h.status = 'Pending Approval' AND h.branch_id = $1`,
      params,
    ),
    pool.query(
      `SELECT COUNT(*)::int AS count FROM customer_change_requests r
       WHERE r.status = 'Pending' AND r.branch_id = $1`,
      params,
    ),
    pool.query(
      `SELECT COUNT(*)::int AS count FROM customers c
       WHERE c.status = 'Pending Identity Review' AND c.branch_id = $1`,
      params,
    ),
  ]);

  const ci_pending = ciPending.rows[0]?.count || 0;
  const transfers_pending = transfersPending.rows[0]?.count || 0;
  const invoices_pending = invoicesPending.rows[0]?.count || 0;
  const collections_pending = collectionsPending.rows[0]?.count || 0;
  const restocks_pending = restocksPending.rows[0]?.count || 0;
  const stock_counts_pending = countsPending.rows[0]?.count || 0;
  const customer_changes_pending = customerChangesPending.rows[0]?.count || 0;
  const identity_pending = identityPending.rows[0]?.count || 0;

  return {
    ci_pending,
    transfers_pending,
    invoices_pending,
    collections_pending,
    restocks_pending,
    stock_counts_pending,
    customer_changes_pending,
    identity_pending,
    needs_action:
      collections_pending
      + invoices_pending
      + transfers_pending
      + restocks_pending
      + stock_counts_pending
      + customer_changes_pending
      + identity_pending
      + ci_pending,
  };
}

async function loadStockSnapshot(pool, branchId) {
  const inventoryResult = await pool.query(
    `SELECT
       COUNT(*)::int AS product_count,
       COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL}) = 'Out of Stock')::int AS stockout_count,
       COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL}) = 'Low Stock')::int AS low_stock_count,
       COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL}) = 'Critical Stock')::int AS critical_count,
       COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL}) = 'Sufficient')::int AS sufficient_count
     FROM branch_inventory
     WHERE branch_id = $1`,
    [branchId],
  );
  const inventory = inventoryResult.rows[0] || {};
  const lowInclCritical = (Number(inventory.low_stock_count) || 0)
    + (Number(inventory.critical_count) || 0);
  const outOfStock = Number(inventory.stockout_count) || 0;
  return {
    asOfToday: true,
    inventoryHealth: inventoryHealthPercent(inventory.sufficient_count, inventory.product_count),
    productCount: Number(inventory.product_count) || 0,
    sufficientCount: Number(inventory.sufficient_count) || 0,
    lowInclCritical,
    outOfStock,
    criticalCount: Number(inventory.critical_count) || 0,
    lowStockCount: Number(inventory.low_stock_count) || 0,
  };
}

async function loadUnacknowledgedFieldOutcomes(pool, branchId, excludeReportIds) {
  const exclude = (excludeReportIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0);
  const params = [branchId];
  let excludeSql = '';
  if (exclude.length) {
    params.push(exclude);
    excludeSql = 'AND NOT (far.report_id = ANY ($2::int[]))';
  }
  const res = await pool.query(
    `SELECT far.report_id, far.activity_type, far.customer_id,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name)), ''), 'Customer')
              AS customer_name
     FROM field_activity_reports far
     JOIN customers c ON c.customer_id = far.customer_id
     WHERE c.branch_id = $1
       AND far.acknowledged_at IS NULL
       AND COALESCE(far.review_status, 'Submitted') = 'Submitted'
       AND COALESCE(far.is_superseded, false) = false
       AND NOT (
         far.follow_up_status = 'open'
         AND far.follow_up_reason IN ('bm_review', 'dispute_hold')
       )
       ${excludeSql}
     ORDER BY far.created_at DESC
     LIMIT 100`,
    params,
  );
  return res.rows;
}

async function loadMissedSpotCashCount(pool, branchId) {
  const today = manilaToday();
  const res = await pool.query(
    `SELECT COUNT(*)::int AS count
     FROM sales_invoices si
     WHERE si.branch_id = $1
       AND si.pay_type = 'full'
       AND si.spot_cash_settlement = 'awaiting_pickup'
       AND si.spot_cash_missed_kind IS NOT NULL
       AND si.status IN ('Confirmed', 'Pending Review')`,
    [branchId],
  );
  return { count: Number(res.rows[0]?.count) || 0, asOf: today };
}

async function loadLowStockWithoutStockoutAlert(pool, branchId) {
  const res = await pool.query(
    `SELECT
       p.id AS product_id,
       COALESCE(NULLIF(TRIM(p.name), ''), p.sku, 'Product') AS product_name,
       (${STOCK_STATUS_CASE_SQL_BI}) AS stock_status,
       COALESCE(bi.available_stock, 0)::float AS available_stock
     FROM branch_inventory bi
     JOIN products p ON p.id = bi.product_id
     WHERE bi.branch_id = $1
       AND (${STOCK_STATUS_CASE_SQL_BI}) IN ('Out of Stock', 'Critical Stock', 'Low Stock')
       AND NOT EXISTS (
         SELECT 1 FROM operational_alerts oa
         WHERE oa.branch_id = $1
           AND oa.status = 'Open'
           AND (
             oa.source_key = 'stockout:' || p.id::text
             OR oa.alert_type ILIKE '%stockout%'
             OR (oa.alert_type ILIKE '%stock%' AND oa.message ILIKE '%' || p.sku || '%')
           )
       )
     ORDER BY
       CASE (${STOCK_STATUS_CASE_SQL_BI})
         WHEN 'Out of Stock' THEN 0
         WHEN 'Critical Stock' THEN 1
         ELSE 2
       END,
       COALESCE(bi.available_stock, 0) ASC
     LIMIT 20`,
    [branchId],
  );
  return res.rows.map((row) => ({
    productId: row.product_id,
    productName: row.product_name,
    stockStatus: row.stock_status,
    availableStock: Number(row.available_stock) || 0,
  }));
}

function delinquencyAsOfToday(resolved) {
  const today = manilaToday();
  const previousEnd = addManilaDays(today, -1);
  return {
    ...resolved,
    start: today,
    end: today,
    previousStart: previousEnd,
    previousEnd,
    dayCount: 1,
  };
}

/**
 * @param {import('pg').Pool} pool
 * @param {number} branchId
 * @param {{ from?: string, to?: string, preset?: string }} query
 */
export async function loadBranchDashboardAnalytics(pool, branchId, query = {}) {
  const bid = Number(branchId);
  if (!Number.isInteger(bid) || bid <= 0) {
    throw new Error('Assigned branch required.');
  }

  const resolved = resolveReportsRange(query);
  if (resolved.error) {
    const err = new Error(resolved.error);
    err.status = 400;
    throw err;
  }

  const branchScoped = true;
  const scope = { resolved, branchScoped, bid };
  const todayScope = {
    resolved: delinquencyAsOfToday(resolved),
    branchScoped,
    bid,
  };
  const today = manilaToday();

  const [
    health,
    collections,
    sales,
    trends,
    team,
    overdueFocus,
    actionQueue,
  ] = await Promise.all([
    settle('health', async () => {
      const [delinquency, staff, stock, portfolioAccountsRes] = await Promise.all([
        loadDelinquencyReport(pool, todayScope),
        loadStaffPerformance(pool, {
          branchScoped,
          bid,
          from: resolved.start,
          to: resolved.end,
          preset: resolved.preset,
        }),
        loadStockSnapshot(pool, bid),
        pool.query(
          `WITH paid AS (
             SELECT sales_id, SUM(payment_amount)::float AS paid
             FROM credit_history
             WHERE sales_id IS NOT NULL AND transaction_date <= $1::date
             GROUP BY sales_id
           )
           SELECT COUNT(DISTINCT si.customer_id)::int AS account_count
           FROM sales_invoices si
           JOIN customers c ON c.customer_id = si.customer_id
           LEFT JOIN paid ON paid.sales_id = si.sales_invoices_id
           WHERE si.status IN ('Confirmed', 'Pending Review')
             AND LOWER(COALESCE(si.pay_type, '')) IN ('installment', 'monthly')
             AND COALESCE(si.invoices_date, si.due_date) <= $1::date
             AND c.branch_id = $2
             AND GREATEST(COALESCE(si.final_obligation, si.total_amount) - COALESCE(paid.paid, 0), 0) > 0`,
          [today, bid],
        ),
      ]);

      const collectors = staff.collectors || [];
      let closed = 0;
      let assigned = 0;
      let pastDueOpen = 0;
      for (const c of collectors) {
        closed += (Number(c.productiveVisits) || 0) + (Number(c.workedNoCash) || 0);
        assigned += Number(c.visitsAssigned) || 0;
        pastDueOpen += Number(c.missedVisits) || 0;
      }

      return {
        outstanding: delinquency.summary?.portfolio ?? 0,
        outstandingAccountCount: Number(portfolioAccountsRes.rows[0]?.account_count) || 0,
        overdueAmount: delinquency.summary?.overdueAmount ?? 0,
        overdueAccounts: delinquency.summary?.overdueAccounts ?? 0,
        parPct: delinquency.summary?.parPct ?? 0,
        stopsClosed: closed,
        stopsAssigned: assigned,
        stopsPastDueOpen: pastDueOpen,
        stopsFootnote: 'Past-due open reflects current status.',
        stock,
        asOf: today,
        pointInTime: true,
      };
    }),

    settle('collections', async () => {
      const report = await loadCollectionReport(pool, scope);
      const activeCollectors = (report.collectors || []).filter(
        (c) => (Number(c.collected) || 0) > 0 || (Number(c.paymentCount) || 0) > 0,
      ).length;
      const expected = report.expectedCollection || {};
      return {
        totalCollected: report.summary?.totalCollected ?? 0,
        trend: report.summary?.trend || null,
        activeCollectors,
        branchExpected: expected.branchExpected ?? 0,
        branchCurrentDue: expected.branchCurrentDue ?? 0,
        branchOverdueCarriedIn: expected.branchOverdueCarriedIn ?? 0,
        cashReceivedPct: expected.cashReceivedPct,
        excludedNoScheduleAccounts: expected.excludedNoScheduleAccounts ?? 0,
        expectedFootnote: expected.footnote || null,
        branchGoal: report.branchGoal ?? null,
        branchGoalPeriod: report.branchGoalPeriod ?? null,
        branchGoalFallback: Boolean(report.branchGoalFallback),
        branchGoalLabel: report.branchGoalLabel ?? null,
        targetsApplicable: report.targetsApplicable,
        periodLabel: report.periodLabel,
        displayRange: report.displayRange,
      };
    }),

    settle('sales', async () => {
      const [report, approvals] = await Promise.all([
        loadSalesReport(pool, scope),
        loadApprovalsSummary(pool, bid),
      ]);
      return {
        totalActual: report.summary?.totalActual ?? 0,
        trend: report.summary?.trend || null,
        invoiceCount: report.summary?.totalInvoices ?? 0,
        openCreditReviews: approvals.ci_pending || 0,
        branchGoal: report.periodTarget ?? report.branchGoal ?? null,
        branchGoalPeriod: report.branchGoalPeriod ?? null,
        branchGoalFallback: Boolean(report.branchGoalFallback),
        branchGoalLabel: report.branchGoalLabel ?? null,
        salesEfficiency: report.summary?.salesEfficiency ?? null,
        targetsApplicable: report.targetsApplicable,
        periodLabel: report.periodLabel,
        displayRange: report.displayRange,
      };
    }),

    settle('trends', async () => {
      const [collectionReport, salesReport] = await Promise.all([
        loadCollectionReport(pool, scope),
        loadSalesReport(pool, scope),
      ]);

      const prevParams = [resolved.previousStart, resolved.previousEnd, bid];
      const [prevCollRes, prevSalesRes] = await Promise.all([
        pool.query(
          `SELECT TO_CHAR(payment_date, 'YYYY-MM-DD') AS day,
                  COALESCE(SUM(amount), 0)::float AS amount
           FROM collection_payment
           WHERE status = 'Completed'
             AND payment_date >= $1::date AND payment_date <= $2::date
             AND branch_id = $3
           GROUP BY payment_date
           ORDER BY payment_date`,
          prevParams,
        ),
        pool.query(
          `SELECT TO_CHAR(si.invoices_date, 'YYYY-MM-DD') AS day,
                  COALESCE(SUM(si.total_amount), 0)::float AS amount
           FROM sales_invoices si
           JOIN customers c ON c.customer_id = si.customer_id
           WHERE si.status = 'Confirmed'
             AND si.invoices_date >= $1::date AND si.invoices_date <= $2::date
             AND c.branch_id = $3
           GROUP BY si.invoices_date
           ORDER BY si.invoices_date`,
          prevParams,
        ),
      ]);

      const currentCollDaily = collectionReport.daily || [];
      const currentSalesDaily = salesReport.daily || [];
      const prevCollDaily = buildDailySeries(resolved.previousStart, resolved.previousEnd, prevCollRes.rows);
      const prevSalesDaily = buildDailySeries(resolved.previousStart, resolved.previousEnd, prevSalesRes.rows);
      const prevCollTotal = prevCollDaily.reduce((s, d) => s + (Number(d.amount) || 0), 0);
      const prevSalesTotal = prevSalesDaily.reduce((s, d) => s + (Number(d.amount) || 0), 0);

      return {
        chartGroupBy: 'day',
        collections: {
          series: alignPreviousSeries(currentCollDaily, prevCollDaily),
          callout: buildTrendCallout({
            total: collectionReport.summary?.totalCollected,
            previousTotal: prevCollTotal,
            trend: collectionReport.summary?.trend,
            series: currentCollDaily,
            label: 'collections',
          }),
        },
        sales: {
          series: alignPreviousSeries(currentSalesDaily, prevSalesDaily),
          callout: buildTrendCallout({
            total: salesReport.summary?.totalActual,
            previousTotal: prevSalesTotal,
            trend: salesReport.summary?.trend,
            series: currentSalesDaily,
            label: 'sales',
          }),
        },
        previousStart: resolved.previousStart,
        previousEnd: resolved.previousEnd,
      };
    }),

    settle('team', async () => {
      const staff = await loadStaffPerformance(pool, {
        branchScoped,
        bid,
        from: resolved.start,
        to: resolved.end,
        preset: resolved.preset,
      });
      const collectors = (staff.collectors || []).filter((c) => c.hasAssignments);
      const agents = (staff.salesAgents || []).filter((a) => a.hasAssignments);
      const topCollector = [...collectors].sort((a, b) => (b.collectedAmount || 0) - (a.collectedAmount || 0))[0] || null;
      const topAgent = [...agents].sort((a, b) => (b.confirmedRevenue || 0) - (a.confirmedRevenue || 0))[0] || null;

      const topPerformers = [];
      if (topCollector) {
        topPerformers.push({
          id: topCollector.id,
          name: topCollector.name,
          role: 'collector',
          roleLabel: 'Collector',
          amount: topCollector.collectedAmount,
        });
      }
      if (topAgent) {
        topPerformers.push({
          id: topAgent.id,
          name: topAgent.name,
          role: 'sales',
          roleLabel: 'Sales Agent',
          amount: topAgent.confirmedRevenue,
        });
      }

      const coaching = [];
      for (const c of collectors) {
        if ((Number(c.missedVisits) || 0) > 0) {
          coaching.push({
            id: c.id,
            name: c.name,
            role: 'collector',
            badge: `${c.missedVisits} missed visit${c.missedVisits === 1 ? '' : 's'}`,
            tone: 'amber',
          });
        }
        if ((Number(c.leaveDaysExcluded) || 0) > 0) {
          coaching.push({
            id: c.id,
            name: c.name,
            role: 'collector',
            badge: `Approved Leave (${c.leaveDaysExcluded}d)`,
            tone: 'blue',
          });
        }
      }

      return {
        collectorCount: staff.summary?.collectorCount ?? collectors.length,
        salesAgentCount: staff.summary?.salesAgentCount ?? agents.length,
        topPerformers,
        coaching: coaching.slice(0, 8),
        // legacy fields kept for safety
        topCollector: topCollector
          ? { id: topCollector.id, name: topCollector.name, collectedAmount: topCollector.collectedAmount }
          : null,
        topAgent: topAgent
          ? { id: topAgent.id, name: topAgent.name, confirmedRevenue: topAgent.confirmedRevenue }
          : null,
      };
    }),

    settle('overdueFocus', async () => {
      // Always as of today so short ranges do not hide current overdue accounts.
      const delinquency = await loadDelinquencyReport(pool, todayScope);
      const top = [...(delinquency.accounts || [])]
        .sort((a, b) => (b.daysOverdue - a.daysOverdue) || (b.outstanding - a.outstanding))
        .slice(0, 5)
        .map((a) => ({
          customerId: a.customerId,
          customerName: a.customerName,
          outstanding: a.outstanding,
          daysOverdue: a.daysOverdue,
          collectorName: a.collectorName,
        }));
      return {
        accounts: top,
        overdueAmount: delinquency.summary?.overdueAmount ?? 0,
        overdueAccounts: delinquency.summary?.overdueAccounts ?? 0,
        asOf: today,
        pointInTime: true,
      };
    }),

    settle('actionQueue', async () => {
      const [needsDecision, approvals, missedSpot, alerts, stockWithoutAlert] = await Promise.all([
        listBmNeedsDecision(pool, { branchId: bid, limit: 200 }),
        loadApprovalsSummary(pool, bid),
        loadMissedSpotCashCount(pool, bid),
        listOperationalAlerts(pool, { branchId: bid, openOnly: true, limit: 100 }),
        loadLowStockWithoutStockoutAlert(pool, bid),
      ]);

      const needsDecisionIds = new Set((needsDecision || []).map((r) => Number(r.report_id)));
      const unacked = await loadUnacknowledgedFieldOutcomes(pool, bid, [...needsDecisionIds]);

      const openAlerts = (alerts || []).filter((a) => {
        const type = String(a.alert_type || a.category || '');
        return /stockout|safety|escalat/i.test(type) || a.severity === 'Critical' || a.severity === 'High';
      });

      const groups = [];

      if ((needsDecision || []).length) {
        groups.push({
          key: 'bmDecisions',
          label: 'BM Decisions',
          count: needsDecision.length,
          href: 'field-operations/collectors',
          items: needsDecision.slice(0, 5).map((r) => {
            const pill = humanizeQueueLabel(r.follow_up_reason || r.activity_type);
            return {
              id: `far-${r.report_id}`,
              title: r.customer_name || 'Customer',
              statusLabel: pill.label,
              statusTone: pill.tone,
              href: `field-activity-reports/${r.report_id}`,
            };
          }),
        });
      }

      if (unacked.length) {
        groups.push({
          key: 'unacknowledged',
          label: 'Unacknowledged Field Outcomes',
          count: unacked.length,
          href: 'field-activity-reports',
          items: unacked.slice(0, 5).map((r) => {
            const pill = humanizeQueueLabel(r.activity_type);
            return {
              id: `unack-${r.report_id}`,
              title: r.customer_name || 'Customer',
              statusLabel: pill.label,
              statusTone: pill.tone,
              href: `field-activity-reports/${r.report_id}`,
            };
          }),
        });
      }

      if (missedSpot.count > 0) {
        groups.push({
          key: 'missedSpotCash',
          label: 'Missed Spot Cash',
          count: missedSpot.count,
          href: 'field-operations/collectors',
          items: [],
        });
      }

      if (openAlerts.length || stockWithoutAlert.length) {
        const stockItems = stockWithoutAlert.slice(0, 5).map((p) => {
          const pill = humanizeQueueLabel(p.stockStatus);
          return {
            id: `stock-${p.productId}`,
            title: p.productName,
            statusLabel: pill.label,
            statusTone: pill.tone,
            href: 'branch-inventory',
          };
        });
        const alertItems = openAlerts.slice(0, 5).map((a) => {
          const pill = humanizeQueueLabel(a.severity || a.category);
          return {
            id: `alert-${a.alert_id || a.id}`,
            title: a.title || a.alert_type || 'Alert',
            statusLabel: pill.label,
            statusTone: pill.tone,
            href: (a.link_path || a.linkPath || 'alerts').replace(/^\//, '').replace(/^branch-manager\//, ''),
          };
        });
        groups.push({
          key: 'stockAlerts',
          label: 'Stock Alerts',
          count: openAlerts.length + stockWithoutAlert.length,
          href: 'alerts',
          items: [...alertItems, ...stockItems].slice(0, 6),
        });
      }

      if ((approvals.needs_action || 0) > 0) {
        groups.push({
          key: 'pendingApprovals',
          label: 'Pending Approvals',
          count: approvals.needs_action,
          href: 'approval-center',
          items: [
            approvals.ci_pending
              ? { id: 'ap-ci', title: 'Credit reviews', statusLabel: String(approvals.ci_pending), statusTone: 'amber', href: 'approval-center' }
              : null,
            approvals.invoices_pending
              ? { id: 'ap-inv', title: 'Invoices', statusLabel: String(approvals.invoices_pending), statusTone: 'amber', href: 'approval-center' }
              : null,
            approvals.collections_pending
              ? { id: 'ap-col', title: 'Collections', statusLabel: String(approvals.collections_pending), statusTone: 'amber', href: 'approval-center' }
              : null,
          ].filter(Boolean),
        });
      }

      return {
        groups,
        empty: groups.length === 0,
        approvals,
        counts: {
          bmDecisions: (needsDecision || []).length,
          unacknowledged: unacked.length,
          missedSpotCash: missedSpot.count,
          stockAlerts: openAlerts.length + stockWithoutAlert.length,
          pendingApprovals: approvals.needs_action || 0,
        },
      };
    }),
  ]);

  // Derive executive summary + health score from settled sections (non-fatal if a section failed).
  let executiveSummary = null;
  let branchHealth = null;
  if (health.status === 'ok' && collections.status === 'ok') {
    const h = health.data;
    const c = collections.data;
    const aqCounts = actionQueue.status === 'ok' ? actionQueue.data.counts : {};
    executiveSummary = buildExecutiveSummary({
      collectionsTrend: c.trend,
      pastDueStops: h.stopsPastDueOpen,
      bmDecisions: aqCounts.bmDecisions || 0,
      outOfStock: h.stock?.outOfStock || 0,
    });
    branchHealth = computeBranchHealthScore({
      collectionsTrend: c.trend,
      stopsClosed: h.stopsClosed,
      stopsAssigned: h.stopsAssigned,
      parPct: h.parPct,
      stockHealthPct: h.stock?.inventoryHealth,
    });
  }

  return {
    asOfDate: today,
    generatedAt: new Date().toISOString(),
    executiveSummary,
    branchHealth,
    period: {
      label: resolved.rangeLabel,
      displayRange: resolved.displayRange,
      currentStart: resolved.start,
      currentEnd: resolved.end,
      previousStart: resolved.previousStart,
      previousEnd: resolved.previousEnd,
      days: resolved.dayCount,
      preset: resolved.preset,
      targetsApplicable: resolved.targetsApplicable,
      targetsNote: resolved.targetsNote,
    },
    sections: {
      health,
      collections,
      sales,
      trends,
      team,
      overdueFocus,
      actionQueue,
    },
  };
}

/** Pure helper for Outstanding ↔ Delinquency portfolio parity tests. */
export function outstandingMatchesPortfolio(dashboardOutstanding, delinquencyPortfolio) {
  const a = Math.round((Number(dashboardOutstanding) || 0) * 100);
  const b = Math.round((Number(delinquencyPortfolio) || 0) * 100);
  return a === b;
}
