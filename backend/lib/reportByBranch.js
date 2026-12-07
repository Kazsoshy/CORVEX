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
import { loadDelinquencyReport } from './branchReports.js';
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

/**
 * Overdue by branch for the OM / Super Admin "All branches" Delinquency view.
 * Each branch row is produced by the SAME loader the Branch Manager's page uses (installment invoices only,
 * as of the range end, Spot Cash and cancelled excluded), so a branch row equals that branch's own report.
 * Whatever the org-wide report holds that no branch row explains goes on one "Unassigned" row,
 * so branch rows + Unassigned equal the org total.
 *
 * @param {{ resolved: object, org: { overdueAmount: number, overdueAccounts: number, portfolio: number } }} opts
 *   org = summary of the unfiltered loadDelinquencyReport for the same range
 */
export async function loadDelinquencyByBranch(pool, { resolved, org }) {
  const branches = await loadBranches(pool);
  const makeRow = ({ id, name, status, unassigned = false }, s) => {
    const portfolio = money(s.portfolio);
    return {
      branchId: unassigned ? null : id,
      branchName: name,
      status,
      isUnassigned: unassigned,
      overdueAmount: money(s.overdueAmount),
      overdueAccounts: Number(s.overdueAccounts) || 0,
      portfolio,
      // no portfolio means no percentage (shown as "No data"), never 0%
      parPct: portfolio > 0 ? Math.round((money(s.overdueAmount) / portfolio) * 1000) / 10 : null,
      hasData: portfolio > 0 || money(s.overdueAmount) > 0,
    };
  };

  const rows = [];
  // sequential on purpose: a single pooled client (and the test transaction) must not interleave queries
  for (const b of branches) {
    const report = await loadDelinquencyReport(pool, {
      resolved,
      branchScoped: true,
      bid: b.id,
    });
    const row = makeRow(b, report.summary);
    if (b.status === 'Active' || row.hasData) rows.push(row);
  }

  const sum = (key) => rows.reduce((s, r) => s + (Number(r[key]) || 0), 0);
  const restAmount = money(money(org.overdueAmount) - sum('overdueAmount'));
  const restAccounts = (Number(org.overdueAccounts) || 0) - sum('overdueAccounts');
  const restPortfolio = money(money(org.portfolio) - sum('portfolio'));
  if (restAmount > 0 || restAccounts > 0 || restPortfolio > 0) {
    rows.push(makeRow(
      { id: null, name: 'Unassigned', status: null, unassigned: true },
      { overdueAmount: Math.max(0, restAmount), overdueAccounts: Math.max(0, restAccounts), portfolio: Math.max(0, restPortfolio) },
    ));
  }

  const totalPortfolio = money(sum('portfolio'));
  const totalOverdue = money(sum('overdueAmount'));
  return {
    rows,
    totals: {
      overdueAmount: totalOverdue,
      overdueAccounts: sum('overdueAccounts'),
      portfolio: totalPortfolio,
      parPct: totalPortfolio > 0 ? Math.round((totalOverdue / totalPortfolio) * 1000) / 10 : null,
    },
  };
}

async function loadSalesTotalsByBranch(pool, start, end) {
  // Confirmed only; branch = the customer's branch (same key as the Branch Manager Sales report)
  const res = await pool.query(
    `SELECT c.branch_id,
            COALESCE(SUM(si.total_amount), 0)::float AS revenue,
            COUNT(*)::int AS invoices
     FROM sales_invoices si
     JOIN customers c ON c.customer_id = si.customer_id
     WHERE si.status = 'Confirmed'
       AND si.invoices_date >= $1::date AND si.invoices_date <= $2::date
     GROUP BY c.branch_id`,
    [start, end],
  );
  const map = new Map();
  for (const r of res.rows) {
    map.set(r.branch_id == null ? null : Number(r.branch_id), {
      revenue: money(r.revenue),
      invoices: Number(r.invoices) || 0,
    });
  }
  return map;
}

/**
 * Confirmed sales by branch for the OM / Super Admin "All branches" Sales view.
 * Same key and definition as the Branch Manager's Sales report (Confirmed only, customers.branch_id), each branch
 * against its own previous period. Invoices whose customer has no (known) branch go on one "Unassigned" row, so
 * branch rows + Unassigned equal the org total.
 */
export async function loadSalesByBranch(pool, { resolved }) {
  const [branches, now, prev] = await Promise.all([
    loadBranches(pool),
    loadSalesTotalsByBranch(pool, resolved.start, resolved.end),
    loadSalesTotalsByBranch(pool, resolved.previousStart, resolved.previousEnd),
  ]);
  const makeRow = ({ id, name, status, unassigned = false }, cur, before) => ({
    branchId: unassigned ? null : id,
    branchName: name,
    status,
    isUnassigned: unassigned,
    revenue: money(cur.revenue),
    invoices: cur.invoices,
    avgInvoice: cur.invoices > 0 ? money(cur.revenue / cur.invoices) : null,
    previousRevenue: money(before.revenue),
    trend: trendVsPrevious(cur.revenue, before.revenue),
    hasData: cur.invoices > 0,
  });
  const empty = { revenue: 0, invoices: 0 };

  const rows = branches
    .map((b) => makeRow(b, now.get(b.id) || empty, prev.get(b.id) || empty))
    .filter((row) => row.status === 'Active' || row.hasData);

  const knownIds = new Set(branches.map((b) => b.id));
  const rest = (map) => {
    let revenue = 0;
    let invoices = 0;
    for (const [id, v] of map.entries()) {
      if (id == null || !knownIds.has(id)) { revenue += v.revenue; invoices += v.invoices; }
    }
    return { revenue: money(revenue), invoices };
  };
  const restNow = rest(now);
  if (restNow.invoices > 0) {
    rows.push(makeRow({ id: null, name: 'Unassigned', status: null, unassigned: true }, restNow, rest(prev)));
  }

  const sum = (key) => rows.reduce((s, r) => s + (Number(r[key]) || 0), 0);
  const revenue = money(sum('revenue'));
  const invoices = sum('invoices');
  return {
    rows,
    totals: { revenue, invoices, avgInvoice: invoices > 0 ? money(revenue / invoices) : null },
  };
}
