/**
 * Read-only data quality audit for CORVEX.
 * Usage: node backend/scripts/audit_data_quality.js
 */
import pkg from 'pg';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { LONG_OVERDUE_DAYS, OPEN_OVERDUE_CTE } from '../lib/customerStanding.js';
import { loadOverdueExplanations } from '../lib/branchReports.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

const { Pool } = pkg;
const pool = new Pool({
  user: process.env.DB_USER,
  host: process.env.DB_HOST,
  database: process.env.DB_NAME,
  password: process.env.DB_PASSWORD,
  port: Number(process.env.DB_PORT),
});

function section(title) {
  console.log(`\n=== ${title} ===`);
}

try {
  section('Sample branches');
  const branches = await pool.query(
    `SELECT id, name, address, phone, email, status, region
     FROM branches ORDER BY name LIMIT 10`
  );
  console.table(branches.rows);

  section('Duplicate branch names');
  const dupBranches = await pool.query(
    `SELECT name, COUNT(*)::int AS c FROM branches GROUP BY name HAVING COUNT(*) > 1`
  );
  console.log(dupBranches.rows.length ? dupBranches.rows : 'none');

  section('Placeholder-looking branch addresses');
  const placeholders = await pool.query(
    `SELECT id, name, address, phone, email
     FROM branches
     WHERE address ILIKE '100 Main Ave%'
        OR address ILIKE '%Seed Street%'
     ORDER BY id`
  );
  console.log(`count=${placeholders.rows.length}`);
  console.table(placeholders.rows.slice(0, 8));

  section('Branch email validation');
  const badEmail = await pool.query(
    `SELECT id, name, email FROM branches
     WHERE email IS NULL OR TRIM(email) = ''
        OR email !~ '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$'`
  );
  console.log(badEmail.rows.length ? badEmail.rows : 'all ok');

  section('Branch phone patterns');
  const phones = await pool.query(
    `SELECT phone, COUNT(*)::int AS c FROM branches GROUP BY phone ORDER BY c DESC LIMIT 15`
  );
  console.table(phones.rows);

  section('Same phone on multiple branches');
  const dupPhone = await pool.query(
    `SELECT phone, COUNT(*)::int AS c FROM branches
     WHERE phone IS NOT NULL AND TRIM(phone) <> ''
     GROUP BY phone HAVING COUNT(*) > 1`
  );
  console.log(dupPhone.rows.length ? dupPhone.rows : 'none');

  section('Branch status distribution');
  const statuses = await pool.query(
    `SELECT status, COUNT(*)::int AS c FROM branches GROUP BY status`
  );
  console.table(statuses.rows);

  section('Users missing email or phone');
  const users = await pool.query(
    `SELECT COUNT(*) FILTER (WHERE email IS NULL OR TRIM(email) = '')::int AS missing_email,
            COUNT(*) FILTER (WHERE phone IS NULL OR TRIM(phone) = '')::int AS missing_phone,
            COUNT(*)::int AS total
     FROM users`
  );
  console.table(users.rows);

  section('Duplicate user emails');
  const dupUsers = await pool.query(
    `SELECT email, COUNT(*)::int AS c FROM users
     WHERE email IS NOT NULL GROUP BY email HAVING COUNT(*) > 1`
  );
  console.log(dupUsers.rows.length ? dupUsers.rows : 'none');

  section('Customers placeholder addresses / phones');
  const cust = await pool.query(
    `SELECT COUNT(*) FILTER (WHERE address ILIKE '%Seed Street%')::int AS seed_street,
            COUNT(*) FILTER (WHERE portal_email ILIKE '%@example.ph')::int AS example_email,
            COUNT(*) FILTER (WHERE contact_phone IS NULL OR TRIM(contact_phone) = '')::int AS missing_phone,
            COUNT(*)::int AS total
     FROM customers`
  );
  console.table(cust.rows);

  section('Orphan-ish FK checks (counts)');
  const orphans = await pool.query(`
    SELECT
      (SELECT COUNT(*)::int FROM customers c
         LEFT JOIN branches b ON b.id = c.branch_id WHERE c.branch_id IS NOT NULL AND b.id IS NULL) AS customers_bad_branch,
      (SELECT COUNT(*)::int FROM users u
         LEFT JOIN branches b ON b.id = u.branch_id WHERE u.branch_id IS NOT NULL AND b.id IS NULL) AS users_bad_branch,
      (SELECT COUNT(*)::int FROM sales_invoices s
         LEFT JOIN customers c ON c.customer_id = s.customer_id WHERE c.customer_id IS NULL) AS invoices_bad_customer,
      (SELECT COUNT(*)::int FROM collection_payment p
         LEFT JOIN customers c ON c.customer_id = p.customer_id WHERE c.customer_id IS NULL) AS payments_bad_customer
  `);
  console.table(orphans.rows);

  section('Invoice / payment status values');
  const invStatus = await pool.query(
    `SELECT status, COUNT(*)::int AS c FROM sales_invoices GROUP BY status ORDER BY c DESC`
  );
  console.table(invStatus.rows);
  const payStatus = await pool.query(
    `SELECT status, COUNT(*)::int AS c FROM collection_payment GROUP BY status ORDER BY c DESC`
  );
  console.table(payStatus.rows);

  const report = async (title, sql, params = []) => {
    section(title);
    const { rows } = await pool.query(sql, params);
    console.log(`count=${rows.length}`);
    if (rows.length) console.table(rows.slice(0, 15));
    return rows;
  };

  await report('Customer balance differs from invoices minus payments', `
    WITH inv AS (
      SELECT customer_id, SUM(COALESCE(final_obligation, total_amount)) AS total
      FROM sales_invoices WHERE status IN ('Confirmed', 'Pending Review') GROUP BY customer_id
    ), pay AS (
      SELECT customer_id, SUM(payment_amount) AS total FROM credit_history GROUP BY customer_id
    )
    SELECT c.customer_id, c.customer_code, ca.outstanding_balance::float AS balance,
           COALESCE(inv.total, 0)::float AS invoiced, COALESCE(pay.total, 0)::float AS paid
    FROM customers c
    JOIN customer_activity ca ON ca.customer_id = c.customer_id
    LEFT JOIN inv ON inv.customer_id = c.customer_id
    LEFT JOIN pay ON pay.customer_id = c.customer_id
    WHERE ABS(COALESCE(ca.outstanding_balance, 0) - (COALESCE(inv.total, 0) - COALESCE(pay.total, 0))) > 1
    ORDER BY c.customer_id`);

  await report('Invoices due before the invoice date', `
    SELECT sales_invoices_id, invoice_number, invoices_date::text, due_date::text, pay_type
    FROM sales_invoices WHERE due_date < invoices_date ORDER BY sales_invoices_id`);

  await report('Open full-pay invoices that are not Spot Cash', `
    SELECT si.sales_invoices_id, si.invoice_number, si.due_date::text
    FROM sales_invoices si
    WHERE si.pay_type = 'full' AND si.status IN ('Confirmed', 'Pending Review')
      AND COALESCE(si.payment_arrangement, '') <> 'spot_cash'
      AND COALESCE((SELECT SUM(ch.payment_amount) FROM credit_history ch WHERE ch.sales_id = si.sales_invoices_id), 0)
          < COALESCE(si.final_obligation, si.total_amount)
    ORDER BY si.sales_invoices_id`);

  await report('Installment invoices without a schedule', `
    SELECT si.sales_invoices_id, si.invoice_number, si.term_months, si.due_date::text
    FROM sales_invoices si
    WHERE LOWER(COALESCE(si.pay_type, '')) IN ('installment', 'monthly')
      AND si.status IN ('Confirmed', 'Pending Review')
      AND NOT EXISTS (SELECT 1 FROM sales_invoice_installments i WHERE i.invoice_id = si.sales_invoices_id)
    ORDER BY si.sales_invoices_id`);

  await report('Installment schedules that do not total the invoice obligation', `
    SELECT si.sales_invoices_id, si.invoice_number,
           SUM(i.scheduled_amount)::float AS scheduled,
           (COALESCE(si.final_obligation, si.total_amount) - COALESCE(si.down_payment, 0))::float AS obligation
    FROM sales_invoices si
    JOIN sales_invoice_installments i ON i.invoice_id = si.sales_invoices_id
    GROUP BY si.sales_invoices_id
    HAVING ABS(SUM(i.scheduled_amount) - (COALESCE(si.final_obligation, si.total_amount) - COALESCE(si.down_payment, 0))) > 1`);

  await report('Completed payments missing from credit history', `
    SELECT cp.collectionpayment_id, cp.receipt_number, cp.customer_id, cp.amount::float
    FROM collection_payment cp
    WHERE cp.status = 'Completed'
      AND NOT EXISTS (SELECT 1 FROM credit_history ch WHERE ch.collection_id = cp.collectionpayment_id)
    ORDER BY cp.collectionpayment_id`);

  const overdue = await pool.query(`
    WITH ${OPEN_OVERDUE_CTE}
    SELECT oo.customer_id, c.customer_code, oo.days_overdue, c.account_manager_id
    FROM open_overdue oo JOIN customers c ON c.customer_id = oo.customer_id
    WHERE oo.days_overdue >= $1
    ORDER BY oo.days_overdue DESC`, [LONG_OVERDUE_DAYS]);
  const reasons = await loadOverdueExplanations(pool, overdue.rows.map((r) => r.customer_id));
  const missingReason = overdue.rows.filter((r) => !reasons.has(Number(r.customer_id)));
  section(`Long overdue accounts (${LONG_OVERDUE_DAYS}+ days) without a recorded reason`);
  console.log(`long_overdue=${overdue.rows.length} missing_reason=${missingReason.length}`);
  if (missingReason.length) console.table(missingReason);

  await report('Open collection reports without a follow-up reason', `
    SELECT report_id, customer_id, activity_type, follow_up_status
    FROM field_activity_reports
    WHERE customer_id IS NOT NULL AND follow_up_reason IS NULL
      AND follow_up_status = 'open' AND COALESCE(is_superseded, false) = false
      AND activity_type IN ('Promise to Pay', 'Customer Not Available', 'Customer Unavailable',
                            'Customer Refused', 'No Payment', 'Payment Dispute', 'Follow-up')
    ORDER BY report_id`);

  section('Purchase request types');
  console.table((await pool.query(
    `SELECT request_type, status, COUNT(*)::int AS c FROM purchase_requests GROUP BY 1, 2 ORDER BY 1, 2`
  )).rows);

  await report('Misclassified or incomplete referral records', `
    SELECT pr.request_id, pr.request_type, pr.status, pr.sales_agent_id, pr.referred_customer_id
    FROM purchase_requests pr
    WHERE (pr.request_type <> 'referral' AND (pr.referred_full_name IS NOT NULL OR pr.referred_customer_id IS NOT NULL))
       OR (pr.request_type = 'referral' AND (pr.referred_full_name IS NULL OR pr.referred_phone IS NULL
           OR pr.referred_address IS NULL OR pr.sales_agent_id IS NULL))
    ORDER BY pr.request_id`);

  section('Customer location and assignment summary');
  console.table((await pool.query(`
    SELECT COUNT(*)::int AS active,
      COUNT(*) FILTER (WHERE c.latitude IS NULL OR c.longitude IS NULL)::int AS missing_coords,
      COUNT(*) FILTER (WHERE c.latitude NOT BETWEEN -90 AND 90 OR c.longitude NOT BETWEEN -180 AND 180
        OR (ABS(c.latitude) < 0.001 AND ABS(c.longitude) < 0.001))::int AS invalid_coords,
      COUNT(*) FILTER (WHERE c.territory_id IS NULL)::int AS no_territory,
      COUNT(*) FILTER (WHERE c.account_manager_id IS NULL)::int AS no_collector,
      COUNT(*) FILTER (WHERE t.territory_id IS NOT NULL AND t.branch_id <> c.branch_id)::int AS territory_other_branch,
      COUNT(*) FILTER (WHERE t.barangay_name IS NOT NULL AND c.address_barangay IS NOT NULL
        AND LOWER(TRIM(t.barangay_name)) <> LOWER(TRIM(c.address_barangay)))::int AS barangay_mismatch,
      COUNT(*) FILTER (WHERE u.id IS NOT NULL AND u.branch_id IS DISTINCT FROM c.branch_id)::int AS collector_other_branch,
      COUNT(*) FILTER (WHERE c.account_manager_id IS NOT NULL AND c.territory_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM territory_assignments ta WHERE ta.user_id = c.account_manager_id AND ta.territory_id = c.territory_id
      ))::int AS outside_collector_zones
    FROM customers c
    LEFT JOIN territories t ON t.territory_id = c.territory_id
    LEFT JOIN users u ON u.id = c.account_manager_id
    WHERE c.status = 'Active'`)).rows);

  await report('Customer pins outside their territory radius', `
    SELECT c.customer_id, c.customer_code, t.territory_name, c.address_barangay,
      ROUND((6371000 * 2 * ASIN(SQRT(POWER(SIN(RADIANS((c.latitude - t.latitude) / 2)), 2)
        + COS(RADIANS(t.latitude)) * COS(RADIANS(c.latitude)) * POWER(SIN(RADIANS((c.longitude - t.longitude) / 2)), 2))))::numeric) AS meters
    FROM customers c JOIN territories t ON t.territory_id = c.territory_id
    WHERE c.status = 'Active' AND c.latitude IS NOT NULL AND t.latitude IS NOT NULL
      AND (6371000 * 2 * ASIN(SQRT(POWER(SIN(RADIANS((c.latitude - t.latitude) / 2)), 2)
        + COS(RADIANS(t.latitude)) * COS(RADIANS(c.latitude)) * POWER(SIN(RADIANS((c.longitude - t.longitude) / 2)), 2))))
        > COALESCE(t.radius_meters, 800)
    ORDER BY meters DESC`);
} finally {
  await pool.end();
}
