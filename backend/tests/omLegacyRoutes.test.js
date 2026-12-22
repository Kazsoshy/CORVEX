import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'node:module';
import { getOmLegacyRedirect, getOmLegacyRedirectEntry } from '../../src/utils/omLegacyRoutes.js';
import { resolveAlertDeskView } from '../../src/api/operationalAlertsService.js';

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
const { resolveOperatingManagerPage } = await import('../../src/utils/operatingManagerRoutes.js');

const srcRoot = new URL('../../src/', import.meta.url);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(js|jsx)$/.test(name)) out.push(full);
  }
  return out;
}

test('/operating-manager/alerts redirects to the full desk, keeps the query, and opens Escalated', () => {
  assert.equal(
    getOmLegacyRedirect('/operating-manager/alerts', ''),
    '/operating-manager/operations/alerts?status=Escalated',
  );
  assert.equal(
    getOmLegacyRedirect('/operating-manager/alerts', '?status=Escalated&highlight=4'),
    '/operating-manager/operations/alerts?status=Escalated&highlight=4',
  );
  assert.equal(
    getOmLegacyRedirect('/operating-manager/alerts', '?status=Open'),
    '/operating-manager/operations/alerts?status=Open',
  );
  assert.equal(
    getOmLegacyRedirect('/operating-manager/alerts/', '?a=1'),
    '/operating-manager/operations/alerts?a=1&status=Escalated',
  );
  assert.equal(getOmLegacyRedirect('/operating-manager/operations/alerts', '?a=1'), null);
  assert.equal(getOmLegacyRedirectEntry('/operating-manager/dashboard'), null);
});

test('alert desk reads ?status=; OM and BM default to open', () => {
  assert.equal(resolveAlertDeskView('', { isOperatingManager: true }), 'open');
  assert.equal(resolveAlertDeskView('?status=escalated', { isOperatingManager: true }), 'escalated');
  assert.equal(resolveAlertDeskView('?status=Resolved', { isOperatingManager: false }), 'resolved');
  assert.equal(resolveAlertDeskView('?status=nope'), 'open');
  const desk = readFileSync(new URL('../../src/components/branchManager/BranchManagerPageBody.jsx', import.meta.url), 'utf8');
  assert.match(desk, /isOperatingManager \? <th>Branch<\/th>/);
  assert.match(desk, /View branch/);
  assert.match(desk, /Inspect →/);
  assert.match(desk, /isOperatingManager=\{isOperatingManager\}/);
});

test('the retired alerts route resolves with a title and breadcrumbs (no empty page)', () => {
  const page = resolveOperatingManagerPage('/operating-manager/alerts');
  assert.equal(page.pageType, 'legacyRedirect');
  assert.equal(page.title, 'Alerts & Exceptions');
  assert.ok(page.breadcrumbs.every((c) => c.label && c.to));
  const desk = resolveOperatingManagerPage('/operating-manager/operations/alerts');
  assert.equal(desk.pageType, 'alerts');
  assert.equal(desk.title, 'Alerts & Exceptions');
});

test('no in-app link to /operating-manager/alerts is left (only the redirect table names it)', () => {
  const offenders = [];
  const files = walk(fileURLToPath(srcRoot));
  assert.ok(files.length > 100, 'scanned src');
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    if (/['"`]\/operating-manager\/alerts['"`?]/.test(text) && !file.endsWith('omLegacyRoutes.js')) {
      offenders.push(file);
    }
  }
  assert.deepEqual(offenders, []);
});

test('OM alert notifications deep-link to the full desk', () => {
  const text = readFileSync(new URL('../../src/api/notificationService.js', import.meta.url), 'utf8');
  assert.match(text, /if \(isOm\) path = '\/operating-manager\/operations\/alerts';/);
  assert.doesNotMatch(text, /orgBase\}\/alerts/);
});

test('OM overdue notifications deep-link to delinquency monitoring', () => {
  const text = readFileSync(new URL('../../src/api/notificationService.js', import.meta.url), 'utf8');
  assert.match(text, /if \(isOm\) path = '\/operating-manager\/reports\?tab=delinquency';/);
  assert.doesNotMatch(text, /if \(isOm\) path = '\/operating-manager\/saw-results';/);
});

test('/operating-manager/performance-summary route is gone', () => {
  assert.equal(resolveOperatingManagerPage('/operating-manager/performance-summary'), null);
});

test('retired alias routes /leaflet-map and /compare are gone; their real pages still resolve', () => {
  assert.equal(resolveOperatingManagerPage('/operating-manager/leaflet-map'), null);
  assert.equal(resolveOperatingManagerPage('/operating-manager/compare'), null);
  assert.equal(resolveOperatingManagerPage('/operating-manager/leaflet').pageType, 'leafletMap');
  assert.equal(resolveOperatingManagerPage('/operating-manager/branch-performance/comparison').pageType, 'legacyRedirect');
  assert.equal(
    getOmLegacyRedirect('/operating-manager/branch-performance/comparison', ''),
    '/operating-manager/reports?tab=comparison',
  );
});

