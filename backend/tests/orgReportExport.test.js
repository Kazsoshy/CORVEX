import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  growthText,
  orgBranchExportRows,
  orgExportBranchesText,
  orgExportHeader,
} from '../../src/components/branchManager/orgReportExport.js';
import { exportRows } from '../../src/utils/dataExport.js';

const up = { direction: 'up', pct: 12.5, label: '+12.5%' };
const none = { direction: null, pct: null, label: 'No prior data' };
const flat = { direction: 'flat', pct: 0, label: '0%' };

const collection = {
  summary: { cashReceivedPct: 50, trend: up },
  byBranch: {
    rows: [
      { branchId: 2, branchName: 'Beta', status: 'Active', hasData: false },
      { branchId: null, branchName: 'Unassigned', isUnassigned: true, hasData: true, collected: 10, expected: 0, cashReceivedPct: null, activeAccounts: 0, trend: none, stopsClosedPct: null },
      { branchId: 1, branchName: 'Alpha', status: 'Active', hasData: true, collected: 100, expected: 200, cashReceivedPct: 50, activeAccounts: 3, trend: up, stopsClosedPct: 56, stopsClosed: 9, stopsAssigned: 16 },
      { branchId: 3, branchName: 'Gamma', status: 'Inactive', hasData: true, collected: 5, expected: 0, cashReceivedPct: null, activeAccounts: 1, trend: flat, stopsClosedPct: null },
    ],
    totals: { collected: 115, expected: 200, activeAccounts: 4, stopsClosedPct: 56 },
  },
};

test('growth wording is the same as the on-screen Growth cell', () => {
  assert.equal(growthText(up), '+12.5%');
  assert.equal(growthText(flat), '0%');
  assert.equal(growthText(none), 'No prior data');
  assert.equal(growthText(undefined), 'No prior data');
});

test('Collections export is the by-branch table: branches by name, Unassigned, then Total', () => {
  const rows = orgBranchExportRows('collection', collection);
  assert.deepEqual(rows.map((r) => r.branch), ['Alpha', 'Beta', 'Gamma (deactivated)', 'Unassigned', 'Total']);
  assert.deepEqual(Object.keys(rows[0]), ['branch', 'collected', 'expected', 'collected_vs_expected', 'active_accounts', 'growth', 'stops_closed']);
  assert.deepEqual(rows[0], {
    branch: 'Alpha', collected: 100, expected: 200, collected_vs_expected: '50%', active_accounts: 3, growth: '+12.5%', stops_closed: '56%',
  });
  // a branch without data reads "No data" in every figure, like the screen
  assert.ok(Object.entries(rows[1]).filter(([k]) => k !== 'branch').every(([, v]) => v === 'No data'));
  // zero expected is "No data", not 0%
  assert.equal(rows[3].expected, 'No data');
  assert.equal(rows[3].collected_vs_expected, 'No data');
  assert.deepEqual(rows[4], {
    branch: 'Total', collected: 115, expected: 200, collected_vs_expected: '50%', active_accounts: 4, growth: '+12.5%', stops_closed: '56%',
  });
});

test('the export carries no staff rows and no field the screen does not show', () => {
  const rows = orgBranchExportRows('collection', collection);
  const keys = new Set(rows.flatMap((r) => Object.keys(r)));
  for (const k of ['collector', 'collectors', 'customer', 'payments', 'last_payment', 'stopsAssigned']) assert.ok(!keys.has(k), k);
});

test('Sales, Delinquency and Inventory exports follow their on-screen columns', () => {
  const sales = orgBranchExportRows('sales', {
    summary: { trend: none },
    byBranch: {
      rows: [{ branchId: 1, branchName: 'Alpha', status: 'Active', hasData: true, revenue: 300, invoices: 3, avgInvoice: 100, trend: up }],
      totals: { revenue: 300, invoices: 3, avgInvoice: 100 },
    },
  });
  assert.deepEqual(Object.keys(sales[0]), ['branch', 'confirmed_sales', 'invoices', 'avg_invoice', 'growth']);
  assert.equal(sales[1].growth, 'No prior data');

  const delinquency = orgBranchExportRows('delinquency', {
    byBranch: {
      rows: [
        { branchId: 1, branchName: 'Alpha', status: 'Active', overdueAmount: 50, overdueAccounts: 2, portfolio: 100, parPct: 50, trend: up },
        { branchId: 2, branchName: 'Beta', status: 'Active', overdueAmount: 0, overdueAccounts: 0, portfolio: 0, parPct: null, trend: none },
      ],
      totals: { overdueAmount: 50, overdueAccounts: 2, portfolio: 100, parPct: 50, trend: up },
    },
  });
  assert.deepEqual(Object.keys(delinquency[0]), ['branch', 'overdue_amount', 'accounts', 'portfolio', 'par', 'overdue_vs_previous']);
  assert.equal(delinquency[0].par, '50%');
  assert.equal(delinquency[1].par, 'No data'); // no portfolio, no PAR
  assert.equal(delinquency[2].overdue_vs_previous, '+12.5%');

  const inventory = orgBranchExportRows('inventory', {
    byBranch: {
      rows: [{ branchId: 1, branchName: 'Alpha', status: 'Active', hasData: true, stockValue: 900, unitsSold: 4, sellThroughPct: null, products: 5, lowStock: 1, outOfStock: 0 }],
      totals: { stockValue: 900, unitsSold: 4, sellThroughPct: null, products: 5, lowStock: 1, outOfStock: 0 },
    },
  });
  assert.deepEqual(Object.keys(inventory[0]), ['branch', 'stock_value', 'units_sold', 'sell_through', 'products', 'low_stock', 'out_of_stock']);
  assert.equal(inventory[0].sell_through, 'No data');
});

