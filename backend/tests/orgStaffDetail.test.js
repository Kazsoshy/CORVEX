import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

register('./helpers/jsxLoader.mjs', import.meta.url);

const { OrgCollectionsView } = await import('../../src/components/branchManager/OrgCollectionsView.jsx');
const { OrgSalesView } = await import('../../src/components/branchManager/OrgSalesView.jsx');

const read = (p) => readFileSync(new URL(`../../src/components/branchManager/${p}`, import.meta.url), 'utf8');
const strip = (s) => s.replaceAll('<!-- -->', '');

const rows = [{
  branchId: 1, branchName: 'Alpha', status: 'Active', isUnassigned: false, collected: 100, paymentCount: 1, expected: 200,
  cashReceivedPct: 50, previousCollected: 0, trend: { direction: null, pct: null, label: 'No prior data' }, usual: null,
  activeAccounts: 3, stopsClosed: 1, stopsAssigned: 2, stopsClosedPct: 50, revenue: 100, invoices: 1, avgInvoice: 100, hasData: true,
}];
const data = { summary: {}, series: [], cashVsCredit: [], byBranch: { rows, totals: { collected: 100, expected: 200, revenue: 100, invoices: 1, avgInvoice: 100 } } };

test('All branches views are one row per branch: no collector, agent or Scorecard rows', () => {
  for (const View of [OrgCollectionsView, OrgSalesView]) {
    const html = strip(renderToString(createElement(View, { data, onViewBranch: () => {} })));
    assert.doesNotMatch(html, /Scorecard/);
    assert.doesNotMatch(html, />Collectors</);
    assert.doesNotMatch(html, />Sales agents?</);
    assert.equal((html.match(/<tr(?:\s|>)/g) || []).length, 1 + 1 + 1); // header, one branch, total
  }
});

test('the page renders the staff tables only in the single-branch layout', () => {
  const src = read('BranchReportsPage.jsx');
  // org view first; the single-branch collector and agent views render in the else-branch of the same conditional
  assert.match(src, /canPickBranch && !branchId && collectionData\?\.byBranch/);
  assert.match(src, /canPickBranch && !branchId && salesData\?\.byBranch/);
  assert.ok(src.indexOf('<OrgCollectionsView') < src.indexOf('<BranchCollectionReportView'));
  assert.ok(src.indexOf('<OrgSalesView') < src.indexOf('<BranchSalesReportView'));
});

test('single-branch staff tables are paginated and carry one Scorecard link per row', () => {
  const collectors = read('BranchCollectionReportView.jsx');
  const agents = read('BranchSalesReportView.jsx');
  assert.match(collectors, /<Pagination \{\.\.\.pageCollectors\} \/>/);
  assert.match(agents, /<Pagination \{\.\.\.pageAgents\} \/>/);
  // A single branch needs no Branch column, so the single-branch staff views do not show one
  assert.match(collectors, /onOpenScorecard\('collector', c\.id\)/);
  assert.match(agents, /onOpenScorecard\('sales', a\.id\)/);
});

test('Scorecard carries the branch and date range, and the scorecard page sends the branch back to the API', () => {
  const page = read('BranchReportsPage.jsx');
  assert.match(page, /params\.set\('from', from\)/);
  assert.match(page, /params\.set\('to', to\)/);
  assert.match(page, /params\.set\('preset', preset\)/);
  assert.match(page, /if \(canPickBranch && branchId\) params\.set\('branch_id', branchId\)/);
  const card = read('StaffPerformanceScorecardPage.jsx');
  assert.match(card, /params\.branch_id = query\.branchId/);
});

test('the OM gets no edit actions on the scorecard: no coaching note, decision or goal controls were added', () => {
  const card = read('StaffPerformanceScorecardPage.jsx');
  assert.doesNotMatch(card, /coaching|decision|Set branch goal|SetBranchGoalModal/i);
});
