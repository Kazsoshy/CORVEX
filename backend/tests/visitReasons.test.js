import test from 'node:test';
import assert from 'node:assert/strict';
import { buildVisitReasons } from '../lib/sawCollectionData.js';

test('buildVisitReasons collapses PTP due today to a single chip', () => {
  const reasons = buildVisitReasons({
    days_overdue: 30,
    due_date: '2026-11-09',
    invoice_status: 'Unpaid',
    has_promise_to_pay: true,
    follow_up_chip: 'PTP due today',
    follow_up_reason: 'ptp',
  });
  assert.deepEqual(reasons, ['Promise to Pay Today']);
});

test('buildVisitReasons keeps Overdue without follow-up chip', () => {
  const reasons = buildVisitReasons({
    days_overdue: 12,
    due_date: '2026-11-16',
    invoice_status: 'Unpaid',
  });
  assert.deepEqual(reasons, ['Overdue']);
});

test('buildVisitReasons uses Retry chip alone', () => {
  const reasons = buildVisitReasons({
    days_overdue: 5,
    due_date: '2026-11-23',
    has_follow_up: true,
    follow_up_chip: 'Retry (1 of 3)',
    follow_up_reason: 'retry',
  });
  assert.deepEqual(reasons, ['Retry (1 of 3)']);
});

test('buildVisitReasons does not stack Overdue with Promise to Pay', () => {
  const reasons = buildVisitReasons({
    days_overdue: 20,
    due_date: '2026-11-09',
    invoice_status: 'Unpaid',
    has_promise_to_pay: true,
  });
  assert.deepEqual(reasons, ['Promise to Pay']);
});


test('buildVisitReasons uses Return visit chip alone', () => {
  const reasons = buildVisitReasons({
    days_overdue: 8,
    due_date: '2026-11-20',
    has_follow_up: true,
    follow_up_chip: 'Return visit',
    follow_up_reason: 'return_visit',
  });
  assert.deepEqual(reasons, ['Return visit']);
});

test('buildVisitReasons uses Assigned by BM chip alone', () => {
  const reasons = buildVisitReasons({
    days_overdue: 8,
    due_date: '2026-11-20',
    has_follow_up: true,
    follow_up_chip: 'Assigned by BM',
    follow_up_reason: 'return_visit',
  });
  assert.deepEqual(reasons, ['Assigned by BM']);
});
