import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  outstandingMatchesPortfolio,
  computeBranchHealthScore,
  buildExecutiveSummary,
  humanizeQueueLabel,
  buildTrendCallout,
} from '../lib/branchManagerDashboardAnalytics.js';
import { resolveReportsRange } from '../lib/reportsDateRange.js';

test('outstandingMatchesPortfolio equates dashboard Outstanding to Delinquency portfolio', () => {
  assert.equal(outstandingMatchesPortfolio(12500.5, 12500.5), true);
  assert.equal(outstandingMatchesPortfolio(12500.501, 12500.5), true);
  assert.equal(outstandingMatchesPortfolio(100, 200), false);
  assert.equal(outstandingMatchesPortfolio(null, 0), true);
});

test('dashboard range resolver shares Reports 366-day cap and previous window', () => {
  const resolved = resolveReportsRange({ preset: 'this_month' });
  assert.ok(!resolved.error);
  assert.ok(resolved.dayCount >= 1 && resolved.dayCount <= 366);
  assert.ok(resolved.previousStart <= resolved.previousEnd);
  assert.equal(resolved.previousEnd < resolved.start, true);
});

test('Outstanding formula contract documents portfolio parity', () => {
  const samplePortfolio = 98765.43;
  assert.equal(outstandingMatchesPortfolio(samplePortfolio, samplePortfolio), true);
});

test('computeBranchHealthScore bands and equal weights', () => {
  const healthy = computeBranchHealthScore({
    collectionsTrend: { direction: 'up', pct: 20 },
    stopsClosed: 90,
    stopsAssigned: 100,
    parPct: 5,
    stockHealthPct: 95,
  });
  assert.equal(healthy.band, 'green');
  assert.equal(healthy.status, 'Healthy');
  assert.equal(healthy.weights.collections, 0.25);
  assert.ok(healthy.score >= 80);

  const watch = computeBranchHealthScore({
    collectionsTrend: { direction: 'down', pct: 40 },
    stopsClosed: 50,
    stopsAssigned: 100,
    parPct: 35,
    stockHealthPct: 60,
  });
  assert.ok(watch.score >= 50 && watch.score < 80);
  assert.equal(watch.status, 'Watch');

  const attention = computeBranchHealthScore({
    collectionsTrend: { direction: 'down', pct: 80 },
    stopsClosed: 10,
    stopsAssigned: 100,
    parPct: 70,
    stockHealthPct: 20,
  });
  assert.ok(attention.score < 50);
  assert.equal(attention.status, 'Needs Attention');
  assert.equal(attention.band, 'red');
});

test('buildExecutiveSummary includes key operational counts', () => {
  const text = buildExecutiveSummary({
    collectionsTrend: { direction: 'down', pct: 62 },
    pastDueStops: 7,
    bmDecisions: 1,
    outOfStock: 1,
  });
  assert.match(text, /down 62%/i);
  assert.match(text, /7 past-due stops open/);
  assert.match(text, /1 BM decision waiting/);
  assert.match(text, /1 out-of-stock item/);
});

test('humanizeQueueLabel maps enums to readable pills', () => {
  assert.deepEqual(humanizeQueueLabel('bm_review'), { label: 'BM Review', tone: 'amber' });
  assert.deepEqual(humanizeQueueLabel('Promise to Pay'), { label: 'Promise to Pay', tone: 'blue' });
  assert.deepEqual(humanizeQueueLabel('Out of Stock'), { label: 'Out of Stock', tone: 'red' });
  assert.deepEqual(humanizeQueueLabel('Low Stock'), { label: 'Low Stock', tone: 'amber' });
});

test('buildTrendCallout uses prior-period wording', () => {
  const empty = buildTrendCallout({
    total: 0,
    trend: null,
    series: [],
    label: 'collections',
  });
  assert.equal(empty.empty, true);

  const filled = buildTrendCallout({
    total: 1000,
    previousTotal: 2000,
    trend: { direction: 'down', pct: 50, label: 'down 50% vs previous period' },
    series: [{ day: '2026-03-01', amount: 1000 }],
    label: 'collections',
  });
  assert.equal(filled.empty, false);
  assert.match(filled.text, /Down 50%/);
  assert.match(filled.text, /Peak activity/);
});
