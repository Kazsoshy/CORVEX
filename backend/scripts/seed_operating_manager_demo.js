/**
 * Additive, idempotent Operating Manager demo seed.
 *
 * Creates / refreshes:
 * - Org context: Operating Manager (reuse existing; never overwrite password),
 *   2–3 Active branches (Davao City / General Santos / Davao Oriental),
 *   BM + Collector + Sales Agent + Inventory staff per branch used (reuse first;
 *   create only if missing — new staff password Corvex@2026).
 * - Approval Center queue (Pending for OM):
 *   - Escalated Credit (CI) above BM first-limit ceiling (≥2 Pending)
 *   - 1 routine CI below ceiling (negative control — BM desk only)
 *   - Inventory transfers Pending Approval / Submitted (≥2)
 *   - Central restocks Pending Approval (≥2)
 *   - Customer branch transfers Pending OM (≥2)
 *   - Optional decided CI / transfer / restock samples for history demos
 * - Long-overdue account monitoring (Reports → Delinquency):
 *   installment customers across aging buckets 1–30 / 31–60 / 61–90 / 90+
 *   with Sales Agent, Collector, territory, FAR overdue-reason signals,
 *   and credit_history payment rows for Inspect Account.
 * - Optional operational_alerts for severe overdue accounts (existing helper).
 *
 * Safe: additive only. Does not wipe users, roles, or branches.
 * Marker-owned rows may be updated or (branch-transfer open uniqueness)
 * kept Pending OM. Never changes protected live OM/BM/superadmin passwords.
 *
 * Usage (local):
 *   npm run seed:om-demo
 *
 * Usage (deployed / non-localhost):
 *   CONFIRM_OM_SEED=YES npm run seed:om-demo
 *
 * Idempotency markers:
 *   - Notes / remarks / financial_snapshot contain "om-demo-seed"
 *   - Customer codes / refs prefixed OM-DEMO-
 *   - Invoice notes ILIKE '%om-demo-seed%'
 *
 * Verify after seed (OM login):
 *   1. /operating-manager/operations/approval-center
 *      Tabs: Escalated Credit (CI), Inventory Transfers, Central Restocks, Branch Transfers
 *   2. Approve/Reject a pending item → decision timestamp recorded
 *   3. /operating-manager/reports?tab=delinquency (All branches)
 *      Long-overdue list + filters All / 61+ / 90+
 *   4. Inspect account → payment history + overdue reason + Sales Agent
 */
