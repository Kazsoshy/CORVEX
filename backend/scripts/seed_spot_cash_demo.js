/**
 * Idempotent demo: one Spot Cash Cash pickup on today's collector route.
 * Payment column shows Spot Cash; Cancel Spot Cash / No Payment cancels the sale.
 *
 * Usage: npm run seed:spot-cash-demo
 */
import pkg from 'pg';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { manilaDateString } from '../lib/sawCollection.js';
import {
  chargeCustomerForSale,
  reverseCustomerSaleCharge,
} from '../lib/salesInvoiceWrite.js';
import { insertStockMovement, upsertBranchInventoryStock } from '../lib/branchInventoryStock.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const { Pool } = pkg;

const DEMO_CODE = 'SC-DEMO-001';
const DEMO_FIRST = 'Spot';
const DEMO_LAST = 'Cashdemo';

function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function assertLocalGate() {
  const host = String(process.env.DB_HOST || '').toLowerCase();
  const name = String(process.env.DB_NAME || '');
  const env = String(process.env.NODE_ENV || 'development').toLowerCase();
  if (!['localhost', '127.0.0.1'].includes(host) || name !== 'corvex' || env === 'production') {
    throw new Error(`Refusing to seed: host=${host} db=${name} env=${env}`);
  }
}

async function nextInvoiceNumber(client) {
  const year = new Date().getFullYear();
  const prefix = `INV-${year}-`;
  const result = await client.query(
    `SELECT invoice_number
     FROM sales_invoices
     WHERE invoice_number LIKE $1
     ORDER BY sales_invoices_id DESC
     LIMIT 1`,
    [`${prefix}%`]
  );
  let nextSeq = 1;
  if (result.rows[0]?.invoice_number) {
    const suffix = result.rows[0].invoice_number.slice(prefix.length);
    const parsed = Number.parseInt(suffix, 10);
    if (Number.isFinite(parsed)) nextSeq = parsed + 1;
  }
  return `${prefix}${String(nextSeq).padStart(5, '0')}`;
}

