/**
 * Convert existing open full-pay invoices that are NOT Spot Cash pickups
 * into installment so Today's Route shows Installment instead of Balance due.
 * Leaves awaiting_pickup / collected / gcash_recorded Spot Cash untouched.
 *
 * Usage:
 *   node backend/scripts/fix_demo_balance_due_to_installment.js --schedules-only [--apply]
 *     Adds missing installment schedules from each invoice's stored terms. Dry run without --apply.
 *   node backend/scripts/fix_demo_balance_due_to_installment.js --follow-ups-only [--apply]
 *     Sends open refusal reports that have no follow-up reason to BM review.
 *   node backend/scripts/fix_demo_balance_due_to_installment.js --convert-full-pay
 *     Rewrites open full-pay invoices as installment invoices.
 */
import pkg from 'pg';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { calculateSalesPricing } from '../lib/salesPricingPolicy.js';
import { manilaDateString } from '../lib/sawCollection.js';
import { backfillMissingInstallmentSchedules } from '../lib/collectionInstallmentTerms.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const { Pool } = pkg;

function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function assertLocalGate() {
  const host = String(process.env.DB_HOST || '').toLowerCase();
  const name = String(process.env.DB_NAME || '');
  const env = String(process.env.NODE_ENV || 'development').toLowerCase();
  if (!['localhost', '127.0.0.1'].includes(host) || name !== 'corvex' || env === 'production') {
    throw new Error(`Refusing: host=${host} db=${name} env=${env}`);
  }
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
  let converted = 0;
  try {
    await client.query('BEGIN');

    if (process.argv.includes('--schedules-only')) {
      const apply = process.argv.includes('--apply');
      const result = await backfillMissingInstallmentSchedules(client, { dryRun: !apply });
      await client.query(apply ? 'COMMIT' : 'ROLLBACK');
      console.log(`${apply ? 'Created' : 'Would create'} schedules for ${result.created.length} invoice(s).`);
      if (result.created.length) console.log(result.created.join(', '));
      if (result.skipped.length) console.log(`Skipped (missing term or due date): ${result.skipped.join(', ')}`);
      return;
    }
    if (process.argv.includes('--follow-ups-only')) {
      const apply = process.argv.includes('--apply');
      const result = await client.query(
        `UPDATE field_activity_reports f
         SET follow_up_reason = 'bm_review', updated_at = CURRENT_TIMESTAMP
         WHERE f.customer_id IS NOT NULL
           AND f.follow_up_reason IS NULL
           AND f.follow_up_status = 'open'
           AND COALESCE(f.is_superseded, false) = false
           AND f.activity_type IN ('Customer Refused', 'No Payment', 'Payment Dispute')
           AND NOT EXISTS (
             SELECT 1 FROM field_activity_reports o
             WHERE o.customer_id = f.customer_id
               AND o.report_id <> f.report_id
               AND o.follow_up_status = 'open'
               AND COALESCE(o.is_superseded, false) = false
               AND (o.follow_up_reason IS NOT NULL OR o.report_id > f.report_id)
           )
         RETURNING f.report_id`
      );
      await client.query(apply ? 'COMMIT' : 'ROLLBACK');
      console.log(`${apply ? 'Set' : 'Would set'} bm_review on ${result.rowCount} refusal report(s).`);
      return;
    }
    if (!process.argv.includes('--convert-full-pay')) {
      await client.query('ROLLBACK');
      console.log('No mode selected. Use --schedules-only, --follow-ups-only, or --convert-full-pay.');
      return;
    }

    const open = await client.query(
      `SELECT si.sales_invoices_id,
              si.invoice_number,
              COALESCE(si.original_total_amount, si.final_obligation, si.total_amount)::float AS original_total,
              si.invoices_date::text AS invoices_date,
              COALESCE(si.first_due_date, si.due_date, si.invoices_date)::text AS first_due
       FROM sales_invoices si
       LEFT JOIN (
         SELECT sales_id, COALESCE(SUM(payment_amount), 0) AS paid
         FROM credit_history
         WHERE sales_id IS NOT NULL
         GROUP BY sales_id
       ) ip ON ip.sales_id = si.sales_invoices_id
       WHERE si.pay_type = 'full'
         AND si.status IN ('Confirmed', 'Pending Review')
         AND COALESCE(si.spot_cash_settlement, '') NOT IN (
           'awaiting_pickup', 'gcash_recorded', 'collected'
         )
         AND COALESCE(ip.paid, 0) < COALESCE(si.final_obligation, si.total_amount, 0)`
    );

    for (const row of open.rows) {
      const original = money(row.original_total);
      if (original < 1000) continue;
      const pricing = calculateSalesPricing({
        total: original,
        arrangement: 'installment',
        invoiceDate: String(row.invoices_date || asOf).slice(0, 10),
        firstDueDate: String(row.first_due || asOf).slice(0, 10),
      });
      if (pricing.error) {
        console.warn(`Skip ${row.invoice_number}: ${pricing.error}`);
        continue;
      }

      await client.query(
        `UPDATE sales_invoices
         SET pay_type = 'installment',
             payment_arrangement = 'installment',
             term_months = $2,
             monthly_amount = $3,
             first_due_date = COALESCE(first_due_date, due_date, invoices_date),
             original_total_amount = COALESCE(original_total_amount, total_amount),
             final_obligation = COALESCE(final_obligation, total_amount),
             discount_rate = 0,
             discount_amount = 0,
             notes = CASE
               WHEN notes IS NULL OR BTRIM(notes) = '' THEN $4
               ELSE notes || E'\\n' || $4
             END,
             updated_at = CURRENT_TIMESTAMP
         WHERE sales_invoices_id = $1`,
        [
          row.sales_invoices_id,
          pricing.termMonths,
          pricing.monthlyAmount,
          'Converted demo Balance due → Installment (Spot Cash is pickup-only).',
        ]
      );

      await client.query(
        `DELETE FROM sales_invoice_installments WHERE invoice_id = $1`,
        [row.sales_invoices_id]
      );
      for (const installment of pricing.schedule || []) {
        await client.query(
          `INSERT INTO sales_invoice_installments
             (invoice_id, installment_number, due_date, scheduled_amount)
           VALUES ($1, $2, $3::date, $4)`,
          [
            row.sales_invoices_id,
            installment.installmentNumber,
            installment.dueDate || row.first_due,
            installment.amount,
          ]
        );
      }
      converted += 1;
      console.log(`  ${row.invoice_number} → installment ${pricing.termMonths} mo @ ₱${pricing.monthlyAmount}`);
    }

    await client.query('COMMIT');
    console.log(`Converted ${converted} open full-pay (non Spot Cash) invoice(s) to installment.`);
    console.log('Refresh Today\'s Route — Payment should show Installment except Spot Cashdemo.');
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
