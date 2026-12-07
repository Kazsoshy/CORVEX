/**
 * Step 7: Reports & Analytics is one OM page at /operating-manager/reports (tab only in ?tab=).
 * Every older report URL redirects there with its query kept; the sidebar has one link for it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register('./helpers/jsxLoader.mjs', import.meta.url);

const { resolveOperatingManagerPage, isOperatingManagerNavActive } = await import('../../src/utils/operatingManagerRoutes.js');
const { getOmLegacyRedirect } = await import('../../src/utils/omLegacyRoutes.js');
const { operatingManagerRole } = await import('../../src/rolePages/operatingManager.js');

const CANON = '/operating-manager/reports';
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('the canonical page is titled and crumbed "Reports & Analytics"', () => {
  const page = resolveOperatingManagerPage(CANON);
  assert.equal(page.pageType, 'reports');
  assert.equal(page.title, 'Reports & Analytics');
  assert.deepEqual(page.breadcrumbs, [
    { label: 'Operating Dashboard', to: '/operating-manager/dashboard' },
    { label: 'Reports & Analytics', to: CANON },
  ]);
});

test('every older report path redirects to the one page, tab added only when missing, query kept', () => {
  const cases = [
    ['/operating-manager/operations/reports', ''],
    ['/operating-manager/operations/reports/collection', 'collection'],
    ['/operating-manager/operations/reports/collections', 'collection'],
    ['/operating-manager/operations/reports/sales', 'sales'],
    ['/operating-manager/operations/reports/inventory', 'inventory'],
    ['/operating-manager/operations/reports/delinquency', 'delinquency'],
    ['/operating-manager/operations/reports/invoices', 'sales'],
    ['/operating-manager/reports/collections', 'collection'],
    ['/operating-manager/reports/sales', 'sales'],
    ['/operating-manager/reports/inventory', 'inventory'],
    ['/operating-manager/reports/delinquency', 'delinquency'],
    ['/operating-manager/reports/executive-summary', ''],
    ['/operating-manager/reports/sales/', 'sales'], // trailing slash
  ];
  for (const [from, tab] of cases) {
    const bare = new URL(getOmLegacyRedirect(from, ''), 'http://x');
    assert.equal(bare.pathname, CANON, from);
    assert.equal(bare.searchParams.get('tab') || '', tab, from);

    const kept = new URL(getOmLegacyRedirect(from, '?preset=last_month&from=2026-11-01&to=2026-11-30&branch=2'), 'http://x');
    assert.equal(kept.pathname, CANON, from);
    for (const [k, v] of [['preset', 'last_month'], ['from', '2026-11-01'], ['to', '2026-11-30'], ['branch', '2']]) {
      assert.equal(kept.searchParams.get(k), v, `${from} keeps ${k}`);
    }
    assert.equal(kept.searchParams.get('tab') || '', tab, from);

    // an explicit ?tab= on the old URL always wins over the path
    const explicit = new URL(getOmLegacyRedirect(from, '?tab=inventory'), 'http://x');
    assert.equal(explicit.searchParams.get('tab'), 'inventory', from);

    const page = resolveOperatingManagerPage(from);
    assert.equal(page.pageType, 'legacyRedirect', from);
    assert.equal(page.title, 'Reports & Analytics', from);
  }
});

test('the sidebar has one "Reports & Analytics" link, under Performance & Analytics, and no "Operations Reports"', () => {
  const links = operatingManagerRole.navSections.flatMap((s) => s.items.map((i) => ({ ...i, section: s.title })));
  const reports = links.filter((l) => /report/i.test(l.label));
  assert.deepEqual(reports.map((l) => [l.label, l.to, l.section]), [['Reports & Analytics', CANON, 'Performance & Analytics']]);
  assert.ok(!operatingManagerRole.navPages.some((l) => l.label === 'Operations Reports'));
  assert.equal(operatingManagerRole.navPages.filter((l) => l.to === CANON).length, 1);
  assert.ok(!links.some((l) => l.to.startsWith('/operating-manager/operations/reports')));
});

test('the sidebar highlights Reports & Analytics on every report route and nothing else does', () => {
  const links = operatingManagerRole.navSections.flatMap((s) => s.items);
  for (const path of [
    CANON,
    `${CANON}?tab=sales&preset=this_month&branch=2`,
    `${CANON}?tab=delinquency`,
    '/operating-manager/operations/reports/collection?tab=collection',
    '/operating-manager/reports/executive-summary',
  ]) {
    const active = links.filter((l) => isOperatingManagerNavActive(path, l.to)).map((l) => l.label);
    assert.deepEqual(active, ['Reports & Analytics'], path);
  }
  assert.equal(isOperatingManagerNavActive('/operating-manager/dashboard', CANON), false);
  assert.equal(isOperatingManagerNavActive('/operating-manager/operations/staff-performance', CANON), false);
});

test('the OM page renders the shared Reports page with reportsBase; the old Live page is not routed any more', () => {
  const body = read('src/components/operatingManager/OperatingManagerPageBody.jsx');
  const caseBlock = body.slice(body.indexOf("case 'reports':"), body.indexOf("case 'legacyRedirect':"));
  assert.match(caseBlock, /<BranchReportsPage/);
  assert.match(caseBlock, /reportsBase="\/operating-manager\/reports"/);
  assert.doesNotMatch(caseBlock, /LiveReportsPage/);
  for (const gone of ['reportCollections', 'reportSales', 'reportInventory', 'reportDelinquency', 'reportExecutive']) {
    assert.ok(!body.includes(`case '${gone}'`), gone);
    assert.ok(!read('src/utils/operatingManagerRoutes.js').includes(`pageType: '${gone}'`), `${gone} route`);
  }
});

test('with a reportsBase the tab lives only in ?tab=; without one the Branch Manager paths are unchanged', () => {
  const src = read('src/components/branchManager/BranchReportsPage.jsx');
  assert.match(src, /if \(reportsBase\) return reportsBase;/);
  assert.match(src, /reportsPathForTab\(opsBase, nextTab, reportsBase\)/);
  // BM branch of the helper is as before
  assert.match(src, /if \(tab === 'sales'\) return `\$\{opsBase\}\/reports\/sales`;/);
  assert.match(src, /return `\$\{opsBase\}\/reports\/collection`;/);
  // Back / Forward on the one path re-reads the URL
  assert.match(src, /const searchKey = reportsBase \? urlSearch : '';/);
  assert.match(src, /\[pageType, opsBase, searchKey\]/);
});

test('Branch Manager report routes are untouched', () => {
  const bm = read('src/utils/branchManagerRoutes.js');
  for (const type of ['reports', 'reportCollection', 'reportSales', 'reportInventory', 'reportDelinquency', 'reportInvoices']) {
    assert.ok(bm.includes(`pageType: '${type}'`), type);
  }
});

test('the old Live reports page is deleted, its endpoint stays', () => {
  const body = read('src/components/operatingManager/OperatingManagerPageBody.jsx');
  assert.ok(!body.includes('LiveReportsPage'));
  assert.ok(!body.includes('formatBranchCollectionGrowth'));
  assert.ok(read('backend/routes/reports.js').includes("router.get('/operating-manager'"));
});
