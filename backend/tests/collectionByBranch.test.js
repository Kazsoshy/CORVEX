/**
 * OM "All branches" Collections: one row per branch + Unassigned.
 *  - fixtures (rolled back): rows sum to the org total, a no-data branch has no data, an inactive
 *    branch with history appears, the branch parameter removes the table
 *  - parity (read only): a branch row equals what that branch's manager sees (BM Collections report
 *    and Staff Performance)
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { connectOrNull, fixtureKit, startReportsServer } from './helpers/reportsHarness.js';
import { loadCollectionByBranch } from '../lib/reportByBranch.js';
import { loadCollectionReport } from '../lib/branchReports.js';
import { loadStaffPerformance } from '../lib/staffPerformance.js';
import { resolveReportsRange } from '../lib/reportsDateRange.js';

const OM = { id: 2, roleSlug: 'operating_manager', branchId: null };
const BM = (branchId) => ({ id: 3, roleSlug: 'branch_manager', branchId });
const round2 = (n) => Math.round(n * 100) / 100;

describe('loadCollectionByBranch Unassigned row (fake pool)', () => {
  it('cash with no branch and expected nobody owns land on one Unassigned row', async () => {
    const pool = {
      query: async (sql, params) => {
        if (/FROM branches/.test(sql)) {
          return { rows: [{ id: 1, name: 'Alpha', status: 'Active' }, { id: 2, name: 'Beta', status: 'Active' }] };
        }
        if (/FROM collection_payment/.test(sql)) {
          const isPrevious = params[0] === '2020-02-01';
          return {
            rows: isPrevious
              ? [{ branch_id: 1, amount: 100, payments: 1 }]
              : [
                { branch_id: 1, amount: 400, payments: 2 },
                { branch_id: null, amount: 30, payments: 1 },
                { branch_id: 99, amount: 20, payments: 1 }, // not a known branch
              ],
          };
        }
        return { rows: [] };
      },
    };
    const resolved = { start: '2020-03-01', end: '2020-03-31', previousStart: '2020-02-01', previousEnd: '2020-02-29' };
    const out = await loadCollectionByBranch(pool, { resolved, orgExpected: 500 });
    const byName = Object.fromEntries(out.rows.map((r) => [r.branchName, r]));
    assert.equal(byName.Alpha.collected, 400);
    assert.equal(byName.Alpha.trend.direction, 'up');
    assert.equal(byName.Beta.hasData, false);
    assert.equal(byName.Unassigned.collected, 50);
    assert.equal(byName.Unassigned.expected, 500); // nobody owns it: Σ branches = 0
    assert.equal(byName.Unassigned.isUnassigned, true);
    assert.equal(out.totals.collected, 450);
    assert.equal(out.totals.expected, 500);
  });
});

const conn = await connectOrNull();

describe('All branches Collections over real routes', { skip: conn ? false : 'database unavailable' }, () => {
  let harness;
  const ids = {};

  before(async () => {
    await conn.client.query('BEGIN');
    harness = await startReportsServer(conn.client);
    const kit = fixtureKit(conn.client, `cb${Date.now()}`);
    const pm = await kit.paymentMethod();
    ids.a = await kit.branch('A');
    ids.b = await kit.branch('B'); // active, nothing recorded
    ids.c = await kit.branch('C', 'Inactive'); // deactivated, still has history
    const collectorA = await kit.user('collector', ids.a, 'collA');
    const collectorC = await kit.user('collector', ids.c, 'collC');
    await kit.payment({ collectorId: collectorA, branchId: ids.a, amount: 1000, date: '2020-03-10', pm });
    await kit.payment({ collectorId: collectorA, branchId: ids.a, amount: 500, date: '2020-02-10', pm }); // previous period
    await kit.payment({ collectorId: collectorC, branchId: ids.c, amount: 75, date: '2020-03-11', pm });
    await kit.payment({ collectorId: collectorA, branchId: ids.a, amount: 999, date: '2020-03-12', status: 'Pending', pm });
  });

  after(async () => {
    if (harness) await harness.close();
    await conn.client.query('ROLLBACK').catch(() => {});
    conn.client.release();
    await conn.pool.end();
  });

  const RANGE = 'from=2020-03-01&to=2020-03-31&preset=custom';

  it('branch rows plus Unassigned equal the org total', async () => {
    const { status, body } = await harness.call(OM, `collection?${RANGE}`);
    assert.equal(status, 200);
    const { byBranch, summary } = body.data;
    assert.equal(byBranch.totals.collected, summary.totalCollected);
    assert.equal(round2(byBranch.rows.reduce((s, r) => s + r.collected, 0)), summary.totalCollected);
    assert.equal(byBranch.totals.expected, body.data.expectedCollection.branchExpected);
    assert.equal(round2(byBranch.rows.reduce((s, r) => s + r.expected, 0)), body.data.expectedCollection.branchExpected);
  });

  it('A has its cash and growth against its own previous period; Pending is not counted', async () => {
    const { body } = await harness.call(OM, `collection?${RANGE}`);
    const a = body.data.byBranch.rows.find((r) => r.branchId === ids.a);
    assert.equal(a.collected, 1000);
    assert.equal(a.previousCollected, 500);
    assert.equal(a.trend.direction, 'up');
    assert.equal(a.trend.pct, 100);
    assert.equal(a.cashReceivedPct, null); // nothing expected, so no percentage
  });

  it('an active branch with nothing recorded has a row with no data', async () => {
    const { body } = await harness.call(OM, `collection?${RANGE}`);
    const b = body.data.byBranch.rows.find((r) => r.branchId === ids.b);
    assert.ok(b);
    assert.equal(b.hasData, false);
    assert.equal(b.collected, 0);
    assert.equal(b.trend.label, 'No prior data');
    assert.equal(b.stopsClosedPct, null);
  });

  it('a deactivated branch appears only because it still has history', async () => {
    const { body } = await harness.call(OM, `collection?${RANGE}`);
    const c = body.data.byBranch.rows.find((r) => r.branchId === ids.c);
    assert.ok(c);
    assert.equal(c.status, 'Inactive');
    assert.equal(c.collected, 75);
    const quiet = await harness.call(OM, 'collection?from=2019-01-01&to=2019-01-31&preset=custom');
    assert.equal(quiet.body.data.byBranch.rows.some((r) => r.branchId === ids.c), false);
  });

  it('the table exists only for All branches and never for a Branch Manager', async () => {
    const one = await harness.call(OM, `collection?${RANGE}&branch_id=${ids.a}`);
    assert.equal(one.body.data.byBranch, undefined);
    const bm = await harness.call(BM(ids.a), `collection?${RANGE}&branch_id=${ids.b}`);
    assert.equal(bm.body.data.byBranch, undefined);
  });

  for (const [label, from, to] of [['this month', null, null], ['2026 year to date', '2026-01-01', null]]) {
    it(`parity: each branch row equals the branch manager's own numbers (${label})`, async () => {
      const resolved = resolveReportsRange(from ? { from, to: to || undefined, preset: 'custom' } : { preset: 'this_month' });
      const qs = from ? `from=${resolved.start}&to=${resolved.end}&preset=custom` : 'preset=this_month';
      const { body } = await harness.call(OM, `collection?${qs}`);
      const pool = { query: (...a) => conn.client.query(...a) };
      for (const row of body.data.byBranch.rows.filter((r) => !r.isUnassigned && r.branchId <= 3)) {
        const bm = await loadCollectionReport(pool, { resolved, branchScoped: true, bid: row.branchId });
        assert.equal(row.collected, bm.summary.totalCollected, `collected ${row.branchName}`);
        assert.equal(row.expected, bm.expectedCollection.branchExpected, `expected ${row.branchName}`);
        assert.equal(row.cashReceivedPct, bm.summary.cashReceivedPct, `received % ${row.branchName}`);
        assert.equal(row.trend.label, bm.summary.trend.label, `trend ${row.branchName}`);

        const staff = await loadStaffPerformance(pool, {
          branchScoped: true,
          bid: row.branchId,
          from: resolved.start,
          to: resolved.end,
          preset: resolved.preset,
        });
        const closed = staff.collectors.reduce((s, c) => s + c.productiveVisits + c.workedNoCash, 0);
        const assigned = staff.collectors.reduce((s, c) => s + c.visitsAssigned, 0);
        assert.equal(row.stopsClosed, closed, `stops closed ${row.branchName}`);
        assert.equal(row.stopsAssigned, assigned, `stops assigned ${row.branchName}`);
      }
    });
  }
});
