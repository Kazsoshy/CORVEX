import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import {
  OM_LEDGER_PATH,
  LEDGER_TABS,
  buildLedgerUrl,
  getLedgerLegacyTab,
  getOmLedgerLegacyRedirect,
  isLedgerPath,
  ledgerQueryWithoutTab,
  normalizeLedgerTab,
} from '../../src/utils/omLedgerRoutes.js';

// src/ route files use extensionless relative imports (Vite style); teach Node to resolve them.
register(
  `data:text/javascript,${encodeURIComponent(`
    export async function resolve(specifier, context, next) {
      try { return await next(specifier, context); } catch (error) {
        if (specifier.startsWith('.')) {
          for (const suffix of ['.js', '.jsx', '/index.js']) {
            try { return await next(specifier + suffix, context); } catch { /* try next */ }
          }
        }
        throw error;
      }
    }
  `)}`,
  import.meta.url,
);
const { resolveOperatingManagerPage, isOperatingManagerNavActive } = await import('../../src/utils/operatingManagerRoutes.js');

test('normalizeLedgerTab: valid tabs pass, anything else falls back to payments', () => {
  assert.deepEqual(LEDGER_TABS.map((t) => t.key), ['payments', 'receipts', 'sales']);
  assert.equal(normalizeLedgerTab('receipts'), 'receipts');
  assert.equal(normalizeLedgerTab('SALES'), 'sales');
  assert.equal(normalizeLedgerTab('nonsense'), 'payments');
  assert.equal(normalizeLedgerTab(''), 'payments');
  assert.equal(normalizeLedgerTab(null), 'payments');
  assert.equal(normalizeLedgerTab(undefined), 'payments');
});

test('old OM list routes redirect to the right tab and keep the query', () => {
  assert.equal(
    getOmLedgerLegacyRedirect('/operating-manager/operations/payment-history', '?customerId=9&status=Paid'),
    `${OM_LEDGER_PATH}?tab=payments&customerId=9&status=Paid`,
  );
  assert.equal(
    getOmLedgerLegacyRedirect('/operating-manager/operations/credit-history', ''),
    `${OM_LEDGER_PATH}?tab=payments`,
  );
  assert.equal(
    getOmLedgerLegacyRedirect('/operating-manager/digital-receipts', '?search=R-1'),
    `${OM_LEDGER_PATH}?tab=receipts&search=R-1`,
  );
  assert.equal(
    getOmLedgerLegacyRedirect('/operating-manager/sales-history/', '?dateFrom=2026-01-01&dateTo=2026-01-31'),
    `${OM_LEDGER_PATH}?tab=sales&dateFrom=2026-01-01&dateTo=2026-01-31`,
  );
});

test('detail routes are NOT redirected (they keep their own paths)', () => {
  assert.equal(getLedgerLegacyTab('/operating-manager/operations/payment-history/7'), null);
  assert.equal(getLedgerLegacyTab('/operating-manager/sales-history/INV-1'), null);
  assert.equal(getOmLedgerLegacyRedirect('/operating-manager/operations/payment-history/7', '?q=a'), null);
});

test('buildLedgerUrl replaces any incoming tab and falls back for invalid tabs', () => {
  assert.equal(buildLedgerUrl('sales', '?tab=payments&x=1'), `${OM_LEDGER_PATH}?tab=sales&x=1`);
  assert.equal(buildLedgerUrl('bogus', '?x=1'), `${OM_LEDGER_PATH}?tab=payments&x=1`);
  assert.equal(buildLedgerUrl('receipts'), `${OM_LEDGER_PATH}?tab=receipts`);
  assert.equal(
    buildLedgerUrl('payments', '?customerId=9', '/branch-manager/ledger'),
    '/branch-manager/ledger?tab=payments&customerId=9',
  );
  assert.equal(ledgerQueryWithoutTab('?tab=payments&status=Paid'), '?status=Paid');
  assert.equal(ledgerQueryWithoutTab('?tab=payments'), '');
});

test('ledger nav highlight covers the shell, old list paths and detail routes', () => {
  for (const path of [
    '/operating-manager/ledger',
    '/operating-manager/operations/payment-history',
    '/operating-manager/operations/payment-history/12',
    '/operating-manager/sales-history',
    '/operating-manager/sales-history/INV-1',
    '/operating-manager/digital-receipts',
  ]) {
    assert.equal(isLedgerPath(path), true, path);
    assert.equal(isOperatingManagerNavActive(`${path}?tab=sales`, OM_LEDGER_PATH), true, path);
  }
  assert.equal(isOperatingManagerNavActive('/operating-manager/customers', OM_LEDGER_PATH), false);
});

