/**
 * Previous-period and "usual (last 3 completed weeks/months)" rates
 * for productive visits % and promises kept %.
 */
import { manilaDateString } from './sawCollection.js';
import { COUNTED_VISIT_SQL, DONE_VISIT_SQL } from './fieldVisitStatuses.js';

/** Keep in sync with staffPerformance.js PRODUCTIVE_OUTCOMES (avoid circular import). */
const PRODUCTIVE_OUTCOMES = ['Collected', 'Partial', 'Early Settlement'];

function addManilaDays(isoDate, days) {
  const d = new Date(`${isoDate}T12:00:00+08:00`);
  d.setDate(d.getDate() + days);
  return manilaDateString(d);
}

function mondayOf(iso) {
  const d = new Date(`${iso}T12:00:00+08:00`);
  const day = d.getDay();
  const offset = day === 0 ? -6 : 1 - day;
  return addManilaDays(iso, offset);
}

function startOfMonth(iso) {
  return `${String(iso).slice(0, 7)}-01`;
}

function inclusiveDayCount(start, end) {
  const a = new Date(`${start}T12:00:00+08:00`).getTime();
  const b = new Date(`${end}T12:00:00+08:00`).getTime();
  return Math.floor((b - a) / 86400000) + 1;
}

const CONFIRMED_LEAVE_SQL = `
  EXISTS (
    SELECT 1 FROM collector_unavailability cu
    WHERE cu.collector_id = fv.user_id
      AND cu.status = 'Confirmed'
      AND cu.start_date <= fv.scheduled_date
      AND cu.end_date >= fv.scheduled_date
  )
`;

/**
 * Three completed calendar weeks ending before the week that contains `beforeDate`.
 * Each week is Mon–Sun.
 */
export function lastCompletedWeeks(beforeDate, count = 3) {
  const todayAnchor = String(beforeDate).slice(0, 10);
  let cursorMonday = mondayOf(todayAnchor);
  // Move to previous week's Monday
  cursorMonday = addManilaDays(cursorMonday, -7);
  const periods = [];
  for (let i = 0; i < count; i += 1) {
    const start = cursorMonday;
    const end = addManilaDays(start, 6);
    periods.push({ start, end });
    cursorMonday = addManilaDays(cursorMonday, -7);
  }
  return periods;
}

/** Three completed calendar months ending before the month of `beforeDate`. */
export function lastCompletedMonths(beforeDate, count = 3) {
  const monthStart = startOfMonth(String(beforeDate).slice(0, 10));
  let end = addManilaDays(monthStart, -1); // last day of previous month
  const periods = [];
  for (let i = 0; i < count; i += 1) {
    const start = startOfMonth(end);
    periods.push({ start, end });
    end = addManilaDays(start, -1);
  }
  return periods;
}

export function usualPeriodsForPreset(preset, today = manilaDateString()) {
  const key = String(preset || '').toLowerCase();
  if (key === 'this_week' || key === 'week') {
    return { kind: 'week', periods: lastCompletedWeeks(today, 3) };
  }
  if (key === 'this_month' || key === 'month' || key === 'last_month') {
    return { kind: 'month', periods: lastCompletedMonths(today, 3) };
  }
  return { kind: null, periods: [] };
}

