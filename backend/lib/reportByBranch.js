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
import { loadActiveAccountsByBranch, loadDelinquencyReport, sellThroughRate } from './branchReports.js';
import { averageAmount, usualPeriodsForPreset } from './staffPerformanceHistory.js';
import { loadStaffPerformanceTargets, resolveActiveBranchGoal } from './staffPerformanceTargets.js';
import { STOCK_STATUS_CASE_SQL_BI } from './inventoryHealth.js';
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
 * Read-only goal summary for the OM "All branches" view: the SUM of the active branches' goals for the range's
 * bucket, next to what those same branches actually produced (like with like). Goals are set by each Branch Manager.
 *  - only week-to-date, month-to-date and the last full month have goals; anything else is { applicable: false }
 *  - a branch counts only when it has a goal for the exact bucket; a branch with only a monthly goal in a weekly view
 *    is NOT added (a monthly amount never joins a weekly sum) and is reported in `fallbackBranches`
 *  - never compared with a per-person figure; pure reads (nothing is written back)
 *
 * @param {{ metric: 'cashCollected'|'salesRevenue', actualKey: string }} opts  actualKey = the row field holding what the branch produced
 */
export async function loadGoalSummary(pool, { resolved, rows, metric, actualKey }) {
  if (!resolved.targetsApplicable || !resolved.targetsBucket) {
    return { applicable: false, note: resolved.targetsNote || 'Targets apply to week and month views' };
  }
  const bucket = resolved.targetsBucket;
  const active = rows.filter((r) => !r.isUnassigned && r.status === 'Active');
  let amount = 0;
  let actual = 0;
  let withGoal = 0;
  let fallbackBranches = 0;
  for (const r of active) {
    // sequential on purpose: a single pooled client (and the test transaction) must not interleave queries
    const targets = await loadStaffPerformanceTargets(pool, r.branchId, { persistLegacyClear: false });
    const goal = resolveActiveBranchGoal(targets, { targetsBucket: bucket, metric });
    if (goal.amount == null) continue;
    if (goal.fallback) { fallbackBranches += 1; continue; }
    amount += goal.amount;
    actual += Number(r[actualKey]) || 0;
    withGoal += 1;
  }
  const sum = withGoal > 0 ? money(amount) : null;
  return {
    applicable: true,
    bucket,
    label: bucket === 'month' ? 'monthly' : 'weekly',
    amount: sum,
    actual: money(actual),
    progressPct: sum != null && sum > 0 ? Math.round((money(actual) / sum) * 1000) / 10 : null,
    branchesWithGoal: withGoal,
    branchesTotal: active.length,
    fallbackBranches,
  };
}

/**
 * "Usual" per branch: the average of the last 3 completed weeks / months, using the SAME rule as Staff Performance
 * (week and month presets only; shown only when all 3 periods had data).
 * Returns null when the range is not a week or month view, otherwise Map(branchId -> { kind, value, enoughHistory, periodsWithData }).
 *
 * @param {(start: string, end: string) => Promise<Map<number|null, object>>} loadPeriod  one branch map per period
 * @param {(entry: object|undefined) => { total: number, hasData: boolean }} toRow
 */
async function loadUsualByBranch(resolved, branchIds, loadPeriod, toRow) {
  const spec = usualPeriodsForPreset(resolved.preset);
  if (!spec.kind) return null;
  const periods = [];
  for (const p of spec.periods) {
    // sequential on purpose: a single pooled client (and the test transaction) must not interleave queries
    periods.push(await loadPeriod(p.start, p.end));
  }
  const byBranch = new Map();
  for (const id of branchIds) {
    const avg = averageAmount(periods.map((m) => toRow(m.get(id))), 'total', 'hasData');
    byBranch.set(id, {
      kind: spec.kind,
      value: avg.value,
      enoughHistory: avg.enoughHistory,
      periodsWithData: avg.periodsWithData,
    });
  }
  return byBranch;
}

/**
 * Stops closed per branch, using the Staff Performance definition for ACTIVE collectors:
 * visits of a collector on customers of the collector's own branch.
 */
