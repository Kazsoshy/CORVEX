/**
 * Descriptive analytics helpers for Reports & Analytics (OM + BM).
 * Frequency / central tendency / dispersion / position → plain-English callouts.
 */

import { formatCurrency, formatDisplayDate } from './formatters.js';

function money(n) {
  return formatCurrency(Number(n) || 0);
}

function round1(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}

/** Active points in a daily/weekly series (amount > 0). */
export function seriesExtremes(series = [], amountKey = 'amount') {
  const active = (series || []).filter((row) => (Number(row[amountKey]) || 0) > 0);
  if (!active.length) return { peak: null, low: null };
  let peak = active[0];
  let low = active[0];
  for (const row of active) {
    const a = Number(row[amountKey]) || 0;
    if (a > (Number(peak[amountKey]) || 0)) peak = row;
    if (a < (Number(low[amountKey]) || 0)) low = row;
  }
  return { peak, low };
}

export function sharePercents(values = []) {
  const nums = values.map((v) => Math.max(0, Number(v) || 0));
  const total = nums.reduce((s, n) => s + n, 0);
  if (total <= 0) return nums.map(() => null);
  return nums.map((n) => round1((n / total) * 100));
}

export function trendSentence(trend, { invert = false } = {}) {
  void invert;
  if (!trend || trend.direction == null || trend.label === 'No prior data') {
    return 'No prior period is available for comparison.';
  }
  const pct = Math.abs(Number(trend.pct) || 0);
  if (trend.direction === 'flat' || pct === 0) {
    return 'Unchanged vs previous period.';
  }
  const dir = trend.direction === 'up' ? 'Up' : 'Down';
  const priorAmount = trend.previousTotal ?? trend.priorTotal;
  const amountBit = priorAmount != null && Number.isFinite(Number(priorAmount))
    ? ` (previous ${money(priorAmount)})`
    : '';
  return `${dir} ${pct}% vs previous period${amountBit}.`;
}

function plural(n, one, many) {
  return Number(n) === 1 ? one : many;
}

function emptyChartSentence(subject = 'activity') {
  return `No ${subject} recorded for the selected period.`;
}

/** Days/weeks with activity, peak period, share of total on peak. */
export function buildDailyCollectionsChartNarrative({
  series = [],
  chartGroupBy = 'day',
  total,
  amountKey = 'amount',
} = {}) {
  const unit = chartGroupBy === 'week' ? 'week' : 'day';
  const unitPlural = chartGroupBy === 'week' ? 'weeks' : 'days';
  const active = (series || []).filter((row) => (Number(row[amountKey]) || 0) > 0);
  const seriesSum = (series || []).reduce((s, row) => s + (Number(row[amountKey]) || 0), 0);
  const chartTotal = total != null ? Number(total) || 0 : seriesSum;
  if (!active.length || chartTotal <= 0) {
    return emptyChartSentence('collections');
  }
  const { peak } = seriesExtremes(series, amountKey);
  const parts = [
    `Collections on ${active.length} ${active.length === 1 ? unit : unitPlural}; total ${money(chartTotal)}.`,
  ];
  if (peak) {
    const when = peak.day || peak.weekStart;
    const peakAmt = Number(peak[amountKey]) || 0;
    const share = chartTotal > 0 ? round1((peakAmt / chartTotal) * 100) : null;
    parts.push(
      `Peak ${unit}${when ? ` ${formatDisplayDate(when)}` : ''}: ${money(peakAmt)}${share != null ? ` (${share}% of total)` : ''}.`,
    );
  }
  return parts.join(' ');
}

/** Largest payment method share % and amount. */
export function buildPaymentMethodChartNarrative({ methodSeries = [], amountKey = 'amount', nameKey = 'method' } = {}) {
  const rows = (methodSeries || []).filter((r) => (Number(r[amountKey]) || 0) > 0);
  if (!rows.length) return emptyChartSentence('payment method activity');
  const total = rows.reduce((s, r) => s + (Number(r[amountKey]) || 0), 0);
  const ranked = [...rows].sort((a, b) => (Number(b[amountKey]) || 0) - (Number(a[amountKey]) || 0));
  const top = ranked[0];
  const share = total > 0 ? round1(((Number(top[amountKey]) || 0) / total) * 100) : null;
  const name = top[nameKey] || top.name || 'Unknown';
  if (ranked.length === 1) {
    return `All collections (${money(total)}) were recorded as ${name}.`;
  }
  return `${name} was ${share}% of collections (${money(top[amountKey])} of ${money(total)}).`;
}

