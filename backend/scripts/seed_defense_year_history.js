/**
 * Defense-year historical seed (preserve live users).
 *
 * Clears operational rows, keeps all users/roles/branches, ensures missing
 * field staff per branch, then builds Dec 9, 2025 – Dec 8, 2026 history:
 * sales, installments, collections, field activity, stock movements.
 *
 * Local (default):
 *   PRESERVE_USERS=YES npm run seed:defense-year
 *
 * Against a restored production dump on localhost:
 *   PRESERVE_USERS=YES DB_NAME=corvex_defense npm run seed:defense-year
 *
 * Server / non-localhost (explicit only):
 *   CONFIRM_DEFENSE_SEED=YES PRESERVE_USERS=YES npm run seed:defense-year
 *
 * Never deletes or updates protected live accounts. New staff use Corvex@2026.
 */
import pkg from 'pg';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { SEED_PASSWORD_HASH } from '../lib/seedDefaults.js';
import { ensureSchema } from '../lib/ensureSchema.js';
import { chargeCustomerForSale } from '../lib/salesInvoiceWrite.js';
import { calculateSalesPricing } from '../lib/salesPricingPolicy.js';
import { manilaDateString } from '../lib/sawCollection.js';
import { computeOrgSawPriority, persistSawResults } from '../lib/sawCollectionData.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const { Pool } = pkg;

const HISTORY_START = '2025-12-09';
const HISTORY_END = '2026-12-08';

const PROTECTED_EMAIL_PATTERNS = [
  'superadmin@corvexph.site',
  'bianca.yap@corvexph.site',
  'roberto.santos@corvexph.site',
  'maria.reyes@corvexph.site',
  'antonio.cruz@corvexph.site',
];

const CLEAR_TABLES = [
  'notifications',
  'audit_logs',
  'operational_alerts',
  'security_events',
  'saw_results',
  'field_activity_reports',
  'field_visits',
  'digital_receipts',
  'collection_payment',
  'credit_history',
  'sales_invoice_installments',
  'sales_invoice_adjustments',
  'sales_invoice_items',
  'sales_invoices',
  'stock_movements',
  'branch_inventory',
  'inventory_transfer_lines',
  'inventory_transfers',
  'restock_lines',
  'restock_headers',
  'restocks',
  'stock_count_lines',
  'stock_count_headers',
  'sales_area_assignment_products',
  'sales_area_assignments',
  'territory_assignments',
  'collector_book_coverage',
  'collector_unavailability',
  'special_collection_requests',
  'purchase_request_items',
  'purchase_requests',
  'credit_recommendations',
  'credit_investigations',
  'customer_portal_invitations',
  'customer_email_otp_challenges',
  'customer_identity_verifications',
  'customer_change_requests',
  'customer_branch_transfers',
  'customer_activity',
  'customer_credit_info',
  'customers',
  'territories',
  'products',
  'suppliers',
  'user_permissions',
  'offline_sync_queue',
  'performance_summary',
  'performance_targets',
  'password_reset_requests',
];

const FIRST_NAMES = [
  'Ana', 'Miguel', 'Rosa', 'Carlo', 'Liza', 'Jose', 'Marites', 'Ramon', 'Elena', 'Paolo',
  'Grace', 'Andres', 'Sofia', 'Diego', 'Helen', 'Marco', 'Irene', 'Rafael', 'Teresa', 'Benito',
  'Carmen', 'Luis', 'Jasmine', 'Noel', 'Patricia', 'Rico', 'Angela', 'Francis', 'Bea', 'Victor',
  'Nina', 'Omar', 'Katrina', 'Samuel', 'Dina', 'Leo', 'Yvonne', 'Albert', 'Cherry', 'Dennis',
  'Faith', 'Gil', 'Hazel', 'Ian', 'Joyce', 'Kevin', 'Lara', 'Manuel', 'Nora', 'Oscar',
];
const LAST_NAMES = [
  'Santos', 'Reyes', 'Cruz', 'Bautista', 'Garcia', 'Mendoza', 'Torres', 'Flores', 'Gonzales', 'Ramos',
  'Lopez', 'Diaz', 'Castillo', 'Aquino', 'Villanueva', 'Navarro', 'Domingo', 'Salazar', 'Pascual', 'Lim',
  'Tan', 'Chua', 'Go', 'Sy', 'Ong', 'Del Rosario', 'De Leon', 'Mercado', 'Alvarez', 'Jimenez',
];

const PRODUCTS = [
  { sku: 'CVX-SOFA-01', name: 'Narra Sofa Set 3-1-1', category: 'Living Room', price: 28500, unit: 'set' },
  { sku: 'CVX-BED-01', name: 'Queen Bed Frame Oak', category: 'Bedroom', price: 15900, unit: 'pc' },
  { sku: 'CVX-DIN-01', name: 'Dining Set 6-Seater', category: 'Dining', price: 22400, unit: 'set' },
  { sku: 'CVX-CAB-01', name: 'Display Cabinet Glass', category: 'Living Room', price: 9800, unit: 'pc' },
  { sku: 'CVX-MAT-01', name: 'Orthopedic Mattress Queen', category: 'Bedroom', price: 11200, unit: 'pc' },
  { sku: 'CVX-TAB-01', name: 'Coffee Table Round', category: 'Living Room', price: 4500, unit: 'pc' },
  { sku: 'CVX-CHA-01', name: 'Accent Chair Fabric', category: 'Living Room', price: 6200, unit: 'pc' },
  { sku: 'CVX-WAR-01', name: '2-Door Wardrobe', category: 'Bedroom', price: 13500, unit: 'pc' },
];

