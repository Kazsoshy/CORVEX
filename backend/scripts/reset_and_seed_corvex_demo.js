/**
 * Controlled operational data reset + realistic Davao City demo seed for CORVEX.
 *
 * Safety:
 * - Refuses non-local hosts / non-corvex DB names unless CONFIRM_RESET=YES
 * - Does not drop schema, migrations, roles, permissions, or branches
 * - Clears operational rows then reseeds connected demo data
 *
 * Usage (from repo root):
 *   node backend/scripts/reset_and_seed_corvex_demo.js
 *
 * Demo password for all seeded staff: Corvex@2026 (SEED_PASSWORD)
 */
import pkg from 'pg';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { SEED_PASSWORD, SEED_PASSWORD_HASH, DAVAO_CITY_BRANCH_LABEL } from '../lib/seedDefaults.js';
import { deriveStockStatus } from '../lib/branchInventoryStock.js';
import { manilaDateString } from '../lib/sawCollection.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

const { Pool } = pkg;

const DB_NAME = process.env.DB_NAME || 'corvex';
const DB_HOST = process.env.DB_HOST || 'localhost';
const FORCE = String(process.env.CONFIRM_RESET || '').toUpperCase() === 'YES';

if (!process.env.DB_PASSWORD) {
  console.error('DB_PASSWORD is not set.');
  process.exit(1);
}

const localHost = ['localhost', '127.0.0.1', '::1'].includes(String(DB_HOST).toLowerCase());
const corvexName = String(DB_NAME).toLowerCase() === 'corvex';
if ((!localHost || !corvexName) && !FORCE) {
  console.error(
    `Refusing reset: host=${DB_HOST} db=${DB_NAME}. ` +
      'Only localhost/corvex is allowed unless CONFIRM_RESET=YES.'
  );
  process.exit(1);
}

const pool = new Pool({
  user: process.env.DB_USER || 'postgres',
  host: DB_HOST,
  database: DB_NAME,
  password: process.env.DB_PASSWORD,
  port: Number(process.env.DB_PORT) || 5432,
});

function money(n) {
  return Math.round(Number(n) * 100) / 100;
}

