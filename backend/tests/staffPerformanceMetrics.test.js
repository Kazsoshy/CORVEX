import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assignRanks,
  bucketCashSeriesByWeek,
  classifyVisitOutcomeBucket,
  eachManilaDateInclusive,
  mondayOfManilaDate,
  pctOrNull,
  previousEqualLengthRange,
  resolveStaffPerformanceRange,
  sortCollectors,
  sortSalesAgents,
  staffPerformancePeriodRange,
  trendVsPrevious,
  PRODUCTIVE_OUTCOMES,
  WORKED_NO_CASH_OUTCOMES,
} from '../lib/staffPerformance.js';
import { manilaDateString } from '../lib/sawCollection.js';

test('pctOrNull never returns 0% for empty denominator', () => {
  assert.equal(pctOrNull(0, 0), null);
  assert.equal(pctOrNull(5, 0), null);
  assert.equal(pctOrNull(1, 4), 25);
});

test('period labels are to-date and week starts Monday Manila', () => {
  const week = staffPerformancePeriodRange('week');
  assert.equal(week.label, 'This Week (to date)');
  assert.ok(week.start <= week.end);
  const month = staffPerformancePeriodRange('month');
  assert.equal(month.label, 'This Month (to date)');
  assert.match(month.start, /^\d{4}-\d{2}-01$/);
});

test('outcome buckets: productive vs worked no cash vs other', () => {
  assert.equal(classifyVisitOutcomeBucket('Collected'), 'productive');
  assert.equal(classifyVisitOutcomeBucket('Partial'), 'productive');
  assert.equal(classifyVisitOutcomeBucket('Early Settlement'), 'productive');
  assert.equal(classifyVisitOutcomeBucket('Promise to Pay'), 'worked_no_cash');
  assert.equal(classifyVisitOutcomeBucket('Customer Unavailable'), 'worked_no_cash');
  assert.equal(classifyVisitOutcomeBucket('No Payment', true), 'worked_no_cash');
  assert.equal(classifyVisitOutcomeBucket(null, true), 'worked_no_cash');
  assert.equal(classifyVisitOutcomeBucket('No Payment'), 'other_close');
  assert.equal(classifyVisitOutcomeBucket('Rescheduled'), 'other_close');
  assert.equal(classifyVisitOutcomeBucket('Other'), 'other_close');
  assert.ok(PRODUCTIVE_OUTCOMES.includes('Collected'));
  assert.ok(WORKED_NO_CASH_OUTCOMES.includes('Customer Unavailable'));
  assert.ok(!PRODUCTIVE_OUTCOMES.includes('Customer Unavailable'));
});

test('collectors with no assignments sort last and get no rank', () => {
  const rows = [
    { name: 'A', hasAssignments: false, collectedAmount: 0, missedVisits: 0, productiveVisitRate: null },
    { name: 'B', hasAssignments: true, collectedAmount: 100, missedVisits: 1, productiveVisitRate: 50 },
    { name: 'C', hasAssignments: true, collectedAmount: 500, missedVisits: 0, productiveVisitRate: 80 },
  ];
  sortCollectors(rows, 'collected');
  assignRanks(rows, (r) => r.hasAssignments);
  assert.equal(rows[0].name, 'C');
  assert.equal(rows[0].rank, 1);
  assert.equal(rows[1].name, 'B');
  assert.equal(rows[1].rank, 2);
  assert.equal(rows[2].name, 'A');
  assert.equal(rows[2].rank, null);
});

test('sales default sort is confirmed revenue; unassigned last', () => {
  const rows = [
    { name: 'X', hasAssignments: true, confirmedRevenue: 10, newCustomers: 9, invoiceCount: 1, visitCompletion: null },
    { name: 'Y', hasAssignments: true, confirmedRevenue: 90, newCustomers: 0, invoiceCount: 2, visitCompletion: 100 },
    { name: 'Z', hasAssignments: false, confirmedRevenue: 0, newCustomers: 0, invoiceCount: 0, visitCompletion: null },
  ];
  sortSalesAgents(rows, 'revenue');
  assignRanks(rows, (r) => r.hasAssignments);
  assert.equal(rows[0].name, 'Y');
  assert.equal(rows[0].rank, 1);
  assert.equal(rows[2].name, 'Z');
  assert.equal(rows[2].rank, null);
});