/** Mirror of collections for confirmed revenue bars. */
export function buildDailySalesChartNarrative({
  series = [],
  chartGroupBy = 'day',
  total,
  amountKey = 'amount',
} = {}) {
  const unit = chartGroupBy === 'week' ? 'week' : 'day';
  const unitPlural = chartGroupBy === 'week' ? 'weeks' : 'days';
  const active = (series || []).filter((row) => (Number(row[amountKey] ?? row.actual) || 0) > 0);
  const seriesSum = (series || []).reduce(
    (s, row) => s + (Number(row[amountKey] ?? row.actual) || 0),
    0,
  );
  const chartTotal = total != null ? Number(total) || 0 : seriesSum;
  if (!active.length || chartTotal <= 0) {
    return emptyChartSentence('confirmed sales');
  }
  let peak = active[0];
  for (const row of active) {
    const a = Number(row[amountKey] ?? row.actual) || 0;
    if (a > (Number(peak[amountKey] ?? peak.actual) || 0)) peak = row;
  }
  const parts = [
    `Confirmed sales on ${active.length} ${active.length === 1 ? unit : unitPlural}; total ${money(chartTotal)}.`,
  ];
  if (peak) {
    const when = peak.day || peak.weekStart;
    const peakAmt = Number(peak[amountKey] ?? peak.actual) || 0;
    const share = chartTotal > 0 ? round1((peakAmt / chartTotal) * 100) : null;
    parts.push(
      `Peak ${unit}${when ? ` ${formatDisplayDate(when)}` : ''}: ${money(peakAmt)}${share != null ? ` (${share}% of total)` : ''}.`,
    );
  }
  return parts.join(' ');
}

/** Cash vs credit split. */
export function buildCashCreditChartNarrative({ cashCredit = [], amountKey = 'amount', nameKey = 'name' } = {}) {
  const rows = (cashCredit || []).filter((r) => (Number(r[amountKey]) || 0) > 0);
  if (!rows.length) return emptyChartSentence('cash or credit sales');
  const total = rows.reduce((s, r) => s + (Number(r[amountKey]) || 0), 0);
  const shares = sharePercents(rows.map((r) => r[amountKey]));
  const parts = rows.map((r, i) => {
    const label = r[nameKey] || r.method || 'Other';
    return `${label} ${shares[i]}% (${money(r[amountKey])})`;
  });
  if (rows.length === 1) {
    return `All confirmed sales (${money(total)}) were ${rows[0][nameKey] || 'one payment type'}.`;
  }
  return `Cash vs credit: ${parts.join('; ')}. Total ${money(total)}.`;
}

/** Aging bucket with largest overdue amount / share. */
export function buildAgingChartNarrative({ aging = [], amountKey = 'amount' } = {}) {
  const rows = (aging || []).filter((r) => (Number(r[amountKey]) || 0) > 0);
  if (!rows.length) return emptyChartSentence('overdue aging');
  const total = rows.reduce((s, r) => s + (Number(r[amountKey]) || 0), 0);
  const ranked = [...rows].sort((a, b) => (Number(b[amountKey]) || 0) - (Number(a[amountKey]) || 0));
  const top = ranked[0];
  const share = total > 0 ? round1(((Number(top[amountKey]) || 0) / total) * 100) : null;
  const bucket = top.bucket || top.name || 'Largest bucket';
  return `${bucket} holds ${share}% of overdue pesos (${money(top[amountKey])} of ${money(total)}).`;
}

