import { formatCurrency, formatDisplayDate } from './formatters.js';

function money(n) {
  return formatCurrency(n);
}

function plural(n, one, many) {
  return Number(n) === 1 ? one : many;
}

/**
 * Factual collector summary sentences (templates only). No advice, causes, ranks, or scores.
 * @returns {string[]}
 */
export function buildCollectorSummarySentences({
  summary,
  expected,
  collectors = [],
} = {}) {
  const assigned = collectors.filter((c) => c.hasAssignments);
  const lastDay = summary?.lastCollectionAt;
  if (!assigned.length) {
    const last = lastDay
      ? ` Last collection recorded ${formatDisplayDate(lastDay)}.`
      : '';
    return [`No stops were assigned in this period.${last}`];
  }

  const sentences = [];
  const collected = Number(summary?.totalCollected) || 0;
  const branchExpected = Number(expected?.branchExpected ?? summary?.branchExpected) || 0;
  const pct = summary?.cashReceivedPct != null
    ? summary.cashReceivedPct
    : (branchExpected > 0
      ? Math.round((collected / branchExpected) * 1000) / 10
      : null);
  if (branchExpected > 0 && pct != null) {
    sentences.push(
      `Collected ${money(collected)} (${pct}% of ${money(branchExpected)} expected).`,
    );
  } else {
    sentences.push(`Collected ${money(collected)}.`);
  }

  const share = summary?.largestCollectorShare;
  if (share?.name && Number(share.amount) > 0) {
    sentences.push(
      `${assigned.length} ${plural(assigned.length, 'collector had', 'collectors had')} assigned stops; ${share.name} recorded ${share.pct}% of collections (${money(share.amount)}).`,
    );
  } else {
    sentences.push(
      `${assigned.length} ${plural(assigned.length, 'collector had', 'collectors had')} assigned stops.`,
    );
  }

  const closed = Number(summary?.visitsDone) || 0;
  const assignedStops = Number(summary?.visitsAssigned) || 0;
  const pastDue = Number(summary?.pastDueOpen) || 0;
  const noPay = Number(summary?.workedNoCash) || 0;
  const notYet = Number(summary?.notYetDue) || 0;
  sentences.push(
    `Stops closed ${closed} of ${assignedStops} (collected ${closed}, visited without payment ${noPay}, past due still open ${pastDue}, not yet due ${notYet}).`,
  );

  const kept = Number(summary?.promisesKept) || 0;
  const due = Number(summary?.promisesDue) || 0;
  const waiting = Number(summary?.promisesWaiting) || 0;
  const dueInclusive = due + waiting;
  if (dueInclusive <= 0) {
    sentences.push('No promises were due in this period.');
  } else {
    let line = `Promises kept ${kept} of ${dueInclusive}.`;
    if (waiting > 0) {
      line += ` ${waiting} ${plural(waiting, 'is', 'are')} waiting for ${plural(waiting, 'its', 'their')} date.`;
    }
    sentences.push(line);
  }

  const days = Number(summary?.daysWithCollections) || 0;
  const peak = summary?.peakCollectionDay;
  if (days > 0 && peak?.day) {
    sentences.push(
      `Collections on ${days} ${plural(days, 'day', 'days')}; peak ${formatDisplayDate(peak.day)} at ${money(peak.amount)}.`,
    );
  } else if (days > 0) {
    sentences.push(`Collections on ${days} ${plural(days, 'day', 'days')}.`);
  }

  const leave = Number(summary?.leaveDaysExcluded) || 0;
  if (leave > 0) {
    sentences.push(
      `${leave} confirmed leave ${plural(leave, 'day was', 'days were')} excluded from stop counts.`,
    );
  }

  return sentences.slice(0, 5);
}

/**
 * Factual sales summary sentences (templates only).
 * @returns {string[]}
 */