async function loadCollectorVisitPromiseRates(pool, {
  collectorId,
  start,
  end,
  branchScoped,
  bid,
}) {
  const visitParams = [collectorId, start, end];
  let branchSql = '';
  if (branchScoped && bid != null) {
    visitParams.push(bid);
    branchSql = 'AND c.branch_id = $4';
  }
  const productiveList = PRODUCTIVE_OUTCOMES.map((o) => `'${o.replace(/'/g, "''")}'`).join(', ');
  const visits = await pool.query(
    `SELECT
       COUNT(*) FILTER (
         WHERE fv.status IN (${COUNTED_VISIT_SQL}) AND NOT (${CONFIRMED_LEAVE_SQL})
       )::int AS valid_assigned,
       COUNT(*) FILTER (
         WHERE fv.status IN (${DONE_VISIT_SQL})
           AND fv.visit_outcome IN (${productiveList})
           AND NOT (${CONFIRMED_LEAVE_SQL})
       )::int AS productive
     FROM field_visits fv
     JOIN customers c ON c.customer_id = fv.customer_id
     WHERE fv.user_id = $1
       AND fv.visit_type = 'Collection'
       AND fv.scheduled_date >= $2::date
       AND fv.scheduled_date <= $3::date
       ${branchSql}`,
    visitParams,
  );

  const ptpParams = [collectorId, start, end];
  let ptpBranch = '';
  if (branchScoped && bid != null) {
    ptpParams.push(bid);
    ptpBranch = 'AND c.branch_id = $4';
  }
  const ptp = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE far.follow_up_status IN ('kept', 'broken'))::int AS promises_due,
       COUNT(*) FILTER (WHERE far.follow_up_status = 'kept')::int AS kept
     FROM field_activity_reports far
     LEFT JOIN customers c ON c.customer_id = far.customer_id
     WHERE far.user_id = $1
       AND far.follow_up_reason = 'ptp'
       AND COALESCE(far.is_superseded, false) = false
       AND far.promise_date IS NOT NULL
       AND far.promise_date >= $2::date
       AND far.promise_date <= $3::date
       ${ptpBranch}`,
    ptpParams,
  );

  const assigned = Number(visits.rows[0]?.valid_assigned) || 0;
  const productive = Number(visits.rows[0]?.productive) || 0;
  const promisesDue = Number(ptp.rows[0]?.promises_due) || 0;
  const kept = Number(ptp.rows[0]?.kept) || 0;

  return {
    start,
    end,
    assigned,
    productive,
    productivePct: assigned > 0 ? Math.round((productive / assigned) * 1000) / 10 : null,
    hasVisitData: assigned > 0,
    promisesDue,
    promisesKept: kept,
    promisesKeptPct: promisesDue > 0 ? Math.round((kept / promisesDue) * 1000) / 10 : null,
    hasPromiseData: promisesDue > 0,
  };
}

function averagePct(rows, pctKey, hasDataKey) {
  const usable = (rows || []).filter((r) => r[hasDataKey] && r[pctKey] != null);
  if (usable.length < 3) {
    return { value: null, enoughHistory: false, periodsWithData: usable.length };
  }
  // Use the first 3 with data in chronological order of the requested periods list
  const three = usable.slice(0, 3);
  const avg = three.reduce((s, r) => s + Number(r[pctKey]), 0) / three.length;
  return {
    value: Math.round(avg * 10) / 10,
    enoughHistory: true,
    periodsWithData: usable.length,
  };
}

/**
 * Attach previous + usual comparison blocks for one collector.
 */
export async function loadCollectorRateComparisons(pool, {
  collectorId,
  rangeStart,
  rangeEnd,
  preset,
  branchScoped,
  bid,
}) {
  const dayCount = inclusiveDayCount(rangeStart, rangeEnd);
  const previousEnd = addManilaDays(rangeStart, -1);
  const previousStart = addManilaDays(previousEnd, -(dayCount - 1));

  const previous = await loadCollectorVisitPromiseRates(pool, {
    collectorId,
    start: previousStart,
    end: previousEnd,
    branchScoped,
    bid,
  });

  const usualSpec = usualPeriodsForPreset(preset);
  let usualVisit = { value: null, enoughHistory: false, periodsWithData: 0 };
  let usualPromise = { value: null, enoughHistory: false, periodsWithData: 0 };
  if (usualSpec.kind) {
    const periodRows = [];
    for (const p of usualSpec.periods) {
      // eslint-disable-next-line no-await-in-loop
      periodRows.push(await loadCollectorVisitPromiseRates(pool, {
        collectorId,
        start: p.start,
        end: p.end,
        branchScoped,
        bid,
      }));
    }
    usualVisit = averagePct(periodRows, 'productivePct', 'hasVisitData');
    usualPromise = averagePct(periodRows, 'promisesKeptPct', 'hasPromiseData');
  }

  return {
    previousPeriod: {
      dateFrom: previousStart,
      dateTo: previousEnd,
      productiveVisitPct: previous.productivePct,
      promisesKeptPct: previous.promisesKeptPct,
    },
    usual: usualSpec.kind
      ? {
        kind: usualSpec.kind,
        productiveVisitPct: usualVisit.value,
        productiveVisitEnoughHistory: usualVisit.enoughHistory,
        promisesKeptPct: usualPromise.value,
        promisesKeptEnoughHistory: usualPromise.enoughHistory,
      }
      : null,
  };
}

async function loadBranchConfirmedRevenue(pool, { start, end, branchScoped, bid }) {
  const params = [start, end];
  let branchSql = '';
  if (branchScoped && bid != null) {
    params.push(bid);
    branchSql = 'AND c.branch_id = $3';
  }
  const result = await pool.query(
    `SELECT COALESCE(SUM(si.total_amount), 0)::float AS total,
            COUNT(si.sales_invoices_id)::int AS invoice_count
     FROM sales_invoices si
     JOIN customers c ON c.customer_id = si.customer_id
     WHERE si.status = 'Confirmed'
       AND si.invoices_date >= $1::date
       AND si.invoices_date <= $2::date
       ${branchSql}`,
    params,
  );
  const total = Math.round((Number(result.rows[0]?.total) || 0) * 100) / 100;
  const invoiceCount = Number(result.rows[0]?.invoice_count) || 0;
  return {
    total,
    invoiceCount,
    hasData: invoiceCount > 0,
  };
}

/** "Usual" = average of the 3 completed periods, only when all 3 have data (shared by the branch reports). */
export function averageAmount(rows, amountKey, hasDataKey) {
  const usable = (rows || []).filter((r) => r[hasDataKey] && r[amountKey] != null);
  if (usable.length < 3) {
    return { value: null, enoughHistory: false, periodsWithData: usable.length };
  }
  const three = usable.slice(0, 3);
  const avg = three.reduce((s, r) => s + Number(r[amountKey]), 0) / three.length;
  return {
    value: Math.round(avg * 100) / 100,
    enoughHistory: true,
    periodsWithData: usable.length,
  };
}

/**
 * Branch sales revenue previous period + usual (week/month presets only).
 */
export async function loadBranchSalesComparisons(pool, {
  rangeStart,
  rangeEnd,
  preset,
  branchScoped,
  bid,
}) {
  const dayCount = inclusiveDayCount(rangeStart, rangeEnd);
  const previousEnd = addManilaDays(rangeStart, -1);
  const previousStart = addManilaDays(previousEnd, -(dayCount - 1));

  const previous = await loadBranchConfirmedRevenue(pool, {
    start: previousStart,
    end: previousEnd,
    branchScoped,
    bid,
  });

  const usualSpec = usualPeriodsForPreset(preset);
  let usual = null;
  if (usualSpec.kind) {
    const periodRows = [];
    for (const p of usualSpec.periods) {
      // eslint-disable-next-line no-await-in-loop
      periodRows.push(await loadBranchConfirmedRevenue(pool, {
        start: p.start,
        end: p.end,
        branchScoped,
        bid,
      }));
    }
    const avg = averageAmount(periodRows, 'total', 'hasData');
    usual = {
      kind: usualSpec.kind,
      salesRevenue: avg.value,
      enoughHistory: avg.enoughHistory,
      periodsWithData: avg.periodsWithData,
    };
  }

  return {
    previousPeriod: {
      dateFrom: previousStart,
      dateTo: previousEnd,
      salesRevenue: previous.total,
    },
    usual,
  };
}