import { backfillMissingInstallmentSchedules } from '../lib/collectionInstallmentTerms.js';
import pkg from 'pg';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { SEED_PASSWORD, SEED_PASSWORD_HASH } from '../lib/seedDefaults.js';
import { loadCreditPolicies, DEFAULT_CREDIT_POLICIES } from '../lib/creditPolicies.js';
import { chargeCustomerForSale } from '../lib/salesInvoiceWrite.js';
import { upsertOpenOperationalAlert } from '../lib/operationalAlerts.js';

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
if (!isLocal && process.env.CONFIRM_OM_SEED !== 'YES') {
  console.error(
    'Refusing non-localhost seed. Set CONFIRM_OM_SEED=YES to run against a remote DB.'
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

const MARKER = 'om-demo-seed';
const MARKER_NOTE = `Operating Manager demo (${MARKER})`;

/** Never overwrite passwords for these live accounts. */
const PROTECTED_EMAILS = new Set([
  'superadmin@corvexph.site',
  'bianca.yap@corvexph.site',
  'roberto.santos@corvexph.site',
  'maria.reyes@corvexph.site',
  'antonio.cruz@corvexph.site',
].map((e) => e.toLowerCase()));

const BRANCH_NEEDLES = [
  { key: 'davao', needle: 'Davao City', label: 'Davao City' },
  { key: 'gensan', needle: 'General Santos', label: 'General Santos' },
  { key: 'oriental', needle: 'Davao Oriental', label: 'Davao Oriental' },
];

const counts = {
  usersCreated: 0,
  customersUpserted: 0,
  cisPendingEscalated: 0,
  cisPendingRoutine: 0,
  cisDecided: 0,
  inventoryTransfersPending: 0,
  inventoryTransfersDecided: 0,
  restocksPending: 0,
  restocksDecided: 0,
  branchTransfersPending: 0,
  overdueAccounts: 0,
  creditHistoryRows: 0,
  fars: 0,
  alerts: 0,
};

const summary = {
  omEmail: null,
  escalatedCiRefs: [],
  routineCiRef: null,
  transferRefs: [],
  restockRefs: [],
  branchTransferRefs: [],
  overdueByBucket: { '1-30': [], '31-60': [], '61-90': [], '90+': [] },
};

function money(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

function ymdDaysAgo(days) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - Number(days));
  return d.toISOString().slice(0, 10);
}

function isoDaysAgo(days, hour = 10) {
  const d = new Date();
  d.setHours(hour, 15, 0, 0);
  d.setDate(d.getDate() - Number(days));
  return d.toISOString();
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

async function roleId(client, slug) {
  const r = await client.query(`SELECT role_id FROM roles WHERE slug = $1 LIMIT 1`, [slug]);
  if (!r.rows[0]) throw new Error(`Role ${slug} not found.`);
  return r.rows[0].role_id;
}

async function userByRoleBranch(client, roleSlug, branchId, preferredEmails = []) {
  if (preferredEmails.length) {
    const preferred = await client.query(
      `SELECT u.id, u.email, u.first_name, u.last_name, u.full_name, u.branch_id
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
       WHERE r.slug = $1
         AND u.status = 'Active'
         AND LOWER(u.email) = ANY($2::text[])
         AND (
           $3::int IS NULL
           OR u.branch_id = $3
           OR $1 IN ('operating_manager', 'super_admin')
         )
       ORDER BY u.id
       LIMIT 1`,
      [roleSlug, preferredEmails.map((e) => e.toLowerCase()), branchId]
    );
    if (preferred.rows[0]) return preferred.rows[0];
  }
  const r = await client.query(
    `SELECT u.id, u.email, u.first_name, u.last_name, u.full_name, u.branch_id
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE r.slug = $1
       AND u.status = 'Active'
       AND (
         $2::int IS NULL
         OR u.branch_id = $2
         OR $1 IN ('operating_manager', 'super_admin')
       )
     ORDER BY u.id
     LIMIT 1`,
    [roleSlug, branchId]
  );
  return r.rows[0] || null;
}

async function ensureUser(client, {
  roleSlug,
  branchId,
  email,
  firstName,
  lastName,
  phone,
}) {
  const existing = await client.query(
    `SELECT u.id, u.email, u.first_name, u.last_name, u.full_name, u.branch_id
     FROM users u
     WHERE LOWER(u.email) = LOWER($1)
     LIMIT 1`,
    [email]
  );
  if (existing.rows[0]) {
    const row = existing.rows[0];
    // Keep Active; never touch password (especially protected live accounts).
    await client.query(
      `UPDATE users
       SET status = 'Active',
           branch_id = COALESCE($2, branch_id),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [row.id, roleSlug === 'operating_manager' ? null : branchId]
    );
    return { ...row, created: false };
  }

  const rid = await roleId(client, roleSlug);
  const usernameBase = email.split('@')[0].replace(/[^a-z0-9.]/gi, '').slice(0, 40);
  const ins = await client.query(
    `INSERT INTO users (
       first_name, last_name, full_name, email, username, password_hash,
       role_id, branch_id, status, must_change_password, phone
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,'Active', FALSE, $9
     )
     RETURNING id, email, first_name, last_name, full_name, branch_id`,
    [
      firstName,
      lastName,
      `${firstName} ${lastName}`,
      email,
      usernameBase,
      SEED_PASSWORD_HASH,
      rid,
      roleSlug === 'operating_manager' ? null : branchId,
      phone || null,
    ]
  );
  counts.usersCreated += 1;
  return { ...ins.rows[0], created: true };
}

async function ensureTerritory(client, branch) {
  const existing = await client.query(
    `SELECT territory_id, territory_name FROM territories
     WHERE branch_id = $1 AND COALESCE(status, 'Active') = 'Active'
     ORDER BY (LOWER(COALESCE(barangay_name, territory_name)) = $2) DESC, territory_id LIMIT 1`,
    [branch.id, branch.key === 'gensan' ? 'lagao' : branch.key === 'oriental' ? 'central' : 'matina']
  );
  if (existing.rows[0]) return existing.rows[0];

  const name = `${branch.label || branch.name} OM Demo Zone`;
  const lat = branch.key === 'gensan' ? 6.1164 : branch.key === 'oriental' ? 7.0738 : 7.0731;
  const lng = branch.key === 'gensan' ? 125.1717 : branch.key === 'oriental' ? 126.0 : 125.6128;
  const city = branch.key === 'gensan'
    ? 'City of General Santos'
    : branch.key === 'oriental'
      ? 'Mati City'
      : 'Davao City';
  const province = branch.key === 'gensan'
    ? 'General Santos City (HUC)'
    : branch.key === 'oriental'
      ? 'Davao Oriental'
      : 'Davao del Sur';
  const ins = await client.query(
    `INSERT INTO territories (
       territory_name, branch_id, coverage_area, status,
       latitude, longitude, radius_meters,
       barangay_name, municipality_name, province_name
     ) VALUES ($1,$2,$3,'Active',$4,$5,2500,$6,$7,$8)
     RETURNING territory_id, territory_name`,
    [name, branch.id, name, lat, lng, name, city, province]
  );
  return ins.rows[0];
}

async function ensureStaffPack(client, branch) {
  const preferredBm = branch.key === 'davao'
    ? ['roberto.santos@corvexph.site', 'bm.davao@corvex.ph']
    : branch.key === 'gensan'
      ? ['maria.reyes@corvexph.site', 'bm.gensan@corvex.ph']
      : ['antonio.cruz@corvexph.site', 'bm.oriental@corvex.ph'];

  let bm = await userByRoleBranch(client, 'branch_manager', branch.id, preferredBm);
  if (!bm) {
    bm = await ensureUser(client, {
      roleSlug: 'branch_manager',
      branchId: branch.id,
      email: `om.demo.${branch.key}.bm@corvex.ph`,
      firstName: 'OMDemo',
      lastName: `BM${branch.key}`,
      phone: `0917${String(3000000 + branch.id).slice(-7)}`,
    });
  }

  let collector = await userByRoleBranch(client, 'collector', branch.id, [
    `defense.${branch.key}.collector1@corvex.ph`,
    `om.demo.${branch.key}.collector@corvex.ph`,
  ]);
  if (!collector) {
    collector = await ensureUser(client, {
      roleSlug: 'collector',
      branchId: branch.id,
      email: `om.demo.${branch.key}.collector@corvex.ph`,
      firstName: 'OMDemo',
      lastName: `Col${branch.key}`,
      phone: `0917${String(3100000 + branch.id).slice(-7)}`,
    });
  }

  let sales = await userByRoleBranch(client, 'sales_staff', branch.id, [
    `defense.${branch.key}.sa1@corvex.ph`,
    `om.demo.${branch.key}.sa@corvex.ph`,
  ]);
  if (!sales) {
    sales = await ensureUser(client, {
      roleSlug: 'sales_staff',
      branchId: branch.id,
      email: `om.demo.${branch.key}.sa@corvex.ph`,
      firstName: 'OMDemo',
      lastName: `SA${branch.key}`,
      phone: `0918${String(3200000 + branch.id).slice(-7)}`,
    });
  }

  let warehouse = await userByRoleBranch(client, 'inventory_staff', branch.id, [
    `defense.${branch.key}.ws1@corvex.ph`,
    `om.demo.${branch.key}.ws@corvex.ph`,
  ]);
  if (!warehouse) {
    warehouse = await ensureUser(client, {
      roleSlug: 'inventory_staff',
      branchId: branch.id,
      email: `om.demo.${branch.key}.ws@corvex.ph`,
      firstName: 'OMDemo',
      lastName: `WS${branch.key}`,
      phone: `0919${String(3300000 + branch.id).slice(-7)}`,
    });
  }

  const territory = await ensureTerritory(client, branch);
  return { bm, collector, sales, warehouse, territory };
}

async function upsertCustomer(client, {
  code,
  firstName,
  middleName = 'OM',
  lastName,
  branch,
  territoryId,
  salesId,
  collectorId,
  outstanding,
  phoneSuffix,
}) {
  const existing = await client.query(
    `SELECT customer_id FROM customers
     WHERE customer_code = $1
     ORDER BY customer_id LIMIT 1`,
    [code]
  );

  const address = branch.key === 'gensan'
    ? 'Pioneer Avenue, Lagao, General Santos City'
    : branch.key === 'oriental'
      ? 'Rizal Street, Central, Mati City'
      : 'Quimpo Boulevard, Matina, Davao City';
  const barangay = branch.key === 'gensan' ? 'Lagao' : branch.key === 'oriental' ? 'Central' : 'Matina';
  const city = branch.key === 'gensan'
    ? 'City of General Santos'
    : branch.key === 'oriental'
      ? 'Mati City'
      : 'Davao City';
  const province = branch.key === 'gensan'
    ? 'General Santos City (HUC)'
    : branch.key === 'oriental'
      ? 'Davao Oriental'
      : 'Davao del Sur';
  const lat = branch.key === 'gensan' ? 6.1164 : branch.key === 'oriental' ? 7.0083 : 7.0731;
  const lng = branch.key === 'gensan' ? 125.1717 : branch.key === 'oriental' ? 126.2167 : 125.6128;
  const phone = `+63 917 880 ${String(phoneSuffix).padStart(4, '0')}`;

  let customerId;
  if (existing.rows[0]) {
    customerId = existing.rows[0].customer_id;
    await client.query(
      `UPDATE customers SET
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
         assigned_sales_agent_id = $15,
         account_manager_id = $16,
         branch_id = $17,
         status = 'Active',
         customer_type = 'Individual',
         phone_verification_status = 'Verified',
         updated_at = CURRENT_TIMESTAMP
       WHERE customer_id = $1`,
      [
        customerId,
        firstName,
        middleName,
        lastName,
        phone,
        `OM-DEMO-ID-${phoneSuffix}`,
        address,
        barangay,
        city,
        province,
        address.split(',')[0].trim(),
        lat,
        lng,
        territoryId,
        salesId,
        collectorId,
        branch.id,
      ]
    );
  } else {
    const inserted = await client.query(
      `INSERT INTO customers (
         branch_id, customer_code, first_name, middle_name, last_name,
         contact_phone, id_number, id_verification_status, id_type,
         address, address_barangay, address_city, address_province, address_street,
         latitude, longitude, territory_id,
         assigned_sales_agent_id, account_manager_id,
         status, customer_type, phone_verification_status
       ) VALUES (
         $1,$2,$3,$4,$5,
         $6,$7,'Verified','PhilSys',
         $8,$9,$10,$11,$12,
         $13,$14,$15,
         $16,$17,
         'Active','Individual','Verified'
       )
       RETURNING customer_id`,
      [
        branch.id,
        code,
        firstName,
        middleName,
        lastName,
        phone,
        `OM-DEMO-ID-${phoneSuffix}`,
        address,
        barangay,
        city,
        province,
        address.split(',')[0].trim(),
        lat,
        lng,
        territoryId,
        salesId,
        collectorId,
      ]
    );
    customerId = inserted.rows[0].customer_id;
  }

  await client.query(
    `INSERT INTO customer_activity (customer_id, outstanding_balance, purchase_volume, last_collection_date, last_sales_visit)
     VALUES ($1, $2, $3, CURRENT_DATE - 30, CURRENT_DATE - 14)
     ON CONFLICT (customer_id) DO UPDATE
       SET outstanding_balance = EXCLUDED.outstanding_balance,
           purchase_volume = EXCLUDED.purchase_volume,
           updated_at = CURRENT_TIMESTAMP`,
    [customerId, money(outstanding), money(Math.max(outstanding * 2, 12000))]
  );

  counts.customersUpserted += 1;
  return customerId;
}

async function ensureCreditInfo(client, customerId, { limit, dueDay, approvedBy }) {
  await client.query(
    `INSERT INTO customer_credit_info (
       customer_id, credit_limit, monthly_income, employment_status, credit_score,
       approved_by, approved_date, payment_due_day, created_at, updated_at
     ) VALUES ($1,$2,$3,'Self-employed',68,$4,CURRENT_DATE - 120,$5,NOW(),NOW())
     ON CONFLICT (customer_id) DO UPDATE
       SET credit_limit = EXCLUDED.credit_limit,
           payment_due_day = EXCLUDED.payment_due_day,
           updated_at = CURRENT_TIMESTAMP`,
    [customerId, limit, money(limit * 0.35 || 8000), approvedBy, dueDay]
  );
}

async function ensurePendingCi(client, {
  markerKey,
  customerId,
  branchId,
  submittedBy,
  requestedLimit,
  purpose,
  status = 'Pending',
  decidedBy = null,
  decidedDaysAgo = null,
}) {
  const existing = await client.query(
    `SELECT ci_id FROM credit_investigations
     WHERE customer_id = $1
       AND (
         financial_snapshot_json->>'source' = $2
         OR financial_snapshot_json->>'omDemoKey' = $3
         OR request_remarks ILIKE $4
       )
     ORDER BY ci_id DESC
     LIMIT 1`,
    [customerId, MARKER, markerKey, `%${markerKey}%`]
  );

  const snapshot = {
    source: MARKER,
    omDemoKey: markerKey,
    note: purpose,
    requested_credit_limit: requestedLimit,
  };
  const remarks = `${purpose} (${MARKER} / ${markerKey})`;
  const decidedAt = decidedDaysAgo != null ? isoDaysAgo(decidedDaysAgo, 14) : null;

  const riskLevel = Number(requestedLimit) > 50000 ? 'High' : 'Medium';
  const riskScore = Number(requestedLimit) > 50000 ? 72 : 40;
  const approvedLimit = status === 'Approved' ? requestedLimit : null;
  const decisionRemarks = status === 'Approved'
    ? 'OM demo approved sample'
    : status === 'Rejected'
      ? 'OM demo rejected sample'
      : null;
  const rejectionReason = status === 'Rejected'
    ? 'Insufficient income evidence (demo)'
    : null;

  if (existing.rows[0]) {
    const ciId = existing.rows[0].ci_id;
    await client.query(
      `UPDATE credit_investigations SET
         status = $2,
         request_reason = $3,
         purpose = $3,
         requested_credit_limit = $4,
         requested_payment_due_day = 15,
         request_remarks = $5,
         form_remarks = $5,
         financial_snapshot_json = $6::jsonb,
         risk_level = $7,
         risk_score = $8,
         risk_reasons_json = $9::jsonb,
         approved_by = $10,
         approved_credit_limit = $11,
         decided_at = $12::timestamptz,
         decision_remarks = $13,
         rejection_reason = $14,
         updated_at = CURRENT_TIMESTAMP
       WHERE ci_id = $1`,
      [
        ciId,
        status,
        purpose,
        requestedLimit,
        remarks,
        JSON.stringify(snapshot),
        riskLevel,
        riskScore,
        JSON.stringify([`Demo seed ${markerKey}`]),
        decidedBy,
        approvedLimit,
        decidedAt,
        decisionRemarks,
        rejectionReason,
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
       delinquency_status, delinquency_flags_json, payment_history_json,
       approved_by, approved_credit_limit, decided_at, decision_remarks, rejection_reason,
       created_at
     ) VALUES (
       $1,$2,$3,$4,
       $5,$5,$6,15,
       $7,$7,
       18000,$8::jsonb,
       $9,$10,$11::jsonb,'Medium',
       'Clear','[]'::jsonb,'[]'::jsonb,
       $12,$13,$14::timestamptz,$15,$16,
       COALESCE($14::timestamptz, CURRENT_TIMESTAMP) - INTERVAL '2 days'
     )
     RETURNING ci_id`,
    [
      customerId,
      branchId,
      submittedBy,
      status,
      purpose,
      requestedLimit,
      remarks,
      JSON.stringify(snapshot),
      riskLevel,
      riskScore,
      JSON.stringify([`Demo seed ${markerKey}`]),
      decidedBy,
      approvedLimit,
      decidedAt,
      decisionRemarks,
      rejectionReason,
    ]
  );
  return inserted.rows[0].ci_id;
}

async function ensureInventoryTransfer(client, {
  ref,
  sourceBranchId,
  destBranchId,
  submittedBy,
  productId,
  qty,
  status,
  approvedBy = null,
  notes,
  daysAgoSubmit = 2,
}) {
  const existing = await client.query(
    `SELECT transfer_id FROM inventory_transfers WHERE transfer_ref = $1 LIMIT 1`,
    [ref]
  );
  let transferId;
  const submittedDate = ymdDaysAgo(daysAgoSubmit);
  const decided = ['Approved', 'Completed', 'Rejected'].includes(status);
  const approvalInfo = status === 'Rejected'
    ? 'OM demo rejection sample'
    : (status === 'Approved' || status === 'Completed')
      ? 'OM demo approval sample'
      : null;
  const completedDate = decided ? submittedDate : null;

  if (existing.rows[0]) {
    transferId = existing.rows[0].transfer_id;
    await client.query(
      `UPDATE inventory_transfers SET
         source_branch_id = $2,
         destination_branch_id = $3,
         status = $4,
         submitted_by = $5,
         approved_by = $6,
         notes = $7,
         submitted_date = $8::date,
         approval_info = $9,
         completed_date = $10::date,
         updated_at = CURRENT_TIMESTAMP
       WHERE transfer_id = $1`,
      [
        transferId,
        sourceBranchId,
        destBranchId,
        status,
        submittedBy,
        approvedBy,
        notes,
        submittedDate,
        approvalInfo,
        completedDate,
      ]
    );
    await client.query(`DELETE FROM inventory_transfer_lines WHERE transfer_id = $1`, [transferId]);
  } else {
    const header = await client.query(
      `INSERT INTO inventory_transfers (
         transfer_ref, source_branch_id, destination_branch_id, status,
         submitted_by, approved_by, notes, submitted_date, approval_info, completed_date,
         created_at, updated_at
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10::date,
         $11::timestamptz, CURRENT_TIMESTAMP
       )
       RETURNING transfer_id`,
      [
        ref,
        sourceBranchId,
        destBranchId,
        status,
        submittedBy,
        approvedBy,
        notes,
        submittedDate,
        approvalInfo,
        completedDate,
        isoDaysAgo(daysAgoSubmit, 9),
      ]
    );
    transferId = header.rows[0].transfer_id;
  }

  await client.query(
    `INSERT INTO inventory_transfer_lines (transfer_id, product_id, quantity)
     VALUES ($1,$2,$3)`,
    [transferId, productId, qty]
  );
  return transferId;
}

async function ensureRestock(client, {
  ref,
  branchId,
  supplierId,
  recordedBy,
  productId,
  qty,
  status,
  approvedBy = null,
  daysAgoSubmit = 1,
}) {
  const existing = await client.query(
    `SELECT restock_id FROM restock_headers WHERE restock_ref = $1 LIMIT 1`,
    [ref]
  );
  let restockId;
  const submittedAt = isoDaysAgo(daysAgoSubmit, 11);
  const receivedDate = ymdDaysAgo(daysAgoSubmit);
  const notes = `${MARKER_NOTE} restock ${ref}`;

  const decided = ['Approved', 'Posted', 'Rejected'].includes(status);
  const approvedAt = decided ? submittedAt : null;
  const decisionRemarks = status === 'Rejected'
    ? 'OM demo restock rejection'
    : (status === 'Approved' || status === 'Posted')
      ? 'OM demo restock approval'
      : null;

  if (existing.rows[0]) {
    restockId = existing.rows[0].restock_id;
    await client.query(
      `UPDATE restock_headers SET
         branch_id = $2,
         supplier_id = $3,
         delivery_ref = $4,
         received_date = $5::date,
         recorded_by = $6,
         submitted_by = $6,
         submitted_at = $7::timestamptz,
         notes = $8,
         status = $9,
         approved_by = $10,
         approved_at = $11::timestamptz,
         decision_remarks = $12,
         updated_at = CURRENT_TIMESTAMP
       WHERE restock_id = $1`,
      [
        restockId,
        branchId,
        supplierId,
        `DLV-${ref}`,
        receivedDate,
        recordedBy,
        submittedAt,
        notes,
        status,
        approvedBy,
        approvedAt,
        decisionRemarks,
      ]
    );
    await client.query(`DELETE FROM restock_lines WHERE restock_id = $1`, [restockId]);
  } else {
    const header = await client.query(
      `INSERT INTO restock_headers (
         restock_ref, branch_id, supplier_id, delivery_ref, received_date,
         recorded_by, notes, status, submitted_by, submitted_at,
         approved_by, approved_at, decision_remarks, created_at, updated_at
       ) VALUES (
         $1,$2,$3,$4,$5::date,
         $6,$7,$8,$6,$9::timestamptz,
         $10,$11::timestamptz,$12,
         $9::timestamptz, CURRENT_TIMESTAMP
       )
       RETURNING restock_id`,
      [
        ref,
        branchId,
        supplierId,
        `DLV-${ref}`,
        receivedDate,
        recordedBy,
        notes,
        status,
        submittedAt,
        approvedBy,
        approvedAt,
        decisionRemarks,
      ]
    );
    restockId = header.rows[0].restock_id;
  }

  await client.query(
    `INSERT INTO restock_lines (restock_id, product_id, quantity)
     VALUES ($1,$2,$3)
     ON CONFLICT (restock_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
    [restockId, productId, qty]
  );
  return restockId;
}

async function ensureBranchTransfer(client, {
  markerKey,
  customerId,
  sourceBranchId,
  targetBranchId,
  requestedBy,
  reason,
  proposedTerritoryId,
  proposedSalesId,
  proposedCollectorId,
  receivingBmId,
  sourceBmId,
  status = 'Pending OM',
}) {
  const existing = await client.query(
    `SELECT transfer_id FROM customer_branch_transfers
     WHERE customer_id = $1
       AND (
         snapshot_json->>'omDemoKey' = $2
         OR reason ILIKE $3
       )
     ORDER BY transfer_id DESC
     LIMIT 1`,
    [customerId, markerKey, `%${markerKey}%`]
  );

  const snapshot = {
    omDemoKey: markerKey,
    source: MARKER,
    note: reason,
    timeline: [
      {
        at: isoDaysAgo(3, 9),
        step: 'submitted',
        actor_id: requestedBy,
        note: 'SA submitted transfer request (OM demo).',
      },
      {
        at: isoDaysAgo(2, 11),
        step: 'receiving',
        actor_id: receivingBmId,
        note: 'Receiving BM proposed staffing (OM demo).',
      },
      {
        at: isoDaysAgo(1, 14),
        step: 'source_release',
        actor_id: sourceBmId,
        note: 'Source BM released to OM (OM demo).',
      },
    ],
  };
  const reasonText = `${reason} (${MARKER} / ${markerKey})`;

  if (existing.rows[0]) {
    const transferId = existing.rows[0].transfer_id;
    await client.query(
      `UPDATE customer_branch_transfers SET
         source_branch_id = $2,
         target_branch_id = $3,
         status = $4,
         reason = $5,
         requested_by = $6,
         proposed_territory_id = $7,
         proposed_assigned_sales_agent_id = $8,
         proposed_account_manager_id = $9,
         receiving_bm_id = $10,
         source_bm_id = $11,
         source_release_note = $12,
         snapshot_json = $13::jsonb,
         decided_at = NULL,
         om_decided_by = NULL,
         updated_at = CURRENT_TIMESTAMP
       WHERE transfer_id = $1`,
      [
        transferId,
        sourceBranchId,
        targetBranchId,
        status,
        reasonText,
        requestedBy,
        proposedTerritoryId,
        proposedSalesId,
        proposedCollectorId,
        receivingBmId,
        sourceBmId,
        'Released for OM final approval (demo)',
        JSON.stringify(snapshot),
      ]
    );
    return transferId;
  }

  const inserted = await client.query(
    `INSERT INTO customer_branch_transfers (
       customer_id, source_branch_id, target_branch_id, status, reason, requested_by,
       snapshot_json, proposed_territory_id,
       proposed_assigned_sales_agent_id, proposed_account_manager_id,
       receiving_bm_id, source_bm_id, source_release_note,
       address_city, address_barangay, address_province, address_street, address,
       latitude, longitude, created_at, updated_at
     ) VALUES (
       $1,$2,$3,$4,$5,$6,
       $7::jsonb,$8,
       $9,$10,
       $11,$12,$13,
       $14,$15,$16,$17,$18,
       $19,$20,$21::timestamptz, CURRENT_TIMESTAMP
     )
     RETURNING transfer_id`,
    [
      customerId,
      sourceBranchId,
      targetBranchId,
      status,
      reasonText,
      requestedBy,
      JSON.stringify(snapshot),
      proposedTerritoryId,
      proposedSalesId,
      proposedCollectorId,
      receivingBmId,
      sourceBmId,
      'Released for OM final approval (demo)',
      'Davao City',
      'Matina',
      'Davao del Sur',
      'Relocation Avenue',
      'Relocation Avenue, Matina, Davao City',
      7.08,
      125.62,
      isoDaysAgo(3, 9),
    ]
  );
  return inserted.rows[0].transfer_id;
}

async function ensureOverdueInvoice(client, {
  invoiceMarker,
  customerId,
  branchId,
  salesId,
  productId,
  paymentMethodId,
  amount,
  daysOverdue,
}) {
  const existing = await client.query(
    `SELECT sales_invoices_id FROM sales_invoices
     WHERE customer_id = $1 AND notes ILIKE $2
     ORDER BY sales_invoices_id DESC LIMIT 1`,
    [customerId, `%${invoiceMarker}%`]
  );

  const due = ymdDaysAgo(daysOverdue);
  const invDate = ymdDaysAgo(daysOverdue + 90);
  const total = money(amount);
  const monthly = money(total / 6);

  if (existing.rows[0]) {
    const invoiceId = existing.rows[0].sales_invoices_id;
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
         notes = $6,
         updated_at = CURRENT_TIMESTAMP
       WHERE sales_invoices_id = $1`,
      [
        invoiceId,
        invDate,
        due,
        total,
        monthly,
        `Installment overdue (${MARKER} / ${invoiceMarker})`,
      ]
    );
    await client.query(`DELETE FROM sales_invoice_items WHERE invoices_id = $1`, [invoiceId]);
    await client.query(
      `INSERT INTO sales_invoice_items (invoices_id, product_id, quantity, unit_price, line_total)
       VALUES ($1,$2,1,$3,$3)`,
      [invoiceId, productId, total]
    );
    await client.query(
      `UPDATE customer_activity
       SET outstanding_balance = $2, updated_at = CURRENT_TIMESTAMP
       WHERE customer_id = $1`,
      [customerId, total]
    );
    return invoiceId;
  }

  const invoiceNumber = `INV-OMD-${invoiceMarker.replace(/[^A-Z0-9]/gi, '').slice(-10)}-${Date.now().toString().slice(-4)}`;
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
      invDate,
      due,
      total,
      paymentMethodId,
      `Installment overdue (${MARKER} / ${invoiceMarker})`,
      monthly,
    ]
  );
  const invoiceId = header.rows[0].sales_invoices_id;
  await client.query(
    `INSERT INTO sales_invoice_items (invoices_id, product_id, quantity, unit_price, line_total)
     VALUES ($1,$2,1,$3,$3)`,
    [invoiceId, productId, total]
  );
  await chargeCustomerForSale(client, {
    customerId,
    amount: total,
    purchaseAmount: total,
  });
  await client.query(
    `UPDATE customer_activity
     SET outstanding_balance = $2, updated_at = CURRENT_TIMESTAMP
     WHERE customer_id = $1`,
    [customerId, total]
  );
  return invoiceId;
}

