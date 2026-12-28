/**
 * Idempotent seed: ensures each active branch has 1 active standby collector
 * (`Miguel Santos`) with:
 * - 2 assigned territories in `territory_assignments`
 * - 3 active portfolio customers (`UNAS-B{branch}-01..03`) in those territories
 *   with approved credit, confirmed installment invoices (mix of overdue & due soon),
 *   positive outstanding balances, and map coordinates
 * - 0 `field_visits` scheduled for today so Collector Dispatch shows
 *   `Available` / `No Route`
 * - Fresh `saw_results` computed so the BM can run SAW route assignment on him
 *   and immediately see prioritized stops.
 */
import { backfillMissingInstallmentSchedules } from '../lib/collectionInstallmentTerms.js';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';
import { SEED_PASSWORD_HASH } from '../lib/seedDefaults.js';
import { ensureSawResultsFreshForManilaDate } from '../lib/sawRefresh.js';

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
  { first: 'Lorna', middle: 'Reyes', last: 'Villanueva', amount: 6400, creditLimit: 25000, daysAgo: 28, dueInDays: -8 },
  { first: 'Ramon', middle: 'Cruz', last: 'Dela Torre', amount: 8950, creditLimit: 30000, daysAgo: 40, dueInDays: -15 },
  { first: 'Teresita', middle: 'Mendoza', last: 'Soriano', amount: 4750, creditLimit: 20000, daysAgo: 14, dueInDays: 5 },
  { first: 'Danilo', middle: 'Santos', last: 'Alvarez', amount: 12400, creditLimit: 35000, daysAgo: 52, dueInDays: -24 },
  { first: 'Maricel', middle: 'Garcia', last: 'Bautista', amount: 9800, creditLimit: 30000, daysAgo: 35, dueInDays: -12 },
  { first: 'Ernesto', middle: 'Flores', last: 'Castillo', amount: 7250, creditLimit: 25000, daysAgo: 22, dueInDays: -4 },
  { first: 'Jocelyn', middle: 'Lim', last: 'Domingo', amount: 15200, creditLimit: 40000, daysAgo: 48, dueInDays: -19 },
  { first: 'Roberto', middle: 'Tan', last: 'Estrada', amount: 5600, creditLimit: 20000, daysAgo: 18, dueInDays: 2 },
  { first: 'Imelda', middle: 'Ramos', last: 'Fernandez', amount: 11100, creditLimit: 35000, daysAgo: 33, dueInDays: -9 },
  { first: 'Noel', middle: 'Aquino', last: 'Gomez', amount: 3900, creditLimit: 18000, daysAgo: 10, dueInDays: 9 },
];

function manilaToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function dateShift(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

async function run() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: roleRows } = await client.query(
      `SELECT role_id FROM roles WHERE slug = 'collector' LIMIT 1`,
    );
    const collectorRoleId = roleRows[0]?.role_id;
    if (!collectorRoleId) throw new Error('collector role not found.');

    const { rows: methods } = await client.query(
      `SELECT payment_method_id, LOWER(method_name) AS name FROM payment_methods ORDER BY payment_method_id ASC`,
    );
    const cashMethod = methods.find((m) => m.name === 'cash') || methods[0];
    if (!cashMethod) throw new Error('No payment_methods found.');

    const { rows: branches } = await client.query(
      `SELECT id, name FROM branches WHERE status = 'Active' ORDER BY id ASC`,
    );

    const today = manilaToday();
    const seeded = [];

    for (const branch of branches) {
      const email = `collector.standby.b${branch.id}@corvexph.site`;
      const existing = await client.query(
        `SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
        [email],
      );

      let userId = existing.rows[0]?.id;
      if (!userId) {
        const ins = await client.query(
          `INSERT INTO users (
             first_name, last_name, email, password_hash, role_id, branch_id, status
           ) VALUES (
             'Miguel', 'Santos', $1, $2, $3, $4, 'Active'
           )
           RETURNING id`,
          [email, SEED_PASSWORD_HASH, collectorRoleId, branch.id],
        );
        userId = ins.rows[0].id;
      } else {
        await client.query(
          `UPDATE users SET status = 'Active', branch_id = $1, role_id = $2, updated_at = NOW() WHERE id = $3`,
          [branch.id, collectorRoleId, userId],
        );
      }

      // Assign 2 active territories in this branch to Miguel Santos.
      const { rows: territories } = await client.query(
        `SELECT territory_id, territory_name, municipality_name, barangay_name, latitude, longitude
         FROM territories
         WHERE branch_id = $1
         ORDER BY territory_id ASC
         LIMIT 2`,
        [branch.id],
      );
      for (const t of territories) {
        await client.query(
          `INSERT INTO territory_assignments (territory_id, user_id)
           VALUES ($1, $2)
           ON CONFLICT (territory_id, user_id) DO NOTHING`,
          [t.territory_id, userId],
        );
      }

      const { rows: agents } = await client.query(
        `SELECT u.id
         FROM users u
         JOIN roles r ON r.role_id = u.role_id
         WHERE r.slug = 'sales_staff' AND u.branch_id = $1 AND u.status = 'Active'
         ORDER BY u.id ASC`,
        [branch.id],
      );

      // Ensure 3 portfolio customers in his territories with active balances & invoices for SAW.
      const customerIds = [];
      for (let i = 0; i < PROFILES.length; i += 1) {
        const p = PROFILES[i];
        const code = `UNAS-B${branch.id}-${String(i + 1).padStart(2, '0')}`;
        const territory = territories[i % Math.max(territories.length, 1)] || null;
        const agentId = agents[i % Math.max(agents.length, 1)]?.id || null;
        const phone = `0917${String(branch.id).padStart(2, '0')}88${String(100 + i).padStart(3, '0')}`;
        const address = territory
          ? `Purok ${i + 2}, ${territory.barangay_name || 'Poblacion'}, ${territory.municipality_name || branch.name}`
          : `Purok ${i + 2}, Poblacion, ${branch.name}`;

        const existingCust = await client.query(
          `SELECT customer_id FROM customers WHERE customer_code = $1 LIMIT 1`,
          [code],
        );
        let customerId = existingCust.rows[0]?.customer_id;
        if (!customerId) {
          const ins = await client.query(
            `INSERT INTO customers (
               customer_code, branch_id, first_name, middle_name, last_name,
               address, contact_phone, territory_id, assigned_sales_agent_id,
               account_manager_id, latitude, longitude, status
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, $7, $8, $9,
               $10, $11, $12, 'Active'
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
              userId,
              territory?.latitude || null,
              territory?.longitude || null,
            ],
          );
          customerId = ins.rows[0].customer_id;
        } else {
          await client.query(
            `UPDATE customers
             SET account_manager_id = $1,
                 territory_id = COALESCE($2, territory_id),
                 latitude = COALESCE(latitude, $3),
                 longitude = COALESCE(longitude, $4),
                 status = 'Active',
                 updated_at = NOW()
             WHERE customer_id = $5`,
            [userId, territory?.territory_id || null, territory?.latitude || null, territory?.longitude || null, customerId],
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
              dateShift(-p.daysAgo),
              dateShift(p.dueInDays),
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

        customerIds.push(customerId);
      }

      // Ensure no route is assigned for today so Collector Dispatch shows "No Route" / Available.
      await client.query(
        `DELETE FROM field_visits WHERE user_id = $1 AND scheduled_date = $2::date`,
        [userId, today],
      );

      seeded.push({
        branch: branch.name,
        userId,
        name: 'Miguel Santos',
        email,
        zones: territories.map((t) => t.territory_name),
        portfolio: customerIds.length,
        todayRoute: 'No Route',
      });
    }

    await backfillMissingInstallmentSchedules(client);
    await client.query('COMMIT');

    const saw = await ensureSawResultsFreshForManilaDate(pool, { force: true });
    console.log(JSON.stringify({ ok: true, today, saw, collectors: seeded }, null, 2));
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
