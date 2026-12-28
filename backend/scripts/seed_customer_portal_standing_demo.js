/**
 * Seeder 5/5 — Customer portal standing, overdue, payments, account fields.
 *
 * Attaches demo standing data to an **existing** portal-linked customer.
 * Does NOT create customer/portal users.
 *
 * Prefer order:
 *   1. STANDING_DEMO_EMAIL / DEMO_CUSTOMER_EMAIL env (default customer.demo@corvexph.site)
 *   2. Any Active customer already linked to a customer-role user
 *
 * Seeds onto that customer:
 *   - assigned sales agent + credit limit
 *   - overdue / partial / upcoming invoices
 *   - collection payments + digital receipts
 *
 * Usage:
 *   npm run seed:customer-portal-standing
 *   CONFIRM_MODULE_DEMO_SEED=YES npm run seed:customer-portal-standing
 */
import { backfillMissingInstallmentSchedules } from '../lib/collectionInstallmentTerms.js';
import { chargeCustomerForSale } from '../lib/salesInvoiceWrite.js';
import {
  assertSeedAllowed,
  createSeedPool,
  firstPaymentMethod,
  firstProduct,
  manilaTodayIso,
  money,
  userByRoleBranch,
  ymdDaysAgo,
} from '../lib/seedModuleDemoShared.js';

assertSeedAllowed('CONFIRM_MODULE_DEMO_SEED');

const MARKER = 'customer-portal-standing-demo';
const PREFERRED_PORTAL_EMAIL = (
  process.env.STANDING_DEMO_EMAIL
  || process.env.DEMO_CUSTOMER_EMAIL
  || 'customer.demo@corvexph.site'
).toLowerCase();
const LEGACY_STANDING_EMAIL = 'customer.standing.demo@corvexph.site';

async function resolveExistingPortalCustomer(client) {
  const preferred = await client.query(
    `SELECT c.customer_id, c.customer_code, c.branch_id, c.user_id,
            c.first_name, c.last_name, u.email AS portal_login_email
     FROM customers c
     JOIN users u ON u.id = c.user_id
     JOIN roles r ON r.role_id = u.role_id AND r.slug = 'customer'
     WHERE LOWER(u.email) = $1
       AND COALESCE(c.status, 'Active') = 'Active'
       AND COALESCE(u.status, 'Active') = 'Active'
     ORDER BY c.customer_id
     LIMIT 1`,
    [PREFERRED_PORTAL_EMAIL]
  );
  if (preferred.rows[0]) return preferred.rows[0];

  const anyLinked = await client.query(
    `SELECT c.customer_id, c.customer_code, c.branch_id, c.user_id,
            c.first_name, c.last_name, u.email AS portal_login_email
     FROM customers c
     JOIN users u ON u.id = c.user_id
     JOIN roles r ON r.role_id = u.role_id AND r.slug = 'customer'
     WHERE COALESCE(c.status, 'Active') = 'Active'
       AND COALESCE(u.status, 'Active') = 'Active'
       AND COALESCE(c.portal_status, 'none') IN ('active', 'invited', 'pending')
     ORDER BY
       CASE WHEN COALESCE(c.portal_status, 'none') = 'active' THEN 0 ELSE 1 END,
       c.customer_id
     LIMIT 1`
  );
  if (anyLinked.rows[0]) return anyLinked.rows[0];

  throw new Error(
    `No existing customer portal login found. Link a customer user first `
    + `(e.g. run seed_deployed_portal_accounts.js for ${PREFERRED_PORTAL_EMAIL}), then re-run this seeder.`
  );
}

