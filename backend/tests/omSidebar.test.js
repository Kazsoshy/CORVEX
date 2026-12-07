import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { operatingManagerRole } from '../../src/rolePages/operatingManager.js';

// src/ route files use extensionless relative imports (Vite style); teach Node to resolve them.
register(
  `data:text/javascript,${encodeURIComponent(`
    export async function resolve(specifier, context, next) {
      try { return await next(specifier, context); } catch (error) {
        if (specifier.startsWith('.')) {
          for (const suffix of ['.js', '.jsx', '/index.js']) {
            try { return await next(specifier + suffix, context); } catch { /* try next */ }
          }
        }
        throw error;
      }
    }
  `)}`,
  import.meta.url,
);
const { resolveOperatingManagerPage, isOperatingManagerNavActive } = await import('../../src/utils/operatingManagerRoutes.js');

const sections = operatingManagerRole.navSections;
const links = sections.flatMap((section) => section.items);
const pathOf = (to) => to.split('?')[0];

const EXPECTED_GROUPS = {
  Dashboard: ['Dashboard'],
  'Customers & Credit': ['Customer Records', 'Payments & Ledger', 'Credit Investigations'],
  Organization: ['Branch Management', 'Territories', 'User Management'],
  Oversight: ['Approval Center', 'Alerts & Exceptions'],
  'Performance & Analytics': ['Branch Performance', 'Staff Performance', 'Field Operations', 'SAW Results', 'Map', 'Reports & Analytics', 'Operations Reports'],
  Inventory: ['Inventory Management', 'Suppliers', 'Product Categories'],
  Administration: ['Administration', 'System Reports', 'Audit Logs', 'System Configuration'],
};

test('OM sidebar has the confirmed groups and 23 links', () => {
  assert.deepEqual(
    Object.fromEntries(sections.map((s) => [s.title, s.items.map((i) => i.label)])),
    EXPECTED_GROUPS,
  );
  assert.equal(links.length, 23);
});

test('branch detail breadcrumb uses no mock branch name', () => {
  const page = resolveOperatingManagerPage('/operating-manager/branch-performance/branch/4');
  assert.equal(page.breadcrumbs.at(-1).label, 'Branch Detail');
  const routes = readFileSync(new URL('../../src/utils/operatingManagerRoutes.js', import.meta.url), 'utf8');
  assert.doesNotMatch(routes, /operatingManagerMockData/);
});

test('no duplicate labels or targets in the OM sidebar', () => {
  assert.equal(new Set(links.map((l) => l.label)).size, links.length);
  assert.equal(new Set(links.map((l) => pathOf(l.to))).size, links.length);
});

test('every OM sidebar link resolves to a route with a title and breadcrumbs', () => {
  for (const link of links) {
    const page = resolveOperatingManagerPage(pathOf(link.to));
    assert.ok(page, `${link.label} (${link.to}) has no route`);
    assert.ok(page.title && page.title.trim(), `${link.label} title`);
    assert.ok(page.breadcrumbs.length >= 1, `${link.label} breadcrumbs`);
    assert.notEqual(page.pageType, 'ledgerRedirect', `${link.label} should not point at a redirect`);
  }
});

test('three ledger links are replaced by one; removed links are gone from the sidebar only', () => {
  const labels = links.map((l) => l.label);
  for (const gone of ['Sales History', 'Digital Receipts', 'Payment History', 'Field Activity Reports']) {
    assert.ok(!labels.includes(gone), `${gone} should not be in the sidebar`);
  }
  assert.equal(labels.filter((l) => l === 'Payments & Ledger').length, 1);
  assert.equal(links.find((l) => l.label === 'Payments & Ledger').to, '/operating-manager/ledger');
  assert.equal(links.find((l) => l.label === 'Field Operations').to, '/operating-manager/operations/field-operations');
  assert.equal(
    isOperatingManagerNavActive('/operating-manager/operations/field-operations/collectors/4', '/operating-manager/operations/field-operations'),
    true,
  );
  assert.equal(
    isOperatingManagerNavActive('/operating-manager/operations/field-activity-reports', '/operating-manager/operations/field-operations'),
    false,
  );
});

test('routes that left the sidebar are still reachable for the OM (hide only, never block)', () => {
  for (const path of [
    '/operating-manager/operations/field-operations',
    '/operating-manager/operations/field-operations/collectors',
    '/operating-manager/operations/field-activity-reports',
    '/operating-manager/operations/field-activity-reports/12',
    '/operating-manager/operations/staff-performance',
    '/operating-manager/operations/staff-performance/collector/5',
    '/operating-manager/operations/payment-history/7',
    '/operating-manager/sales-history/INV-1',
    '/operating-manager/digital-receipts',
    '/operating-manager/sales-history',
    '/operating-manager/operations/payment-history',
    '/operating-manager/alerts',
    '/operating-manager/notifications',
    '/operating-manager/profile',
  ]) {
    const page = resolveOperatingManagerPage(path);
    assert.ok(page, `${path} should still resolve`);
    assert.ok(page.title && page.title.trim(), `${path} title`);
    assert.ok(page.breadcrumbs.length >= 1, `${path} breadcrumbs`);
  }
});

test('each sidebar link highlights itself, and the ledger link highlights on every ledger path', () => {
  for (const link of links) {
    assert.equal(isOperatingManagerNavActive(link.to, link.to), true, `${link.label} active on own path`);
  }
  for (const path of [
    '/operating-manager/ledger?tab=sales',
    '/operating-manager/operations/payment-history/7?status=Paid',
    '/operating-manager/sales-history/INV-1',
  ]) {
    const active = links.filter((l) => isOperatingManagerNavActive(path, l.to)).map((l) => l.label);
    assert.deepEqual(active, ['Payments & Ledger'], path);
  }
});

test('Operations Reports stays highlighted on its sub-reports; Map does not match the retired /leaflet-map', () => {
  const opsReports = '/operating-manager/operations/reports';
  assert.equal(isOperatingManagerNavActive('/operating-manager/operations/reports/collection?period=week', opsReports), true);
  assert.equal(isOperatingManagerNavActive('/operating-manager/reports/sales', opsReports), false);
  assert.equal(isOperatingManagerNavActive('/operating-manager/leaflet/territory', '/operating-manager/leaflet'), true);
  assert.equal(isOperatingManagerNavActive('/operating-manager/leaflet-map', '/operating-manager/leaflet'), false);
});

test('quick links (navPages) mirror the sidebar, plus Notifications and Profile', () => {
  const quick = operatingManagerRole.navPages.map((l) => pathOf(l.to));
  for (const link of links) {
    const expected = link.label === 'Map' ? '/operating-manager/leaflet' : pathOf(link.to);
    assert.ok(quick.includes(expected), `${link.label} missing from navPages`);
  }
  assert.equal(quick.length, links.length + 2);
  assert.ok(quick.includes('/operating-manager/notifications'));
  assert.ok(quick.includes('/operating-manager/profile'));
});

test('active group opens by default for the OM only; shared sidebar code otherwise unchanged', () => {
  const app = readFileSync(new URL('../../src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /isOperatingManager && section\.items\.some\(\(link\) => isNavItemActive\(link\.to\)\)/);
  // Other roles keep the uncontrolled default (open undefined) outside the collapsed sidebar.
  assert.match(app, /\? true\s*:\s*undefined/);
});
