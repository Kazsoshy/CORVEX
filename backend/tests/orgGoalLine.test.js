import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

register('./helpers/jsxLoader.mjs', import.meta.url);

const { OrgGoalLine } = await import('../../src/components/branchManager/ReportsShared.jsx');
const { OrgCollectionsView } = await import('../../src/components/branchManager/OrgCollectionsView.jsx');
const { OrgSalesView } = await import('../../src/components/branchManager/OrgSalesView.jsx');

const strip = (s) => s.replaceAll('<!-- -->', '');
const line = (goal, noun = 'cash') => strip(renderToString(createElement(OrgGoalLine, { goal, noun })));

test('outside week and month views the line says targets do not apply, with no figures', () => {
  const html = line({ applicable: false, note: 'Targets apply to week and month views' });
  assert.match(html, /Targets apply to week and month views/);
  assert.doesNotMatch(html, /₱|%/);
});

test('the sum is labeled as a sum, with how many branches have a goal, and says it is read-only', () => {
  const html = line({
    applicable: true, bucket: 'month', label: 'monthly', amount: 4000, actual: 500, progressPct: 12.5,
    branchesWithGoal: 2, branchesTotal: 3, fallbackBranches: 0,
  });
  assert.match(html, /Sum of branch monthly cash goals: ₱4,000\.00 \(2 of 3 branches have a goal\)/);
  assert.match(html, /₱500\.00 collected by those branches · 12\.5%/);
  assert.match(html, /Read-only; goals are set by each Branch Manager/);
  assert.doesNotMatch(html, /<button/); // no edit control
});

test('sales wording, and a monthly-only branch is reported as not counted in a weekly sum', () => {
  const html = line({
    applicable: true, bucket: 'week', label: 'weekly', amount: 700, actual: 100, progressPct: 14.3,
    branchesWithGoal: 1, branchesTotal: 4, fallbackBranches: 2,
  }, 'sales');
  assert.match(html, /Sum of branch weekly sales goals/);
  assert.match(html, /sold by those branches/);
  assert.match(html, /2 with only a monthly goal not counted/);
});

test('no goal anywhere reads as not set, never as 0%', () => {
  const html = line({ applicable: true, bucket: 'month', label: 'monthly', amount: null, actual: 0, progressPct: null, branchesWithGoal: 0, branchesTotal: 3, fallbackBranches: 0 });
  assert.match(html, /No branch cash goal is set for any branch in this period/);
  assert.doesNotMatch(html, /0%/);
  assert.equal(line(undefined), '');
});

const byBranchBase = { rows: [], totals: {} };
const goal = { applicable: true, bucket: 'month', label: 'monthly', amount: 4000, actual: 500, progressPct: 12.5, branchesWithGoal: 2, branchesTotal: 3, fallbackBranches: 0 };

test('the All branches Collections and Sales views show the sum and never offer "Set branch goal"', () => {
  const col = strip(renderToString(createElement(OrgCollectionsView, {
    data: { summary: {}, series: [], byBranch: { ...byBranchBase, goal } }, onViewBranch: () => {},
  })));
  const sal = strip(renderToString(createElement(OrgSalesView, {
    data: { summary: {}, series: [], cashVsCredit: [], byBranch: { ...byBranchBase, goal } }, onViewBranch: () => {},
  })));
  assert.match(col, /Sum of branch monthly cash goals/);
  assert.match(sal, /Sum of branch monthly sales goals/);
  for (const html of [col, sal]) assert.doesNotMatch(html, /Set branch goal/);
});

test('single-branch OM view: the goal is read-only and the Set branch goal modal is not rendered for the OM', () => {
  const src = readFileSync(new URL('../../src/components/branchManager/BranchReportsPage.jsx', import.meta.url), 'utf8');
  // Collections + Sales KPI: the "Set branch goal" control renders only when the viewer is not OM / Super Admin
  for (const f of ['BranchCollectionReportView.jsx', 'BranchSalesReportView.jsx']) {
    const v = readFileSync(new URL(`../../src/components/branchManager/${f}`, import.meta.url), 'utf8');
    assert.equal((v.match(/\{!canPickBranch && onSetGoal \? \(/g) || []).length, 2, f);
  }
  assert.match(src, /readOnly \? ' · set by the Branch Manager'/);
  assert.match(src, /Targets apply to week and month views/);
  assert.match(src, /\{canPickBranch \? null : \(\s*<SetBranchGoalModal/);
});

test('the PUT goals route is guarded by the Branch Manager-only role set', () => {
  const src = readFileSync(new URL('../routes/branchManager.js', import.meta.url), 'utf8');
  assert.match(src, /router\.put\('\/staff-performance\/targets', requireAuth, requireRole\(ROLE_SETS\.branchGoalWrite\)/);
});