async function cleanupLegacyStandingUser(client) {
  const legacy = await client.query(
    `SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
    [LEGACY_STANDING_EMAIL]
  );
  if (!legacy.rows[0]) return null;
  const userId = legacy.rows[0].id;
  await client.query(
    `UPDATE customers
     SET user_id = NULL,
         portal_status = CASE WHEN user_id = $1 THEN 'none' ELSE portal_status END
     WHERE user_id = $1`,
    [userId]
  );
  // Soft-disable only — hard delete can violate notification/audit FKs.
  await client.query(
    `UPDATE users SET status = 'Inactive' WHERE id = $1`,
    [userId]
  );
  return userId;
}

async function ensureCredit(client, customerId, approvedBy, limit = 40000) {
  await client.query(
    `INSERT INTO customer_credit_info (
       customer_id, credit_limit, monthly_income, employment_status, credit_score,
       approved_by, approved_date, payment_due_day, created_at, updated_at
     ) VALUES ($1,$2,$3,'Employed',72,$4,CURRENT_DATE - 120,15,NOW(),NOW())
     ON CONFLICT (customer_id) DO UPDATE
       SET credit_limit = EXCLUDED.credit_limit,
           payment_due_day = EXCLUDED.payment_due_day,
           updated_at = CURRENT_TIMESTAMP`,
    [customerId, money(limit), money(limit * 0.35), approvedBy]
  );
}

async function ensureInvoice(client, {
  markerKey,
  customerId,
  branchId,
  salesId,
  productId,
  paymentMethodId,
  total,
  daysAgoInvoice,
  daysOverdueOrUntil,
  mode,
}) {
  const note = `${MARKER} / ${markerKey}`;
  const existing = await client.query(
    `SELECT sales_invoices_id FROM sales_invoices
     WHERE customer_id = $1 AND notes ILIKE $2
     ORDER BY sales_invoices_id DESC LIMIT 1`,
    [customerId, `%${note}%`]
  );

  const invDate = ymdDaysAgo(daysAgoInvoice);
  const dueDate = mode === 'upcoming'
    ? ymdDaysAgo(-Math.abs(daysOverdueOrUntil))
    : ymdDaysAgo(Math.abs(daysOverdueOrUntil));
  const monthly = money(total / 6);

  let invoiceId;
  if (existing.rows[0]) {
    invoiceId = existing.rows[0].sales_invoices_id;
    await client.query(
      `UPDATE sales_invoices SET
         invoices_date = $2::date,
         due_date = $3::date,
         first_due_date = $3::date,
         total_amount = $4,
         original_total_amount = $4,
         final_obligation = $4,
         monthly_amount = $5,
         status = 'Confirmed',
         pay_type = 'installment',
         payment_arrangement = 'installment',
         term_months = 6,
         sales_agent_id = $6,
         notes = $7,
         updated_at = CURRENT_TIMESTAMP
       WHERE sales_invoices_id = $1`,
      [invoiceId, invDate, dueDate, money(total), monthly, salesId, note]
    );
    await client.query(`DELETE FROM sales_invoice_items WHERE invoices_id = $1`, [invoiceId]);
  } else {
    const invoiceNumber = `INV-CPS-${markerKey.replace(/[^A-Z0-9]/gi, '').slice(0, 8)}-${String(customerId).padStart(4, '0')}`.slice(0, 40);
    const inserted = await client.query(
      `INSERT INTO sales_invoices (
         invoice_number, customer_id, sales_agent_id, branch_id,
         invoices_date, due_date, first_due_date, total_amount, status, payment_method_id,
         pay_type, notes, term_months, monthly_amount, payment_arrangement,
         original_total_amount, discount_rate, discount_amount, final_obligation
       ) VALUES (
         $1,$2,$3,$4,
         $5::date,$6::date,$6::date,$7,'Confirmed',$8,
         'installment',$9,6,$10,'installment',
         $7,0,0,$7
       )
       RETURNING sales_invoices_id`,
      [
        invoiceNumber,
        customerId,
        salesId,
        branchId,
        invDate,
        dueDate,
        money(total),
        paymentMethodId,
        note,
        monthly,
      ]
    );
    invoiceId = inserted.rows[0].sales_invoices_id;
    await chargeCustomerForSale(client, {
      customerId,
      amount: money(total),
      purchaseAmount: money(total),
    });
  }

  await client.query(
    `INSERT INTO sales_invoice_items (invoices_id, product_id, quantity, unit_price, line_total)
     VALUES ($1,$2,1,$3,$3)`,
    [invoiceId, productId, money(total)]
  );

  return { invoiceId, dueDate, total: money(total) };
}

async function ensurePayment(client, {
  paymentKey,
  customerId,
  collectorId,
  branchId,
  invoiceId,
  paymentMethodId,
  previousBalance,
  paymentAmount,
  daysAgoPay,
}) {
  const marker = `${MARKER} / ${paymentKey}`;
  const existing = await client.query(
    `SELECT cp.collectionpayment_id
     FROM collection_payment cp
     WHERE cp.customer_id = $1 AND cp.notes ILIKE $2
     ORDER BY cp.collectionpayment_id DESC LIMIT 1`,
    [customerId, `%${marker}%`]
  );
  if (existing.rows[0]) return existing.rows[0].collectionpayment_id;

  const payDate = ymdDaysAgo(daysAgoPay);
  const receiptNumber = `CPS${String(customerId).padStart(4, '0')}${paymentKey.slice(-3)}`.slice(0, 25);
  const pay = await client.query(
    `INSERT INTO collection_payment (
       receipt_number, customer_id, collector_id, branch_id, amount,
       payment_date, payment_time, payment_method_id, status, notes
     ) VALUES ($1,$2,$3,$4,$5,$6::date,'11:15:00',$7,'Completed',$8)
     RETURNING collectionpayment_id`,
    [
      receiptNumber,
      customerId,
      collectorId,
      branchId,
      money(paymentAmount),
      payDate,
      paymentMethodId,
      `Portal standing payment (${marker})`,
    ]
  );

  await client.query(
    `INSERT INTO digital_receipts (collection_id, receipt_number, receipt_date, generated_by)
     VALUES ($1,$2,($3::date + TIME '11:15:00')::timestamp,$4)
     ON CONFLICT (receipt_number) DO NOTHING`,
    [pay.rows[0].collectionpayment_id, receiptNumber, payDate, collectorId]
  );

  const remaining = money(Math.max(0, previousBalance - paymentAmount));
  await client.query(
    `INSERT INTO credit_history (
       customer_id, sales_id, collection_id, previous_balance, payment_amount,
       remaining_balance, payment_status, transaction_date
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date)`,
    [
      customerId,
      invoiceId,
      pay.rows[0].collectionpayment_id,
      money(previousBalance),
      money(paymentAmount),
      remaining,
      remaining > 0 ? 'Partial' : 'Paid',
      payDate,
    ]
  );

  return pay.rows[0].collectionpayment_id;
}

async function main() {
  const pool = createSeedPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const removedLegacyUserId = await cleanupLegacyStandingUser(client);
    const portalCustomer = await resolveExistingPortalCustomer(client);
    const branchId = portalCustomer.branch_id;

    const sales = await userByRoleBranch(client, 'sales_staff', branchId);
    if (!sales) {
      throw new Error(`No active sales_staff found for branch #${branchId}.`);
    }
    const collector = await userByRoleBranch(client, 'collector', branchId);
    if (!collector) {
      throw new Error(`No active collector found for branch #${branchId}.`);
    }
    const bm = await userByRoleBranch(client, 'branch_manager', branchId);
    const product = await firstProduct(client);
    const paymentMethod = await firstPaymentMethod(client);
    if (!product || !paymentMethod) throw new Error('Need at least one product and payment method.');

    await client.query(
      `UPDATE customers
       SET assigned_sales_agent_id = COALESCE(assigned_sales_agent_id, $2),
           account_manager_id = COALESCE(account_manager_id, $3),
           portal_status = CASE
             WHEN COALESCE(portal_status, 'none') = 'none' THEN 'active'
             ELSE portal_status
           END,
           updated_at = CURRENT_TIMESTAMP
       WHERE customer_id = $1`,
      [portalCustomer.customer_id, sales.id, collector.id]
    );

    await ensureCredit(client, portalCustomer.customer_id, bm?.id || sales.id, 40000);

    const overdue = await ensureInvoice(client, {
      markerKey: 'overdue61',
      customerId: portalCustomer.customer_id,
      branchId,
      salesId: sales.id,
      productId: product.id,
      paymentMethodId: paymentMethod.payment_method_id,
      total: 18000,
      daysAgoInvoice: 100,
      daysOverdueOrUntil: 65,
      mode: 'overdue',
    });

    const partial = await ensureInvoice(client, {
      markerKey: 'partial',
      customerId: portalCustomer.customer_id,
      branchId,
      salesId: sales.id,
      productId: product.id,
      paymentMethodId: paymentMethod.payment_method_id,
      total: 12000,
      daysAgoInvoice: 40,
      daysOverdueOrUntil: -8,
      mode: 'upcoming',
    });

    const upcoming = await ensureInvoice(client, {
      markerKey: 'upcoming',
      customerId: portalCustomer.customer_id,
      branchId,
      salesId: sales.id,
      productId: product.id,
      paymentMethodId: paymentMethod.payment_method_id,
      total: 9000,
      daysAgoInvoice: 10,
      daysOverdueOrUntil: 18,
      mode: 'upcoming',
    });

    await ensurePayment(client, {
      paymentKey: 'pay1',
      customerId: portalCustomer.customer_id,
      collectorId: collector.id,
      branchId,
      invoiceId: overdue.invoiceId,
      paymentMethodId: paymentMethod.payment_method_id,
      previousBalance: overdue.total,
      paymentAmount: 3200,
      daysAgoPay: 20,
    });

    await ensurePayment(client, {
      paymentKey: 'pay2',
      customerId: portalCustomer.customer_id,
      collectorId: collector.id,
      branchId,
      invoiceId: partial.invoiceId,
      paymentMethodId: paymentMethod.payment_method_id,
      previousBalance: partial.total,
      paymentAmount: 4500,
      daysAgoPay: 7,
    });

    await client.query(
      `UPDATE customer_activity
       SET outstanding_balance = GREATEST(0,
             COALESCE((SELECT SUM(COALESCE(si.final_obligation, si.total_amount)) FROM sales_invoices si
                       WHERE si.customer_id = $1 AND si.status IN ('Confirmed', 'Pending Review')), 0)
             - COALESCE((SELECT SUM(ch.payment_amount) FROM credit_history ch WHERE ch.customer_id = $1), 0)),
           updated_at = CURRENT_TIMESTAMP
       WHERE customer_id = $1`,
      [portalCustomer.customer_id]
    );

    await backfillMissingInstallmentSchedules(client);
    await client.query('COMMIT');
    console.log('✓ seed_customer_portal_standing_demo');
    console.log(`  Reused existing portal customer: ${portalCustomer.customer_code} (#${portalCustomer.customer_id})`);
    console.log(`  Existing portal login: ${portalCustomer.portal_login_email}`);
    console.log(`  Linked user_id: ${portalCustomer.user_id}`);
    console.log(`  Sales agent: ${sales.email}`);
    console.log(`  Invoices: overdue #${overdue.invoiceId}, partial #${partial.invoiceId}, upcoming #${upcoming.invoiceId}`);
    if (removedLegacyUserId) {
      console.log(`  Disabled legacy demo user ${LEGACY_STANDING_EMAIL} (#${removedLegacyUserId})`);
    }
    console.log(`  As of: ${manilaTodayIso()}`);
    console.log('  Verify: Customer Dashboard ranking, Balances overdue monitor, Account Details, Payment History.');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('seed_customer_portal_standing_demo failed:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