const BRANCH_TERRITORIES = {
  davao: [
    { name: 'Tibungco', lat: 7.2065, lon: 125.6455, city: 'Davao City', province: 'Davao del Sur' },
    { name: 'Buhangin', lat: 7.0985, lon: 125.6320, city: 'Davao City', province: 'Davao del Sur' },
    { name: 'Toril', lat: 7.0185, lon: 125.5055, city: 'Davao City', province: 'Davao del Sur' },
    { name: 'Calinan', lat: 7.1880, lon: 125.4550, city: 'Davao City', province: 'Davao del Sur' },
    { name: 'Matina', lat: 7.0485, lon: 125.5880, city: 'Davao City', province: 'Davao del Sur' },
    { name: 'Bangkal', lat: 7.0555, lon: 125.6020, city: 'Davao City', province: 'Davao del Sur' },
  ],
  gensan: [
    { name: 'Lagao', lat: 6.1368, lon: 125.1716, city: 'General Santos City', province: 'South Cotabato' },
    { name: 'Calumpang', lat: 6.1005, lon: 125.1680, city: 'General Santos City', province: 'South Cotabato' },
    { name: 'Apopong', lat: 6.1502, lon: 125.1455, city: 'General Santos City', province: 'South Cotabato' },
    { name: 'Bula', lat: 6.1120, lon: 125.1850, city: 'General Santos City', province: 'South Cotabato' },
  ],
  oriental: [
    { name: 'Mati Centro', lat: 6.9551, lon: 126.2166, city: 'Mati City', province: 'Davao Oriental' },
    { name: 'Dahican', lat: 6.9400, lon: 126.2400, city: 'Mati City', province: 'Davao Oriental' },
    { name: 'Macambol', lat: 6.9800, lon: 126.2000, city: 'Mati City', province: 'Davao Oriental' },
    { name: 'Badas', lat: 6.9300, lon: 126.1800, city: 'Mati City', province: 'Davao Oriental' },
  ],
};

function money(n) {
  return Math.round(Number(n) * 100) / 100;
}

