import test from 'node:test';
import assert from 'node:assert/strict';
import {
  branchConcentration,
  endingStretch,
  monthEndRunRate,
  peakConcentration,
  seriesDistribution,
} from '../../src/utils/descriptiveReportStats.js';

const series = [
  { day: '2026-12-01', amount: 0 },
  { day: '2026-12-02', amount: 1850 },
  { day: '2026-12-03', amount: 0 },
  { day: '2026-12-04', amount: 3955 },
  { day: '2026-12-05', amount: 0 },
  { day: '2026-12-06', amount: 0 },
  { day: '2026-12-07', amount: 2100 },
  { day: '2026-12-08', amount: 0 },
  { day: '2026-12-09', amount: 3392.7 },
  { day: '2026-12-10', amount: 6200 },
];

test('distribution counts zero periods in spread and only active periods in the typical day', () => {
  const d = seriesDistribution(series, { unitKey: 'day' });
  assert.equal(d.periods, 10);
  assert.equal(d.activePeriods, 5);
  assert.equal(d.zeroPeriods.length, 5);
  assert.equal(d.total, 17497.7);
  assert.equal(d.meanActive, 17497.7 / 5);
  assert.equal(d.median, 3392.7);
  assert.ok(d.cv > 1, 'high variability when most days are zero');
});

test('longest zero gap reports its length and the last day of that run', () => {
  const d = seriesDistribution(series, { unitKey: 'day' });
  assert.equal(d.longestGap, 2);
  assert.equal(d.longestGapEnd, '2026-12-06');
});

test('no sales at all gives no median, no mean per active period, and no CV', () => {
  const d = seriesDistribution([{ day: '2026-12-01', amount: 0 }], { unitKey: 'day' });
  assert.equal(d.median, null);
  assert.equal(d.meanActive, null);
  assert.equal(d.cv, null);
});

test('peak concentration: share of the total and the average without the peak', () => {
  const p = peakConcentration(series);
  assert.equal(p.peak, 6200);
  assert.ok(Math.abs(p.share - 6200 / 17497.7) < 1e-9);
  assert.ok(Math.abs(p.averageWithoutPeak - (17497.7 - 6200) / 9) < 1e-9);
});

test('ending stretch compares the last three periods with an even spread', () => {
  const e = endingStretch(series);
  assert.equal(e.k, 3);
  assert.ok(Math.abs(e.tail - (0 + 3392.7 + 6200)) < 1e-9);
  assert.ok(Math.abs(e.evenShare - 0.3) < 1e-9);
});

test('branch concentration: top share, gap to second, Herfindahl index against the even split', () => {
  const c = branchConcentration([
    { branchName: 'Davao City', branchId: 1, revenue: 8285.7, hasData: true },
    { branchName: 'General Santos', branchId: 2, revenue: 5600, hasData: true },
    { branchName: 'Davao Oriental', branchId: 3, revenue: 3612, hasData: true },
    { branchName: 'Unassigned', branchId: null, isUnassigned: true, revenue: 30, hasData: true },
  ]);
  assert.equal(c.count, 3);
  assert.equal(c.top.branchName, 'Davao City');
  assert.equal(Math.round(c.topShare * 1000) / 10, 47.4);
  assert.equal(Math.round(c.gap * 100) / 100, 2685.7);
  assert.equal(c.hhi.toFixed(2), '0.37');
  assert.equal(c.evenHhi.toFixed(2), '0.33');
});

test('month-end run-rate only for a month-to-date range that stops before month end', () => {
  const mtd = monthEndRunRate({ avgDaily: 3772.59, dateFrom: '2026-12-01', dateTo: '2026-12-10' });
  assert.equal(mtd.monthName, 'December');
  assert.equal(mtd.lastDay, 31);
  assert.ok(Math.abs(mtd.projected - 3772.59 * 31) < 1e-6);
  assert.equal(monthEndRunRate({ avgDaily: 100, dateFrom: '2026-12-01', dateTo: '2026-12-31' }), null);
  assert.equal(monthEndRunRate({ avgDaily: 100, dateFrom: '2026-12-05', dateTo: '2026-12-10' }), null);
  assert.equal(monthEndRunRate({ avgDaily: 0, dateFrom: '2026-12-01', dateTo: '2026-12-10' }), null);
});
