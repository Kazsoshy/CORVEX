/**
 * Step 5: staff-level detail for the OM.
 *  - "All branches" is one row per branch: no collector / sales-agent rows are loaded or returned
 *  - after a branch is chosen only that branch's staff come back
 *  - the scorecard opens for a branch-less OM, shows the person exactly as their own Branch Manager sees them,
 *    never scans other branches, and the branch carried in the link must be the person's own
 * Fixtures live in one rolled-back transaction; skipped when the database is unreachable.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { connectOrNull, fixtureKit, startBranchManagerServer, startReportsServer } from './helpers/reportsHarness.js';

const OM = { id: 2, roleSlug: 'operating_manager', branchId: null };
const BM = (branchId) => ({ id: 3, roleSlug: 'branch_manager', branchId });

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
const RANGE = `from=${today.slice(0, 8)}01&to=${today}&preset=this_month`;

const conn = await connectOrNull();

describe('Staff-level detail is read-only and never loaded for every branch at once', { skip: conn ? false : 'database unavailable' }, () => {
  let reports;
  let bm;
  const sql = [];
  const ids = {};

  before(async () => {
    await conn.client.query('BEGIN');
    const record = (text) => sql.push(String(text?.text ?? text));
    reports = await startReportsServer(conn.client, { onQuery: record });
    bm = await startBranchManagerServer(conn.client, { onQuery: record });
    const kit = fixtureKit(conn.client, `sd${Date.now()}`);
    const pm = await kit.paymentMethod();
    ids.a = await kit.branch('A');
    ids.b = await kit.branch('B');
    ids.colA = await kit.user('collector', ids.a, 'colA');
    ids.colB = await kit.user('collector', ids.b, 'colB');
    ids.agentA = await kit.user('sales_staff', ids.a, 'agentA');
    ids.agentB = await kit.user('sales_staff', ids.b, 'agentB');
    await kit.payment({ collectorId: ids.colA, branchId: ids.a, amount: 400, date: today, pm });
    await kit.payment({ collectorId: ids.colB, branchId: ids.b, amount: 90, date: today, pm });
  });

  after(async () => {
    if (reports) await reports.close();
    if (bm) await bm.close();
    await conn.client.query('ROLLBACK').catch(() => {});
    conn.client.release();
    await conn.pool.end();
  });

  const STAFF_LIST_SQL = /ORDER BY collected DESC, name ASC|ORDER BY revenue DESC, name ASC/;

  describe('All branches: one row per branch, no staff rows', () => {
    it('Collections and Sales return no collector / agent rows and never run the staff queries', async () => {
      sql.length = 0;
      const col = await reports.call(OM, `collection?${RANGE}`);
      const sal = await reports.call(OM, `sales?${RANGE}`);
      assert.equal(col.status, 200);
      assert.deepEqual(col.body.data.collectors, []);
      assert.deepEqual(sal.body.data.agents, []);
      assert.equal(col.body.data.staffIncluded, false);
      assert.equal(sal.body.data.staffIncluded, false);
      assert.ok(col.body.data.byBranch.rows.length > 0); // the branch rows are still there
      assert.ok(sal.body.data.byBranch.rows.length > 0);
      assert.equal(sql.filter((s) => STAFF_LIST_SQL.test(s)).length, 0);
    });

    it('the headline numbers do not change when the staff rows are skipped', async () => {
      const all = await reports.call(OM, `collection?${RANGE}`);
      const rowA = all.body.data.byBranch.rows.find((r) => r.branchId === ids.a);
      assert.equal(rowA.collected, 400);
    });
  });

  describe('after a branch is chosen, only that branch\'s staff', () => {
    it('collectors and sales agents are limited to the chosen branch', async () => {
      sql.length = 0;
      const col = await reports.call(OM, `collection?${RANGE}&branch_id=${ids.a}`);
      const sal = await reports.call(OM, `sales?${RANGE}&branch_id=${ids.a}`);
      assert.equal(col.body.data.staffIncluded, true);
      assert.deepEqual(col.body.data.collectors.map((c) => c.id), [String(ids.colA)]);
      assert.deepEqual(sal.body.data.agents.map((a) => a.id), [String(ids.agentA)]);
      assert.equal(col.body.data.collectors[0].collected, 400);
      assert.ok(sql.some((s) => STAFF_LIST_SQL.test(s)));
    });

    it('the Branch Manager view is unchanged', async () => {
      const col = await reports.call(BM(ids.a), `collection?${RANGE}`);
      assert.deepEqual(col.body.data.collectors.map((c) => c.id), [String(ids.colA)]);
      assert.equal(col.body.data.staffIncluded, true);
      assert.equal(col.body.data.byBranch, undefined);
    });
  });

  describe('Scorecard for a branch-less OM', () => {
    const q = `from=${today.slice(0, 8)}01&to=${today}&preset=custom`;

    it('opens without a branch and equals what the person\'s own Branch Manager sees', async () => {
      for (const [role, id] of [['collector', ids.colA], ['sales', ids.agentA]]) {
        const omRes = await bm.call(OM, `staff-performance/${role}/${id}?${q}`);
        const bmRes = await bm.call(BM(ids.a), `staff-performance/${role}/${id}?${q}`);
        assert.equal(omRes.status, 200, role);
        assert.equal(bmRes.status, 200, role);
        assert.deepEqual(omRes.body.data, bmRes.body.data, role);
      }
      const col = await bm.call(OM, `staff-performance/collector/${ids.colA}?${q}`);
      assert.equal(col.body.data.staff.branchName.endsWith(' A'), true);
      assert.equal(col.body.data.payments.length, 0); // the fixture payment has no customer, so there is no receipt row
    });

    it('does not scan every branch: the staff list behind the scorecard is the person\'s own branch only', async () => {
      const r = await bm.call(OM, `staff-performance/collector/${ids.colA}?${q}`);
      assert.equal(r.status, 200);
      // the other branch's collector, cash and name never appear anywhere in the response
      assert.doesNotMatch(JSON.stringify(r.body), new RegExp(`"id":"${ids.colB}"`));
      assert.doesNotMatch(JSON.stringify(r.body), /colB/);
      assert.equal(r.body.data.staff.branchId, ids.a);
    });

    it('the branch carried in the link must be the person\'s own', async () => {
      const ok = await bm.call(OM, `staff-performance/collector/${ids.colA}?${q}&branch_id=${ids.a}`);
      assert.equal(ok.status, 200);
      const wrong = await bm.call(OM, `staff-performance/collector/${ids.colA}?${q}&branch_id=${ids.b}`);
      assert.equal(wrong.status, 404);
      for (const bad of ['abc', '0', '-3', '1.5']) {
        const r = await bm.call(OM, `staff-performance/collector/${ids.colA}?${q}&branch_id=${bad}`);
        assert.equal(r.status, 400, bad);
      }
    });

    it('a Branch Manager still cannot open another branch\'s staff, and the branch parameter does not widen their scope', async () => {
      const other = await bm.call(BM(ids.b), `staff-performance/collector/${ids.colA}?${q}`);
      assert.equal(other.status, 404);
      const sneaky = await bm.call(BM(ids.b), `staff-performance/collector/${ids.colA}?${q}&branch_id=${ids.a}`);
      assert.equal(sneaky.status, 404);
    });

    it('the scorecard has no write path for the OM: coaching notes and decisions do not exist, goals are 403', async () => {
      const goals = await bm.call(OM, 'staff-performance/targets', { method: 'PUT', body: JSON.stringify({ targets: {} }) });
      assert.equal(goals.status, 403);
      const post = await bm.call(OM, `staff-performance/collector/${ids.colA}`, { method: 'POST', body: '{}' }).catch(() => ({ status: 404 }));
      assert.ok([404, 405].includes(post.status));
    });
  });
});
