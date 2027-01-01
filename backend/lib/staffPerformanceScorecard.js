/**
 * BM staff performance scorecard detail (period visits / payments / promises / leave).
 * Aggregates come from loadStaffPerformance so list and scorecard stay aligned.
 */
import { manilaDateString } from './sawCollection.js';
import {
  PRODUCTIVE_OUTCOMES,
  WORKED_NO_CASH_OUTCOMES,
  eachManilaDateInclusive,
  loadStaffPerformance,
  resolveStaffPerformanceRange,
} from './staffPerformance.js';
import { loadStaffPerformanceTargets } from './staffPerformanceTargets.js';
import { COUNTED_VISIT_SQL, DONE_FIELD_VISIT_STATUSES, OPEN_FIELD_VISIT_STATUSES } from './fieldVisitStatuses.js';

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

function staffName(row) {
  return `${row.first_name || ''} ${row.last_name || ''}`.trim() || 'Staff';
}

function customerName(row) {
  const name = `${row.customer_first_name || ''} ${row.customer_last_name || ''}`.trim();
  return name || 'Customer';
}

async function loadStaffUser(pool, staffId, roleSlug, branchScoped, bid) {
  const params = [staffId, roleSlug];
  let branchSql = '';
  if (branchScoped) {
    params.push(bid);
    branchSql = 'AND u.branch_id = $3';
  }
  const result = await pool.query(
    `SELECT u.id, u.first_name, u.last_name, u.employee_id, u.branch_id, u.status,
            b.name AS branch_name, r.slug AS role_slug
     FROM users u
     JOIN roles r ON u.role_id = r.role_id
     LEFT JOIN branches b ON b.id = u.branch_id
     WHERE u.id = $1
       AND r.slug = $2
       AND COALESCE(u.status, 'Active') = 'Active'
       ${branchSql}
     LIMIT 1`,
    params
  );
  return result.rows[0] || null;
}

