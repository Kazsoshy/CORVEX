/**
 * OM "All branches" Delinquency: one row per branch + Unassigned, and the server-paged overdue accounts list.
 * Fixtures live in one rolled-back transaction; skipped when the database is unreachable.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { connectOrNull, fixtureKit, startReportsServer } from './helpers/reportsHarness.js';
import { loadDelinquencyByBranch } from '../lib/reportByBranch.js';
import { DELINQUENCY_PAGE_SIZE, loadDelinquencyReport } from '../lib/branchReports.js';
import { resolveReportsRange } from '../lib/reportsDateRange.js';

const OM = { id: 2, roleSlug: 'operating_manager', branchId: null };
const BM = (branchId) => ({ id: 3, roleSlug: 'branch_manager', branchId });
const round2 = (n) => Math.round(n * 100) / 100;

describe('loadDelinquencyByBranch Unassigned row (fake pool)', () => {
  it('whatever the org total holds that no branch explains lands on one Unassigned row', async () => {
    const pool = {
      query: async (sql) => {
        if (/FROM branches/.test(sql)) return { rows: [{ id: 1, name: 'Alpha', status: 'Active' }] };
        if (/AS overdue_amount/.test(sql)) return { rows: [{ overdue_amount: 0 }] };
        return { rows: [] };
      },
    };
    const resolved = { start: '2020-03-01', end: '2020-03-31', previousStart: '2020-02-01', previousEnd: '2020-02-29' };
    const out = await loadDelinquencyByBranch(pool, {
      resolved,
      org: { overdueAmount: 500, overdueAccounts: 2, portfolio: 800 },
    });
    const un = out.rows.find((r) => r.isUnassigned);
    assert.deepEqual(
      [un.branchName, un.overdueAmount, un.overdueAccounts, un.portfolio, un.parPct],
      ['Unassigned', 500, 2, 800, 62.5],
    );
    const alpha = out.rows.find((r) => r.branchName === 'Alpha');
    assert.equal(alpha.hasData, false);
    assert.equal(alpha.parPct, null); // no portfolio: no percentage
    assert.deepEqual(
      [out.totals.overdueAmount, out.totals.overdueAccounts, out.totals.portfolio],
      [500, 2, 800],
    );
  });
});

const conn = await connectOrNull();

describe('All branches Delinquency over real routes', { skip: conn ? false : 'database unavailable' }, () => {
  let harness;
  const ids = {};
  const RANGE = 'from=2020-03-01&to=2020-03-31&preset=custom';

  before(async () => {
    await conn.client.query('BEGIN');
    harness = await startReportsServer(conn.client);
    const kit = fixtureKit(conn.client, `db${Date.now()}`);
    const pm = await kit.paymentMethod();
    ids.a = await kit.branch('A');
    ids.b = await kit.branch('B'); // active, no portfolio at all
    ids.c = await kit.branch('C', 'Inactive'); // deactivated, still owes
    const inv = async (branchId, label, { total, due, payType = 'installment', status = 'Confirmed' }) => {
      const customerId = await kit.customer(branchId, label);
      await kit.invoice({ branchId, customerId, total, payType, status, date: '2019-12-01', due, pm });
    };
    // A: 23 small overdue accounts (more than one page), one overdue 1,000, one due ON the as-of date, one not yet due
    for (let i = 1; i <= 23; i += 1) await inv(ids.a, `small${i}`, { total: 100, due: '2020-02-01' });
    await inv(ids.a, 'overdue', { total: 1000, due: '2020-03-21' });
    await inv(ids.a, 'dueToday', { total: 1000, due: '2020-03-31' });
    await inv(ids.a, 'future', { total: 1000, due: '2020-04-05' });
    await inv(ids.a, 'spot', { total: 777, due: '2020-03-01', payType: 'full' }); // Spot Cash: excluded
    await inv(ids.a, 'cancelled', { total: 555, due: '2020-03-01', status: 'Cancelled' }); // cancelled: excluded
    await inv(ids.c, 'old', { total: 500, due: '2020-03-02' });
  });

  after(async () => {
    if (harness) await harness.close();
    await conn.client.query('ROLLBACK').catch(() => {});
    conn.client.release();
    await conn.pool.end();
  });

  const rowFor = (body, id) => body.data.byBranch.rows.find((r) => r.branchId === id);

  it('branch rows plus Unassigned equal the org total', async () => {
    const { status, body } = await harness.call(OM, `delinquency?${RANGE}`);
    assert.equal(status, 200);
    const { byBranch, summary } = body.data;
    const sum = (k) => round2(byBranch.rows.reduce((s, r) => s + r[k], 0));
    assert.equal(sum('overdueAmount'), summary.overdueAmount);
    assert.equal(sum('overdueAccounts'), summary.overdueAccounts);
    assert.equal(sum('portfolio'), summary.portfolio);
    assert.equal(byBranch.totals.overdueAmount, summary.overdueAmount);
    assert.equal(byBranch.totals.parPct, summary.parPct);
  });

  it('installment invoices only, as of the range end; Spot Cash, cancelled and due-on-the-date are not overdue', async () => {
    const { body } = await harness.call(OM, `delinquency?${RANGE}`);
    const a = rowFor(body, ids.a);
    assert.equal(a.overdueAccounts, 24);
    assert.equal(a.overdueAmount, 3300);
    assert.equal(a.portfolio, 5300); // 2300 + 1000 + 1000 + 1000
    assert.equal(a.parPct, 62.3); // 3300 / 5300
    const earlier = await harness.call(OM, 'delinquency?from=2020-03-01&to=2020-03-20&preset=custom');
    const aEarly = rowFor(earlier.body, ids.a);
    assert.equal(aEarly.overdueAccounts, 23); // the 1,000 invoice is not due yet on the 20th
    assert.equal(aEarly.overdueAmount, 2300);
  });

  it('a branch with no portfolio shows no data, never 0%', async () => {
    const { body } = await harness.call(OM, `delinquency?${RANGE}`);
    const b = rowFor(body, ids.b);
    assert.ok(b);
    assert.equal(b.portfolio, 0);
    assert.equal(b.parPct, null);
    assert.equal(b.hasData, false);
  });

  it('a deactivated branch appears only while it still has a portfolio', async () => {
    const { body } = await harness.call(OM, `delinquency?${RANGE}`);
    const c = rowFor(body, ids.c);
    assert.ok(c);
    assert.equal(c.status, 'Inactive');
    assert.equal(c.overdueAmount, 500);
    const before2020 = await harness.call(OM, 'delinquency?from=2019-01-01&to=2019-01-31&preset=custom');
    assert.equal(before2020.body.data.byBranch.rows.some((r) => r.branchId === ids.c), false);
  });

  it('each branch row equals what that branch manager sees', async () => {
    const { body } = await harness.call(OM, `delinquency?${RANGE}`);
    const resolved = resolveReportsRange({ from: '2020-03-01', to: '2020-03-31', preset: 'custom' });
    const pool = { query: (...a) => conn.client.query(...a) };
    for (const row of body.data.byBranch.rows.filter((r) => !r.isUnassigned)) {
      const bm = await loadDelinquencyReport(pool, { resolved, branchScoped: true, bid: row.branchId });
      assert.equal(row.overdueAmount, bm.summary.overdueAmount, row.branchName);
      assert.equal(row.overdueAccounts, bm.summary.overdueAccounts, row.branchName);
      assert.equal(row.portfolio, bm.summary.portfolio, row.branchName);
    }
  });

  it('the byBranch table exists only for All branches', async () => {
    const one = await harness.call(OM, `delinquency?${RANGE}&branch_id=${ids.a}`);
    assert.equal(one.body.data.byBranch, undefined);
    const bm = await harness.call(BM(ids.a), `delinquency?${RANGE}&branch_id=${ids.b}`);
    assert.equal(bm.body.data.byBranch, undefined);
  });

  it('server-side pagination: fixed page size, no overlap, clamped, invalid is 400', async () => {
    assert.equal(DELINQUENCY_PAGE_SIZE, 20);
    const p1 = await harness.call(OM, `delinquency?${RANGE}&branch_id=${ids.a}&page=1`);
    assert.equal(p1.status, 200);
    assert.equal(p1.body.data.accounts.length, 20);
    assert.deepEqual(p1.body.data.accountsPagination, { page: 1, pageSize: 20, total: 24, totalPages: 2 });
    const p2 = await harness.call(OM, `delinquency?${RANGE}&branch_id=${ids.a}&page=2`);
    assert.equal(p2.body.data.accounts.length, 4);
    const seen = new Set([...p1.body.data.accounts, ...p2.body.data.accounts].map((a) => a.customerId));
    assert.equal(seen.size, 24);
    // summary and aging do not depend on the page
    assert.deepEqual(p1.body.data.summary, p2.body.data.summary);
    assert.deepEqual(p1.body.data.aging, p2.body.data.aging);
    const far = await harness.call(OM, `delinquency?${RANGE}&branch_id=${ids.a}&page=99`);
    assert.equal(far.body.data.accountsPagination.page, 2);
    for (const bad of ['0', '-1', 'abc', '1.5', '']) {
      const r = await harness.call(OM, `delinquency?${RANGE}&branch_id=${ids.a}&page=${bad}`);
      assert.equal(r.status, 400, `page=${bad}`);
    }
  });

  it('the Branch Manager view is unchanged: the full list, no paging fields, no byBranch', async () => {
    const bm = await harness.call(BM(ids.a), `delinquency?${RANGE}`);
    assert.equal(bm.status, 200);
    assert.equal(bm.body.data.accounts.length, 24);
    assert.equal(bm.body.data.accountsPagination, undefined);
    assert.equal(bm.body.data.byBranch, undefined);
    assert.equal(bm.body.data.summary.overdueAmount, 3300);
    assert.equal(bm.body.data.scope.mode, 'branch');
  });
});
