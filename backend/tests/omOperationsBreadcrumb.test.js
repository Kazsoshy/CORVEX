import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/jsxLoader.mjs', import.meta.url);

const { resolveOperatingManagerPage } = await import('../../src/utils/operatingManagerRoutes.js');
const { resolveBranchManagerPage } = await import('../../src/utils/branchManagerRoutes.js');

const OM_OPERATIONS_PATHS = [
  '/operating-manager/operations/reports/collection',
  '/operating-manager/operations/reports/sales',
  '/operating-manager/operations/staff-performance',
  '/operating-manager/operations/alerts',
  '/operating-manager/operations/field-activity-reports',
  '/operating-manager/operations/customers',
];

test('OM operations breadcrumbs start at the Operating Dashboard, never the BM dashboard', () => {
  for (const pathname of OM_OPERATIONS_PATHS) {
    const page = resolveOperatingManagerPage(pathname);
    assert.ok(page, pathname);
    assert.equal(page.module, 'operations', pathname);
    assert.deepEqual(
      page.breadcrumbs[0],
      { label: 'Operating Dashboard', to: '/operating-manager/dashboard' },
      pathname,
    );
    assert.ok(
      page.breadcrumbs.every((crumb) => crumb.to !== '/operating-manager/operations/dashboard'),
      `${pathname} must not link to the BM dashboard (403 for a branch-less OM)`,
    );
  }
});

test('the Branch Manager breadcrumbs are unchanged', () => {
  const page = resolveBranchManagerPage('/branch-manager/reports/collection');
  assert.deepEqual(page.breadcrumbs[0], { label: 'Dashboard', to: '/branch-manager/dashboard' });
});
