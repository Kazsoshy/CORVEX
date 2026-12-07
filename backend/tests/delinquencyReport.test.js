/**
 * Delinquency report: overdue vs not yet due vs due exactly on the as-of date, the aging bucket
 * boundaries, and the exclusions (Spot Cash, cancelled). Fixtures live in one rolled-back
 * transaction; skipped when the database is unreachable.
 */
import 'dotenv/config';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { agingBucketForDays, loadDelinquencyReport } from '../lib/branchReports.js';
import { addManilaDays, resolveReportsRange } from '../lib/reportsDateRange.js';

describe('aging bucket boundaries (pure)', () => {
  it('0 is not overdue; 1-30, 31-60, 61-90, 90+', () => {
    const expected = [
      [0, null], [1, '1-30'], [30, '1-30'], [31, '31-60'], [60, '31-60'],
      [61, '61-90'], [90, '61-90'], [91, '90+'], [400, '90+'],
    ];
    for (const [days, bucket] of expected) assert.equal(agingBucketForDays(days), bucket, `${days} days`);
  });
});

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
const AS_OF = '2020-03-31';

describe('loadDelinquencyReport (rolled-back fixtures)', { skip: conn ? false : 'database unavailable' }, () => {
  let report;
  let scoped;

  before(async () => {
    const c = conn.client;
    await c.query('BEGIN');
    const q = (sql, params) => c.query(sql, params);
    const one = async (sql, params) => (await q(sql, params)).rows[0];
    const tag = `dl${Date.now()}`;

    const branchId = (await one(
      `INSERT INTO branches (name, address, latitude, longitude, phone, email, status, branch_code)
       VALUES ($1, 'Test address', 7.0, 125.0, '000', $2, 'Active', $3) RETURNING id`,
      [`${tag} X`, `${tag}@example.test`, tag.slice(0, 20)],
    )).id;
    const pm = (await one('SELECT payment_method_id FROM payment_methods ORDER BY 1 LIMIT 1')).payment_method_id;

    let n = 0;
    const invoice = async ({ due, payType = 'installment', status = 'Confirmed' }) => {
      n += 1;
      const customerId = (await one(
        `INSERT INTO customers (branch_id, first_name, last_name, address, contact_phone)
         VALUES ($1, 'Test', $2, 'Test address', '000') RETURNING customer_id`,
        [branchId, `C${n}`],
      )).customer_id;
      await q(
        `INSERT INTO sales_invoices (invoice_number, branch_id, customer_id, total_amount, payment_method_id, status, invoices_date, pay_type, due_date)
         VALUES ($1, $2, $3, 1000, $4, $5, '2019-12-01', $6, $7)`,
        [`${tag}-I${n}`, branchId, customerId, pm, status, payType, due],
      );
    };

    // overdue by exactly N days at the as-of date
    for (const days of [1, 30, 31, 60, 61, 90, 91]) await invoice({ due: addManilaDays(AS_OF, -days) });
    await invoice({ due: AS_OF }); // due exactly on the as-of date: open, NOT overdue
    await invoice({ due: addManilaDays(AS_OF, 5) }); // not yet due
    await invoice({ due: addManilaDays(AS_OF, -10), payType: 'full' }); // Spot Cash: excluded everywhere
    await invoice({ due: addManilaDays(AS_OF, -10), status: 'Cancelled' }); // cancelled: excluded everywhere

    const resolved = resolveReportsRange({ from: '2020-03-01', to: AS_OF, preset: 'custom' });
    scoped = { resolved, branchScoped: true, bid: branchId };
    report = await loadDelinquencyReport(c, scoped);
  });

  after(async () => {
    await conn.client.query('ROLLBACK').catch(() => {});
    conn.client.release();
    await conn.pool.end();
  });

  it('counts only installment invoices that are past due as of the range end', () => {
    assert.equal(report.asOf, AS_OF);
    assert.equal(report.summary.overdueAccounts, 7);
    assert.equal(report.summary.overdueAmount, 7000);
  });

  it('portfolio is every open installment balance, so overdue never exceeds it', () => {
    // 7 overdue + due-on-as-of + not-yet-due; Spot Cash and cancelled are not in it
    assert.equal(report.summary.portfolio, 9000);
    assert.ok(report.summary.overdueAmount <= report.summary.portfolio);
    assert.equal(report.summary.parPct, Math.round((7000 / 9000) * 1000) / 10);
  });

  it('puts 1, 30, 31, 60, 61, 90 and 91 days in the right aging buckets', () => {
    const byBucket = Object.fromEntries(report.aging.map((a) => [a.bucket, a.amount]));
    assert.deepEqual(byBucket, { '1-30': 2000, '31-60': 2000, '61-90': 2000, '90+': 1000 });
    const days = report.accounts.map((a) => [a.daysOverdue, a.bucket]).sort((a, b) => a[0] - b[0]);
    assert.deepEqual(days, [
      [1, '1-30'], [30, '1-30'], [31, '31-60'], [60, '31-60'], [61, '61-90'], [90, '61-90'], [91, '90+'],
    ]);
  });

  it('the due-on-as-of invoice is not overdue and the aging total equals overdue', () => {
    assert.ok(report.accounts.every((a) => a.daysOverdue >= 1));
    const agingTotal = report.aging.reduce((s, a) => s + a.amount, 0);
    assert.equal(Math.round(agingTotal * 100) / 100, report.summary.overdueAmount);
  });

  it('one day earlier the same invoice due on the as-of date becomes 1 day overdue', async () => {
    const later = resolveReportsRange({ from: '2020-03-01', to: addManilaDays(AS_OF, 1), preset: 'custom' });
    const next = await loadDelinquencyReport(conn.client, { ...scoped, resolved: later });
    assert.equal(next.summary.overdueAccounts, 8);
    assert.equal(next.summary.overdueAmount, 8000);
  });
});
