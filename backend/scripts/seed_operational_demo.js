/**
 * CORVEX operational demo reseed (local/dev only).
 *
 * Clears operational data after a full migrate, then creates:
 * - 15 role accounts (1 SA, 1 OM, 1 BM, 5 collectors, 5 SA, 2 warehouse)
 * - Real Davao City barangay territories
 * - 50+ realistic customers with invoice-backed balances, payments, FAR PTP/Follow-up
 * - Products, inventory, and light field visits
 *
 * Password for all seeded accounts: Corvex@2026 (see backend/lib/seedDefaults.js)
 *
 * Usage: npm run seed:operational-demo
 */
import pkg from 'pg';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { SEED_PASSWORD_HASH, DAVAO_CITY_BRANCH_LABEL } from '../lib/seedDefaults.js';
import { ensureSchema } from '../lib/ensureSchema.js';
import { chargeCustomerForSale } from '../lib/salesInvoiceWrite.js';
import { manilaDateString } from '../lib/sawCollection.js';
import { computeOrgSawPriority, persistSawResults } from '../lib/sawCollectionData.js';
import { calculateSalesPricing } from '../lib/salesPricingPolicy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const { Pool } = pkg;

function assertLocalGate() {
  const host = String(process.env.DB_HOST || '').toLowerCase();
  const name = String(process.env.DB_NAME || '');
  const env = String(process.env.NODE_ENV || 'development').toLowerCase();
  if (!['localhost', '127.0.0.1'].includes(host) || name !== 'corvex' || env === 'production') {
    throw new Error(`Refusing to seed: host=${host} db=${name} env=${env}`);
  }
}

const FIRST_NAMES = [
  'Ana', 'Miguel', 'Rosa', 'Carlo', 'Liza', 'Jose', 'Marites', 'Ramon', 'Elena', 'Paolo',
  'Grace', 'Andres', 'Sofia', 'Diego', 'Helen', 'Marco', 'Irene', 'Rafael', 'Teresa', 'Benito',
  'Carmen', 'Luis', 'Jasmine', 'Noel', 'Patricia', 'Rico', 'Angela', 'Francis', 'Bea', 'Victor',
  'Nina', 'Omar', 'Katrina', 'Samuel', 'Dina', 'Leo', 'Yvonne', 'Albert', 'Cherry', 'Dennis',
  'Faith', 'Gil', 'Hazel', 'Ian', 'Joyce', 'Kevin', 'Lara', 'Manuel', 'Nora', 'Oscar',
  'Pearl', 'Quincy', 'Rita', 'Steve', 'Tina',
];
const LAST_NAMES = [
  'Santos', 'Reyes', 'Cruz', 'Bautista', 'Garcia', 'Mendoza', 'Torres', 'Flores', 'Gonzales', 'Ramos',
  'Lopez', 'Diaz', 'Castillo', 'Aquino', 'Villanueva', 'Navarro', 'Domingo', 'Salazar', 'Pascual', 'Lim',
  'Tan', 'Chua', 'Go', 'Sy', 'Ong', 'Del Rosario', 'De Leon', 'Mercado', 'Alvarez', 'Jimenez',
];

/** Verified Davao City barangay-style coverage with approximate centroids */
const TERRITORIES = [
  { name: 'Tibungco', lat: 7.2065, lon: 125.6455, desc: 'Barangay Tibungco, Davao City — northern coastal coverage' },
  { name: 'Angalan', lat: 7.1650, lon: 125.5200, desc: 'Barangay Angalan, Davao City — northwestern coverage' },
  { name: 'Manambulan', lat: 7.1400, lon: 125.4800, desc: 'Barangay Manambulan, Davao City — upland coverage' },
  { name: 'Buda', lat: 7.2800, lon: 125.3500, desc: 'Buda (Bukidnon–Davao boundary area) coverage used by BH field ops' },
  { name: 'Calinan', lat: 7.1880, lon: 125.4550, desc: 'Barangay Calinan, Davao City — western district coverage' },
  { name: 'Bangkal', lat: 7.0555, lon: 125.6020, desc: 'Barangay Bangkal, Davao City — Talomo district coverage' },
  { name: 'Toril', lat: 7.0185, lon: 125.5055, desc: 'Barangay Toril, Davao City — southern district coverage' },
  { name: 'Tugbok', lat: 7.0850, lon: 125.4900, desc: 'Barangay Tugbok, Davao City — Tugbok district coverage' },
  { name: 'Buhangin', lat: 7.0985, lon: 125.6320, desc: 'Barangay Buhangin, Davao City — northeastern coverage' },
  { name: 'Matina', lat: 7.0485, lon: 125.5880, desc: 'Matina Crossing / Matina area, Davao City' },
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
];

