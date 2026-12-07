/**
 * By-branch breakdowns for the OM / Super Admin "All branches" Reports view.
 *
 * Every number uses the SAME branch key and definition as the Branch Manager page it mirrors, so a
 * branch row equals what that branch's manager sees:
 *   cash collected      collection_payment.branch_id, Completed only
 *   expected collection loadExpectedCollection per branch (installment schedule, customers.branch_id)
 *   stops closed        Staff Performance: (productive + worked-no-cash) / assigned collector visits
 *
 * Anything with no branch goes on one "Unassigned" row, so branch rows + Unassigned equal the org total.
 */
import { loadExpectedCollection, cashReceivedPct } from './expectedCollection.js';
import {
  CONFIRMED_LEAVE_SQL,
  PRODUCTIVE_OUTCOMES,
  WORKED_NO_CASH_OUTCOMES,
  pctOrNull,
  trendVsPrevious,
} from './staffPerformance.js';

function money(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

async function loadBranches(pool) {
  const res = await pool.query('SELECT id, name, status FROM branches ORDER BY name ASC, id ASC');
  return res.rows.map((r) => ({ id: Number(r.id), name: r.name, status: r.status }));
}

async function loadCashByBranch(pool, start, end) {
  const res = await pool.query(
    `SELECT branch_id, COALESCE(SUM(amount), 0)::float AS amount, COUNT(*)::int AS payments
     FROM collection_payment
     WHERE status = 'Completed'
       AND payment_date >= $1::date AND payment_date <= $2::date
     GROUP BY branch_id`,
    [start, end],
  );
  const map = new Map();
  for (const r of res.rows) {
    map.set(r.branch_id == null ? null : Number(r.branch_id), {
      amount: money(r.amount),
      payments: Number(r.payments) || 0,
    });
  }
  return map;
}

/**
 * Stops closed per branch, using the Staff Performance definition for ACTIVE collectors:
 * visits of a collector on customers of the collector's own branch.
 */
export async function loadStopsClosedByBranch(pool, { start, end }) {
  const res = await pool.query(
    `SELECT u.branch_id,
            COUNT(*) FILTER (
              WHERE fv.status IN ('Pending', 'Completed')
                AND NOT (${CONFIRMED_LEAVE_SQL})
            )::int AS valid_assigned,
            COUNT(*) FILTER (
              WHERE fv.status = 'Completed'
                AND NOT (${CONFIRMED_LEAVE_SQL})
                AND fv.visit_outcome = ANY($3::text[])
            )::int AS productive,
            COUNT(*) FILTER (
              WHERE fv.status = 'Completed'
                AND NOT (${CONFIRMED_LEAVE_SQL})
                AND (
                  fv.visit_outcome = ANY($4::text[])
                  OR EXISTS (
                    SELECT 1 FROM field_activity_reports far
                    WHERE far.visit_id = fv.visit_id
                      AND far.user_id = fv.user_id
                      AND far.activity_type = 'Customer Refused'
                      AND COALESCE(far.is_superseded, false) = false
                  )
                )
            )::int AS worked_no_cash
     FROM field_visits fv
     JOIN users u ON u.id = fv.user_id
     JOIN roles r ON r.role_id = u.role_id
     JOIN customers c ON c.customer_id = fv.customer_id
     WHERE r.slug = 'collector'
       AND COALESCE(u.status, 'Active') = 'Active'
       AND fv.visit_type = 'Collection'
       AND fv.scheduled_date >= $1::date
       AND fv.scheduled_date <= $2::date
       AND c.branch_id = u.branch_id
     GROUP BY u.branch_id`,
    [start, end, [...PRODUCTIVE_OUTCOMES], [...WORKED_NO_CASH_OUTCOMES]],
  );
  const map = new Map();
  for (const r of res.rows) {
    map.set(Number(r.branch_id), {
      assigned: Number(r.valid_assigned) || 0,
      closed: (Number(r.productive) || 0) + (Number(r.worked_no_cash) || 0),
    });
  }
  return map;
}

/**
 * @param {import('pg').Pool} pool
 * @param {{ resolved: object, orgExpected: number }} opts  resolved = resolveReportsRange(); orgExpected = unfiltered branchExpected
 */
export async function loadCollectionByBranch(pool, { resolved, orgExpected }) {
  const [branches, cashNow, cashPrev, stops] = await Promise.all([
    loadBranches(pool),
    loadCashByBranch(pool, resolved.start, resolved.end),
    loadCashByBranch(pool, resolved.previousStart, resolved.previousEnd),
    loadStopsClosedByBranch(pool, { start: resolved.start, end: resolved.end }),
  ]);

  // Same loader the branch manager's page uses, one call per branch.
  const expectedList = await Promise.all(branches.map((b) => loadExpectedCollection(pool, {
    from: resolved.start,
    to: resolved.end,
    branchScoped: true,
    bid: b.id,
  })));
  const expectedByBranch = new Map(branches.map((b, i) => [b.id, money(expectedList[i].branchExpected)]));

  const makeRow = ({ id, name, status, unassigned = false }) => {
    const now = cashNow.get(id) || { amount: 0, payments: 0 };
    const prev = cashPrev.get(id) || { amount: 0, payments: 0 };
    const stop = unassigned ? { assigned: 0, closed: 0 } : (stops.get(id) || { assigned: 0, closed: 0 });
    const expected = unassigned ? 0 : (expectedByBranch.get(id) || 0);
    return {
      branchId: unassigned ? null : id,
      branchName: name,
      status,
      isUnassigned: unassigned,
      collected: money(now.amount),
      paymentCount: now.payments,
      expected,
      cashReceivedPct: cashReceivedPct(now.amount, expected),
      previousCollected: money(prev.amount),
      trend: trendVsPrevious(now.amount, prev.amount),
      stopsClosed: stop.closed,
      stopsAssigned: stop.assigned,
      stopsClosedPct: pctOrNull(stop.closed, stop.assigned),
    };
  };
  const hasData = (row) => row.collected > 0 || row.expected > 0 || row.stopsAssigned > 0;

  // Active branches always get a row (a branch with nothing recorded shows "No data").
  // A deactivated branch only appears when it still has history in the range.
  const rows = branches
    .map((b) => makeRow(b))
    .map((row) => ({ ...row, hasData: hasData(row) }))
    .filter((row) => row.status === 'Active' || row.hasData);

  const branchExpectedSum = money([...expectedByBranch.values()].reduce((s, v) => s + v, 0));
  const unassignedExpected = Math.max(0, money(money(orgExpected) - branchExpectedSum));
  const knownIds = new Set(branches.map((b) => b.id));
  // cash with no branch (or a branch id that is not in the branches table) belongs to Unassigned
  let unassignedCash = 0;
  let unassignedPayments = 0;
  let unassignedPrev = 0;
  for (const [id, v] of cashNow.entries()) {
    if (id == null || !knownIds.has(id)) { unassignedCash += v.amount; unassignedPayments += v.payments; }
  }
  for (const [id, v] of cashPrev.entries()) {
    if (id == null || !knownIds.has(id)) unassignedPrev += v.amount;
  }
  if (unassignedCash > 0 || unassignedExpected > 0) {
    const expected = unassignedExpected;
    rows.push({
      branchId: null,
      branchName: 'Unassigned',
      status: null,
      isUnassigned: true,
      collected: money(unassignedCash),
      paymentCount: unassignedPayments,
      expected,
      cashReceivedPct: cashReceivedPct(unassignedCash, expected),
      previousCollected: money(unassignedPrev),
      trend: trendVsPrevious(unassignedCash, unassignedPrev),
      stopsClosed: 0,
      stopsAssigned: 0,
      stopsClosedPct: null,
      hasData: true,
    });
  }

  const sum = (key) => rows.reduce((s, r) => s + (Number(r[key]) || 0), 0);
  return {
    rows,
    totals: {
      collected: money(sum('collected')),
      expected: money(sum('expected')),
      paymentCount: sum('paymentCount'),
      previousCollected: money(sum('previousCollected')),
      stopsClosed: sum('stopsClosed'),
      stopsAssigned: sum('stopsAssigned'),
      stopsClosedPct: pctOrNull(sum('stopsClosed'), sum('stopsAssigned')),
    },
  };
}
