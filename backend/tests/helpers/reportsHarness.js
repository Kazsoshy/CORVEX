/**
 * Shared DB-backed route harness for the Reports tests.
 * Every test that uses it opens ONE transaction and rolls it back, so fixtures never reach the dev DB.
 */
import 'dotenv/config';
import express from 'express';
import pg from 'pg';
import reportsRouter from '../../routes/reports.js';

export async function connectOrNull() {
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

export async function startReportsServer(client, { onQuery } = {}) {
  const app = express();
  app.use(express.json());
  app.locals.pool = {
    query: (...args) => {
      onQuery?.(...args);
      return client.query(...args);
    },
  };
  app.use((req, _res, next) => {
    req.currentUser = JSON.parse(req.headers['x-user']);
    next();
  });
  app.use('/api/reports', reportsRouter);
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/reports`;
  const call = async (user, path, init = {}) => {
    const res = await fetch(`${base}/${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init.headers || {}), 'x-user': JSON.stringify(user) },
    });
    return { status: res.status, body: await res.json() };
  };
  const close = () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); });
  return { call, close };
}

/** Same idea for the real /api/branch-manager router (staff scorecards, goals). `call(user, path, init)` returns { status, body }. */
export async function startBranchManagerServer(client, { onQuery } = {}) {
  const { default: branchManagerRouter } = await import('../../routes/branchManager.js');
  const app = express();
  app.use(express.json());
  app.locals.pool = {
    query: (...args) => {
      onQuery?.(...args);
      return client.query(...args);
    },
  };
  app.use((req, _res, next) => {
    req.currentUser = JSON.parse(req.headers['x-user']);
    next();
  });
  app.use('/api/branch-manager', branchManagerRouter);
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/branch-manager`;
  const call = async (user, path, init = {}) => {
    const res = await fetch(`${base}/${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init.headers || {}), 'x-user': JSON.stringify(user) },
    });
    return { status: res.status, body: await res.json() };
  };
  const close = () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); });
  return { call, close };
}

/** Insert helpers shared by fixture builders. All run on the caller's transaction client. */
export function fixtureKit(client, tag) {
  const q = (sql, params) => client.query(sql, params);
  const one = async (sql, params) => (await q(sql, params)).rows[0];
  let n = 0;
  return {
    q,
    one,
    async branch(suffix, status = 'Active') {
      return (await one(
        `INSERT INTO branches (name, address, latitude, longitude, phone, email, status, branch_code)
         VALUES ($1, 'Test address', 7.0, 125.0, '000', $2, $3, $4) RETURNING id`,
        [`${tag} ${suffix}`, `${tag}-${suffix}@example.test`, status, `${tag}-${suffix}`.slice(0, 20)],
      )).id;
    },
    async paymentMethod() {
      return (await one('SELECT payment_method_id FROM payment_methods ORDER BY 1 LIMIT 1')).payment_method_id;
    },
    async user(slug, branchId, label) {
      const role = (await one('SELECT role_id FROM roles WHERE slug = $1', [slug])).role_id;
      return (await one(
        `INSERT INTO users (first_name, last_name, role_id, email, password_hash, branch_id)
         VALUES ('Test', $1, $2, $3, 'x', $4) RETURNING id`,
        [label, role, `${tag}-${label}@example.test`, branchId],
      )).id;
    },
    async customer(branchId, label) {
      return (await one(
        `INSERT INTO customers (branch_id, first_name, last_name, address, contact_phone)
         VALUES ($1, 'Test', $2, 'Test address', '000') RETURNING customer_id`,
        [branchId, label],
      )).customer_id;
    },
    async product(label, price) {
      const cat = (await one('SELECT category_id FROM product_categories ORDER BY 1 LIMIT 1')).category_id;
      n += 1;
      return (await one(
        `INSERT INTO products (name, category_id, unit_price, sku) VALUES ($1, $2, $3, $4) RETURNING id`,
        [`${tag} ${label}`, cat, price, `${tag}-P${n}`],
      )).id;
    },
    async stock(branchId, productId, available, reorder = 0) {
      await q(
        `INSERT INTO branch_inventory (branch_id, product_id, available_stock, quantity, reorder_level)
         VALUES ($1, $2, $3, $3, $4)`,
        [branchId, productId, available, reorder],
      );
    },
    async item(invoiceId, productId, quantity, price) {
      await q(
        `INSERT INTO sales_invoice_items (invoices_id, product_id, quantity, unit_price, line_total)
         VALUES ($1, $2, $3, $4, $5)`,
        [invoiceId, productId, quantity, price, quantity * price],
      );
    },
    async payment({ collectorId, branchId, amount, date, status = 'Completed', pm }) {
      n += 1;
      await q(
        `INSERT INTO collection_payment (receipt_number, collector_id, branch_id, amount, payment_method_id, payment_date, payment_time, status)
         VALUES ($1, $2, $3, $4, $5, $6, '09:00', $7)`,
        [`${tag}-R${n}`, collectorId, branchId, amount, pm, date, status],
      );
    },
    async invoice({ branchId, customerId, total, payType = 'full', status = 'Confirmed', date, due = null, pm }) {
      n += 1;
      return (await one(
        `INSERT INTO sales_invoices (invoice_number, branch_id, customer_id, total_amount, payment_method_id, status, invoices_date, pay_type, due_date)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING sales_invoices_id`,
        [`${tag}-I${n}`, branchId, customerId, total, pm, status, date, payType, due],
      )).sales_invoices_id;
    },
  };
}