export async function loadStopsClosedByBranch(pool, { start, end, asOf = null }) {
  const today = asOf || new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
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
            )::int AS worked_no_cash,
            COUNT(*) FILTER (
              WHERE fv.status = 'Pending'
                AND fv.scheduled_date < $5::date
                AND NOT (${CONFIRMED_LEAVE_SQL})
            )::int AS past_due_open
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
    [start, end, [...PRODUCTIVE_OUTCOMES], [...WORKED_NO_CASH_OUTCOMES], today],
  );
  const map = new Map();
  for (const r of res.rows) {
    map.set(Number(r.branch_id), {
      assigned: Number(r.valid_assigned) || 0,
      closed: (Number(r.productive) || 0) + (Number(r.worked_no_cash) || 0),
      pastDueOpen: Number(r.past_due_open) || 0,
    });
  }
  return map;
}

/** Columns the overdue accounts list can be sorted by (server side, so every page follows the same order). */
export const DELINQUENCY_SORT_KEYS = {
  name: (a) => a.customerName,
  branch: (a) => a.branchName,
  collector: (a) => a.collectorName,
  sales_agent: (a) => a.salesAgentName,
  territory: (a) => a.territory,
  outstanding: (a) => a.outstanding,
  days: (a) => a.daysOverdue,
  last_payment: (a) => a.lastPaymentDate || '',
  reason: (a) => a.overdueReason || '',
};

/** Returns a sorted copy of the overdue accounts; ties fall back to customer name so pages never overlap. */
export function sortDelinquencyAccounts(accounts, sort, dir) {
  const get = DELINQUENCY_SORT_KEYS[sort];
  if (!get) return accounts;
  const sign = dir === 'asc' ? 1 : -1;
  return [...accounts].sort((a, b) => {
    const x = get(a);
    const y = get(b);
    const cmp = typeof x === 'number' && typeof y === 'number'
      ? x - y
      : String(x ?? '').localeCompare(String(y ?? ''), undefined, { sensitivity: 'base' });
    return (cmp * sign) || String(a.customerName).localeCompare(String(b.customerName)) || String(a.customerId).localeCompare(String(b.customerId));
  });
}

/** Stops closed numbers for one branch entry of loadStopsClosedByBranch (null percent when nothing was assigned). */
export function stopsClosedFields(entry) {
  const assigned = Number(entry?.assigned) || 0;
  const closed = Number(entry?.closed) || 0;
  return {
    stopsClosed: closed,
    stopsAssigned: assigned,
    stopsClosedPct: pctOrNull(closed, assigned),
    stopsPastDueOpen: Number(entry?.pastDueOpen) || 0,
  };
}

/** Organization total of loadStopsClosedByBranch, optionally limited to one branch. */
export function sumStopsClosed(map, branchId = null) {
  const entries = branchId == null ? [...map.values()] : [map.get(Number(branchId))];
  return stopsClosedFields({
    assigned: entries.reduce((s, e) => s + (Number(e?.assigned) || 0), 0),
    closed: entries.reduce((s, e) => s + (Number(e?.closed) || 0), 0),
    pastDueOpen: entries.reduce((s, e) => s + (Number(e?.pastDueOpen) || 0), 0),
  });
}

/**
 * @param {import('pg').Pool} pool
 * @param {{ resolved: object, orgExpected: number }} opts  resolved = resolveReportsRange(); orgExpected = unfiltered branchExpected
 */
