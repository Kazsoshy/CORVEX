/**
 * Branch Manager / OM staff performance scorecard metrics.
 * Period-scoped, role-separated. Asia/Manila dates. No composite score.
 */
import { manilaDateString } from './sawCollection.js';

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
]);

const CONFIRMED_LEAVE_SQL = `
  EXISTS (
    SELECT 1
    FROM collector_unavailability cu
    WHERE cu.collector_id = fv.user_id
      AND cu.status = 'Confirmed'
      AND cu.start_date <= fv.scheduled_date
      AND cu.end_date >= fv.scheduled_date
  )
`;

export function staffPerformancePeriodRange(periodRaw) {
  const period = String(periodRaw || 'week').toLowerCase();
  const today = manilaDateString();
  if (period === 'month') {
    const [year, month] = today.split('-');
    return {
      period: 'month',
      start: `${year}-${month}-01`,
      end: today,
      label: 'This Month (to date)',
    };
  }
  const current = new Date(`${today}T12:00:00+08:00`);
  const day = current.getDay();
  const mondayOffset = day === 0 ? 6 : day - 1;
  current.setDate(current.getDate() - mondayOffset);
  return {
    period: 'week',
    start: manilaDateString(current),
    end: today,
    label: 'This Week (to date)',
  };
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
 * @param {{ branchScoped: boolean, bid: number|null, period?: string, sort?: string }} opts
 */
export async function loadStaffPerformance(pool, opts) {
  const { branchScoped, bid } = opts;
  const range = staffPerformancePeriodRange(opts.period);
  const today = manilaDateString();

  const staffResult = await pool.query(
    `SELECT u.id, u.first_name, u.last_name, u.status, u.employee_id,
            u.branch_id, b.name AS branch_name,
            r.slug AS role_slug
     FROM users u
     JOIN roles r ON u.role_id = r.role_id
     LEFT JOIN branches b ON b.id = u.branch_id
     WHERE r.slug IN ('collector', 'sales_staff')
       AND COALESCE(u.status, 'Active') = 'Active'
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
  assignRanks(collectors, (row) => row.hasAssignments);
  assignRanks(salesAgents, (row) => row.hasAssignments);

  return {
    period: range.period,
    periodLabel: range.label,
    dateFrom: range.start,
    dateTo: range.end,
    branchScoped,
    branchId: bid ?? null,
    collectors,
    salesAgents,
    summary: {
      collectorCount: collectors.length,
      collectorsWithAssignments: collectors.filter((c) => c.hasAssignments).length,
      totalCollected: collectors.reduce((sum, c) => sum + (Number(c.collectedAmount) || 0), 0),
      salesAgentCount: salesAgents.length,
      salesWithAssignments: salesAgents.filter((a) => a.hasAssignments).length,
      totalConfirmedRevenue: salesAgents.reduce((sum, a) => sum + (Number(a.confirmedRevenue) || 0), 0),
    },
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
         WHERE fv.status IN ('Pending', 'Completed')
           AND NOT (${CONFIRMED_LEAVE_SQL})
       )::int AS valid_assigned,
       COUNT(*) FILTER (
         WHERE fv.status = 'Completed'
           AND NOT (${CONFIRMED_LEAVE_SQL})
           AND fv.visit_outcome = ANY($${productiveIdx}::text[])
       )::int AS productive,
       COUNT(*) FILTER (
         WHERE fv.status = 'Completed'
           AND NOT (${CONFIRMED_LEAVE_SQL})
           AND (
             fv.visit_outcome = ANY($${workedIdx}::text[])
             OR EXISTS (
               SELECT 1 FROM field_activity_reports far
               WHERE far.visit_id = fv.visit_id
                 AND far.user_id = fv.user_id
                 AND far.activity_type = 'Customer Refused'
                 AND COALESCE(far.is_superseded, false) = false
             )
           )
       )::int AS worked_no_cash,
       COUNT(*) FILTER (
         WHERE fv.status = 'Completed'
           AND NOT (${CONFIRMED_LEAVE_SQL})
           AND COALESCE(fv.visit_outcome, '') <> ALL($${productiveIdx}::text[])
           AND COALESCE(fv.visit_outcome, '') <> ALL($${workedIdx}::text[])
           AND NOT EXISTS (
             SELECT 1 FROM field_activity_reports far
             WHERE far.visit_id = fv.visit_id
               AND far.user_id = fv.user_id
               AND far.activity_type = 'Customer Refused'
               AND COALESCE(far.is_superseded, false) = false
           )
       )::int AS other_closes,
       COUNT(*) FILTER (
         WHERE fv.status = 'Pending'
           AND fv.scheduled_date < $4::date
           AND NOT (${CONFIRMED_LEAVE_SQL})
       )::int AS missed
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
    `SELECT COALESCE(SUM(cp.amount), 0)::float AS collected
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
       COUNT(*) FILTER (WHERE far.follow_up_status = 'broken')::int AS broken
     FROM field_activity_reports far
     LEFT JOIN customers c ON c.customer_id = far.customer_id
     WHERE far.user_id = $1
       AND far.follow_up_reason = 'ptp'
       AND COALESCE(far.is_superseded, false) = false
       AND far.promise_date IS NOT NULL
       AND far.promise_date >= $2::date
       AND far.promise_date <= $3::date
       AND far.follow_up_status IN ('kept', 'broken')
       ${branchScoped ? 'AND c.branch_id = $4' : ''}`,
    ptpParams
  );

  const validAssigned = Number(visits.rows[0]?.valid_assigned) || 0;
  const productive = Number(visits.rows[0]?.productive) || 0;
  const workedNoCash = Number(visits.rows[0]?.worked_no_cash) || 0;
  const otherCloses = Number(visits.rows[0]?.other_closes) || 0;
  const missed = Number(visits.rows[0]?.missed) || 0;
  const collected = Number(payments.rows[0]?.collected) || 0;
  const leaveDaysExcluded = Number(leaveRes.rows[0]?.leave_days) || 0;
  const kept = Number(ptp.rows[0]?.kept) || 0;
  const broken = Number(ptp.rows[0]?.broken) || 0;
  const promisesDue = kept + broken;
  const hasAssignments = validAssigned > 0;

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
    leaveDaysExcluded,
    promisesKept: kept,
    promisesBroken: broken,
    promisesDue,
    promisesKeptRate: pctOrNull(kept, promisesDue),
    // Legacy aliases for older UI until Step 3
    visitCompletion: pctOrNull(productive, validAssigned),
    visitsCompleted: productive,
    rank: null,
  };
}

async function buildSalesAgentMetrics(pool, u, range, today, branchScoped, bid) {
  const visitParams = [u.id, range.start, range.end, today];
  let visitBranchSql = '';
  if (branchScoped) {
    visitParams.push(bid);
    visitBranchSql = 'AND c.branch_id = $5';
  }

  const visits = await pool.query(
    `SELECT
       COUNT(*) FILTER (
         WHERE fv.status IN ('Pending', 'Completed')
       )::int AS valid_assigned,
       COUNT(*) FILTER (WHERE fv.status = 'Completed')::int AS completed
     FROM field_visits fv
     JOIN customers c ON c.customer_id = fv.customer_id
     WHERE fv.user_id = $1
       AND fv.visit_type = 'Sales'
       AND fv.scheduled_date >= $2::date
       AND fv.scheduled_date <= $3::date
       ${visitBranchSql}`,
    visitParams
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
       COUNT(*)::int AS invoice_count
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

  const validAssigned = Number(visits.rows[0]?.valid_assigned) || 0;
  const completed = Number(visits.rows[0]?.completed) || 0;
  const confirmedRevenue = Number(invoices.rows[0]?.revenue) || 0;
  const invoiceCount = Number(invoices.rows[0]?.invoice_count) || 0;
  const newCust = Number(newCustomers.rows[0]?.count) || 0;
  const hasSalesVisits = validAssigned > 0;
  const hasAssignments = hasSalesVisits || confirmedRevenue > 0 || newCust > 0 || invoiceCount > 0;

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

export function sortCollectors(rows, sortKey = 'collected') {
  const key = String(sortKey || 'collected').toLowerCase();
  rows.sort((a, b) => {
    if (Boolean(a.hasAssignments) !== Boolean(b.hasAssignments)) {
      return a.hasAssignments ? -1 : 1;
    }
    if (key === 'productive') {
      const byRate = compareNullablePctDesc(a.productiveVisitRate, b.productiveVisitRate);
      if (byRate !== 0) return byRate;
    } else if (key === 'missed') {
      if (a.missedVisits !== b.missedVisits) return a.missedVisits - b.missedVisits;
    } else if (key === 'promises') {
      const byPtp = compareNullablePctDesc(a.promisesKeptRate, b.promisesKeptRate);
      if (byPtp !== 0) return byPtp;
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
    } else if (key === 'completion') {
      const byCompletion = compareNullablePctDesc(a.visitCompletion, b.visitCompletion);
      if (byCompletion !== 0) return byCompletion;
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
