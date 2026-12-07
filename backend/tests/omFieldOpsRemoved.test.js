import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getOmLegacyRedirect } from '../../src/utils/omLegacyRoutes.js';
import { alertDeepLink } from '../../src/api/operationalAlertsService.js';

test('OM Field Ops and FAR URLs redirect to Alerts Escalated with query kept', () => {
  assert.equal(
    getOmLegacyRedirect('/operating-manager/operations/field-operations', '?x=1'),
    '/operating-manager/operations/alerts?x=1&status=Escalated',
  );
  assert.equal(
    getOmLegacyRedirect('/operating-manager/operations/field-activity-reports/9', ''),
    '/operating-manager/operations/alerts?status=Escalated',
  );
});

test('OM alert deep links no longer open Field Ops or FAR', () => {
  assert.equal(
    alertDeepLink({ entityType: 'field_report', entityId: 3, title: 'Customer Refused' }, '/operating-manager/operations'),
    '/operating-manager/operations/alerts?status=Escalated',
  );
  assert.equal(
    alertDeepLink({ linkPath: '/operating-manager/operations/field-operations/collectors' }, '/operating-manager/operations'),
    '/operating-manager/operations/alerts?status=Escalated',
  );
  // BM unchanged
  assert.equal(
    alertDeepLink({ entityType: 'field_report', entityId: 3, title: 'Customer Refused' }, '/branch-manager'),
    '/branch-manager/field-operations/collectors?desk=needs_decision',
  );
});

/**
 * Proposed later (NOT applied): 403 operating_manager on these writes only; reads stay.
 * Super Admin and Branch Manager unchanged.
 */
test('proposed OM write 403 list is documented and not yet applied', () => {
  const auth = readFileSync(new URL('../../backend/middleware/auth.js', import.meta.url), 'utf8');
  assert.match(auth, /branchOps: \['super_admin', 'operating_manager', 'branch_manager'\]/);
  const proposed = [
    'POST /api/branch-manager/staff/collectors/:id/collection-assignments',
    'DELETE /api/branch-manager/staff/collectors/:id/collection-assignments',
    'POST /api/branch-manager/staff/collectors/:id/collection-rebook-incomplete',
    'POST /api/branch-manager/spot-cash-pickups/:invoiceId/assign',
    'POST /api/branch-manager/spot-cash-missed/:invoiceId/reassign',
    'POST /api/branch-manager/spot-cash-missed/:invoiceId/schedule-next-day',
    'POST /api/branch-manager/spot-cash-missed/:invoiceId/void',
    'POST /api/branch-manager/spot-cash-missed/:invoiceId/release-goods',
    'POST /api/branch-manager/collection-follow-up/:reportId/acknowledge',
    'POST /api/branch-manager/collection-follow-up/:reportId/resolve',
    'PATCH /api/branch-manager/field-activity-reports/:id/review',
    'POST /api/branch-manager/field-activity-reports/:id/reopen-edit',
    'POST /api/branch-manager/staff/sales/:id/area-assignments',
    'PATCH /api/branch-manager/staff/sales/:id/area-assignments/:assignmentId',
    'PATCH /api/branch-manager/collector-unavailability/:id',
    'POST /api/branch-manager/collector-book-coverage',
    'PATCH /api/branch-manager/collector-book-coverage/:id',
  ];
  assert.ok(proposed.length >= 10);
  // Role checks not changed yet — wait for explicit approval.
  assert.doesNotMatch(auth, /forbidOmBranchOpsWrite|omDispatchWrite/);
});
