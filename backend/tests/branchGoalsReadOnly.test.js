/**
 * Step 4: branch goals are read-only for the OM.
 *  - All branches view: the SUM of the active branches' goals, next to what those same branches produced
 *  - goals only for week-to-date, month-to-date and last full month
 *  - a monthly-only goal is never added into a weekly sum
 *  - the API rejects goal edits from the OM and Super Admin; the Branch Manager can still save
 * Fixtures live in one rolled-back transaction; skipped when the database is unreachable.
 * Other branches may already hold goals in the dev database, so the totals are asserted as differences from a baseline.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { connectOrNull, fixtureKit, startReportsServer } from './helpers/reportsHarness.js';
import branchManagerRouter from '../routes/branchManager.js';
import { ROLE_SETS } from '../middleware/auth.js';

// OM / SA / BM are real users created inside the test transaction (hard-coded ids may not exist,
// and a failing audit_logs FK insert aborts the whole transaction).
let OM = null;
let SA = null;
const BM = (id, branchId) => ({ id, roleSlug: 'branch_manager', branchId });
const round2 = (n) => Math.round(n * 100) / 100;

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());

const conn = await connectOrNull();

describe('Branch goals are read-only for the OM', { skip: conn ? false : 'database unavailable' }, () => {
  let harness;
  let bmServer;
  let bmBase;
  const ids = {};
  const base = {};

  const goalOf = async (path) => (await harness.call(OM, path)).body.data.byBranch.goal;
  const setGoals = (client, branchId, targets) => client.query(
    `INSERT INTO system_settings (setting_key, setting_value, updated_at)
     VALUES ($1, $2, CURRENT_TIMESTAMP)`,
    [`staff_performance_targets:${branchId}`, JSON.stringify(targets)],
  );

  before(async () => {
    await conn.client.query('BEGIN');
    const kit = fixtureKit(conn.client, `bg${Date.now()}`);
    OM = { id: await kit.user('operating_manager', null, 'om'), roleSlug: 'operating_manager', branchId: null };
    SA = { id: await kit.user('super_admin', null, 'sa'), roleSlug: 'super_admin', branchId: null };
    harness = await startReportsServer(conn.client);
    // baseline of whatever goals already exist in the dev database
    base.cashMonth = await goalOf('collection?preset=this_month');
    base.cashWeek = await goalOf('collection?preset=this_week');
    base.salesMonth = await goalOf('sales?preset=this_month');

    const pm = await kit.paymentMethod();
    ids.a = await kit.branch('A'); // monthly cash goal 1000, monthly sales goal 2000
    ids.b = await kit.branch('B'); // monthly cash 3000 + weekly cash 700, no sales goal
    ids.c = await kit.branch('C'); // no goals at all
    ids.bmC = await kit.user('branch_manager', ids.c, 'bmc');
    ids.d = await kit.branch('D', 'Inactive'); // deactivated, has a goal: never counted
    const none = { cashCollected: null, salesRevenue: null };
    await setGoals(conn.client, ids.a, { week: none, month: { cashCollected: 1000, salesRevenue: 2000 } });
    await setGoals(conn.client, ids.b, { week: { cashCollected: 700, salesRevenue: null }, month: { cashCollected: 3000, salesRevenue: null } });
    await setGoals(conn.client, ids.d, { week: none, month: { cashCollected: 9000, salesRevenue: 9000 } });

    for (const [branchId, amount] of [[ids.a, 400], [ids.b, 100], [ids.c, 50], [ids.d, 25]]) {
      const collectorId = await kit.user('collector', branchId, `col${branchId}`);
      await kit.payment({ collectorId, branchId, amount, date: today, pm });
    }
    const custA = await kit.customer(ids.a, 'saleA');
    await kit.invoice({ branchId: ids.a, customerId: custA, total: 500, date: today, pm });

    // The real branch-manager router, to prove the API itself rejects goal edits
    const app = express();
    app.use(express.json());
    app.locals.pool = { query: (...a) => conn.client.query(...a) };
    app.use((req, _res, next) => { req.currentUser = JSON.parse(req.headers['x-user']); next(); });
    app.use('/api/branch-manager', branchManagerRouter);
    await new Promise((resolve) => { bmServer = app.listen(0, resolve); });
    bmBase = `http://127.0.0.1:${bmServer.address().port}/api/branch-manager`;
  });

  after(async () => {
    if (harness) await harness.close();
    if (bmServer) await new Promise((resolve) => { bmServer.closeAllConnections?.(); bmServer.close(resolve); });
    await conn.client.query('ROLLBACK').catch(() => {});
    conn.client.release();
    await conn.pool.end();
  });

  const putGoals = async (user, targets) => {
    const res = await fetch(`${bmBase}/staff-performance/targets`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-user': JSON.stringify(user) },
      body: JSON.stringify({ targets }),
    });
    return { status: res.status, body: await res.json() };
  };

  describe('All branches view shows the sum, read-only', () => {
    it('month view: sum of active branch goals next to what those same branches collected', async () => {
      const g = await goalOf('collection?preset=this_month');
      assert.equal(g.applicable, true);
      assert.equal(g.bucket, 'month');
      assert.equal(round2(g.amount - (base.cashMonth.amount || 0)), 4000); // A 1000 + B 3000; D (inactive) not counted
      assert.equal(g.branchesWithGoal - base.cashMonth.branchesWithGoal, 2);
      assert.equal(g.branchesTotal - base.cashMonth.branchesTotal, 3); // A, B, C are active; D is not
      assert.equal(round2(g.actual - base.cashMonth.actual), 500); // A 400 + B 100; C's 50 has no goal so it is not counted
      assert.equal(g.fallbackBranches - base.cashMonth.fallbackBranches, 0);
    });

    it('sales goals are summed the same way', async () => {
      const g = await goalOf('sales?preset=this_month');
      assert.equal(round2(g.amount - (base.salesMonth.amount || 0)), 2000);
      assert.equal(g.branchesWithGoal - base.salesMonth.branchesWithGoal, 1);
      assert.equal(round2(g.actual - base.salesMonth.actual), 500);
    });

    it('week view never adds a monthly-only goal into a weekly sum', async () => {
      const g = await goalOf('collection?preset=this_week');
      assert.equal(g.bucket, 'week');
      assert.equal(round2(g.amount - (base.cashWeek.amount || 0)), 700); // only B has a weekly goal
      assert.equal(g.branchesWithGoal - base.cashWeek.branchesWithGoal, 1);
      assert.equal(g.fallbackBranches - base.cashWeek.fallbackBranches, 1); // A has only a monthly goal: reported, not added
    });

    it('goal progress only for week-to-date, month-to-date and the last full month', async () => {
      // (last 7 days is not used here: on the 7th it IS the month to date, and goals follow the dates)
      const daysAgo = (n) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' })
        .format(new Date(Date.now() - n * 86400000));
      for (const q of [
        'from=2020-03-01&to=2020-03-31&preset=custom',
        `from=${daysAgo(40)}&to=${daysAgo(35)}&preset=custom`,
        `from=${daysAgo(50)}&to=${daysAgo(10)}&preset=custom`,
      ]) {
        const col = await harness.call(OM, `collection?${q}`);
        const sal = await harness.call(OM, `sales?${q}`);
        for (const body of [col.body, sal.body]) {
          assert.deepEqual(body.data.byBranch.goal, { applicable: false, note: 'Targets apply to week and month views' }, q);
        }
      }
      const last = await harness.call(OM, 'collection?preset=last_month');
      assert.equal(last.body.data.byBranch.goal.applicable, true);
      assert.equal(last.body.data.byBranch.goal.bucket, 'month');
    });

    it('a single branch shows that branch\'s own goal, and the byBranch table is gone', async () => {
      const one = await harness.call(OM, `collection?preset=this_month&branch_id=${ids.a}`);
      assert.equal(one.status, 200);
      assert.equal(one.body.data.byBranch, undefined);
      assert.equal(one.body.data.branchGoal, 1000);
      assert.equal(one.body.data.branchGoalLabel, 'monthly goal');
    });

    it('reading goals writes nothing', async () => {
      const before = (await conn.client.query('SELECT COUNT(*)::int AS n, MAX(updated_at)::text AS u FROM system_settings')).rows[0];
      await harness.call(OM, 'collection?preset=this_month');
      await harness.call(OM, 'sales?preset=this_week');
      const after2 = (await conn.client.query('SELECT COUNT(*)::int AS n, MAX(updated_at)::text AS u FROM system_settings')).rows[0];
      assert.deepEqual(after2, before);
    });
  });

  describe('the API rejects goal edits from the OM and Super Admin', () => {
    const payload = { week: { cashCollected: 1, salesRevenue: 1 }, month: { cashCollected: 99999, salesRevenue: 99999 } };

    it('the role set for goal writes is the Branch Manager only', () => {
      assert.deepEqual(ROLE_SETS.branchGoalWrite, ['branch_manager']);
    });

    it('OM and Super Admin get 403 and nothing is stored', async () => {
      for (const user of [OM, SA]) {
        const r = await putGoals(user, payload);
        assert.equal(r.status, 403, user.roleSlug);
      }
      // a branch id in the query or body cannot smuggle an edit through either
      const sneaky = await fetch(`${bmBase}/staff-performance/targets?branch_id=${ids.a}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-user': JSON.stringify(OM) },
        body: JSON.stringify({ branchId: ids.a, targets: payload }),
      });
      assert.equal(sneaky.status, 403);
      const stored = await conn.client.query('SELECT setting_value FROM system_settings WHERE setting_key = $1', [`staff_performance_targets:${ids.a}`]);
      assert.equal(JSON.parse(stored.rows[0].setting_value).month.cashCollected, 1000); // unchanged
    });

    it('other roles are rejected too', async () => {
      for (const slug of ['collector', 'sales_staff', 'inventory_staff']) {
        const r = await putGoals({ id: 9, roleSlug: slug, branchId: ids.a }, payload);
        assert.equal(r.status, 403, slug);
      }
    });

    it('the Branch Manager can still set their own branch goal', async () => {
      const r = await putGoals(BM(ids.bmC, ids.c), { week: { cashCollected: null, salesRevenue: null }, month: { cashCollected: 1234, salesRevenue: null } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.data.targets.month.cashCollected, 1234);
      // and the OM now sees it in the sum
      const g = await goalOf('collection?preset=this_month');
      assert.equal(round2(g.amount - (base.cashMonth.amount || 0)), 5234);
    });
  });
});
