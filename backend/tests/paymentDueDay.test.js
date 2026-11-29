import test from 'node:test';
import assert from 'node:assert/strict';
import {
  nextPaymentDueDate,
  normalizePaymentDueDay,
  ordinalDueDayLabel,
} from '../lib/paymentDueDay.js';

test('normalizePaymentDueDay accepts 1–28 only', () => {
  assert.equal(normalizePaymentDueDay(15), 15);
  assert.equal(normalizePaymentDueDay(28), 28);
  assert.equal(normalizePaymentDueDay(0), null);
  assert.equal(normalizePaymentDueDay(29), null);
  assert.equal(normalizePaymentDueDay(''), null);
});

test('nextPaymentDueDate same month when day not yet passed', () => {
  assert.equal(nextPaymentDueDate('2026-11-10', 15), '2026-11-15');
  assert.equal(nextPaymentDueDate('2026-11-15', 15), '2026-11-15');
});

test('nextPaymentDueDate rolls to next month when day passed', () => {
  assert.equal(nextPaymentDueDate('2026-11-16', 15), '2026-12-15');
  assert.equal(nextPaymentDueDate('2026-12-20', 15), '2027-01-15');
});

test('nextPaymentDueDate clamps day 28 in February', () => {
  assert.equal(nextPaymentDueDate('2026-02-01', 28), '2026-02-28');
  assert.equal(nextPaymentDueDate('2026-01-29', 28), '2026-02-28');
});

test('ordinalDueDayLabel', () => {
  assert.equal(ordinalDueDayLabel(1), '1st');
  assert.equal(ordinalDueDayLabel(2), '2nd');
  assert.equal(ordinalDueDayLabel(3), '3rd');
  assert.equal(ordinalDueDayLabel(15), '15th');
  assert.equal(ordinalDueDayLabel(21), '21st');
});