export async function loadCollectionByBranch(pool, { resolved, orgExpected }) {
  const [branches, cashNow, cashPrev, stops, accountsByBranch] = await Promise.all([
    loadBranches(pool),
    loadCashByBranch(pool, resolved.start, resolved.end),
    loadCashByBranch(pool, resolved.previousStart, resolved.previousEnd),
    loadStopsClosedByBranch(pool, { start: resolved.start, end: resolved.end }),
    loadActiveAccountsByBranch(pool, { asOf: resolved.end }),
  ]);
  const usual = await loadUsualByBranch(
    resolved,
    branches.map((b) => b.id),
    (start, end) => loadCashByBranch(pool, start, end),
    (e) => ({ total: e?.amount || 0, hasData: (e?.payments || 0) > 0 }),
  );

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
      // "Usual" only for a real branch in a week / month view; the caller decides whether to show it
      usual: unassigned ? null : (usual?.get(id) || null),
      activeAccounts: unassigned ? 0 : (accountsByBranch.get(id) || 0),
      stopsClosed: stop.closed,
      stopsAssigned: stop.assigned,
      stopsClosedPct: pctOrNull(stop.closed, stop.assigned),
    };
  };
  const hasData = (row) => row.collected > 0 || row.expected > 0 || row.stopsAssigned > 0 || row.activeAccounts > 0;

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
  let unassignedAccounts = 0;
  for (const [id, n] of accountsByBranch.entries()) {
    if (id == null || !knownIds.has(id)) unassignedAccounts += n;
  }
  if (unassignedCash > 0 || unassignedExpected > 0 || unassignedAccounts > 0) {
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
      usual: null,
      activeAccounts: unassignedAccounts,
      stopsClosed: 0,
      stopsAssigned: 0,
      stopsClosedPct: null,
      hasData: true,
    });
  }

  const sum = (key) => rows.reduce((s, r) => s + (Number(r[key]) || 0), 0);
  const goal = await loadGoalSummary(pool, { resolved, rows, metric: 'cashCollected', actualKey: 'collected' });
  return {
    rows,
    goal,
    totals: {
      collected: money(sum('collected')),
      expected: money(sum('expected')),
      paymentCount: sum('paymentCount'),
      previousCollected: money(sum('previousCollected')),
      activeAccounts: sum('activeAccounts'),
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
      // each branch against its OWN previous period (overdue as of the previous range end)
      previousOverdue: money(s.previousOverdueAmount),
      trend: trendVsPrevious(money(s.overdueAmount), money(s.previousOverdueAmount)),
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
  const restPrevious = Math.max(0, money(money(org.previousOverdueAmount) - sum('previousOverdue')));
  if (restAmount > 0 || restAccounts > 0 || restPortfolio > 0) {
    rows.push(makeRow(
      { id: null, name: 'Unassigned', status: null, unassigned: true },
      {
        overdueAmount: Math.max(0, restAmount),
        overdueAccounts: Math.max(0, restAccounts),
        portfolio: Math.max(0, restPortfolio),
        previousOverdueAmount: restPrevious,
      },
    ));
  }

  const totalPortfolio = money(sum('portfolio'));
  const totalOverdue = money(sum('overdueAmount'));
  const totalPrevious = money(sum('previousOverdue'));
  return {
    rows,
    totals: {
      previousOverdue: totalPrevious,
      trend: trendVsPrevious(totalOverdue, totalPrevious),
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
  const usual = await loadUsualByBranch(
    resolved,
    branches.map((b) => b.id),
    (start, end) => loadSalesTotalsByBranch(pool, start, end),
    (e) => ({ total: e?.revenue || 0, hasData: (e?.invoices || 0) > 0 }),
  );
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
    usual: unassigned ? null : (usual?.get(id) || null),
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
  const goal = await loadGoalSummary(pool, { resolved, rows, metric: 'salesRevenue', actualKey: 'revenue' });
  return {
    rows,
    goal,
    totals: { revenue, invoices, avgInvoice: invoices > 0 ? money(revenue / invoices) : null },
  };
}

/** Fixed page size of the server-paged product movement list (GET /reports/inventory/movement?page=). */
export const INVENTORY_PAGE_SIZE = 20;

/**
 * Inventory by branch for the OM / Super Admin "All branches" view.
 * Stock (value at selling price, on hand, status) is as of today and keyed on branch_inventory.branch_id;
 * units sold follow the date range, Confirmed only, keyed on customers.branch_id - the same keys and
 * definitions as the Branch Manager's Inventory report. Anything with no known branch goes on one
 * "Unassigned" row, so branch rows + Unassigned equal the org total. "Low" includes Critical, as on the BM page.
 */
export async function loadInventoryByBranch(pool, { resolved }) {
  const [branches, stockRes, soldRes] = await Promise.all([
    loadBranches(pool),
    pool.query(
      `SELECT bi.branch_id,
              COUNT(*)::int AS products,
              COALESCE(SUM(bi.available_stock * COALESCE(p.unit_price, 0)), 0)::float AS stock_value,
              COALESCE(SUM(bi.available_stock), 0)::int AS units_on_hand,
              COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL_BI}) IN ('Low Stock', 'Critical Stock'))::int AS low_stock,
              COUNT(*) FILTER (WHERE (${STOCK_STATUS_CASE_SQL_BI}) = 'Out of Stock')::int AS out_of_stock
       FROM branch_inventory bi
       JOIN products p ON p.id = bi.product_id
       GROUP BY bi.branch_id`,
    ),
    pool.query(
      `SELECT c.branch_id, COALESCE(SUM(sii.quantity), 0)::int AS units_sold
       FROM sales_invoice_items sii
       JOIN sales_invoices si ON si.sales_invoices_id = sii.invoices_id
       JOIN customers c ON c.customer_id = si.customer_id
       JOIN products p ON p.id = sii.product_id
       WHERE si.status = 'Confirmed'
         AND si.invoices_date >= $1::date AND si.invoices_date <= $2::date
       GROUP BY c.branch_id`,
      [resolved.start, resolved.end],
    ),
  ]);

  const stock = new Map(stockRes.rows.map((r) => [r.branch_id == null ? null : Number(r.branch_id), r]));
  const sold = new Map(soldRes.rows.map((r) => [r.branch_id == null ? null : Number(r.branch_id), Number(r.units_sold) || 0]));
  const blank = { products: 0, stock_value: 0, units_on_hand: 0, low_stock: 0, out_of_stock: 0 };

  const makeRow = ({ id, name, status, unassigned = false }, s, unitsSold) => {
    const unitsOnHand = Number(s.units_on_hand) || 0;
    const products = Number(s.products) || 0;
    return {
      branchId: unassigned ? null : id,
      branchName: name,
      status,
      isUnassigned: unassigned,
      stockValue: money(s.stock_value),
      unitsOnHand,
      products,
      lowStock: Number(s.low_stock) || 0,
      outOfStock: Number(s.out_of_stock) || 0,
      unitsSold,
      sellThroughPct: sellThroughRate(unitsSold, unitsOnHand),
      hasData: products > 0 || unitsSold > 0,
    };
  };

  const rows = branches
    .map((b) => makeRow(b, stock.get(b.id) || blank, sold.get(b.id) || 0))
    .filter((row) => row.status === 'Active' || row.hasData);

  const knownIds = new Set(branches.map((b) => b.id));
  const rest = { ...blank };
  let restSold = 0;
  for (const [id, s] of stock.entries()) {
    if (id != null && knownIds.has(id)) continue;
    for (const k of Object.keys(blank)) rest[k] = (Number(rest[k]) || 0) + (Number(s[k]) || 0);
  }
  for (const [id, units] of sold.entries()) {
    if (id == null || !knownIds.has(id)) restSold += units;
  }
  if (rest.products > 0 || restSold > 0) {
    rows.push(makeRow({ id: null, name: 'Unassigned', status: null, unassigned: true }, rest, restSold));
  }

  const sum = (key) => rows.reduce((s, r) => s + (Number(r[key]) || 0), 0);
  const unitsSold = sum('unitsSold');
  const unitsOnHand = sum('unitsOnHand');
  const products = sum('products');
  const stockValue = money(sum('stockValue'));
  return {
    rows,
    totals: {
      stockValue,
      unitsOnHand,
      products,
      lowStock: sum('lowStock'),
      outOfStock: sum('outOfStock'),
      unitsSold,
      sellThroughPct: sellThroughRate(unitsSold, unitsOnHand),
      avgStockValuePerSku: products > 0 ? money(stockValue / products) : 0,
    },
  };
}

/**
 * Product movement, one row per product AND branch, server-paged with one fixed page size.
 * Units sold (range, Confirmed only, customers.branch_id) are matched to the stock of the SAME branch, so a product
 * sold in one branch is never credited to another branch's stock line. Products sold with no stock line show as
 * Out of Stock with 0 on hand, as on the Branch Manager page.
 *
 * @param {{ resolved: object, branchId?: number|null, page?: number }} opts  branchId null = all branches
 */
export async function loadInventoryMovementPage(pool, { resolved, branchId = null, page = 1 }) {
  const params = [resolved.start, resolved.end];
  let stockBranch = '';
  let soldBranch = '';
  if (branchId != null) {
    params.push(branchId);
    stockBranch = 'WHERE bi.branch_id = $3';
    soldBranch = 'AND c.branch_id = $3';
  }
  const cte = `
    WITH stock AS (
      SELECT bi.branch_id, bi.product_id, bi.available_stock, bi.reorder_level,
             (${STOCK_STATUS_CASE_SQL_BI}) AS status
      FROM branch_inventory bi
      ${stockBranch}
    ), sold AS (
      SELECT c.branch_id, sii.product_id,
             COALESCE(SUM(sii.quantity), 0)::int AS units_sold,
             COALESCE(SUM(sii.line_total), 0)::float AS revenue
      FROM sales_invoice_items sii
      JOIN sales_invoices si ON si.sales_invoices_id = sii.invoices_id
      JOIN customers c ON c.customer_id = si.customer_id
      WHERE si.status = 'Confirmed'
        AND si.invoices_date >= $1::date AND si.invoices_date <= $2::date
        ${soldBranch}
      GROUP BY c.branch_id, sii.product_id
    ), merged AS (
      SELECT COALESCE(s.branch_id, d.branch_id) AS branch_id,
             COALESCE(s.product_id, d.product_id) AS product_id,
             COALESCE(s.available_stock, 0) AS available_stock,
             COALESCE(s.reorder_level, 0) AS reorder_level,
             COALESCE(s.status, 'Out of Stock') AS status,
             COALESCE(d.units_sold, 0) AS units_sold,
             COALESCE(d.revenue, 0) AS revenue
      FROM stock s
      FULL OUTER JOIN sold d ON d.branch_id = s.branch_id AND d.product_id = s.product_id
    )`;
  const fromSql = `
    FROM merged m
    JOIN products p ON p.id = m.product_id
    LEFT JOIN product_categories pc ON pc.category_id = p.category_id
    LEFT JOIN branches b ON b.id = m.branch_id`;

  const countRes = await pool.query(`${cte} SELECT COUNT(*)::int AS total ${fromSql}`, params);
  const total = Number(countRes.rows[0]?.total) || 0;
  const totalPages = Math.max(1, Math.ceil(total / INVENTORY_PAGE_SIZE));
  const current = Math.min(Math.max(1, Number(page) || 1), totalPages);

  const res = await pool.query(
    `${cte}
     SELECT m.branch_id, b.name AS branch_name, m.product_id, p.name AS product_name, p.sku,
            COALESCE(pc.category_name, 'Uncategorized') AS category_name,
            m.available_stock, m.reorder_level, m.status, m.units_sold, m.revenue
     ${fromSql}
     ORDER BY m.units_sold DESC, p.name ASC, b.name ASC NULLS LAST, m.product_id ASC
     LIMIT ${INVENTORY_PAGE_SIZE} OFFSET ${(current - 1) * INVENTORY_PAGE_SIZE}`,
    params,
  );
  return {
    items: res.rows.map((r) => ({
      productId: String(r.product_id),
      product_name: r.product_name,
      sku: r.sku,
      category: r.category_name,
      branchId: r.branch_id == null ? null : String(r.branch_id),
      branchName: r.branch_name || 'Unassigned',
      available_stock: Number(r.available_stock) || 0,
      reorder_level: Number(r.reorder_level) || 0,
      status: r.status,
      unitsSold: Number(r.units_sold) || 0,
      revenue: money(r.revenue),
    })),
    pagination: { page: current, pageSize: INVENTORY_PAGE_SIZE, total, totalPages },
  };
}

async function loadTeamCountsByBranch(pool) {
  const res = await pool.query(
    `SELECT u.branch_id,
            COUNT(*) FILTER (WHERE r.slug = 'collector')::int AS collectors,
            COUNT(*) FILTER (WHERE r.slug = 'sales_staff')::int AS sales_agents
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.status = 'Active'
     GROUP BY u.branch_id`,
  );
  const map = new Map();
  for (const r of res.rows) {
    map.set(r.branch_id == null ? null : Number(r.branch_id), {
      collectors: Number(r.collectors) || 0,
      salesAgents: Number(r.sales_agents) || 0,
    });
  }
  return map;
}

/**
 * OM / Super Admin Branch Comparison: one row per branch from the shared report loaders only.
 * No composite score. Empty branch (no portfolio and no activity) → hasData false ("No data" in UI).
 */
export async function loadBranchComparison(pool, { resolved }) {
  const orgExpected = await loadExpectedCollection(pool, {
    from: resolved.start,
    to: resolved.end,
    branchScoped: false,
    bid: null,
  });
  const orgDelinquency = await loadDelinquencyReport(pool, {
    resolved,
    branchScoped: false,
    bid: null,
  });

  const [collection, delinquency, sales, team] = await Promise.all([
    loadCollectionByBranch(pool, { resolved, orgExpected: orgExpected.branchExpected }),
    loadDelinquencyByBranch(pool, { resolved, org: orgDelinquency.summary }),
    loadSalesByBranch(pool, { resolved }),
    loadTeamCountsByBranch(pool),
  ]);

  const byId = (rows) => {
    const map = new Map();
    for (const r of rows) {
      map.set(r.isUnassigned ? 'unassigned' : String(r.branchId), r);
    }
    return map;
  };
  const colMap = byId(collection.rows);
  const delMap = byId(delinquency.rows);
  const salesMap = byId(sales.rows);

  const keys = new Set([...colMap.keys(), ...delMap.keys(), ...salesMap.keys()]);
  // Prefer collection order (active branches first), then any leftover keys.
  const orderedKeys = [
    ...collection.rows.map((r) => (r.isUnassigned ? 'unassigned' : String(r.branchId))),
    ...[...keys].filter((k) => !colMap.has(k)),
  ];
  const seen = new Set();
  const rows = [];
  for (const key of orderedKeys) {
    if (seen.has(key)) continue;
    seen.add(key);
    const c = colMap.get(key);
    const d = delMap.get(key);
    const s = salesMap.get(key);
    const unassigned = key === 'unassigned';
    const branchId = unassigned ? null : Number(key);
    const teamRow = unassigned ? { collectors: 0, salesAgents: 0 } : (team.get(branchId) || { collectors: 0, salesAgents: 0 });
    const hasData = Boolean(
      (c && c.hasData)
      || (d && d.hasData)
      || (s && s.hasData)
      || teamRow.collectors > 0
      || teamRow.salesAgents > 0,
    );
    rows.push({
      branchId: unassigned ? null : String(branchId),
      branchName: c?.branchName || d?.branchName || s?.branchName || (unassigned ? 'Unassigned' : 'Branch'),
      isUnassigned: unassigned,
      hasData,
      collected: c?.collected ?? 0,
      expected: c?.expected ?? 0,
      cashReceivedPct: c?.cashReceivedPct ?? null,
      overdueAmount: d?.overdueAmount ?? 0,
      overdueAccounts: d?.overdueAccounts ?? 0,
      parPct: d?.parPct ?? null,
      portfolio: d?.portfolio ?? 0,
      activeAccounts: c?.activeAccounts ?? 0,
      collectors: teamRow.collectors,
      salesAgents: teamRow.salesAgents,
      stopsClosed: c?.stopsClosed ?? 0,
      stopsAssigned: c?.stopsAssigned ?? 0,
      stopsClosedPct: c?.stopsClosedPct ?? null,
      confirmedSales: s?.revenue ?? 0,
      loadError: null,
    });
  }

  const sum = (key) => rows.reduce((acc, r) => acc + (Number(r[key]) || 0), 0);
  const totalExpected = money(sum('expected'));
  const totalCollected = money(sum('collected'));
  const totalPortfolio = money(sum('portfolio'));
  const totalOverdue = money(sum('overdueAmount'));
  const totals = {
    collected: totalCollected,
    expected: totalExpected,
    cashReceivedPct: cashReceivedPct(totalCollected, totalExpected),
    overdueAmount: totalOverdue,
    overdueAccounts: sum('overdueAccounts'),
    parPct: totalPortfolio > 0 ? Math.round((totalOverdue / totalPortfolio) * 1000) / 10 : null,
    portfolio: totalPortfolio,
    activeAccounts: sum('activeAccounts'),
    collectors: sum('collectors'),
    salesAgents: sum('salesAgents'),
    stopsClosed: sum('stopsClosed'),
    stopsAssigned: sum('stopsAssigned'),
    stopsClosedPct: pctOrNull(sum('stopsClosed'), sum('stopsAssigned')),
    confirmedSales: money(sum('confirmedSales')),
  };

  const issues = rows
    .filter((r) => !r.isUnassigned && !r.hasData)
    .map((r) => ({ branchId: r.branchId, branchName: r.branchName, kind: 'no_data' }));

  return { rows, totals, issues, range: { start: resolved.start, end: resolved.end, preset: resolved.preset } };
}