async function main() {
  assertLocalGate();
  if (!process.env.DB_PASSWORD) {
    console.error('DB_PASSWORD is not set.');
    process.exit(1);
  }

  const pool = new Pool({
    user: process.env.DB_USER || 'postgres',
    host: process.env.DB_HOST || 'localhost',
    database: process.env.DB_NAME || 'corvex',
    password: process.env.DB_PASSWORD,
    port: Number(process.env.DB_PORT) || 5432,
  });

  const client = await pool.connect();
  const asOf = manilaDateString();
  try {
    await client.query('BEGIN');

    const branchRes = await client.query(
      `SELECT id, latitude::float AS lat, longitude::float AS lon
       FROM branches WHERE name ILIKE '%Davao%' ORDER BY id LIMIT 1`
    );
    const branch = branchRes.rows[0];
    if (!branch) throw new Error('No Davao branch found.');

    const collectorRes = await client.query(
      `SELECT u.id, u.email,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.full_name, u.email) AS name
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
       WHERE r.slug = 'collector' AND u.branch_id = $1 AND u.status = 'Active'
       ORDER BY u.id
       LIMIT 1`,
      [branch.id]
    );
    const collector = collectorRes.rows[0];
    if (!collector) throw new Error('No active collector on branch.');

    const salesRes = await client.query(
      `SELECT u.id FROM users u
       JOIN roles r ON r.role_id = u.role_id
       WHERE r.slug = 'sales_staff' AND u.branch_id = $1 AND u.status = 'Active'
       ORDER BY u.id LIMIT 1`,
      [branch.id]
    );
    const salesAgentId = salesRes.rows[0]?.id;
    if (!salesAgentId) throw new Error('No active sales agent on branch.');

    const cashMethod = await client.query(
      `SELECT payment_method_id FROM payment_methods
       WHERE LOWER(TRIM(method_name)) = 'cash' AND status = 'Active'
       ORDER BY payment_method_id LIMIT 1`
    );
    const paymentMethodId = cashMethod.rows[0]?.payment_method_id;
    if (!paymentMethodId) throw new Error('Cash payment method missing.');

    const productRes = await client.query(
      `SELECT id, unit_price::float AS unit_price, name
       FROM products WHERE COALESCE(status, 'Active') = 'Active' ORDER BY id LIMIT 1`
    );
    const product = productRes.rows[0];
    if (!product) throw new Error('No active product.');
    const total = money(product.unit_price);

    let customerId;
    const existingCust = await client.query(
      `SELECT customer_id FROM customers WHERE customer_code = $1 LIMIT 1`,
      [DEMO_CODE]
    );
    if (existingCust.rows.length) {
      customerId = existingCust.rows[0].customer_id;
      await client.query(
        `UPDATE customers
         SET first_name = $2,
             last_name = $3,
             contact_phone = $4,
             address = $5,
             latitude = $6,
             longitude = $7,
             account_manager_id = $8,
             branch_id = $9,
             status = 'Active',
             updated_at = CURRENT_TIMESTAMP
         WHERE customer_id = $1`,
        [
          customerId,
          DEMO_FIRST,
          DEMO_LAST,
          '09171234567',
          '12 Spot Cash Demo St, Matina, Davao City',
          7.0485,
          125.588,
          collector.id,
          branch.id,
        ]
      );
    } else {
      const ins = await client.query(
        `INSERT INTO customers (
           customer_code, first_name, last_name, contact_phone, address,
           latitude, longitude, account_manager_id, branch_id, status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Active')
         RETURNING customer_id`,
        [
          DEMO_CODE,
          DEMO_FIRST,
          DEMO_LAST,
          '09171234567',
          '12 Spot Cash Demo St, Matina, Davao City',
          7.0485,
          125.588,
          collector.id,
          branch.id,
        ]
      );
      customerId = ins.rows[0].customer_id;
    }

    await client.query(
      `INSERT INTO customer_activity (customer_id, outstanding_balance, purchase_volume)
       VALUES ($1, 0, 0)
       ON CONFLICT (customer_id) DO NOTHING`,
      [customerId]
    );

    // Reuse open demo pickup if still awaiting collection today.
    const open = await client.query(
      `SELECT si.sales_invoices_id, si.invoice_number, si.total_amount::float AS total_amount,
              fv.visit_id
       FROM sales_invoices si
       LEFT JOIN field_visits fv
         ON fv.sales_invoice_id = si.sales_invoices_id
        AND fv.scheduled_date = $2::date
        AND fv.visit_type = 'Collection'
       WHERE si.customer_id = $1
         AND si.pay_type = 'full'
         AND si.spot_cash_settlement = 'awaiting_pickup'
         AND si.status IN ('Pending Review', 'Confirmed')
       ORDER BY si.sales_invoices_id DESC
       LIMIT 1`,
      [customerId, asOf]
    );

    if (open.rows[0]) {
      const row = open.rows[0];
      let visitId = row.visit_id;
      if (!visitId) {
        const visit = await client.query(
          `INSERT INTO field_visits (
             customer_id, user_id, visit_type, scheduled_date, status, sales_invoice_id
           ) VALUES ($1,$2,'Collection',$3::date,'Pending',$4)
           RETURNING visit_id`,
          [customerId, collector.id, asOf, row.sales_invoices_id]
        );
        visitId = visit.rows[0].visit_id;
        await client.query(
          `UPDATE sales_invoices
           SET spot_cash_pickup_visit_id = $1, updated_at = CURRENT_TIMESTAMP
           WHERE sales_invoices_id = $2`,
          [visitId, row.sales_invoices_id]
        );
      } else {
        await client.query(
          `UPDATE field_visits
           SET user_id = $1, status = 'Pending', updated_at = CURRENT_TIMESTAMP
           WHERE visit_id = $2`,
          [collector.id, visitId]
        );
        await client.query(
          `UPDATE sales_invoices
           SET spot_cash_pickup_visit_id = $1, updated_at = CURRENT_TIMESTAMP
           WHERE sales_invoices_id = $2`,
          [visitId, row.sales_invoices_id]
        );
      }
      await client.query('COMMIT');
      console.log('Spot Cash demo stop ready (reused):');
      console.log(`  Collector: ${collector.email} (${collector.name})`);
      console.log(`  Customer:  ${DEMO_FIRST} ${DEMO_LAST} (${DEMO_CODE}) id=${customerId}`);
      console.log(`  Invoice:   ${row.invoice_number} ₱${money(row.total_amount).toFixed(2)} awaiting_pickup`);
      console.log(`  Visit:     #${visitId} on ${asOf}`);
      console.log('Open Today\'s Route as that collector — Payment = Spot Cash; Cancel Spot Cash cancels the sale.');
      return;
    }

    // Close any stale awaiting demo invoices so re-seed stays clean.
    const stale = await client.query(
      `SELECT sales_invoices_id, invoice_number, total_amount::float AS total_amount, branch_id
       FROM sales_invoices
       WHERE customer_id = $1
         AND pay_type = 'full'
         AND spot_cash_settlement = 'awaiting_pickup'
         AND status IN ('Pending Review', 'Confirmed')`,
      [customerId]
    );
    for (const inv of stale.rows) {
      const items = await client.query(
        `SELECT product_id, quantity FROM sales_invoice_items WHERE invoices_id = $1`,
        [inv.sales_invoices_id]
      );
      for (let i = 0; i < items.rows.length; i += 1) {
        const item = items.rows[i];
        await upsertBranchInventoryStock(client, {
          branchId: inv.branch_id,
          productId: item.product_id,
          delta: Number(item.quantity),
        });
        await insertStockMovement(client, {
          performedBy: collector.id,
          productId: item.product_id,
          branchId: inv.branch_id,
          quantity: Number(item.quantity),
          type: 'Sale Reversal',
          movementRef: `REV-SC-SEED-${inv.invoice_number}-${item.product_id}-${i + 1}`,
          movementDate: asOf,
        });
      }
      await reverseCustomerSaleCharge(client, {
        customerId,
        amount: inv.total_amount,
      });
      await client.query(
        `UPDATE sales_invoices
         SET status = 'Cancelled',
             spot_cash_settlement = NULL,
             review_note = 'Replaced by seed_spot_cash_demo',
             updated_at = CURRENT_TIMESTAMP
         WHERE sales_invoices_id = $1`,
        [inv.sales_invoices_id]
      );
      await client.query(
        `DELETE FROM field_visits
         WHERE sales_invoice_id = $1
           AND status <> 'Completed'`,
        [inv.sales_invoices_id]
      );
    }

    const invoiceNumber = await nextInvoiceNumber(client);
    const inv = await client.query(
      `INSERT INTO sales_invoices (
         invoice_number, customer_id, sales_agent_id, branch_id,
         invoices_date, due_date, pay_type, payment_method_id,
         total_amount, final_obligation, original_total_amount,
         status, spot_cash_settlement, notes, payment_arrangement
       ) VALUES (
         $1,$2,$3,$4,$5::date,$5::date,'full',$6,
         $7,$7,$7,
         'Confirmed','awaiting_pickup',$8,'full'
       )
       RETURNING sales_invoices_id, invoice_number`,
      [
        invoiceNumber,
        customerId,
        salesAgentId,
        branch.id,
        asOf,
        paymentMethodId,
        total,
        'Spot Cash Cash — awaiting same-day collector pickup. (seed_spot_cash_demo)',
      ]
    );
    const invoiceId = inv.rows[0].sales_invoices_id;

    await client.query(
      `INSERT INTO sales_invoice_items (invoices_id, product_id, quantity, unit_price, line_total)
       VALUES ($1,$2,1,$3,$3)`,
      [invoiceId, product.id, total]
    );

    await upsertBranchInventoryStock(client, {
      branchId: branch.id,
      productId: product.id,
      delta: -1,
    });
    await insertStockMovement(client, {
      performedBy: salesAgentId,
      productId: product.id,
      branchId: branch.id,
      quantity: -1,
      type: 'Sale Deduction',
      movementRef: `SALE-${invoiceNumber}-${product.id}-1`,
      movementDate: asOf,
    });

    await chargeCustomerForSale(client, {
      customerId,
      amount: total,
      purchaseAmount: total,
    });

    await client.query(
      `DELETE FROM field_visits
       WHERE customer_id = $1
         AND scheduled_date = $2::date
         AND sales_invoice_id IS NOT NULL
         AND status <> 'Completed'`,
      [customerId, asOf]
    );

    const visit = await client.query(
      `INSERT INTO field_visits (
         customer_id, user_id, visit_type, scheduled_date, status, sales_invoice_id
       ) VALUES ($1,$2,'Collection',$3::date,'Pending',$4)
       RETURNING visit_id`,
      [customerId, collector.id, asOf, invoiceId]
    );
    const visitId = visit.rows[0].visit_id;

    await client.query(
      `UPDATE sales_invoices
       SET spot_cash_pickup_visit_id = $1, updated_at = CURRENT_TIMESTAMP
       WHERE sales_invoices_id = $2`,
      [visitId, invoiceId]
    );

    await client.query('COMMIT');
    console.log('Spot Cash demo stop ready:');
    console.log(`  Collector: ${collector.email} (${collector.name})`);
    console.log(`  Customer:  ${DEMO_FIRST} ${DEMO_LAST} (${DEMO_CODE}) id=${customerId}`);
    console.log(`  Invoice:   ${inv.rows[0].invoice_number} ₱${total.toFixed(2)} awaiting_pickup`);
    console.log(`  Visit:     #${visitId} on ${asOf}`);
    console.log('Open Today\'s Route as that collector — Payment = Spot Cash; Cancel Spot Cash cancels the sale.');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    console.error(err.message || err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
