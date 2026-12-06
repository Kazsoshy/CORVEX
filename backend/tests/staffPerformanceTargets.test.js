import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyStaffPerformanceTargets,
  normalizeStaffPerformanceTargets,
  rawHasLegacyTargetKeys,
  resolveActiveBranchGoal,
  staffPerfTargetSettingKey,
  suggestWeekFromMonth,
  validateStaffPerformanceTargets,
} from '../lib/staffPerformanceTargets.js';

test('setting key is per-branch system_settings key', () => {
  assert.equal(staffPerfTargetSettingKey(12), 'staff_performance_targets:12');
});

test('blank branch goals stay null', () => {
  const empty = emptyStaffPerformanceTargets();
  assert.equal(empty.week.cashCollected, null);
  assert.equal(empty.month.salesRevenue, null);
  assert.equal(Object.prototype.hasOwnProperty.call(empty.week, 'productiveVisitPct'), false);
});

test('validate accepts optional branch goals only', () => {
  const ok = validateStaffPerformanceTargets({
    week: { cashCollected: 50000, salesRevenue: null },
    month: {},
  });
  assert.equal(ok.error, undefined);
  assert.equal(ok.targets.week.cashCollected, 50000);
  assert.equal(ok.targets.week.salesRevenue, null);

  const bad = validateStaffPerformanceTargets({
    week: { cashCollected: -1 },
    month: {},
  });
  assert.match(bad.error || '', /zero or greater/i);
});

test('normalize ignores legacy keys without error', () => {
  const normalized = normalizeStaffPerformanceTargets({
    week: {
      cashCollected: '1000',
      productiveVisitPct: '40',
      promisesKeptPct: 80,
      newCustomers: 3,
      salesRevenue: '2000',
    },
  });
  assert.equal(normalized.week.cashCollected, 1000);
  assert.equal(normalized.week.salesRevenue, 2000);
  assert.equal(normalized.week.productiveVisitPct, undefined);
});

test('legacy JSON detection clears branch goals on migrate normalize', () => {
  const legacy = {
    week: { cashCollected: 999, productiveVisitPct: 70, salesRevenue: 888 },
    month: {},
  };
  assert.equal(rawHasLegacyTargetKeys(legacy), true);
  const cleared = normalizeStaffPerformanceTargets(legacy, { clearBranchGoals: true });
  assert.equal(cleared.week.cashCollected, null);
  assert.equal(cleared.week.salesRevenue, null);
});

test('resolveActiveBranchGoal falls back from blank week to month', () => {
  const targets = {
    week: { cashCollected: null, salesRevenue: null },
    month: { cashCollected: 400000, salesRevenue: 670000 },
  };
  const sales = resolveActiveBranchGoal(targets, { targetsBucket: 'week', metric: 'salesRevenue' });
  assert.equal(sales.amount, 670000);
  assert.equal(sales.period, 'month');
  assert.equal(sales.fallback, true);
  assert.equal(sales.label, 'monthly goal');

  const cash = resolveActiveBranchGoal(targets, { targetsBucket: 'week', metric: 'cashCollected' });
  assert.equal(cash.amount, 400000);
  assert.equal(cash.fallback, true);

  const preferWeek = resolveActiveBranchGoal({
    week: { cashCollected: null, salesRevenue: 50000 },
    month: { cashCollected: null, salesRevenue: 670000 },
  }, { targetsBucket: 'week', metric: 'salesRevenue' });
  assert.equal(preferWeek.amount, 50000);
  assert.equal(preferWeek.fallback, false);
  assert.equal(preferWeek.period, 'week');
});

test('suggestWeekFromMonth divides by 4', () => {
  assert.equal(suggestWeekFromMonth(670000), 167500);
  assert.equal(suggestWeekFromMonth(null), null);
});
