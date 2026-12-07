import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

register('./helpers/jsxLoader.mjs', import.meta.url);

const { receiptMenuItems, buildReceiptNav, DigitalReceiptsTable } = await import(
  '../../src/components/operatingManager/DigitalReceiptsPage.jsx'
);
const { resolveBranchManagerPage } = await import('../../src/utils/branchManagerRoutes.js');
const { resolveOperatingManagerPage } = await import('../../src/utils/operatingManagerRoutes.js');
const { BM_LEDGER_PATH, OM_LEDGER_PATH } = await import('../../src/utils/omLedgerRoutes.js');

const base = { receipts_id: 1, receipt_number: 'R-1', customer_id: 9, customer_name: 'Ana Cruz', collection_amount: '100' };
const ROWS = {
  Completed: { ...base, receipts_id: 1, payment_status: 'Completed' },
  Pending: { ...base, receipts_id: 2, receipt_number: 'R-2', payment_status: 'Pending' },
  Cancelled: { ...base, receipts_id: 3, receipt_number: 'R-3', payment_status: 'Cancelled' },
};
const labels = (row) => receiptMenuItems(row, {}).map((item) => item.label);

test('menu items depend on the receipt status', () => {
  assert.deepEqual(labels(ROWS.Completed), ['View receipt', 'View payment details', 'View customer']);
  assert.deepEqual(labels(ROWS.Pending), ['View receipt', 'View customer', 'Review in Approval Center']);
  // Reversal deletes the payment-history record, so Cancelled rows get no payment link.
  assert.deepEqual(labels(ROWS.Cancelled), ['View receipt', 'View customer']);
  assert.deepEqual(labels({ ...ROWS.Completed, customer_id: null }), ['View receipt', 'View payment details']);
});

test('receipts list shows a labeled menu per row and no Confirm, Reject or Reverse', () => {
  for (const showBranch of [true, false]) {
    const html = renderToString(createElement(DigitalReceiptsTable, {
      rows: Object.values(ROWS),
      showBranch,
      nav: {},
    }));
    assert.equal((html.match(/aria-label="Receipt actions"/g) || []).length, 3);
    assert.equal((html.match(/aria-haspopup="menu"/g) || []).length, 3);
    for (const word of ['Reverse', 'Confirm', 'Reject']) {
      assert.equal(html.includes(word), false, `${word} must not render`);
    }
    assert.equal(html.includes('Branch</th>'), showBranch);
  }
});

test('the receipts page no longer imports or calls the review endpoint', () => {
  const src = readFileSync(new URL('../../src/components/operatingManager/DigitalReceiptsPage.jsx', import.meta.url), 'utf8');
  assert.equal(/patchCollectionReview|approvalsService|'reverse'|'confirm'|'reject'/.test(src), false);
});

test('menu items open working routes for the branch manager', () => {
  const calls = [];
  const nav = buildReceiptNav({
    navigate: (to) => calls.push(to),
    ledgerPath: BM_LEDGER_PATH,
    customerBasePath: '/branch-manager/customers',
    approvalCenterPath: '/branch-manager/approval-center?tab=collections',
  });
  const items = receiptMenuItems(ROWS.Completed, nav);
  items.find((i) => i.key === 'payment').onSelect();
  items.find((i) => i.key === 'customer').onSelect();
  receiptMenuItems(ROWS.Pending, nav).find((i) => i.key === 'approval').onSelect();

  assert.deepEqual(calls, [
    '/branch-manager/ledger?tab=payments&q=R-1',
    '/branch-manager/customers/9',
    '/branch-manager/approval-center?tab=collections',
  ]);
  assert.equal(resolveBranchManagerPage('/branch-manager/ledger').pageType, 'ledger');
  assert.equal(resolveBranchManagerPage('/branch-manager/customers/9').pageType, 'customerDetail');
  assert.equal(resolveBranchManagerPage('/branch-manager/approval-center').pageType, 'approvalCenter');
});

test('menu items open working routes for the operating manager', () => {
  const calls = [];
  const nav = buildReceiptNav({
    navigate: (to) => calls.push(to),
    ledgerPath: OM_LEDGER_PATH,
    customerBasePath: '/operating-manager/operations/customers',
    approvalCenterPath: '/operating-manager/operations/approval-center?tab=collections',
  });
  const items = receiptMenuItems(ROWS.Completed, nav);
  items.find((i) => i.key === 'payment').onSelect();
  items.find((i) => i.key === 'customer').onSelect();
  receiptMenuItems(ROWS.Pending, nav).find((i) => i.key === 'approval').onSelect();

  assert.deepEqual(calls, [
    '/operating-manager/ledger?tab=payments&q=R-1',
    '/operating-manager/operations/customers/9',
    '/operating-manager/operations/approval-center?tab=collections',
  ]);
  assert.equal(resolveOperatingManagerPage('/operating-manager/ledger').pageType, 'ledger');
  assert.equal(resolveOperatingManagerPage('/operating-manager/operations/customers/9').pageType, 'customerDetail');
  assert.equal(resolveOperatingManagerPage('/operating-manager/operations/approval-center').pageType, 'approvalCenter');
  // The payment detail's breadcrumb still returns to the Payments tab (unchanged).
  const detail = resolveOperatingManagerPage('/operating-manager/operations/payment-history/7');
  assert.equal(detail.breadcrumbs.at(-2).to, '/operating-manager/ledger?tab=payments');
});

test('Sales, Collector and Customer receipt screens do not use this component', () => {
  for (const file of [
    'src/components/sales/SalesPageBody.jsx',
    'src/components/collector/CollectorPageBody.jsx',
    'src/components/customer/CustomerPageBody.jsx',
  ]) {
    const src = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    assert.equal(src.includes('DigitalReceiptsPage'), false, file);
  }
});
