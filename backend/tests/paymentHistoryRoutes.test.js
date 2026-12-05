import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { getPaymentHistoryLegacyRedirect } from '../../src/utils/paymentHistoryRoutes.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');

test('legacy credit-history paths redirect to payment-history and keep query/detail', () => {
  assert.equal(
    getPaymentHistoryLegacyRedirect('/branch-manager/credit-history'),
    '/branch-manager/payment-history'
  );
  assert.equal(
    getPaymentHistoryLegacyRedirect('/branch-manager/credit-history/42', '?customerId=9'),
    '/branch-manager/payment-history/42?customerId=9'
  );
  assert.equal(
    getPaymentHistoryLegacyRedirect('/sales/credit-history', '?customerId=3&status=Paid'),
    '/sales/payment-history?customerId=3&status=Paid'
  );
  assert.equal(
    getPaymentHistoryLegacyRedirect('/operating-manager/operations/credit-history/7'),
    '/operating-manager/operations/payment-history/7'
  );
  assert.equal(getPaymentHistoryLegacyRedirect('/collector/history'), null);
  assert.equal(getPaymentHistoryLegacyRedirect('/warehouse/credit-history'), null);
});

test('payment history UI keeps Export File modal and drops summary / dual export buttons', () => {
  const page = readFileSync(join(root, 'src/components/shared/CreditHistoryPages.jsx'), 'utf8');
  assert.ok(page.includes('Export File'), 'Export File button present');
  assert.ok(page.includes('ConfirmModal'), 'export modal present');
  assert.ok(!page.includes('payment-history-summary-strip'), 'summary strip removed');
  assert.ok(!page.includes('Export CSV'), 'separate Export CSV removed');
  assert.ok(!page.includes('Export Branch PDF'), 'separate Export Branch PDF removed');
  assert.ok(!page.includes('Page size'), 'page-size selector removed');
  assert.ok(page.includes("basePath = '/branch-manager/payment-history'"), 'default route renamed');
});

test('collector history keeps offline queue and receipt actions with shared export modal', () => {
  const page = readFileSync(join(root, 'src/components/collector/CollectorHistory.jsx'), 'utf8');
  assert.ok(page.includes('DeviceQueue'), 'offline queue retained');
  assert.ok(page.includes('Open Receipt'), 'receipt action retained');
  assert.ok(page.includes('Export File'), 'shared export label');
  assert.ok(page.includes('fetchCollectionPayments'), 'my collections API retained');
  assert.ok(
    page.includes('<th>Receipt #</th>')
    && page.includes('<th>Method</th>')
    && !page.includes('<th>Remaining</th>')
    && !page.includes('<th>Source</th>'),
    'collector list columns unchanged (no Remaining/Source)'
  );
});

test('customer list row menus stay role-scoped', () => {
  const collector = readFileSync(join(root, 'src/components/collector/CollectorCustomers.jsx'), 'utf8');
  const sales = readFileSync(join(root, 'src/components/sales/SalesCustomers.jsx'), 'utf8');
  const bm = readFileSync(join(root, 'src/components/branchManager/BranchCustomersPages.jsx'), 'utf8');
  assert.ok(collector.includes("label: 'View'") && collector.includes("label: 'Navigate'"));
  assert.ok(!collector.includes("label: 'Credit Reviews'"));
  assert.ok(sales.includes("label: 'Log Sale'"));
  assert.ok(bm.includes("label: 'Credit Reviews'") && bm.includes("label: 'Payment History'"));
});
