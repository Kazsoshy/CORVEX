/**
 * Export rows and file header for the Operating Manager's "All branches" Reports & Analytics export.
 * The export is the by-branch table exactly as it is on screen (same columns, same "No data" wording, one row
 * per branch, the Unassigned row, and the Total row). Nothing here is fetched: it only reshapes data the page
 * already holds, so the file never contains a field the OM cannot see on screen.
 */

const NO_DATA = 'No data';

const pct = (v) => (v == null ? NO_DATA : `${v}%`);

/** Same wording as the on-screen Growth cell. */
export function growthText(trend) {
  const has = trend && trend.direction != null && trend.pct != null;
  if (!has) return 'No prior data';
  if (trend.direction === 'flat') return '0%';
  return `${trend.pct > 0 ? '+' : ''}${trend.pct}%`;
}

const branchLabel = (r) => (r.status && r.status !== 'Active' ? `${r.branchName} (deactivated)` : r.branchName);

/** Named branches first (by name), Unassigned last, like the screen's default order. */
function ordered(rows) {
  const named = rows.filter((r) => !r.isUnassigned).sort((a, b) => String(a.branchName).localeCompare(String(b.branchName)));
  return [...named, ...rows.filter((r) => r.isUnassigned)];
}

function fill(columns, label, value = NO_DATA) {
  return { branch: label, ...Object.fromEntries(columns.map((c) => [c, value])) };
}

const SPECS = {
  collection: {
    columns: ['collected', 'expected', 'collected_vs_expected', 'active_accounts', 'growth', 'stops_closed'],
    row: (r) => ({
      collected: r.collected,
      expected: r.expected > 0 ? r.expected : NO_DATA,
      collected_vs_expected: pct(r.cashReceivedPct),
      active_accounts: r.activeAccounts,
      growth: growthText(r.trend),
      stops_closed: pct(r.stopsClosedPct),
    }),
    total: (t, s) => ({
      collected: Number(t.collected) || 0,
      expected: Number(t.expected) > 0 ? t.expected : NO_DATA,
      collected_vs_expected: pct(s.cashReceivedPct),
      active_accounts: t.activeAccounts || 0,
      growth: growthText(s.trend),
      stops_closed: pct(t.stopsClosedPct),
    }),
    hasData: (r) => r.hasData,
  },
  sales: {
    columns: ['confirmed_sales', 'invoices', 'avg_invoice', 'growth'],
    row: (r) => ({
      confirmed_sales: r.revenue,
      invoices: r.invoices,
      avg_invoice: r.avgInvoice,
      growth: growthText(r.trend),
    }),
    total: (t, s) => ({
      confirmed_sales: t.revenue || 0,
      invoices: t.invoices || 0,
      avg_invoice: t.avgInvoice != null ? t.avgInvoice : NO_DATA,
      growth: growthText(s.trend),
    }),
    hasData: (r) => r.hasData,
  },
  delinquency: {
    columns: ['overdue_amount', 'accounts', 'portfolio', 'par', 'overdue_vs_previous'],
    row: (r) => ({
      overdue_amount: r.overdueAmount,
      accounts: r.overdueAccounts,
      portfolio: r.portfolio,
      par: r.parPct != null && Number(r.portfolio) > 0 ? `${r.parPct}%` : NO_DATA,
      overdue_vs_previous: growthText(r.trend),
    }),
    total: (t) => ({
      overdue_amount: t.overdueAmount || 0,
      accounts: t.overdueAccounts || 0,
      portfolio: t.portfolio || 0,
      par: t.parPct != null && Number(t.portfolio) > 0 ? `${t.parPct}%` : NO_DATA,
      overdue_vs_previous: growthText(t.trend),
    }),
    // the Delinquency table treats a branch without a portfolio as "No data"
    hasData: (r) => Number(r.portfolio) > 0,
  },
  inventory: {
    columns: ['stock_value', 'units_sold', 'sell_through', 'products', 'low_stock', 'out_of_stock'],
    row: (r) => ({
      stock_value: r.stockValue,
      units_sold: r.unitsSold,
      sell_through: pct(r.sellThroughPct),
      products: r.products,
      low_stock: r.lowStock,
      out_of_stock: r.outOfStock,
    }),
    total: (t) => ({
      stock_value: t.stockValue || 0,
      units_sold: t.unitsSold || 0,
      sell_through: pct(t.sellThroughPct),
      products: t.products || 0,
      low_stock: t.lowStock || 0,
      out_of_stock: t.outOfStock || 0,
    }),
    hasData: (r) => r.hasData,
  },
};

/**
 * @param {'collection'|'sales'|'delinquency'|'inventory'} tab
 * @param {{ summary?: object, byBranch?: { rows: object[], totals: object } }} data  the tab's report payload
 * @returns {object[]} one row per branch + Unassigned, then a Total row; [] when there is no by-branch data
 */
export function orgBranchExportRows(tab, data) {
  const spec = SPECS[tab];
  const byBranch = data?.byBranch;
  if (!spec || !byBranch?.rows) return [];
  const rows = ordered(byBranch.rows).map((r) => (
    spec.hasData(r)
      ? { branch: branchLabel(r), ...spec.row(r) }
      : fill(spec.columns, branchLabel(r))
  ));
  rows.push({ branch: 'Total', ...spec.total(byBranch.totals || {}, data.summary || {}) });
  return rows;
}

/** Branches covered by an All-branches export, as written in the file header. */
export function orgExportBranchesText(data) {
  const rows = data?.byBranch?.rows || [];
  const names = ordered(rows).map((r) => (r.isUnassigned ? 'Unassigned' : branchLabel(r)));
  return `All branches${names.length ? ` (${names.join(', ')})` : ''}`;
}

/**
 * File header shared by PDF and Excel: what the file is, which branches it covers and for which dates.
 * @param {{ tabLabel: string, branchesText: string, rangeText: string }} p
 */
export function orgExportHeader({ tabLabel, branchesText, rangeText }) {
  return {
    title: `${tabLabel} report`,
    category: tabLabel,
    dateRange: rangeText,
    subtitle: `Branches: ${branchesText}`,
    header: true,
  };
}
