import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

register('./helpers/jsxLoader.mjs', import.meta.url);

const { OrgInventoryView, OrgInventoryMovement } = await import('../../src/components/branchManager/OrgInventoryView.jsx');
const strip = (s) => s.replaceAll('<!-- -->', '');

const row = (o) => ({
  branchId: 1, branchName: 'Alpha', status: 'Active', isUnassigned: false, stockValue: 1000, unitsOnHand: 10,
  products: 2, lowStock: 1, outOfStock: 1, unitsSold: 5, sellThroughPct: 33.3, hasData: true, ...o,
});
const data = {
  rangeNote: 'Units sold and revenue follow the date range. Stock value, on-hand and status are as of today.',
  byBranch: {
    rows: [
      row({}),
      row({ branchId: 2, branchName: 'Beta', stockValue: 0, unitsOnHand: 0, products: 0, lowStock: 0, outOfStock: 0, unitsSold: 0, sellThroughPct: null, hasData: false }),
      row({ branchId: 3, branchName: 'Gamma', status: 'Inactive', stockValue: 500, products: 1, lowStock: 0, outOfStock: 0, unitsSold: 0, sellThroughPct: 0 }),
      row({ branchId: null, branchName: 'Unassigned', status: null, isUnassigned: true, stockValue: 0, products: 0, lowStock: 0, outOfStock: 0, unitsSold: 2, sellThroughPct: 100 }),
    ],
    totals: { stockValue: 1500, unitsOnHand: 20, products: 3, lowStock: 1, outOfStock: 1, unitsSold: 7, sellThroughPct: 25.9 },
  },
};
const html = strip(renderToString(createElement(OrgInventoryView, { data, onViewBranch: () => {} })));

test('KPI strip has stock, sold, avg/SKU, sell-through, out of stock with the formula note', () => {
  for (const label of ['Total stock value', 'Units sold', 'Avg stock / SKU', 'Sell-through rate', 'Out of stock']) {
    assert.match(html, new RegExp(`>${label}<`));
  }
  assert.match(html, /As of today|as of today/);
  assert.match(html, /₱1,500\.00/);
  assert.match(html, /Sell-through formula/);
  assert.match(html, /Units sold and revenue follow the date range/);
  assert.match(html, /Stock value by category/);
});

test('by-branch table: active empty branches show zeros, total row, one link per active branch, Unassigned last', () => {
  assert.match(html, /Beta<\/strong><\/td><td[^>]*>₱0\.00/);
  assert.match(html, /<tfoot>.*Total.*₱1,500\.00.*7.*25\.9%/);
  assert.equal((html.match(/aria-label="View branch (Alpha|Beta)"/g) || []).length, 2);
  assert.match(html, /aria-label="View branch Gamma"[^>]*disabled/);
  assert.doesNotMatch(html, /View branch Unassigned/);
  assert.ok(html.indexOf('Unassigned') > html.indexOf('Gamma'));
  assert.match(html, /Gamma<\/strong><span class="muted"> \(deactivated\)/);
});

test('sell-through shows "No data" when nothing was sold or held', () => {
  const empty = strip(renderToString(createElement(OrgInventoryView, {
    data: { byBranch: { rows: [], totals: { stockValue: 0, unitsSold: 0, outOfStock: 0, sellThroughPct: null } } },
  })));
  assert.match(empty, /Sell-through rate.*No data/);
  assert.match(empty, /No data recorded for the selected period/);
});

const movement = {
  items: [
    { productId: 1, product_name: 'Widget', sku: 'W-1', category: 'Parts', branchId: 1, branchName: 'Alpha', available_stock: 3, status: 'Low', unitsSold: 4, revenue: 400 },
    { productId: 2, product_name: 'Gadget', sku: 'G-1', category: 'Parts', branchId: null, branchName: 'Unassigned', available_stock: 0, status: 'Out of Stock', unitsSold: 1, revenue: 50 },
  ],
  pagination: { page: 1, pageSize: 20, total: 45, totalPages: 3 },
};

test('product movement: Branch filter and one Open inventory link per row, server pagination', () => {
  const out = strip(renderToString(createElement(OrgInventoryMovement, {
    movement,
    branchOptions: [{ id: '1', name: 'Alpha' }, { id: '2', name: 'Beta' }],
    filterValue: '',
    onFilter: () => {},
  })));
  assert.match(out, /aria-label="Filter by branch"/);
  assert.match(out, /All branches/);
  for (const h of ['Product', 'Category', 'Branch', 'Units sold', 'Revenue', 'On hand', 'Status']) {
    assert.match(out, new RegExp(`<th[^>]*>${h}</th>`));
  }
  assert.equal((out.match(/Open inventory →/g) || []).length, 2);
  assert.match(out, /Unassigned/);
  assert.match(out, /45/); // total records from the server pagination
});

test('single-branch use has no Branch filter', () => {
  const out = strip(renderToString(createElement(OrgInventoryMovement, { movement })));
  assert.doesNotMatch(out, /Filter by branch/);
});

test('empty and error states', () => {
  const none = strip(renderToString(createElement(OrgInventoryMovement, { movement: { items: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 } } })));
  assert.match(none, /No inventory/);
  const err = strip(renderToString(createElement(OrgInventoryMovement, { movement: null, error: true, onRetry: () => {} })));
  assert.match(err, /Product movement unavailable/);
  assert.match(err, /Retry/);
});

test('the page uses the org view only for OM / Super Admin on All branches; OM gets the server-paged product movement', () => {
  const src = readFileSync(new URL('../../src/components/branchManager/BranchReportsPage.jsx', import.meta.url), 'utf8');
  const orgInv = readFileSync(new URL('../../src/components/branchManager/OrgInventoryView.jsx', import.meta.url), 'utf8');
  const bmInv = readFileSync(new URL('../../src/components/branchManager/BranchInventoryReportView.jsx', import.meta.url), 'utf8');
  assert.match(src, /canPickBranch && !branchId && inventoryData\?\.byBranch/);
  assert.doesNotMatch(src, /getReportInventoryMovement/);
  // OM: one server-paged product movement table (OrgInventoryView); BM: the in-page Product movement card
  assert.match(orgInv, /export function OrgInventoryMovement/);
  assert.match(bmInv, /canPickBranch \? null : \([\s\S]*aria-label="Product movement"/);
});