test('title and breadcrumb resolve for the new route and every old ledger route', () => {
  const paths = [
    '/operating-manager/ledger',
    '/operating-manager/operations/payment-history',
    '/operating-manager/operations/credit-history',
    '/operating-manager/digital-receipts',
    '/operating-manager/sales-history',
    '/operating-manager/sales-history/INV-1',
    '/operating-manager/operations/payment-history/7',
  ];
  for (const path of paths) {
    const page = resolveOperatingManagerPage(path);
    assert.ok(page, `${path} should resolve`);
    assert.ok(page.title && page.title.trim(), `${path} title`);
    assert.ok(page.breadcrumbs.length >= 2, `${path} breadcrumbs`);
    assert.ok(page.breadcrumbs.every((c) => c.label && c.to), `${path} crumb label/to`);
  }
  assert.equal(resolveOperatingManagerPage('/operating-manager/ledger').title, 'Payments & Ledger');
  assert.equal(resolveOperatingManagerPage('/operating-manager/ledger').pageType, 'ledger');
  for (const path of [
    '/operating-manager/operations/payment-history',
    '/operating-manager/digital-receipts',
    '/operating-manager/sales-history',
  ]) {
    assert.equal(resolveOperatingManagerPage(path).pageType, 'ledgerRedirect', path);
  }
});

test('detail pages send "Back" to the right ledger tab', () => {
  const invoice = resolveOperatingManagerPage('/operating-manager/sales-history/INV-1');
  assert.equal(invoice.pageType, 'salesHistoryInvoice');
  assert.equal(invoice.breadcrumbs.at(-2).to, `${OM_LEDGER_PATH}?tab=sales`);
  const payment = resolveOperatingManagerPage('/operating-manager/operations/payment-history/7');
  assert.equal(payment.pageType, 'creditDetail');
  assert.ok(payment.breadcrumbs.some((c) => c.to === `${OM_LEDGER_PATH}?tab=payments`));
  const body = readFileSync(new URL('../../src/components/operatingManager/OperatingManagerPageBody.jsx', import.meta.url), 'utf8');
  assert.match(body, /historyBasePath=\{buildLedgerUrl\('sales'\)\}/);
  // Payment detail Back = `${basePath}${location.search}` -> old list path -> redirected to ?tab=payments.
  assert.equal(
    getOmLedgerLegacyRedirect('/operating-manager/operations/payment-history', '?status=Paid'),
    `${OM_LEDGER_PATH}?tab=payments&status=Paid`,
  );
});

test('every OM route that is not a ledger route still resolves for OM (nothing orphaned)', () => {
  const stillThere = [
    '/operating-manager/dashboard',
    '/operating-manager/customers',
    '/operating-manager/territories',
    '/operating-manager/saw-results',
    '/operating-manager/branch-performance',
    '/operating-manager/leaflet',
    '/operating-manager/reports',
    '/operating-manager/alerts',
    '/operating-manager/notifications',
    '/operating-manager/operations/field-operations',
    '/operating-manager/operations/field-activity-reports',
    '/operating-manager/operations/staff-performance',
    '/operating-manager/operations/approval-center',
    '/operating-manager/operations/alerts',
    '/operating-manager/operations/ci-approvals',
    '/operating-manager/operations/reports',
    '/operating-manager/operations/settings',
    '/operating-manager/admin/dashboard',
    '/operating-manager/admin/reports',
    '/operating-manager/admin/audit-logs',
    '/operating-manager/admin/users',
    '/operating-manager/admin/branches',
  ];
  for (const path of stillThere) {
    const page = resolveOperatingManagerPage(path);
    assert.ok(page, `${path} should resolve`);
    assert.ok(page.title && page.title.trim(), `${path} title`);
  }
});

test('embedded mode stays opt-in; the branch ledger is the caller that turns it on', () => {
  const credit = readFileSync(new URL('../../src/components/shared/CreditHistoryPages.jsx', import.meta.url), 'utf8');
  const sales = readFileSync(new URL('../../src/components/sales/SalesPageBody.jsx', import.meta.url), 'utf8');
  assert.match(credit, /embedded = false,\r?\n\s+syncPath = null,/);
  assert.match(sales, /embedded = false,\r?\n\}\) \{/);
  // The branch ledger embeds the same pages. The leftover list case stays standalone.
  const bm = readFileSync(new URL('../../src/components/branchManager/BranchManagerPageBody.jsx', import.meta.url), 'utf8');
  const salesBody = readFileSync(new URL('../../src/components/sales/SalesPageBody.jsx', import.meta.url), 'utf8');
  assert.match(bm, /ledgerPath=\{BM_LEDGER_PATH\}/);
  assert.match(bm, /lockedBranchId=\{currentUser\?\.branch\?\.id\}/);
  const creditCase = bm.slice(bm.indexOf("case 'creditHistory':"), bm.indexOf("case 'creditDetail':"));
  assert.doesNotMatch(creditCase, /\bembedded\b/);
  assert.doesNotMatch(salesBody.slice(salesBody.indexOf("case 'creditHistory':"), salesBody.indexOf("case 'creditDetail':")), /\bembedded\b/);
});