export function buildSalesSummarySentences({ summary } = {}) {
  const revenue = Number(summary?.totalConfirmedRevenue) || 0;
  const invoices = Number(summary?.invoices) || 0;
  const lastDay = summary?.lastConfirmedSaleAt;
  if (revenue <= 0 && invoices <= 0) {
    const last = lastDay
      ? ` Last confirmed sale recorded ${formatDisplayDate(lastDay)}.`
      : '';
    return [`No confirmed sales in this period.${last}`];
  }

  const sentences = [];
  const avg = summary?.avgInvoice != null
    ? Number(summary.avgInvoice)
    : (invoices > 0 ? revenue / invoices : null);
  if (avg != null && invoices > 0) {
    sentences.push(
      `Confirmed revenue ${money(revenue)} across ${invoices} ${plural(invoices, 'invoice', 'invoices')} (average ${money(avg)}).`,
    );
  } else {
    sentences.push(`Confirmed revenue ${money(revenue)}.`);
  }

  const newCust = Number(summary?.newCustomers) || 0;
  sentences.push(
    `${newCust} new ${plural(newCust, 'customer', 'customers')}.`,
  );

  const agents = Number(summary?.agentsWithConfirmedSales) || 0;
  if (agents > 0) {
    sentences.push(
      `${agents} ${plural(agents, 'agent had', 'agents had')} confirmed sales.`,
    );
  }

  const peak = summary?.peakRevenueDay;
  if (peak?.day && Number(peak.amount) > 0) {
    sentences.push(
      `Peak day ${formatDisplayDate(peak.day)} at ${money(peak.amount)}.`,
    );
  }

  const trend = summary?.revenueTrend;
  if (trend?.label) {
    sentences.push(trend.label === 'No prior data'
      ? 'No prior data for the previous period.'
      : `Change vs previous period: ${trend.label}.`);
  }

  return sentences.slice(0, 5);
}

export function accountUnavailableLabel(count) {
  const n = Number(count) || 0;
  if (n <= 0) return null;
  return `Expected is not available for ${n} ${plural(n, 'account', 'accounts')}`;
}

function round1(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}

function emptySeriesSentence(subject) {
  return `No ${subject} recorded for the selected period.`;
}

function seriesPeakShare(series = [], amountKey = 'amount') {
  const active = (series || []).filter((row) => (Number(row[amountKey]) || 0) > 0);
  if (!active.length) return null;
  let peak = active[0];
  for (const row of active) {
    if ((Number(row[amountKey]) || 0) > (Number(peak[amountKey]) || 0)) peak = row;
  }
  const total = (series || []).reduce((s, row) => s + (Number(row[amountKey]) || 0), 0);
  const peakAmt = Number(peak[amountKey]) || 0;
  return {
    peak,
    peakAmt,
    total,
    activeCount: active.length,
    share: total > 0 ? round1((peakAmt / total) * 100) : null,
  };
}

/** Chart-scoped: collections per day/week bars. */
export function buildCollectionsPerDayChartSentences({
  cashSeries = [],
  chartGroupBy = 'day',
  totalCollected,
} = {}) {
  const unit = chartGroupBy === 'week' ? 'week' : 'day';
  const unitPlural = chartGroupBy === 'week' ? 'weeks' : 'days';
  const stats = seriesPeakShare(cashSeries);
  const total = totalCollected != null ? Number(totalCollected) || 0 : (stats?.total || 0);
  if (!stats || total <= 0) {
    return [emptySeriesSentence('collections')];
  }
  const when = stats.peak.day || stats.peak.weekStart;
  const sentences = [
    `Collections on ${stats.activeCount} ${plural(stats.activeCount, unit, unitPlural)}; total ${money(total)}.`,
  ];
  if (when) {
    sentences.push(
      `Peak ${unit} ${formatDisplayDate(when)} at ${money(stats.peakAmt)}${stats.share != null ? ` (${stats.share}% of total)` : ''}.`,
    );
  }
  return sentences;
}

