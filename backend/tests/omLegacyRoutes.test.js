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

test('alert desk reads ?status=; the OM defaults to escalated and the BM stays on open', () => {
  assert.equal(resolveAlertDeskView('', { isOperatingManager: true }), 'escalated');
  assert.equal(resolveAlertDeskView('?status=open', { isOperatingManager: true }), 'open');
  assert.equal(resolveAlertDeskView('?status=Resolved', { isOperatingManager: false }), 'resolved');
  assert.equal(resolveAlertDeskView('?status=nope'), 'open');
  const desk = readFileSync(new URL('../../src/components/branchManager/BranchManagerPageBody.jsx', import.meta.url), 'utf8');
  assert.match(desk, /isOperatingManager \? <th>Branch<\/th>/);
  assert.match(desk, /label: 'View branch'/);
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

test('/operating-manager/performance-summary route is gone', () => {
  assert.equal(resolveOperatingManagerPage('/operating-manager/performance-summary'), null);
});

test('retired alias routes /leaflet-map and /compare are gone; their real pages still resolve', () => {
  assert.equal(resolveOperatingManagerPage('/operating-manager/leaflet-map'), null);
  assert.equal(resolveOperatingManagerPage('/operating-manager/compare'), null);
  assert.equal(resolveOperatingManagerPage('/operating-manager/leaflet').pageType, 'leafletMap');
  assert.equal(resolveOperatingManagerPage('/operating-manager/branch-performance/comparison').pageType, 'branchComparison');
});

test('/operating-manager/inventory-centralization is kept (it redirects to the real Inventory Management page)', () => {
  const page = resolveOperatingManagerPage('/operating-manager/inventory-centralization');
  assert.equal(page.pageType, 'inventoryCentralizationRedirect');
});
