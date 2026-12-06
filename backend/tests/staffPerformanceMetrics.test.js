import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assignRanks,
  classifyVisitOutcomeBucket,
  pctOrNull,
  sortCollectors,
  sortSalesAgents,
  staffPerformancePeriodRange,
  PRODUCTIVE_OUTCOMES,
  WORKED_NO_CASH_OUTCOMES,
} from '../lib/staffPerformance.js';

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
