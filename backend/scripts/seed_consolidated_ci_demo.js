/**
 * Idempotent demo for controlled consolidated credit verification (CONTRA-02).
 *
 * Creates:
 * - Davao customer applying for credit (Pending CI for BM decide)
 * - Linked General Santos customer (same phone + verified ID) with unsettled / overdue balance
 *
 * Safe: additive only. Does not delete users or wipe tables.
 *
 * Usage (local):
 *   npm run seed:consolidated-ci
 *
 * Usage (deployed / non-localhost):
 *   CONFIRM_CONSOLIDATED_CI_SEED=YES npm run seed:consolidated-ci
 */
import { backfillMissingInstallmentSchedules } from '../lib/collectionInstallmentTerms.js';
import pkg from 'pg';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { chargeCustomerForSale } from '../lib/salesInvoiceWrite.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

const { Pool } = pkg;

if (!process.env.DB_PASSWORD) {
  console.error('DB_PASSWORD is not set. Add it to .env and retry.');
  process.exit(1);
}

const host = process.env.DB_HOST || 'localhost';
const isLocal = ['localhost', '127.0.0.1', '::1'].includes(host);
if (!isLocal && process.env.CONFIRM_CONSOLIDATED_CI_SEED !== 'YES') {
  console.error(
    'Refusing non-localhost seed. Set CONFIRM_CONSOLIDATED_CI_SEED=YES to run against a remote DB.'
  );
  process.exit(1);
}

const pool = new Pool({
  user: process.env.DB_USER || 'postgres',
  host,
  database: process.env.DB_NAME || 'corvex',
  password: process.env.DB_PASSWORD,
  port: Number(process.env.DB_PORT) || 5432,
});

/** Stable markers for idempotent re-runs. */
const MARKER = 'consolidated-ci-demo';
const SHARED_PHONE = '+63 917 555 0199';
const SHARED_ID = 'CONSOL-CI-ID-0199';
const DAVAO = {
  first_name: 'Consolci',
  middle_name: 'Demo',
  last_name: 'Davaoapplicant',
  code: 'CI-CONSOL-DAVAO',
};
const GENSAN = {
  first_name: 'Consolci',
  middle_name: 'Demo',
  last_name: 'Gensanlinked',
  code: 'CI-CONSOL-GENSAN',
};
const REQUESTED_LIMIT = 25000;
const LINKED_OUTSTANDING = 8750;