/** Chart-scoped: stop outcomes donut. */
export function buildStopOutcomesChartSentences({ stopOutcomes = {} } = {}) {
  const collected = Number(stopOutcomes.collected) || 0;
  const noPay = Number(stopOutcomes.visitedWithoutPayment) || 0;
  const pastDue = Number(stopOutcomes.pastDueOpen) || 0;
  const notYet = Number(stopOutcomes.notYetDue) || 0;
  const total = Number(stopOutcomes.total) || (collected + noPay + pastDue + notYet);
  if (total <= 0) {
    return [emptySeriesSentence('stop outcomes')];
  }
  const slices = [
    { name: 'Collected', count: collected },
    { name: 'Visited without payment', count: noPay },
    { name: 'Past due and still open', count: pastDue },
    { name: 'Not yet due', count: notYet },
  ].filter((s) => s.count > 0);
  const top = [...slices].sort((a, b) => b.count - a.count)[0];
  const share = total > 0 ? round1((top.count / total) * 100) : null;
  return [
    `${total} ${plural(total, 'stop', 'stops')} in this period.`,
    `${top.name} is the largest outcome at ${share}% (${top.count} of ${total}).`,
  ];
}

/** Chart-scoped: confirmed revenue per day/week. */
export function buildRevenuePerDayChartSentences({
  revenueSeries = [],
  chartGroupBy = 'day',
  totalRevenue,
} = {}) {
  const unit = chartGroupBy === 'week' ? 'week' : 'day';
  const unitPlural = chartGroupBy === 'week' ? 'weeks' : 'days';
  const stats = seriesPeakShare(revenueSeries);
  const total = totalRevenue != null ? Number(totalRevenue) || 0 : (stats?.total || 0);
  if (!stats || total <= 0) {
    return [emptySeriesSentence('confirmed revenue')];
  }
  const when = stats.peak.day || stats.peak.weekStart;
  const sentences = [
    `Confirmed revenue on ${stats.activeCount} ${plural(stats.activeCount, unit, unitPlural)}; total ${money(total)}.`,
  ];
  if (when) {
    sentences.push(
      `Peak ${unit} ${formatDisplayDate(when)} at ${money(stats.peakAmt)}${stats.share != null ? ` (${stats.share}% of total)` : ''}.`,
    );
  }
  return sentences;
}

/** Chart-scoped: revenue by agent donut. */
export function buildRevenueByAgentChartSentences({ revenueByAgent = [] } = {}) {
  const rows = (revenueByAgent || []).filter((r) => (Number(r.amount) || 0) > 0);
  if (!rows.length) {
    return [emptySeriesSentence('agent revenue')];
  }
  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const ranked = [...rows].sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0));
  const top = ranked[0];
  const share = total > 0 ? round1(((Number(top.amount) || 0) / total) * 100) : null;
  if (ranked.length === 1) {
    return [`All confirmed revenue (${money(total)}) is from ${top.name || 'one agent'}.`];
  }
  return [
    `${rows.length} ${plural(rows.length, 'agent', 'agents')} with confirmed revenue totaling ${money(total)}.`,
    `${top.name} recorded ${share}% (${money(top.amount)}).`,
  ];
}

/** Scorecard: collector daily cash bars. */
export function buildCollectorDailyCashChartSentences({ cashSeries = [], total } = {}) {
  const stats = seriesPeakShare(cashSeries);
  const chartTotal = total != null ? Number(total) || 0 : (stats?.total || 0);
  if (!stats || chartTotal <= 0) {
    return [emptySeriesSentence('collections')];
  }
  const when = stats.peak.day || stats.peak.weekStart || stats.peak.label;
  const sentences = [
    `Cash collected on ${stats.activeCount} ${plural(stats.activeCount, 'day', 'days')}; total ${money(chartTotal)}.`,
  ];
  if (when) {
    const label = String(when).length === 10 ? formatDisplayDate(when) : String(when);
    sentences.push(
      `Peak day ${label} at ${money(stats.peakAmt)}${stats.share != null ? ` (${stats.share}% of total)` : ''}.`,
    );
  }
  return sentences;
}
