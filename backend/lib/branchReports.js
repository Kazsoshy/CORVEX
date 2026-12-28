/**
 * BM Reports tab aggregations (range-aware). Formulas locked in redesign plan.
 * Delinquency: installment/monthly only; exclude cancelled; as-of range end.
 */
import { daysOverdueFromDueDate } from './sawCollection.js';
import { inventoryHealthPercent, stockAlertsCount, STOCK_STATUS_CASE_SQL, STOCK_STATUS_CASE_SQL_BI } from './inventoryHealth.js';
import {
  loadStaffPerformanceTargets,
  resolveActiveBranchGoal,
} from './staffPerformanceTargets.js';
import { bucketCashSeriesByWeek, trendVsPrevious } from './staffPerformance.js';
import { addManilaDays, buildDailySeries, resolveReportsRange } from './reportsDateRange.js';
import { loadExpectedCollection, cashReceivedPct } from './expectedCollection.js';
import {
  classifyOverdueDays,
  collectorCustomerScopeSql,
  LONG_OVERDUE_DAYS,
  OPEN_OVERDUE_CTE,
  overdueBandLabel,
  SEVERE_OVERDUE_DAYS,
} from './customerStanding.js';

/** Fixed page size of the server-paged overdue accounts list (GET /reports/delinquency?page=). */
export const DELINQUENCY_PAGE_SIZE = 20;

const INSTALLMENT_PAY = `LOWER(COALESCE(si.pay_type, '')) IN ('installment', 'monthly')`;
const OPEN_STATUS = `si.status IN ('Confirmed', 'Pending Review')`;

function money(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function agingBucket(days) {
  const d = Number(days) || 0;
  if (d <= 0) return null;
  if (d <= 30) return '1-30';
  if (d <= 60) return '31-60';
  if (d <= 90) return '61-90';
  return '90+';
}

export function agingBucketForDays(days) {
  return agingBucket(days);
}

/** Map field-activity / follow-up signals to OM-readable overdue reasons. */
export function explainOverdueAccount({
  activityType = null,
  followUpReason = null,
  lastPaymentDate = null,
  daysOverdue = 0,
} = {}) {
  const activity = String(activityType || '').trim();
  const followUp = String(followUpReason || '').trim();
  if (activity === 'Payment Dispute' || followUp === 'dispute_hold') {
    return { code: 'dispute', label: 'Payment dispute' };
  }
  if (
    activity === 'No Payment'
    || activity === 'Customer Refused'
    || followUp === 'bm_review'
  ) {
    return { code: 'missed', label: 'Missed payments' };
  }
  if (
    activity === 'Customer Not Available'
    || activity === 'Customer Unavailable'
    || activity === 'Promise to Pay'
    || followUp === 'retry'
    || followUp === 'ptp'
    || followUp === 'return_visit'
  ) {
    return { code: 'delayed', label: 'Delayed collections' };
  }
  if (activity === 'Partial Collection' || activity === 'Partial') {
    return { code: 'partial', label: 'Partial / incomplete payments' };
  }
  if (!lastPaymentDate && Number(daysOverdue) >= 1) {
    return { code: 'missed', label: 'Missed payments' };
  }
  return { code: 'other', label: 'No recorded explanation' };
}

export async function loadOverdueExplanations(pool, customerIds) {
  const ids = [...new Set((customerIds || []).map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0))];
  if (!ids.length) return new Map();
  const res = await pool.query(
    `SELECT DISTINCT ON (far.customer_id)
       far.customer_id,
       far.report_id,
       far.user_id,
       far.activity_type,
       far.follow_up_reason,
       far.remarks,
       far.created_at
     FROM field_activity_reports far
     WHERE far.customer_id = ANY($1::int[])
       AND (
         far.activity_type IN (
           'No Payment', 'Payment Dispute', 'Customer Refused',
           'Customer Not Available', 'Customer Unavailable',
           'Promise to Pay', 'Partial Collection', 'Partial'
         )
         OR far.follow_up_reason IN ('ptp', 'retry', 'bm_review', 'dispute_hold', 'return_visit')
       )
     ORDER BY far.customer_id, far.created_at DESC NULLS LAST`,
    [ids],
  );
  const map = new Map();
  for (const row of res.rows) {
    map.set(Number(row.customer_id), {
      activityType: row.activity_type || null,
      followUpReason: row.follow_up_reason || null,
      remarks: row.remarks || null,
      recordedAt: row.created_at || null,
      reportId: row.report_id ?? null,
      recordedBy: row.user_id ?? null,
    });
  }
  return map;
}

export function overdueAgingMinDays(aging) {
  const key = String(aging || 'all').trim().toLowerCase();
  if (key === 'severe') return SEVERE_OVERDUE_DAYS;
  if (key === 'long') return LONG_OVERDUE_DAYS;
  return 1;
}

/**
 * Role-scoped overdue accounts.
 * OM / super admin: all or one branch. BM: own branch. Sales: assigned customers.
 * Collector: own book and today's route. Customer: own account only.
 */
