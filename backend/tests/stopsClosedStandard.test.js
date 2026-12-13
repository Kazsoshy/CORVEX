/**
 * One "Stops closed" everywhere: percentage headline, "9 of 16 stops closed" subtitle, Staff Performance definition.
 *  - pure: display helper, per-branch / org helpers, delinquency sort
 *  - source: BM dashboard, OM dashboard, Branch Performance and branch detail all show "Stops closed"
 *  - database (rolled back): /reports/operating-manager equals Staff Performance per branch; BM export audit
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { connectOrNull, fixtureKit, startReportsServer } from './helpers/reportsHarness.js';
import { sortDelinquencyAccounts, stopsClosedFields, sumStopsClosed } from '../lib/reportByBranch.js';
import { loadStaffPerformance } from '../lib/staffPerformance.js';

register('./helpers/jsxLoader.mjs', import.meta.url);
const { stopsClosedDisplay } = await import('../../src/utils/stopsClosed.js');

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const OM = { id: 2, roleSlug: 'operating_manager', branchId: null };

describe('stopsClosedDisplay', () => {
  it('percentage is the headline and the count is the subtitle', () => {
    assert.deepEqual(stopsClosedDisplay({ stopsClosed: 9, stopsAssigned: 16 }), { value: '56%', sub: '9 of 16 stops closed', pct: 56 });
    assert.equal(stopsClosedDisplay({ stopsClosed: 9, stopsAssigned: 16, stopsClosedPct: 56 }).value, '56%');
  });

  it('no assigned stops is "—", never 0%', () => {
    assert.deepEqual(stopsClosedDisplay({ stopsClosed: 0, stopsAssigned: 0 }), { value: '—', sub: 'No stops in this period', pct: null });
    assert.equal(stopsClosedDisplay(null).value, '—');
    assert.equal(stopsClosedDisplay({ stopsClosed: 0, stopsAssigned: 4 }).value, '0%');
  });
});

describe('stops closed helpers', () => {
  const map = new Map([[1, { assigned: 16, closed: 9 }], [2, { assigned: 4, closed: 4 }]]);
  it('per branch and org total use closed ÷ assigned', () => {
    assert.deepEqual(stopsClosedFields(map.get(1)), { stopsClosed: 9, stopsAssigned: 16, stopsClosedPct: 56 });
    assert.deepEqual(stopsClosedFields(undefined), { stopsClosed: 0, stopsAssigned: 0, stopsClosedPct: null });
    assert.deepEqual(sumStopsClosed(map), { stopsClosed: 13, stopsAssigned: 20, stopsClosedPct: 65 });
    assert.deepEqual(sumStopsClosed(map, 2), { stopsClosed: 4, stopsAssigned: 4, stopsClosedPct: 100 });
    assert.equal(sumStopsClosed(map, 99).stopsClosedPct, null);
  });
});

describe('sortDelinquencyAccounts', () => {
  const accounts = [
    { customerId: '1', customerName: 'Beta', branchName: 'B', collectorName: 'X', territory: 'T2', outstanding: 50, daysOverdue: 5, lastPaymentDate: null },
    { customerId: '2', customerName: 'Alpha', branchName: 'A', collectorName: 'Y', territory: 'T1', outstanding: 500, daysOverdue: 40, lastPaymentDate: '2026-01-02' },
    { customerId: '3', customerName: 'Gamma', branchName: 'A', collectorName: 'Z', territory: 'T3', outstanding: 500, daysOverdue: 20, lastPaymentDate: '2026-02-02' },
  ];
  const names = (key, dir) => sortDelinquencyAccounts(accounts, key, dir).map((a) => a.customerName);

  it('sorts every column in both directions, ties by customer name', () => {
    assert.deepEqual(names('name', 'asc'), ['Alpha', 'Beta', 'Gamma']);
    assert.deepEqual(names('outstanding', 'desc'), ['Alpha', 'Gamma', 'Beta']);
    assert.deepEqual(names('days', 'asc'), ['Beta', 'Gamma', 'Alpha']);
    assert.deepEqual(names('branch', 'asc'), ['Alpha', 'Gamma', 'Beta']);
    assert.deepEqual(names('last_payment', 'desc'), ['Gamma', 'Alpha', 'Beta']);
  });

  it('does not change the input and ignores unknown columns', () => {
    const before = accounts.map((a) => a.customerId).join();
    sortDelinquencyAccounts(accounts, 'name', 'asc');
    assert.equal(accounts.map((a) => a.customerId).join(), before);
    assert.equal(sortDelinquencyAccounts(accounts, 'nope', 'asc'), accounts);
  });
});

describe('screens use the one Stops closed display', () => {
  it('BM dashboard card is "Stops closed" with the count as subtitle', () => {
    const src = read('src/components/branchManager/BranchManagerDashboardPage.jsx');
    assert.ok(src.includes('label="Stops closed"'));
    assert.ok(src.includes('value={stops.value}') && src.includes('meta={stops.sub}'));
    assert.ok(!src.includes('Field execution'));
  });

  it('OM dashboard and branch detail say "Stops closed", not Compliance', () => {
    const src = read('src/components/operatingManager/OperatingManagerPageBody.jsx');
    const live = src.slice(src.indexOf('function BranchDetailPage'));
    // the dead legacy DashboardPage (not routed) is the only place the old label remains
    const routed = live.replace(/function LiveHistoricalTrendsPage[\s\S]*/, '');
    assert.ok(!/Route Compliance/.test(routed), 'Route Compliance label on a routed page');
    assert.ok(!/<th>Compliance<\/th>/.test(routed), 'Compliance column on a routed page');
    assert.ok(!/metric: 'Compliance'/.test(routed));
    assert.ok((routed.match(/Stops closed/g) || []).length >= 1);
    const comparison = read('src/components/branchManager/OrgBranchComparisonView.jsx');
    assert.ok(comparison.includes('Stops closed'));
    assert.ok(!/Route Compliance|Avg Compliance/.test(comparison));
  });

  it('the Overdue accounts list is sortable by header and shared by BM and OM', () => {
    const view = read('src/components/branchManager/OrgDelinquencyView.jsx');
    assert.ok(view.includes("onSort?.('last_payment')") && view.includes('onSort?.(key)'));
    const page = read('src/components/branchManager/BranchReportsPage.jsx');
    // One shared orgAccountsCard definition, rendered in OM all-branches and branch delinquency views
    assert.ok((page.match(/\{orgAccountsCard\}|: orgAccountsCard|orgAccountsCard :/g) || []).length >= 2);
    assert.ok(page.includes('showBranchColumn={canPickBranch}'));
  });

  it('overdue accounts show each row\'s own branch (All branches) and the sorted column in aria-sort', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { OrgDelinquencyAccounts } = await import('../../src/components/branchManager/OrgDelinquencyView.jsx');
    const html = renderToStaticMarkup(createElement(OrgDelinquencyAccounts, {
      accounts: [
        { customerId: '1', customerName: 'A One', branchName: 'Alpha', collectorName: 'C', territory: 'T', outstanding: 5, daysOverdue: 3, bucket: '1-30', lastPaymentDate: null },
        { customerId: '2', customerName: 'B Two', branchName: 'Beta', collectorName: 'C', territory: 'T', outstanding: 9, daysOverdue: 2, bucket: '1-30', lastPaymentDate: null },
      ],
      sort: { key: 'outstanding', dir: 'asc' },
      onSort: () => {},
    }));
    assert.ok(html.includes('<td>Alpha</td>') && html.includes('<td>Beta</td>'));
    assert.match(html, /aria-sort="ascending"[\s\S]*?<button[^>]*>Outstanding/);
  });

  it('every export (BM too) is audited before the file is produced', () => {
    const page = read('src/components/branchManager/BranchReportsPage.jsx');
    assert.equal((page.match(/await logReportExport\(/g) || []).length, 2);
    assert.ok(!/if \(canPickBranch\) \{\s*\/\/ OM \/ Super Admin: the file header names the branches, the tab and the date range, and every export/.test(page));
  });
});

