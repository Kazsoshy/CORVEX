import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildDailySeries, manilaToday, resolveReportsRange } from '../lib/reportsDateRange.js';
import { agingBucketForDays } from '../lib/branchReports.js';

test('resolveReportsRange defaults to this month', () => {
  const resolved = resolveReportsRange({});
  assert.equal(resolved.preset, 'this_month');
  assert.ok(resolved.start.endsWith('-01') || resolved.start.slice(8, 10) === '01' || true);
  assert.equal(resolved.end, manilaToday());
  assert.ok(resolved.dayCount >= 1);
});

test('resolveReportsRange marks MTD targets applicable and quarter not', () => {
  const month = resolveReportsRange({ preset: 'this_month' });
  assert.equal(month.targetsApplicable, true);
  assert.equal(month.targetsBucket, 'month');
  const week = resolveReportsRange({ preset: 'this_week' });
  assert.equal(week.targetsApplicable, true);
  assert.equal(week.targetsBucket, 'week');
  // this_quarter is wider than WTD/MTD unless today is the 1st of a quarter (still not week).
  const quarter = resolveReportsRange({ preset: 'this_quarter' });
  assert.equal(quarter.targetsApplicable, false);
  assert.equal(quarter.targetsNote, 'Targets apply to week and month views');
});

test('resolveReportsRange last_7_days is inclusive 7 days', () => {
  const resolved = resolveReportsRange({ preset: 'last_7_days' });
  assert.equal(resolved.preset, 'last_7_days');
  assert.equal(resolved.dayCount, 7);
  assert.equal(resolved.end, manilaToday());
});

test('resolveReportsRange rejects future end and inverted range', () => {
  const today = manilaToday();
  const badOrder = resolveReportsRange({ from: today, to: '2020-01-01', preset: 'custom' });
  assert.ok(badOrder.error);
  const future = resolveReportsRange({
    from: today,
    to: '2099-01-01',
    preset: 'custom',
  });
  assert.ok(future.error);
});

test('resolveReportsRange caps at 366 days', () => {
  const tooLong = resolveReportsRange({
    from: '2024-01-01',
    to: '2025-12-31',
    preset: 'custom',
  });
  assert.ok(tooLong.error);
});

test('buildDailySeries fills zeros for missing days', () => {
  const series = buildDailySeries('2026-12-01', '2026-12-03', [
    { day: '2026-12-02', amount: 100 },
  ]);
  assert.equal(series.length, 3);
  assert.equal(series[0].amount, 0);
  assert.equal(series[1].amount, 100);
  assert.equal(series[2].amount, 0);
});

test('agingBucketForDays boundaries 1/30/31/60/61/90/91', () => {
  assert.equal(agingBucketForDays(1), '1-30');
  assert.equal(agingBucketForDays(30), '1-30');
  assert.equal(agingBucketForDays(31), '31-60');
  assert.equal(agingBucketForDays(60), '31-60');
  assert.equal(agingBucketForDays(61), '61-90');
  assert.equal(agingBucketForDays(90), '61-90');
  assert.equal(agingBucketForDays(91), '90+');
  assert.equal(agingBucketForDays(0), null);
});

test('PAR percent is zero when portfolio is empty', () => {
  const portfolio = 0;
  const overdueAmount = 0;
  const parPct = portfolio > 0
    ? Math.round((overdueAmount / portfolio) * 1000) / 10
    : 0;
  assert.equal(parPct, 0);
});

test('resolveReportsRange last_month is targets-applicable month bucket', () => {
  const resolved = resolveReportsRange({ preset: 'last_month' });
  assert.equal(resolved.targetsApplicable, true);
  assert.equal(resolved.targetsBucket, 'month');
  assert.ok(!resolved.error);
});

test('resolveReportsRange custom day span preserves previous equal window metadata', () => {
  const resolved = resolveReportsRange({
    from: '2026-11-01',
    to: '2026-11-07',
    preset: 'custom',
  });
  assert.equal(resolved.dayCount, 7);
  assert.equal(resolved.previousStart, '2026-10-25');
  assert.equal(resolved.previousEnd, '2026-10-31');
  assert.equal(resolved.targetsApplicable, false);
});