function addDays(iso, days) {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function addMonths(iso, months) {
  const d = new Date(`${iso}T12:00:00`);
  d.setMonth(d.getMonth() + months);
  return d.toISOString().slice(0, 10);
}

function monthStarts(startIso, endIso) {
  const out = [];
  let cursor = startIso;
  while (cursor <= endIso) {
    out.push(cursor);
    const monthAnchor = `${cursor.slice(0, 7)}-01`;
    cursor = addMonths(monthAnchor, 1);
    if (cursor < startIso) cursor = startIso;
  }
  return out;
}

function jitter(base, spread = 0.012) {
  return Number((base + (Math.random() - 0.5) * spread).toFixed(6));
}

function slugBranch(name) {
  const n = String(name || '').toLowerCase();
  if (n.includes('oriental') || n.includes('mati')) return 'oriental';
  if (n.includes('general santos') || n.includes('gensan') || n.includes('gen. santos') || n.includes('gen santos')) {
    return 'gensan';
  }
  return 'davao';
}

function assertGate() {
  const host = String(process.env.DB_HOST || '').toLowerCase();
  const name = String(process.env.DB_NAME || '');
  const env = String(process.env.NODE_ENV || 'development').toLowerCase();
  const confirm = String(process.env.CONFIRM_DEFENSE_SEED || '') === 'YES';
  const preserve = String(process.env.PRESERVE_USERS || '') === 'YES';
  const local = ['localhost', '127.0.0.1'].includes(host);
  const allowedLocalDb = name === 'corvex' || name === 'corvex_defense';

  if (!preserve) {
    throw new Error('Refusing: PRESERVE_USERS=YES is required for defense-year seed');
  }
  if (env === 'production' && !confirm) {
    throw new Error('Refusing: NODE_ENV=production without CONFIRM_DEFENSE_SEED=YES');
  }
  if (!local && !confirm) {
    throw new Error(`Refusing non-local host=${host}. Set CONFIRM_DEFENSE_SEED=YES PRESERVE_USERS=YES`);
  }
  if (local && !allowedLocalDb && !confirm) {
    throw new Error(`Refusing unexpected local DB_NAME=${name}. Use corvex / corvex_defense or CONFIRM_DEFENSE_SEED=YES`);
  }
}

async function roleId(client, slug) {
  const r = await client.query(`SELECT role_id FROM roles WHERE slug = $1`, [slug]);
  if (!r.rows[0]) throw new Error(`Role missing: ${slug}`);
  return r.rows[0].role_id;
}

async function tableExists(client, tableName) {
  const r = await client.query(
    `SELECT 1 FROM information_schema.tables
     WHERE table_schema = 'public' AND table_name = $1`,
    [tableName]
  );
  return r.rows.length > 0;
}

async function requireMigrations(client) {
  const r = await client.query(
    `SELECT migration FROM schema_migrations
     WHERE migration LIKE '111%' OR migration LIKE '112%'
     ORDER BY migration`
  );
  const names = r.rows.map((row) => row.migration);
  if (!names.some((m) => m.startsWith('111_'))) {
    throw new Error('Missing migration 111_normalization_expand.sql in schema_migrations');
  }
  if (!names.some((m) => m.startsWith('112_'))) {
    throw new Error('Missing migration 112_normalization_contract.sql in schema_migrations');
  }
  return names;
}

async function loadProtectedUsers(client) {
  const r = await client.query(
    `SELECT u.id, u.email, u.first_name, u.last_name, u.branch_id, r.slug AS role_slug, u.password_hash
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE LOWER(u.email) = ANY($1::text[])
     ORDER BY u.id`,
    [PROTECTED_EMAIL_PATTERNS.map((e) => e.toLowerCase())]
  );
  return r.rows;
}

async function clearOperationalData(client) {
  const existing = [];
  for (const name of CLEAR_TABLES) {
    if (await tableExists(client, name)) existing.push(name);
  }
  // Optional tables that may exist on some installs
  for (const optional of ['spot_cash_pickup_notes', 'collection_follow_up_counters', 'collection_cases']) {
    if (await tableExists(client, optional)) existing.push(optional);
  }
  if (existing.length) {
    await client.query(`TRUNCATE TABLE ${existing.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
  }
  await client.query(
    `UPDATE branches
     SET operations_recorded_by = NULL,
         status_changed_by = NULL,
         updated_at = NOW()`
  );
}

async function ensureCategories(client) {
  const names = [...new Set(PRODUCTS.map((p) => p.category))];
  const map = new Map();
  for (const name of names) {
    const existing = await client.query(
      `SELECT category_id FROM product_categories WHERE category_name = $1 LIMIT 1`,
      [name]
    );
    if (existing.rows[0]) {
      map.set(name, existing.rows[0].category_id);
      continue;
    }
    const ins = await client.query(
      `INSERT INTO product_categories (category_name, status)
       VALUES ($1, 'Active')
       RETURNING category_id`,
      [name]
    );
    map.set(name, ins.rows[0].category_id);
  }
  return map;
}

async function ensureSupplier(client) {
  const existing = await client.query(
    `SELECT suppliers_id FROM suppliers WHERE supplier_name = $1 LIMIT 1`,
    ['Mindanao Home Furnishings Supply']
  );
  if (existing.rows[0]) return existing.rows[0].suppliers_id;
  const ins = await client.query(
    `INSERT INTO suppliers (supplier_name, contact, email, address, status)
     VALUES (
       'Mindanao Home Furnishings Supply',
       'Ricardo Uy / 09171234567',
       'supply@mindanaohome.demo',
       'Lanang, Davao City',
       'Active'
     )
     RETURNING suppliers_id`
  );
  return ins.rows[0].suppliers_id;
}

async function ensureProducts(client, categoryMap, supplierId) {
  const ids = [];
  for (const p of PRODUCTS) {
    const existing = await client.query(`SELECT id FROM products WHERE sku = $1 LIMIT 1`, [p.sku]);
    if (existing.rows[0]) {
      ids.push({ id: existing.rows[0].id, ...p });
      continue;
    }
    const ins = await client.query(
      `INSERT INTO products (name, sku, category_id, unit_price, unit_type, supplier_id, reorder_point, status, description)
       VALUES ($1,$2,$3,$4,$5,$6,5,'Active',$7)
       RETURNING id`,
      [p.name, p.sku, categoryMap.get(p.category), p.price, p.unit, supplierId, `Defense history catalog ${p.sku}`]
    );
    ids.push({ id: ins.rows[0].id, ...p });
  }
  return ids;
}

async function listBranches(client) {
  const r = await client.query(
    `SELECT id, name, manager_id, latitude, longitude
     FROM branches
     ORDER BY id`
  );
  if (!r.rows.length) throw new Error('No branches found');
  return r.rows.map((row) => ({
    ...row,
    key: slugBranch(row.name),
  }));
}

async function usersByRoleBranch(client, roleSlug, branchId) {
  const r = await client.query(
    `SELECT u.id, u.email, u.first_name, u.last_name, u.branch_id
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE r.slug = $1
       AND COALESCE(u.status, 'Active') = 'Active'
       AND u.branch_id = $2
     ORDER BY u.id`,
    [roleSlug, branchId]
  );
  return r.rows;
}

async function ensureStaffForBranch(client, branch, roles) {
  const created = {
    collectors: await usersByRoleBranch(client, 'collector', branch.id),
    sales: await usersByRoleBranch(client, 'sales_staff', branch.id),
    warehouse: await usersByRoleBranch(client, 'inventory_staff', branch.id),
  };
  const prefix = branch.key;

  async function createUser(spec) {
    const exists = await client.query(`SELECT id, email, first_name, last_name FROM users WHERE LOWER(email) = LOWER($1)`, [
      spec.email,
    ]);
    if (exists.rows[0]) return exists.rows[0];
    const usernameBase = spec.email.split('@')[0].replace(/[^a-z0-9.]/gi, '').slice(0, 40);
    const ins = await client.query(
      `INSERT INTO users (
         first_name, last_name, email, username, password_hash,
         role_id, branch_id, status, must_change_password, phone
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,'Active', FALSE, $8)
       RETURNING id, email, first_name, last_name`,
      [
        spec.first,
        spec.last,
        spec.email,
        usernameBase,
        SEED_PASSWORD_HASH,
        roles[spec.role],
        branch.id,
        spec.phone,
      ]
    );
    return ins.rows[0];
  }

  const needCollectors = Math.max(0, 3 - created.collectors.length);
  for (let i = 0; i < needCollectors; i += 1) {
    const n = created.collectors.length + 1;
    created.collectors.push(
      await createUser({
        role: 'collector',
        first: ['Carlo', 'Diana', 'Eduardo', 'Fiona', 'Gabriel'][n - 1] || `Col${n}`,
        last: ['Navarro', 'Pineda', 'Ramos', 'Salazar', 'Torres'][n - 1] || 'Collector',
        email: `defense.${prefix}.collector${n}@corvex.ph`,
        phone: `0917${String(2000000 + branch.id * 10 + n).slice(-7)}`,
      })
    );
  }

  const needSales = Math.max(0, 3 - created.sales.length);
  for (let i = 0; i < needSales; i += 1) {
    const n = created.sales.length + 1;
    created.sales.push(
      await createUser({
        role: 'sales_staff',
        first: ['Helena', 'Ivan', 'Julia', 'Kevin', 'Lara'][n - 1] || `Sa${n}`,
        last: ['Uy', 'Villanueva', 'Wong', 'Yap', 'Zamora'][n - 1] || 'Sales',
        email: `defense.${prefix}.sa${n}@corvex.ph`,
        phone: `0918${String(2000000 + branch.id * 10 + n).slice(-7)}`,
      })
    );
  }

  if (!created.warehouse.length) {
    created.warehouse.push(
      await createUser({
        role: 'inventory_staff',
        first: 'Marco',
        last: 'Abad',
        email: `defense.${prefix}.ws1@corvex.ph`,
        phone: `0919${String(2000000 + branch.id).slice(-7)}`,
      })
    );
  }

  return created;
}

/**
 * Partition barangays into geographically contiguous collector books.
 * Avoids round-robin that pairs distant zones (e.g. Buhangin + Tibungco) on one collector.
 */
function clusterTerritoriesForCollectors(defs, collectors) {
  if (!defs.length || !collectors.length) return [];
  const sorted = [...defs]
    .map((t, idx) => ({ ...t, _defIndex: idx }))
    .sort((a, b) => Number(a.lat) - Number(b.lat) || Number(a.lon) - Number(b.lon) || String(a.name).localeCompare(String(b.name)));

  const nCollectors = collectors.length;
  const chunkSize = Math.max(1, Math.ceil(sorted.length / nCollectors));
  return sorted.map((t, idx) => {
    const primaryIdx = Math.min(nCollectors - 1, Math.floor(idx / chunkSize));
    // Secondary is adjacent cluster owner for backup staffing — not a second Primary book.
    const secondaryIdx = Math.min(nCollectors - 1, Math.max(0, primaryIdx === nCollectors - 1 ? primaryIdx - 1 : primaryIdx + 1));
    return {
      ...t,
      primaryCollector: collectors[primaryIdx],
      secondaryCollector: collectors[secondaryIdx] || collectors[primaryIdx],
    };
  });
}

async function seedTerritories(client, branch, collectors, roleCollector) {
  const defs = BRANCH_TERRITORIES[branch.key] || BRANCH_TERRITORIES.davao;
  const clustered = clusterTerritoriesForCollectors(defs, collectors);
  const rows = [];
  for (const t of clustered) {
    const ins = await client.query(
      `INSERT INTO territories (
         territory_name, branch_id, coverage_area, status,
         latitude, longitude, radius_meters,
         barangay_name, municipality_name, province_name
       ) VALUES ($1,$2,$3,'Active',$4,$5,2500,$1,$6,$7)
       RETURNING territory_id, territory_name`,
      [
        t.name,
        branch.id,
        `${t.name} coverage for ${branch.name}`,
        t.lat,
        t.lon,
        t.city,
        t.province,
      ]
    );
    const territoryId = ins.rows[0].territory_id;
    const c1 = t.primaryCollector;
    const c2 = t.secondaryCollector;
    const staff = c1.id === c2.id ? [c1] : [c1, c2];
    for (const c of staff) {
      await client.query(
        `INSERT INTO territory_assignments (territory_id, user_id, role_id)
         VALUES ($1,$2,$3)
         ON CONFLICT (territory_id, user_id) DO NOTHING`,
        [territoryId, c.id, roleCollector]
      );
    }
    rows.push({
      territory_id: territoryId,
      name: t.name,
      lat: t.lat,
      lon: t.lon,
      city: t.city,
      province: t.province,
      primaryCollector: c1,
    });
  }
  return rows;
}

async function seedOpeningInventory(client, branchId, products, performerId, supplierId) {
  for (let i = 0; i < products.length; i += 1) {
    const p = products[i];
    const qty = 80 + i * 5;
    await client.query(
      `INSERT INTO branch_inventory (
         branch_id, product_id, available_stock, reorder_level, last_updated
       ) VALUES ($1,$2,$3,8,CURRENT_TIMESTAMP)
       ON CONFLICT (branch_id, product_id) DO UPDATE
         SET available_stock = EXCLUDED.available_stock,
             reorder_level = EXCLUDED.reorder_level,
             last_updated = CURRENT_TIMESTAMP`,
      [branchId, p.id, qty]
    );

    const restockRef = `RST-DEF-${branchId}-${p.sku}-OPEN`;
    const header = await client.query(
      `INSERT INTO restock_headers (
         restock_ref, branch_id, supplier_id, delivery_ref, received_date,
         recorded_by, notes, status, posted_by, posted_at
       ) VALUES ($1,$2,$3,$4,$5::date,$6,$7,'Posted',$6,CURRENT_TIMESTAMP)
       RETURNING restock_id`,
      [
        restockRef,
        branchId,
        supplierId,
        `DLV-${branchId}-OPEN`,
        HISTORY_START,
        performerId,
        'Defense opening stock',
      ]
    );
    await client.query(
      `INSERT INTO restock_lines (restock_id, product_id, quantity)
       VALUES ($1,$2,$3)
       ON CONFLICT (restock_id, product_id) DO NOTHING`,
      [header.rows[0].restock_id, p.id, qty]
    );
    await client.query(
      `INSERT INTO stock_movements (
         performed_by, product_id, branch_id, quantity, type, movement_ref, movement_date
       ) VALUES ($1,$2,$3,$4,'Restock',$5,$6::date)`,
      [performerId, p.id, branchId, qty, `MOV-${restockRef}`, HISTORY_START]
    );
  }
}

async function applyPayment(client, {
  customerId,
  collectorId,
  branchId,
  invoiceId,
  amount,
  paymentDate,
  paymentMethodId,
  receiptNumber,
  previousBalance,
}) {
  const paid = money(amount);
  if (paid <= 0) return 0;
  const pay = await client.query(
    `INSERT INTO collection_payment (
       receipt_number, customer_id, collector_id, branch_id, amount,
       payment_date, payment_time, payment_method_id, status, notes
     ) VALUES ($1,$2,$3,$4,$5,$6::date,'10:00:00',$7,'Completed',$8)
     RETURNING collectionpayment_id`,
    [
      receiptNumber,
      customerId,
      collectorId,
      branchId,
      paid,
      paymentDate,
      paymentMethodId,
      'Defense history collection',
    ]
  );
  await client.query(
    `INSERT INTO digital_receipts (collection_id, receipt_number, receipt_date, generated_by)
     VALUES ($1, $2, ($3::date + TIME '10:00:00')::timestamp, $4)
     ON CONFLICT (receipt_number) DO NOTHING`,
    [pay.rows[0].collectionpayment_id, receiptNumber, paymentDate, collectorId]
  );
  const remaining = money(Math.max(0, previousBalance - paid));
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
      paid,
      remaining,
      remaining <= 0 ? 'Paid' : 'Partial',
      paymentDate,
    ]
  );
  await client.query(
    `UPDATE customer_activity
     SET outstanding_balance = GREATEST(0, outstanding_balance - $1),
         last_collection_date = $2::date,
         updated_at = NOW()
     WHERE customer_id = $3`,
    [paid, paymentDate, customerId]
  );

  const inst = await client.query(
    `SELECT installment_id, scheduled_amount, COALESCE(paid_amount, 0) AS paid_amount
     FROM sales_invoice_installments
     WHERE invoice_id = $1
     ORDER BY installment_number`,
    [invoiceId]
  );
  let left = paid;
  for (const row of inst.rows) {
    if (left <= 0) break;
    const due = money(row.scheduled_amount - Number(row.paid_amount || 0));
    if (due <= 0) continue;
    const applyAmt = Math.min(due, left);
    await client.query(
      `UPDATE sales_invoice_installments
       SET paid_amount = COALESCE(paid_amount, 0) + $1,
           status = CASE
             WHEN COALESCE(paid_amount, 0) + $1 >= scheduled_amount THEN 'Paid'
             WHEN COALESCE(paid_amount, 0) + $1 > 0 THEN 'Partial'
             ELSE status
           END
       WHERE installment_id = $2`,
      [applyAmt, row.installment_id]
    );
    left = money(left - applyAmt);
  }
  return paid;
}

async function createInvoice(client, {
  invoiceNumber,
  customerId,
  salesAgentId,
  branchId,
  product,
  qty,
  invoiceDate,
  firstDueDate,
  paymentMethodId,
  arrangement,
}) {
  const unit = money(product.price);
  const originalTotal = money(unit * qty);
  const pricing = calculateSalesPricing({
    total: originalTotal,
    arrangement,
    invoiceDate,
    firstDueDate,
  });
  if (pricing.error) throw new Error(pricing.error);

  const payType = arrangement === 'spot_cash' ? 'full' : 'installment';
  const finalObligation = money(pricing.finalObligation);
  const inv = await client.query(
    `INSERT INTO sales_invoices (
       invoice_number, customer_id, sales_agent_id, branch_id,
       invoices_date, due_date, total_amount, status, payment_method_id, pay_type, notes,
       term_months, monthly_amount, first_due_date, payment_arrangement,
       original_total_amount, discount_rate, discount_amount, final_obligation,
       spot_cash_settlement
     ) VALUES (
       $1,$2,$3,$4,$5::date,$6::date,$7,'Confirmed',$8,$9,$10,
       $11,$12,$6::date,$13,$14,$15,$16,$7,
       $17
     )
     RETURNING sales_invoices_id`,
    [
      invoiceNumber,
      customerId,
      salesAgentId,
      branchId,
      invoiceDate,
      arrangement === 'spot_cash' ? invoiceDate : firstDueDate,
      finalObligation,
      paymentMethodId,
      payType,
      'Defense year synthetic invoice',
      pricing.termMonths,
      pricing.monthlyAmount,
      arrangement === 'spot_cash' ? 'spot_cash' : 'installment',
      originalTotal,
      pricing.discountRate || 0,
      pricing.discountAmount || 0,
      arrangement === 'spot_cash' ? 'collected' : null,
    ]
  );
  const invoiceId = inv.rows[0].sales_invoices_id;
  await client.query(
    `INSERT INTO sales_invoice_items (
       invoices_id, product_id, quantity, unit_price, line_total
     ) VALUES ($1,$2,$3,$4,$5)`,
    [invoiceId, product.id, qty, unit, originalTotal]
  );
  for (const installment of pricing.schedule || []) {
    await client.query(
      `INSERT INTO sales_invoice_installments
         (invoice_id, installment_number, due_date, scheduled_amount, paid_amount, status)
       VALUES ($1,$2,$3::date,$4,0,'Open')`,
      [invoiceId, installment.installmentNumber, installment.dueDate || firstDueDate, installment.amount]
    );
  }
  await chargeCustomerForSale(client, {
    customerId,
    amount: finalObligation,
    purchaseAmount: finalObligation,
  });

  await client.query(
    `UPDATE branch_inventory
     SET available_stock = GREATEST(0, available_stock - $1),
         last_updated = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
     WHERE branch_id = $2 AND product_id = $3`,
    [qty, branchId, product.id]
  );
  await client.query(
    `INSERT INTO stock_movements (
       performed_by, product_id, branch_id, quantity, type, movement_ref, movement_date
     ) VALUES ($1,$2,$3,$4,'Sale Deduction',$5,$6::date)`,
    [salesAgentId, product.id, branchId, qty, `MOV-${invoiceNumber}`, invoiceDate]
  );

  return { invoiceId, finalObligation, pricing };
}

async function insertCollectionVisit(client, {
  customerId,
  collectorId,
  visitDate,
  outcome,
  visitKeys,
}) {
  const key = `${customerId}|${visitDate}`;
  if (visitKeys.has(key)) return null;
  visitKeys.add(key);
  const visit = await client.query(
    `INSERT INTO field_visits (
       customer_id, user_id, visit_type, scheduled_date, status, visit_outcome
     ) VALUES ($1,$2,'Collection',$3::date,'Completed',$4)
     RETURNING visit_id`,
    [customerId, collectorId, visitDate, outcome]
  );
  return visit.rows[0]?.visit_id || null;
}

async function seedBranchHistory(client, {
  branch,
  staff,
  territories,
  products,
  paymentMethodId,
  cashMethodId,
  seqStart,
}) {
  const customersPerBranch = 42;
  let seq = seqStart;
  let invoiceCount = 0;
  let paymentCount = 0;
  let visitCount = 0;
  const visitKeys = new Set();

  const customers = [];
  for (let i = 0; i < customersPerBranch; i += 1) {
    const terr = territories[i % territories.length];
    const collector = terr.primaryCollector;
    const sa = staff.sales[i % staff.sales.length];
    const first = FIRST_NAMES[(i + branch.id) % FIRST_NAMES.length];
    const last = LAST_NAMES[(i * 5 + branch.id) % LAST_NAMES.length];
    const streetNo = 10 + (i % 80);
    const address = `${streetNo} Defense St, Brgy. ${terr.name}, ${terr.city}`;
    const phone = `09${String(20 + branch.id)}${String(1000000 + i).slice(-7)}`;
    const code = `C-${branch.key.toUpperCase()}-${String(i + 1).padStart(4, '0')}`;

    const cust = await client.query(
      `INSERT INTO customers (
         first_name, last_name, contact_phone, address, status, customer_code,
         branch_id, territory_id, account_manager_id, assigned_sales_agent_id,
         latitude, longitude,
         contact_person_fname, contact_person_lname, contact_person_phone,
         address_barangay, address_city, address_province, address_street,
         customer_type
       ) VALUES (
         $1,$2,$3,$4,'Active',$5,
         $6,$7,$8,$9,
         $10,$11,
         $1,$2,$3,
         $12,$13,$14,$15,
         'Individual'
       )
       RETURNING customer_id`,
      [
        first,
        last,
        phone,
        address,
        code,
        branch.id,
        terr.territory_id,
        collector.id,
        sa.id,
        jitter(terr.lat),
        jitter(terr.lon),
        terr.name,
        terr.city,
        terr.province,
        `${streetNo} Defense St`,
      ]
    );
    const customerId = cust.rows[0].customer_id;
    await client.query(
      `INSERT INTO customer_credit_info (
         customer_id, credit_limit, monthly_income, employment_status, credit_score, payment_due_day
       ) VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        customerId,
        [20000, 35000, 50000, 75000, 100000][i % 5],
        25000 + (i % 10) * 2500,
        i % 2 === 0 ? 'Self-Employed' : 'Employed',
        620 + (i % 160),
        (i % 28) + 1,
      ]
    );
    customers.push({
      customerId,
      collector,
      sa,
      dueDay: (i % 28) + 1,
      cohort: i % 6,
    });
  }

  const months = monthStarts(HISTORY_START, HISTORY_END);
  for (let m = 0; m < months.length; m += 1) {
    const monthDate = months[m];
    if (m % 2 === 0) {
      const p = products[m % products.length];
      const qty = 20;
      const ref = `RST-DEF-${branch.id}-${p.sku}-M${monthDate.slice(0, 7)}`;
      const header = await client.query(
        `INSERT INTO restock_headers (
           restock_ref, branch_id, supplier_id, delivery_ref, received_date,
           recorded_by, notes, status, posted_by, posted_at
         ) VALUES (
           $1,$2,
           (SELECT suppliers_id FROM suppliers ORDER BY suppliers_id LIMIT 1),
           $3,$4::date,$5,'Defense monthly restock','Posted',$5,CURRENT_TIMESTAMP
         )
         RETURNING restock_id`,
        [ref, branch.id, `DLV-${branch.id}-${monthDate.slice(0, 7)}`, monthDate, staff.warehouse[0].id]
      );
      await client.query(
        `INSERT INTO restock_lines (restock_id, product_id, quantity)
         VALUES ($1,$2,$3)`,
        [header.rows[0].restock_id, p.id, qty]
      );
      await client.query(
        `UPDATE branch_inventory
         SET available_stock = available_stock + $1,
             last_updated = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE branch_id = $2 AND product_id = $3`,
        [qty, branch.id, p.id]
      );
      await client.query(
        `INSERT INTO stock_movements (
           performed_by, product_id, branch_id, quantity, type, movement_ref, movement_date
         ) VALUES ($1,$2,$3,$4,'Restock',$5,$6::date)`,
        [staff.warehouse[0].id, p.id, branch.id, qty, `MOV-${ref}`, monthDate]
      );
    }

    for (let k = 0; k < 8; k += 1) {
      const cust = customers[(m * 8 + k) % customers.length];
      const product = products[(m + k) % products.length];
      const invoiceDate = addDays(monthDate, k % 20);
      if (invoiceDate > HISTORY_END) continue;
      seq += 1;
      const arrangement = cust.cohort === 0 ? 'spot_cash' : 'installment';
      const dueDay = cust.dueDay;
      let firstDue = invoiceDate;
      if (arrangement === 'installment') {
        const y = Number(invoiceDate.slice(0, 4));
        const mo = Number(invoiceDate.slice(5, 7));
        const nextMonth = mo === 12 ? 1 : mo + 1;
        const nextYear = mo === 12 ? y + 1 : y;
        firstDue = `${nextYear}-${String(nextMonth).padStart(2, '0')}-${String(Math.min(dueDay, 28)).padStart(2, '0')}`;
      }
      const invoiceNumber = `INV-DEF-${branch.id}-${String(seq).padStart(5, '0')}`;
      const created = await createInvoice(client, {
        invoiceNumber,
        customerId: cust.customerId,
        salesAgentId: cust.sa.id,
        branchId: branch.id,
        product,
        qty: 1,
        invoiceDate,
        firstDueDate: firstDue,
        paymentMethodId: arrangement === 'spot_cash' ? cashMethodId : paymentMethodId,
        arrangement,
      });
      invoiceCount += 1;

      if (arrangement === 'spot_cash') {
        await applyPayment(client, {
          customerId: cust.customerId,
          collectorId: cust.collector.id,
          branchId: branch.id,
          invoiceId: created.invoiceId,
          amount: created.finalObligation,
          paymentDate: invoiceDate,
          paymentMethodId: cashMethodId,
          receiptNumber: `RCP-DEF-${branch.id}-${String(seq).padStart(6, '0')}`,
          previousBalance: created.finalObligation,
        });
        paymentCount += 1;
        const visitId = await insertCollectionVisit(client, {
          customerId: cust.customerId,
          collectorId: cust.collector.id,
          visitDate: invoiceDate,
          outcome: 'Collected',
          visitKeys,
        });
        if (visitId) visitCount += 1;
      } else {
        const schedule = created.pricing.schedule || [];
        let remaining = created.finalObligation;
        let payIdx = 0;
        for (const inst of schedule) {
          const due = inst.dueDate || firstDue;
          if (due > HISTORY_END) break;
          if (payIdx > 2 && cust.cohort >= 4) break;
          const portion = money(inst.amount);
          const payDate = addDays(due, cust.cohort === 1 ? 0 : 2);
          if (payDate > HISTORY_END) break;
          seq += 1;
          await applyPayment(client, {
            customerId: cust.customerId,
            collectorId: cust.collector.id,
            branchId: branch.id,
            invoiceId: created.invoiceId,
            amount: portion,
            paymentDate: payDate,
            paymentMethodId: cashMethodId,
            receiptNumber: `RCP-DEF-${branch.id}-${String(seq).padStart(6, '0')}`,
            previousBalance: remaining,
          });
          remaining = money(Math.max(0, remaining - portion));
          paymentCount += 1;
          payIdx += 1;

          const outcome = remaining <= 0 ? 'Collected' : 'Partial';
          const visitId = await insertCollectionVisit(client, {
            customerId: cust.customerId,
            collectorId: cust.collector.id,
            visitDate: payDate,
            outcome,
            visitKeys,
          });
          if (visitId) {
            visitCount += 1;
            if (outcome === 'Partial' || cust.cohort === 2) {
              await client.query(
                `INSERT INTO field_activity_reports (
                   visit_id, user_id, customer_id, activity_type, remarks, sync_status, review_status
                 ) VALUES ($1,$2,$3,$4,$5,'Synced','Submitted')`,
                [
                  visitId,
                  cust.collector.id,
                  cust.customerId,
                  remaining > 0 ? 'Promise to Pay' : 'Follow-up',
                  remaining > 0
                    ? `Promised next payment after ${payDate}`
                    : 'Account current after collection',
                ]
              );
            }
          }
        }

        if (cust.cohort === 5 && remaining > 0) {
          const lateVisitId = await insertCollectionVisit(client, {
            customerId: cust.customerId,
            collectorId: cust.collector.id,
            visitDate: HISTORY_END,
            outcome: 'Customer Unavailable',
            visitKeys,
          });
          if (lateVisitId) visitCount += 1;
        }
      }
    }
  }

  return {
    customers: customers.length,
    invoices: invoiceCount,
    payments: paymentCount,
    visits: visitCount,
    seq,
  };
}

