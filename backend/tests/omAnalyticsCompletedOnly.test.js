/**
 * /reports/operating-manager (OM dashboard + Branch Performance) must sum only Completed
 * collection payments, like the BM reports. Fixtures live in one rolled-back transaction.
 * Skipped when the database cannot be reached.
 */
import 'dotenv/config';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import reportsRouter from '../routes/reports.js';

const OM = { id: 2, roleSlug: 'operating_manager', branchId: null };

async function connectOrNull() {
  if (process.env.DB_PASSWORD === undefined) return null;
  const pool = new pg.Pool({
    user: process.env.DB_USER || 'postgres',
    host: process.env.DB_HOST || 'localhost',
    database: process.env.DB_NAME || 'corvex',
    password: process.env.DB_PASSWORD,
    port: Number(process.env.DB_PORT) || 5432,
    connectionTimeoutMillis: 3000,
    max: 1,
  });
  try {
    return { pool, client: await pool.connect() };
  } catch {
    await pool.end().catch(() => {});
    return null;
  }
}

const conn = await connectOrNull();
const sum = (series) => Math.round((series || []).reduce((s, p) => s + (Number(p.amount) || 0), 0) * 100) / 100;

describe('/reports/operating-manager collection sums', { skip: conn ? false : 'database unavailable' }, () => {
  let server;
  let url;
  let branchId;

  before(async () => {
    await conn.client.query('BEGIN');
    const app = express();
    app.locals.pool = { query: (...args) => conn.client.query(...args) };
    app.use((req, _res, next) => { req.currentUser = OM; next(); });
    app.use('/api/reports', reportsRouter);
    await new Promise((resolve) => { server = app.listen(0, resolve); });
    const port = server.address().port;

    const q = (sql, params) => conn.client.query(sql, params);
    const one = async (sql, params) => (await q(sql, params)).rows[0];
    const tag = `oc${Date.now()}`;

    branchId = (await one(
      `INSERT INTO branches (name, address, latitude, longitude, phone, email, status, branch_code)
       VALUES ($1, 'Test address', 7.0, 125.0, '000', $2, 'Active', $3) RETURNING id`,
      [`${tag} X`, `${tag}@example.test`, tag.slice(0, 20)],
    )).id;
    url = (extra) => `http://127.0.0.1:${port}/api/reports/operating-manager?startDate=2020-03-01&endDate=2020-03-31&branch_id=${branchId}${extra || ''}`;

    // custom range 2020-03-01..31 compares against 2020-01-30..2020-02-29
    const role = (await one(`SELECT role_id FROM roles WHERE slug = 'collector'`)).role_id;
    const pm = (await one('SELECT payment_method_id FROM payment_methods ORDER BY 1 LIMIT 1')).payment_method_id;
    const collector = (await one(
      `INSERT INTO users (first_name, last_name, role_id, email, password_hash, branch_id)
       VALUES ('Test', 'Collector', $1, $2, 'x', $3) RETURNING id`,
      [role, `${tag}-c@example.test`, branchId],
    )).id;
    const customer = (await one(
      `INSERT INTO customers (branch_id, first_name, last_name, address, contact_phone)
       VALUES ($1, 'Test', 'Customer', 'Test address', '000') RETURNING customer_id`,
      [branchId],
    )).customer_id;
    let n = 0;
    const pay = (status, amount, date) => q(
      `INSERT INTO collection_payment (receipt_number, collector_id, branch_id, amount, payment_method_id, payment_date, payment_time, status)
       VALUES ($1, $2, $3, $4, $5, $6, '09:00', $7)`,
      [`${tag}-R${n += 1}`, collector, branchId, amount, pm, date, status],
    );
    await pay('Completed', 500, '2020-03-10');
    await pay('Pending', 300, '2020-03-10');
    await pay('Cancelled', 200, '2020-03-11');
    await pay('Completed', 100, '2020-02-10');
    await pay('Pending', 40, '2020-02-10');
    await pay('Cancelled', 60, '2020-02-11');

    // sales: only Confirmed invoices count (Pending Review and Draft do not)
    const inv = (status, amount) => q(
      `INSERT INTO sales_invoices (invoice_number, branch_id, customer_id, total_amount, payment_method_id, status, invoices_date, pay_type)
       VALUES ($1, $2, $3, $4, $5, $6, '2020-03-12', 'full')`,
      [`${tag}-I${n += 1}`, branchId, customer, amount, pm, status],
    );
    await inv('Confirmed', 1000);
    await inv('Pending Review', 400);
    await inv('Draft', 50);
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await conn.client.query('ROLLBACK').catch(() => {});
    conn.client.release();
    await conn.pool.end();
  });

  it('totals, daily series and the per-branch total ignore Pending and Cancelled payments', async () => {
    const res = await fetch(url());
    assert.equal(res.status, 200);
    const { data } = await res.json();

    assert.equal(data.summary.totalCollections, 500);
    assert.equal(data.summary.totalCollectionsPrevious, 100);
    assert.equal(sum(data.trends.collections), 500);
    assert.equal(sum(data.trends.collectionsPrevious), 100);
    assert.equal(data.branchSummary.length, 1);
    assert.equal(data.branchSummary[0].totalCollections, 500);
  });

  it('does not change the sales figures', async () => {
    const { data } = await (await fetch(url())).json();
    // OM sales are Confirmed-only (same as the BM Sales KPI): Confirmed 1000, Pending Review 400 excluded
    assert.equal(data.summary.totalSales, 1000);
    assert.equal(data.branchSummary[0].totalSales, 1000);
  });
});
