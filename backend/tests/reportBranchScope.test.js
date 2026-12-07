/**
 * Reports & Analytics branch scope.
 *
 * Part 1: pure resolver rules with a fake pool.
 * Part 2: real routes against the real database. Every fixture lives inside ONE transaction that
 *         is rolled back at the end, so nothing is ever written to the dev database.
 *         Skipped (not failed) when the database cannot be reached.
 */
import 'dotenv/config';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import { resolveReportBranchScope } from '../lib/reportBranchScope.js';
import reportsRouter from '../routes/reports.js';

const OM = { id: 2, roleSlug: 'operating_manager', branchId: null };
const SA = { id: 1, roleSlug: 'super_admin', branchId: null };

function fakePool(rows) {
  const calls = [];
  return {
    calls,
    query: async (sql, params) => {
      calls.push({ sql, params });
      return { rows: rows(params) };
    },
  };
}

describe('resolveReportBranchScope (rules)', () => {
  it('branch roles are pinned to their own branch and the parameter is ignored', async () => {
    const pool = fakePool(() => []);
    const bm = { id: 3, roleSlug: 'branch_manager', branchId: 7 };
    for (const raw of [undefined, '', '9', 'all', 'abc', '-1']) {
      const s = await resolveReportBranchScope(pool, bm, raw);
      assert.equal(s.ok, true);
      assert.equal(s.branchScoped, true);
      assert.equal(s.bid, 7);
    }
    assert.equal(pool.calls.length, 0, 'a branch role never triggers a branch lookup');
  });

  it('OM and Super Admin without a branch mean all branches and never error', async () => {
    const pool = fakePool(() => []);
    for (const user of [OM, SA]) {
      for (const raw of [undefined, null, '', '  ', 'all', 'ALL']) {
        const s = await resolveReportBranchScope(pool, user, raw);
        assert.deepEqual(
          { ok: s.ok, mode: s.mode, branchScoped: s.branchScoped, bid: s.bid },
          { ok: true, mode: 'all', branchScoped: false, bid: null },
        );
      }
    }
  });

  it('OM and Super Admin may choose one active branch', async () => {
    const pool = fakePool((p) => [{ id: p[0], name: 'Branch X', status: 'Active' }]);
    for (const user of [OM, SA]) {
      const s = await resolveReportBranchScope(pool, user, '4');
      assert.equal(s.ok, true);
      assert.equal(s.mode, 'branch');
      assert.equal(s.branchScoped, true);
      assert.equal(s.bid, 4);
      assert.equal(s.branchName, 'Branch X');
    }
  });

  it('rejects malformed, unknown and inactive branches with 400', async () => {
    const unknown = fakePool(() => []);
    for (const raw of ['abc', '0', '-3', '1.5', '1e3', '99999999999', '1;DROP']) {
      const s = await resolveReportBranchScope(unknown, OM, raw);
      assert.equal(s.ok, false, raw);
      assert.equal(s.status, 400, raw);
    }
    assert.equal(unknown.calls.length, 0, 'malformed ids never reach the database');

    const missing = await resolveReportBranchScope(unknown, OM, '12');
    assert.deepEqual([missing.ok, missing.status], [false, 400]);

    const inactive = fakePool((p) => [{ id: p[0], name: 'Closed', status: 'Inactive' }]);
    const closed = await resolveReportBranchScope(inactive, SA, '12');
    assert.deepEqual([closed.ok, closed.status, closed.message], [false, 400, 'Branch is not active.']);
  });
});

// ── Part 2: real routes, rolled-back fixtures ────────────────────────────────

function dbConfig() {
  return {
    user: process.env.DB_USER || 'postgres',
    host: process.env.DB_HOST || 'localhost',
    database: process.env.DB_NAME || 'corvex',
    password: process.env.DB_PASSWORD,
    port: Number(process.env.DB_PORT) || 5432,
    connectionTimeoutMillis: 3000,
  };
}

async function connectOrNull() {
  if (process.env.DB_PASSWORD === undefined) return null;
  const pool = new pg.Pool({ ...dbConfig(), max: 1 });
  try {
    const client = await pool.connect();
    return { pool, client };
  } catch {
    await pool.end().catch(() => {});
    return null;
  }
}

const conn = await connectOrNull();
const RANGE = 'from=2020-03-01&to=2020-03-31&preset=custom';