export async function loadOverdueAccounts(pool, user, { aging = 'all', branchId = null, customerId = null } = {}) {
  const role = String(user?.roleSlug || '');
  const params = [Number(user?.id) || 0, overdueAgingMinDays(aging)];
  const conditions = [
    `c.status = 'Active'`,
    'COALESCE(ca.outstanding_balance, 0) > 0',
    'oo.days_overdue >= $2',
  ];
  const bind = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (role === 'customer') {
    if (!customerId) return [];
    conditions.push(`c.customer_id = ${bind(Number(customerId))}`);
  } else if (role === 'super_admin' || role === 'operating_manager') {
    if (branchId) conditions.push(`c.branch_id = ${bind(Number(branchId))}`);
  } else if (['branch_manager', 'sales_staff', 'collector'].includes(role)) {
    if (user.branchId == null) return [];
    conditions.push(`c.branch_id = ${bind(Number(user.branchId))}`);
    if (role === 'sales_staff') conditions.push('c.assigned_sales_agent_id = $1');
    if (role === 'collector') conditions.push(collectorCustomerScopeSql('c', '$1'));
  } else {
    return [];
  }

  const result = await pool.query(
    `WITH ${OPEN_OVERDUE_CTE}
     SELECT
       c.customer_id,
       c.customer_code,
       COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name)), ''), 'Customer') AS customer_name,
       c.address,
       c.address_barangay,
       c.address_city,
       c.contact_phone,
       c.latitude::float AS latitude,
       c.longitude::float AS longitude,
       c.branch_id,
       b.name AS branch_name,
       COALESCE(NULLIF(TRIM(mgr.full_name), ''), NULLIF(TRIM(CONCAT_WS(' ', mgr.first_name, mgr.last_name)), '')) AS collector_name,
       COALESCE(ca.outstanding_balance, 0)::float AS outstanding_balance,
       ca.last_collection_date::text AS last_payment_date,
       oo.earliest_due::text AS earliest_due_date,
       oo.overdue_amount,
       oo.overdue_invoices,
       oo.days_overdue,
       f.monitoring_status,
       f.overdue_reason AS monitored_reason,
       f.reason_recorded_at AS monitored_reason_at,
       (
         SELECT fv.visit_id FROM field_visits fv
         WHERE fv.customer_id = c.customer_id
           AND fv.user_id = $1
           AND fv.visit_type = 'Collection'
           AND fv.scheduled_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
         ORDER BY fv.visit_id DESC
         LIMIT 1
       ) AS today_visit_id
     FROM customers c
     JOIN open_overdue oo ON oo.customer_id = c.customer_id
     LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
     LEFT JOIN branches b ON b.id = c.branch_id
     LEFT JOIN users mgr ON mgr.id = c.account_manager_id
     LEFT JOIN collection_follow_up_counters f ON f.customer_id = c.customer_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY oo.days_overdue DESC, c.last_name ASC, c.first_name ASC
     LIMIT 500`,
    params
  );

  const explanations = await loadOverdueExplanations(pool, result.rows.map((row) => row.customer_id));
  return result.rows.map((row) => {
    const far = explanations.get(Number(row.customer_id)) || null;
    const reason = explainOverdueAccount({
      activityType: far?.activityType,
      followUpReason: far?.followUpReason,
    });
    const monitored = row.monitoring_status === 'open' ? row.monitored_reason : null;
    const recorded = reason.code !== 'other';
    const base = {
      customer_id: row.customer_id,
      customer_code: row.customer_code,
      customer_name: row.customer_name,
      outstanding_balance: Number(row.outstanding_balance) || 0,
      overdue_amount: Number(row.overdue_amount) || 0,
      overdue_invoices: Number(row.overdue_invoices) || 0,
      days_overdue: Number(row.days_overdue) || 0,
      overdue_status: overdueBandLabel(row.days_overdue),
      earliest_due_date: row.earliest_due_date,
      last_payment_date: row.last_payment_date,
      overdue_reason: recorded ? reason.label : (monitored || reason.label),
      overdue_reason_code: reason.code,
      overdue_reason_recorded_at: far?.recordedAt || (monitored ? row.monitored_reason_at : null),
    };
    if (role === 'customer') return base;
    return {
      ...base,
      address: row.address,
      address_barangay: row.address_barangay,
      address_city: row.address_city,
      contact_phone: row.contact_phone,
      latitude: row.latitude,
      longitude: row.longitude,
      branch_id: row.branch_id,
      branch_name: row.branch_name,
      collector_name: row.collector_name,
      monitoring_status: row.monitoring_status || null,
      on_route_today: Boolean(row.today_visit_id),
      today_visit_id: row.today_visit_id || null,
      overdue_reason_detail: far?.remarks || null,
      reason_editable: false,
    };
  });
}

/** Filter overdue accounts before OM paging (long = 61+, severe = 90+, or exact bucket). */
export function filterDelinquencyAccounts(accounts, agingFilter) {
  const key = String(agingFilter || '').trim().toLowerCase();
  if (!key || key === 'all') return accounts;
  if (key === 'long') {
    return accounts.filter((a) => Number(a.daysOverdue) >= LONG_OVERDUE_DAYS);
  }
  if (key === 'severe') {
    return accounts.filter((a) => Number(a.daysOverdue) >= SEVERE_OVERDUE_DAYS);
  }
  if (['1-30', '31-60', '61-90', '90+'].includes(key)) {
    return accounts.filter((a) => String(a.bucket) === key);
  }
  return accounts;
}

/** Optional staff / reason filters for the long-overdue monitoring desk. */
export function filterDelinquencyAccountsByStaff(accounts, {
  collectorId = null,
  salesAgentId = null,
  reasonCode = null,
} = {}) {
  let list = accounts || [];
  if (collectorId != null && String(collectorId).trim() !== '') {
    const id = String(collectorId);
    list = list.filter((a) => String(a.collectorId || '') === id);
  }
  if (salesAgentId != null && String(salesAgentId).trim() !== '') {
    const id = String(salesAgentId);
    list = list.filter((a) => String(a.salesAgentId || '') === id);
  }
  if (reasonCode != null && String(reasonCode).trim() !== '') {
    const code = String(reasonCode);
    list = list.filter((a) => String(a.overdueReasonCode || '') === code);
  }
  return list;
}

