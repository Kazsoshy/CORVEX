/**
 * Step 6: every export from Reports & Analytics is written to the audit log (who, branches, tab, range,
 * format, rows, when). The server resolves the branches itself, branch roles stay pinned to their own branch,
 * and rejected requests write nothing. Fixtures live in one rolled-back transaction.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { connectOrNull, fixtureKit, startReportsServer } from './helpers/reportsHarness.js';

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
const FROM = `${today.slice(0, 8)}01`;
const post = (body) => ({ method: 'POST', body: JSON.stringify(body) });
const base = (extra = {}) => ({ tab: 'collection', format: 'pdf', from: FROM, to: today, preset: 'this_month', rows: 4, ...extra });

const conn = await connectOrNull();

describe('Report exports are audit-logged', { skip: conn ? false : 'database unavailable' }, () => {
  let reports;
  const ids = {};
  const users = {};

  const auditRows = async (userId) => (await conn.client.query(
    `SELECT user_id, module, status, activity, description, branch_id, affected_record, created_at
       FROM audit_logs WHERE user_id = $1 AND module = 'Reports & Analytics' ORDER BY log_id`,
    [userId],
  )).rows;

  before(async () => {
    await conn.client.query('BEGIN');
    reports = await startReportsServer(conn.client);
    const kit = fixtureKit(conn.client, `ea${Date.now()}`);
    ids.a = await kit.branch('A');
    ids.b = await kit.branch('B');
    ids.off = await kit.branch('Off', 'Inactive');
    ids.om = await kit.user('operating_manager', null, 'om');
    ids.bm = await kit.user('branch_manager', ids.a, 'bm');
    users.om = { id: ids.om, roleSlug: 'operating_manager', branchId: null };
    users.bm = { id: ids.bm, roleSlug: 'branch_manager', branchId: ids.a };
    ids.nameA = (await conn.client.query('SELECT name FROM branches WHERE id = $1', [ids.a])).rows[0].name;
    ids.nameB = (await conn.client.query('SELECT name FROM branches WHERE id = $1', [ids.b])).rows[0].name;
  });

  after(async () => {
    if (reports) await reports.close();
    await conn.client.query('ROLLBACK').catch(() => {});
    conn.client.release();
    await conn.pool.end();
  });

  it('OM, All branches: one row naming every branch, the tab, the range, the format and the row count', async () => {
    const res = await reports.call(users.om, 'export-audit', post(base()));
    assert.equal(res.status, 200);
    const rows = await auditRows(ids.om);
    assert.equal(rows.length, 1);
    const [r] = rows;
    assert.equal(r.status, 'Exported');
    assert.equal(r.affected_record, 'report:collection');
    assert.equal(r.branch_id, null);
    assert.match(r.activity, /Exported Collections report/);
    assert.match(r.description, /All branches/);
    assert.ok(r.description.includes(ids.nameA) && r.description.includes(ids.nameB));
    assert.match(r.description, /Unassigned/);
    assert.ok(r.description.includes(`(deactivated)`), 'deactivated branches are named as such');
    assert.ok(r.description.includes(`${FROM} to ${today}`));
    assert.match(r.description, /as PDF/);
    assert.match(r.description, /Rows: 4/);
    assert.ok(Math.abs(Date.now() - new Date(r.created_at).getTime()) < 24 * 3600 * 1000, 'time is recorded');
  });

  it('OM, one branch: only that branch is named and the row carries its branch id', async () => {
    const res = await reports.call(users.om, 'export-audit', post(base({ tab: 'delinquency', format: 'excel', branch_id: String(ids.a), detail: 'Overdue accounts' })));
    assert.equal(res.status, 200);
    const rows = await auditRows(ids.om);
    const r = rows[rows.length - 1];
    assert.equal(r.branch_id, ids.a);
    assert.match(r.activity, /Exported Delinquency report — Overdue accounts/);
    assert.match(r.description, /as Excel/);
    assert.ok(r.description.includes(`Branches: ${ids.nameA}.`));
    assert.ok(!r.description.includes(ids.nameB));
  });

  it('a Branch Manager is pinned to their own branch: the branch parameter is ignored', async () => {
    const res = await reports.call(users.bm, 'export-audit', post(base({ tab: 'sales', branch_id: String(ids.b) })));
    assert.equal(res.status, 200);
    const [r] = await auditRows(ids.bm);
    assert.equal(r.branch_id, ids.a);
    assert.ok(r.description.includes(`Branches: ${ids.nameA}.`));
    assert.ok(!r.description.includes(ids.nameB));
  });

  it('rejected requests write nothing', async () => {
    const before = (await auditRows(ids.om)).length;
    const bad = [
      base({ tab: 'staff' }),
      base({ format: 'csv' }),
      base({ rows: -1 }),
      base({ rows: 'many' }),
      base({ branch_id: String(ids.off) }), // deactivated branch cannot be chosen
      base({ branch_id: 'abc' }),
      base({ from: '2999-01-01', to: '2999-01-02', preset: 'custom' }),
      base({ from: today, to: FROM, preset: 'custom' }),
    ];
    for (const body of bad) {
      const res = await reports.call(users.om, 'export-audit', post(body));
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    assert.equal((await auditRows(ids.om)).length, before);
  });

  it('roles without report access cannot write export entries', async () => {
    const res = await reports.call({ id: ids.om, roleSlug: 'collector', branchId: ids.a }, 'export-audit', post(base()));
    assert.equal(res.status, 403);
  });
});