async function ensurePaymentHistory(client, {
  paymentMarker,
  customerId,
  collectorId,
  branchId,
  invoiceId,
  paymentMethodId,
  previousBalance,
  paymentAmount,
  daysAgoPay,
}) {
  const existing = await client.query(
    `SELECT ch.credit_id
     FROM credit_history ch
     WHERE ch.customer_id = $1
       AND ch.sales_id = $2
       AND EXISTS (
         SELECT 1 FROM collection_payment cp
         WHERE cp.collectionpayment_id = ch.collection_id
           AND cp.notes ILIKE $3
       )
     LIMIT 1`,
    [customerId, invoiceId, `%${paymentMarker}%`]
  );
  if (existing.rows[0]) return existing.rows[0].credit_id;

  const payDate = ymdDaysAgo(daysAgoPay);
  const paid = money(paymentAmount);
  // receipt_number is VARCHAR(25) in schema — keep short + stable.
  const receiptNumber = `OMD${String(customerId).padStart(5, '0')}${String(daysAgoPay).padStart(3, '0')}`.slice(0, 25);
  const pay = await client.query(
    `INSERT INTO collection_payment (
       receipt_number, customer_id, collector_id, branch_id, amount,
       payment_date, payment_time, payment_method_id, status, notes
     ) VALUES ($1,$2,$3,$4,$5,$6::date,'10:30:00',$7,'Completed',$8)
     RETURNING collectionpayment_id`,
    [
      receiptNumber,
      customerId,
      collectorId,
      branchId,
      paid,
      payDate,
      paymentMethodId,
      `Partial collection (${MARKER} / ${paymentMarker})`,
    ]
  );
  await client.query(
    `INSERT INTO digital_receipts (collection_id, receipt_number, receipt_date, generated_by)
     VALUES ($1, $2, ($3::date + TIME '10:30:00')::timestamp, $4)
     ON CONFLICT (receipt_number) DO NOTHING`,
    [pay.rows[0].collectionpayment_id, receiptNumber, payDate, collectorId]
  );
  const remaining = money(Math.max(0, previousBalance - paid));
  const ch = await client.query(
    `INSERT INTO credit_history (
       customer_id, sales_id, collection_id, previous_balance, payment_amount,
       remaining_balance, payment_status, transaction_date
     ) VALUES ($1,$2,$3,$4,$5,$6,'Partial',$7::date)
     RETURNING credit_id`,
    [
      customerId,
      invoiceId,
      pay.rows[0].collectionpayment_id,
      money(previousBalance),
      paid,
      remaining,
      payDate,
    ]
  );
  counts.creditHistoryRows += 1;
  return ch.rows[0].credit_id;
}

