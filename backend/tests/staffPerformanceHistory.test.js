import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  lastCompletedWeeks,
  lastCompletedMonths,
  usualPeriodsForPreset,
} from '../lib/staffPerformanceHistory.js';

test('lastCompletedWeeks returns 3 Mon–Sun windows before current week', () => {
  // 2026-03-11 is a Wednesday → current week starts 2026-03-09
  const weeks = lastCompletedWeeks('2026-03-11', 3);
  assert.equal(weeks.length, 3);
  assert.equal(weeks[0].start, '2026-03-02');
  assert.equal(weeks[0].end, '2026-03-08');
  assert.equal(weeks[1].start, '2026-02-23');
  assert.equal(weeks[2].start, '2026-02-16');
});

test('lastCompletedMonths returns prior full calendar months', () => {
  const months = lastCompletedMonths('2026-03-15', 3);
  assert.equal(months[0].start, '2026-02-01');
  assert.equal(months[0].end, '2026-02-28');
  assert.equal(months[1].start, '2026-01-01');
  assert.equal(months[1].end, '2026-01-31');
});

test('usualPeriodsForPreset only for week/month presets', () => {
  assert.equal(usualPeriodsForPreset('this_week').kind, 'week');
  assert.equal(usualPeriodsForPreset('this_month').kind, 'month');
  assert.equal(usualPeriodsForPreset('last_month').kind, 'month');
  assert.equal(usualPeriodsForPreset('custom').kind, null);
  assert.equal(usualPeriodsForPreset('today').periods.length, 0);
});
