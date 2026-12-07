import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

register('./helpers/jsxLoader.mjs', import.meta.url);

const { ReportBranchSelect, canPickReportBranch } = await import(
  '../../src/components/branchManager/ReportBranchSelect.jsx'
);

const om = { role: { slug: 'operating_manager' }, branch: null };
const sa = { role: { slug: 'super_admin' }, branch: null };
const bm = { role: { slug: 'branch_manager' }, branch: { id: 1, name: 'Davao City Branch' } };
const options = [{ id: '1', name: 'Davao City Branch' }, { id: '2', name: 'General Santos Branch' }];

const render = (user, value = '') => renderToString(createElement(ReportBranchSelect, {
  currentUser: user, value, options, disabled: false, onChange: () => {},
}));

test('OM and Super Admin get a Branch selector that defaults to All branches', () => {
  for (const user of [om, sa]) {
    assert.equal(canPickReportBranch(user), true);
    const html = render(user);
    assert.match(html, />Branch:</);
    assert.match(html, /report-branch-select__trigger/);
    assert.match(html, /aria-haspopup="listbox"/);
    assert.match(html, /report-branch-select__value">All branches</);
    assert.match(html, /report-branch-select__chevron/);
  }
});

test('the selector reflects a chosen branch', () => {
  assert.match(render(om, '2'), /report-branch-select__value">General Santos Branch</);
});

test('a branch manager never sees the selector', () => {
  assert.equal(canPickReportBranch(bm), false);
  assert.equal(render(bm), '');
  assert.equal(render(null), '');
  assert.equal(render({ role: { slug: 'inventory_staff' } }), '');
});

test('the reports page only sends or writes a branch for OM / Super Admin', () => {
  const src = readFileSync(new URL('../../src/components/branchManager/BranchReportsPage.jsx', import.meta.url), 'utf8');
  // every place that adds branch_id or ?branch= is guarded by canPickBranch
  assert.match(src, /canPickBranch && branchId \? \{ branch_id: branchId \}/);
  assert.match(src, /if \(canPickBranch && nextBranch\) params\.set\('branch', nextBranch\)/);
  assert.equal((src.match(/canPickBranch && branchId\) (params|paramsBase)\.branch_id = branchId/g) || []).length, 2);
  assert.match(src, /const urlBranch = canPickBranch \? q\.branch : ''/);
});

test('branch options use branch_name from /branches (not a bare name field)', () => {
  const reports = readFileSync(new URL('../../src/components/branchManager/BranchReportsPage.jsx', import.meta.url), 'utf8');
  const staff = readFileSync(new URL('../../src/components/operatingManager/OmStaffPerformancePage.jsx', import.meta.url), 'utf8');
  for (const src of [reports, staff]) {
    assert.match(src, /branch_name \|\| b\.name/);
    assert.match(src, /branch_id \?\? b\.id/);
  }
});
