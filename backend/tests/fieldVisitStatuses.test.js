import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIELD_VISIT_STATUS_SET,
  ACTIVE_FIELD_VISIT_STATUSES,
  isActiveFieldVisitStatus,
  isClosedFieldVisitStatus,
  normalizeFieldVisitStatus,
  resolveSalesRouteStatusFilter,
} from '../lib/fieldVisitStatuses.js';
import {
  attachInvoiceRecordedOverdueReason,
  attachRecordedOverdueReasons,
  recordedOverdueReasonFromFar,
  summarizeBalances,
} from '../lib/customerPortalData.js';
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

test('sales route preview status filter distinguishes Active, All, and exact statuses', () => {
  const active = resolveSalesRouteStatusFilter('Active');
  assert.equal(active.kind, 'active');
  assert.deepEqual(active.statuses, [...ACTIVE_FIELD_VISIT_STATUSES]);
  assert.equal(resolveSalesRouteStatusFilter('').kind, 'active');
  assert.equal(resolveSalesRouteStatusFilter('All').kind, 'all');
  assert.deepEqual(resolveSalesRouteStatusFilter('Completed'), { kind: 'exact', status: 'Completed' });
  assert.equal(resolveSalesRouteStatusFilter('Nope').kind, 'active');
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

test('recordedOverdueReasonFromFar and invoice attach reuse FAR mapping', () => {
  const recorded = recordedOverdueReasonFromFar(
    { activityType: 'Promise to Pay', followUpReason: 'ptp', remarks: 'Will pay Friday', recordedAt: '2026-12-01' },
    explainOverdueAccount,
  );
  assert.equal(recorded.label, 'Delayed collections');
  assert.equal(recorded.remarks, 'Will pay Friday');

  const paid = attachInvoiceRecordedOverdueReason(
    { payment_status: 'Paid', invoice_number: 'INV-2' },
    { activityType: 'Promise to Pay', followUpReason: 'ptp', remarks: 'Will pay Friday' },
    explainOverdueAccount,
  );
  assert.equal(paid.overdue_reason, undefined);

  const overdue = attachInvoiceRecordedOverdueReason(
    { payment_status: 'Overdue', invoice_number: 'INV-3' },
    { activityType: 'Promise to Pay', followUpReason: 'ptp', remarks: 'Will pay Friday' },
    explainOverdueAccount,
  );
  assert.equal(overdue.overdue_reason, 'Delayed collections');
  assert.equal(overdue.overdue_remarks, 'Will pay Friday');
});
