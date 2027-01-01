/**
 * Shared helpers for additive Sales Agent / Customer module demo seeders.
 * Reuses existing branches, staff, products, and territories — never wipes users.
 */
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import pg from 'pg';
import { SEED_PASSWORD_HASH } from './seedDefaults.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

export function assertSeedAllowed(confirmEnvKey) {
  if (!process.env.DB_PASSWORD) {
    console.error('DB_PASSWORD is not set. Add it to .env and retry.');
    process.exit(1);
  }
  const host = process.env.DB_HOST || 'localhost';
  const isLocal = ['localhost', '127.0.0.1', '::1'].includes(host);
  if (!isLocal && process.env[confirmEnvKey] !== 'YES') {
    console.error(
      `Refusing non-localhost seed. Set ${confirmEnvKey}=YES to run against a remote DB.`
    );
    process.exit(1);
  }
}

export function createSeedPool() {
  return new pg.Pool({
    user: process.env.DB_USER || 'postgres',
    host: process.env.DB_HOST || 'localhost',
    database: process.env.DB_NAME || 'corvex',
    password: process.env.DB_PASSWORD,
    port: Number(process.env.DB_PORT) || 5432,
  });
}

export function money(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

export function manilaTodayIso() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function ymdDaysAgo(days) {
  const today = manilaTodayIso();
  const d = new Date(`${today}T12:00:00`);
  d.setDate(d.getDate() - Number(days || 0));
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export async function branchByName(client, needle = 'Davao City') {
  const result = await client.query(
    `SELECT id, name,
            latitude::float AS latitude,
            longitude::float AS longitude
     FROM branches
     WHERE name ILIKE $1
       AND COALESCE(status, 'Active') = 'Active'
     ORDER BY id
     LIMIT 1`,
    [`%${needle}%`]
  );
  return result.rows[0] || null;
}

export async function userByRoleBranch(client, roleSlug, branchId, preferredEmails = []) {
  if (preferredEmails.length) {
    const preferred = await client.query(
      `SELECT u.id, u.email, u.first_name, u.last_name, u.full_name, u.branch_id, u.employee_id
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
       WHERE r.slug = $1
         AND COALESCE(u.status, 'Active') = 'Active'
         AND LOWER(u.email) = ANY($2::text[])
         AND ($3::int IS NULL OR u.branch_id = $3)
       ORDER BY u.id
       LIMIT 1`,
      [roleSlug, preferredEmails.map((e) => e.toLowerCase()), branchId]
    );
    if (preferred.rows[0]) return preferred.rows[0];
  }
  const result = await client.query(
    `SELECT u.id, u.email, u.first_name, u.last_name, u.full_name, u.branch_id, u.employee_id
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE r.slug = $1
       AND COALESCE(u.status, 'Active') = 'Active'
       AND ($2::int IS NULL OR u.branch_id = $2)
     ORDER BY u.id
     LIMIT 1`,
    [roleSlug, branchId]
  );
  return result.rows[0] || null;
}

export async function ensureStaffUser(client, {
  roleSlug,
  branchId,
  email,
  firstName,
  lastName,
  employeeId,
}) {
  const existing = await client.query(
    `SELECT u.id, u.email, u.branch_id
     FROM users u
     WHERE LOWER(u.email) = LOWER($1)
     LIMIT 1`,
    [email]
  );
  if (existing.rows[0]) {
    await client.query(
      `UPDATE users
       SET branch_id = COALESCE($2, branch_id),
           status = 'Active'
       WHERE id = $1`,
      [existing.rows[0].id, branchId]
    );
    return existing.rows[0];
  }
  const role = await client.query(
    `SELECT role_id FROM roles WHERE slug = $1 LIMIT 1`,
    [roleSlug]
  );
  if (!role.rows[0]) throw new Error(`Role ${roleSlug} not found`);
  const inserted = await client.query(
    `INSERT INTO users (
       first_name, last_name, full_name, email, username, password_hash,
       role_id, branch_id, employee_id, status
     ) VALUES (
       $1,$2,$3,$4,$5,$6,
       $7,$8,$9,'Active'
     )
     RETURNING id, email, branch_id`,
    [
      firstName,
      lastName,
      `${firstName} ${lastName}`,
      email,
      email.split('@')[0],
      SEED_PASSWORD_HASH,
      role.rows[0].role_id,
      branchId,
      employeeId || null,
    ]
  );
  return inserted.rows[0];
}

export async function firstTerritory(client, branchId) {
  const result = await client.query(
    `SELECT territory_id, territory_name
     FROM territories
     WHERE branch_id = $1
     ORDER BY territory_id
     LIMIT 1`,
    [branchId]
  );
  return result.rows[0] || null;
}

export async function firstProduct(client) {
  const result = await client.query(
    `SELECT id, name, unit_price::float AS unit_price
     FROM products
     WHERE COALESCE(status, 'Active') = 'Active'
     ORDER BY id
     LIMIT 1`
  );
  return result.rows[0] || null;
}

export async function firstPaymentMethod(client) {
  const result = await client.query(
    `SELECT payment_method_id, method_name
     FROM payment_methods
     ORDER BY payment_method_id
     LIMIT 1`
  );
  return result.rows[0] || null;
}

export async function upsertMarkedCustomer(client, {
  branchId,
  territoryId,
  code,
  firstName,
  middleName = 'Demo',
  lastName,
  phone,
  address,
  lat,
  lng,
  assignedSalesAgentId = null,
  accountManagerId = null,
  sourceAssignmentId = null,
  outstanding = 0,
  markerNote,
}) {
  const existing = await client.query(
    `SELECT customer_id FROM customers WHERE customer_code = $1 LIMIT 1`,
    [code]
  );

  const territory = territoryId
    ? (await client.query(
      `SELECT COALESCE(barangay_name, territory_name) AS barangay, municipality_name, province_name
       FROM territories WHERE territory_id = $1`,
      [territoryId]
    )).rows[0] || {}
    : {};
  const barangay = territory.barangay || 'Matina';
  const city = territory.municipality_name || 'Davao City';
  const province = territory.province_name || 'Davao del Sur';

  let customerId;
  if (existing.rows[0]) {
    customerId = existing.rows[0].customer_id;
    await client.query(
      `UPDATE customers SET
         first_name = $2,
         middle_name = $3,
         last_name = $4,
         contact_phone = $5,
         address = $6,
         address_street = $7,
         address_barangay = $14,
         address_city = $15,
         address_province = $16,
         latitude = $8,
         longitude = $9,
         territory_id = COALESCE($10, territory_id),
         assigned_sales_agent_id = COALESCE($11, assigned_sales_agent_id),
         account_manager_id = COALESCE($12, account_manager_id),
         source_assignment_id = COALESCE($13, source_assignment_id),
         status = 'Active',
         customer_type = 'Individual',
         phone_verification_status = 'Verified',
         id_verification_status = 'Verified',
         updated_at = CURRENT_TIMESTAMP
       WHERE customer_id = $1`,
      [
        customerId,
        firstName,
        middleName,
        lastName,
        phone,
        address,
        String(address).split(',')[0].trim(),
        lat,
        lng,
        territoryId,
        assignedSalesAgentId,
        accountManagerId,
        sourceAssignmentId,
        barangay,
        city,
        province,
      ]
    );
  } else {
    const inserted = await client.query(
      `INSERT INTO customers (
         branch_id, customer_code, first_name, middle_name, last_name,
         contact_phone, address, address_street, address_barangay, address_city, address_province,
         latitude, longitude, territory_id, assigned_sales_agent_id, account_manager_id,
         source_assignment_id, status, customer_type, phone_verification_status, id_verification_status,
         id_type, id_number
       ) VALUES (
         $1,$2,$3,$4,$5,
         $6,$7,$8,$16,$17,$18,
         $9,$10,$11,$12,$13,
         $14,'Active','Individual','Verified','Verified',
         'PhilSys',$15
       )
       RETURNING customer_id`,
      [
        branchId,
        code,
        firstName,
        middleName,
        lastName,
        phone,
        address,
        String(address).split(',')[0].trim(),
        lat,
        lng,
        territoryId,
        assignedSalesAgentId,
        accountManagerId,
        sourceAssignmentId,
        `SEED-${code}`,
        barangay,
        city,
        province,
      ]
    );
    customerId = inserted.rows[0].customer_id;
  }

  await client.query(
    `INSERT INTO customer_activity (
       customer_id, outstanding_balance, purchase_volume, last_collection_date, last_sales_visit
     ) VALUES ($1,$2,$3,CURRENT_DATE - 12, CURRENT_DATE - 4)
     ON CONFLICT (customer_id) DO UPDATE
       SET outstanding_balance = EXCLUDED.outstanding_balance,
           purchase_volume = GREATEST(customer_activity.purchase_volume, EXCLUDED.purchase_volume),
           updated_at = CURRENT_TIMESTAMP`,
    [customerId, money(outstanding), money(Math.max(outstanding * 1.5, 8000))]
  );

  if (markerNote) {
    // no-op placeholder for future audit notes; keeps call sites consistent
  }

  return customerId;
}

export { SEED_PASSWORD_HASH };