const conn = await connectOrNull();

describe('stops closed over real routes', { skip: conn ? false : 'database unavailable' }, () => {
  let harness;
  const ids = {};
  const RANGE = 'preset=custom&start_date=2020-03-01&end_date=2020-03-31&compare_to_previous=true';

  before(async () => {
    await conn.client.query('BEGIN');
    harness = await startReportsServer(conn.client);
    const kit = fixtureKit(conn.client, `sc${Date.now()}`);
    ids.a = await kit.branch('A');
    ids.b = await kit.branch('B');
    const collector = await kit.user('collector', ids.a, 'collA');
    const customer = await kit.customer(ids.a, 'custA');
    const visit = (status, outcome, date) => kit.q(
      `INSERT INTO field_visits (user_id, customer_id, visit_type, scheduled_date, status, visit_outcome)
       VALUES ($1, $2, 'Collection', $3, $4, $5)`,
      [collector, customer, date, status, outcome],
    );
    await visit('Completed', 'Payment Collected', '2020-03-05');
    await visit('Completed', 'Payment Collected', '2020-03-06');
    await visit('Pending', null, '2020-03-07');
    await visit('Pending', null, '2020-03-08');
    ids.collector = collector;
  });

  after(async () => {
    if (harness) await harness.close();
    await conn.client.query('ROLLBACK').catch(() => {});
    conn.client.release();
    await conn.pool.end();
  });

  it('OM analytics: branch rows carry closed / assigned / percent, equal to Staff Performance', async () => {
    const { status, body } = await harness.call(OM, `operating-manager?${RANGE}`);
    assert.equal(status, 200);
    const row = body.data.branchSummary.find((r) => r.branchId === ids.a);
    const pool = { query: (...a) => conn.client.query(...a) };
    const staff = await loadStaffPerformance(pool, { branchScoped: true, bid: ids.a, from: '2020-03-01', to: '2020-03-31', preset: 'custom' });
    const closed = staff.collectors.reduce((s, c) => s + c.productiveVisits + c.workedNoCash, 0);
    const assigned = staff.collectors.reduce((s, c) => s + c.visitsAssigned, 0);
    assert.equal(row.stopsAssigned, assigned);
    assert.equal(row.stopsClosed, closed);
    assert.equal(row.stopsClosedPct, assigned > 0 ? Math.round((closed / assigned) * 100) : null);
    assert.ok(assigned >= 4, 'fixture stops are counted');
  });

  it('a branch without stops has no percentage, never 0%', async () => {
    const { body } = await harness.call(OM, `operating-manager?${RANGE}`);
    const row = body.data.branchSummary.find((r) => r.branchId === ids.b);
    assert.equal(row.stopsAssigned, 0);
    assert.equal(row.stopsClosedPct, null);
  });

  it('the organization summary is the sum of the branches; one branch gives that branch', async () => {
    const all = await harness.call(OM, `operating-manager?${RANGE}`);
    const s = all.body.data.summary;
    const sum = (k) => all.body.data.branchSummary.reduce((t, r) => t + r[k], 0);
    assert.ok(s.stopsAssigned >= sum('stopsAssigned'));
    const one = await harness.call(OM, `operating-manager?${RANGE}&branch_id=${ids.a}`);
    const row = all.body.data.branchSummary.find((r) => r.branchId === ids.a);
    assert.equal(one.body.data.summary.stopsClosed, row.stopsClosed);
    assert.equal(one.body.data.summary.stopsAssigned, row.stopsAssigned);
    assert.equal(one.body.data.summary.stopsClosedPct, row.stopsClosedPct);
  });

  it('delinquency sort is validated and applied on the server', async () => {
    const bad = await harness.call(OM, 'delinquency?preset=this_month&sort=nope');
    assert.equal(bad.status, 400);
    const badDir = await harness.call(OM, 'delinquency?preset=this_month&sort=name&dir=sideways');
    assert.equal(badDir.status, 400);
    const asc = await harness.call(OM, 'delinquency?preset=this_month&sort=name&dir=asc');
    const desc = await harness.call(OM, 'delinquency?preset=this_month&sort=name&dir=desc');
    assert.equal(asc.status, 200);
    const a = asc.body.data.accounts.map((r) => r.customerName);
    const d = desc.body.data.accounts.map((r) => r.customerName);
    assert.deepEqual(a, [...d].reverse());
    for (const acc of asc.body.data.accounts) assert.ok(typeof acc.branchName === 'string' && acc.branchName.length > 0);
  });

  it('BM export audit: pinned to the manager\'s own branch, ignores another branch id, records filters', async () => {
    const bm = { id: 3, roleSlug: 'branch_manager', branchId: ids.a, firstName: 'B', lastName: 'M' };
    const res = await harness.call(bm, 'export-audit', {
      method: 'POST',
      body: JSON.stringify({
        tab: 'sales', format: 'excel', preset: 'custom', from: '2020-03-01', to: '2020-03-31',
        branch_id: String(ids.b), rows: 3, detail: 'Sales invoices', filters: 'Status Confirmed; Search abc<script>',
      }),
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const log = (await conn.client.query(
      `SELECT description, branch_id FROM audit_logs
       WHERE module = 'Reports & Analytics' AND description LIKE '%Status Confirmed%' LIMIT 1`,
    )).rows[0];
    assert.ok(log, 'an audit row was written');
    assert.equal(Number(log.branch_id), ids.a, 'branch comes from the role, not the request');
    assert.match(log.description, /Filters: Status Confirmed; Search abcscript\./);
    assert.match(log.description, /Rows: 3\./);
  });
});