/** Stock value by category donut. */
export function buildInventoryCategoryChartNarrative({
  byCategory = [],
  amountKey = 'amount',
  nameKey = 'name',
} = {}) {
  const rows = (byCategory || []).filter((r) => (Number(r[amountKey]) || 0) > 0);
  if (!rows.length) return emptyChartSentence('category stock value');
  const total = rows.reduce((s, r) => s + (Number(r[amountKey]) || 0), 0);
  const ranked = [...rows].sort((a, b) => (Number(b[amountKey]) || 0) - (Number(a[amountKey]) || 0));
  const top = ranked[0];
  const share = total > 0 ? round1(((Number(top[amountKey]) || 0) / total) * 100) : null;
  const name = top[nameKey] || 'Largest category';
  if (ranked.length === 1) {
    return `All stock value (${money(total)}) is in ${name}.`;
  }
  return `${name} is ${share}% of stock value (${money(top[amountKey])} of ${money(total)}).`;
}

/** Stock status donut (counts). */
export function buildInventoryStatusChartNarrative({
  statusRows = [],
  valueKey = 'value',
  nameKey = 'name',
} = {}) {
  const rows = (statusRows || []).filter((r) => (Number(r[valueKey]) || 0) > 0);
  if (!rows.length) return emptyChartSentence('stock status');
  const total = rows.reduce((s, r) => s + (Number(r[valueKey]) || 0), 0);
  const ranked = [...rows].sort((a, b) => (Number(b[valueKey]) || 0) - (Number(a[valueKey]) || 0));
  const top = ranked[0];
  const share = total > 0 ? round1(((Number(top[valueKey]) || 0) / total) * 100) : null;
  const name = top[nameKey] || 'Largest status';
  const parts = [
    `${total} ${plural(total, 'product', 'products')} across status buckets.`,
    `${name} is ${share}% (${Number(top[valueKey]) || 0} of ${total}).`,
  ];
  return parts.join(' ');
}

/** Org horizontal bars: collected by branch. */
export function buildCollectedByBranchChartNarrative({
  branchRows = [],
  amountKey = 'collected',
  nameKey = 'name',
} = {}) {
  const rows = (branchRows || []).filter((r) => (Number(r[amountKey]) || 0) > 0);
  if (!rows.length) return emptyChartSentence('branch collections');
  const total = rows.reduce((s, r) => s + (Number(r[amountKey]) || 0), 0);
  const ranked = [...rows].sort((a, b) => (Number(b[amountKey]) || 0) - (Number(a[amountKey]) || 0));
  const top = ranked[0];
  const bottom = ranked[ranked.length - 1];
  const parts = [
    `${rows.length} ${plural(rows.length, 'branch', 'branches')} recorded collections totaling ${money(total)}.`,
  ];
  if (ranked.length === 1) {
    parts.push(`${top[nameKey] || top.branchName} recorded ${money(top[amountKey])}.`);
  } else {
    parts.push(
      `${top[nameKey] || top.branchName} led at ${money(top[amountKey])}; ${bottom[nameKey] || bottom.branchName} was lowest at ${money(bottom[amountKey])}.`,
    );
  }
  return parts.join(' ');
}

/** Org donut: branch share of collections. */
export function buildBranchShareChartNarrative({
  branchRows = [],
  amountKey = 'collected',
  nameKey = 'name',
} = {}) {
  const rows = (branchRows || [])
    .map((r) => ({
      name: r[nameKey] || r.branchName || 'Branch',
      amount: Number(r[amountKey] ?? r.amount) || 0,
    }))
    .filter((r) => r.amount > 0);
  if (!rows.length) return emptyChartSentence('branch share');
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const ranked = [...rows].sort((a, b) => b.amount - a.amount);
  const top = ranked[0];
  const share = total > 0 ? round1((top.amount / total) * 100) : null;
  if (ranked.length === 1) {
    return `${top.name} accounts for 100% of collections (${money(total)}).`;
  }
  return `${top.name} holds ${share}% of collections (${money(top.amount)} of ${money(total)}).`;
}

