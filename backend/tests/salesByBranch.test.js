/**
 * OM "All branches" Sales: Confirmed sales only, one row per branch + Unassigned.
 * Fixtures live in one rolled-back transaction; skipped when the database is unreachable.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { connectOrNull, fixtureKit, startReportsServer } from './helpers/reportsHarness.js';
import { loadSalesByBranch } from '../lib/reportByBranch.js';
import { loadSalesReport } from '../lib/branchReports.js';
import { resolveReportsRange } from '../lib/reportsDateRange.js';

const OM = { id: 2, roleSlug: 'operating_manager', branchId: null };
const BM = (branchId) => ({ id: 3, roleSlug: 'branch_manager', branchId });
const round2 = (n) => Math.round(n * 100) / 100;

describe('loadSalesByBranch Unassigned row (fake pool)', () => {
  it('invoices whose customer has no known branch land on one Unassigned row', async () => {
    const pool = {
      query: async (sql, params) => {
        if (/FROM branches/.test(sql)) return { rows: [{ id: 1, name: 'Alpha', status: 'Active' }, { id: 2, name: 'Beta', status: 'Active' }] };
        const previous = params[0] === '2020-02-01';
        if (previous) return { rows: [{ branch_id: 1, revenue: 100, invoices: 1 }] };
        return {
          rows: [
            { branch_id: 1, revenue: 400, invoices: 2 },
            { branch_id: null, revenue: 30, invoices: 1 },
            { branch_id: 99, revenue: 20, invoices: 1 }, // not a known branch
          ],
        };
      },
    };
    const resolved = { start: '2020-03-01', end: '2020-03-31', previousStart: '2020-02-01', previousEnd: '2020-02-29' };
    const out = await loadSalesByBranch(pool, { resolved });
    const by = Object.fromEntries(out.rows.map((r) => [r.branchName, r]));
    assert.equal(by.Alpha.revenue, 400);
    assert.equal(by.Alpha.avgInvoice, 200);
    assert.equal(by.Alpha.trend.pct, 300);
    assert.equal(by.Beta.hasData, false);
    assert.equal(by.Beta.avgInvoice, null);
    assert.equal(by.Unassigned.revenue, 50);
    assert.equal(by.Unassigned.invoices, 2);
    assert.deepEqual(by.Unassigned.trend, { label: 'No prior data', direction: null, pct: null });
    assert.deepEqual([out.totals.revenue, out.totals.invoices, out.totals.avgInvoice], [450, 4, 112.5]);
  });
});

const conn = await connectOrNull();

describe('All branches Sales over real routes', { skip: conn ? false : 'database unavailable' }, () => {
  let harness;
  const ids = {};
  const RANGE = 'from=2020-03-01&to=2020-03-31&preset=custom';

  before(async () => {
    await conn.client.query('BEGIN');
    harness = await startReportsServer(conn.client);
    const kit = fixtureKit(conn.client, `sb${Date.now()}`);
    const pm = await kit.paymentMethod();
    ids.a = await kit.branch('A');
    ids.b = await kit.branch('B'); // active, nothing sold
    ids.c = await kit.branch('C', 'Inactive'); // deactivated, sold in March
    let n = 0;
    const sale = async (branchId, { total, date, payType = 'full', status = 'Confirmed' }) => {
      n += 1;
      const customerId = await kit.customer(branchId, `c${n}`);
      await kit.invoice({ branchId, customerId, total, payType, status, date, due: payType === 'full' ? null : '2020-12-31', pm });
    };
    await sale(ids.a, { total: 600, date: '2020-03-10', payType: 'full' });
    await sale(ids.a, { total: 400, date: '2020-03-12', payType: 'installment' });
    await sale(ids.a, { total: 500, date: '2020-02-10' }); // previous period
    await sale(ids.a, { total: 999, date: '2020-03-15', status: 'Pending Review' }); // not Confirmed
    await sale(ids.a, { total: 888, date: '2020-03-16', status: 'Cancelled' }); // not Confirmed
    await sale(ids.c, { total: 75, date: '2020-03-11' });
  });

  after(async () => {
    if (harness) await harness.close();
    await conn.client.query('ROLLBACK').catch(() => {});
    conn.client.release();
    await conn.pool.end();
  });

  const rowFor = (body, id) => body.data.byBranch.rows.find((r) => r.branchId === id);

  it('branch rows plus Unassigned equal the org total', async () => {
    const { status, body } = await harness.call(OM, `sales?${RANGE}`);
    assert.equal(status, 200);
    const { byBranch, summary } = body.data;
    assert.equal(round2(byBranch.rows.reduce((s, r) => s + r.revenue, 0)), summary.totalActual);
    assert.equal(byBranch.rows.reduce((s, r) => s + r.invoices, 0), summary.totalInvoices);
    assert.equal(byBranch.totals.revenue, summary.totalActual);
    assert.equal(byBranch.totals.avgInvoice, summary.avgInvoice);
  });

  it('Confirmed only: Pending Review and Cancelled never count', async () => {
    const { body } = await harness.call(OM, `sales?${RANGE}`);
    const a = rowFor(body, ids.a);
    assert.equal(a.revenue, 1000);
    assert.equal(a.invoices, 2);
    assert.equal(a.avgInvoice, 500);
  });

  it('growth is against the branch\'s own previous period, only with a previous total above 0', async () => {
    const { body } = await harness.call(OM, `sales?${RANGE}`);
    const a = rowFor(body, ids.a);
    assert.equal(a.previousRevenue, 500);
    assert.equal(a.trend.pct, 100);
    const c = rowFor(body, ids.c);
    assert.equal(c.previousRevenue, 0);
    assert.deepEqual(c.trend, { label: 'No prior data', direction: null, pct: null });
  });

  it('a branch with no sales shows no data', async () => {
    const { body } = await harness.call(OM, `sales?${RANGE}`);
    const b = rowFor(body, ids.b);
    assert.ok(b);
    assert.equal(b.hasData, false);
    assert.equal(b.revenue, 0);
    assert.equal(b.avgInvoice, null);
  });

  it('a deactivated branch appears only because it still has sales in the range', async () => {
    const { body } = await harness.call(OM, `sales?${RANGE}`);
    const c = rowFor(body, ids.c);
    assert.equal(c.status, 'Inactive');
    assert.equal(c.revenue, 75);
    const quiet = await harness.call(OM, 'sales?from=2019-01-01&to=2019-01-31&preset=custom');
    assert.equal(quiet.body.data.byBranch.rows.some((r) => r.branchId === ids.c), false);
  });

  it('each branch row equals what that branch manager sees', async () => {
    const resolved = resolveReportsRange({ from: '2020-03-01', to: '2020-03-31', preset: 'custom' });
    const pool = { query: (...a) => conn.client.query(...a) };
    const { body } = await harness.call(OM, `sales?${RANGE}`);
    const dev = resolveReportsRange({ preset: 'this_month' });
    const devBody = (await harness.call(OM, 'sales?preset=this_month')).body;
    for (const [rangeResolved, payload] of [[resolved, body], [dev, devBody]]) {
      for (const row of payload.data.byBranch.rows.filter((r) => !r.isUnassigned)) {
        const bm = await loadSalesReport(pool, { resolved: rangeResolved, branchScoped: true, bid: row.branchId });
        assert.equal(row.revenue, bm.summary.totalActual, `${row.branchName} revenue`);
        assert.equal(row.invoices, bm.summary.totalInvoices, `${row.branchName} invoices`);
        assert.equal(row.trend.label, bm.summary.trend.label, `${row.branchName} trend`);
      }
    }
  });

  it('every number uses the date picker range, nothing else', async () => {
    const seen = new Set();
    const spy = await startReportsServer(conn.client, {
      onQuery: (_sql, params) => {
        for (const p of params || []) if (typeof p === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p)) seen.add(p);
      },
    });
    try {
      const resolved = resolveReportsRange({ from: '2020-03-01', to: '2020-03-31', preset: 'custom' });
      await spy.call(OM, `sales?${RANGE}`);
      const allowed = new Set([resolved.start, resolved.end, resolved.previousStart, resolved.previousEnd]);
      assert.deepEqual([...seen].filter((d) => !allowed.has(d)), []);
    } finally {
      await spy.close();
    }
  });

  it('the table exists only for All branches and never for a Branch Manager', async () => {
    const one = await harness.call(OM, `sales?${RANGE}&branch_id=${ids.a}`);
    assert.equal(one.body.data.byBranch, undefined);
    assert.equal(one.body.data.summary.totalActual, 1000);
    const bm = await harness.call(BM(ids.a), `sales?${RANGE}&branch_id=${ids.b}`);
    assert.equal(bm.body.data.byBranch, undefined);
    assert.equal(bm.body.data.summary.totalActual, 1000); // pinned to A, the parameter is ignored
  });
});
