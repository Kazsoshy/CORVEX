/**
 * Idempotent helper to ensure:
 *  1) A Super Admin login (`superadmin@corvexph.site` / `Corvex@2026`) exists and is Active.
 *  2) A Customer Portal login (`customer.demo@corvexph.site` / `Corvex@2026`) exists and is
 *     linked (`customers.user_id`) to an active customer who already has real invoices,
 *     payment history, and a positive outstanding balance.
 *
 * Usage:
 *   node backend/scripts/seed_deployed_portal_accounts.js
 */
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import pg from 'pg';
import { SEED_PASSWORD, SEED_PASSWORD_HASH } from '../lib/seedDefaults.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const SUPERADMIN_EMAIL = process.env.SUPERADMIN_EMAIL || 'superadmin@corvexph.site';
const CUSTOMER_EMAIL = process.env.DEMO_CUSTOMER_EMAIL || 'customer.demo@corvexph.site';

async function main() {
  const pool = new pg.Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: Number(process.env.DB_PORT || 5432),
  });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const rolesRes = await client.query(
      `SELECT role_id, slug FROM roles WHERE slug IN ('super_admin', 'customer')`,
    );
    const roleMap = new Map(rolesRes.rows.map((r) => [r.slug, r.role_id]));
    const superAdminRoleId = roleMap.get('super_admin');
    const customerRoleId = roleMap.get('customer');
    if (!superAdminRoleId) throw new Error('Role super_admin not found.');
    if (!customerRoleId) throw new Error('Role customer not found.');

    const colsRes = await client.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'users'`,
    );
    const userCols = new Set(colsRes.rows.map((r) => r.column_name));
    const hasMustChange = userCols.has('must_change_password');

    // 1) Upsert Super Admin
    const existingSa = await client.query(
      `SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
      [SUPERADMIN_EMAIL],
    );
    let superAdminId;
    if (existingSa.rows.length) {
      superAdminId = existingSa.rows[0].id;
      await client.query(
        `UPDATE users
         SET role_id = $1,
             password_hash = $2,
             status = 'Active'
             ${hasMustChange ? ', must_change_password = FALSE' : ''}
         WHERE id = $3`,
        [superAdminRoleId, SEED_PASSWORD_HASH, superAdminId],
      );
    } else {
      const ins = await client.query(
        `INSERT INTO users (first_name, last_name, email, password_hash, role_id, status${hasMustChange ? ', must_change_password' : ''})
         VALUES ('Super', 'Admin', $1, $2, $3, 'Active'${hasMustChange ? ', FALSE' : ''})
         RETURNING id`,
        [SUPERADMIN_EMAIL, SEED_PASSWORD_HASH, superAdminRoleId],
      );
      superAdminId = ins.rows[0].id;
    }

    // 2) Pick the richest active customer (positive balance + confirmed invoices + completed payments)
    const custRes = await client.query(`
      SELECT
        c.customer_id,
        c.customer_code,
        c.first_name,
        c.last_name,
        c.branch_id,
        c.user_id,
        COALESCE(ca.outstanding_balance, 0)::float AS outstanding_balance,
        COUNT(DISTINCT si.sales_invoices_id) FILTER (WHERE si.status = 'Confirmed')::int AS invoice_count,
        COUNT(DISTINCT cp.collectionpayment_id) FILTER (WHERE cp.status = 'Completed')::int AS payment_count
      FROM customers c
      LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
      LEFT JOIN sales_invoices si ON si.customer_id = c.customer_id
      LEFT JOIN collection_payment cp ON cp.customer_id = c.customer_id
      WHERE c.status = 'Active'
      GROUP BY c.customer_id, c.customer_code, c.first_name, c.last_name, c.branch_id, c.user_id, ca.outstanding_balance
      ORDER BY
        (COALESCE(ca.outstanding_balance, 0) > 0) DESC,
        COUNT(DISTINCT cp.collectionpayment_id) FILTER (WHERE cp.status = 'Completed') DESC,
        COUNT(DISTINCT si.sales_invoices_id) FILTER (WHERE si.status = 'Confirmed') DESC,
        c.customer_id ASC
      LIMIT 1
    `);
    if (!custRes.rows.length) {
      throw new Error('No active customers found in database.');
    }
    const targetCustomer = custRes.rows[0];

    // Upsert Customer Portal user and link to targetCustomer
    const existingCustUser = await client.query(
      `SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
      [CUSTOMER_EMAIL],
    );
    let customerUserId;
    if (existingCustUser.rows.length) {
      customerUserId = existingCustUser.rows[0].id;
      await client.query(
        `UPDATE users
         SET first_name = $1,
             last_name = $2,
             role_id = $3,
             branch_id = $4,
             password_hash = $5,
             status = 'Active'
             ${hasMustChange ? ', must_change_password = FALSE' : ''}
         WHERE id = $6`,
        [
          targetCustomer.first_name,
          targetCustomer.last_name,
          customerRoleId,
          targetCustomer.branch_id,
          SEED_PASSWORD_HASH,
          customerUserId,
        ],
      );
    } else {
      const ins = await client.query(
        `INSERT INTO users (first_name, last_name, email, password_hash, role_id, branch_id, status${hasMustChange ? ', must_change_password' : ''})
         VALUES ($1, $2, $3, $4, $5, $6, 'Active'${hasMustChange ? ', FALSE' : ''})
         RETURNING id`,
        [
          targetCustomer.first_name,
          targetCustomer.last_name,
          CUSTOMER_EMAIL,
          SEED_PASSWORD_HASH,
          customerRoleId,
          targetCustomer.branch_id,
        ],
      );
      customerUserId = ins.rows[0].id;
    }

    // Clear any previous customer pointing to this demo user, then link targetCustomer
    await client.query(
      `UPDATE customers SET user_id = NULL WHERE user_id = $1 AND customer_id <> $2`,
      [customerUserId, targetCustomer.customer_id],
    );
    await client.query(
      `UPDATE customers SET user_id = $1, updated_at = NOW() WHERE customer_id = $2`,
      [customerUserId, targetCustomer.customer_id],
    );

    await client.query('COMMIT');

    console.log(JSON.stringify({
      ok: true,
      superAdmin: {
        id: superAdminId,
        email: SUPERADMIN_EMAIL,
        password: SEED_PASSWORD,
      },
      customerPortal: {
        userId: customerUserId,
        email: CUSTOMER_EMAIL,
        password: SEED_PASSWORD,
        customerId: targetCustomer.customer_id,
        customerCode: targetCustomer.customer_code,
        customerName: `${targetCustomer.first_name} ${targetCustomer.last_name}`,
        outstandingBalance: targetCustomer.outstanding_balance,
        invoiceCount: targetCustomer.invoice_count,
        paymentCount: targetCustomer.payment_count,
      },
    }, null, 2));
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    console.error('Failed to seed deployed portal accounts:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
