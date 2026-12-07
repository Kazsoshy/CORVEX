/**
 * Step 3, fair comparison for the OM "All branches" reports:
 *  - rates sit next to size (active accounts next to collected vs expected; portfolio next to PAR)
 *  - each branch is compared with its OWN previous period ("No prior data" when that period is empty)
 *  - "Usual" appears only for week / month views and only when the last 3 completed periods all had data
 * Fixtures live in one rolled-back transaction; skipped when the database is unreachable.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { connectOrNull, fixtureKit, startReportsServer } from './helpers/reportsHarness.js';
import { loadDelinquencyReport } from '../lib/branchReports.js';
import { resolveReportsRange } from '../lib/reportsDateRange.js';
import { usualPeriodsForPreset } from '../lib/staffPerformanceHistory.js';

const OM = { id: 2, roleSlug: 'operating_manager', branchId: null };
const BM = (branchId) => ({ id: 3, roleSlug: 'branch_manager', branchId });
const round2 = (n) => Math.round(n * 100) / 100;

const conn = await connectOrNull();

describe('Fair comparison over real routes', { skip: conn ? false : 'database unavailable' }, () => {
  let harness;
  const ids = {};
  const RANGE = 'from=2020-03-01&to=2020-03-31&preset=custom';
  const months = usualPeriodsForPreset('this_month').periods; // most recent completed month first

  before(async () => {
    await conn.client.query('BEGIN');
    harness = await startReportsServer(conn.client);
    const kit = fixtureKit(conn.client, `fc${Date.now()}`);
    const pm = await kit.paymentMethod();
    ids.a = await kit.branch('A'); // 3 completed months of data, open installment accounts
    ids.b = await kit.branch('B'); // only 2 completed months of data
    ids.d = await kit.branch('D'); // nothing at all
    const colA = await kit.user('collector', ids.a, 'colA');
    const colB = await kit.user('collector', ids.b, 'colB');

    // "Usual": cash collected and confirmed sales in each of the 3 completed months
    const cashA = [100, 200, 300];
    const salesA = [1000, 2000, 3000];
    for (let i = 0; i < 3; i += 1) {
      await kit.payment({ collectorId: colA, branchId: ids.a, amount: cashA[i], date: months[i].start, pm });
      const custA = await kit.customer(ids.a, `saleA${i}`);
      await kit.invoice({ branchId: ids.a, customerId: custA, total: salesA[i], date: months[i].start, pm });
    }
    for (let i = 0; i < 2; i += 1) {
      await kit.payment({ collectorId: colB, branchId: ids.b, amount: 50, date: months[i].start, pm });
      const custB = await kit.customer(ids.b, `saleB${i}`);
      await kit.invoice({ branchId: ids.b, customerId: custB, total: 500, date: months[i].start, pm });
    }

    // Delinquency / active accounts (March 2020): A has 3 open installment accounts, 2 of them overdue
    const inst = async (label, total, due, extra = {}) => {
      const customerId = await kit.customer(ids.a, label);
      await kit.invoice({ branchId: ids.a, customerId, total, payType: 'installment', date: '2019-12-01', due, pm, ...extra });
    };
    await inst('old', 100, '2020-02-01'); // overdue now and a month earlier
    await inst('new', 300, '2020-03-15'); // overdue only now
    await inst('future', 400, '2020-04-05'); // open, not overdue yet
    await inst('spot', 777, '2020-03-01', { payType: 'full' }); // Spot Cash: not an account here
    await inst('cancelled', 555, '2020-03-01', { status: 'Cancelled' }); // cancelled: excluded
  });

  after(async () => {
    if (harness) await harness.close();
    await conn.client.query('ROLLBACK').catch(() => {});
    conn.client.release();
    await conn.pool.end();
  });

  const rowFor = (body, id) => body.data.byBranch.rows.find((r) => r.branchId === id);

  describe('rates next to size', () => {
    it('active accounts sit on every Collections row and equal the delinquency portfolio account base', async () => {
      const col = await harness.call(OM, `collection?${RANGE}`);
      const del = await harness.call(OM, `delinquency?${RANGE}`);
      assert.equal(col.status, 200);
      const a = rowFor(col.body, ids.a);
      assert.equal(a.activeAccounts, 3); // spot cash and cancelled are not accounts
      assert.equal(rowFor(col.body, ids.b).activeAccounts, 0);
      assert.equal(col.body.data.byBranch.totals.activeAccounts, del.body.data.summary.portfolioAccounts);
      const sum = col.body.data.byBranch.rows.reduce((s, r) => s + r.activeAccounts, 0);
      assert.equal(sum, col.body.data.byBranch.totals.activeAccounts);
    });

    it('each branch row matches that branch manager\'s own portfolio account count', async () => {
      const col = await harness.call(OM, `collection?${RANGE}`);
      const resolved = resolveReportsRange({ from: '2020-03-01', to: '2020-03-31', preset: 'custom' });
      const pool = { query: (...a) => conn.client.query(...a) };
      for (const row of col.body.data.byBranch.rows.filter((r) => !r.isUnassigned)) {
        const bm = await loadDelinquencyReport(pool, { resolved, branchScoped: true, bid: row.branchId });
        assert.equal(row.activeAccounts, bm.summary.portfolioAccounts, row.branchName);
      }
    });

    it('a branch with no accounts and no activity still reads "No data" (hasData false), never a 0% rate', async () => {
      const col = await harness.call(OM, `collection?${RANGE}`);
      const d = rowFor(col.body, ids.d);
      assert.equal(d.hasData, false);
      assert.equal(d.cashReceivedPct, null);
      assert.equal(d.stopsClosedPct, null);
    });
  });

  describe('each branch against its own previous period', () => {
    it('Delinquency rows carry their own previous overdue and growth; an empty previous period is "No prior data"', async () => {
      const { body } = await harness.call(OM, `delinquency?${RANGE}`);
      const a = rowFor(body, ids.a);
      assert.equal(a.overdueAmount, 400); // 100 + 300
      assert.equal(a.previousOverdue, 100); // as of 2020-02-29 only the first is overdue
      assert.equal(a.trend.direction, 'up');
      assert.equal(a.trend.pct, 300);
      for (const id of [ids.b, ids.d]) {
        const r = rowFor(body, id);
        assert.equal(r.trend.direction, null, r.branchName);
        assert.equal(r.trend.label, 'No prior data');
        assert.equal(r.trend.pct, null);
      }
    });

    it('branch rows plus Unassigned equal the org previous overdue', async () => {
      const { body } = await harness.call(OM, `delinquency?${RANGE}`);
      const sum = round2(body.data.byBranch.rows.reduce((s, r) => s + r.previousOverdue, 0));
      assert.equal(sum, body.data.summary.previousOverdueAmount);
      assert.equal(body.data.byBranch.totals.previousOverdue, body.data.summary.previousOverdueAmount);
    });

    it('Collections and Sales growth use the same wording when the branch has no previous data', async () => {
      const col = await harness.call(OM, `collection?${RANGE}`);
      const sal = await harness.call(OM, `sales?${RANGE}`);
      assert.equal(rowFor(col.body, ids.d).trend.label, 'No prior data');
      assert.equal(rowFor(sal.body, ids.d).trend.label, 'No prior data');
      assert.equal(rowFor(col.body, ids.d).trend.pct, null);
      assert.equal(rowFor(sal.body, ids.d).trend.pct, null);
    });
  });

  describe('"Usual" follows the Staff Performance rule', () => {
    it('month view: shown with a value only when all 3 completed months had data', async () => {
      const col = await harness.call(OM, 'collection?preset=this_month');
      assert.equal(col.status, 200);
      const a = rowFor(col.body, ids.a).usual;
      assert.deepEqual([a.kind, a.enoughHistory, a.periodsWithData, a.value], ['month', true, 3, 200]);
      const b = rowFor(col.body, ids.b).usual;
      assert.deepEqual([b.enoughHistory, b.periodsWithData, b.value], [false, 2, null]);
      const d = rowFor(col.body, ids.d).usual;
      assert.deepEqual([d.enoughHistory, d.periodsWithData, d.value], [false, 0, null]);

      const sal = await harness.call(OM, 'sales?preset=this_month');
      const sa = rowFor(sal.body, ids.a).usual;
      assert.deepEqual([sa.kind, sa.enoughHistory, sa.value], ['month', true, 2000]);
      const sb = rowFor(sal.body, ids.b).usual;
      assert.deepEqual([sb.enoughHistory, sb.periodsWithData, sb.value], [false, 2, null]);
    });

    it('week view uses weeks; last 7 days, today and custom ranges have no Usual at all', async () => {
      const wk = await harness.call(OM, 'collection?preset=this_week');
      assert.equal(rowFor(wk.body, ids.a).usual.kind, 'week');
      for (const q of ['preset=last_7_days', 'preset=today', RANGE]) {
        const col = await harness.call(OM, `collection?${q}`);
        const sal = await harness.call(OM, `sales?${q}`);
        for (const body of [col.body, sal.body]) {
          assert.ok(body.data.byBranch.rows.every((r) => r.usual == null), q);
        }
      }
    });

    it('the Unassigned row never carries a Usual, and a Branch Manager gets no by-branch data', async () => {
      const col = await harness.call(OM, 'collection?preset=this_month');
      const un = col.body.data.byBranch.rows.find((r) => r.isUnassigned);
      if (un) assert.equal(un.usual, null);
      const bm = await harness.call(BM(ids.a), 'collection?preset=this_month');
      assert.equal(bm.body.data.byBranch, undefined);
    });
  });
});