async function loadStaffCashSeries(pool, staffId, range, branchScoped, bid) {
  const params = [staffId, range.start, range.end];
  let branchSql = '';
  if (branchScoped && bid != null) {
    params.push(bid);
    branchSql = 'AND c.branch_id = $4';
  }
  const result = await pool.query(
    `SELECT cp.payment_date::text AS day,
            COALESCE(SUM(cp.amount), 0)::float AS amount
     FROM collection_payment cp
     JOIN customers c ON c.customer_id = cp.customer_id
     WHERE cp.collector_id = $1
       AND cp.status = 'Completed'
       AND cp.payment_date >= $2::date
       AND cp.payment_date <= $3::date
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

function visitResultLabel({
  status,
  visitOutcome,
  onLeave,
  scheduledDate,
  today,
  refusedFar,
}) {
  if (onLeave) return 'Excluded — approved leave';
  if (DONE_FIELD_VISIT_STATUSES.includes(status)) {
    const outcome = String(visitOutcome || '').trim();
    if (PRODUCTIVE_OUTCOMES.includes(outcome)) return outcome || 'Collected';
    if (WORKED_NO_CASH_OUTCOMES.includes(outcome) || refusedFar) {
      if (refusedFar && !WORKED_NO_CASH_OUTCOMES.includes(outcome)) return 'Customer Refused';
      return outcome || 'Visited, no payment';
    }
    return outcome || 'Closed';
  }
  if (OPEN_FIELD_VISIT_STATUSES.includes(status) && scheduledDate < today) return 'Missed';
  if (OPEN_FIELD_VISIT_STATUSES.includes(status)) return status;
  return status || '—';
}

async function loadCollectorVisits(pool, staffId, range, today, branchScoped, bid) {
  const params = [staffId, range.start, range.end];
  let branchSql = '';
  if (branchScoped) {
    params.push(bid);
    branchSql = 'AND c.branch_id = $4';
  }
  const result = await pool.query(
    `SELECT fv.visit_id,
            fv.scheduled_date::text AS scheduled_date,
            fv.status,
            fv.visit_outcome,
            c.customer_id,
            c.first_name AS customer_first_name,
            c.last_name AS customer_last_name,
            (${CONFIRMED_LEAVE_SQL}) AS on_leave,
            EXISTS (
              SELECT 1 FROM field_activity_reports far
              WHERE far.visit_id = fv.visit_id
                AND far.user_id = fv.user_id
                AND far.activity_type = 'Customer Refused'
                AND COALESCE(far.is_superseded, false) = false
            ) AS refused_far
     FROM field_visits fv
     JOIN customers c ON c.customer_id = fv.customer_id
     WHERE fv.user_id = $1
       AND fv.visit_type = 'Collection'
       AND fv.scheduled_date >= $2::date
       AND fv.scheduled_date <= $3::date
       AND fv.status IN (${COUNTED_VISIT_SQL})
       ${branchSql}
     ORDER BY fv.scheduled_date ASC, fv.visit_id ASC`,
    params
  );
  return result.rows.map((row) => ({
    visitId: row.visit_id,
    customerId: row.customer_id,
    customerName: customerName(row),
    scheduledDate: String(row.scheduled_date).slice(0, 10),
    result: visitResultLabel({
      status: row.status,
      visitOutcome: row.visit_outcome,
      onLeave: Boolean(row.on_leave),
      scheduledDate: String(row.scheduled_date).slice(0, 10),
      today,
      refusedFar: Boolean(row.refused_far),
    }),
    status: row.status,
  }));
}

async function loadSalesVisits(pool, staffId, range, branchScoped, bid) {
  const params = [staffId, range.start, range.end];
  let branchSql = '';
  if (branchScoped) {
    params.push(bid);
    branchSql = 'AND c.branch_id = $4';
  }
  const result = await pool.query(
    `SELECT fv.visit_id,
            fv.scheduled_date::text AS scheduled_date,
            fv.status,
            fv.visit_outcome,
            c.customer_id,
            c.first_name AS customer_first_name,
            c.last_name AS customer_last_name
     FROM field_visits fv
     JOIN customers c ON c.customer_id = fv.customer_id
     WHERE fv.user_id = $1
       AND fv.visit_type = 'Sales'
       AND fv.scheduled_date >= $2::date
       AND fv.scheduled_date <= $3::date
       AND fv.status IN (${COUNTED_VISIT_SQL})
       ${branchSql}
     ORDER BY fv.scheduled_date ASC, fv.visit_id ASC`,
    params
  );
  return result.rows.map((row) => ({
    visitId: row.visit_id,
    customerId: row.customer_id,
    customerName: customerName(row),
    scheduledDate: String(row.scheduled_date).slice(0, 10),
    result: DONE_FIELD_VISIT_STATUSES.includes(row.status)
      ? (String(row.visit_outcome || '').trim() || row.status)
      : (row.status || 'Pending'),
    status: row.status,
  }));
}

async function loadCollectorPayments(pool, staffId, range, branchScoped, bid) {
  const params = [staffId, range.start, range.end];
  let branchSql = '';
  if (branchScoped) {
    params.push(bid);
    branchSql = 'AND c.branch_id = $4';
  }
  const result = await pool.query(
    `SELECT cp.collectionpayment_id,
            COALESCE(dr.receipt_number, cp.receipt_number) AS receipt_number,
            cp.amount::float AS amount,
            COALESCE(pm.method_name, '—') AS payment_method,
            cp.payment_date::text AS payment_date,
            c.customer_id,
            c.first_name AS customer_first_name,
            c.last_name AS customer_last_name
     FROM collection_payment cp
     JOIN customers c ON c.customer_id = cp.customer_id
     LEFT JOIN payment_methods pm ON pm.payment_method_id = cp.payment_method_id
     LEFT JOIN digital_receipts dr ON dr.collection_id = cp.collectionpayment_id
     WHERE cp.collector_id = $1
       AND cp.status = 'Completed'
       AND cp.payment_date >= $2::date
       AND cp.payment_date <= $3::date
       ${branchSql}
     ORDER BY cp.payment_date ASC, cp.collectionpayment_id ASC`,
    params
  );
  return result.rows.map((row) => ({
    paymentId: row.collectionpayment_id,
    receiptNumber: row.receipt_number || '—',
    amount: Number(row.amount) || 0,
    method: row.payment_method || '—',
    paymentDate: String(row.payment_date).slice(0, 10),
    customerId: row.customer_id,
    customerName: customerName(row),
  }));
}

async function loadPromises(pool, staffId, range, branchScoped, bid) {
  const params = [staffId, range.start, range.end];
  let branchSql = '';
  if (branchScoped) {
    params.push(bid);
    branchSql = 'AND c.branch_id = $4';
  }
  const result = await pool.query(
    `SELECT far.report_id,
            far.promise_date::text AS promise_date,
            far.follow_up_status,
            c.customer_id,
            c.first_name AS customer_first_name,
            c.last_name AS customer_last_name
     FROM field_activity_reports far
     LEFT JOIN customers c ON c.customer_id = far.customer_id
     WHERE far.user_id = $1
       AND far.follow_up_reason = 'ptp'
       AND COALESCE(far.is_superseded, false) = false
       AND far.promise_date IS NOT NULL
       AND far.promise_date >= $2::date
       AND far.promise_date <= $3::date
       ${branchSql}
     ORDER BY far.promise_date ASC, far.report_id ASC`,
    params
  );
  return result.rows.map((row) => {
    const status = String(row.follow_up_status || '').toLowerCase();
    let resultLabel = 'Open';
    if (status === 'kept') resultLabel = 'Kept';
    else if (status === 'broken') resultLabel = 'Broken';
    return {
      reportId: row.report_id,
      customerId: row.customer_id,
      customerName: customerName(row),
      promiseDate: String(row.promise_date).slice(0, 10),
      result: resultLabel,
    };
  });
}

async function loadLeaveDays(pool, staffId, range, branchScoped, bid) {
  const params = [staffId, range.start, range.end];
  let branchSql = '';
  if (branchScoped) {
    params.push(bid);
    branchSql = 'AND cu.branch_id = $4';
  }
  const result = await pool.query(
    `SELECT days.day::text AS day, cu.reason
     FROM (
       SELECT d::date AS day
       FROM generate_series($2::date, $3::date, '1 day'::interval) d
     ) days
     JOIN collector_unavailability cu
       ON cu.collector_id = $1
      AND cu.status = 'Confirmed'
      AND cu.start_date <= days.day
      AND cu.end_date >= days.day
      ${branchSql}
     ORDER BY days.day ASC`,
    params
  );
  return result.rows.map((row) => ({
    day: String(row.day).slice(0, 10),
    reason: row.reason || null,
  }));
}

async function loadCoverDays(pool, staffId, range, branchScoped, bid) {
  const params = [staffId, range.start, range.end];
  let branchSql = '';
  if (branchScoped) {
    params.push(bid);
    branchSql = 'AND cbc.branch_id = $4';
  }
  const result = await pool.query(
    `SELECT days.day::text AS day,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.full_name, 'Collector') AS covering_collector_name,
            cbc.start_date::text AS start_date,
            cbc.end_date::text AS end_date
     FROM (
       SELECT d::date AS day
       FROM generate_series($2::date, $3::date, '1 day'::interval) d
     ) days
     JOIN collector_book_coverage cbc
       ON cbc.primary_collector_id = $1
      AND cbc.status = 'Active'
      AND cbc.start_date <= days.day
      AND cbc.end_date >= days.day
      ${branchSql}
     JOIN users u ON u.id = cbc.covering_collector_id
     ORDER BY days.day ASC`,
    params
  );
  return result.rows.map((row) => ({
    day: String(row.day).slice(0, 10),
    coveringCollectorName: row.covering_collector_name,
    startDate: String(row.start_date).slice(0, 10),
    endDate: String(row.end_date).slice(0, 10),
  }));
}

function buildCollectorVerdict(metrics) {
  const collected = Number(metrics.collectedAmount) || 0;
  const done = Number(metrics.productiveVisits) || 0;
  const assigned = Number(metrics.visitsAssigned) || 0;
  const missed = Number(metrics.missedVisits) || 0;
  if (!metrics.hasAssignments) {
    return `This period: PHP ${collected.toFixed(2)} collected, no assignments.`;
  }
  return `This period: PHP ${collected.toFixed(2)} collected, ${done} of ${assigned} visits done, ${missed} missed.`;
}

function buildSalesVerdict(metrics) {
  const revenue = Number(metrics.confirmedRevenue) || 0;
  const invoices = Number(metrics.invoiceCount) || 0;
  const customers = Number(metrics.newCustomers) || 0;
  const prospects = Number(metrics.prospectVisits) || 0;
  const reports = Number(metrics.fieldActivitiesCompleted) || 0;
  return `This period: PHP ${revenue.toFixed(2)} confirmed revenue, ${invoices} invoice${invoices === 1 ? '' : 's'}, ${customers} new customer${customers === 1 ? '' : 's'}, ${prospects} prospect${prospects === 1 ? '' : 's'} visited, ${reports} field report${reports === 1 ? '' : 's'}.`;
}

/**
 * @param {import('pg').Pool} pool
 * @param {{ role: 'collector'|'sales', staffId: number, branchScoped: boolean, bid: number|null, period?: string }} opts
 */
export async function loadStaffPerformanceScorecard(pool, opts) {
  const role = opts.role === 'sales' ? 'sales' : 'collector';
  const roleSlug = role === 'sales' ? 'sales_staff' : 'collector';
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
  const staffId = Number(opts.staffId);
  // The caller's own scope: false for the OM / Super Admin (no branch of their own).
  const callerScoped = opts.branchScoped;
  let { branchScoped, bid } = opts;

  const user = await loadStaffUser(pool, staffId, roleSlug, branchScoped, bid);
  if (!user) {
    const err = new Error('Staff member not found in this branch.');
    err.status = 404;
    throw err;
  }
  if (!branchScoped && user.branch_id != null) {
    // OM / Super Admin: show this person exactly as their own Branch Manager sees them (their branch's customers and
    // staff only) instead of scanning every branch. A branch the caller carried in the link must match the person's.
    if (opts.expectBranchId != null && Number(opts.expectBranchId) !== Number(user.branch_id)) {
      const err = new Error('Staff member not found in this branch.');
      err.status = 404;
      throw err;
    }
    branchScoped = true;
    bid = Number(user.branch_id);
  }

  const list = await loadStaffPerformance(pool, {
    branchScoped,
    bid,
    from: resolved.start,
    to: resolved.end,
    preset: 'custom',
    status: 'active',
  });
  // a read by the OM / Super Admin never writes back (the legacy goal clean-up stays a Branch Manager read)
  const targets = bid != null
    ? await loadStaffPerformanceTargets(pool, bid, { persistLegacyClear: Boolean(callerScoped) })
    : null;
  const periodTargets = resolved.targetsApplicable && resolved.targetsBucket
    ? (targets?.[resolved.targetsBucket] || null)
    : null;

  if (role === 'collector') {
    const metrics = (list.collectors || []).find((c) => String(c.id) === String(user.id)) || {
      hasAssignments: false,
      collectedAmount: 0,
      visitsAssigned: 0,
      productiveVisits: 0,
      workedNoCash: 0,
      missedVisits: 0,
      leaveDaysExcluded: 0,
      promisesKept: 0,
      promisesBroken: 0,
      promisesDue: 0,
    };
    const [visits, payments, promises, leaveDays, coverDays, cashSeries] = await Promise.all([
      loadCollectorVisits(pool, staffId, range, today, branchScoped, bid),
      loadCollectorPayments(pool, staffId, range, branchScoped, bid),
      loadPromises(pool, staffId, range, branchScoped, bid),
      loadLeaveDays(pool, staffId, range, branchScoped, bid),
      loadCoverDays(pool, staffId, range, branchScoped, bid),
      loadStaffCashSeries(pool, staffId, range, branchScoped, bid),
    ]);

    return {
      role: 'collector',
      staff: {
        id: String(user.id),
        name: staffName(user),
        employeeCode: user.employee_id || null,
        branchId: user.branch_id ?? null,
        branchName: user.branch_name || null,
      },
      period: range.period,
      periodLabel: resolved.rangeLabel,
      preset: resolved.preset,
      dateFrom: range.start,
      dateTo: range.end,
      displayRange: resolved.displayRange,
      targetsApplicable: resolved.targetsApplicable,
      periodTargets,
      metrics,
      verdict: buildCollectorVerdict(metrics),
      cashSeries,
      visits,
      payments,
      promises,
      availability: {
        leaveDays,
        coverDays,
        leaveDaysExcluded: leaveDays.length,
        coverDaysCount: coverDays.length,
      },
    };
  }

  const metrics = (list.salesAgents || []).find((a) => String(a.id) === String(user.id)) || {
    hasAssignments: false,
    confirmedRevenue: 0,
    invoiceCount: 0,
    newCustomers: 0,
    visitsAssigned: 0,
    visitsCompleted: 0,
    hasSalesVisits: false,
  };
  const visits = await loadSalesVisits(pool, staffId, range, branchScoped, bid);

  return {
    role: 'sales',
    staff: {
      id: String(user.id),
      name: staffName(user),
      employeeCode: user.employee_id || null,
      branchId: user.branch_id ?? null,
      branchName: user.branch_name || null,
    },
    period: range.period,
    periodLabel: resolved.rangeLabel,
    preset: resolved.preset,
    dateFrom: range.start,
    dateTo: range.end,
    displayRange: resolved.displayRange,
    targetsApplicable: resolved.targetsApplicable,
    periodTargets,
    metrics,
    verdict: buildSalesVerdict(metrics),
    cashSeries: [],
    visits,
    payments: [],
    promises: [],
    availability: {
      leaveDays: [],
      coverDays: [],
      leaveDaysExcluded: 0,
      coverDaysCount: 0,
    },
  };
}