async function ensureFarVisit(client, { customerId, collectorId, visitDate, outcome }) {
  const existing = await client.query(
    `SELECT visit_id FROM field_visits
     WHERE customer_id = $1
       AND user_id = $2
       AND scheduled_date = $3::date
       AND visit_type = 'Collection'
     ORDER BY visit_id DESC LIMIT 1`,
    [customerId, collectorId, visitDate]
  );
  if (existing.rows[0]) return existing.rows[0].visit_id;

  try {
    const visit = await client.query(
      `INSERT INTO field_visits (
         customer_id, user_id, visit_type, scheduled_date, status, visit_outcome
       ) VALUES ($1,$2,'Collection',$3::date,'Completed',$4)
       RETURNING visit_id`,
      [customerId, collectorId, visitDate, outcome]
    );
    return visit.rows[0].visit_id;
  } catch (err) {
    // Unique day index may already hold another Collection visit — reuse it.
    if (err?.code === '23505') {
      const raced = await client.query(
        `SELECT visit_id FROM field_visits
         WHERE customer_id = $1 AND scheduled_date = $2::date AND visit_type = 'Collection'
         ORDER BY visit_id DESC LIMIT 1`,
        [customerId, visitDate]
      );
      if (raced.rows[0]) return raced.rows[0].visit_id;
    }
    throw err;
  }
}

