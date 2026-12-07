import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  allocateExpectedInstallments,
  holderForDueDate,
  buildCollectorExpectedMap,
  branchExpectedEqualsParts,
  cashReceivedPct,
} from '../lib/expectedCollection.js';

test('partial payment before range: remainder at start caps expected', () => {
  // Obligation 1000, paid 400 before from → remainder 600
  // Two installments 500+500 due in range → FIFO 500 + 100
  const rows = allocateExpectedInstallments(
    [
      { dueDate: '2026-03-05', scheduledAmount: 500, installmentNumber: 1, closedBeforeDue: false },
      { dueDate: '2026-03-20', scheduledAmount: 500, installmentNumber: 2, closedBeforeDue: false },
    ],
    600,
    { from: '2026-03-01', to: '2026-03-31' },
  );
  assert.equal(rows[0].expected, 500);
  assert.equal(rows[1].expected, 100);
  assert.equal(rows[0].bucket, 'currentDue');
});

test('advanced due date outside range is not expected in window', () => {
  const rows = allocateExpectedInstallments(
    [
      { dueDate: '2026-04-10', scheduledAmount: 500, installmentNumber: 2, closedBeforeDue: false },
    ],
    500,
    { from: '2026-03-01', to: '2026-03-31' },
  );
  assert.equal(rows.length, 0);
});

test('early settlement before due date → expected 0', () => {
  const rows = allocateExpectedInstallments(
    [
      { dueDate: '2026-03-15', scheduledAmount: 500, installmentNumber: 1, closedBeforeDue: true },
    ],
    500,
    { from: '2026-03-01', to: '2026-03-31' },
  );
  assert.equal(rows[0].expected, 0);
  assert.equal(rows[0].skipped, 'closed_before_due');
});

test('customer who pays in full inside range still shows installment expected', () => {
  // Remainder at START is full 500; payments inside range are collected, not reducing expected
  const rows = allocateExpectedInstallments(
    [
      { dueDate: '2026-03-10', scheduledAmount: 500, installmentNumber: 1, closedBeforeDue: false },
    ],
    500,
    { from: '2026-03-01', to: '2026-03-31' },
  );
  assert.equal(rows[0].expected, 500);
  assert.equal(cashReceivedPct(500, 500), 100);
  assert.equal(cashReceivedPct(600, 500), 120); // early settlement / overpay
});

test('overdue carried in is separate bucket before from', () => {
  const rows = allocateExpectedInstallments(
    [
      { dueDate: '2026-02-10', scheduledAmount: 300, installmentNumber: 1, closedBeforeDue: false },
      { dueDate: '2026-03-10', scheduledAmount: 300, installmentNumber: 2, closedBeforeDue: false },
    ],
    600,
    { from: '2026-03-01', to: '2026-03-31' },
  );
  assert.equal(rows[0].bucket, 'overdueCarriedIn');
  assert.equal(rows[0].expected, 300);
  assert.equal(rows[1].bucket, 'currentDue');
  assert.equal(rows[1].expected, 300);
});

test('cover day attributes installment to covering collector once', () => {
  const holder = holderForDueDate({
    accountManagerId: 10,
    dueDate: '2026-03-12',
    covers: [{
      primaryCollectorId: 10,
      coveringCollectorId: 22,
      startDate: '2026-03-01',
      endDate: '2026-03-31',
    }],
  });
  assert.equal(holder.collectorId, 22);
  assert.equal(holder.via, 'cover');

  const mapped = buildCollectorExpectedMap([
    {
      invoiceId: 1,
      customerId: 5,
      accountManagerId: 10,
      dueDate: '2026-03-12',
      expected: 400,
      bucket: 'currentDue',
      covers: [{
        primaryCollectorId: 10,
        coveringCollectorId: 22,
        startDate: '2026-03-01',
        endDate: '2026-03-31',
      }],
    },
  ]);
  assert.equal(mapped.byCollector.get('22').expected, 400);
  assert.equal(mapped.unassigned.expected, 0);
});

test('unassigned when no account manager', () => {
  const mapped = buildCollectorExpectedMap([
    {
      invoiceId: 1,
      customerId: 5,
      accountManagerId: null,
      dueDate: '2026-03-12',
      expected: 250,
      bucket: 'currentDue',
      covers: [],
    },
  ]);
  assert.equal(mapped.unassigned.expected, 250);
  assert.equal(
    branchExpectedEqualsParts(250, 0, 250),
    true,
  );
});

test('branch expected equals collectors plus unassigned', () => {
  const mapped = buildCollectorExpectedMap([
    {
      invoiceId: 1, customerId: 1, accountManagerId: 7, dueDate: '2026-03-05',
      expected: 100, bucket: 'currentDue', covers: [],
    },
    {
      invoiceId: 2, customerId: 2, accountManagerId: null, dueDate: '2026-03-05',
      expected: 50, bucket: 'currentDue', covers: [],
    },
  ]);
  const sumCollectors = [...mapped.byCollector.values()].reduce((s, c) => s + c.expected, 0);
  assert.equal(branchExpectedEqualsParts(150, sumCollectors, mapped.unassigned.expected), true);
});

test('range boundaries Asia/Manila: due on from and to inclusive', () => {
  const rows = allocateExpectedInstallments(
    [
      { dueDate: '2026-03-01', scheduledAmount: 100, installmentNumber: 1, closedBeforeDue: false },
      { dueDate: '2026-03-31', scheduledAmount: 100, installmentNumber: 2, closedBeforeDue: false },
      { dueDate: '2026-04-01', scheduledAmount: 100, installmentNumber: 3, closedBeforeDue: false },
    ],
    300,
    { from: '2026-03-01', to: '2026-03-31' },
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].dueDate, '2026-03-01');
  assert.equal(rows[1].dueDate, '2026-03-31');
});