async function main() {
  assertGate();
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
  try {
    console.log('Ensuring runtime schema…');
    await ensureSchema(client);

    const migrations = await requireMigrations(client);
    console.log('Migrations OK:', migrations.join(', '));

    const protectedBefore = await loadProtectedUsers(client);
    console.log('Protected users matched:', protectedBefore.length);
    for (const u of protectedBefore) {
      console.log(`  - ${u.email} (${u.role_slug}) id=${u.id}`);
    }
    if (protectedBefore.length < 5) {
      throw new Error(
        `Expected 5 protected live accounts, found ${protectedBefore.length}. Aborting to protect production identities.`
      );
    }
    const passwordHashes = new Map(protectedBefore.map((u) => [u.id, u.password_hash]));

    const beforeUsers = await client.query(`SELECT COUNT(*)::int AS n FROM users`);

    await client.query('BEGIN');
    console.log('Clearing operational tables (users preserved)…');
    await clearOperationalData(client);

    const roles = {
      collector: await roleId(client, 'collector'),
      sales_staff: await roleId(client, 'sales_staff'),
      inventory_staff: await roleId(client, 'inventory_staff'),
    };

    const branches = await listBranches(client);
    console.log('Branches:', branches.map((b) => `${b.id}:${b.name}`).join(', '));

    const categoryMap = await ensureCategories(client);
    const supplierId = await ensureSupplier(client);
    const products = await ensureProducts(client, categoryMap, supplierId);

    const cash = await client.query(
      `SELECT payment_method_id FROM payment_methods WHERE method_name ILIKE 'Cash' LIMIT 1`
    );
    const cashMethodId = cash.rows[0]?.payment_method_id;
    if (!cashMethodId) throw new Error('Cash payment method missing');
    const paymentMethodId = cashMethodId;

    const summary = [];
    let seq = 0;
    for (const branch of branches) {
      console.log(`Seeding branch ${branch.name}…`);
      const staff = await ensureStaffForBranch(client, branch, roles);
      const territories = await seedTerritories(client, branch, staff.collectors, roles.collector);
      await seedOpeningInventory(client, branch.id, products, staff.warehouse[0].id, supplierId);
      const stats = await seedBranchHistory(client, {
        branch,
        staff,
        territories,
        products,
        paymentMethodId,
        cashMethodId,
        seqStart: seq,
      });
      seq = stats.seq;
      summary.push({
        branch: branch.name,
        ...stats,
        staff: {
          collectors: staff.collectors.map((u) => u.email),
          sales: staff.sales.map((u) => u.email),
          warehouse: staff.warehouse.map((u) => u.email),
        },
      });
    }

    const protectedAfter = await loadProtectedUsers(client);
    if (protectedAfter.length !== 5) {
      throw new Error(`Protected users count changed after seed: ${protectedAfter.length}`);
    }
    for (const u of protectedAfter) {
      if (passwordHashes.get(u.id) !== u.password_hash) {
        throw new Error(`Password hash changed for protected user ${u.email}`);
      }
    }

    const afterUsers = await client.query(`SELECT COUNT(*)::int AS n FROM users`);
    await client.query('COMMIT');

    console.log('Computing org SAW snapshot…');
    const asOf = manilaDateString();
    const { ranked, stats: sawStats } = await computeOrgSawPriority(pool, { asOfDate: asOf });
    const sawSaved = await persistSawResults(pool, ranked, { replaceAll: true });

    const counts = await pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM users) AS users,
        (SELECT COUNT(*)::int FROM customers) AS customers,
        (SELECT COUNT(*)::int FROM sales_invoices) AS invoices,
        (SELECT COUNT(*)::int FROM collection_payment) AS payments,
        (SELECT COUNT(*)::int FROM sales_invoice_installments) AS installments,
        (SELECT COUNT(*)::int FROM field_visits) AS visits,
        (SELECT COUNT(*)::int FROM field_activity_reports) AS fars,
        (SELECT COUNT(*)::int FROM stock_movements) AS movements,
        (SELECT COUNT(*)::int FROM branch_inventory) AS inventory_rows,
        (SELECT COUNT(*)::int FROM saw_results) AS saw_results,
        (SELECT MIN(invoices_date)::text FROM sales_invoices) AS first_invoice,
        (SELECT MAX(invoices_date)::text FROM sales_invoices) AS last_invoice
    `);

    console.log(
      JSON.stringify(
        {
          ok: true,
          window: { start: HISTORY_START, end: HISTORY_END },
          usersBefore: beforeUsers.rows[0].n,
          usersAfter: afterUsers.rows[0].n,
          usersAdded: afterUsers.rows[0].n - beforeUsers.rows[0].n,
          protectedEmails: protectedAfter.map((u) => u.email),
          saw: { asOf, saved: sawSaved, stats: sawStats },
          counts: counts.rows[0],
          branches: summary,
          newStaffPassword: 'Corvex@2026',
        },
        null,
        2
      )
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('seed_defense_year_history failed:', err.message);
    console.error(err.stack);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