test('/operating-manager/inventory-centralization is kept (it redirects to the real Inventory Management page)', () => {
  const page = resolveOperatingManagerPage('/operating-manager/inventory-centralization');
  assert.equal(page.pageType, 'inventoryCentralizationRedirect');
});

test('the retired Administration dashboard redirects to the Operating Dashboard and keeps the query', () => {
  for (const from of ['/operating-manager/admin/dashboard', '/admin/dashboard', '/operating-manager/admin/dashboard/']) {
    assert.equal(getOmLegacyRedirect(from, ''), '/operating-manager/dashboard', from);
    assert.equal(getOmLegacyRedirect(from, '?a=1'), '/operating-manager/dashboard?a=1', from);
  }
  for (const from of ['/operating-manager/admin/dashboard', '/admin/dashboard']) {
    const page = resolveOperatingManagerPage(from);
    assert.equal(page.pageType, 'legacyRedirect', from);
    assert.equal(page.title, 'Operating Dashboard');
    assert.ok(page.breadcrumbs.every((c) => c.label && c.to));
  }
  assert.equal(resolveOperatingManagerPage('/operating-manager/dashboard').pageType, 'dashboard');
});

test('the OM sidebar and quick links no longer offer an Administration dashboard', () => {
  const sidebar = readFileSync(new URL('../../src/rolePages/operatingManager.js', import.meta.url), 'utf8');
  assert.equal(sidebar.includes('admin/dashboard'), false);
  assert.equal(sidebar.includes("label: 'Administration', to"), false);
  // The other Administration links are untouched.
  for (const to of ['/operating-manager/admin/audit-logs', '/operating-manager/operations/settings']) {
    assert.ok(sidebar.includes(to), to);
  }
});

test('admin pages have no dashboard page, and their first crumb is the Operating Dashboard', () => {
  const body = readFileSync(new URL('../../src/components/admin/AdminPageBody.jsx', import.meta.url), 'utf8');
  assert.equal(/case 'dashboard'|DashboardPage/.test(body), false);
  for (const path of [
    '/operating-manager/admin/users',
    '/operating-manager/admin/branches',
    '/operating-manager/admin/inventory',
    '/operating-manager/admin/audit-logs',
    '/operating-manager/admin/suppliers',
    '/operating-manager/admin/product-categories',
  ]) {
    const page = resolveOperatingManagerPage(path);
    assert.equal(page.module, 'admin', path);
    assert.deepEqual(page.breadcrumbs[0], { label: 'Operating Dashboard', to: '/operating-manager/dashboard' }, path);
    assert.ok(page.breadcrumbs.some((c) => c.to.startsWith('/operating-manager/admin')), `${path} keeps the admin base`);
  }
  const app = readFileSync(new URL('../../src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /path="\/admin" element=\{<Navigate to="\/operating-manager\/dashboard" replace \/>\}/);
});

test('the retired System Reports page redirects to Reports & Analytics and its code is gone', () => {
  for (const from of ['/operating-manager/admin/reports', '/admin/reports', '/operating-manager/admin/reports/']) {
    assert.equal(getOmLegacyRedirect(from, ''), '/operating-manager/reports', from);
    assert.equal(getOmLegacyRedirect(from, '?a=1'), '/operating-manager/reports?a=1', from);
  }
  for (const from of ['/operating-manager/admin/reports', '/admin/reports']) {
    const page = resolveOperatingManagerPage(from);
    assert.equal(page.pageType, 'legacyRedirect', from);
    assert.equal(page.title, 'Reports & Analytics');
    assert.ok(page.breadcrumbs.every((c) => c.label && c.to));
  }
  // The pages it pointed people to are untouched.
  assert.equal(resolveOperatingManagerPage('/operating-manager/reports').pageType, 'reports');
  assert.equal(resolveOperatingManagerPage('/operating-manager/operations/reports').pageType, 'legacyRedirect');
  const sidebar = readFileSync(new URL('../../src/rolePages/operatingManager.js', import.meta.url), 'utf8');
  assert.equal(sidebar.includes('admin/reports'), false);
  assert.equal(sidebar.includes('System Reports'), false);
  assert.ok(sidebar.includes("label: 'Reports & Analytics'"));
  const body = readFileSync(new URL('../../src/components/admin/AdminPageBody.jsx', import.meta.url), 'utf8');
  assert.equal(/case 'reports'|ReportsPage|reportRows/.test(body), false);
});