function money(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

async function branchByName(client, needle) {
  const r = await client.query(
    `SELECT id, name FROM branches
     WHERE name ILIKE $1 AND COALESCE(status, 'Active') = 'Active'
     ORDER BY id LIMIT 1`,
    [`%${needle}%`]
  );
  return r.rows[0] || null;
}

async function userByRoleBranch(client, roleSlug, branchId, preferredEmails = []) {
  if (preferredEmails.length) {
    const preferred = await client.query(
      `SELECT u.id, u.email, u.full_name, u.branch_id
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
       WHERE r.slug = $1
         AND u.status = 'Active'
         AND LOWER(u.email) = ANY($2::text[])
         AND ($3::int IS NULL OR u.branch_id = $3 OR $1 = 'operating_manager' OR $1 = 'super_admin')
       ORDER BY u.id
       LIMIT 1`,
      [roleSlug, preferredEmails.map((e) => e.toLowerCase()), branchId]
    );
    if (preferred.rows[0]) return preferred.rows[0];
  }
  const r = await client.query(
    `SELECT u.id, u.email, u.full_name, u.branch_id
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE r.slug = $1
       AND u.status = 'Active'
       AND ($2::int IS NULL OR u.branch_id = $2)
     ORDER BY u.id
     LIMIT 1`,
    [roleSlug, branchId]
  );
  return r.rows[0] || null;
}

async function upsertCustomer(client, {
  branchId,
  territoryId,
  profile,
  outstanding,
}) {
  const existing = await client.query(
    `SELECT customer_id FROM customers
     WHERE customer_code = $1
        OR (first_name = $2 AND last_name = $3 AND branch_id = $4)
     ORDER BY customer_id
     LIMIT 1`,
    [profile.code, profile.first_name, profile.last_name, branchId]
  );

  const address = profile.branchLabel === 'gensan'
    ? 'Pioneer Avenue, Lagao, General Santos City'
    : 'Quimpo Boulevard, Matina, Davao City';
  const barangay = profile.branchLabel === 'gensan' ? 'Lagao' : 'Matina';
  const city = profile.branchLabel === 'gensan' ? 'City of General Santos' : 'Davao City';
  const province = profile.branchLabel === 'gensan' ? 'General Santos City (HUC)' : 'Davao del Sur';
  const lat = profile.branchLabel === 'gensan' ? 6.1164 : 7.0731;
  const lng = profile.branchLabel === 'gensan' ? 125.1717 : 125.6128;

  let customerId;
  if (existing.rows[0]) {
    customerId = existing.rows[0].customer_id;
    await client.query(
      `UPDATE customers SET
         customer_code = $1,
         first_name = $2,
         middle_name = $3,
         last_name = $4,
         contact_phone = $5,
         id_number = $6,
         id_verification_status = 'Verified',
         id_type = COALESCE(id_type, 'PhilSys'),
         address = $7,
         address_barangay = $8,
         address_city = $9,
         address_province = $10,
         address_street = $11,
         latitude = $12,
         longitude = $13,
         territory_id = COALESCE($14, territory_id),
         status = 'Active',
         customer_type = 'Individual',
         phone_verification_status = 'Verified',
         updated_at = CURRENT_TIMESTAMP
       WHERE customer_id = $15`,
      [
        profile.code,
        profile.first_name,
        profile.middle_name,
        profile.last_name,
        SHARED_PHONE,
        SHARED_ID,
        address,
        barangay,
        city,
        province,
        address.split(',')[0].trim(),
        lat,
        lng,
        territoryId,
        customerId,
      ]
    );
  } else {
    const inserted = await client.query(
      `INSERT INTO customers (
         branch_id, customer_code, first_name, middle_name, last_name,
         contact_phone, id_number, id_verification_status, id_type,
         address, address_barangay, address_city, address_province, address_street,
         latitude, longitude, territory_id, status, customer_type, phone_verification_status
       ) VALUES (
         $1,$2,$3,$4,$5,
         $6,$7,'Verified','PhilSys',
         $8,$9,$10,$11,$12,
         $13,$14,$15,'Active','Individual','Verified'
       )
       RETURNING customer_id`,
      [
        branchId,
        profile.code,
        profile.first_name,
        profile.middle_name,
        profile.last_name,
        SHARED_PHONE,
        SHARED_ID,
        address,
        barangay,
        city,
        province,
        address.split(',')[0].trim(),
        lat,
        lng,
        territoryId,
      ]
    );
    customerId = inserted.rows[0].customer_id;
  }

  await client.query(
    `INSERT INTO customer_activity (customer_id, outstanding_balance, purchase_volume, last_collection_date, last_sales_visit)
     VALUES ($1, $2, $3, CURRENT_DATE - 20, CURRENT_DATE - 7)
     ON CONFLICT (customer_id) DO UPDATE
       SET outstanding_balance = EXCLUDED.outstanding_balance,
           purchase_volume = EXCLUDED.purchase_volume,
           updated_at = CURRENT_TIMESTAMP`,
    [customerId, money(outstanding), money(Math.max(outstanding * 2, 10000))]
  );

  return customerId;
}

async function ensureCreditInfo(client, customerId, { limit, dueDay, approvedBy }) {
  await client.query(
    `INSERT INTO customer_credit_info (
       customer_id, credit_limit, monthly_income, employment_status, credit_score,
       approved_by, approved_date, payment_due_day, created_at, updated_at
     ) VALUES ($1,$2,$3,'Self-employed',70,$4,CURRENT_DATE - 90,$5,NOW(),NOW())
     ON CONFLICT (customer_id) DO UPDATE
       SET credit_limit = EXCLUDED.credit_limit,
           payment_due_day = EXCLUDED.payment_due_day,
           updated_at = CURRENT_TIMESTAMP`,
    [customerId, limit, money(limit * 0.4), approvedBy, dueDay]
  );
}

async function ensureLinkedOverdueInvoice(client, {
  customerId,
  branchId,
  salesId,
  productId,
  paymentMethodId,
}) {
  const existing = await client.query(
    `SELECT sales_invoices_id
     FROM sales_invoices
     WHERE customer_id = $1
       AND notes ILIKE $2
     ORDER BY sales_invoices_id DESC
     LIMIT 1`,
    [customerId, `%${MARKER}%`]
  );
  if (existing.rows[0]) {
    return existing.rows[0].sales_invoices_id;
  }

  const invoiceNumber = `INV-CONSOL-${Date.now().toString().slice(-8)}`;
  const dueDate = new Date();
  dueDate.setDate(dueDate.getDate() - 45);
  const due = dueDate.toISOString().slice(0, 10);
  const invDate = new Date();
  invDate.setDate(invDate.getDate() - 120);
  const inv = invDate.toISOString().slice(0, 10);
  const amount = money(LINKED_OUTSTANDING);

  const header = await client.query(
    `INSERT INTO sales_invoices (
       invoice_number, customer_id, sales_agent_id, branch_id,
       invoices_date, due_date, total_amount, status, payment_method_id, pay_type, notes,
       term_months, monthly_amount, first_due_date, payment_arrangement,
       original_total_amount, discount_rate, discount_amount, final_obligation
     ) VALUES (
       $1,$2,$3,$4,
       $5::date,$6::date,$7,'Confirmed',$8,'installment',$9,
       6,$10,$6::date,'installment',
       $7,0,0,$7
     )
     RETURNING sales_invoices_id`,
    [
      invoiceNumber,
      customerId,
      salesId,
      branchId,
      inv,
      due,
      amount,
      paymentMethodId,
      `Unsettled linked-branch obligation (${MARKER})`,
      money(amount / 6),
    ]
  );
  const invoiceId = header.rows[0].sales_invoices_id;
  await client.query(
    `INSERT INTO sales_invoice_items (invoices_id, product_id, quantity, unit_price, line_total)
     VALUES ($1,$2,1,$3,$3)`,
    [invoiceId, productId, amount]
  );
  await chargeCustomerForSale(client, {
    customerId,
    amount,
    purchaseAmount: amount,
  });
  // Keep activity pinned to the demo outstanding after charge.
  await client.query(
    `UPDATE customer_activity
     SET outstanding_balance = $2, updated_at = CURRENT_TIMESTAMP
     WHERE customer_id = $1`,
    [customerId, amount]
  );
  return invoiceId;
}

async function ensurePendingCi(client, {
  customerId,
  branchId,
  submittedBy,
}) {
  const existing = await client.query(
    `SELECT ci_id, status
     FROM credit_investigations
     WHERE customer_id = $1
       AND branch_id = $2
       AND (
         financial_snapshot_json->>'source' = $3
         OR request_remarks ILIKE $4
       )
     ORDER BY ci_id DESC
     LIMIT 1`,
    [customerId, branchId, MARKER, `%${MARKER}%`]
  );

  const snapshot = {
    source: MARKER,
    note: 'Demo Pending CI for consolidated cross-branch verification',
    requested_credit_limit: REQUESTED_LIMIT,
  };

  if (existing.rows[0]) {
    const ciId = existing.rows[0].ci_id;
    await client.query(
      `UPDATE credit_investigations SET
         status = 'Pending',
         request_reason = 'Need higher limit',
         purpose = 'Need higher limit',
         requested_credit_limit = $2,
         requested_payment_due_day = 15,
         request_remarks = $3,
         form_remarks = $3,
         financial_snapshot_json = $4::jsonb,
         risk_level = 'Medium',
         risk_score = 45,
         risk_reasons_json = '["Demo seed: linked other-branch unsettled balance"]'::jsonb,
         approved_by = NULL,
         approved_credit_limit = NULL,
         approved_payment_due_day = NULL,
         decided_at = NULL,
         decision_remarks = NULL,
         rejection_reason = NULL,
         updated_at = CURRENT_TIMESTAMP
       WHERE ci_id = $1`,
      [
        ciId,
        REQUESTED_LIMIT,
        `Demo CI for consolidated verification (${MARKER})`,
        JSON.stringify(snapshot),
      ]
    );
    return ciId;
  }

  const inserted = await client.query(
    `INSERT INTO credit_investigations (
       customer_id, branch_id, submitted_by, status,
       purpose, request_reason, requested_credit_limit, requested_payment_due_day,
       request_remarks, form_remarks,
       monthly_income, financial_snapshot_json,
       risk_level, risk_score, risk_reasons_json, leaflet_classification,
       delinquency_status, delinquency_flags_json, payment_history_json
     ) VALUES (
       $1,$2,$3,'Pending',
       'Need higher limit','Need higher limit',$4,15,
       $5,$5,
       12000,$6::jsonb,
       'Medium',45,'["Demo seed: linked other-branch unsettled balance"]'::jsonb,'Medium',
       'Clear','[]'::jsonb,'[]'::jsonb
     )
     RETURNING ci_id`,
    [
      customerId,
      branchId,
      submittedBy,
      REQUESTED_LIMIT,
      `Demo CI for consolidated verification (${MARKER})`,
      JSON.stringify(snapshot),
    ]
  );
  return inserted.rows[0].ci_id;
}

async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const davao = await branchByName(client, 'Davao City');
    const gensan = await branchByName(client, 'General Santos');
    if (!davao || !gensan) {
      throw new Error('Need Active Davao City and General Santos branches.');
    }

    const bm = await userByRoleBranch(client, 'branch_manager', davao.id, [
      'roberto.santos@corvexph.site',
      'bm.davao@corvex.ph',
    ]);
    if (!bm) throw new Error('No Active branch_manager on Davao City Branch.');

    const salesDavao = await userByRoleBranch(client, 'sales_staff', davao.id, [
      'defense.davao.sa1@corvex.ph',
      'sa1@corvex.ph',
    ]);
    if (!salesDavao) throw new Error('No Active sales_staff on Davao City Branch.');

    const salesGensan = await userByRoleBranch(client, 'sales_staff', gensan.id, [
      'defense.gensan.sa1@corvex.ph',
    ]);
    if (!salesGensan) throw new Error('No Active sales_staff on General Santos Branch.');

    const terrDavao = await client.query(
      `SELECT territory_id FROM territories
       WHERE branch_id = $1 AND COALESCE(status, 'Active') = 'Active'
       ORDER BY territory_id LIMIT 1`,
      [davao.id]
    );
    const terrGensan = await client.query(
      `SELECT territory_id FROM territories
       WHERE branch_id = $1 AND COALESCE(status, 'Active') = 'Active'
       ORDER BY territory_id LIMIT 1`,
      [gensan.id]
    );

    const product = await client.query(
      `SELECT id, name, unit_price FROM products
       WHERE COALESCE(status, 'Active') = 'Active'
       ORDER BY id LIMIT 1`
    );
    if (!product.rows[0]) throw new Error('No Active product found.');

    const payMethod = await client.query(
      `SELECT payment_method_id FROM payment_methods
       WHERE method_name ILIKE 'Cash' OR method_name ILIKE '%credit%'
       ORDER BY payment_method_id LIMIT 1`
    );
    if (!payMethod.rows[0]) throw new Error('No payment method found.');

    const homeCustomerId = await upsertCustomer(client, {
      branchId: davao.id,
      territoryId: terrDavao.rows[0]?.territory_id || null,
      profile: { ...DAVAO, branchLabel: 'davao' },
      outstanding: 0,
    });
    // Home applicant: no limit yet (first / additional credit story).
    await ensureCreditInfo(client, homeCustomerId, {
      limit: 0,
      dueDay: 15,
      approvedBy: bm.id,
    });

    const linkedCustomerId = await upsertCustomer(client, {
      branchId: gensan.id,
      territoryId: terrGensan.rows[0]?.territory_id || null,
      profile: { ...GENSAN, branchLabel: 'gensan' },
      outstanding: LINKED_OUTSTANDING,
    });
    await ensureCreditInfo(client, linkedCustomerId, {
      limit: 15000,
      dueDay: 10,
      approvedBy: bm.id,
    });
    const linkedInvoiceId = await ensureLinkedOverdueInvoice(client, {
      customerId: linkedCustomerId,
      branchId: gensan.id,
      salesId: salesGensan.id,
      productId: product.rows[0].id,
      paymentMethodId: payMethod.rows[0].payment_method_id,
    });

    const ciId = await ensurePendingCi(client, {
      customerId: homeCustomerId,
      branchId: davao.id,
      submittedBy: salesDavao.id,
    });

    await backfillMissingInstallmentSchedules(client);
    await client.query('COMMIT');

    console.log('');
    console.log('Consolidated CI demo seed ready');
    console.log('────────────────────────────────────────');
    console.log(`  Pending CI:           #${ciId}`);
    console.log(`  Home customer:        ${DAVAO.first_name} ${DAVAO.last_name} (${DAVAO.code}) id=${homeCustomerId}`);
    console.log(`  Home branch:          ${davao.name}`);
    console.log(`  Linked customer:      ${GENSAN.first_name} ${GENSAN.last_name} (${GENSAN.code}) id=${linkedCustomerId}`);
    console.log(`  Linked branch:        ${gensan.name}`);
    console.log(`  Shared phone / ID:    ${SHARED_PHONE} / ${SHARED_ID}`);
    console.log(`  Linked outstanding:   ₱${LINKED_OUTSTANDING.toLocaleString('en-PH')}`);
    console.log(`  Linked invoice id:    ${linkedInvoiceId}`);
    console.log(`  Requested limit:      ₱${REQUESTED_LIMIT.toLocaleString('en-PH')}`);
    console.log(`  Submitted by sales:   ${salesDavao.email}`);
    console.log(`  Decide as BM:         ${bm.email}`);
    console.log('────────────────────────────────────────');
    console.log('Verify as Branch Manager:');
    console.log('  1. Log in as the Davao BM above (live password — not Corvex@2026 unless you reset it).');
    console.log('  2. Open Credit Investigations → Pending → CI #' + ciId);
    console.log('  3. Confirm Consolidated obligations shows the Gensan linked unsettled row.');
    console.log('  4. Approve without acknowledgment → blocked; check the box → allowed.');
    console.log('  5. Payment History outside CI stays own-branch only.');
    console.log('Collector/Sales: use defense.*@corvex.ph / Corvex@2026 — no consolidated panel.');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    console.error('Seed failed:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