async function ensureFar(client, {
  farMarker,
  customerId,
  collectorId,
  activityType,
  followUpReason = null,
  remarks,
  daysAgo = 5,
}) {
  const existing = await client.query(
    `SELECT report_id, visit_id FROM field_activity_reports
     WHERE customer_id = $1 AND remarks ILIKE $2
     ORDER BY report_id DESC LIMIT 1`,
    [customerId, `%${farMarker}%`]
  );
  const text = `${remarks} (${MARKER} / ${farMarker})`;
  const visitDate = ymdDaysAgo(daysAgo);
  const visitId = await ensureFarVisit(client, {
    customerId,
    collectorId,
    visitDate,
    outcome: activityType || 'No Payment',
  });
  // Prefer values present on both migration 102 and 108 check constraints.
  // (Some DBs still lack return_visit until 108 is applied.)
  const allowedFollow = new Set(['ptp', 'retry', 'bm_review', 'dispute_hold', 'return_visit']);
  let follow = allowedFollow.has(String(followUpReason || '').trim())
    ? String(followUpReason).trim()
    : null;
  if (follow === 'return_visit') follow = 'retry';

  if (existing.rows[0]) {
    await client.query(
      `UPDATE field_activity_reports SET
         visit_id = COALESCE($2, visit_id),
         user_id = $3,
         activity_type = $4,
         follow_up_reason = $5,
         remarks = $6,
         sync_status = 'Synced',
         review_status = 'Submitted',
         created_at = $7::timestamptz,
         updated_at = CURRENT_TIMESTAMP
       WHERE report_id = $1`,
      [
        existing.rows[0].report_id,
        visitId,
        collectorId,
        activityType,
        follow,
        text,
        isoDaysAgo(daysAgo, 16),
      ]
    );
    return existing.rows[0].report_id;
  }

  const ins = await client.query(
    `INSERT INTO field_activity_reports (
       visit_id, user_id, customer_id, activity_type, follow_up_reason,
       remarks, sync_status, review_status, created_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6, 'Synced', 'Submitted', $7::timestamptz
     )
     RETURNING report_id`,
    [visitId, collectorId, customerId, activityType, follow, text, isoDaysAgo(daysAgo, 16)]
  );
  counts.fars += 1;
  return ins.rows[0].report_id;
}

