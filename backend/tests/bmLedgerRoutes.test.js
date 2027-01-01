import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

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

const { resolveBranchManagerPage, isBranchManagerNavActive } = await import('../../src/utils/branchManagerRoutes.js');

test('branch manager ledger replaces the payment history list and keeps payment detail', () => {
  const ledger = resolveBranchManagerPage('/branch-manager/ledger');
  assert.equal(ledger.pageType, 'ledger');
  assert.equal(ledger.title, 'Payments & Ledger');

  const list = resolveBranchManagerPage('/branch-manager/payment-history');
  assert.equal(list.pageType, 'ledgerRedirect');

  const detail = resolveBranchManagerPage('/branch-manager/payment-history/15');
  assert.equal(detail.pageType, 'creditDetail');
  assert.equal(detail.breadcrumbs.at(-2).label, 'Payments & Ledger');
  assert.equal(detail.breadcrumbs.at(-2).to, '/branch-manager/ledger?tab=payments');

  const invoice = resolveBranchManagerPage('/branch-manager/sales-history/INV-9');
  assert.equal(invoice.pageType, 'salesInvoice');
  assert.equal(invoice.params.invoiceId, 'INV-9');
});

test('office collection is a branch manager page, not a customer page', () => {
  const page = resolveBranchManagerPage('/branch-manager/office-collection');
  assert.equal(page.pageType, 'officeCollection');
  assert.equal(page.title, 'Office Collection');
  assert.equal(isBranchManagerNavActive('/branch-manager/office-collection', '/branch-manager/office-collection'), true);
  const customerRole = readFileSync(new URL('../../src/rolePages/customer.js', import.meta.url), 'utf8');
  assert.doesNotMatch(customerRole, /office-collection/);
});

test('payments and ledger nav stays active on the shell, payment detail, and invoice detail', () => {
  const link = '/branch-manager/ledger';
  assert.equal(isBranchManagerNavActive(link, link), true);
  assert.equal(isBranchManagerNavActive('/branch-manager/ledger?tab=sales', link), true);
  assert.equal(isBranchManagerNavActive('/branch-manager/payment-history/4', link), true);
  assert.equal(isBranchManagerNavActive('/branch-manager/sales-history/INV-1', link), true);
  assert.equal(isBranchManagerNavActive('/branch-manager/customers', link), false);
});

test('digital receipts lock a branch manager to the assigned branch', () => {
  const route = readFileSync(new URL('../../backend/routes/digitalReceipts.js', import.meta.url), 'utf8');
  const auth = readFileSync(new URL('../../backend/middleware/auth.js', import.meta.url), 'utf8');
  assert.match(auth, /receipts: \[[^\]]*'branch_manager'/);
  assert.match(route, /roleSlug === 'branch_manager'/);
  assert.match(route, /user\.branchId/);
  assert.match(route, /Number\(row\.branch_id\) !== Number\(req\.currentUser\.branchId\)/);
});
