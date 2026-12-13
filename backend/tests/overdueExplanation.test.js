import test from 'node:test';
import assert from 'node:assert/strict';
import {
  explainOverdueAccount,
  filterDelinquencyAccounts,
} from '../lib/branchReports.js';

test('explainOverdueAccount maps dispute / missed / delayed signals', () => {
  assert.equal(
    explainOverdueAccount({ activityType: 'Payment Dispute' }).label,
    'Payment dispute',
  );
  assert.equal(
    explainOverdueAccount({ followUpReason: 'bm_review' }).label,
    'Missed payments',
  );
  assert.equal(
    explainOverdueAccount({ activityType: 'Promise to Pay' }).label,
    'Delayed collections',
  );
  assert.equal(
    explainOverdueAccount({ lastPaymentDate: null, daysOverdue: 40 }).label,
    'Missed payments',
  );
  assert.equal(
    explainOverdueAccount({ lastPaymentDate: '2026-01-01', daysOverdue: 10 }).label,
    'No recorded explanation',
  );
});

test('filterDelinquencyAccounts supports long / severe / bucket filters', () => {
  const rows = [
    { customerId: '1', daysOverdue: 20, bucket: '1-30' },
    { customerId: '2', daysOverdue: 70, bucket: '61-90' },
    { customerId: '3', daysOverdue: 120, bucket: '90+' },
  ];
  assert.equal(filterDelinquencyAccounts(rows, 'all').length, 3);
  assert.deepEqual(
    filterDelinquencyAccounts(rows, 'long').map((r) => r.customerId),
    ['2', '3'],
  );
  assert.deepEqual(
    filterDelinquencyAccounts(rows, 'severe').map((r) => r.customerId),
    ['3'],
  );
  assert.deepEqual(
    filterDelinquencyAccounts(rows, '61-90').map((r) => r.customerId),
    ['2'],
  );
});
