/**
 * Seeder 4/5 — Customer ↔ Sales Agent referral / purchase requests.
 *
 * Seeds assistance + purchase request rows across Pending / In Review /
 * Confirmed / Rejected so both Customer Referral and Sales Customer Referrals
 * pages show realistic status tracking.
 *
 * Attaches requests to an **existing** portal-linked customer (same preference
 * as seed_customer_portal_standing_demo). Does not create portal users.
 *
 * Usage:
 *   npm run seed:customer-referrals
 *   CONFIRM_MODULE_DEMO_SEED=YES npm run seed:customer-referrals
 */
import {
  assertSeedAllowed,
  createSeedPool,
  firstProduct,
  userByRoleBranch,
} from '../lib/seedModuleDemoShared.js';

assertSeedAllowed('CONFIRM_MODULE_DEMO_SEED');

const MARKER = 'customer-referral-demo';
const PREFERRED_PORTAL_EMAIL = (
  process.env.STANDING_DEMO_EMAIL
  || process.env.DEMO_CUSTOMER_EMAIL
  || 'customer.demo@corvexph.site'
).toLowerCase();

const REQUESTS = [
  {
    key: 'assist-pending',
    status: 'Pending',
    type: 'assistance',
    notes: '[Assistance] Need help reviewing my installment schedule before next due date.',
    reply: null,
  },
  {
    key: 'purchase-review',
    status: 'In Review',
    type: 'purchase',
    notes: 'Looking for a dining set package for delivery next week.',
    reply: 'Checking stock and pricing.',
    qty: 1,
  },
  {
    key: 'purchase-confirmed',
    status: 'Confirmed',
    type: 'purchase',
    notes: 'Sofa set inquiry — confirmed for follow-up sale.',
    reply: 'Request accepted. Your sales agent will prepare the quotation.',
    qty: 2,
  },
  {
    key: 'assist-rejected',
    status: 'Rejected',
    type: 'assistance',
    notes: '[Assistance] Requested weekend home visit outside coverage hours.',
    reply: 'Weekend field visits are unavailable. Please choose a weekday morning.',
  },
  {
    key: 'refer-prospect',
    status: 'Pending',
    type: 'referral',
    notes: 'Neighbor asked to be visited about a dining set.',
    reply: null,
    referred_full_name: 'Liza Magno',
    referred_phone: '09171230001',
    referred_address: 'Purok 3, Matina, Davao City',
  },
];

async function resolveExistingPortalCustomer(client) {
  const preferred = await client.query(
    `SELECT c.customer_id, c.customer_code, c.branch_id, u.email AS portal_login_email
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
    `SELECT c.customer_id, c.customer_code, c.branch_id, u.email AS portal_login_email
     FROM customers c
     JOIN users u ON u.id = c.user_id
     JOIN roles r ON r.role_id = u.role_id AND r.slug = 'customer'
     WHERE COALESCE(c.status, 'Active') = 'Active'
       AND COALESCE(u.status, 'Active') = 'Active'
     ORDER BY
       CASE WHEN COALESCE(c.portal_status, 'none') = 'active' THEN 0 ELSE 1 END,
       c.customer_id
     LIMIT 1`
  );
  if (anyLinked.rows[0]) return anyLinked.rows[0];

  throw new Error(
    `No existing customer portal login found. Link a customer user first `
    + `(e.g. seed_deployed_portal_accounts.js for ${PREFERRED_PORTAL_EMAIL}).`
  );
}

async function upsertRequest(client, {
  customerId,
  branchId,
  salesId,
  productId,
  spec,
}) {
  const marker = `${MARKER} / ${spec.key}`;
  const existing = await client.query(
    `SELECT request_id FROM purchase_requests
     WHERE customer_id = $1 AND notes ILIKE $2
     ORDER BY request_id DESC LIMIT 1`,
    [customerId, `%${marker}%`]
  );

  const notes = `${spec.notes} (${marker})`;
  let requestId;
  const reviewed = ['Confirmed', 'Rejected', 'In Review'].includes(spec.status);
  const reviewedBy = reviewed ? salesId : null;
  const reviewedAt = reviewed ? new Date() : null;
  if (existing.rows[0]) {
    requestId = existing.rows[0].request_id;
    await client.query(
      `UPDATE purchase_requests
       SET status = $2::varchar,
           sales_agent_id = $3,
           notes = $4,
           agent_reply = $5,
           reviewed_at = COALESCE(reviewed_at, $6::timestamptz),
           reviewed_by = COALESCE(reviewed_by, $7::int),
           request_type = $8,
           referred_full_name = $9,
           referred_phone = $10,
           referred_address = $11,
           updated_at = CURRENT_TIMESTAMP
       WHERE request_id = $1`,
      [
        requestId, spec.status, salesId, notes, spec.reply, reviewedAt, reviewedBy,
        spec.type, spec.referred_full_name || null, spec.referred_phone || null, spec.referred_address || null,
      ]
    );
    await client.query(`DELETE FROM purchase_request_items WHERE request_id = $1`, [requestId]);
  } else {
    const inserted = await client.query(
      `INSERT INTO purchase_requests (
         customer_id, branch_id, sales_agent_id, status, notes, agent_reply, reviewed_by, reviewed_at,
         request_type, referred_full_name, referred_phone, referred_address
       ) VALUES (
         $1,$2,$3,$4::varchar,$5,$6,$7::int,$8::timestamptz,$9,$10,$11,$12
       )
       RETURNING request_id`,
      [
        customerId, branchId, salesId, spec.status, notes, spec.reply, reviewedBy, reviewedAt,
        spec.type, spec.referred_full_name || null, spec.referred_phone || null, spec.referred_address || null,
      ]
    );
    requestId = inserted.rows[0].request_id;
  }

  if (spec.type === 'purchase' && productId) {
    await client.query(
      `INSERT INTO purchase_request_items (request_id, product_id, quantity, notes)
       VALUES ($1,$2,$3,$4)`,
      [requestId, productId, spec.qty || 1, `${MARKER} line`]
    );
  }

  return requestId;
}

async function main() {
  const pool = createSeedPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const customer = await resolveExistingPortalCustomer(client);
    const sales = await userByRoleBranch(client, 'sales_staff', customer.branch_id);
    if (!sales) {
      throw new Error(`No active sales_staff found for branch #${customer.branch_id}.`);
    }

    await client.query(
      `UPDATE customers
       SET assigned_sales_agent_id = COALESCE(assigned_sales_agent_id, $2),
           updated_at = CURRENT_TIMESTAMP
       WHERE customer_id = $1`,
      [customer.customer_id, sales.id]
    );

    const product = await firstProduct(client);
    if (!product) throw new Error('No active products found.');

    const created = [];
    for (const spec of REQUESTS) {
      const requestId = await upsertRequest(client, {
        customerId: customer.customer_id,
        branchId: customer.branch_id,
        salesId: sales.id,
        productId: product.id,
        spec,
      });
      created.push({ request_id: requestId, key: spec.key, status: spec.status, type: spec.type });
    }

    await client.query('COMMIT');
    console.log('✓ seed_customer_referral_requests_demo');
    console.log(`  Reused portal customer: ${customer.customer_code} (#${customer.customer_id})`);
    console.log(`  Existing portal login: ${customer.portal_login_email}`);
    console.log(`  Sales agent: ${sales.email}`);
    for (const row of created) {
      console.log(`  Request #${row.request_id}: ${row.type} [${row.status}] (${row.key})`);
    }
    console.log('  Verify: Customer → Referral; Sales → Customer Referrals.');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('seed_customer_referral_requests_demo failed:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