describe('Reports branch scope over real routes (rolled-back fixtures)', { skip: conn ? false : 'database unavailable' }, () => {
  let server;
  let baseUrl;
  const ids = {};
  let baseline;

  async function call(user, path) {
    const res = await fetch(`${baseUrl}/api/reports/${path}`, {
      headers: { 'x-user': JSON.stringify(user) },
    });
    return { status: res.status, body: await res.json() };
  }

  const get = async (user, report, branch) => {
    const qs = `${RANGE}${branch === undefined ? '' : `&branch_id=${branch}`}`;
    return call(user, `${report}?${qs}`);
  };

  before(async () => {
    await conn.client.query('BEGIN');
    const txPool = { query: (...args) => conn.client.query(...args) };
    const app = express();
    app.locals.pool = txPool;
    app.use((req, _res, next) => {
      req.currentUser = JSON.parse(req.headers['x-user']);
      next();
    });
    app.use('/api/reports', reportsRouter);
    await new Promise((resolve) => { server = app.listen(0, resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    const q = (sql, params) => conn.client.query(sql, params);
    const one = async (sql, params) => (await q(sql, params)).rows[0];

    // Baseline BEFORE fixtures: whatever the dev database already holds for the range.
    baseline = {
      collected: (await get(OM, 'collection')).body.data.summary.totalCollected,
      sales: (await get(OM, 'sales')).body.data.summary.totalActual,
      portfolio: (await get(OM, 'delinquency')).body.data.summary.portfolio,
    overdue: (await get(OM, 'delinquency')).body.data.summary.overdueAmount,
    };

    const tag = `rt${Date.now()}`;
    const mkBranch = async (suffix, status) => (await one(
      `INSERT INTO branches (name, address, latitude, longitude, phone, email, status, branch_code)
       VALUES ($1, 'Test address', 7.0, 125.0, '000', $2, $3, $4) RETURNING id`,
      [`${tag} ${suffix}`, `${tag}-${suffix}@example.test`, status, `${tag}-${suffix}`.slice(0, 20)],
    )).id;
    ids.a = await mkBranch('A', 'Active');
    ids.b = await mkBranch('B', 'Active');
    ids.c = await mkBranch('C', 'Inactive');

    const collectorRole = (await one(`SELECT role_id FROM roles WHERE slug = 'collector'`)).role_id;
    const pm = (await one('SELECT payment_method_id FROM payment_methods ORDER BY 1 LIMIT 1')).payment_method_id;
    const mkUser = async (branchId, label) => (await one(
      `INSERT INTO users (first_name, last_name, role_id, email, password_hash, branch_id)
       VALUES ('Test', $1, $2, $3, 'x', $4) RETURNING id`,
      [label, collectorRole, `${tag}-${label}@example.test`, branchId],
    )).id;
    const mkCustomer = async (branchId, label) => (await one(
      `INSERT INTO customers (branch_id, first_name, last_name, address, contact_phone)
       VALUES ($1, 'Test', $2, 'Test address', '000') RETURNING customer_id`,
      [branchId, label],
    )).customer_id;
    const mkPayment = (collectorId, branchId, amount, n) => q(
      `INSERT INTO collection_payment (receipt_number, collector_id, branch_id, amount, payment_method_id, payment_date, payment_time, status)
       VALUES ($1, $2, $3, $4, $5, '2020-03-10', '09:00', 'Completed')`,
      [`${tag}-R${n}`, collectorId, branchId, amount, pm],
    );
    const mkInvoice = (n, branchId, customerId, total, payType, date, due) => q(
      `INSERT INTO sales_invoices (invoice_number, branch_id, customer_id, total_amount, payment_method_id, status, invoices_date, pay_type, due_date)
       VALUES ($1, $2, $3, $4, $5, 'Confirmed', $6, $7, $8)`,
      [`${tag}-I${n}`, branchId, customerId, total, pm, date, payType, due],
    );

    const userA = await mkUser(ids.a, 'collectorA');
    const userB = await mkUser(ids.b, 'collectorB');
    const userC = await mkUser(ids.c, 'collectorC');
    const custA = await mkCustomer(ids.a, 'A');
    const custB = await mkCustomer(ids.b, 'B');

    await mkPayment(userA, ids.a, 1000, 1);
    await mkPayment(userB, ids.b, 250, 2);
    await mkPayment(userC, ids.c, 75, 3);
    await mkInvoice(1, ids.a, custA, 4000, 'full', '2020-03-10', null);
    await mkInvoice(2, ids.a, custA, 3000, 'installment', '2020-03-05', '2020-03-20');
    await mkInvoice(3, ids.b, custB, 600, 'full', '2020-03-12', null);
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await conn.client.query('ROLLBACK').catch(() => {});
    conn.client.release();
    await conn.pool.end();
  });

  it('OM and Super Admin: one branch is honored on every report', async () => {
    for (const user of [OM, SA]) {
      const a = await get(user, 'collection', ids.a);
      assert.equal(a.status, 200);
      assert.equal(a.body.data.summary.totalCollected, 1000);
      assert.deepEqual(a.body.data.scope, { mode: 'branch', branchId: ids.a, branchName: a.body.data.scope.branchName });

      assert.equal((await get(user, 'collection', ids.b)).body.data.summary.totalCollected, 250);
      assert.equal((await get(user, 'sales', ids.a)).body.data.summary.totalActual, 7000);
      assert.equal((await get(user, 'sales', ids.b)).body.data.summary.totalActual, 600);
      const delA = (await get(user, 'delinquency', ids.a)).body.data.summary;
      assert.equal(delA.portfolio, 3000);
      assert.equal(delA.overdueAmount, 3000);
      const delB = (await get(user, 'delinquency', ids.b)).body.data.summary;
      assert.equal(delB.portfolio, 0);
      assert.equal(delB.overdueAmount, 0);

      const inv = await get(user, 'inventory', ids.a);
      assert.equal(inv.status, 200);
      assert.equal(inv.body.data.scope.branchId, ids.a);

      const invoices = await call(user, `invoices?${RANGE}&branch_id=${ids.b}`);
      assert.equal(invoices.status, 200);
      assert.equal(invoices.body.summary.total, 1);
      assert.equal(invoices.body.summary.totalValue, 600);
    }
  });

  it('OM without a branch sees every branch and never errors', async () => {
    const collection = await get(OM, 'collection');
    assert.equal(collection.status, 200);
    assert.equal(collection.body.data.scope.mode, 'all');
    assert.equal(collection.body.data.scope.branchId, null);
    // all = what was already there + branches A, B and the inactive branch C (history is not hidden)
    assert.equal(collection.body.data.summary.totalCollected, Math.round((baseline.collected + 1000 + 250 + 75) * 100) / 100);

    assert.equal((await get(OM, 'sales')).body.data.summary.totalActual, Math.round((baseline.sales + 7000 + 600) * 100) / 100);
    assert.equal((await get(OM, 'delinquency')).body.data.summary.portfolio, Math.round((baseline.portfolio + 3000) * 100) / 100);
    assert.equal((await get(OM, 'delinquency')).body.data.summary.overdueAmount, Math.round((baseline.overdue + 3000) * 100) / 100);
    for (const report of ['inventory']) {
      const r = await get(OM, report);
      assert.equal(r.status, 200);
      assert.equal(r.body.data.scope.mode, 'all');
    }
    const invoices = await call(OM, `invoices?${RANGE}`);
    assert.equal(invoices.status, 200);
    assert.ok(invoices.body.summary.total >= 3);
  });

  it('explicit "all" behaves like no branch', async () => {
    const r = await get(OM, 'collection', 'all');
    assert.equal(r.status, 200);
    assert.equal(r.body.data.scope.mode, 'all');
  });

  it('branch manager: the branch parameter is ignored, always their own branch', async () => {
    const bmA = { id: 5, roleSlug: 'branch_manager', branchId: ids.a };
    const bmB = { id: 6, roleSlug: 'branch_manager', branchId: ids.b };
    // asking for the other branch (or garbage) changes nothing and never errors
    for (const ask of [undefined, ids.b, ids.c, 999999, 'abc', 'all']) {
      const a = await get(bmA, 'collection', ask);
      assert.equal(a.status, 200, String(ask));
      assert.equal(a.body.data.summary.totalCollected, 1000, String(ask));
      assert.equal(a.body.data.scope.mode, 'branch');
      assert.equal(a.body.data.scope.branchId, ids.a);
      assert.equal((await get(bmA, 'sales', ask)).body.data.summary.totalActual, 7000, String(ask));
    }
    assert.equal((await get(bmB, 'collection', ids.a)).body.data.summary.totalCollected, 250);
    const invoices = await call(bmB, `invoices?${RANGE}&branch_id=${ids.a}`);
    assert.equal(invoices.body.summary.total, 1);
  });

  it('an unknown, inactive or malformed branch returns 400 for OM and Super Admin', async () => {
    for (const user of [OM, SA]) {
      for (const report of ['collection', 'sales', 'inventory', 'delinquency']) {
        for (const bad of [ids.c, 987654321, 'abc', 0, -1]) {
          const r = await get(user, report, bad);
          assert.equal(r.status, 400, `${report} ${bad}`);
          assert.equal(r.body.success, false);
        }
      }
      assert.equal((await call(user, `invoices?${RANGE}&branch_id=${ids.c}`)).status, 400);
    }
  });
});