function addDays(iso, days) {
  const d = new Date(`${iso}T12:00:00+08:00`);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function phoneFor(i) {
  const n = String(9000000000 + i).slice(-10);
  return `09${n.slice(0, 2)} ${n.slice(2, 5)} ${n.slice(5)}`;
}

/** Real Davao City barangays / recognized coverage areas with approximate centroids */
const TERRITORIES = [
  { name: 'Tibungco', barangay: 'Tibungco', lat: 7.1225, lon: 125.6398, coverage: 'Tibungco barangay and adjacent Bunawan corridor' },
  { name: 'Angalan', barangay: 'Angalan', lat: 7.1688, lon: 125.4485, coverage: 'Angalan barangay, Calinan district' },
  { name: 'Manambulan', barangay: 'Manambulan', lat: 7.1082, lon: 125.4821, coverage: 'Manambulan barangay, Tugbok district' },
  { name: 'Buda', barangay: 'Buda', lat: 7.3015, lon: 125.3522, coverage: 'Buda barangay, Marilog district highland coverage' },
  { name: 'Calinan', barangay: 'Calinan', lat: 7.1864, lon: 125.4558, coverage: 'Calinan proper and nearby rural blocks' },
  { name: 'Bangkal', barangay: 'Bangkal', lat: 7.0551, lon: 125.5798, coverage: 'Bangkal barangay, Talomo district' },
  { name: 'Toril', barangay: 'Toril', lat: 7.0189, lon: 125.4986, coverage: 'Toril Proper and Toril commercial approaches' },
  { name: 'Tugbok', barangay: 'Tugbok', lat: 7.0894, lon: 125.4925, coverage: 'Tugbok Proper and adjoining Tugbok district areas' },
  { name: 'Buhangin', barangay: 'Buhangin', lat: 7.0988, lon: 125.6147, coverage: 'Buhangin Proper collection corridor' },
  { name: 'Matina Crossing', barangay: 'Matina Crossing', lat: 7.0496, lon: 125.5809, coverage: 'Matina Crossing commercial / residential mix' },
  { name: 'Lanang', barangay: 'Acacia', lat: 7.1048, lon: 125.6485, coverage: 'Lanang–Acacia / JP Laurel area coverage' },
  { name: 'Mintal', barangay: 'Mintal', lat: 7.0862, lon: 125.5018, coverage: 'Mintal barangay and Tugbok approach roads' },
];

const STAFF = {
  superAdmin: { email: 'corazon.v@corvex.ph', first: 'Corazon', last: 'Villanueva', emp: 'EMP-SA-001' },
  om: { email: 'elena.mercado@corvex.ph', first: 'Elena', last: 'Mercado', emp: 'EMP-OM-001' },
  bm: { email: 'grace.t@corvex.ph', first: 'Grace', last: 'Torres', emp: 'EMP-BM-001' },
  collectors: [
    { email: 'maria.dc@corvex.ph', first: 'Maria', last: 'Dela Cruz', emp: 'EMP-COL-001' },
    { email: 'john.dc@corvex.ph', first: 'John', last: 'Domingo', emp: 'EMP-COL-002' },
    { email: 'pedro.g@corvex.ph', first: 'Pedro', last: 'Garcia', emp: 'EMP-COL-003' },
    { email: 'rosa.m@corvex.ph', first: 'Rosa', last: 'Magbanua', emp: 'EMP-COL-004' },
    { email: 'antonio.r@corvex.ph', first: 'Antonio', last: 'Reyes', emp: 'EMP-COL-005' },
  ],
  sales: [
    { email: 'jane.s@corvex.ph', first: 'Jane', last: 'Santos', emp: 'EMP-SA-101' },
    { email: 'patricia.c@corvex.ph', first: 'Patricia', last: 'Cruz', emp: 'EMP-SA-102' },
    { email: 'robert.l@corvex.ph', first: 'Robert', last: 'Lim', emp: 'EMP-SA-103' },
    { email: 'angela.b@corvex.ph', first: 'Angela', last: 'Bautista', emp: 'EMP-SA-104' },
    { email: 'carlo.n@corvex.ph', first: 'Carlo', last: 'Navarro', emp: 'EMP-SA-105' },
  ],
  warehouse: [
    { email: 'ana.r@corvex.ph', first: 'Ana', last: 'Ramos', emp: 'EMP-WS-001' },
    { email: 'mark.v@corvex.ph', first: 'Mark', last: 'Valdez', emp: 'EMP-WS-002' },
  ],
};

const CUSTOMER_SPECS = [
  ['Lourdes', 'Aguilar'], ['Ramon', 'Bautista'], ['Celia', 'Castillo'], ['Ernesto', 'Dizon'],
  ['Fe', 'Espiritu'], ['Gabriel', 'Flores'], ['Helen', 'Gonzales'], ['Isidro', 'Hernandez'],
  ['Josefina', 'Ilagan'], ['Kevin', 'Javier'], ['Liza', 'Kintanar'], ['Manuel', 'Lopez'],
  ['Nora', 'Mendoza'], ['Oscar', 'Natividad'], ['Pilar', 'Ocampo'], ['Quirino', 'Pascual'],
  ['Rita', 'Quiambao'], ['Santiago', 'Rivera'], ['Teresa', 'Salazar'], ['Ulises', 'Tan'],
  ['Victoria', 'Urbano'], ['Wilfredo', 'Villanueva'], ['Yvonne', 'Wong'], ['Zenaida', 'Yap'],
  ['Alberto', 'Zamora'], ['Bernadette', 'Abad'], ['Cesar', 'Borja'], ['Diana', 'Cabrera'],
  ['Edgardo', 'Del Rosario'], ['Fely', 'Enriquez'], ['Gerry', 'Francisco'], ['Hazel', 'Gomez'],
  ['Ivy', 'Hilario'], ['Joel', 'Ignacio'], ['Karen', 'Jimenez'], ['Leo', 'Katigbak'],
  ['Marites', 'Labrador'], ['Nestor', 'Macapagal'], ['Olive', 'Nunez'], ['Paolo', 'Ortega'],
  ['Queenie', 'Pineda'], ['Roderick', 'Quizon'], ['Sharon', 'Ramos'], ['Teodoro', 'Soriano'],
  ['Ursula', 'Tolentino'], ['Vivian', 'Uy'], ['Walter', 'Velasco'], ['Xandra', 'Wenceslao'],
  ['Yolanda', 'Xavier'], ['Zandro', 'Ybanez'], ['Amelia', 'Zulueta'], ['Benjamin', 'Alcantara'],
];

const PRODUCT_CATALOG = [
  { sku: 'URX-CLASSIC-Q', name: 'Uratex Classic Mattress Queen', category: 'Bedroom', price: 15999, unit: 'pc', reorder: 4 },
  { sku: 'URX-BOUND-K', name: 'Bound Pocket Spring Mattress King', category: 'Bedroom', price: 24999, unit: 'pc', reorder: 3 },
  { sku: 'URX-FOLD', name: 'Fold-A-Mattress Single', category: 'Bedroom', price: 4999, unit: 'pc', reorder: 8 },
  { sku: 'ZOY-SALA-SET', name: 'Zooey Rattan Sala Set', category: 'Living Room', price: 28999, unit: 'set', reorder: 2 },
  { sku: 'ZOY-DISH-CAB', name: 'Zooey Master Deluxe Dish Cabinet', category: 'Kitchen & Dining', price: 18999, unit: 'pc', reorder: 3 },
  { sku: 'DIN-SQ-TBL', name: 'Square Dining Table 4-Seater', category: 'Kitchen & Dining', price: 9999, unit: 'pc', reorder: 5 },
  { sku: 'MONO-KATE', name: 'Uratex Kate Monoblock Armchair', category: 'Living Room', price: 1499, unit: 'pc', reorder: 20 },
  { sku: 'MONO-CLASSIC', name: 'Classic Monoblock Chair', category: 'Outdoor', price: 899, unit: 'pc', reorder: 30 },
  { sku: 'ZOE-CHEST', name: 'Zoe Storage Chest', category: 'Storage', price: 6999, unit: 'pc', reorder: 6 },
  { sku: 'CER-GINGER', name: 'Ceramic Ginger Jar Large', category: 'Home Decor', price: 2499, unit: 'pc', reorder: 10 },
  { sku: 'SOF-3S', name: 'Fabric Sofa 3-Seater', category: 'Living Room', price: 21999, unit: 'pc', reorder: 2 },
  { sku: 'BED-WOOD-Q', name: 'Wooden Bed Frame Queen', category: 'Bedroom', price: 12999, unit: 'pc', reorder: 4 },
];

const SUPPLIERS = [
  { name: 'Uratex Mindanao Supply', contact: 'Lia Cruz', email: 'lia@uratex-demo.ph', address: 'Buhangin, Davao City' },
  { name: 'Zooey Home Furnishings', contact: 'Ben Ong', email: 'ben@zooey-demo.ph', address: 'Toril, Davao City' },
  { name: 'Davao Plastics Trading', contact: 'Kim Reyes', email: 'kim@dpt-demo.ph', address: 'Bangkal, Davao City' },
];

async function roleId(client, slug) {
  const r = await client.query(`SELECT role_id FROM roles WHERE slug = $1`, [slug]);
  if (!r.rows[0]) throw new Error(`Missing role ${slug}`);
  return r.rows[0].role_id;
}

async function insertUser(client, { email, first, last, emp, roleSlug, branchId }) {
  const rid = await roleId(client, roleSlug);
  const full = `${first} ${last}`;
  const r = await client.query(
    `INSERT INTO users (
       email, username, first_name, last_name, full_name, password_hash, role_id, branch_id,
       status, employee_id, contact_number, phone, must_change_password, created_at, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Active',$9,$10,$10,FALSE,NOW(),NOW())
     RETURNING id`,
    [
      email,
      email.split('@')[0],
      first,
      last,
      full,
      SEED_PASSWORD_HASH,
      rid,
      branchId,
      emp,
      phoneFor(Number(String(emp).replace(/\D/g, '').slice(-4) || 1)),
    ]
  );
  return r.rows[0].id;
}

async function clearOperationalData(client) {
  // Keep: branches, roles, permissions, role_permissions, schema_migrations,
  // system_settings, system_backups, security_monitor_health
  //
  // TRUNCATE ... CASCADE would also wipe branches because branches.manager_id
  // references users. Drop that FK for the truncate window only.
  await client.query(`UPDATE branches SET manager_id = NULL`);
  await client.query(`ALTER TABLE branches DROP CONSTRAINT IF EXISTS fk_branches_manager`);

  await client.query(`
    TRUNCATE TABLE
      sales_invoice_items,
      sales_invoice_installments,
      sales_invoice_adjustments,
      sales_area_assignment_products,
      sales_area_assignments,
      credit_history,
      collection_payment,
      digital_receipts,
      field_activity_reports,
      field_visits,
      saw_results,
      credit_investigations,
      credit_recommendations,
      special_collection_requests,
      purchase_request_items,
      purchase_requests,
      customer_activity,
      customer_credit_info,
      customer_change_requests,
      customer_branch_transfers,
      customer_identity_verifications,
      customer_email_otp_challenges,
      customer_portal_invitations,
      customer_user_links,
      collector_book_coverage,
      collector_unavailability,
      territory_assignments,
      stock_count_lines,
      stock_count_headers,
      inventory_transfer_lines,
      inventory_transfers,
      restock_lines,
      restock_headers,
      restocks,
      stock_movements,
      branch_inventory,
      central_inventory,
      notifications,
      notification_dedup,
      operational_alerts,
      offline_sync_queue,
      audit_logs,
      performance_summary,
      security_events,
      customers,
      territories,
      products,
      product_categories,
      suppliers,
      users,
      payment_methods
    RESTART IDENTITY CASCADE
  `);

  await client.query(`
    ALTER TABLE branches
      ADD CONSTRAINT fk_branches_manager
      FOREIGN KEY (manager_id) REFERENCES users(id) ON DELETE SET NULL
  `);
}

async function ensurePaymentMethods(client) {
  const methods = ['Cash', 'GCash', 'Bank Transfer', 'Credit', 'Installment', 'Check'];
  for (const name of methods) {
    const exists = await client.query(
      `SELECT 1 FROM payment_methods WHERE method_name = $1 LIMIT 1`,
      [name]
    );
    if (!exists.rows.length) {
      await client.query(
        `INSERT INTO payment_methods (method_name, status) VALUES ($1::varchar, 'Active')`,
        [name]
      );
    }
  }
}

async function seedStaff(client, davaoId) {
  const ids = {
    collectors: [],
    sales: [],
    warehouse: [],
  };
  ids.superAdmin = await insertUser(client, { ...STAFF.superAdmin, roleSlug: 'super_admin', branchId: null });
  ids.om = await insertUser(client, { ...STAFF.om, roleSlug: 'operating_manager', branchId: null });
  ids.bm = await insertUser(client, { ...STAFF.bm, roleSlug: 'branch_manager', branchId: davaoId });
  for (const c of STAFF.collectors) {
    ids.collectors.push(await insertUser(client, { ...c, roleSlug: 'collector', branchId: davaoId }));
  }
  for (const s of STAFF.sales) {
    ids.sales.push(await insertUser(client, { ...s, roleSlug: 'sales_staff', branchId: davaoId }));
  }
  for (const w of STAFF.warehouse) {
    ids.warehouse.push(await insertUser(client, { ...w, roleSlug: 'inventory_staff', branchId: davaoId }));
  }
  await client.query(`UPDATE branches SET manager_id = $1 WHERE id = $2`, [ids.bm, davaoId]);
  return ids;
}

async function seedTerritories(client, davaoId, staff) {
  const terrIds = [];
  for (let i = 0; i < TERRITORIES.length; i += 1) {
    const t = TERRITORIES[i];
    const collectorId = staff.collectors[i % staff.collectors.length];
    const salesId = staff.sales[i % staff.sales.length];
    const r = await client.query(
      `INSERT INTO territories (
         territory_name, branch_id, coverage_area, status, latitude, longitude,
         barangay_name, municipality_name, province_name,
         default_collector_id, default_sales_agent_id, assigned_user
       ) VALUES ($1,$2,$3,'Active',$4,$5,$6,'Davao City','Davao del Sur',$7,$8,$7)
       RETURNING territory_id`,
      [t.name, davaoId, t.coverage, t.lat, t.lon, t.barangay, collectorId, salesId]
    );
    const tid = r.rows[0].territory_id;
    terrIds.push(tid);
    const collectorRoleId = await roleId(client, 'collector');
    await client.query(
      `INSERT INTO territory_assignments (territory_id, user_id, role_id, created_at)
       VALUES ($1,$2,$3,NOW())`,
      [tid, collectorId, collectorRoleId]
    );
  }
  return terrIds;
}

async function seedCatalog(client, davaoId, warehouseUserId) {
  const categoryIds = {};
  for (const name of [...new Set(PRODUCT_CATALOG.map((p) => p.category))]) {
    const r = await client.query(
      `INSERT INTO product_categories (category_name, status) VALUES ($1,'Active') RETURNING category_id`,
      [name]
    );
    categoryIds[name] = r.rows[0].category_id;
  }

  const supplierIds = [];
  for (const s of SUPPLIERS) {
    const r = await client.query(
      `INSERT INTO suppliers (supplier_name, contact, email, address, status)
       VALUES ($1,$2,$3,$4,'Active') RETURNING suppliers_id`,
      [s.name, s.contact, s.email, s.address]
    );
    supplierIds.push(r.rows[0].suppliers_id);
  }

  const productIds = [];
  for (let i = 0; i < PRODUCT_CATALOG.length; i += 1) {
    const p = PRODUCT_CATALOG[i];
    const supplierId = supplierIds[i % supplierIds.length];
    const r = await client.query(
      `INSERT INTO products (
         name, sku, category_id, category, unit_price, unit_type, status, supplier_id, reorder_point, description
       ) VALUES ($1,$2,$3,$4,$5,$6,'Active',$7,$8,$9)
       RETURNING id`,
      [
        p.name,
        p.sku,
        categoryIds[p.category],
        p.category,
        p.price,
        p.unit,
        supplierId,
        p.reorder,
        'CORVEX demo catalog item for BH Marketing Davao operations',
      ]
    );
    const productId = r.rows[0].id;
    productIds.push({ id: productId, ...p });

    // Varied stock bands: sufficient / low / critical / out
    let stock;
    if (i === 0) stock = 0;
    else if (i === 1) stock = Math.max(1, Math.floor(p.reorder * 0.25));
    else if (i === 2) stock = p.reorder;
    else stock = p.reorder * (4 + (i % 5));

    const status = deriveStockStatus(stock, p.reorder);
    await client.query(
      `INSERT INTO branch_inventory (
         branch_id, product_id, available_stock, quantity, reorder_level, status, stock_status, last_updated, updated_at, created_at
       ) VALUES ($1,$2,$3,$3,$4,$5,$5,NOW(),NOW(),NOW())`,
      [davaoId, productId, stock, p.reorder, status]
    );
    await client.query(
      `INSERT INTO central_inventory (product_id, total_quantity, branch_count, updated_at)
       VALUES ($1,$2,1,NOW())
       ON CONFLICT (product_id) DO UPDATE
         SET total_quantity = EXCLUDED.total_quantity, branch_count = 1, updated_at = NOW()`,
      [productId, stock]
    );
    if (stock > 0) {
      await client.query(
        `INSERT INTO stock_movements (
           branch_id, product_id, type, quantity, movement_ref, performed_by, movement_date, created_at
         ) VALUES ($1,$2,'Restock',$3,$5,$4,NOW(),NOW())`,
        [davaoId, productId, stock, warehouseUserId, `OPEN-STOCK-${p.sku}`]
      );
    }
  }
  return productIds;
}

async function insertCustomer(client, {
  branchId, territoryId, collectorId, salesId, first, last, barangay, streetHint, lat, lon, idx,
}) {
  const address = `${streetHint}, ${barangay}, Davao City`.slice(0, 150);
  const phone = phoneFor(2000 + idx);
  const code = `DC-${String(idx).padStart(4, '0')}`;
  const r = await client.query(
    `INSERT INTO customers (
       branch_id, territory_id, account_manager_id, assigned_sales_agent_id,
       first_name, last_name, middle_name, address, latitude, longitude,
       contact_phone, contact_person_fname, contact_person_lname, contact_person_phone,
       address_barangay, address_city, address_province, address_street, address_zip,
       customer_code, status, customer_type, civil_status, created_at, updated_at
     ) VALUES (
       $1,$2,$3,$4,
       $5,$6,'M.',$7,$8,$9,
       $10,$5,$6,$10,
       $11,'Davao City','Davao del Sur',$12,'8000',
       $13,'Active','Individual','Married',NOW(),NOW()
     ) RETURNING customer_id`,
    [
      branchId, territoryId, collectorId, salesId,
      first, last, address, lat, lon,
      phone, barangay, streetHint, code,
    ]
  );
  return r.rows[0].customer_id;
}

async function seedCustomerFinancials(client, {
  customerId, branchId, salesId, collectorId, product, profile, today, cashMethodId, creditMethodId, bmId,
}) {
  const creditLimit = profile.creditLimit;
  const dueDay = profile.dueDay;
  await client.query(
    `INSERT INTO customer_credit_info (
       customer_id, credit_limit, monthly_income, employment_status, credit_score,
       approved_by, approved_date, payment_due_day, created_at, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,NOW(),NOW())`,
    [
      customerId,
      creditLimit,
      money(creditLimit * 0.35),
      'Self-employed',
      profile.score,
      bmId,
      addDays(today, -60),
      dueDay,
    ]
  );

  if (creditLimit > 0) {
    await client.query(
      `INSERT INTO credit_investigations (
         customer_id, branch_id, submitted_by, approved_by, status, request_reason,
         requested_credit_limit, requested_payment_due_day, approved_credit_limit,
         approved_payment_due_day, decided_at, decision_remarks, risk_level,
         financial_snapshot_json, created_at, updated_at
       ) VALUES (
         $1,$2,$3,$4,'Approved','Initial credit application',
         $5,$6,$5,$6,$7::timestamp,'Approved for demo seed','Medium',
         '{"source":"demo-seed"}'::jsonb, NOW(), NOW()
       )`,
      [customerId, branchId, salesId, bmId, creditLimit, dueDay, `${addDays(today, -55)}T10:00:00+08:00`]
    );
  }

  const invoiceTotal = money(product.price);
  const invoiceNumber = `INV-${today.replace(/-/g, '')}-${String(customerId).padStart(4, '0')}`;
  const dueDate = addDays(today, profile.dueOffsetDays);
  const inv = await client.query(
    `INSERT INTO sales_invoices (
       invoice_number, customer_id, sales_agent_id, branch_id, total_amount,
       payment_method_id, status, invoices_date, due_date, notes,
       pay_type, down_payment, term_months, monthly_amount, first_due_date,
       original_total_amount, discount_rate, discount_amount, final_obligation,
       pricing_policy_version, created_at, updated_at
     ) VALUES (
       $1,$2,$3,$4,$5,
       $6,'Confirmed',$7::date,$8::date,$9,
       $10,$11,$12,$13,$8::date,
       $5,0,0,$5,'demo-seed',NOW(),NOW()
     ) RETURNING sales_invoices_id`,
    [
      invoiceNumber,
      customerId,
      salesId,
      branchId,
      invoiceTotal,
      profile.payType === 'installment' ? creditMethodId : cashMethodId,
      addDays(today, -45),
      dueDate,
      `Demo ${profile.kind} account`,
      profile.payType,
      profile.payType === 'installment' ? money(invoiceTotal * 0.2) : 0,
      profile.payType === 'installment' ? 6 : null,
      profile.payType === 'installment' ? money(invoiceTotal * 0.8 / 6) : null,
    ]
  );
  const invoiceId = inv.rows[0].sales_invoices_id;

  await client.query(
    `INSERT INTO sales_invoice_items (invoices_id, product_id, quantity, unit_price, line_total, created_at)
     VALUES ($1,$2,1,$3,$3,NOW())`,
    [invoiceId, product.id, invoiceTotal]
  );

  let paid = money(profile.paidAmount);
  if (paid > invoiceTotal) paid = invoiceTotal;
  const remaining = money(invoiceTotal - paid);

  if (paid > 0) {
    await client.query(
      `INSERT INTO credit_history (
         customer_id, sales_id, previous_balance, payment_amount, remaining_balance,
         payment_status, transaction_date
       ) VALUES ($1,$2,$3,$4,$5,$6,$7::date)`,
      [
        customerId,
        invoiceId,
        invoiceTotal,
        paid,
        remaining,
        remaining <= 0 ? 'Paid' : 'Partial',
        addDays(today, -20),
      ]
    );
    if (paid > 0 && profile.kind !== 'paid_clean') {
      await client.query(
        `INSERT INTO collection_payment (
           receipt_number, customer_id, collector_id, branch_id, amount,
           payment_method_id, payment_date, payment_time, status, notes
         ) VALUES ($1,$2,$3,$4,$5,$6,$7::date,'14:30:00','Completed',$8)`,
        [
          `RCP-${customerId}-${Date.now().toString().slice(-6)}`,
          customerId,
          collectorId,
          branchId,
          paid,
          cashMethodId,
          addDays(today, -20),
          'Demo collection payment',
        ]
      );
    }
  }

  await client.query(
    `INSERT INTO customer_activity (
       customer_id, outstanding_balance, purchase_volume, last_collection_date, last_sales_visit, updated_at
     ) VALUES ($1,$2,$3,$4::date,$5::date,NOW())`,
    [
      customerId,
      remaining,
      invoiceTotal,
      paid > 0 ? addDays(today, -20) : null,
      addDays(today, -45),
    ]
  );

  return { invoiceId, remaining, dueDate };
}

async function seedVisitsAndFar(client, {
  customerId, collectorId, salesId, branchId, today, remaining, kind, dueDate,
}) {
  // Historical completed collection visit
  if (kind !== 'new_clean') {
    await client.query(
      `INSERT INTO field_visits (
         customer_id, user_id, visit_type, scheduled_date, status, visit_outcome, visit_remarks, visited_at, created_at, updated_at
       ) VALUES ($1,$2,'Collection',$3::date,'Completed',$4,$5,$6::timestamp,NOW(),NOW())`,
      [
        customerId,
        collectorId,
        addDays(today, -20),
        remaining > 0 ? 'Partial Collection' : 'Collected',
        'Demo seeded visit',
        `${addDays(today, -20)}T15:00:00+08:00`,
      ]
    );
  }

  if (kind === 'ptp_future' || kind === 'ptp_missed') {
    const ptpDate = kind === 'ptp_future' ? addDays(today, 5) : addDays(today, -3);
    await client.query(
      `INSERT INTO field_visits (
         customer_id, user_id, visit_type, scheduled_date, status, visit_outcome, visit_remarks, visited_at, created_at, updated_at
       ) VALUES ($1,$2,'Collection',$3::date,'Completed','Promise to Pay',$4,$5::timestamp,NOW(),NOW())`,
      [
        customerId,
        collectorId,
        addDays(today, -7),
        `Customer promised to pay on ${ptpDate}`,
        `${addDays(today, -7)}T16:00:00+08:00`,
      ]
    );
    await client.query(
      `INSERT INTO field_activity_reports (
         visit_id, user_id, customer_id, activity_type, severity, remarks, sync_status, review_status, created_at, updated_at
       )
       SELECT visit_id, $2, $1, 'Promise to Pay', 'Medium', $3, 'Synced', 'Submitted', NOW(), NOW()
       FROM field_visits
       WHERE customer_id = $1 AND visit_outcome = 'Promise to Pay'
       ORDER BY visit_id DESC LIMIT 1`,
      [customerId, collectorId, `Promise to Pay dated ${ptpDate}`]
    );
  }

  if (kind === 'followup' || kind === 'overdue') {
    await client.query(
      `INSERT INTO field_visits (
         customer_id, user_id, visit_type, scheduled_date, status, visit_outcome, visit_remarks, visited_at, created_at, updated_at
       ) VALUES ($1,$2,'Collection',$3::date,'Completed','Follow-up',$4,$5::timestamp,NOW(),NOW())`,
      [
        customerId,
        collectorId,
        addDays(today, -2),
        `Follow-up required; due ${dueDate}`,
        `${addDays(today, -2)}T11:00:00+08:00`,
      ]
    );
  }

  // Today's dispatch stop for accounts with balance (does not change account_manager_id)
  if (remaining > 0 && ['overdue', 'due_today', 'ptp_missed', 'followup', 'partial'].includes(kind)) {
    await client.query(
      `INSERT INTO field_visits (
         customer_id, user_id, visit_type, scheduled_date, status, created_at, updated_at
       ) VALUES ($1,$2,'Collection',$3::date,'Pending',NOW(),NOW())`,
      [customerId, collectorId, today]
    );
  }

  // Sales FAR sample for selected customers (requires visit_id or assignment_id)
  if (customerId % 7 === 0) {
    const salesVisit = await client.query(
      `INSERT INTO field_visits (
         customer_id, user_id, visit_type, scheduled_date, status, visit_outcome, visit_remarks, visited_at, created_at, updated_at
       ) VALUES ($1,$2,'Sales',$3::date,'Completed','Completed','Demo canvassing visit',$4::timestamp,NOW(),NOW())
       RETURNING visit_id`,
      [customerId, salesId, addDays(today, -4), `${addDays(today, -4)}T13:00:00+08:00`]
    );
    await client.query(
      `INSERT INTO field_activity_reports (
         visit_id, user_id, customer_id, activity_type, severity, remarks, sync_status, review_status, created_at, updated_at
       ) VALUES ($1,$2,$3,'Canvassing','Low','Demo sales field activity','Synced','Submitted',NOW(),NOW())`,
      [salesVisit.rows[0].visit_id, salesId, customerId]
    );
  }
}

function profileForIndex(i) {
  const dueDay = ((i % 28) + 1);
  const patterns = [
    { kind: 'overdue', creditLimit: 50000, score: 680, payType: 'installment', paidAmount: 4000, dueOffsetDays: -18 },
    { kind: 'due_today', creditLimit: 40000, score: 700, payType: 'installment', paidAmount: 5000, dueOffsetDays: 0 },
    { kind: 'upcoming', creditLimit: 35000, score: 710, payType: 'installment', paidAmount: 6000, dueOffsetDays: 12 },
    { kind: 'partial', creditLimit: 45000, score: 690, payType: 'installment', paidAmount: 9000, dueOffsetDays: -5 },
    { kind: 'ptp_future', creditLimit: 30000, score: 675, payType: 'installment', paidAmount: 3000, dueOffsetDays: -10 },
    { kind: 'ptp_missed', creditLimit: 32000, score: 660, payType: 'installment', paidAmount: 2500, dueOffsetDays: -14 },
    { kind: 'followup', creditLimit: 28000, score: 670, payType: 'installment', paidAmount: 3500, dueOffsetDays: -7 },
    { kind: 'paid_clean', creditLimit: 25000, score: 740, payType: 'full', paidAmount: 999999, dueOffsetDays: -30 },
  ];
  const base = patterns[i % patterns.length];
  return { ...base, dueDay };
}

async function main() {
  console.log(`CORVEX reset+seed targeting ${DB_USER_SAFE()} @ ${DB_HOST}/${DB_NAME}`);
  const client = await pool.connect();
  const today = manilaDateString();
  try {
    await client.query('BEGIN');

    const branchRes = await client.query(
      `SELECT id, name FROM branches WHERE name ILIKE $1 LIMIT 1`,
      [`%${DAVAO_CITY_BRANCH_LABEL.replace(' Branch', '')}%`]
    );
    if (!branchRes.rows[0]) throw new Error('Davao City branch not found — aborting (branches are preserved).');
    const davaoId = branchRes.rows[0].id;

    console.log('Clearing operational data...');
    await clearOperationalData(client);
    await ensurePaymentMethods(client);

    const cashMethodId = (await client.query(`SELECT payment_method_id FROM payment_methods WHERE method_name='Cash' LIMIT 1`)).rows[0].payment_method_id;
    const creditMethodId = (await client.query(
      `SELECT payment_method_id FROM payment_methods WHERE method_name IN ('Credit','Installment') ORDER BY payment_method_id LIMIT 1`
    )).rows[0].payment_method_id;

    console.log('Seeding staff accounts...');
    const staff = await seedStaff(client, davaoId);

    console.log('Seeding Davao territories...');
    const territoryIds = await seedTerritories(client, davaoId, staff);

    console.log('Seeding products / suppliers / inventory...');
    const products = await seedCatalog(client, davaoId, staff.warehouse[0]);

    console.log('Seeding customers + financials...');
    const customerIds = [];
    for (let i = 0; i < CUSTOMER_SPECS.length; i += 1) {
      const [first, last] = CUSTOMER_SPECS[i];
      const terrIndex = i % TERRITORIES.length;
      const terr = TERRITORIES[terrIndex];
      const territoryId = territoryIds[terrIndex];
      const collectorId = staff.collectors[terrIndex % staff.collectors.length];
      const salesId = staff.sales[i % staff.sales.length];
      const jitter = ((i % 9) - 4) * 0.0007;
      const customerId = await insertCustomer(client, {
        branchId: davaoId,
        territoryId,
        collectorId,
        salesId,
        first,
        last,
        barangay: terr.barangay,
        streetHint: `Near ${terr.name} public area block ${(i % 12) + 1}`,
        lat: Number((terr.lat + jitter).toFixed(7)),
        lon: Number((terr.lon + jitter * 1.1).toFixed(7)),
        idx: i + 1,
      });
      customerIds.push(customerId);

      const profile = profileForIndex(i);
      const product = products[i % products.length];
      const fin = await seedCustomerFinancials(client, {
        customerId,
        branchId: davaoId,
        salesId,
        collectorId,
        product,
        profile,
        today,
        cashMethodId,
        creditMethodId,
        bmId: staff.bm,
      });
      await seedVisitsAndFar(client, {
        customerId,
        collectorId,
        salesId,
        branchId: davaoId,
        today,
        remaining: fin.remaining,
        kind: profile.kind,
        dueDate: fin.dueDate,
      });
    }

    await client.query('COMMIT');

    const summary = await pool.query(`
      SELECT
        (SELECT count(*)::int FROM users u JOIN roles r ON r.role_id=u.role_id WHERE r.slug='super_admin') AS superadmin,
        (SELECT count(*)::int FROM users u JOIN roles r ON r.role_id=u.role_id WHERE r.slug='operating_manager') AS om,
        (SELECT count(*)::int FROM users u JOIN roles r ON r.role_id=u.role_id WHERE r.slug='branch_manager') AS bm,
        (SELECT count(*)::int FROM users u JOIN roles r ON r.role_id=u.role_id WHERE r.slug='collector') AS collectors,
        (SELECT count(*)::int FROM users u JOIN roles r ON r.role_id=u.role_id WHERE r.slug='sales_staff') AS sales,
        (SELECT count(*)::int FROM users u JOIN roles r ON r.role_id=u.role_id WHERE r.slug='inventory_staff') AS warehouse,
        (SELECT count(*)::int FROM customers) AS customers,
        (SELECT count(*)::int FROM territories) AS territories,
        (SELECT count(*)::int FROM products) AS products,
        (SELECT count(*)::int FROM sales_invoices) AS invoices,
        (SELECT count(*)::int FROM customer_activity WHERE outstanding_balance > 0) AS with_balance,
        (SELECT count(*)::int FROM field_visits WHERE scheduled_date = CURRENT_DATE AND visit_type='Collection' AND status='Pending') AS today_dispatch
    `);

    console.log('\nSeed complete.');
    console.log(summary.rows[0]);
    console.log(`\nDemo password for all seeded staff: ${SEED_PASSWORD}`);
    console.log('BM login:', STAFF.bm.email);
    console.log('OM login:', STAFF.om.email);
    console.log('Superadmin login:', STAFF.superAdmin.email);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Reset/seed failed:', err.message);
    console.error(err.stack);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

function DB_USER_SAFE() {
  return process.env.DB_USER || 'postgres';
}

main();
