import test from 'node:test';
import assert from 'node:assert/strict';
import {
  nextPaymentDueDate,
  nextInstallmentDueAfterPayment,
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

test('nextInstallmentDueAfterPayment rolls to next cycle after pay date', () => {
  // Paid Dec 5 with due day 6 → Dec 6
  assert.equal(nextInstallmentDueAfterPayment('2026-12-05', 6), '2026-12-06');
  // Paid on due day → next month
  assert.equal(nextInstallmentDueAfterPayment('2026-12-06', 6), '2027-01-06');
  // Paid Dec 5 with due day 3 → Jan 3
  assert.equal(nextInstallmentDueAfterPayment('2026-12-05', 3), '2027-01-03');
});
