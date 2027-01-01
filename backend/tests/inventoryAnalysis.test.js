import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assignAbcClasses,
  daysOfCover,
  inclusiveDayCount,
  movementPace,
  unitSalesToOnHand,
} from '../lib/inventoryAnalysis.js';

test('inclusiveDayCount counts both ends of the reporting period', () => {
  assert.equal(inclusiveDayCount('2026-12-01', '2026-12-01'), 1);
  assert.equal(inclusiveDayCount('2026-12-01', '2026-12-07'), 7);
  assert.equal(inclusiveDayCount('2026-12-07', '2026-12-01'), 0);
});

test('daysOfCover is null when nothing sold', () => {
  assert.equal(daysOfCover(10, 0, 7), null);
  assert.equal(daysOfCover(14, 7, 7), 14);
});

test('unitSalesToOnHand is not labelled as cost-based turnover', () => {
  assert.equal(unitSalesToOnHand(5, 10), 0.5);
  assert.equal(unitSalesToOnHand(5, 0), null);
});

test('movementPace uses period cover, not a fixed day cutoff', () => {
  assert.equal(movementPace({ availableStock: 8, unitsSold: 0, dayCount: 30 }), 'non_moving');
  assert.equal(movementPace({ availableStock: 40, unitsSold: 2, dayCount: 10 }), 'slow_moving');
  assert.equal(movementPace({ availableStock: 4, unitsSold: 4, dayCount: 10 }), 'moving');
});

test('assignAbcClasses uses cumulative revenue share', () => {
  const rows = assignAbcClasses([
    { product_name: 'A1', revenue: 70 },
    { product_name: 'B1', revenue: 20 },
    { product_name: 'C1', revenue: 10 },
    { product_name: 'Zero', revenue: 0 },
  ]);
  assert.deepEqual(rows.map((row) => row.abcClass), ['A', 'B', 'C']);
  assert.equal(rows[0].cumulativeSharePct, 70);
  assert.equal(rows.length, 3);
});
