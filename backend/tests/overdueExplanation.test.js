import test from 'node:test';
import assert from 'node:assert/strict';
import {
  explainOverdueAccount,
  filterDelinquencyAccounts,
  filterDelinquencyAccountsByStaff,
  buildDelinquencyFilterOptions,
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

test('filterDelinquencyAccountsByStaff filters collector, agent, and reason', () => {
  const rows = [
    {
      customerId: '1',
      collectorId: '10',
      salesAgentId: '20',
      overdueReasonCode: 'missed',
    },
    {
      customerId: '2',
      collectorId: '11',
      salesAgentId: '20',
      overdueReasonCode: 'dispute',
    },
    {
      customerId: '3',
      collectorId: '10',
      salesAgentId: '21',
      overdueReasonCode: 'missed',
    },
  ];
  assert.deepEqual(
    filterDelinquencyAccountsByStaff(rows, { collectorId: '10' }).map((r) => r.customerId),
    ['1', '3'],
  );
  assert.deepEqual(
    filterDelinquencyAccountsByStaff(rows, { salesAgentId: '20', reasonCode: 'dispute' })
      .map((r) => r.customerId),
    ['2'],
  );
});

test('buildDelinquencyFilterOptions returns distinct staff and reasons', () => {
  const options = buildDelinquencyFilterOptions([
    {
      collectorId: '10',
      collectorName: 'Ana',
      salesAgentId: '20',
      salesAgentName: 'Ben',
      overdueReasonCode: 'missed',
      overdueReason: 'Missed payments',
    },
    {
      collectorId: '10',
      collectorName: 'Ana',
      salesAgentId: '21',
      salesAgentName: 'Cara',
      overdueReasonCode: 'dispute',
      overdueReason: 'Payment dispute',
    },
  ]);
  assert.equal(options.collectors.length, 1);
  assert.equal(options.agents.length, 2);
  assert.equal(options.reasons.length, 2);
});