test('no by-branch data, or an unknown tab, exports nothing', () => {
  assert.deepEqual(orgBranchExportRows('collection', {}), []);
  assert.deepEqual(orgBranchExportRows('staff', collection), []);
});

test('header names the branches, the tab and the date range', () => {
  const branches = orgExportBranchesText(collection);
  assert.equal(branches, 'All branches (Alpha, Beta, Gamma (deactivated), Unassigned)');
  const h = orgExportHeader({ tabLabel: 'Collections', branchesText: branches, rangeText: 'Dec 1, 2026 – Dec 7, 2026' });
  assert.equal(h.category, 'Collections');
  assert.equal(h.dateRange, 'Dec 1, 2026 – Dec 7, 2026');
  assert.ok(h.subtitle.includes('Alpha') && h.subtitle.includes('Beta'));
  assert.equal(h.header, true);
});

test('Excel file carries the header lines only when asked; the PDF path is unchanged without them', async () => {
  const blobs = [];
  const realCreate = URL.createObjectURL;
  const realRevoke = URL.revokeObjectURL;
  const realDoc = globalThis.document;
  URL.createObjectURL = (b) => { blobs.push(b); return 'blob:x'; };
  URL.revokeObjectURL = () => {};
  globalThis.document = { createElement: () => ({ click() {} }) };
  try {
    const rows = [{ branch: 'Alpha', collected: 1 }];
    exportRows(rows, { format: 'excel', filename: 'plain', title: 'T' });
    exportRows(rows, {
      format: 'excel',
      filename: 'withHeader',
      ...orgExportHeader({ tabLabel: 'Collections', branchesText: 'All branches (Alpha)', rangeText: 'Dec 1 – Dec 7' }),
    });
    const [plain, withHeader] = await Promise.all(blobs.map((b) => b.text()));
    assert.ok(!plain.includes('Period:'));
    assert.ok(plain.indexOf('<th>') < plain.indexOf('Alpha'));
    assert.ok(withHeader.includes('Collections report'));
    assert.ok(withHeader.includes('Report: Collections'));
    assert.ok(withHeader.includes('Period: Dec 1 – Dec 7'));
    assert.ok(withHeader.includes('Branches: All branches (Alpha)'));
    assert.ok(withHeader.indexOf('Period:') < withHeader.indexOf('<th>'), 'header lines sit above the table');
  } finally {
    URL.createObjectURL = realCreate;
    URL.revokeObjectURL = realRevoke;
    globalThis.document = realDoc;
  }
});

test('page wiring: the audit entry is written before the file, for OM / Super Admin only', () => {
  const src = readFileSync(new URL('../../src/components/branchManager/BranchReportsPage.jsx', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('const exportBranchReport'), src.indexOf('const exportDrawerInvoices'));
  assert.ok(fn.indexOf('await logReportExport') > -1);
  assert.ok(fn.indexOf('await logReportExport') < fn.indexOf('exportRows(rows, fileOptions)'));
  assert.match(fn, /if \(canPickBranch\) \{\s*\/\/ OM/);
  const drawer = src.slice(src.indexOf('const exportDrawerInvoices'), src.indexOf('if (loading && !collectionData'));
  assert.ok(drawer.indexOf('await logReportExport') < drawer.indexOf('exportRows(rows, invoiceOptions)'));
  // exactly one page-level Export control
  assert.equal((src.match(/\{exportBusy \? 'Preparing…' : 'Export'\}/g) || []).length, 1);
});
