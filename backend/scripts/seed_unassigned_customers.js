/**
 * Idempotent seed: creates 3 active customers per active branch with
 * `account_manager_id = NULL` (unassigned to any collector), complete with
 * credit info, a confirmed installment invoice, and positive outstanding balance
 * so Branch Managers can test assigning unassigned customers to collectors.
 */
import { backfillMissingInstallmentSchedules } from '../lib/collectionInstallmentTerms.js';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const pool = new pg.Pool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_NAME || 'corvex',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD,
});

const PROFILES = [
  { first: 'Lorna', middle: 'Reyes', last: 'Villanueva', amount: 6400, creditLimit: 25000, daysAgo: 18, dueInDays: 12 },
  { first: 'Ramon', middle: 'Cruz', last: 'Dela Torre', amount: 8950, creditLimit: 30000, daysAgo: 25, dueInDays: -5 },
  { first: 'Teresita', middle: 'Mendoza', last: 'Soriano', amount: 4750, creditLimit: 20000, daysAgo: 10, dueInDays: 20 },
];

function dateShift(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

async function run() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: branches } = await client.query(
      `SELECT id, name FROM branches WHERE status = 'Active' ORDER BY id ASC`,
    );
    const { rows: methods } = await client.query(
      `SELECT payment_method_id, LOWER(method_name) AS name FROM payment_methods ORDER BY payment_method_id ASC`,
    );
    const cashMethod = methods.find((m) => m.name === 'cash') || methods[0];
    if (!cashMethod) throw new Error('No payment_methods found.');

    const created = [];
    for (const branch of branches) {
      const { rows: agents } = await client.query(
        `SELECT u.id
         FROM users u
         JOIN roles r ON r.role_id = u.role_id
         WHERE r.slug = 'sales_staff' AND u.branch_id = $1 AND u.status = 'Active'
         ORDER BY u.id ASC`,
        [branch.id],
      );
      const { rows: territories } = await client.query(
        `SELECT territory_id, municipality_name, province_name, barangay_name, latitude, longitude
         FROM territories
         WHERE branch_id = $1
         ORDER BY territory_id ASC`,
        [branch.id],
      );

      for (let i = 0; i < PROFILES.length; i += 1) {
        const p = PROFILES[i];
        const code = `UNAS-B${branch.id}-${String(i + 1).padStart(2, '0')}`;
        const existing = await client.query(
          `SELECT customer_id FROM customers WHERE customer_code = $1 LIMIT 1`,
          [code],
        );

        let customerId = existing.rows[0]?.customer_id;
        const territory = territories[i % Math.max(territories.length, 1)] || null;
        const agentId = agents[i % Math.max(agents.length, 1)]?.id || null;
        const phone = `0917${String(branch.id).padStart(2, '0')}88${String(100 + i).padStart(3, '0')}`;
        const address = territory
          ? `Purok ${i + 2}, ${territory.barangay_name || 'Poblacion'}, ${territory.municipality_name || branch.name}`
          : `Purok ${i + 2}, Poblacion, ${branch.name}`;

        if (!customerId) {
          const ins = await client.query(
            `INSERT INTO customers (
               customer_code, branch_id, first_name, middle_name, last_name,
               address, contact_phone, territory_id, assigned_sales_agent_id,
               account_manager_id, latitude, longitude, status
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, $7, $8, $9,
               NULL, $10, $11, 'Active'
             )
             RETURNING customer_id`,
            [
              code,
              branch.id,
              p.first,
              p.middle,
              p.last,
              address,
              phone,
              territory?.territory_id || null,
              agentId,
              territory?.latitude || null,
              territory?.longitude || null,
            ],
          );
          customerId = ins.rows[0].customer_id;
        } else {
          await client.query(
            `UPDATE customers SET account_manager_id = NULL, status = 'Active', updated_at = NOW() WHERE customer_id = $1`,
            [customerId],
          );
        }

        await client.query(
          `INSERT INTO customer_credit_info (customer_id, credit_limit, approved_date)
           VALUES ($1, $2::numeric, CURRENT_DATE)
           ON CONFLICT (customer_id) DO UPDATE SET
             credit_limit = GREATEST(customer_credit_info.credit_limit, EXCLUDED.credit_limit),
             updated_at = NOW()`,
          [customerId, p.creditLimit],
        );

        const invNumber = `UNAS-INV-B${branch.id}-${String(i + 1).padStart(2, '0')}`;
        const existingInv = await client.query(
          `SELECT sales_invoices_id FROM sales_invoices WHERE invoice_number = $1 LIMIT 1`,
          [invNumber],
        );
        if (!existingInv.rows.length) {
          const invDate = dateShift(-p.daysAgo);
          const dueDate = dateShift(p.dueInDays);
          await client.query(
            `INSERT INTO sales_invoices (
               invoice_number, customer_id, branch_id, sales_agent_id,
               total_amount, pay_type, payment_method_id, status,
               invoices_date, due_date, term_months
             ) VALUES (
               $1, $2, $3, $4,
               $5::numeric, 'installment', $6, 'Confirmed',
               $7::date, $8::date, 3
             )`,
            [
              invNumber,
              customerId,
              branch.id,
              agentId,
              p.amount,
              cashMethod.payment_method_id,
              invDate,
              dueDate,
            ],
          );
        }

        await client.query(
          `INSERT INTO customer_activity (customer_id, outstanding_balance, purchase_volume)
           VALUES ($1, $2::numeric, $2::numeric)
           ON CONFLICT (customer_id) DO UPDATE SET
             outstanding_balance = EXCLUDED.outstanding_balance,
             purchase_volume = GREATEST(customer_activity.purchase_volume, EXCLUDED.purchase_volume),
             updated_at = NOW()`,
          [customerId, p.amount],
        );

        created.push({
          branch: branch.name,
          customerId,
          code,
          name: `${p.first} ${p.last}`,
          outstandingBalance: p.amount,
          accountManagerId: null,
        });
      }
    }

    await backfillMissingInstallmentSchedules(client);
    await client.query('COMMIT');
    console.log(JSON.stringify({ ok: true, count: created.length, customers: created }, null, 2));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

run();
