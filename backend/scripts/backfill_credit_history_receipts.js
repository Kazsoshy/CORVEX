/**
 * Idempotent backfill: creates missing `collection_payment` and `digital_receipts`
 * rows for `credit_history` entries whose `collection_id` is NULL (e.g. seeded
 * sales-year payments), then links `credit_history.collection_id` so Receipt #,
 * Payment Method, and Received By display in Payments & Ledger.
 */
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

async function run() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: methods } = await client.query(
      `SELECT payment_method_id, LOWER(method_name) AS name FROM payment_methods`,
    );
    const cashMethod = methods.find((m) => m.name === 'cash') || methods[0];
    const gcashMethod = methods.find((m) => m.name.includes('gcash')) || cashMethod;
    if (!cashMethod) {
      throw new Error('No payment_methods rows found.');
    }

    const { rows: missing } = await client.query(`
      SELECT
        ch.credit_id,
        ch.customer_id,
        ch.sales_id,
        ch.payment_amount,
        ch.transaction_date::text AS transaction_date,
        c.branch_id,
        c.account_manager_id,
        c.assigned_sales_agent_id,
        si.invoice_number,
        si.pay_type,
        si.spot_cash_settlement,
        si.sales_agent_id
      FROM credit_history ch
      JOIN customers c ON c.customer_id = ch.customer_id
      LEFT JOIN sales_invoices si ON si.sales_invoices_id = ch.sales_id
      WHERE ch.collection_id IS NULL
        AND COALESCE(ch.payment_amount, 0) > 0
      ORDER BY ch.credit_id ASC
    `);

    const { rows: fallbackUsers } = await client.query(
      `SELECT id, branch_id FROM users WHERE status = 'Active' ORDER BY id ASC`,
    );
    const fallbackByBranch = new Map();
    for (const u of fallbackUsers) {
      if (u.branch_id && !fallbackByBranch.has(u.branch_id)) {
        fallbackByBranch.set(u.branch_id, u.id);
      }
    }
    const anyUserId = fallbackUsers[0]?.id || 1;

    let backfilled = 0;
    for (const row of missing) {
      const receiptNumber = `SAY-RCP-${String(row.credit_id).padStart(6, '0')}`;
      const shortReceipt = `SAYR${String(row.credit_id).padStart(6, '0')}`;
      const isGcash = row.spot_cash_settlement === 'gcash_recorded';
      const methodId = isGcash ? gcashMethod.payment_method_id : cashMethod.payment_method_id;
      const isSpotCash = row.pay_type === 'full';
      const collectorId = isSpotCash
        ? (row.sales_agent_id || row.assigned_sales_agent_id || fallbackByBranch.get(row.branch_id) || anyUserId)
        : (row.account_manager_id || row.sales_agent_id || row.assigned_sales_agent_id || fallbackByBranch.get(row.branch_id) || anyUserId);
      const notes = isSpotCash
        ? `Spot Cash payment for ${row.invoice_number || `sale #${row.sales_id}`}`
        : `Installment payment for ${row.invoice_number || `sale #${row.sales_id}`}`;
      const payDate = row.transaction_date || new Date().toISOString().slice(0, 10);

      const { rows: existingPay } = await client.query(
        `SELECT collectionpayment_id FROM collection_payment WHERE receipt_number = $1 LIMIT 1`,
        [receiptNumber],
      );

      let collectionId = existingPay[0]?.collectionpayment_id;
      if (!collectionId) {
        const { rows: inserted } = await client.query(
          `INSERT INTO collection_payment (
             receipt_number, customer_id, collector_id, branch_id,
             amount, payment_date, payment_time, payment_method_id,
             status, notes, created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4,
             $5::numeric, $6::date, '10:00:00', $7,
             'Completed', $8, ($6::date + TIME '10:00:00')::timestamp, ($6::date + TIME '10:00:00')::timestamp
           )
           RETURNING collectionpayment_id`,
          [
            receiptNumber,
            row.customer_id,
            collectorId,
            row.branch_id,
            row.payment_amount,
            payDate,
            methodId,
            notes,
          ],
        );
        collectionId = inserted[0].collectionpayment_id;
      }

      await client.query(
        `INSERT INTO digital_receipts (collection_id, receipt_number, receipt_date, generated_by)
         VALUES ($1, $2, ($3::date + TIME '10:00:00')::timestamp, $4)
         ON CONFLICT (receipt_number) DO NOTHING`,
        [collectionId, shortReceipt, payDate, collectorId],
      );

      await client.query(
        `UPDATE credit_history SET collection_id = $1 WHERE credit_id = $2`,
        [collectionId, row.credit_id],
      );
      backfilled += 1;
    }

    // Reassign any previously backfilled installment SAY-RCP payments from sales agents
    // to the customer's assigned collector so Collector Collection History matches the BM ledger
    // for installment collections (while Spot Cash at sale stays with the sales agent).
    const reassignedPay = await client.query(`
      UPDATE collection_payment cp
      SET collector_id = c.account_manager_id,
          updated_at = NOW()
      FROM credit_history ch
      JOIN customers c ON c.customer_id = ch.customer_id
      LEFT JOIN sales_invoices si ON si.sales_invoices_id = ch.sales_id
      WHERE ch.collection_id = cp.collectionpayment_id
        AND cp.receipt_number LIKE 'SAY-RCP-%'
        AND COALESCE(si.pay_type, '') <> 'full'
        AND c.account_manager_id IS NOT NULL
        AND cp.collector_id IS DISTINCT FROM c.account_manager_id
    `);

    const reassignedReceipts = await client.query(`
      UPDATE digital_receipts dr
      SET generated_by = cp.collector_id
      FROM collection_payment cp
      WHERE dr.collection_id = cp.collectionpayment_id
        AND cp.receipt_number LIKE 'SAY-RCP-%'
        AND dr.generated_by IS DISTINCT FROM cp.collector_id
    `);

    await client.query('COMMIT');
    console.log(JSON.stringify({
      ok: true,
      backfilled,
      reassignedPayments: reassignedPay.rowCount,
      reassignedReceipts: reassignedReceipts.rowCount,
    }));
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