function money(n) {
  return Math.round(Number(n) * 100) / 100;
}

function jitter(base, spread = 0.012) {
  return Number((base + (Math.random() - 0.5) * spread).toFixed(6));
}

function addDays(iso, days) {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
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

async function clearOperationalData(client) {
  const existing = [];
  for (const name of CLEAR_TABLES) {
    if (await tableExists(client, name)) existing.push(name);
  }
  if (existing.length) {
    await client.query(`TRUNCATE TABLE ${existing.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
  }
  // Do not TRUNCATE users CASCADE — branches.manager_id FK would wipe branches.
  await client.query(`UPDATE branches SET manager_id = NULL, operations_recorded_by = NULL, status_changed_by = NULL`);
  await client.query(`DELETE FROM users`);
  await client.query(`ALTER SEQUENCE users_user_id_seq RESTART WITH 1`);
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

async function seedSupplier(client) {
  const r = await client.query(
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
  return r.rows[0].suppliers_id;
}

async function seedProducts(client, categoryMap, supplierId) {
  const ids = [];
  for (const p of PRODUCTS) {
    const ins = await client.query(
      `INSERT INTO products (name, sku, category_id, unit_price, unit_type, supplier_id, reorder_point, status, description)
       VALUES ($1, $2, $3, $4, $5, $6, 5, 'Active', $7)
       RETURNING id`,
      [p.name, p.sku, categoryMap.get(p.category), p.price, p.unit, supplierId, `Demo product ${p.sku}`]
    );
    ids.push({ id: ins.rows[0].id, ...p });
  }
  return ids;
}

async function seedUsers(client, davaoId) {
  const roles = {
    super_admin: await roleId(client, 'super_admin'),
    operating_manager: await roleId(client, 'operating_manager'),
    branch_manager: await roleId(client, 'branch_manager'),
    collector: await roleId(client, 'collector'),
    sales_staff: await roleId(client, 'sales_staff'),
    inventory_staff: await roleId(client, 'inventory_staff'),
  };

  const specs = [
    { email: 'superadmin@corvex.ph', user: 'superadmin', first: 'System', last: 'Admin', role: 'super_admin', branch: null },
    { email: 'om@corvex.ph', user: 'om.mendoza', first: 'Olivia', last: 'Mendoza', role: 'operating_manager', branch: null },
    { email: 'bm.davao@corvex.ph', user: 'bm.dizon', first: 'Benjamin', last: 'Dizon', role: 'branch_manager', branch: davaoId },
    { email: 'collector1@corvex.ph', user: 'col.navarro', first: 'Carlo', last: 'Navarro', role: 'collector', branch: davaoId },
    { email: 'collector2@corvex.ph', user: 'col.pineda', first: 'Diana', last: 'Pineda', role: 'collector', branch: davaoId },
    { email: 'collector3@corvex.ph', user: 'col.ramos', first: 'Eduardo', last: 'Ramos', role: 'collector', branch: davaoId },
    { email: 'collector4@corvex.ph', user: 'col.salazar', first: 'Fiona', last: 'Salazar', role: 'collector', branch: davaoId },
    { email: 'collector5@corvex.ph', user: 'col.torres', first: 'Gabriel', last: 'Torres', role: 'collector', branch: davaoId },
    { email: 'sa1@corvex.ph', user: 'sa.uy', first: 'Helena', last: 'Uy', role: 'sales_staff', branch: davaoId },
    { email: 'sa2@corvex.ph', user: 'sa.villanueva', first: 'Ivan', last: 'Villanueva', role: 'sales_staff', branch: davaoId },
    { email: 'sa3@corvex.ph', user: 'sa.wong', first: 'Julia', last: 'Wong', role: 'sales_staff', branch: davaoId },
    { email: 'sa4@corvex.ph', user: 'sa.yap', first: 'Kevin', last: 'Yap', role: 'sales_staff', branch: davaoId },
    { email: 'sa5@corvex.ph', user: 'sa.zamora', first: 'Lara', last: 'Zamora', role: 'sales_staff', branch: davaoId },
    { email: 'ws1@corvex.ph', user: 'ws.abad', first: 'Marco', last: 'Abad', role: 'inventory_staff', branch: davaoId },
    { email: 'ws2@corvex.ph', user: 'ws.bautista', first: 'Nina', last: 'Bautista', role: 'inventory_staff', branch: davaoId },
  ];

  const created = { collectors: [], sales: [], warehouse: [], bm: null, om: null, sa: null };
  for (const s of specs) {
    const full = `${s.first} ${s.last}`;
    const initials = `${s.first[0]}${s.last[0]}`.toUpperCase();
    const ins = await client.query(
      `INSERT INTO users (
         first_name, last_name, full_name, email, username, password_hash,
         role_id, branch_id, status, must_change_password, phone, contact_number, avatar_initials
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Active', FALSE, '09170000000', '09170000000', $9)
       RETURNING id, email`,
      [s.first, s.last, full, s.email, s.user, SEED_PASSWORD_HASH, roles[s.role], s.branch, initials]
    );
    const row = { id: ins.rows[0].id, email: ins.rows[0].email, ...s };
    if (s.role === 'collector') created.collectors.push(row);
    if (s.role === 'sales_staff') created.sales.push(row);
    if (s.role === 'inventory_staff') created.warehouse.push(row);
    if (s.role === 'branch_manager') created.bm = row;
    if (s.role === 'operating_manager') created.om = row;
    if (s.role === 'super_admin') created.sa = row;
  }

  await client.query(`UPDATE branches SET manager_id = $1, updated_at = NOW() WHERE id = $2`, [
    created.bm.id,
    davaoId,
  ]);

  return created;
}

async function seedTerritories(client, davaoId, collectors, salesAgents) {
  const roleCollector = await roleId(client, 'collector');
  const rows = [];
  for (let i = 0; i < TERRITORIES.length; i += 1) {
    const t = TERRITORIES[i];
    const c1 = collectors[i % collectors.length];
    const c2 = collectors[(i + 1) % collectors.length];
    const sa = salesAgents[i % salesAgents.length];
    const ins = await client.query(
      `INSERT INTO territories (
         territory_name, branch_id, coverage_area, status,
         latitude, longitude, radius_meters,
         default_collector_id, default_sales_agent_id, assigned_user,
         barangay_name, municipality_name, province_name
       ) VALUES ($1,$2,$3,'Active',$4,$5,2500,$6,$7,$6,$1,'Davao City','Davao del Sur')
       RETURNING territory_id, territory_name`,
      [t.name, davaoId, t.desc, t.lat, t.lon, c1.id, sa.id]
    );
    const territoryId = ins.rows[0].territory_id;
    for (const c of [c1, c2]) {
      await client.query(
        `INSERT INTO territory_assignments (territory_id, user_id, role_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (territory_id, user_id) DO NOTHING`,
        [territoryId, c.id, roleCollector]
      );
    }
    rows.push({
      territory_id: territoryId,
      name: t.name,
      lat: t.lat,
      lon: t.lon,
      primaryCollector: c1,
    });
  }
  return rows;
}

async function seedInventory(client, branchId, products, performerId) {
  for (let i = 0; i < products.length; i += 1) {
    const p = products[i];
    const qty = i === products.length - 1 ? 0 : i % 3 === 0 ? 4 : 40 + i * 3;
    const status = qty === 0 ? 'Out of Stock' : qty <= 5 ? 'Low Stock' : 'Sufficient';
    await client.query(
      `INSERT INTO branch_inventory (
         branch_id, product_id, available_stock, quantity, reorder_level, status, stock_status, last_updated
       ) VALUES ($1, $2, $3, $3, 5, $4, $4, CURRENT_TIMESTAMP)
       ON CONFLICT (branch_id, product_id) DO UPDATE
         SET available_stock = EXCLUDED.available_stock,
             quantity = EXCLUDED.quantity,
             status = EXCLUDED.status,
             stock_status = EXCLUDED.stock_status,
             last_updated = CURRENT_TIMESTAMP`,
      [branchId, p.id, qty, status]
    );
    if (qty > 0) {
      await client.query(
        `INSERT INTO stock_movements (
           performed_by, product_id, branch_id, quantity, type, movement_ref, movement_date
         ) VALUES ($1,$2,$3,$4,'Restock',$5,CURRENT_DATE)`,
        [performerId, p.id, branchId, qty, `SEED-RST-${p.sku}`]
      );
    }
  }
}

async function createInvoiceBundle(client, {
  customerId,
  branchId,
  salesAgentId,
  collectorId,
  product,
  qty,
  dueDate,
  asOf,
  paymentMethodId,
  payFraction = 0,
  seq,
}) {
  const unit = money(product.price);
  const total = money(unit * qty);
  // Collection demo invoices are installment — bare pay_type=full is Spot Cash only
  // (see seed_spot_cash_demo). Avoid seeding "Balance due" full-pay leftovers.
  const invoiceDate = addDays(asOf, -20);
  const firstDue = dueDate || invoiceDate;
  const pricing = calculateSalesPricing({
    total,
    arrangement: 'installment',
    invoiceDate,
    firstDueDate: firstDue,
  });
  if (pricing.error) {
    throw new Error(`Demo invoice pricing failed for seq ${seq}: ${pricing.error}`);
  }
  const year = new Date().getFullYear();
  const invoiceNumber = `INV-${year}-D${String(seq).padStart(5, '0')}`;

  const inv = await client.query(
    `INSERT INTO sales_invoices (
       invoice_number, customer_id, sales_agent_id, branch_id,
       invoices_date, due_date, total_amount, status, payment_method_id, pay_type, notes,
       term_months, monthly_amount, first_due_date, payment_arrangement,
       original_total_amount, discount_rate, discount_amount, final_obligation
     ) VALUES (
       $1,$2,$3,$4,$5::date,$6::date,$7,'Confirmed',$8,'installment',$9,
       $10,$11,$6::date,'installment',$7,0,0,$7
     )
     RETURNING sales_invoices_id`,
    [
      invoiceNumber,
      customerId,
      salesAgentId,
      branchId,
      invoiceDate,
      firstDue,
      pricing.finalObligation,
      paymentMethodId,
      'Operational demo installment invoice',
      pricing.termMonths,
      pricing.monthlyAmount,
    ]
  );
  const invoiceId = inv.rows[0].sales_invoices_id;
  await client.query(
    `INSERT INTO sales_invoice_items (
       invoices_id, product_id, quantity, unit_price, line_total
     ) VALUES ($1,$2,$3,$4,$5)`,
    [invoiceId, product.id, qty, unit, total]
  );

  for (const installment of pricing.schedule || []) {
    await client.query(
      `INSERT INTO sales_invoice_installments
         (invoice_id, installment_number, due_date, scheduled_amount)
       VALUES ($1, $2, $3::date, $4)`,
      [invoiceId, installment.installmentNumber, installment.dueDate || firstDue, installment.amount]
    );
  }

  await chargeCustomerForSale(client, {
    customerId,
    amount: pricing.finalObligation,
    purchaseAmount: pricing.finalObligation,
  });

  const obligation = money(pricing.finalObligation);
  const paid = money(obligation * payFraction);
  if (paid > 0) {
    const receiptNumber = `RCP-DEMO-${String(seq).padStart(6, '0')}`;
    const pay = await client.query(
      `INSERT INTO collection_payment (
         receipt_number, customer_id, collector_id, branch_id, amount,
         payment_date, payment_time, payment_method_id, status, notes
       ) VALUES ($1,$2,$3,$4,$5,$6::date, CURRENT_TIME, $7, 'Completed', $8)
       RETURNING collectionpayment_id`,
      [
        receiptNumber,
        customerId,
        collectorId,
        branchId,
        paid,
        addDays(asOf, -3),
        paymentMethodId,
        'Demo collection payment',
      ]
    );
    const remaining = money(obligation - paid);
    const paymentStatus = remaining <= 0 ? 'Paid' : 'Partial';
    await client.query(
      `INSERT INTO credit_history (
         customer_id, sales_id, collection_id, previous_balance, payment_amount,
         remaining_balance, payment_status, transaction_date
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date)`,
      [
        customerId,
        invoiceId,
        pay.rows[0].collectionpayment_id,
        obligation,
        paid,
        remaining,
        paymentStatus,
        addDays(asOf, -3),
      ]
    );
    await client.query(
      `UPDATE customer_activity
       SET outstanding_balance = GREATEST(0, outstanding_balance - $1),
           last_collection_date = $2::date,
           updated_at = NOW()
       WHERE customer_id = $3`,
      [paid, addDays(asOf, -3), customerId]
    );
  }

  return { invoiceId, total: obligation, paid, monthlyAmount: pricing.monthlyAmount };
}

async function seedCustomers(client, {
  davaoId,
  territories,
  salesAgents,
  products,
  paymentMethodId,
  asOf,
}) {
  const customers = [];
  for (let i = 0; i < 52; i += 1) {
    const terr = territories[i % territories.length];
    const collector = terr.primaryCollector;
    const sa = salesAgents[i % salesAgents.length];
    const first = FIRST_NAMES[i % FIRST_NAMES.length];
    const last = LAST_NAMES[(i * 3) % LAST_NAMES.length];
    const lat = jitter(terr.lat);
    const lon = jitter(terr.lon);
    const streetNo = 10 + (i % 80);
    const address = `${streetNo} Demo St near Brgy. ${terr.name}, Davao City`;
    const phone = `0917${String(1000000 + i).slice(-7)}`;
    const code = `C-DEMO-${String(i + 1).padStart(4, '0')}`;

    const cust = await client.query(
      `INSERT INTO customers (
         first_name, last_name, contact_phone, address, status, customer_code,
         branch_id, territory_id, account_manager_id, assigned_sales_agent_id,
         latitude, longitude,
         contact_person_fname, contact_person_lname, contact_person_phone,
         address_barangay, address_city, address_province, address_street,
         portal_email
       ) VALUES (
         $1,$2,$3,$4,'Active',$5,
         $6,$7,$8,$9,
         $10,$11,
         $1,$2,$3,
         $12,'Davao City','Davao del Sur',$13,
         $14
       )
       RETURNING customer_id`,
      [
        first,
        last,
        phone,
        address,
        code,
        davaoId,
        terr.territory_id,
        collector.id,
        sa.id,
        lat,
        lon,
        terr.name,
        `${streetNo} Demo St`,
        `cust.demo.${i + 1}@corvex-demo.ph`,
      ]
    );
    const customerId = cust.rows[0].customer_id;

    const creditLimit = [15000, 25000, 40000, 60000, 80000][i % 5];
    await client.query(
      `INSERT INTO customer_credit_info (
         customer_id, credit_limit, monthly_income, employment_status, credit_score, payment_due_day
       ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        customerId,
        creditLimit,
        25000 + (i % 10) * 3000,
        i % 2 === 0 ? 'Self-Employed' : 'Employed',
        620 + (i % 180),
        (i % 28) + 1,
      ]
    );

    const cohort = i % 8;
    const product = products[i % products.length];
    const qty = 1 + (i % 2);
    let dueDate = asOf;
    let payFraction = 0;
    if (cohort === 0) {
      dueDate = addDays(asOf, -21);
      payFraction = 0;
    } else if (cohort === 1) {
      dueDate = addDays(asOf, -7);
      payFraction = 0.4;
    } else if (cohort === 2) {
      dueDate = asOf;
      payFraction = 0;
    } else if (cohort === 3) {
      dueDate = addDays(asOf, 7);
      payFraction = 0;
    } else if (cohort === 4) {
      dueDate = addDays(asOf, -3);
      payFraction = 1;
    } else if (cohort === 5) {
      dueDate = addDays(asOf, -14);
      payFraction = 0.5;
    } else if (cohort === 6) {
      dueDate = addDays(asOf, -30);
      payFraction = 0.2;
    } else {
      dueDate = addDays(asOf, 14);
      payFraction = 0;
    }

    await createInvoiceBundle(client, {
      customerId,
      branchId: davaoId,
      salesAgentId: sa.id,
      collectorId: collector.id,
      product,
      qty,
      dueDate,
      asOf,
      paymentMethodId,
      payFraction,
      seq: i + 1,
    });

    if (cohort === 0 || cohort === 1 || cohort === 5) {
      const visit = await client.query(
        `INSERT INTO field_visits (
           customer_id, user_id, visit_type, scheduled_date, status, visit_outcome
         ) VALUES ($1,$2,'Collection',$3::date,'Completed',$4)
         RETURNING visit_id`,
        [
          customerId,
          collector.id,
          addDays(asOf, -2),
          cohort === 0 ? 'No Payment' : 'Partial',
        ]
      );
      const activity = cohort === 0 ? 'Promise to Pay' : 'Follow-up';
      await client.query(
        `INSERT INTO field_activity_reports (
           visit_id, user_id, customer_id, activity_type, remarks, sync_status, review_status
         ) VALUES ($1,$2,$3,$4,$5,'Synced','Submitted')`,
        [
          visit.rows[0].visit_id,
          collector.id,
          customerId,
          activity,
          activity === 'Promise to Pay'
            ? `Customer promised to pay on ${addDays(asOf, 5)} (demo FAR).`
            : 'Follow-up required on outstanding balance (demo FAR).',
        ]
      );
    }

    customers.push({ customerId, territory: terr.name, collector: collector.email });
  }
  return customers;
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
    console.log('Ensuring runtime schema columns…');
    await ensureSchema(client);

    await client.query('BEGIN');
    console.log('Clearing operational data…');
    await clearOperationalData(client);

    const branch = await client.query(
      `SELECT id FROM branches WHERE name ILIKE '%Davao City%' LIMIT 1`
    );
    if (!branch.rows[0]) throw new Error(`${DAVAO_CITY_BRANCH_LABEL} missing after migrate.`);
    const davaoId = branch.rows[0].id;

    await client.query(
      `UPDATE branches
       SET latitude = 7.0731, longitude = 125.6128, updated_at = NOW()
       WHERE id = $1`,
      [davaoId]
    );

    console.log('Seeding users…');
    const staff = await seedUsers(client, davaoId);

    console.log('Seeding territories…');
    const territories = await seedTerritories(client, davaoId, staff.collectors, staff.sales);

    console.log('Seeding products / inventory…');
    const supplierId = await seedSupplier(client);
    const categoryMap = await ensureCategories(client);
    const products = await seedProducts(client, categoryMap, supplierId);
    await seedInventory(client, davaoId, products, staff.warehouse[0].id);

    const pm = await client.query(
      `SELECT payment_method_id FROM payment_methods WHERE method_name ILIKE 'Cash' LIMIT 1`
    );
    const paymentMethodId = pm.rows[0]?.payment_method_id;
    if (!paymentMethodId) throw new Error('Cash payment method missing.');

    console.log('Seeding customers + invoices/payments/FAR…');
    const customers = await seedCustomers(client, {
      davaoId,
      territories,
      salesAgents: staff.sales,
      products,
      paymentMethodId,
      asOf,
    });

    await client.query('COMMIT');

    console.log('Computing org SAW snapshot…');
    const { ranked, stats } = await computeOrgSawPriority(pool, { asOfDate: asOf });
    const saved = await persistSawResults(pool, ranked, { replaceAll: true });

    const counts = await pool.query(
      `
      SELECT
        (SELECT COUNT(*)::int FROM users) AS users,
        (SELECT COUNT(*)::int FROM customers) AS customers,
        (SELECT COUNT(*)::int FROM territories WHERE branch_id = $1) AS territories,
        (SELECT COUNT(*)::int FROM sales_invoices) AS invoices,
        (SELECT COUNT(*)::int FROM collection_payment) AS payments,
        (SELECT COUNT(*)::int FROM field_activity_reports) AS fars,
        (SELECT COUNT(*)::int FROM products) AS products,
        (SELECT COUNT(*)::int FROM branch_inventory WHERE branch_id = $1) AS inventory_rows,
        (SELECT COUNT(*)::int FROM customers c
           JOIN customer_activity ca ON ca.customer_id = c.customer_id
         WHERE ca.outstanding_balance > 0) AS with_balance,
        (SELECT COUNT(*)::int FROM territory_assignments) AS territory_assignments,
        (SELECT COUNT(*)::int FROM saw_results) AS saw_results
    `,
      [davaoId]
    );

    console.log(
      JSON.stringify(
        {
          ok: true,
          asOf,
          sawSaved: saved,
          sawStats: stats,
          counts: counts.rows[0],
          password: 'Corvex@2026',
          sampleLogins: {
            super_admin: 'superadmin@corvex.ph',
            om: 'om@corvex.ph',
            bm: 'bm.davao@corvex.ph',
            collector: 'collector1@corvex.ph',
            sales: 'sa1@corvex.ph',
            warehouse: 'ws1@corvex.ph',
          },
          customersSeeded: customers.length,
        },
        null,
        2
      )
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('seed_operational_demo failed:', err.message);
    console.error(err.stack);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