/** Org: overdue by branch bars. */
export function buildOverdueByBranchChartNarrative({
  branchRows = [],
  amountKey = 'overdue',
  nameKey = 'name',
} = {}) {
  const rows = (branchRows || []).filter((r) => (Number(r[amountKey] ?? r.overdueAmount) || 0) > 0);
  if (!rows.length) return emptyChartSentence('branch overdue exposure');
  const total = rows.reduce(
    (s, r) => s + (Number(r[amountKey] ?? r.overdueAmount) || 0),
    0,
  );
  const ranked = [...rows].sort(
    (a, b) => (Number(b[amountKey] ?? b.overdueAmount) || 0) - (Number(a[amountKey] ?? a.overdueAmount) || 0),
  );
  const top = ranked[0];
  const topAmt = Number(top[amountKey] ?? top.overdueAmount) || 0;
  const share = total > 0 ? round1((topAmt / total) * 100) : null;
  return `${top[nameKey] || top.branchName} carries ${share}% of overdue pesos (${money(topAmt)} of ${money(total)}).`;
}

/** Org: stock value by branch. */
export function buildStockByBranchChartNarrative({
  branchRows = [],
  amountKey = 'value',
  nameKey = 'name',
} = {}) {
  const rows = (branchRows || []).filter((r) => (Number(r[amountKey] ?? r.stockValue) || 0) > 0);
  if (!rows.length) return emptyChartSentence('branch stock value');
  const total = rows.reduce(
    (s, r) => s + (Number(r[amountKey] ?? r.stockValue) || 0),
    0,
  );
  const ranked = [...rows].sort(
    (a, b) => (Number(b[amountKey] ?? b.stockValue) || 0) - (Number(a[amountKey] ?? a.stockValue) || 0),
  );
  const top = ranked[0];
  const topAmt = Number(top[amountKey] ?? top.stockValue) || 0;
  const share = total > 0 ? round1((topAmt / total) * 100) : null;
  return `${top[nameKey] || top.branchName} holds ${share}% of stock value (${money(topAmt)} of ${money(total)}).`;
}

function topBottom(rows, valueKey) {
  const list = (rows || []).filter((r) => !r.isUnassigned && (Number(r[valueKey]) || 0) >= 0);
  if (!list.length) return null;
  const sorted = [...list].sort((a, b) => (Number(b[valueKey]) || 0) - (Number(a[valueKey]) || 0));
  return { top: sorted[0], bottom: sorted[sorted.length - 1] };
}

export function buildCollectionsNarrative({ summary, series, collectors, byBranchRows, isOrg }) {
  const total = Number(summary?.totalCollected) || 0;
  const payments = Number(summary?.paymentCount)
    || (collectors || []).reduce((s, c) => s + (Number(c.paymentCount) || 0), 0);
  const avgPayment = Number(summary?.avgPayment)
    || (payments > 0 ? total / payments : 0);
  const { peak, low } = seriesExtremes(series);
  const parts = [
    `Collections totaled ${money(total)} across ${payments} payment${payments === 1 ? '' : 's'} (avg ${money(avgPayment)} per payment).`,
    trendSentence(summary?.trend),
  ];
  if (peak) {
    const day = peak.day || peak.weekStart;
    parts.push(`Peak ${day ? formatDisplayDate(day) : 'day'}: ${money(peak.amount)}.`);
  }
  if (low && peak && low !== peak) {
    const day = low.day || low.weekStart;
    parts.push(`Lowest active day: ${money(low.amount)}${day ? ` (${formatDisplayDate(day)})` : ''}.`);
  }
  if (isOrg) {
    const spread = topBottom(byBranchRows, 'collected');
    if (spread && spread.top !== spread.bottom) {
      parts.push(
        `${spread.top.branchName} led at ${money(spread.top.collected)}; ${spread.bottom.branchName} was lowest at ${money(spread.bottom.collected)}.`,
      );
    }
  } else if ((collectors || []).length > 1) {
    const ranked = [...collectors].sort((a, b) => (Number(b.collected) || 0) - (Number(a.collected) || 0));
    const top = ranked[0];
    const bottom = ranked[ranked.length - 1];
    if (top && bottom && top.id !== bottom.id) {
      parts.push(
        `${top.name} led collectors at ${money(top.collected)}; ${bottom.name} was lowest at ${money(bottom.collected)}.`,
      );
    }
  }
  return parts.filter(Boolean).join(' ');
}

