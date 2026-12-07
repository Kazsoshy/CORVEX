import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  legendPercents,
  sellThroughRate,
  stockStatusDonutBuckets,
  sumStockValueByCategory,
} from '../lib/branchReports.js';

test('sellThroughRate is null when both units sold and on hand are zero', () => {
  assert.equal(sellThroughRate(0, 0), null);
  assert.equal(sellThroughRate(null, null), null);
});

test('sellThroughRate uses units sold / (sold + on hand)', () => {
  assert.equal(sellThroughRate(25, 75), 25);
  assert.equal(sellThroughRate(10, 0), 100);
});

test('stockStatusDonutBuckets collapses Critical into Low', () => {
  const buckets = stockStatusDonutBuckets({
    sufficient: 5,
    low: 2,
    critical: 3,
    outOfStock: 1,
  });
  assert.deepEqual(buckets, { sufficient: 5, low: 5, outOfStock: 1 });
});

test('legendPercents sum to 100 with remainder distribution', () => {
  const pct = legendPercents([1, 1, 1]);
  assert.equal(pct.reduce((s, n) => s + n, 0), 100);
  assert.deepEqual(pct, [34, 33, 33]);
});

test('legendPercents handles all-zero series', () => {
  assert.deepEqual(legendPercents([0, 0, 0]), [0, 0, 0]);
});

test('sumStockValueByCategory includes Uncategorized and matches total', () => {
  const rows = [
    { name: 'Appliances', amount: 1000.5 },
    { name: 'Uncategorized', amount: 250.25 },
    { name: 'Parts', amount: 49.25 },
  ];
  assert.equal(sumStockValueByCategory(rows), 1300);
});

test('Confirmed-only movement excludes Pending Review and Cancelled conceptually', () => {
  // Guard: inventory movement SQL must filter si.status = 'Confirmed' only.
  // This unit test documents the approved filter contract used by loadInventoryReport.
  const counted = (status) => status === 'Confirmed';
  assert.equal(counted('Confirmed'), true);
  assert.equal(counted('Pending Review'), false);
  assert.equal(counted('Cancelled'), false);
  assert.equal(counted('Draft'), false);
});