/** Distinct filter options for the overdue desk (built before staff filters). */
export function buildDelinquencyFilterOptions(accounts) {
  const collectors = new Map();
  const agents = new Map();
  const reasons = new Map();
  for (const a of accounts || []) {
    if (a.collectorId) collectors.set(String(a.collectorId), a.collectorName || 'Collector');
    if (a.salesAgentId) agents.set(String(a.salesAgentId), a.salesAgentName || 'Sales Agent');
    if (a.overdueReasonCode) reasons.set(String(a.overdueReasonCode), a.overdueReason || a.overdueReasonCode);
  }
  const byName = (a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' });
  return {
    collectors: [...collectors].map(([id, name]) => ({ id, name })).sort(byName),
    agents: [...agents].map(([id, name]) => ({ id, name })).sort(byName),
    reasons: [...reasons].map(([code, label]) => ({ code, label }))
      .sort((a, b) => String(a.label).localeCompare(String(b.label), undefined, { sensitivity: 'base' })),
  };
}

async function sumCompletedCollections(pool, start, end, branchScoped, bid) {
  const params = [start, end];
  let sql = `SELECT COALESCE(SUM(amount), 0)::float AS total
    FROM collection_payment
    WHERE status = 'Completed'
      AND payment_date >= $1::date AND payment_date <= $2::date`;
  if (branchScoped && bid != null) {
    params.push(bid);
    sql += ` AND branch_id = $3`;
  }
  const r = await pool.query(sql, params);
  return money(r.rows[0]?.total);
}

async function sumConfirmedSales(pool, start, end, branchScoped, bid) {
  const params = [start, end];
  let sql = `SELECT COALESCE(SUM(si.total_amount), 0)::float AS total,
                    COUNT(*)::int AS invoices
    FROM sales_invoices si
    JOIN customers c ON c.customer_id = si.customer_id
    WHERE si.status = 'Confirmed'
      AND si.invoices_date >= $1::date AND si.invoices_date <= $2::date`;
  if (branchScoped && bid != null) {
    params.push(bid);
    sql += ` AND c.branch_id = $3`;
  }
  const r = await pool.query(sql, params);
  return {
    total: money(r.rows[0]?.total),
    invoices: Number(r.rows[0]?.invoices) || 0,
  };
}

/**
 * @param {{ includeStaff?: boolean }} opts includeStaff=false skips the per-collector rows entirely (the OM "All branches"
 *   view is one row per branch; staff rows are loaded only after a branch is chosen, never for every branch at once).
 */
export async function loadCollectionReport(pool, { resolved, branchScoped, bid, includeStaff = true }) {
  const params = [resolved.start, resolved.end];
  let branchSql = '';
  if (branchScoped && bid != null) {
    params.push(bid);
    branchSql = 'AND branch_id = $3';
  }

  const [seriesRes, methodRes, collectorsRes, prevCollected] = await Promise.all([
    pool.query(
      `SELECT TO_CHAR(payment_date, 'YYYY-MM-DD') AS day,
              COALESCE(SUM(amount), 0)::float AS amount
       FROM collection_payment
       WHERE status = 'Completed'
         AND payment_date >= $1::date AND payment_date <= $2::date
         ${branchSql}
       GROUP BY payment_date
       ORDER BY payment_date`,
      params,
    ),
    pool.query(
      `SELECT COALESCE(pm.method_name, 'Other') AS method,
              COALESCE(SUM(cp.amount), 0)::float AS amount
       FROM collection_payment cp
       LEFT JOIN payment_methods pm ON pm.payment_method_id = cp.payment_method_id
       WHERE cp.status = 'Completed'
         AND cp.payment_date >= $1::date AND cp.payment_date <= $2::date
         ${branchScoped && bid != null ? 'AND cp.branch_id = $3' : ''}
       GROUP BY 1
       ORDER BY amount DESC`,
      params,
    ),
    includeStaff ? pool.query(
      `SELECT u.id,
              TRIM(u.first_name || ' ' || u.last_name) AS name,
              u.status,
              u.branch_id,
              ub.name AS branch_name,
              COALESCE(SUM(cp.amount), 0)::float AS collected,
              COUNT(cp.collectionpayment_id)::int AS payment_count,
              MAX(cp.payment_date)::text AS last_payment_date
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
       LEFT JOIN branches ub ON ub.id = u.branch_id
       LEFT JOIN collection_payment cp
         ON cp.collector_id = u.id
        AND cp.status = 'Completed'
        AND cp.payment_date >= $1::date AND cp.payment_date <= $2::date
        ${branchScoped && bid != null ? 'AND cp.branch_id = $3' : ''}
       WHERE r.slug = 'collector'
         AND u.status = 'Active'
         ${branchScoped && bid != null ? 'AND u.branch_id = $3' : ''}
       GROUP BY u.id, u.first_name, u.last_name, u.status, u.branch_id, ub.name
       ORDER BY collected DESC, name ASC`,
      params,
    ) : Promise.resolve({ rows: [] }),
    sumCompletedCollections(pool, resolved.previousStart, resolved.previousEnd, branchScoped, bid),
  ]);

  const staffTargets = Number.isFinite(bid) ? await loadStaffPerformanceTargets(pool, bid) : null;
  const goalResolved = resolved.targetsApplicable && resolved.targetsBucket
    ? resolveActiveBranchGoal(staffTargets, {
      targetsBucket: resolved.targetsBucket,
      metric: 'cashCollected',
    })
    : { amount: null, period: null, fallback: false, label: null };
  const branchGoal = goalResolved.amount != null ? money(goalResolved.amount) : null;
  // Chart reference uses exact week goal only — monthly fallback would dwarf daily bars.
  const chartTarget = goalResolved.amount != null && !goalResolved.fallback
    ? money(goalResolved.amount)
    : null;

  const expected = await loadExpectedCollection(pool, {
    from: resolved.start,
    to: resolved.end,
    branchScoped,
    bid,
  });
  const branchExpected = money(expected.branchExpected);

  const daily = buildDailySeries(resolved.start, resolved.end, seriesRes.rows, {
    target: chartTarget,
  });
  const useWeekly = resolved.dayCount > 31;
  const series = useWeekly ? bucketCashSeriesByWeek(daily) : daily;
  const totalCollected = money(daily.reduce((s, d) => s + d.amount, 0));
  const avgDaily = resolved.dayCount > 0 ? money(totalCollected / resolved.dayCount) : 0;
  const trend = trendVsPrevious(totalCollected, prevCollected);
  const receivedPct = cashReceivedPct(totalCollected, branchExpected);

  const byMethod = methodRes.rows.map((r) => ({
    method: r.method || 'Other',
    amount: money(r.amount),
  }));

  const collectors = collectorsRes.rows.map((r) => {
    const slot = expected.collectors[String(r.id)] || { expected: 0, currentDue: 0, overdueCarriedIn: 0 };
    const collected = money(r.collected);
    return {
      id: String(r.id),
      name: r.name,
      status: r.status,
      branchId: r.branch_id != null ? String(r.branch_id) : null,
      branchName: r.branch_name || null,
      collected,
      expected: money(slot.expected),
      expectedCurrentDue: money(slot.currentDue),
      expectedOverdueCarriedIn: money(slot.overdueCarriedIn),
      cashReceivedPct: cashReceivedPct(collected, slot.expected),
      paymentCount: Number(r.payment_count) || 0,
      lastPaymentDate: r.last_payment_date ? String(r.last_payment_date).slice(0, 10) : null,
    };
  });

  const paymentCount = collectors.reduce((s, c) => s + (Number(c.paymentCount) || 0), 0);
  const avgPayment = paymentCount > 0 ? money(totalCollected / paymentCount) : 0;
  const activeDays = daily.filter((d) => (Number(d.amount) || 0) > 0);
  let peakDay = null;
  let lowestDay = null;
  for (const d of activeDays) {
    if (!peakDay || d.amount > peakDay.amount) peakDay = d;
    if (!lowestDay || d.amount < lowestDay.amount) lowestDay = d;
  }

  return {
    dateFrom: resolved.start,
    dateTo: resolved.end,
    preset: resolved.preset,
    periodLabel: resolved.rangeLabel,
    displayRange: resolved.displayRange,
    targetsApplicable: resolved.targetsApplicable,
    targetsBucket: resolved.targetsBucket,
    targetsNote: resolved.targetsNote,
    periodTarget: branchGoal,
    branchGoal,
    branchGoalPeriod: goalResolved.period,
    branchGoalFallback: Boolean(goalResolved.fallback),
    branchGoalLabel: goalResolved.label,
    chartGroupBy: useWeekly ? 'week' : 'day',
    daily,
    series,
    byMethod,
    collectors,
    staffIncluded: includeStaff,
    expectedCollection: {
      branchExpected,
      branchCurrentDue: money(expected.branchCurrentDue),
      branchOverdueCarriedIn: money(expected.branchOverdueCarriedIn),
      unassigned: expected.unassigned,
      excludedNoScheduleAccounts: expected.excludedNoScheduleAccounts,
      footnote: expected.footnote,
      cashReceivedPct: receivedPct,
    },
    summary: {
      totalCollected,
      avgDaily,
      avgPayment,
      paymentCount,
      peakDayAmount: peakDay ? money(peakDay.amount) : null,
      peakDay: peakDay?.day || null,
      lowestDayAmount: lowestDay ? money(lowestDay.amount) : null,
      lowestDay: lowestDay?.day || null,
      collectionRate: receivedPct,
      totalTarget: branchGoal,
      targetSet: branchGoal != null && !goalResolved.fallback,
      branchExpected,
      cashReceivedPct: receivedPct,
      trend,
      daysWithCollections: activeDays.length,
      branchGoalPeriod: goalResolved.period,
      branchGoalFallback: Boolean(goalResolved.fallback),
      branchGoalLabel: goalResolved.label,
    },
  };
}

/** includeStaff=false skips the per-sales-agent rows (see loadCollectionReport). */
export async function loadSalesReport(pool, { resolved, branchScoped, bid, includeStaff = true }) {
  const params = [resolved.start, resolved.end];
  let branchSql = '';
  if (branchScoped && bid != null) {
    params.push(bid);
    branchSql = 'AND c.branch_id = $3';
  }

  const [seriesRes, splitRes, agentsRes, prevSales, extremaRes] = await Promise.all([
    pool.query(
      `SELECT TO_CHAR(si.invoices_date, 'YYYY-MM-DD') AS day,
              COALESCE(SUM(si.total_amount), 0)::float AS amount,
              COUNT(*)::int AS invoices
       FROM sales_invoices si
       JOIN customers c ON c.customer_id = si.customer_id
       WHERE si.status = 'Confirmed'
         AND si.invoices_date >= $1::date AND si.invoices_date <= $2::date
         ${branchSql}
       GROUP BY si.invoices_date
       ORDER BY si.invoices_date`,
      params,
    ),
    pool.query(
      `SELECT
         COALESCE(SUM(si.total_amount) FILTER (
           WHERE LOWER(COALESCE(si.pay_type, '')) = 'full'
         ), 0)::float AS cash_amount,
         COALESCE(SUM(si.total_amount) FILTER (
           WHERE LOWER(COALESCE(si.pay_type, '')) IN ('installment', 'monthly')
         ), 0)::float AS credit_amount,
         COUNT(*) FILTER (
           WHERE LOWER(COALESCE(si.pay_type, '')) = 'full'
         )::int AS cash_invoices,
         COUNT(*) FILTER (
           WHERE LOWER(COALESCE(si.pay_type, '')) IN ('installment', 'monthly')
         )::int AS credit_invoices
       FROM sales_invoices si
       JOIN customers c ON c.customer_id = si.customer_id
       WHERE si.status = 'Confirmed'
         AND si.invoices_date >= $1::date AND si.invoices_date <= $2::date
         ${branchSql}`,
      params,
    ),
    includeStaff ? pool.query(
      `SELECT u.id,
              TRIM(u.first_name || ' ' || u.last_name) AS name,
              u.status,
              COALESCE(SUM(si.total_amount), 0)::float AS revenue,
              COUNT(si.sales_invoices_id)::int AS invoice_count,
              MAX(si.invoices_date)::text AS last_invoice_date
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
       LEFT JOIN sales_invoices si
         ON si.sales_agent_id = u.id
        AND si.status = 'Confirmed'
        AND si.invoices_date >= $1::date AND si.invoices_date <= $2::date
       LEFT JOIN customers c ON c.customer_id = si.customer_id
       WHERE r.slug = 'sales_staff'
         AND u.status = 'Active'
         ${branchScoped && bid != null ? 'AND u.branch_id = $3' : ''}
         ${branchScoped && bid != null ? 'AND (si.sales_invoices_id IS NULL OR c.branch_id = $3)' : ''}
       GROUP BY u.id, u.first_name, u.last_name, u.status
       ORDER BY revenue DESC, name ASC`,
      params,
    ) : Promise.resolve({ rows: [] }),
    sumConfirmedSales(pool, resolved.previousStart, resolved.previousEnd, branchScoped, bid),
    pool.query(
      `SELECT COALESCE(MIN(si.total_amount), 0)::float AS min_amount,
              COALESCE(MAX(si.total_amount), 0)::float AS max_amount
       FROM sales_invoices si
       JOIN customers c ON c.customer_id = si.customer_id
       WHERE si.status = 'Confirmed'
         AND si.invoices_date >= $1::date AND si.invoices_date <= $2::date
         ${branchSql}`,
      params,
    ),
  ]);

  const staffTargets = Number.isFinite(bid) ? await loadStaffPerformanceTargets(pool, bid) : null;
  const goalResolved = resolved.targetsApplicable && resolved.targetsBucket
    ? resolveActiveBranchGoal(staffTargets, {
      targetsBucket: resolved.targetsBucket,
      metric: 'salesRevenue',
    })
    : { amount: null, period: null, fallback: false, label: null };
  const periodTarget = goalResolved.amount != null ? money(goalResolved.amount) : null;
  const targetSet = periodTarget != null;
  const chartTarget = targetSet && !goalResolved.fallback ? periodTarget : null;

  const daily = buildDailySeries(resolved.start, resolved.end, seriesRes.rows.map((r) => ({
    day: r.day,
    amount: r.amount,
  })), { target: chartTarget });
  const invoiceByDay = new Map(seriesRes.rows.map((r) => [String(r.day).slice(0, 10), Number(r.invoices) || 0]));
  const weekly = daily.map((d) => ({
    day: d.day,
    actual: d.amount,
    amount: d.amount,
    target: d.target,
    invoices: invoiceByDay.get(d.day) || 0,
  }));
  const useWeekly = resolved.dayCount > 31;
  const series = useWeekly ? bucketCashSeriesByWeek(daily) : weekly.map((d) => ({ day: d.day, amount: d.amount }));

  const totalActual = money(weekly.reduce((s, d) => s + d.actual, 0));
  const totalInvoices = weekly.reduce((s, d) => s + d.invoices, 0);
  const avgInvoice = totalInvoices > 0 ? money(totalActual / totalInvoices) : 0;
  const avgDailySales = resolved.dayCount > 0 ? money(totalActual / resolved.dayCount) : 0;
  const largestInvoice = totalInvoices > 0 ? money(extremaRes.rows[0]?.max_amount) : null;
  const smallestInvoice = totalInvoices > 0 ? money(extremaRes.rows[0]?.min_amount) : null;
  const activeSalesDays = daily.filter((d) => (Number(d.amount) || 0) > 0);
  let peakSalesDay = null;
  let lowestSalesDay = null;
  for (const d of activeSalesDays) {
    if (!peakSalesDay || d.amount > peakSalesDay.amount) peakSalesDay = d;
    if (!lowestSalesDay || d.amount < lowestSalesDay.amount) lowestSalesDay = d;
  }
  const salesEfficiency = targetSet
    ? Math.round((totalActual / periodTarget) * 1000) / 10
    : null;
  const trend = trendVsPrevious(totalActual, prevSales.total);

  const split = splitRes.rows[0] || {};
  const cashAmount = money(split.cash_amount);
  const creditAmount = money(split.credit_amount);

  const agents = agentsRes.rows.map((r) => ({
    id: String(r.id),
    name: r.name,
    status: r.status,
    revenue: money(r.revenue),
    invoiceCount: Number(r.invoice_count) || 0,
    lastInvoiceDate: r.last_invoice_date ? String(r.last_invoice_date).slice(0, 10) : null,
  }));

  return {
    dateFrom: resolved.start,
    dateTo: resolved.end,
    preset: resolved.preset,
    periodLabel: resolved.rangeLabel,
    displayRange: resolved.displayRange,
    targetsApplicable: resolved.targetsApplicable,
    targetsBucket: resolved.targetsBucket,
    targetsNote: resolved.targetsNote,
    periodTarget: targetSet ? periodTarget : null,
    branchGoal: targetSet ? periodTarget : null,
    branchGoalPeriod: goalResolved.period,
    branchGoalFallback: Boolean(goalResolved.fallback),
    branchGoalLabel: goalResolved.label,
    chartGroupBy: useWeekly ? 'week' : 'day',
    weekly,
    daily: weekly,
    series,
    cashVsCredit: [
      { name: 'Cash', amount: cashAmount },
      { name: 'Credit', amount: creditAmount },
    ].filter((x) => x.amount > 0),
    agents,
    staffIncluded: includeStaff,
    summary: {
      totalActual,
      totalTarget: targetSet ? periodTarget : null,
      salesEfficiency,
      totalInvoices,
      avgInvoice,
      avgDaily: avgDailySales,
      largestInvoice,
      smallestInvoice,
      peakDayAmount: peakSalesDay ? money(peakSalesDay.amount) : null,
      peakDay: peakSalesDay?.day || null,
      lowestDayAmount: lowestSalesDay ? money(lowestSalesDay.amount) : null,
      lowestDay: lowestSalesDay?.day || null,
      cashAmount,
      creditAmount,
      cashSharePct: (cashAmount + creditAmount) > 0
        ? Math.round((cashAmount / (cashAmount + creditAmount)) * 1000) / 10
        : null,
      creditSharePct: (cashAmount + creditAmount) > 0
        ? Math.round((creditAmount / (cashAmount + creditAmount)) * 1000) / 10
        : null,
      targetSet: targetSet && !goalResolved.fallback,
      branchGoalPeriod: goalResolved.period,
      branchGoalFallback: Boolean(goalResolved.fallback),
      branchGoalLabel: goalResolved.label,
      trend,
    },
  };
}

/**
 * Open installment invoices as of $1 (the one definition of "portfolio"): shared by the delinquency report and the
 * per-branch active-account count, so both always agree. `branchSql` is an optional `AND c.branch_id = $n` clause.
 */
function openInstallmentInvoicesCte(branchSql = '') {
  return `
    WITH paid AS (
      SELECT sales_id, SUM(payment_amount)::float AS paid
      FROM credit_history
      WHERE sales_id IS NOT NULL
        AND transaction_date <= $1::date
      GROUP BY sales_id
    ),
    open_inv AS (
      SELECT
        si.sales_invoices_id,
        si.customer_id,
        si.due_date::date::text AS due_date,
        GREATEST(
          COALESCE(si.final_obligation, si.total_amount) - COALESCE(paid.paid, 0),
          0
        )::float AS remainder
      FROM sales_invoices si
      JOIN customers c ON c.customer_id = si.customer_id
      LEFT JOIN paid ON paid.sales_id = si.sales_invoices_id
      WHERE ${OPEN_STATUS}
        AND ${INSTALLMENT_PAY}
        AND COALESCE(si.invoices_date, si.due_date) <= $1::date
        AND COALESCE(paid.paid, 0) < COALESCE(si.final_obligation, si.total_amount)
        ${branchSql}
    )
  `;
}

/**
 * Active accounts per branch as of `asOf`: distinct customers (by customers.branch_id) with an open installment
 * balance. This is the account base behind the delinquency portfolio. Map key null = customers with no branch.
 */
export async function loadActiveAccountsByBranch(pool, { asOf }) {
  const res = await pool.query(
    `${openInstallmentInvoicesCte('')}
     SELECT c.branch_id, COUNT(DISTINCT oi.customer_id)::int AS accounts
     FROM open_inv oi
     JOIN customers c ON c.customer_id = oi.customer_id
     WHERE oi.remainder > 0
     GROUP BY c.branch_id`,
    [asOf],
  );
  const map = new Map();
  for (const r of res.rows) map.set(r.branch_id == null ? null : Number(r.branch_id), Number(r.accounts) || 0);
  return map;
}

/**
 * Delinquency as of resolved.end — installment/monthly only.
 */
export async function loadDelinquencyReport(pool, { resolved, branchScoped, bid }) {
  const asOf = resolved.end;
  const params = [asOf];
  let branchSql = '';
  if (branchScoped && bid != null) {
    params.push(bid);
    branchSql = 'AND c.branch_id = $2';
  }

  const openSql = openInstallmentInvoicesCte(branchSql);

  const [currentRes, prevRes] = await Promise.all([
    pool.query(
      `${openSql}
       SELECT
         oi.customer_id,
         oi.sales_invoices_id,
         oi.due_date,
         oi.remainder,
         TRIM(c.first_name || ' ' || c.last_name) AS customer_name,
         c.customer_code,
         t.territory_name,
         TRIM(am.first_name || ' ' || am.last_name) AS collector_name,
         am.id AS collector_id,
         TRIM(sa.first_name || ' ' || sa.last_name) AS sales_agent_name,
         sa.id AS sales_agent_id,
         c.branch_id,
         b.name AS branch_name,
         (
           SELECT MAX(ch.transaction_date)::text
           FROM credit_history ch
           WHERE ch.customer_id = c.customer_id
             AND ch.transaction_date <= $1::date
         ) AS last_payment_date
       FROM open_inv oi
       JOIN customers c ON c.customer_id = oi.customer_id
       LEFT JOIN territories t ON t.territory_id = c.territory_id
       LEFT JOIN users am ON am.id = c.account_manager_id
       LEFT JOIN users sa ON sa.id = c.assigned_sales_agent_id
       LEFT JOIN branches b ON b.id = c.branch_id
       WHERE oi.remainder > 0`,
      params,
    ),
    (async () => {
      const prevAsOf = resolved.previousEnd;
      const prevParams = [prevAsOf];
      let prevBranch = '';
      if (branchScoped && bid != null) {
        prevParams.push(bid);
        prevBranch = 'AND c.branch_id = $2';
      }
      const r = await pool.query(
        `WITH paid AS (
           SELECT sales_id, SUM(payment_amount)::float AS paid
           FROM credit_history
           WHERE sales_id IS NOT NULL AND transaction_date <= $1::date
           GROUP BY sales_id
         )
         SELECT COALESCE(SUM(
           GREATEST(COALESCE(si.final_obligation, si.total_amount) - COALESCE(paid.paid, 0), 0)
         ), 0)::float AS overdue_amount
         FROM sales_invoices si
         JOIN customers c ON c.customer_id = si.customer_id
         LEFT JOIN paid ON paid.sales_id = si.sales_invoices_id
         WHERE ${OPEN_STATUS}
           AND ${INSTALLMENT_PAY}
           AND si.due_date IS NOT NULL
           AND si.due_date < $1::date
           AND COALESCE(si.invoices_date, si.due_date) <= $1::date
           AND COALESCE(paid.paid, 0) < COALESCE(si.final_obligation, si.total_amount)
           ${prevBranch}`,
        prevParams,
      );
      return money(r.rows[0]?.overdue_amount);
    })(),
  ]);

  // Portfolio = all open installment remainders; overdue = past-due subset
  const byCustomer = new Map();
  let portfolio = 0;
  let overdueAmount = 0;

  for (const row of currentRes.rows) {
    const rem = money(row.remainder);
    portfolio += rem;
    const due = row.due_date ? String(row.due_date).slice(0, 10) : null;
    const isOverdue = due && due < asOf;
    if (!isOverdue) continue;
    overdueAmount += rem;
    const cid = Number(row.customer_id);
    let entry = byCustomer.get(cid);
    if (!entry) {
      entry = {
        customerId: String(cid),
        customerName: row.customer_name,
        customerCode: row.customer_code ? String(row.customer_code).trim() : null,
        collectorName: row.collector_name || '—',
        collectorId: row.collector_id != null ? String(row.collector_id) : null,
        salesAgentName: row.sales_agent_name || '—',
        salesAgentId: row.sales_agent_id != null ? String(row.sales_agent_id) : null,
        branchId: row.branch_id != null ? String(row.branch_id) : null,
        branchName: row.branch_name || 'Unassigned',
        territory: row.territory_name || '—',
        outstanding: 0,
        earliestDue: due,
        lastPaymentDate: row.last_payment_date ? String(row.last_payment_date).slice(0, 10) : null,
      };
      byCustomer.set(cid, entry);
    }
    entry.outstanding = money(entry.outstanding + rem);
    if (due && (!entry.earliestDue || due < entry.earliestDue)) entry.earliestDue = due;
    if (row.last_payment_date) {
      const lp = String(row.last_payment_date).slice(0, 10);
      if (!entry.lastPaymentDate || lp > entry.lastPaymentDate) entry.lastPaymentDate = lp;
    }
  }

  const agingTotals = { '1-30': 0, '31-60': 0, '61-90': 0, '90+': 0 };
  const agingCounts = { '1-30': 0, '31-60': 0, '61-90': 0, '90+': 0 };
  const baseAccounts = [...byCustomer.values()].map((e) => {
    const days = daysOverdueFromDueDate(asOf, e.earliestDue);
    const bucket = agingBucket(days) || '1-30';
    agingTotals[bucket] = money(agingTotals[bucket] + e.outstanding);
    agingCounts[bucket] += 1;
    return {
      ...e,
      daysOverdue: days,
      bucket,
    };
  });

  const explanationByCustomer = await loadOverdueExplanations(
    pool,
    baseAccounts.map((a) => a.customerId),
  );

  const accounts = baseAccounts.map((e) => {
    const far = explanationByCustomer.get(Number(e.customerId)) || null;
    const reason = explainOverdueAccount({
      activityType: far?.activityType,
      followUpReason: far?.followUpReason,
      lastPaymentDate: e.lastPaymentDate,
      daysOverdue: e.daysOverdue,
    });
    return {
      ...e,
      overdueReason: reason.label,
      overdueReasonCode: reason.code,
      overdueReasonDetail: far?.remarks || null,
      overdueReasonRecordedAt: far?.recordedAt || null,
      statusIndicator: classifyOverdueDays(Math.max(1, e.daysOverdue)),
    };
  }).sort((a, b) => (b.daysOverdue - a.daysOverdue) || a.customerName.localeCompare(b.customerName));

  const overdueAccounts = accounts.length;
  const parPct = portfolio > 0
    ? Math.round((overdueAmount / portfolio) * 1000) / 10
    : 0;
  const trend = trendVsPrevious(overdueAmount, prevRes);
  const dpdSum = accounts.reduce((s, a) => s + (Number(a.daysOverdue) || 0), 0);
  const avgDpd = overdueAccounts > 0 ? Math.round((dpdSum / overdueAccounts) * 10) / 10 : null;
  const maxDpd = overdueAccounts > 0
    ? Math.max(...accounts.map((a) => Number(a.daysOverdue) || 0))
    : null;
  const avgOverdueBalance = overdueAccounts > 0 ? money(overdueAmount / overdueAccounts) : 0;

  const aging = [
    { bucket: '1-30', amount: agingTotals['1-30'], accountCount: agingCounts['1-30'] },
    { bucket: '31-60', amount: agingTotals['31-60'], accountCount: agingCounts['31-60'] },
    { bucket: '61-90', amount: agingTotals['61-90'], accountCount: agingCounts['61-90'] },
    { bucket: '90+', amount: agingTotals['90+'], accountCount: agingCounts['90+'] },
  ];
  const agingAmountTotal = aging.reduce((s, a) => s + (Number(a.amount) || 0), 0);
  for (const row of aging) {
    row.sharePct = agingAmountTotal > 0
      ? Math.round(((Number(row.amount) || 0) / agingAmountTotal) * 1000) / 10
      : null;
  }

  return {
    dateFrom: resolved.start,
    dateTo: resolved.end,
    asOf,
    preset: resolved.preset,
    periodLabel: resolved.rangeLabel,
    displayRange: resolved.displayRange,
    snapshotNote: 'Aging and PAR are as of the end of the selected range (installment invoices only). Collector, territory and status are current values.',
    aging,
    accounts,
    summary: {
      overdueAmount: money(overdueAmount),
      overdueAccounts,
      portfolio: money(portfolio),
      portfolioAccounts: new Set(currentRes.rows.map((r) => Number(r.customer_id))).size,
      previousOverdueAmount: money(prevRes),
      parPct,
      trend,
      avgRate: parPct,
      avgDpd,
      maxDpd,
      avgOverdueBalance,
      currentOverdue: overdueAccounts,
      totalOverdue: overdueAccounts,
    },
    // keep shape for older UI while Step 3 replaces it
    delinquency: aging.map((a) => ({
      week: a.bucket,
      accounts: a.accountCount,
      rate: a.sharePct || 0,
      amount: a.amount,
    })),
  };
}

function emptyGeoBucket() {
  return {
    portfolioBalance: 0,
    overdueExposure: 0,
    portfolioAccounts: 0,
    overdueAccounts: 0,
    parPct: 0,
  };
}

function finalizeGeoBucket(bucket) {
  const portfolioBalance = money(bucket.portfolioBalance);
  const overdueExposure = money(bucket.overdueExposure);
  return {
    portfolioBalance,
    overdueExposure,
    portfolioAccounts: bucket.portfolioAccounts,
    overdueAccounts: bucket.overdueAccounts,
    activeAccounts: bucket.portfolioAccounts,
    parPct: portfolioBalance > 0
      ? Math.round((overdueExposure / portfolioBalance) * 1000) / 10
      : 0,
  };
}

/**
 * Same installment/monthly delinquency formula as loadDelinquencyReport, with
 * per-customer flags plus branch/territory aggregates for Field/Network maps.
 * Groups by customers.branch_id and customers.territory_id — no formula change.
 */
export async function loadDelinquencyMapMetrics(pool, { asOf, branchScoped = false, bid = null }) {
  const asOfDate = String(asOf || '').slice(0, 10);
  const params = [asOfDate];
  let branchSql = '';
  if (branchScoped && bid != null) {
    params.push(bid);
    branchSql = 'AND c.branch_id = $2';
  }

  const openSql = openInstallmentInvoicesCte(branchSql);
  const res = await pool.query(
    `${openSql}
     SELECT
       oi.customer_id,
       oi.due_date,
       oi.remainder,
       c.branch_id,
       c.territory_id,
       c.latitude,
       c.longitude
     FROM open_inv oi
     JOIN customers c ON c.customer_id = oi.customer_id
     WHERE oi.remainder > 0`,
    params,
  );

  const byCustomer = new Map();
  for (const row of res.rows) {
    const cid = String(row.customer_id);
    const rem = money(row.remainder);
    const due = row.due_date ? String(row.due_date).slice(0, 10) : null;
    const isOverdueInvoice = Boolean(due && due < asOfDate);
    let entry = byCustomer.get(cid);
    if (!entry) {
      entry = {
        customerId: cid,
        branchId: row.branch_id != null ? Number(row.branch_id) : null,
        territoryId: row.territory_id != null ? Number(row.territory_id) : null,
        portfolioBalance: 0,
        overdueExposure: 0,
        isOverdue: false,
        earliestDue: null,
        hasSavedLocation: validMapCoord(row.latitude, row.longitude),
      };
      byCustomer.set(cid, entry);
    }
    entry.portfolioBalance = money(entry.portfolioBalance + rem);
    if (isOverdueInvoice) {
      entry.overdueExposure = money(entry.overdueExposure + rem);
      entry.isOverdue = true;
      if (due && (!entry.earliestDue || due < entry.earliestDue)) entry.earliestDue = due;
    }
    if (!entry.hasSavedLocation && validMapCoord(row.latitude, row.longitude)) {
      entry.hasSavedLocation = true;
    }
  }

  const customers = [...byCustomer.values()].map((entry) => ({
    ...entry,
    daysOverdue: entry.isOverdue ? daysOverdueFromDueDate(asOfDate, entry.earliestDue) : 0,
  }));

  const byBranch = new Map();
  const byTerritory = new Map();
  let portfolioBalance = 0;
  let overdueExposure = 0;
  let overdueAccounts = 0;
  let overdueOnMap = 0;
  let overdueMissingLocation = 0;

  for (const entry of customers) {
    portfolioBalance = money(portfolioBalance + entry.portfolioBalance);
    if (entry.isOverdue) {
      overdueExposure = money(overdueExposure + entry.overdueExposure);
      overdueAccounts += 1;
      if (entry.hasSavedLocation) overdueOnMap += 1;
      else overdueMissingLocation += 1;
    }

    const branchKey = entry.branchId == null ? 'none' : String(entry.branchId);
    if (!byBranch.has(branchKey)) {
      byBranch.set(branchKey, {
        branchId: entry.branchId,
        customerIds: new Set(),
        overdueIds: new Set(),
        ...emptyGeoBucket(),
      });
    }
    const branchBucket = byBranch.get(branchKey);
    branchBucket.customerIds.add(entry.customerId);
    branchBucket.portfolioBalance = money(branchBucket.portfolioBalance + entry.portfolioBalance);
    if (entry.isOverdue) {
      branchBucket.overdueIds.add(entry.customerId);
      branchBucket.overdueExposure = money(branchBucket.overdueExposure + entry.overdueExposure);
    }

    const territoryKey = entry.territoryId == null
      ? `unassigned:${branchKey}`
      : String(entry.territoryId);
    if (!byTerritory.has(territoryKey)) {
      byTerritory.set(territoryKey, {
        territoryId: entry.territoryId,
        branchId: entry.branchId,
        customerIds: new Set(),
        overdueIds: new Set(),
        ...emptyGeoBucket(),
      });
    }
    const territoryBucket = byTerritory.get(territoryKey);
    territoryBucket.customerIds.add(entry.customerId);
    territoryBucket.portfolioBalance = money(territoryBucket.portfolioBalance + entry.portfolioBalance);
    if (entry.isOverdue) {
      territoryBucket.overdueIds.add(entry.customerId);
      territoryBucket.overdueExposure = money(territoryBucket.overdueExposure + entry.overdueExposure);
    }
  }

  const branches = [...byBranch.values()].map((bucket) => ({
    branchId: bucket.branchId,
    ...finalizeGeoBucket({
      portfolioBalance: bucket.portfolioBalance,
      overdueExposure: bucket.overdueExposure,
      portfolioAccounts: bucket.customerIds.size,
      overdueAccounts: bucket.overdueIds.size,
    }),
  }));

  const territories = [...byTerritory.values()].map((bucket) => ({
    territoryId: bucket.territoryId,
    branchId: bucket.branchId,
    ...finalizeGeoBucket({
      portfolioBalance: bucket.portfolioBalance,
      overdueExposure: bucket.overdueExposure,
      portfolioAccounts: bucket.customerIds.size,
      overdueAccounts: bucket.overdueIds.size,
    }),
  }));

  return {
    asOf: asOfDate,
    definition: 'Installment or monthly invoices only. Spot Cash and cancelled excluded. As of Manila calendar date.',
    customers,
    customerById: Object.fromEntries(customers.map((c) => [c.customerId, c])),
    branches,
    territories,
    summary: {
      portfolioBalance: money(portfolioBalance),
      overdueAmount: money(overdueExposure),
      overdueAccounts,
      portfolioAccounts: customers.length,
      parPct: portfolioBalance > 0
        ? Math.round((overdueExposure / portfolioBalance) * 1000) / 10
        : 0,
      overdueOnMap,
      overdueMissingLocation,
    },
  };
}

function validMapCoord(lat, lng) {
  const a = Number(lat);
  const b = Number(lng);
  return Number.isFinite(a) && Number.isFinite(b) && !(a === 0 && b === 0);
}

/** Sell-through = unitsSold / (unitsSold + onHand). Null when both are zero. */
export function sellThroughRate(unitsSold, unitsOnHand) {
  const sold = Number(unitsSold) || 0;
  const onHand = Number(unitsOnHand) || 0;
  if (sold <= 0 && onHand <= 0) return null;
  return Math.round((sold / (sold + onHand)) * 1000) / 10;
}

/** Collapse Critical into Low for the 3-bucket stock-status donut. */
export function stockStatusDonutBuckets(summary = {}) {
  return {
    sufficient: Number(summary.sufficient) || 0,
    low: (Number(summary.low) || 0) + (Number(summary.critical) || 0),
    outOfStock: Number(summary.outOfStock) || 0,
  };
}

/** Legend percentages that sum to 100 (largest remainder method). */
export function legendPercents(values) {
  const nums = (values || []).map((v) => Math.max(0, Number(v) || 0));
  const total = nums.reduce((s, n) => s + n, 0);
  if (total <= 0) return nums.map(() => 0);
  const raw = nums.map((n) => (n / total) * 100);
  const floored = raw.map((n) => Math.floor(n));
  let remain = 100 - floored.reduce((s, n) => s + n, 0);
  const order = raw
    .map((n, i) => ({ i, frac: n - floored[i] }))
    .sort((a, b) => b.frac - a.frac);
  const out = [...floored];
  for (let k = 0; k < order.length && remain > 0; k += 1) {
    out[order[k].i] += 1;
    remain -= 1;
  }
  return out;
}

export function sumStockValueByCategory(rows) {
  return money((rows || []).reduce((s, r) => s + (Number(r.amount) || 0), 0));
}

export async function loadInventoryReport(pool, { resolved, branchScoped, bid }) {
  const stockParams = branchScoped && bid != null ? [bid] : [];
  const stockWhere = branchScoped && bid != null ? 'WHERE bi.branch_id = $1' : '';
  const stockWherePlain = branchScoped && bid != null ? 'WHERE branch_id = $1' : '';

  // Movement queries: Confirmed only; date = si.invoices_date; branch = c.branch_id.
  const moveParams = [resolved.start, resolved.end];
  let moveBranchSql = '';
  if (branchScoped && bid != null) {
    moveParams.push(bid);
    moveBranchSql = 'AND c.branch_id = $3';
  }

  const [statusResult, itemsResult, valueResult, categoryResult, movementResult, unitsOnHandResult, headerRevenueResult] = await Promise.all([
    pool.query(
      `SELECT (${STOCK_STATUS_CASE_SQL}) AS stock_status, COUNT(*) AS count
       FROM branch_inventory
       ${stockWherePlain}
       GROUP BY 1`,
      stockParams,
    ),
    pool.query(
      `SELECT p.id AS product_id, p.name AS product_name, p.sku,
              COALESCE(pc.category_name, 'Uncategorized') AS category_name,
              bi.available_stock, bi.reorder_level,
              COALESCE(p.unit_price, 0)::float AS unit_price,
              (${STOCK_STATUS_CASE_SQL_BI}) AS status
       FROM branch_inventory bi
       JOIN products p ON p.id = bi.product_id
       LEFT JOIN product_categories pc ON pc.category_id = p.category_id
       ${stockWhere}
       ORDER BY p.name ASC`,
      stockParams,
    ),
    pool.query(
      `SELECT COALESCE(SUM(bi.available_stock * COALESCE(p.unit_price, 0)), 0)::float AS stock_value
       FROM branch_inventory bi
       JOIN products p ON p.id = bi.product_id
       ${stockWhere}`,
      stockParams,
    ),
    pool.query(
      `SELECT COALESCE(pc.category_name, 'Uncategorized') AS category_name,
              COALESCE(SUM(bi.available_stock * COALESCE(p.unit_price, 0)), 0)::float AS amount
       FROM branch_inventory bi
       JOIN products p ON p.id = bi.product_id
       LEFT JOIN product_categories pc ON pc.category_id = p.category_id
       ${stockWhere}
       GROUP BY 1
       ORDER BY amount DESC, category_name ASC`,
      stockParams,
    ),
    pool.query(
      `SELECT p.id AS product_id,
              p.name AS product_name,
              p.sku,
              COALESCE(pc.category_name, 'Uncategorized') AS category_name,
              COALESCE(SUM(sii.quantity), 0)::int AS units_sold,
              COALESCE(SUM(sii.line_total), 0)::float AS revenue
       FROM sales_invoice_items sii
       JOIN sales_invoices si ON si.sales_invoices_id = sii.invoices_id
       JOIN customers c ON c.customer_id = si.customer_id
       JOIN products p ON p.id = sii.product_id
       LEFT JOIN product_categories pc ON pc.category_id = p.category_id
       WHERE si.status = 'Confirmed'
         AND si.invoices_date >= $1::date
         AND si.invoices_date <= $2::date
         ${moveBranchSql}
       GROUP BY p.id, p.name, p.sku, pc.category_name`,
      moveParams,
    ),
    pool.query(
      `SELECT COALESCE(SUM(bi.available_stock), 0)::int AS units_on_hand
       FROM branch_inventory bi
       ${stockWherePlain}`,
      stockParams,
    ),
    pool.query(
      `SELECT COALESCE(SUM(si.total_amount), 0)::float AS header_revenue
       FROM sales_invoices si
       JOIN customers c ON c.customer_id = si.customer_id
       WHERE si.status = 'Confirmed'
         AND si.invoices_date >= $1::date
         AND si.invoices_date <= $2::date
         ${moveBranchSql}`,
      moveParams,
    ),
  ]);

  const summary = { sufficient: 0, low: 0, critical: 0, outOfStock: 0 };
  statusResult.rows.forEach((r) => {
    if (r.stock_status === 'Sufficient') summary.sufficient = Number(r.count);
    else if (r.stock_status === 'Low Stock') summary.low = Number(r.count);
    else if (r.stock_status === 'Out of Stock') summary.outOfStock = Number(r.count);
    else if (r.stock_status === 'Critical Stock') summary.critical = Number(r.count);
  });
  const totalProducts = Object.values(summary).reduce((a, b) => a + b, 0);
  const healthPct = inventoryHealthPercent(summary.sufficient, totalProducts);
  const alertsCount = stockAlertsCount(summary);
  const stockValue = money(valueResult.rows[0]?.stock_value);
  const byCategory = categoryResult.rows.map((r) => ({
    name: r.category_name || 'Uncategorized',
    amount: money(r.amount),
  }));
  const categoryTotal = sumStockValueByCategory(byCategory);

  const movementByProduct = new Map(
    movementResult.rows.map((r) => [
      String(r.product_id),
      {
        product_name: r.product_name,
        sku: r.sku,
        category: r.category_name || 'Uncategorized',
        unitsSold: Number(r.units_sold) || 0,
        revenue: money(r.revenue),
      },
    ]),
  );

  const items = itemsResult.rows.map((r) => {
    const move = movementByProduct.get(String(r.product_id)) || { unitsSold: 0, revenue: 0 };
    return {
      productId: String(r.product_id),
      product_name: r.product_name,
      sku: r.sku,
      category: r.category_name || 'Uncategorized',
      available_stock: Number(r.available_stock) || 0,
      reorder_level: Number(r.reorder_level) || 0,
      unit_price: money(r.unit_price),
      stock_value: money((Number(r.available_stock) || 0) * (Number(r.unit_price) || 0)),
      status: r.status,
      unitsSold: move.unitsSold,
      revenue: move.revenue,
    };
  });

  for (const [productId, move] of movementByProduct.entries()) {
    if (items.some((i) => i.productId === productId)) continue;
    items.push({
      productId,
      product_name: move.product_name,
      sku: move.sku,
      category: move.category,
      available_stock: 0,
      reorder_level: 0,
      unit_price: 0,
      stock_value: 0,
      status: 'Out of Stock',
      unitsSold: move.unitsSold,
      revenue: move.revenue,
    });
  }

  const unitsSoldTotal = [...movementByProduct.values()].reduce((s, m) => s + (Number(m.unitsSold) || 0), 0);
  const lineRevenueTotal = money(
    [...movementByProduct.values()].reduce((s, m) => s + (Number(m.revenue) || 0), 0),
  );
  const unitsOnHand = Number(unitsOnHandResult.rows[0]?.units_on_hand) || 0;
  const headerRevenue = money(headerRevenueResult.rows[0]?.header_revenue);
  const statusDonut = stockStatusDonutBuckets(summary);
  const lowStockItems = items.filter((i) => ['Low Stock', 'Critical Stock', 'Out of Stock'].includes(i.status));

  return {
    asOf: resolved.end,
    pointInTime: true,
    rangeNote: 'Units sold and revenue follow the date range. Stock value, on-hand and status are as of today.',
    dateFrom: resolved.start,
    dateTo: resolved.end,
    periodLabel: resolved.rangeLabel,
    displayRange: resolved.displayRange,
    invoiceDateField: 'si.invoices_date',
    branchScopeRule: 'customers.branch_id',
    summary,
    statusDonut,
    healthPct,
    stockValue,
    stockValueByCategory: byCategory,
    categoryTotal,
    unitsSold: unitsSoldTotal,
    unitsOnHand,
    sellThroughPct: sellThroughRate(unitsSoldTotal, unitsOnHand),
    avgStockValuePerSku: totalProducts > 0 ? money(stockValue / totalProducts) : 0,
    lineRevenueTotal,
    headerRevenue,
    revenueDifference: money(headerRevenue - lineRevenueTotal),
    lowStockItems,
    items,
    totalProducts,
    alertsCount,
    outOfStock: summary.outOfStock,
  };
}

export { resolveReportsRange, addManilaDays };