export function buildSalesNarrative({ summary, series, agents, byBranchRows, isOrg }) {
  const total = Number(summary?.totalActual) || 0;
  const invoices = Number(summary?.totalInvoices) || 0;
  const aov = Number(summary?.avgInvoice) || (invoices > 0 ? total / invoices : 0);
  const { peak, low } = seriesExtremes(series);
  const parts = [
    `Confirmed sales totaled ${money(total)} across ${invoices} invoice${invoices === 1 ? '' : 's'} (AOV ${money(aov)}).`,
    trendSentence(summary?.trend),
  ];
  if (summary?.largestInvoice != null || summary?.smallestInvoice != null) {
    if (Number(summary.largestInvoice) > 0) {
      parts.push(
        `Invoice range ${money(summary.smallestInvoice)} – ${money(summary.largestInvoice)}.`,
      );
    }
  }
  if (peak) {
    const day = peak.day || peak.weekStart;
    parts.push(`Peak ${day ? formatDisplayDate(day) : 'day'}: ${money(peak.amount)}.`);
  }
  if (low && peak && low !== peak) {
    parts.push(`Lowest active day: ${money(low.amount)}.`);
  }
  if (isOrg) {
    const spread = topBottom(byBranchRows, 'confirmedSales')
      || topBottom(byBranchRows, 'revenue')
      || topBottom(byBranchRows, 'totalSales');
    if (spread && spread.top !== spread.bottom) {
      const topVal = spread.top.confirmedSales ?? spread.top.revenue ?? spread.top.totalSales;
      const botVal = spread.bottom.confirmedSales ?? spread.bottom.revenue ?? spread.bottom.totalSales;
      parts.push(
        `${spread.top.branchName} led at ${money(topVal)}; ${spread.bottom.branchName} was lowest at ${money(botVal)}.`,
      );
    }
  } else if ((agents || []).length > 1) {
    const ranked = [...agents].sort((a, b) => (Number(b.revenue) || 0) - (Number(a.revenue) || 0));
    const top = ranked[0];
    const bottom = ranked[ranked.length - 1];
    if (top && bottom && top.id !== bottom.id) {
      parts.push(`${top.name} led agents at ${money(top.revenue)}; ${bottom.name} was lowest at ${money(bottom.revenue)}.`);
    }
  }
  return parts.filter(Boolean).join(' ');
}

export function buildDelinquencyNarrative({ summary, pointInTime, accounts, byBranchRows, aging, isOrg }) {
  const exposure = pointInTime || summary || {};
  const overdue = Number(exposure.overdueAmount ?? summary?.overdueAmount) || 0;
  const accountsCount = Number(exposure.overdueAccounts ?? summary?.overdueAccounts) || 0;
  const par = exposure.parPct ?? summary?.parPct;
  const avgDpd = summary?.avgDpd;
  const maxDpd = summary?.maxDpd;
  const avgBal = summary?.avgOverdueBalance
    ?? (accountsCount > 0 ? overdue / accountsCount : 0);
  const parts = [
    `Overdue exposure is ${money(overdue)} across ${accountsCount} account${accountsCount === 1 ? '' : 's'}${par != null ? ` (PAR ${par}%)` : ''}.`,
    trendSentence(summary?.trend, { invert: true }),
  ];
  if (avgDpd != null) parts.push(`Average days past due: ${avgDpd}.`);
  if (maxDpd != null) parts.push(`Oldest account: ${maxDpd} days overdue.`);
  if (avgBal > 0) parts.push(`Average overdue balance per account: ${money(avgBal)}.`);
  const agingShares = sharePercents((aging || []).map((a) => a.amount));
  const topBucket = (aging || [])
    .map((a, i) => ({ ...a, share: agingShares[i] }))
    .filter((a) => (Number(a.amount) || 0) > 0)
    .sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0))[0];
  if (topBucket?.share != null) {
    parts.push(`${topBucket.bucket} holds ${topBucket.share}% of overdue pesos.`);
  }
  if (isOrg) {
    const spread = topBottom(byBranchRows, 'overdueAmount');
    if (spread && spread.top !== spread.bottom) {
      parts.push(
        `${spread.top.branchName} carries ${money(spread.top.overdueAmount)}; ${spread.bottom.branchName} is lowest at ${money(spread.bottom.overdueAmount)}.`,
      );
    }
  } else if ((accounts || []).length) {
    const byCollector = new Map();
    for (const a of accounts) {
      const key = a.collectorName || 'Unassigned';
      byCollector.set(key, (byCollector.get(key) || 0) + (Number(a.outstanding) || 0));
    }
    const ranked = [...byCollector.entries()].sort((a, b) => b[1] - a[1]);
    if (ranked.length > 1) {
      parts.push(`${ranked[0][0]} holds the largest overdue book at ${money(ranked[0][1])}.`);
    }
  }
  return parts.filter(Boolean).join(' ');
}

