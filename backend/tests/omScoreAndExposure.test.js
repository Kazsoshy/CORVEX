/**
 * - OM Performance Score now uses "Stops closed" (the KPI next to it) with the same weights as before.
 * - Delinquency KPI strip shows overdue exposure as of TODAY (same loader and scope as the BM dashboard card),
 *   independent of the selected range; aging, trend, by-branch rows and the list stay as of the range end.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { connectOrNull, startReportsServer } from './helpers/reportsHarness.js';
import { computeOmPerformanceScore, OM_SCORE_WEIGHTS } from '../lib/omPerformanceScore.js';
import { delinquencyAsOfToday, manilaToday, resolveReportsRange } from '../lib/reportsDateRange.js';
import { loadDelinquencyReport } from '../lib/branchReports.js';

const OM = { id: 2, roleSlug: 'operating_manager', branchId: null };
const BM = (branchId) => ({ id: 3, roleSlug: 'branch_manager', branchId });
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('computeOmPerformanceScore', () => {
  const base = { stopsClosedPct: 80, salesVisitCompletion: 60, inventoryHealth: 90, overdueCount: 2, stockAlerts: 5 };

  it('weights add up to 100%', () => {
    assert.equal(Object.values(OM_SCORE_WEIGHTS).reduce((s, w) => s + w, 0).toFixed(2), '1.00');
  });

  it('same formula as before, with Stops closed as the first input', () => {
    // 80*.25 + 60*.15 + 90*.2 + 90*.2 + 90*.2 = 20 + 9 + 18 + 18 + 18 = 83
    assert.equal(computeOmPerformanceScore(base), 83);
  });

  it('a higher Stops closed raises the score; the score follows it, not visit compliance', () => {
    assert.ok(computeOmPerformanceScore({ ...base, stopsClosedPct: 100 }) > computeOmPerformanceScore(base));
    assert.equal(computeOmPerformanceScore({ ...base, routeCompliance: 5 }), 83);
  });

  it('no assigned stops contributes 0 and the score stays within 0–100', () => {
    assert.equal(computeOmPerformanceScore({ ...base, stopsClosedPct: null }), 63);
    assert.equal(computeOmPerformanceScore({ stopsClosedPct: 100, salesVisitCompletion: 100, inventoryHealth: 100, overdueCount: 0, stockAlerts: 0 }), 100);
    assert.equal(computeOmPerformanceScore({ stopsClosedPct: 0, salesVisitCompletion: 0, inventoryHealth: 0, overdueCount: 999, stockAlerts: 999 }), 0);
  });

  it('the route uses it and no longer builds the score from routeCompliance', () => {
    const src = read('backend/routes/reports.js');
    assert.ok(src.includes('computeOmPerformanceScore({'));
    assert.ok(src.includes('stopsClosedPct: stopsSummary.stopsClosedPct'));
    assert.ok(!src.includes('(routeCompliance * 0.25)'));
  });
});

describe('Delinquency KPI strip shows exposure as of today', () => {
  it('both views read pointInTime for the KPI strip and keep range-end wording for the rest', () => {
    const page = read('src/components/branchManager/BranchReportsPage.jsx');
    const view = read('src/components/branchManager/OrgDelinquencyView.jsx');
    for (const src of [page, view]) {
      assert.ok(src.includes('pointInTime'));
      assert.ok(src.includes("label: 'Overdue exposure'"));
      assert.ok(src.includes('as of today'));
      assert.ok(src.includes('vs previous period'));
    }
    assert.ok(!page.includes("label: 'Overdue amount'"));
  });
});

const conn = await connectOrNull();

describe('pointInTime over real routes', { skip: conn ? false : 'database unavailable' }, () => {
  let harness;
  before(async () => {
    await conn.client.query('BEGIN');
    harness = await startReportsServer(conn.client);
  });
  after(async () => {
    if (harness) await harness.close();
    await conn.client.query('ROLLBACK').catch(() => {});
    conn.client.release();
    await conn.pool.end();
  });

  const pool = { query: (...a) => conn.client.query(...a) };

  it('equals the dashboard loader as of today and does not move with the range', async () => {
    const today = manilaToday();
    const expected = await loadDelinquencyReport(pool, {
      resolved: delinquencyAsOfToday(resolveReportsRange({ preset: 'this_month' })),
      branchScoped: false,
      bid: null,
    });
    const recent = await harness.call(OM, 'delinquency?preset=this_month');
    const old = await harness.call(OM, 'delinquency?preset=custom&from=2020-03-01&to=2020-03-31');
    for (const res of [recent, old]) {
      assert.equal(res.status, 200);
      assert.equal(res.body.data.pointInTime.asOf, today);
      assert.equal(res.body.data.pointInTime.overdueAmount, expected.summary.overdueAmount);
      assert.equal(res.body.data.pointInTime.overdueAccounts, expected.summary.overdueAccounts);
      assert.equal(res.body.data.pointInTime.parPct, expected.summary.parPct);
    }
    // the range-end summary and aging do change with the range
    assert.equal(old.body.data.asOf, '2020-03-31');
    assert.notEqual(old.body.data.asOf, recent.body.data.asOf);
  });

  it('a branch scope gives that branch, and a Branch Manager is pinned to their own branch', async () => {
    const one = (await conn.client.query('SELECT id FROM branches ORDER BY id LIMIT 1')).rows[0];
    if (!one) return;
    const expected = await loadDelinquencyReport(pool, {
      resolved: delinquencyAsOfToday(resolveReportsRange({ preset: 'this_month' })),
      branchScoped: true,
      bid: one.id,
    });
    const om = await harness.call(OM, `delinquency?preset=this_month&branch_id=${one.id}`);
    assert.equal(om.body.data.pointInTime.overdueAmount, expected.summary.overdueAmount);
    const bm = await harness.call(BM(one.id), 'delinquency?preset=this_month');
    assert.equal(bm.body.data.pointInTime.overdueAmount, expected.summary.overdueAmount);
    assert.equal(bm.body.data.pointInTime.overdueAccounts, expected.summary.overdueAccounts);
  });
});
