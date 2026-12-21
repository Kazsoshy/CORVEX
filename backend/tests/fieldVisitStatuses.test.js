import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIELD_VISIT_STATUS_SET,
  ACTIVE_FIELD_VISIT_STATUSES,
  isActiveFieldVisitStatus,
  isClosedFieldVisitStatus,
  normalizeFieldVisitStatus,
} from '../lib/fieldVisitStatuses.js';
import { attachRecordedOverdueReasons, summarizeBalances } from '../lib/customerPortalData.js';
import { explainOverdueAccount } from '../lib/branchReports.js';

test('field visit status vocabulary includes legacy and expanded values', () => {
  assert.equal(FIELD_VISIT_STATUS_SET.has('Pending'), true);
  assert.equal(FIELD_VISIT_STATUS_SET.has('Pending Visit'), true);
  assert.equal(FIELD_VISIT_STATUS_SET.has('Follow-up Required'), true);
  assert.equal(FIELD_VISIT_STATUS_SET.has('Cancelled'), true);
  assert.equal(normalizeFieldVisitStatus('In Progress'), 'In Progress');
  assert.equal(normalizeFieldVisitStatus('Nope'), null);
  assert.equal(isActiveFieldVisitStatus('Scheduled'), true);
  assert.equal(isClosedFieldVisitStatus('Completed'), true);
  assert.equal(ACTIVE_FIELD_VISIT_STATUSES.includes('Completed'), false);
});

test('attachRecordedOverdueReasons uses FAR signals only', () => {
  const summary = summarizeBalances([
    {
      sales_invoices_id: 1,
      invoice_number: 'INV-1',
      workflow_status: 'Confirmed',
      payment_status: 'Overdue',
      remaining_balance: 500,
      amount_paid: 0,
      total_amount: 500,
      next_due_date: '2020-01-01',
      due_date: '2020-01-01',
    },
  ], 500, '2026-04-18');

  const none = attachRecordedOverdueReasons(summary, null, explainOverdueAccount);
  assert.equal(none.overdue[0].status_reason, 'No recorded explanation');

  const withFar = attachRecordedOverdueReasons(
    summary,
    { activityType: 'Payment Dispute', followUpReason: null, remarks: 'Customer disputes fee' },
    explainOverdueAccount
  );
  assert.equal(withFar.overdue[0].overdue_reason, 'Payment dispute');
  assert.match(withFar.overdue[0].status_reason, /Payment dispute/);
  assert.match(withFar.overdue[0].status_reason, /Customer disputes fee/);
});