export function buildInventoryNarrative({
  stockValue,
  unitsSold,
  sellThroughPct,
  outOfStock,
  avgStockValuePerSku,
  byBranchRows,
  byCategory,
  isOrg,
}) {
  const parts = [
    `Stock value is ${money(stockValue)} with ${unitsSold || 0} unit${Number(unitsSold) === 1 ? '' : 's'} sold in range.`,
  ];
  if (sellThroughPct != null) parts.push(`Sell-through ${sellThroughPct}%.`);
  if (avgStockValuePerSku != null) parts.push(`Average stock value per SKU ${money(avgStockValuePerSku)}.`);
  if (outOfStock != null) parts.push(`${outOfStock} SKU${Number(outOfStock) === 1 ? '' : 's'} out of stock.`);
  if (isOrg) {
    const spread = topBottom(byBranchRows, 'stockValue');
    if (spread && spread.top !== spread.bottom) {
      parts.push(
        `${spread.top.branchName} holds ${money(spread.top.stockValue)}; ${spread.bottom.branchName} holds ${money(spread.bottom.stockValue)}.`,
      );
    }
  }
  const cats = byCategory || [];
  if (cats.length) {
    const shares = sharePercents(cats.map((c) => c.amount));
    const ranked = cats
      .map((c, i) => ({ ...c, share: shares[i] }))
      .filter((c) => (Number(c.amount) || 0) > 0)
      .sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0));
    if (ranked[0]?.share != null) {
      parts.push(`${ranked[0].name} is ${ranked[0].share}% of stock value.`);
    }
  }
  return parts.filter(Boolean).join(' ');
}

export function buildBranchComparisonNarrative({ rows, totals }) {
  const list = (rows || []).filter((r) => !r.isUnassigned && r.hasData);
  if (!list.length) {
    return 'No branch activity is available for the selected period.';
  }
  const n = list.length;
  const avgCollected = (Number(totals?.collected) || 0) / n;
  const avgSales = (Number(totals?.confirmedSales) || 0) / n;
  const collSpread = topBottom(list, 'collected');
  const salesSpread = topBottom(list, 'confirmedSales');
  const overdueSpread = topBottom(list, 'overdueAmount');
  const parts = [
    `Network average collection ${money(avgCollected)} and sales ${money(avgSales)} across ${n} branch${n === 1 ? '' : 'es'} with data.`,
  ];
  if (collSpread && collSpread.top !== collSpread.bottom) {
    parts.push(
      `Collections spread: ${collSpread.top.branchName} ${money(collSpread.top.collected)} vs ${collSpread.bottom.branchName} ${money(collSpread.bottom.collected)}.`,
    );
  }
  if (salesSpread && salesSpread.top !== salesSpread.bottom) {
    parts.push(
      `Sales spread: ${salesSpread.top.branchName} ${money(salesSpread.top.confirmedSales)} vs ${salesSpread.bottom.branchName} ${money(salesSpread.bottom.confirmedSales)}.`,
    );
  }
  if (overdueSpread?.top) {
    parts.push(
      `Highest overdue exposure: ${overdueSpread.top.branchName} at ${money(overdueSpread.top.overdueAmount)}.`,
    );
  }
  return parts.join(' ');
}

/**
 * Spread of a daily (or weekly) series, periods with no activity included.
 * Standard deviation and CV use every period; median and mean-per-active use only periods with a positive amount.
 */
