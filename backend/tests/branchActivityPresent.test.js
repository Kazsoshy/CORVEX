import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBranchActivitySentence,
  formatPhpAmount,
  normalizeBranchActivityCategory,
  presentBranchActivityRow,
  scrubTechnicalText,
} from '../lib/branchActivityPresent.js';
import {
  BM_ACTIVITY_MODULE_GROUPS,
  isSystemGeneratedAuditRow,
} from '../lib/branchActivityAudit.js';

test('formatPhpAmount uses thousands separators', () => {
  assert.equal(formatPhpAmount(28500), 'PHP 28,500.00');
});

test('Collections and Payments normalize to Collections', () => {
  assert.equal(normalizeBranchActivityCategory('Collections and Payments'), 'Collections');
  assert.equal(normalizeBranchActivityCategory('Collections'), 'Collections');
  assert.equal(normalizeBranchActivityCategory('Credit Approvals'), 'Credit');
  assert.equal(normalizeBranchActivityCategory('Field Operations'), 'Field Operations');
  assert.equal(normalizeBranchActivityCategory('User Management'), 'Users');
});

test('category tabs include Field Operations and Users', () => {
  assert.equal(BM_ACTIVITY_MODULE_GROUPS.field_operations.label, 'Field Operations');
  assert.equal(BM_ACTIVITY_MODULE_GROUPS.users.label, 'Users');
  assert.equal(BM_ACTIVITY_MODULE_GROUPS.collections.label, 'Collections');
});

test('collection sentence uses customer name and receipt', () => {
  const sentence = buildBranchActivitySentence({
    activity: 'Collection recorded',
    customer_name: 'Spot Cashdemo',
    amount: 28500,
    receipt_number: 'RCP-2026-0006',
    payment_method: 'Cash',
  });
  assert.equal(
    sentence,
    'Recorded a cash collection of PHP 28,500.00 from Spot Cashdemo, receipt RCP-2026-0006.'
  );
  assert.doesNotMatch(sentence, /Customer #/i);
  assert.doesNotMatch(sentence, /collection_payment:/i);
});

test('credit and invoice sentences', () => {
  assert.equal(
    buildBranchActivitySentence({
      activity: 'Credit Approved',
      customer_name: 'Ana Reyes',
    }),
    'Approved a credit request for Ana Reyes.'
  );
  assert.equal(
    buildBranchActivitySentence({
      activity: 'Approve Invoice',
      customer_name: 'Juan Dela Cruz',
    }),
    'Approved an invoice for Juan Dela Cruz.'
  );
});

test('scrub removes technical refs and keeps notes', () => {
  assert.equal(scrubTechnicalText('Balance updated. collection_payment:31 done'), 'Balance updated. done');
  assert.equal(scrubTechnicalText('{"stack":"trace"}'), '');
  assert.equal(scrubTechnicalText('Mozilla/5.0 Chrome/120'), '');
});

test('system-generated rows are detected', () => {
  assert.equal(isSystemGeneratedAuditRow({
    user_id: null,
    user_name: 'System (inactivity policy)',
    activity: 'Automatic Deactivation',
  }), true);
  assert.equal(isSystemGeneratedAuditRow({
    user_id: 12,
    user_name: 'Branch Manager',
    activity: 'Collection recorded',
  }), false);
});

test('presented BM row omits IP and uses sentence', () => {
  const presented = presentBranchActivityRow({
    audit_id: 9,
    user_name: 'Maya Collector',
    role_name: 'Collector',
    module: 'Collections and Payments',
    activity: 'Collection recorded',
    description: 'RCP-1 PHP 100.00. collection_payment:9',
    affected_record: 'collection_payment:9',
    ip_address: '10.0.0.8',
    customer_name: 'Lina Santos',
    amount: 100,
    receipt_number: 'RCP-1',
    payment_method: 'Cash',
  });
  assert.equal(presented.category, 'Collections');
  assert.match(presented.what_happened, /Lina Santos/);
  assert.equal(presented.friendly_reference, 'RCP-1');
  assert.equal(presented.ip_address, undefined);
  assert.doesNotMatch(presented.what_happened, /collection_payment:/);
});