test('eachManilaDateInclusive fills continuous days', () => {
  assert.deepEqual(eachManilaDateInclusive('2026-12-01', '2026-12-03'), [
    '2026-12-01',
    '2026-12-02',
    '2026-12-03',
  ]);
});

test('bucketCashSeriesByWeek rolls daily cash to Monday starts', () => {
  const weekly = bucketCashSeriesByWeek([
    { day: '2026-12-01', amount: 100 }, // Tuesday
    { day: '2026-12-02', amount: 50 },
    { day: '2026-12-07', amount: 25 }, // next Monday
  ]);
  assert.equal(mondayOfManilaDate('2026-12-01'), '2026-11-30');
  assert.equal(weekly[0].weekStart, '2026-11-30');
  assert.equal(weekly[0].amount, 150);
  assert.equal(weekly[1].weekStart, '2026-12-07');
  assert.equal(weekly[1].amount, 25);
});

test('resolveStaffPerformanceRange rejects future end and inverted range', () => {
  const today = manilaDateString();
  const badOrder = resolveStaffPerformanceRange({ from: today, to: '2020-01-01', preset: 'custom' });
  assert.match(badOrder.error || '', /before/i);
  const future = resolveStaffPerformanceRange({
    from: today,
    to: '2099-01-01',
    preset: 'custom',
  });
  assert.match(future.error || '', /future/i);
});

test('resolveStaffPerformanceRange marks WTD and MTD targets applicable', () => {
  const week = resolveStaffPerformanceRange({ preset: 'this_week' });
  assert.equal(week.error, undefined);
  assert.equal(week.targetsApplicable, true);
  assert.equal(week.targetsBucket, 'week');
  const month = resolveStaffPerformanceRange({ preset: 'this_month' });
  assert.equal(month.targetsApplicable, true);
  assert.equal(month.targetsBucket, 'month');
  const quarter = resolveStaffPerformanceRange({ preset: 'this_quarter' });
  assert.equal(quarter.targetsApplicable, false);
  assert.equal(quarter.targetsBucket, null);
});

test('previousEqualLengthRange mirrors duration ending day before from', () => {
  const prior = previousEqualLengthRange('2026-12-01', '2026-12-07');
  assert.equal(prior.end, '2026-11-30');
  assert.equal(prior.start, '2026-11-24');
  assert.equal(prior.dayCount, 7);
});

test('trendVsPrevious reports No prior data when previous is zero', () => {
  assert.equal(trendVsPrevious(100, 0).label, 'No prior data');
  assert.equal(
    trendVsPrevious(108, 100, { previousStart: '2026-11-23', previousEnd: '2026-11-30' }).label,
    'up 8% vs Nov 23 to Nov 30 (PHP 100.00)',
  );
  assert.equal(trendVsPrevious(90, 100).direction, 'down');
  assert.match(trendVsPrevious(90, 100).label, /down 10%/);
});

test('resolveStaffPerformanceRange defaults to this_month when empty', () => {
  const resolved = resolveStaffPerformanceRange({});
  assert.equal(resolved.error, undefined);
  assert.equal(resolved.preset, 'this_month');
  assert.match(resolved.start, /^\d{4}-\d{2}-01$/);
});

test('resolveStaffPerformanceRange supports last_7_days', () => {
  const resolved = resolveStaffPerformanceRange({ preset: 'last_7_days' });
  assert.equal(resolved.error, undefined);
  assert.equal(resolved.preset, 'last_7_days');
  assert.equal(resolved.dayCount, 7);
});