export function seriesDistribution(series = [], { amountKey = 'amount', unitKey = 'day' } = {}) {
  const rows = series || [];
  const amounts = rows.map((r) => Number(r[amountKey]) || 0);
  const periods = amounts.length;
  const total = amounts.reduce((s, v) => s + v, 0);
  const activeAmounts = amounts.filter((v) => v > 0).sort((a, b) => a - b);
  const activePeriods = activeAmounts.length;
  const mean = periods ? total / periods : 0;
  const std = periods ? Math.sqrt(amounts.reduce((s, v) => s + (v - mean) ** 2, 0) / periods) : 0;
  let median = null;
  if (activePeriods) {
    const mid = Math.floor(activePeriods / 2);
    median = activePeriods % 2 ? activeAmounts[mid] : (activeAmounts[mid - 1] + activeAmounts[mid]) / 2;
  }
  let longestGap = 0;
  let longestGapEnd = null;
  let run = 0;
  rows.forEach((r, i) => {
    if (amounts[i] > 0) {
      run = 0;
      return;
    }
    run += 1;
    if (run > longestGap) {
      longestGap = run;
      longestGapEnd = r[unitKey] || null;
    }
  });
  const zeroPeriods = rows.filter((_, i) => amounts[i] <= 0).map((r) => r[unitKey]).filter(Boolean);
  return {
    periods,
    activePeriods,
    zeroPeriods,
    total,
    mean,
    std,
    cv: mean > 0 ? std / mean : null,
    median,
    meanActive: activePeriods ? total / activePeriods : null,
    longestGap,
    longestGapEnd,
  };
}

/** Share of a period's total held by its largest active period, and the average without it. */
export function peakConcentration(series = [], { amountKey = 'amount' } = {}) {
  const amounts = (series || []).map((r) => Number(r[amountKey]) || 0);
  const total = amounts.reduce((s, v) => s + v, 0);
  const peak = Math.max(0, ...amounts);
  if (total <= 0 || peak <= 0) return null;
  const withoutPeak = amounts.length > 1 ? (total - peak) / (amounts.length - 1) : null;
  return {
    peak,
    share: peak / total,
    averageAll: total / amounts.length,
    averageWithoutPeak: withoutPeak,
  };
}

/** Confirmed amount in the last k periods against the share an even spread would give them. */
export function endingStretch(series = [], { amountKey = 'amount' } = {}) {
  const amounts = (series || []).map((r) => Number(r[amountKey]) || 0);
  const k = Math.min(3, Math.floor(amounts.length / 2));
  const total = amounts.reduce((s, v) => s + v, 0);
  if (k < 1 || total <= 0) return null;
  const tail = amounts.slice(-k).reduce((s, v) => s + v, 0);
  return { k, tail, share: tail / total, evenShare: k / amounts.length };
}

/** Branch concentration over named branches with activity: top share, gap to second, Herfindahl index. */
export function branchConcentration(rows = [], { valueKey = 'revenue' } = {}) {
  const named = (rows || [])
    .filter((r) => !r.isUnassigned && (Number(r[valueKey]) || 0) > 0)
    .sort((a, b) => (Number(b[valueKey]) || 0) - (Number(a[valueKey]) || 0));
  const total = named.reduce((s, r) => s + (Number(r[valueKey]) || 0), 0);
  if (!named.length || total <= 0) return null;
  const shares = named.map((r) => (Number(r[valueKey]) || 0) / total);
  const hhi = shares.reduce((s, x) => s + x * x, 0);
  const second = named[1] || null;
  return {
    count: named.length,
    top: named[0],
    topShare: shares[0],
    second,
    gap: second ? (Number(named[0][valueKey]) || 0) - (Number(second[valueKey]) || 0) : null,
    hhi,
    evenHhi: 1 / named.length,
  };
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * Run-rate projection for a range that starts on the 1st and stops before month end.
 * Returns null when the range is not a month-to-date window (no projection is shown then).
 */
export function monthEndRunRate({ avgDaily, dateFrom, dateTo } = {}) {
  const from = String(dateFrom || '').slice(0, 10);
  const to = String(dateTo || '').slice(0, 10);
  const m = from.match(/^(\d{4})-(\d{2})-01$/);
  if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(to) || !(Number(avgDaily) > 0)) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const monthEnd = `${m[1]}-${m[2]}-${String(lastDay).padStart(2, '0')}`;
  if (to >= monthEnd) return null;
  return {
    monthName: MONTH_NAMES[month - 1],
    lastDay,
    projected: Number(avgDaily) * lastDay,
  };
}
