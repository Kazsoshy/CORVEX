import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

register('./helpers/jsxLoader.mjs', import.meta.url);

const { OrgSalesView } = await import('../../src/components/branchManager/OrgSalesView.jsx');
const strip = (s) => s.replaceAll('<!-- -->', '');

const up = { direction: 'up', pct: 100, label: 'up 100% vs previous period' };
const none = { direction: null, pct: null, label: 'No prior data' };
const row = (o) => ({
  branchId: 1, branchName: 'Alpha', status: 'Active', isUnassigned: false, revenue: 1000, invoices: 2,
  avgInvoice: 500, previousRevenue: 500, trend: up, hasData: true, ...o,
});
const data = {
  summary: {
    trend: up,
    avgDaily: 110.5,
    peakDayAmount: 1000,
    lowestDayAmount: 75,
    peakDay: '2026-03-10',
    lowestDay: '2026-03-08',
  },
  series: [{ day: '2026-03-10', amount: 1000 }],
  chartGroupBy: 'day',
  cashVsCredit: [{ name: 'Cash', amount: 600 }, { name: 'Credit', amount: 400 }],
  byBranch: {
    rows: [
      row({}),
      row({ branchId: 2, branchName: 'Beta', revenue: 0, invoices: 0, avgInvoice: null, trend: none, hasData: false }),
      row({ branchId: 3, branchName: 'Gamma', status: 'Inactive', revenue: 75, invoices: 1, avgInvoice: 75, trend: none }),
      row({ branchId: null, branchName: 'Unassigned', status: null, isUnassigned: true, revenue: 30, invoices: 1, avgInvoice: 30, trend: none }),
    ],
    totals: { revenue: 1105, invoices: 4, avgInvoice: 276.25 },
  },
};
const html = strip(renderToString(createElement(OrgSalesView, { data, onViewBranch: () => {}, onViewInvoices: () => {} })));

test('KPI strip has four items: Confirmed sales, Avg invoice, Avg daily, Peak vs low day', () => {
  for (const label of ['Confirmed sales', 'Avg invoice', 'Avg daily', 'Peak vs low day']) assert.ok(html.includes(`>${label}<`), label);
  assert.match(html, /4 invoices/);
  assert.match(html, /₱1,105\.00/);
});

test('Cash vs Credit donut has a legend with values and percentages', () => {
  assert.match(html, /Cash vs Credit/);
  assert.match(html, /Cash<\/td><td[^>]*>₱600\.00<\/td><td[^>]*>60%/);
  assert.match(html, /Credit<\/td><td[^>]*>₱400\.00<\/td><td[^>]*>40%/);
});

test('by-branch table: No data, growth wording, total row, one link per branch, Unassigned last', () => {
  assert.match(html, /Beta<\/strong><\/td><td colSpan="4"[^>]*>No data/);
  assert.match(html, /\+100%/);
  assert.match(html, /Gamma<\/strong><span class="muted"> \(deactivated\)<\/span><\/td>.*?No prior data/);
  assert.match(html, /<tfoot>.*Total.*₱1,105\.00.*4.*₱276\.25/);
  assert.equal((html.match(/aria-label="View branch (Alpha|Beta)"/g) || []).length, 2);
  assert.doesNotMatch(html, /View branch Unassigned/);
  assert.match(html, /aria-label="View branch Gamma"[^>]*disabled/);
  assert.ok(html.indexOf('Unassigned') > html.indexOf('Gamma'));
});

test('the page shows the org view only to OM / Super Admin on All branches and adds Branch columns only for them', () => {
  const src = readFileSync(new URL('../../src/components/branchManager/BranchReportsPage.jsx', import.meta.url), 'utf8');
  assert.match(src, /canPickBranch && !branchId && salesData\?\.byBranch/);
  // Branch column lives in the collector and sales-agent dispatch pages, gated by isOrgScopeUser (OM / Super Admin only)
  const dispatch = ['CollectorsDispatchPages.jsx', 'SalesAgentsDispatchPages.jsx']
    .map((f) => readFileSync(new URL(`../../src/components/branchManager/${f}`, import.meta.url), 'utf8'));
  for (const s of dispatch) assert.match(s, /includes\(user\?\.role\?\.slug\)/);
  assert.equal(dispatch.reduce((n, s) => n + (s.match(/\{orgScope \? <th>Branch<\/th> : null\}/g) || []).length, 0), 2);
});