async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // ── Branches ────────────────────────────────────────────────────────────
    const branches = [];
    for (const def of BRANCH_NEEDLES) {
      const row = await branchByName(client, def.needle);
      if (row) branches.push({ ...row, key: def.key, label: def.label });
    }
    if (branches.length < 2) {
      throw new Error(
        'Need at least 2 Active branches matching Davao City / General Santos / Davao Oriental.'
      );
    }

    // ── OM ──────────────────────────────────────────────────────────────────
    let om = await userByRoleBranch(client, 'operating_manager', null, [
      'bianca.yap@corvexph.site',
      'om@corvex.ph',
      'operating.manager@corvex.ph',
    ]);
    if (!om) {
      om = await ensureUser(client, {
        roleSlug: 'operating_manager',
        branchId: null,
        email: 'om.demo@corvex.ph',
        firstName: 'Operating',
        lastName: 'ManagerDemo',
        phone: '09170000001',
      });
      console.log(`Created demo OM ${om.email} / ${SEED_PASSWORD} (new account only).`);
    } else if (PROTECTED_EMAILS.has(String(om.email).toLowerCase())) {
      console.log(`Reusing protected OM ${om.email} (password unchanged).`);
    } else {
      console.log(`Reusing existing OM ${om.email} (password unchanged).`);
    }
    summary.omEmail = om.email;

    // ── Staff packs ─────────────────────────────────────────────────────────
    const packs = new Map();
    for (const branch of branches) {
      packs.set(branch.key, await ensureStaffPack(client, branch));
    }
    const davao = branches.find((b) => b.key === 'davao') || branches[0];
    const gensan = branches.find((b) => b.key === 'gensan') || branches[1];
    const oriental = branches.find((b) => b.key === 'oriental') || null;
    const packD = packs.get(davao.key);
    const packG = packs.get(gensan.key);
    const packO = oriental ? packs.get(oriental.key) : null;

    // ── Products / suppliers / payment methods ──────────────────────────────
    const productRes = await client.query(
      `SELECT id, name, unit_price, supplier_id FROM products
       WHERE COALESCE(status, 'Active') = 'Active'
         AND supplier_id IS NOT NULL
       ORDER BY id LIMIT 5`
    );
    if (!productRes.rows.length) {
      throw new Error('No Active products with supplier_id found (required for restocks).');
    }
    const products = productRes.rows;
    const product = products[0];

    const supplierRes = await client.query(
      `SELECT suppliers_id, supplier_name FROM suppliers
       WHERE suppliers_id = $1 AND COALESCE(status, 'Active') = 'Active'
       LIMIT 1`,
      [product.supplier_id]
    );
    if (!supplierRes.rows[0]) {
      throw new Error(`Supplier ${product.supplier_id} missing/inactive for product ${product.id}.`);
    }
    const supplier = supplierRes.rows[0];

    const payMethod = await client.query(
      `SELECT payment_method_id FROM payment_methods
       WHERE method_name ILIKE 'Cash' OR method_name ILIKE '%credit%'
       ORDER BY payment_method_id LIMIT 1`
    );
    if (!payMethod.rows[0]) throw new Error('No payment method found.');
    const paymentMethodId = payMethod.rows[0].payment_method_id;

    const policies = await loadCreditPolicies(client);
    const ceiling = Number(policies.max_first_limit || DEFAULT_CREDIT_POLICIES.max_first_limit);
    const escalatedA = money(ceiling + 25000);
    const escalatedB = money(ceiling + 55000);
    const routineLimit = money(Math.max(1000, Math.min(ceiling * 0.4, ceiling - 1000)));

    // ── CI customers + investigations ───────────────────────────────────────
    const ciCustomers = [
      {
        key: 'ci-esc-1',
        code: 'OM-DEMO-CI-ESC-01',
        first: 'Escalated',
        last: 'Creditone',
        branch: davao,
        pack: packD,
        limitReq: escalatedA,
        purpose: 'Expansion credit above BM ceiling — fleet inventory support',
        escalated: true,
        phone: 101,
      },
      {
        key: 'ci-esc-2',
        code: 'OM-DEMO-CI-ESC-02',
        first: 'Escalated',
        last: 'Credittwo',
        branch: gensan,
        pack: packG,
        limitReq: escalatedB,
        purpose: 'High-limit working capital above BM ceiling — wholesale restock',
        escalated: true,
        phone: 102,
      },
      {
        key: 'ci-routine',
        code: 'OM-DEMO-CI-ROUTINE',
        first: 'Routine',
        last: 'Belowceiling',
        branch: davao,
        pack: packD,
        limitReq: routineLimit,
        purpose: 'Routine first-credit within BM ceiling (negative control)',
        escalated: false,
        phone: 103,
      },
      {
        key: 'ci-approved',
        code: 'OM-DEMO-CI-APPROVED',
        first: 'Decided',
        last: 'Approvedci',
        branch: davao,
        pack: packD,
        limitReq: escalatedA,
        purpose: 'Previously approved escalated CI (history demo)',
        status: 'Approved',
        phone: 104,
      },
      {
        key: 'ci-rejected',
        code: 'OM-DEMO-CI-REJECTED',
        first: 'Decided',
        last: 'Rejectedci',
        branch: gensan,
        pack: packG,
        limitReq: escalatedB,
        purpose: 'Previously rejected escalated CI (history demo)',
        status: 'Rejected',
        phone: 105,
      },
    ];

    for (const spec of ciCustomers) {
      const customerId = await upsertCustomer(client, {
        code: spec.code,
        firstName: spec.first,
        lastName: spec.last,
        branch: spec.branch,
        territoryId: spec.pack.territory.territory_id,
        salesId: spec.pack.sales.id,
        collectorId: spec.pack.collector.id,
        outstanding: 0,
        phoneSuffix: spec.phone,
      });
      await ensureCreditInfo(client, customerId, {
        limit: 0,
        dueDay: 15,
        approvedBy: spec.pack.bm.id,
      });
      const status = spec.status || 'Pending';
      const ciId = await ensurePendingCi(client, {
        markerKey: spec.key,
        customerId,
        branchId: spec.branch.id,
        submittedBy: spec.pack.sales.id,
        requestedLimit: spec.limitReq,
        purpose: spec.purpose,
        status,
        decidedBy: status === 'Pending' ? null : om.id,
        decidedDaysAgo: status === 'Pending' ? null : (status === 'Approved' ? 4 : 6),
      });
      if (status === 'Pending' && spec.escalated) {
        counts.cisPendingEscalated += 1;
        summary.escalatedCiRefs.push(`CI#${ciId} ${spec.code} ₱${spec.limitReq}`);
      } else if (status === 'Pending') {
        counts.cisPendingRoutine += 1;
        summary.routineCiRef = `CI#${ciId} ${spec.code} ₱${spec.limitReq} (≤ ceiling ₱${ceiling})`;
      } else {
        counts.cisDecided += 1;
      }
    }

    // ── Inventory transfers ─────────────────────────────────────────────────
    const transferSpecs = [
      {
        ref: 'OM-DEMO-TRF-01',
        source: davao,
        dest: gensan,
        pack: packD,
        status: 'Pending Approval',
        qty: 12,
        days: 3,
        product: products[0],
      },
      {
        ref: 'OM-DEMO-TRF-02',
        source: gensan,
        dest: davao,
        pack: packG,
        status: 'Submitted',
        qty: 8,
        days: 1,
        product: products[1] || products[0],
      },
      {
        ref: 'OM-DEMO-TRF-DEC',
        source: davao,
        dest: gensan,
        pack: packD,
        status: 'Rejected',
        qty: 4,
        days: 10,
        product: products[0],
        decided: true,
      },
    ];
    for (const spec of transferSpecs) {
      await ensureInventoryTransfer(client, {
        ref: spec.ref,
        sourceBranchId: spec.source.id,
        destBranchId: spec.dest.id,
        submittedBy: spec.pack.warehouse.id,
        productId: spec.product.id,
        qty: spec.qty,
        status: spec.status,
        approvedBy: spec.decided ? om.id : null,
        notes: `${MARKER_NOTE} inventory transfer ${spec.ref}`,
        daysAgoSubmit: spec.days,
      });
      if (spec.decided) counts.inventoryTransfersDecided += 1;
      else {
        counts.inventoryTransfersPending += 1;
        summary.transferRefs.push(spec.ref);
      }
    }

    // ── Central restocks ────────────────────────────────────────────────────
    const restockSpecs = [
      {
        ref: 'OM-DEMO-RST-01',
        branch: davao,
        pack: packD,
        status: 'Pending Approval',
        qty: 40,
        days: 2,
      },
      {
        ref: 'OM-DEMO-RST-02',
        branch: gensan,
        pack: packG,
        status: 'Pending Approval',
        qty: 28,
        days: 1,
      },
      {
        ref: 'OM-DEMO-RST-DEC',
        branch: davao,
        pack: packD,
        status: 'Rejected',
        qty: 10,
        days: 8,
        decided: true,
      },
    ];
    for (const spec of restockSpecs) {
      await ensureRestock(client, {
        ref: spec.ref,
        branchId: spec.branch.id,
        supplierId: supplier.suppliers_id,
        recordedBy: spec.pack.warehouse.id,
        productId: product.id,
        qty: spec.qty,
        status: spec.status,
        approvedBy: spec.decided ? om.id : null,
        daysAgoSubmit: spec.days,
      });
      if (spec.decided) counts.restocksDecided += 1;
      else {
        counts.restocksPending += 1;
        summary.restockRefs.push(spec.ref);
      }
    }

    // ── Branch transfers (Pending OM) ───────────────────────────────────────
    const xferCustomerSpecs = [
      {
        key: 'bxfer-1',
        code: 'OM-DEMO-BXFER-01',
        first: 'Branchxfer',
        last: 'One',
        source: davao,
        target: gensan,
        sourcePack: packD,
        targetPack: packG,
        reason: 'Customer relocated to General Santos — request permanent branch transfer',
        phone: 201,
      },
      {
        key: 'bxfer-2',
        code: 'OM-DEMO-BXFER-02',
        first: 'Branchxfer',
        last: 'Two',
        source: gensan,
        target: davao,
        sourcePack: packG,
        targetPack: packD,
        reason: 'Work reassignment — customer now served from Davao City territory',
        phone: 202,
      },
    ];
    for (const spec of xferCustomerSpecs) {
      const customerId = await upsertCustomer(client, {
        code: spec.code,
        firstName: spec.first,
        lastName: spec.last,
        branch: spec.source,
        territoryId: spec.sourcePack.territory.territory_id,
        salesId: spec.sourcePack.sales.id,
        collectorId: spec.sourcePack.collector.id,
        outstanding: 2500,
        phoneSuffix: spec.phone,
      });
      await ensureCreditInfo(client, customerId, {
        limit: 15000,
        dueDay: 10,
        approvedBy: spec.sourcePack.bm.id,
      });
      const transferId = await ensureBranchTransfer(client, {
        markerKey: spec.key,
        customerId,
        sourceBranchId: spec.source.id,
        targetBranchId: spec.target.id,
        requestedBy: spec.sourcePack.sales.id,
        reason: spec.reason,
        proposedTerritoryId: spec.targetPack.territory.territory_id,
        proposedSalesId: spec.targetPack.sales.id,
        proposedCollectorId: spec.targetPack.collector.id,
        receivingBmId: spec.targetPack.bm.id,
        sourceBmId: spec.sourcePack.bm.id,
      });
      counts.branchTransfersPending += 1;
      summary.branchTransferRefs.push(`#${transferId} ${spec.code}`);
    }

    // ── Overdue accounts by aging bucket ────────────────────────────────────
    const overdueSpecs = [
      // 1–30
      {
        code: 'OM-DEMO-OD-130-A', first: 'Early', last: 'Overduealpha', days: 15, amount: 6200,
        bucket: '1-30', branch: davao, pack: packD, far: { type: 'Customer Refused', follow: 'bm_review', remarks: 'Refusal reason: Cannot pay\nMissed scheduled installment' }, pay: true, phone: 301,
      },
      {
        code: 'OM-DEMO-OD-130-B', first: 'Early', last: 'Overduebravo', days: 28, amount: 4800,
        bucket: '1-30', branch: gensan, pack: packG, far: { type: 'Promise to Pay', follow: 'ptp', remarks: 'Promised payment next week' }, pay: true, phone: 302,
      },
      // 31–60
      {
        code: 'OM-DEMO-OD-3160-A', first: 'Watch', last: 'Overduecharlie', days: 40, amount: 9100,
        bucket: '31-60', branch: davao, pack: packD, far: { type: 'Customer Refused', follow: 'bm_review', remarks: 'Customer refused collection visit' }, pay: true, phone: 303,
      },
      {
        code: 'OM-DEMO-OD-3160-B', first: 'Watch', last: 'Overduedelta', days: 55, amount: 7600,
        bucket: '31-60', branch: gensan, pack: packG, far: { type: 'Customer Not Available', follow: 'retry', remarks: 'Not home on third attempt' }, pay: false, phone: 304,
      },
      // 61–90 long
      {
        code: 'OM-DEMO-OD-6190-A', first: 'Long', last: 'Overdueecho', days: 65, amount: 12400,
        bucket: '61-90', branch: davao, pack: packD, far: { type: 'Payment Dispute', follow: 'bm_review', remarks: 'Disputes remaining balance' }, pay: true, phone: 305,
      },
      {
        code: 'OM-DEMO-OD-6190-B', first: 'Long', last: 'Overduefoxtrot', days: 75, amount: 15800,
        bucket: '61-90', branch: gensan, pack: packG, far: { type: 'No Payment', follow: 'bm_review', remarks: 'Escalated to BM review queue' }, pay: true, phone: 306,
      },
      {
        code: 'OM-DEMO-OD-6190-C', first: 'Long', last: 'Overduegolf', days: 88, amount: 11200,
        bucket: '61-90', branch: oriental || davao, pack: packO || packD, far: { type: 'Promise to Pay', follow: 'retry', remarks: 'Return visit / retry scheduled' }, pay: false, phone: 307,
      },
      // 90+ severe
      {
        code: 'OM-DEMO-OD-90P-A', first: 'Severe', last: 'Overduehotel', days: 95, amount: 18600,
        bucket: '90+', branch: davao, pack: packD, far: { type: 'Payment Dispute', follow: 'dispute_hold', remarks: 'On dispute hold pending ledger check' }, pay: true, phone: 308,
      },
      {
        code: 'OM-DEMO-OD-90P-B', first: 'Severe', last: 'Overdueindia', days: 120, amount: 22100,
        bucket: '90+', branch: gensan, pack: packG, far: { type: 'Customer Not Available', follow: 'bm_review', remarks: 'Customer not found on repeated visits' }, pay: false, phone: 309,
      },
      {
        code: 'OM-DEMO-OD-90P-C', first: 'Severe', last: 'Overduejuliet', days: 150, amount: 25400,
        bucket: '90+', branch: oriental || davao, pack: packO || packD, far: { type: 'Customer Not Available', follow: 'retry', remarks: 'Repeated unavailable — delayed collections' }, pay: true, phone: 310,
      },
    ];

    for (const spec of overdueSpecs) {
      const customerId = await upsertCustomer(client, {
        code: spec.code,
        firstName: spec.first,
        lastName: spec.last,
        branch: spec.branch,
        territoryId: spec.pack.territory.territory_id,
        salesId: spec.pack.sales.id,
        collectorId: spec.pack.collector.id,
        outstanding: spec.amount,
        phoneSuffix: spec.phone,
      });
      await ensureCreditInfo(client, customerId, {
        limit: money(spec.amount + 5000),
        dueDay: 10,
        approvedBy: spec.pack.bm.id,
      });

      // If we seed payment history, inflate invoice so remainder after payment ≈ target outstanding.
      const paymentAmt = spec.pay ? money(Math.min(1500, spec.amount * 0.15)) : 0;
      const invoiceTotal = money(spec.amount + paymentAmt);
      const invoiceId = await ensureOverdueInvoice(client, {
        invoiceMarker: spec.code,
        customerId,
        branchId: spec.branch.id,
        salesId: spec.pack.sales.id,
        productId: product.id,
        paymentMethodId,
        amount: invoiceTotal,
        daysOverdue: spec.days,
      });

      // Clear marker-owned prior credit_history for this invoice so re-runs stay idempotent
      // without leaving remainder math wrong after amount changes.
      if (spec.pay) {
        await client.query(
          `DELETE FROM credit_history
           WHERE sales_id = $1
             AND collection_id IN (
               SELECT collectionpayment_id FROM collection_payment
               WHERE notes ILIKE $2
             )`,
          [invoiceId, `%${spec.code}%`]
        );
        await client.query(
          `DELETE FROM digital_receipts
           WHERE collection_id IN (
             SELECT collectionpayment_id FROM collection_payment
             WHERE customer_id = $1 AND notes ILIKE $2
           )`,
          [customerId, `%${spec.code}%`]
        );
        await client.query(
          `DELETE FROM collection_payment
           WHERE customer_id = $1 AND notes ILIKE $2`,
          [customerId, `%${spec.code}%`]
        );
        await ensurePaymentHistory(client, {
          paymentMarker: spec.code,
          customerId,
          collectorId: spec.pack.collector.id,
          branchId: spec.branch.id,
          invoiceId,
          paymentMethodId,
          previousBalance: invoiceTotal,
          paymentAmount: paymentAmt,
          daysAgoPay: Math.max(spec.days + 20, 35),
        });
        // Pin outstanding to intended remainder after payment.
        await client.query(
          `UPDATE customer_activity
           SET outstanding_balance = $2, updated_at = CURRENT_TIMESTAMP
           WHERE customer_id = $1`,
          [customerId, money(spec.amount)]
        );
      }

      if (spec.far) {
        await ensureFar(client, {
          farMarker: spec.code,
          customerId,
          collectorId: spec.pack.collector.id,
          activityType: spec.far.type,
          followUpReason: spec.far.follow,
          remarks: spec.far.remarks,
          daysAgo: Math.min(14, Math.max(2, Math.floor(spec.days / 10))),
        });
      } else {
        // Ensure no leftover FAR from prior seed for negative-control account.
        await client.query(
          `DELETE FROM field_activity_reports
           WHERE customer_id = $1 AND remarks ILIKE $2`,
          [customerId, `%${spec.code}%`]
        );
      }

      if (spec.days >= 90) {
        try {
          const alert = await upsertOpenOperationalAlert(client, {
            branchId: spec.branch.id,
            alertType: 'Delinquency',
            severity: 'High',
            title: `Severe overdue: ${spec.first} ${spec.last}`,
            message: `${spec.code} is ${spec.days} days overdue with ₱${money(spec.amount).toLocaleString('en-PH')} outstanding (${MARKER}).`,
            sourceKey: `om-demo-delinquency:${spec.code}`,
            entityType: 'customer',
            entityId: customerId,
            linkPath: '/operating-manager/reports?tab=delinquency',
          });
          if (alert.created) counts.alerts += 1;
        } catch (alertErr) {
          console.warn('Optional delinquency alert skipped:', alertErr.message);
        }
      }

      counts.overdueAccounts += 1;
      summary.overdueByBucket[spec.bucket].push(
        `${spec.code} (${spec.days}d, ₱${money(spec.amount)})`
      );
    }

    await backfillMissingInstallmentSchedules(client);
    await client.query('COMMIT');

    console.log('');
    console.log('Operating Manager demo seed ready');
    console.log('────────────────────────────────────────');
    console.log(`  Marker:                 ${MARKER}`);
    console.log(`  Branches used:          ${branches.map((b) => b.name).join(' | ')}`);
    console.log(`  BM ceiling (policies):  ₱${ceiling.toLocaleString('en-PH')}`);
    console.log(`  OM login email:         ${summary.omEmail}`);
    console.log(`  Users created (new):    ${counts.usersCreated}`);
    console.log(`  Customers upserted:     ${counts.customersUpserted}`);
    console.log(`  Escalated CI pending:   ${counts.cisPendingEscalated}`);
    console.log(`  Routine CI pending:     ${counts.cisPendingRoutine} (should NOT appear in OM Escalated CI)`);
    console.log(`  Decided CI samples:     ${counts.cisDecided}`);
    console.log(`  Inventory xfers pending:${counts.inventoryTransfersPending}`);
    console.log(`  Restocks pending:       ${counts.restocksPending}`);
    console.log(`  Branch xfers Pending OM:${counts.branchTransfersPending}`);
    console.log(`  Overdue accounts:       ${counts.overdueAccounts}`);
    console.log(`  Credit history rows:    ${counts.creditHistoryRows}`);
    console.log(`  FAR reason rows:        ${counts.fars}`);
    console.log(`  Ops alerts (optional):  ${counts.alerts}`);
    console.log('────────────────────────────────────────');
    console.log('Sample Approval Center refs');
    console.log(`  Escalated CI:     ${summary.escalatedCiRefs.join(' ; ') || '(none)'}`);
    console.log(`  Routine CI ctrl:  ${summary.routineCiRef || '(none)'}`);
    console.log(`  Inv. transfers:   ${summary.transferRefs.join(', ') || '(none)'}`);
    console.log(`  Restocks:         ${summary.restockRefs.join(', ') || '(none)'}`);
    console.log(`  Branch transfers: ${summary.branchTransferRefs.join(' ; ') || '(none)'}`);
    console.log('Sample overdue by bucket');
    for (const bucket of ['1-30', '31-60', '61-90', '90+']) {
      console.log(`  ${bucket}: ${summary.overdueByBucket[bucket].join(' ; ')}`);
    }
    console.log('────────────────────────────────────────');
    console.log('Verify as Operating Manager:');
    console.log('  1. Open /operating-manager/operations/approval-center');
    console.log('     → Escalated Credit (CI), Inventory Transfers, Central Restocks, Branch Transfers');
    console.log('     Confirm requester, reason, submitted datetime, and Pending status.');
    console.log('  2. Review details → Approve/Reject → decision recorded with timestamp.');
    console.log('  3. Open /operating-manager/reports?tab=delinquency (All branches)');
    console.log('     → Long-overdue account monitoring; filters All / 61+ / 90+.');
    console.log('  4. Inspect an account → payment history + overdue reason + Sales Agent.');
    console.log('');
    console.log('New staff only (if created): password Corvex@2026');
    console.log('Protected live OM/BM/superadmin passwords were not changed.');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    console.error('Seed failed:', err.message);
    if (err.stack) console.error(err.stack);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
