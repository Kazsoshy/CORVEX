import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

register('./helpers/jsxLoader.mjs', import.meta.url);

const { OrgBranchComparisonView } = await import(
  '../../src/components/branchManager/OrgBranchComparisonView.jsx'
);
const { getOmLegacyRedirect } = await import('../../src/utils/omLegacyRoutes.js');

test('legacy Branch Performance URLs redirect to Reports Branch Comparison with query kept', () => {
  assert.equal(
    getOmLegacyRedirect('/operating-manager/branch-performance', '?preset=this_week'),
    '/operating-manager/reports?preset=this_week&tab=comparison',
  );
  assert.equal(
    getOmLegacyRedirect('/operating-manager/branch-performance/comparison', '?from=2026-01-01&to=2026-01-31'),
    '/operating-manager/reports?from=2026-01-01&to=2026-01-31&tab=comparison',
  );
});

test('Branch Comparison table shows No data and has no score or rank labels', () => {
  const data = {
    rows: [
      {
        branchId: '1',
        branchName: 'Alpha',
        hasData: false,
        collected: 0,
        expected: 0,
        cashReceivedPct: null,
        overdueAmount: 0,
        overdueAccounts: 0,
        parPct: null,
        portfolio: 0,
        activeAccounts: 0,
        collectors: 0,
        salesAgents: 0,
        stopsClosed: 0,
        stopsAssigned: 0,
        stopsClosedPct: null,
        confirmedSales: 0,
      },
      {
        branchId: '2',
        branchName: 'Beta',
        hasData: true,
        collected: 100,
        expected: 200,
        cashReceivedPct: 50,
        overdueAmount: 40,
        overdueAccounts: 2,
        parPct: 10,
        portfolio: 400,
        activeAccounts: 5,
        collectors: 3,
        salesAgents: 2,
        stopsClosed: 4,
        stopsAssigned: 8,
        stopsClosedPct: 50,
        confirmedSales: 900,
      },
    ],
    totals: {
      collected: 100,
      expected: 200,
      cashReceivedPct: 50,
      overdueAmount: 40,
      overdueAccounts: 2,
      parPct: 10,
      portfolio: 400,
      activeAccounts: 5,
      collectors: 3,
      salesAgents: 2,
      stopsClosed: 4,
      stopsAssigned: 8,
      stopsClosedPct: 50,
      confirmedSales: 900,
    },
    issues: [{ branchId: '1', branchName: 'Alpha', kind: 'no_data' }],
  };
  const html = renderToString(createElement(OrgBranchComparisonView, { data, onViewBranch: () => {} }));
  assert.match(html, /Branches with no data/);
  assert.match(html, /Collected vs expected/);
  assert.match(html, /Portfolio at risk \(PAR\)/);
  assert.match(html, /Stops closed/);
  assert.match(html, /Confirmed sales by branch/);
  assert.match(html, /Network collected/);
  assert.match(html, /Network PAR is/);
  assert.match(html, /Network stops closed is/);
  assert.match(html, /Confirmed sales totaled/);
  assert.doesNotMatch(html, /<table/);
  assert.doesNotMatch(html, /Performance Score|Top Performing|Needs Attention|Rank/);
});

test('reports page gates Branch Comparison to OM / Super Admin and uses the shared-loader endpoint', () => {
  const src = readFileSync(new URL('../../src/components/branchManager/BranchReportsPage.jsx', import.meta.url), 'utf8');
  assert.match(src, /canPickBranch \? \[\{ key: 'comparison'/);
  assert.match(src, /getReportBranchComparison/);
  assert.match(src, /preferComparison: canPickBranch/);
  assert.match(src, /!preferComparison && tab === 'comparison'/);
  const api = readFileSync(new URL('../../backend/routes/reports.js', import.meta.url), 'utf8');
  assert.match(api, /\/branch-comparison/);
  assert.match(api, /loadBranchComparison/);
  assert.match(api, /ORG_REPORT_PATHS/);
});

test('OM sidebar no longer lists Branch Performance', () => {
  const src = readFileSync(new URL('../../src/rolePages/operatingManager.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /Branch Performance/);
  assert.doesNotMatch(src, /branch-performance'/);
});
