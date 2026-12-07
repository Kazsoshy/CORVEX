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
  if (!trend || trend.direction == null || trend.label === 'No prior data') {
    return 'No prior period is available for comparison.';
  }
  const pct = Math.abs(Number(trend.pct) || 0);
  if (trend.direction === 'flat' || pct === 0) {
    return 'Unchanged versus the previous equivalent period.';
  }
  const upIsGood = !invert;
  const improved = trend.direction === 'up' ? upIsGood : !upIsGood;
  const verb = improved ? 'improved' : 'softened';
  const dir = trend.direction === 'up' ? 'Up' : 'Down';
  return `${dir} ${pct}% versus the previous equivalent period (${verb}).`;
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
