import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

register('./helpers/jsxLoader.mjs', import.meta.url);

const { OrgDelinquencyView, OrgDelinquencyAccounts, parText } = await import(
  '../../src/components/branchManager/OrgDelinquencyView.jsx'
);
const strip = (s) => s.replaceAll('<!-- -->', '');

const row = (o) => ({
  branchId: 1, branchName: 'Alpha', status: 'Active', isUnassigned: false,
  overdueAmount: 3300, overdueAccounts: 24, portfolio: 5300, parPct: 62.3, hasData: true,
  trend: { label: 'up 30% vs previous period', direction: 'up', pct: 30 }, ...o,
});
const data = {
  asOf: '2026-12-07',
  summary: { trend: { label: 'up 47% vs previous period', direction: 'up', pct: 47 } },
  aging: [
    { bucket: '1-30', amount: 1000 }, { bucket: '31-60', amount: 0 }, { bucket: '61-90', amount: 0 }, { bucket: '90+', amount: 0 },
  ],
  byBranch: {
    rows: [
      row({}),
      row({ branchId: 2, branchName: 'Beta', overdueAmount: 0, overdueAccounts: 0, portfolio: 0, parPct: null, hasData: false }),
      row({ branchId: 3, branchName: 'Gamma', status: 'Inactive', overdueAmount: 500, overdueAccounts: 1, portfolio: 500, parPct: 100 }),
      row({ branchId: null, branchName: 'Unassigned', status: null, isUnassigned: true, overdueAmount: 100, overdueAccounts: 1, portfolio: 200, parPct: 50 }),
    ],
    totals: { overdueAmount: 3900, overdueAccounts: 26, portfolio: 6000, parPct: 65 },
  },
};
const html = strip(renderToString(createElement(OrgDelinquencyView, { data, onViewBranch: () => {} })));

test('PAR is a percentage only with a portfolio; otherwise No data, never 0%', () => {
  assert.equal(parText(0, 0), 'No data');
  assert.equal(parText(null, 0), 'No data');
  assert.equal(parText(0, 100), '0%'); // a real portfolio with nothing overdue is a real 0%
  assert.equal(parText(62.3, 5300), '62.3%');
  assert.match(html, /Beta<\/strong><\/td><td colSpan="5"[^>]*>No data/);
  assert.doesNotMatch(html, /Beta<\/strong><\/td>.*?>0%</);
});

test('PAR sits next to the portfolio it is measured against; growth is each branch against its own previous period', () => {
  const head = html.slice(html.indexOf('<thead>'), html.indexOf('</thead>'));
  assert.ok(head.indexOf('Portfolio') < head.indexOf('PAR %'));
  assert.ok(head.indexOf('PAR %') < head.indexOf('Overdue vs previous'));
  assert.match(html, /₱5,300\.00<\/td><td[^>]*>62\.3%<\/td><td[^>]*>\+30%<\/td>/);
  // a rise in overdue is bad news: red, not green
  assert.match(html, /color:#b91c1c;font-weight:600">\+30%/);
  assert.match(html, /<tfoot>.*No prior data/); // totals without a previous period
});

test('KPI strip, aging and by-branch charts, table, total row', () => {
  for (const label of ['Overdue exposure', 'Overdue amount', 'Overdue accounts', 'PAR %', 'Trend', 'Overdue aging', 'Overdue by branch']) {
    assert.match(html, new RegExp(label));
  }
  assert.match(html, /as of today.*as of .*installment invoices only/i);
  assert.match(html, />Portfolio</);
  assert.match(html, /<tfoot>.*Total.*₱3,900\.00.*26.*₱6,000\.00.*65%/);
});

test('one View branch link per branch row; Unassigned has none; deactivated is disabled', () => {
  assert.equal((html.match(/View branch (Alpha|Beta)"/g) || []).length, 2);
  assert.doesNotMatch(html, /View branch Unassigned/);
  assert.match(html, /aria-label="View branch Gamma"[^>]*disabled/);
  assert.ok(html.indexOf('Unassigned') > html.indexOf('Gamma'));
});

const accounts = Array.from({ length: 20 }, (_, i) => ({
  customerId: String(i + 1), customerName: `Customer ${i + 1}`, collectorName: 'Coll', collectorId: '9',
  territory: 'T1', outstanding: 100, daysOverdue: 40 - i, bucket: '31-60', lastPaymentDate: null,
}));
const acctHtml = strip(renderToString(createElement(OrgDelinquencyAccounts, {
  accounts,
  pagination: { page: 1, pageSize: 20, total: 24, totalPages: 2 },
  branchName: 'Alpha',
  onPage: () => {},
})));

test('accounts table: Branch column, one three-dot menu per row, footnote, server pagination', () => {
  assert.match(acctHtml, /<button[^>]*>Branch<\/button><\/span><\/th>/);
  assert.equal((acctHtml.match(/aria-label="Actions for Customer \d+"/g) || []).length, 20);
  assert.match(acctHtml, /<td>Alpha<\/td>/);
  assert.match(acctHtml, /Long-overdue account monitoring|Collector, territory and status are current values/);
  assert.match(acctHtml, /Showing 1–20 of 24 records/);
  assert.doesNotMatch(acctHtml, /View customer →/); // actions live in the menu, not as loose links
});

test('Branch Manager and OM share long-overdue monitoring via OrgDelinquencyAccounts', () => {
  const src = readFileSync(new URL('../../src/components/branchManager/BranchReportsPage.jsx', import.meta.url), 'utf8');
  const delinq = readFileSync(new URL('../../src/components/branchManager/BranchDelinquencyReportView.jsx', import.meta.url), 'utf8');
  // BM and OM both request server page / sort / aging for the overdue accounts desk
  assert.match(src, /getReportDelinquency\(\{\s*[\s\S]*?page:\s*1[\s\S]*?aging:\s*delinqAgingRef\.current/);
  assert.match(src, /showBranchColumn=\{canPickBranch\}/);
  assert.match(src, /canPickBranch && !branchId && delinquencyData\?\.byBranch/);
  assert.match(src, /\{orgAccountsCard\}/); // OM all-branches view still shows the overdue accounts monitor
  // Shared desk is preferred; fallback table remains for callers without orgAccountsCard
  assert.match(delinq, /orgAccountsCard \|\|/);
  assert.match(delinq, /<Pagination \{\.\.\.pageOverdue\} \/>/);
  assert.match(delinq, /View customer/);
});
