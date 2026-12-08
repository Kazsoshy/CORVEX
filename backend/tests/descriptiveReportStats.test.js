import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * Mirror of src/utils/descriptiveReportStats.js chart templates for Node tests.
 * Keep sentences aligned with the UI helper.
 */

function money(n) {
  const value = Number(n);
  const safe = Number.isFinite(value) ? value : 0;
  return `₱${safe.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function round1(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}

function formatDisplayDate(iso) {
  if (!iso) return '';
  const d = String(iso).slice(0, 10);
  return d;
}

function seriesExtremes(series = [], amountKey = 'amount') {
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

function sharePercents(values = []) {
  const nums = values.map((v) => Math.max(0, Number(v) || 0));
  const total = nums.reduce((s, n) => s + n, 0);
  if (total <= 0) return nums.map(() => null);
  return nums.map((n) => round1((n / total) * 100));
}

function trendSentence(trend) {
  if (!trend || trend.direction == null || trend.label === 'No prior data') {
    return 'No prior period is available for comparison.';
  }
  const pct = Math.abs(Number(trend.pct) || 0);
  if (trend.direction === 'flat' || pct === 0) {
    return 'Unchanged vs previous period.';
  }
  const dir = trend.direction === 'up' ? 'Up' : 'Down';
  return `${dir} ${pct}% vs previous period.`;
}

function buildDailyCollectionsChartNarrative({ series = [], chartGroupBy = 'day', total } = {}) {
  const unit = chartGroupBy === 'week' ? 'week' : 'day';
  const unitPlural = chartGroupBy === 'week' ? 'weeks' : 'days';
  const active = series.filter((row) => (Number(row.amount) || 0) > 0);
  const seriesSum = series.reduce((s, row) => s + (Number(row.amount) || 0), 0);
  const chartTotal = total != null ? Number(total) || 0 : seriesSum;
  if (!active.length || chartTotal <= 0) {
    return 'No collections recorded for the selected period.';
  }
  const { peak } = seriesExtremes(series);
  const parts = [
    `Collections on ${active.length} ${active.length === 1 ? unit : unitPlural}; total ${money(chartTotal)}.`,
  ];
  if (peak) {
    const when = peak.day || peak.weekStart;
    const peakAmt = Number(peak.amount) || 0;
    const share = chartTotal > 0 ? round1((peakAmt / chartTotal) * 100) : null;
    parts.push(
      `Peak ${unit}${when ? ` ${formatDisplayDate(when)}` : ''}: ${money(peakAmt)}${share != null ? ` (${share}% of total)` : ''}.`,
    );
  }
  return parts.join(' ');
}

function buildPaymentMethodChartNarrative({ methodSeries = [] } = {}) {
  const rows = methodSeries.filter((r) => (Number(r.amount) || 0) > 0);
  if (!rows.length) return 'No payment method activity recorded for the selected period.';
  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const ranked = [...rows].sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0));
  const top = ranked[0];
  const share = total > 0 ? round1(((Number(top.amount) || 0) / total) * 100) : null;
  if (ranked.length === 1) {
    return `All collections (${money(total)}) were recorded as ${top.method}.`;
  }
  return `${top.method} was ${share}% of collections (${money(top.amount)} of ${money(total)}).`;
}

function buildCashCreditChartNarrative({ cashCredit = [] } = {}) {
  const rows = cashCredit.filter((r) => (Number(r.amount) || 0) > 0);
  if (!rows.length) return 'No cash or credit sales recorded for the selected period.';
  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const shares = sharePercents(rows.map((r) => r.amount));
  if (rows.length === 1) {
    return `All confirmed sales (${money(total)}) were ${rows[0].name}.`;
  }
  const parts = rows.map((r, i) => `${r.name} ${shares[i]}% (${money(r.amount)})`);
  return `Cash vs credit: ${parts.join('; ')}. Total ${money(total)}.`;
}

function buildAgingChartNarrative({ aging = [] } = {}) {
  const rows = aging.filter((r) => (Number(r.amount) || 0) > 0);
  if (!rows.length) return 'No overdue aging recorded for the selected period.';
  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const ranked = [...rows].sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0));
  const top = ranked[0];
  const share = total > 0 ? round1(((Number(top.amount) || 0) / total) * 100) : null;
  return `${top.bucket} holds ${share}% of overdue pesos (${money(top.amount)} of ${money(total)}).`;
}

test('trendSentence is neutral (no improved/softened)', () => {
  assert.match(trendSentence({ direction: 'up', pct: 12 }), /Up 12% vs previous period/);
  assert.doesNotMatch(trendSentence({ direction: 'up', pct: 12 }), /improved|softened/);
  assert.match(trendSentence({ direction: 'down', pct: 5 }), /Down 5%/);
  assert.doesNotMatch(trendSentence({ direction: 'down', pct: 5 }), /improved|softened/);
});

test('daily collections: empty series', () => {
  assert.equal(
    buildDailyCollectionsChartNarrative({ series: [] }),
    'No collections recorded for the selected period.',
  );
});

test('daily collections: one day vs multi-day + peak share', () => {
  const one = buildDailyCollectionsChartNarrative({
    series: [{ day: '2026-12-01', amount: 1000 }],
    total: 1000,
  });
  assert.match(one, /1 day/);
  assert.match(one, /100% of total/);

  const multi = buildDailyCollectionsChartNarrative({
    series: [
      { day: '2026-12-01', amount: 100 },
      { day: '2026-12-02', amount: 300 },
      { day: '2026-12-03', amount: 0 },
    ],
  });
  assert.match(multi, /2 days/);
  assert.match(multi, /2026-12-02/);
  assert.match(multi, /75% of total/);
  const sum = 400;
  assert.match(multi, new RegExp(money(sum).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('payment method: all-in-one-slice', () => {
  const text = buildPaymentMethodChartNarrative({
    methodSeries: [{ method: 'Cash', amount: 500 }],
  });
  assert.match(text, /All collections/);
  assert.match(text, /Cash/);
});

test('payment method: split shares', () => {
  const text = buildPaymentMethodChartNarrative({
    methodSeries: [
      { method: 'Cash', amount: 750 },
      { method: 'GCash', amount: 250 },
    ],
  });
  assert.match(text, /Cash was 75%/);
});

test('cash credit split', () => {
  const empty = buildCashCreditChartNarrative({ cashCredit: [] });
  assert.match(empty, /No cash or credit/);
  const split = buildCashCreditChartNarrative({
    cashCredit: [
      { name: 'Cash', amount: 60 },
      { name: 'Credit', amount: 40 },
    ],
  });
  assert.match(split, /Cash 60%/);
  assert.match(split, /Credit 40%/);
});

test('aging largest bucket', () => {
  const text = buildAgingChartNarrative({
    aging: [
      { bucket: '1–30', amount: 100 },
      { bucket: '31–60', amount: 900 },
    ],
  });
  assert.match(text, /31–60 holds 90%/);
});
