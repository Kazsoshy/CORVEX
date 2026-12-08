import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * Mirror of src/utils/staffPerformanceSummary.js templates for Node tests
 * (Vite frontend util). Keep sentences aligned with the UI helper.
 */
function money(n) {
  const value = Number(n);
  const safe = Number.isFinite(value) ? value : 0;
  return `₱${safe.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function plural(n, one, many) {
  return Number(n) === 1 ? one : many;
}

function accountUnavailableLabel(count) {
  const n = Number(count) || 0;
  if (n <= 0) return null;
  return `Expected is not available for ${n} ${plural(n, 'account', 'accounts')}`;
}

function buildCollectorSummarySentences({ summary, expected, collectors = [] } = {}) {
  const assigned = collectors.filter((c) => c.hasAssignments);
  if (!assigned.length) {
    const last = summary?.lastCollectionAt ? ` Last collection recorded ${summary.lastCollectionAt}.` : '';
    return [`No stops were assigned in this period.${last}`];
  }
  const sentences = [];
  const collected = Number(summary?.totalCollected) || 0;
  const branchExpected = Number(expected?.branchExpected ?? summary?.branchExpected) || 0;
  const pct = summary?.cashReceivedPct;
  if (branchExpected > 0 && pct != null) {
    sentences.push(`Collected ${money(collected)} (${pct}% of ${money(branchExpected)} expected).`);
  } else {
    sentences.push(`Collected ${money(collected)}.`);
  }
  sentences.push(
    `${assigned.length} ${plural(assigned.length, 'collector had', 'collectors had')} assigned stops.`,
  );
  return sentences;
}

test('collector summary: zero assignments', () => {
  const lines = buildCollectorSummarySentences({
    summary: { lastCollectionAt: '2026-12-05' },
    collectors: [{ hasAssignments: false }],
  });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /No stops were assigned/);
  assert.match(lines[0], /2026-12-05/);
});

test('collector summary: one active collector', () => {
  const lines = buildCollectorSummarySentences({
    summary: { totalCollected: 1000, cashReceivedPct: 50, branchExpected: 2000 },
    expected: { branchExpected: 2000 },
    collectors: [{ hasAssignments: true, name: 'Ada', collectedAmount: 1000 }],
  });
  assert.match(lines[0], /Collected/);
  assert.match(lines[0], /50%/);
  assert.match(lines[1], /1 collector had/);
});

test('collector summary: several collectors', () => {
  const lines = buildCollectorSummarySentences({
    summary: { totalCollected: 3000 },
    collectors: [
      { hasAssignments: true },
      { hasAssignments: true },
      { hasAssignments: false },
    ],
  });
  assert.match(lines[1], /2 collectors had/);
});

test('account unavailable pluralization', () => {
  assert.equal(accountUnavailableLabel(0), null);
  assert.equal(accountUnavailableLabel(1), 'Expected is not available for 1 account');
  assert.equal(accountUnavailableLabel(2), 'Expected is not available for 2 accounts');
});

function round1(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}

function seriesPeakShare(series = [], amountKey = 'amount') {
  const active = series.filter((row) => (Number(row[amountKey]) || 0) > 0);
  if (!active.length) return null;
  let peak = active[0];
  for (const row of active) {
    if ((Number(row[amountKey]) || 0) > (Number(peak[amountKey]) || 0)) peak = row;
  }
  const total = series.reduce((s, row) => s + (Number(row[amountKey]) || 0), 0);
  const peakAmt = Number(peak[amountKey]) || 0;
  return {
    peak,
    peakAmt,
    total,
    activeCount: active.length,
    share: total > 0 ? round1((peakAmt / total) * 100) : null,
  };
}

function buildCollectionsPerDayChartSentences({ cashSeries = [], chartGroupBy = 'day', totalCollected } = {}) {
  const unit = chartGroupBy === 'week' ? 'week' : 'day';
  const unitPlural = chartGroupBy === 'week' ? 'weeks' : 'days';
  const stats = seriesPeakShare(cashSeries);
  const total = totalCollected != null ? Number(totalCollected) || 0 : (stats?.total || 0);
  if (!stats || total <= 0) return ['No collections recorded for the selected period.'];
  const when = stats.peak.day || stats.peak.weekStart;
  const sentences = [
    `Collections on ${stats.activeCount} ${plural(stats.activeCount, unit, unitPlural)}; total ${money(total)}.`,
  ];
  if (when) {
    sentences.push(
      `Peak ${unit} ${when} at ${money(stats.peakAmt)}${stats.share != null ? ` (${stats.share}% of total)` : ''}.`,
    );
  }
  return sentences;
}

function buildStopOutcomesChartSentences({ stopOutcomes = {} } = {}) {
  const collected = Number(stopOutcomes.collected) || 0;
  const noPay = Number(stopOutcomes.visitedWithoutPayment) || 0;
  const pastDue = Number(stopOutcomes.pastDueOpen) || 0;
  const notYet = Number(stopOutcomes.notYetDue) || 0;
  const total = Number(stopOutcomes.total) || (collected + noPay + pastDue + notYet);
  if (total <= 0) return ['No stop outcomes recorded for the selected period.'];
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

function buildRevenueByAgentChartSentences({ revenueByAgent = [] } = {}) {
  const rows = revenueByAgent.filter((r) => (Number(r.amount) || 0) > 0);
  if (!rows.length) return ['No agent revenue recorded for the selected period.'];
  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const ranked = [...rows].sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0));
  const top = ranked[0];
  if (ranked.length === 1) {
    return [`All confirmed revenue (${money(total)}) is from ${top.name}.`];
  }
  const share = round1(((Number(top.amount) || 0) / total) * 100);
  return [
    `${rows.length} agents with confirmed revenue totaling ${money(total)}.`,
    `${top.name} recorded ${share}% (${money(top.amount)}).`,
  ];
}

test('collections per day chart: empty', () => {
  const lines = buildCollectionsPerDayChartSentences({ cashSeries: [] });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /No collections/);
});

test('collections per day chart: peak share matches series sum', () => {
  const series = [
    { day: '2026-12-01', amount: 100 },
    { day: '2026-12-02', amount: 300 },
  ];
  const lines = buildCollectionsPerDayChartSentences({ cashSeries: series });
  assert.match(lines[0], /2 days/);
  assert.match(lines[0], new RegExp(money(400).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(lines[1], /75% of total/);
});

test('stop outcomes chart: pluralization and largest slice', () => {
  const lines = buildStopOutcomesChartSentences({
    stopOutcomes: { collected: 1, visitedWithoutPayment: 0, pastDueOpen: 0, notYetDue: 0, total: 1 },
  });
  assert.match(lines[0], /1 stop/);
  assert.match(lines[1], /Collected is the largest/);
  assert.match(lines[1], /100%/);
});

test('revenue by agent: single vs multi', () => {
  const one = buildRevenueByAgentChartSentences({
    revenueByAgent: [{ name: 'Ada', amount: 500 }],
  });
  assert.match(one[0], /All confirmed revenue/);
  const multi = buildRevenueByAgentChartSentences({
    revenueByAgent: [
      { name: 'Ada', amount: 750 },
      { name: 'Ben', amount: 250 },
    ],
  });
  assert.match(multi[0], /2 agents/);
  assert.match(multi[1], /Ada recorded 75%/);
});
