/**
 * One year of sales-agent history on the products, territories, and staff
 * already in the database. Does not wipe warehouse WHY- rows.
 *
 *   node backend/scripts/seed_sales_year.js
 *   SALES_YEAR_REPLACE=1 node backend/scripts/seed_sales_year.js
 *
 * Each sales agent works only their own branch. Customers sit on that
 * agent's territories. Visit outcomes, credit reviews, and invoices use
 * mixed statuses. Dates run 10 Dec 2025 through Manila today. An agent
 * never acts before their account was created. Confirmed invoices are
 * furniture-scale so collector books have a matching outstanding.
 */
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import pg from 'pg';
import { calculateSalesPricing } from '../lib/salesPricingPolicy.js';
import { chargeCustomerForSale } from '../lib/salesInvoiceWrite.js';
import { upsertBranchInventoryStock, insertStockMovement } from '../lib/branchInventoryStock.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const START = new Date('2025-12-10T01:00:00Z');
const REPLACE = process.env.SALES_YEAR_REPLACE === '1';
const TAG = 'SAY year:';

const FIRST = [
  'Ana', 'Miguel', 'Rosa', 'Carlo', 'Liza', 'Jose', 'Marites', 'Ramon', 'Elena', 'Paolo',
  'Grace', 'Andres', 'Sofia', 'Diego', 'Helen', 'Marco', 'Irene', 'Rafael', 'Teresa', 'Benito',
  'Carmen', 'Luis', 'Jasmine', 'Noel', 'Patricia', 'Rico', 'Angela', 'Francis', 'Bea', 'Victor',
  'Nina', 'Omar', 'Katrina', 'Samuel', 'Dina', 'Leo', 'Yvonne', 'Albert', 'Cherry', 'Dennis',
];
const LAST = [
  'Santos', 'Reyes', 'Cruz', 'Bautista', 'Garcia', 'Mendoza', 'Torres', 'Flores', 'Ramos',
  'Lopez', 'Diaz', 'Castillo', 'Aquino', 'Villanueva', 'Navarro', 'Salazar', 'Pascual', 'Lim',
  'Tan', 'Chua', 'Go', 'Mercado', 'Alvarez', 'Jimenez', 'Delgado', 'Ocampo', 'Soriano', 'Padilla',
];
const OUTCOMES = [
  'Canvassing Completed – Prospects Identified',
  'Canvassing Completed – No Interested Prospects',
  'Follow-up Required',
  'Partially Completed',
  'Unable to Complete',
];
const CUSTOMER_STATUSES = [
  'Active', 'Active', 'Active', 'Active', 'Active',
  'Inactive', 'Pending Identity Review', 'Rejected',
];
const CI_STATUSES = ['Approved', 'Approved', 'Pending', 'Rejected', 'Revision Requested'];
const INV_SHAPES = [
  'confirmed_installment',
  'confirmed_installment',
  'confirmed_installment',
  'confirmed_spot',
  'pending_review',
  'cancelled',
];

function hash(n) {
  let x = (Number(n) ^ 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
}

function ymd(date) {
  return date.toISOString().slice(0, 10);
}

function addDays(date, days) {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function money(n) {
  return Math.round(Number(n) * 100) / 100;
}

function manilaToday() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
}

function daysBetween(fromYmd, toYmd) {
  return Math.round((new Date(`${toYmd}T12:00:00Z`) - new Date(`${fromYmd}T12:00:00Z`)) / 86400000);
}

const MAX_OVERDUE_DAYS = 60;

function jitter(value, salt) {
  const n = Number(value);
  const delta = ((hash(salt) % 80) - 40) / 10000;
  return Number((n + delta).toFixed(7));
}

async function cols(client, table) {
  const result = await client.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1`,
    [table],
  );
  return new Set(result.rows.map((row) => row.column_name));
}

async function insertRow(client, table, columns, values) {
  const keys = Object.keys(values).filter((key) => columns.has(key));
  const params = keys.map((key) => values[key]);
  const placeholders = keys.map((_, i) => `$${i + 1}`);
  const result = await client.query(
    `INSERT INTO ${table} (${keys.join(',')}) VALUES (${placeholders.join(',')}) RETURNING *`,
    params,
  );
  return result.rows[0];
}

function pickStaff(people, when, salt) {
  const eligible = people.filter((p) => !p.created_at || new Date(p.created_at) <= when);
  const pool = eligible.length ? eligible : people;
  return pool[hash(salt) % pool.length];
}

function pickCatalog(products) {
  const ranked = [...products].sort((a, b) => Number(b.unit_price || 0) - Number(a.unit_price || 0));
  const furniture = ranked.filter((p) => Number(p.unit_price) >= 4000);
  return furniture.length >= 6 ? furniture : ranked;
}

async function takeStock(client, { branchId, productId, qty, reorderLevel }) {
  try {
    await upsertBranchInventoryStock(client, { branchId, productId, delta: -qty, reorderLevel });
  } catch {
    await upsertBranchInventoryStock(client, {
      branchId,
      productId,
      delta: Math.max(Number(qty) + 8, 12),
      reorderLevel,
    });
    await upsertBranchInventoryStock(client, { branchId, productId, delta: -qty, reorderLevel });
  }
}

async function main() {
  const pool = new pg.Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: Number(process.env.DB_PORT || 5432),
  });
  const client = await pool.connect();
  try {
    const already = await client.query(
      `SELECT COUNT(*)::int AS n FROM customers WHERE customer_code LIKE 'SAY-C-%'`,
    );
    if (already.rows[0].n > 0 && !REPLACE) {
      throw new Error(`Sales year already seeded (${already.rows[0].n} SAY customers). Set SALES_YEAR_REPLACE=1 to rebuild it.`);
    }

    const [
      customerCols, creditCols, activityCols, visitCols, farCols,
      assignCols, invoiceCols, ciCols,
    ] = await Promise.all([
      cols(client, 'customers'),
      cols(client, 'customer_credit_info'),
      cols(client, 'customer_activity'),
      cols(client, 'field_visits'),
      cols(client, 'field_activity_reports'),
      cols(client, 'sales_area_assignments'),
      cols(client, 'sales_invoices'),
      cols(client, 'credit_investigations'),
    ]);

    const branches = (await client.query(
      `SELECT id, name FROM branches WHERE status = 'Active' ORDER BY id`,
    )).rows;
    const territories = (await client.query(
      `SELECT territory_id, territory_name, branch_id, barangay_name, municipality_name,
              province_name, latitude, longitude, radius_meters, coverage_area
       FROM territories WHERE status = 'Active' ORDER BY branch_id, territory_id`,
    )).rows;
    const products = (await client.query(
      `SELECT id, sku, name, unit_price, supplier_id, COALESCE(reorder_point, 5)::int AS reorder_point
       FROM products WHERE COALESCE(status, 'Active') = 'Active' ORDER BY id`,
    )).rows;
    const staff = (await client.query(
      `SELECT u.id, u.branch_id, u.created_at, u.first_name, u.last_name, r.slug
       FROM users u JOIN roles r ON r.role_id = u.role_id
       WHERE u.status = 'Active'
         AND r.slug IN ('sales_staff', 'branch_manager')
       ORDER BY u.id`,
    )).rows;
    const payMethods = (await client.query(
      `SELECT payment_method_id, method_name FROM payment_methods
       WHERE COALESCE(status, 'Active') = 'Active' ORDER BY payment_method_id`,
    )).rows;
    const cashMethod = payMethods.find((m) => /cash/i.test(m.method_name)) || payMethods[0];
    if (!cashMethod) throw new Error('No payment method found.');
    if (!products.length) throw new Error('No active products.');

    const byBranch = new Map();
    for (const branch of branches) {
      const sales = staff.filter((s) => s.slug === 'sales_staff' && Number(s.branch_id) === Number(branch.id));
      const managers = staff.filter((s) => s.slug === 'branch_manager' && Number(s.branch_id) === Number(branch.id));
      const terrs = territories.filter((t) => Number(t.branch_id) === Number(branch.id));
      if (!sales.length) throw new Error(`${branch.name} has no active sales staff.`);
      if (!managers.length) throw new Error(`${branch.name} has no active branch manager.`);
      if (!terrs.length) throw new Error(`${branch.name} has no territories.`);
      byBranch.set(branch.id, { branch, sales, manager: managers[0], territories: terrs });
    }

    await client.query('BEGIN');

    const todayStr = manilaToday();
    const END = new Date(`${todayStr}T01:00:00Z`);

    if (REPLACE) {
      await client.query(`DELETE FROM stock_movements WHERE movement_ref LIKE 'SAY-%'`);
      await client.query(
        `DELETE FROM field_activity_reports
         WHERE assignment_id IN (
           SELECT assignment_id FROM sales_area_assignments WHERE coverage_notes LIKE $1
         ) OR remarks LIKE $1`,
        [`${TAG}%`],
      );
      await client.query(`DELETE FROM sales_area_assignments WHERE coverage_notes LIKE $1`, [`${TAG}%`]);
      await client.query(`DELETE FROM credit_investigations WHERE form_remarks LIKE $1 OR purpose LIKE $1`, [`${TAG}%`]);
      for (const sql of [
        `UPDATE collection_payment SET early_settlement_invoice_id = NULL
         WHERE early_settlement_invoice_id IN (
           SELECT sales_invoices_id FROM sales_invoices WHERE invoice_number LIKE 'SAY-INV-%'
         )`,
        `UPDATE purchase_requests SET sales_invoices_id = NULL
         WHERE sales_invoices_id IN (
           SELECT sales_invoices_id FROM sales_invoices WHERE invoice_number LIKE 'SAY-INV-%'
         )`,
      ]) {
        try { await client.query(sql); } catch { /* column may be missing on older schemas */ }
      }
      await client.query(
        `DELETE FROM sales_invoice_installments WHERE invoice_id IN (
           SELECT sales_invoices_id FROM sales_invoices WHERE invoice_number LIKE 'SAY-INV-%'
         )`,
      );
      await client.query(
        `DELETE FROM sales_invoice_items WHERE invoices_id IN (
           SELECT sales_invoices_id FROM sales_invoices WHERE invoice_number LIKE 'SAY-INV-%'
         )`,
      );
      await client.query(`DELETE FROM credit_history WHERE sales_id IN (
        SELECT sales_invoices_id FROM sales_invoices WHERE invoice_number LIKE 'SAY-INV-%'
      )`);
      await client.query(`DELETE FROM sales_invoices WHERE invoice_number LIKE 'SAY-INV-%'`);
      await client.query(
        `DELETE FROM field_visits
         WHERE visit_type = 'Sales'
           AND visit_remarks LIKE $1`,
        [`${TAG}%`],
      );
      await client.query(
        `UPDATE customer_activity
         SET outstanding_balance = 0, purchase_volume = 0, updated_at = NOW()
         WHERE customer_id IN (SELECT customer_id FROM customers WHERE customer_code LIKE 'SAY-C-%')`,
      );
    }

    const salesRole = (await client.query(`SELECT role_id FROM roles WHERE slug = 'sales_staff'`)).rows[0];
    let customersCreated = 0;
    let assignmentsCreated = 0;
    let farsCreated = 0;
    let visitsCreated = 0;
    let invoicesCreated = 0;
    let ciCreated = 0;
    let invoiceSeq = 1;

    const allCustomers = [];
    const existingRows = (await client.query(
      `SELECT c.*, COALESCE(cci.payment_due_day, 15)::int AS due_day
       FROM customers c
       LEFT JOIN customer_credit_info cci ON cci.customer_id = c.customer_id
       WHERE c.customer_code LIKE 'SAY-C-%'
       ORDER BY c.customer_id`,
    )).rows;
    for (const row of existingRows) {
      const pack = byBranch.get(row.branch_id);
      if (!pack) continue;
      const agent = pack.sales.find((s) => Number(s.id) === Number(row.assigned_sales_agent_id)) || pack.sales[0];
      const terr = pack.territories.find((t) => Number(t.territory_id) === Number(row.territory_id)) || pack.territories[0];
      const codeTail = Number(String(row.customer_code || '').split('-').pop());
      allCustomers.push({
        ...row,
        agent,
        branch: pack.branch,
        terr,
        created: new Date(row.created_at),
        status: row.status,
        dueDay: row.due_day,
        index: Number.isFinite(codeTail) ? codeTail : 0,
      });
    }

    for (const branch of branches) {
      const pack = byBranch.get(branch.id);
      for (let agentIndex = 0; agentIndex < pack.sales.length; agentIndex += 1) {
        const agent = pack.sales[agentIndex];
        const slice = pack.territories.filter((_, i) => i % pack.sales.length === agentIndex);
        const agentTerrs = slice.length ? slice : pack.territories.slice(0, 4);
        for (const terr of agentTerrs) {
          await client.query(
            `INSERT INTO territory_assignments (territory_id, user_id, role_id)
             VALUES ($1,$2,$3)
             ON CONFLICT (territory_id, user_id) DO NOTHING`,
            [terr.territory_id, agent.id, salesRole.role_id],
          );
        }

        if (existingRows.length) continue;

        const hire = agent.created_at ? new Date(agent.created_at) : START;
        for (let n = 0; n < 8; n += 1) {
          const terr = agentTerrs[n % agentTerrs.length];
          let created;
          if (n >= 6) {
            created = addDays(END, n === 7 ? -(1 + (agentIndex % 4)) : -(10 + agentIndex));
          } else {
            created = addDays(hire > START ? hire : START, 3 + n * 14 + agentIndex);
          }
          if (created < hire) created = hire;
          const when = created > END ? END : created;
          const first = FIRST[(n * 7 + agent.id) % FIRST.length];
          const last = LAST[(n * 11 + branch.id) % LAST.length];
          const status = CUSTOMER_STATUSES[n % CUSTOMER_STATUSES.length];
          const streetNo = 10 + ((n * 13 + agent.id) % 80);
          const barangay = terr.barangay_name || terr.territory_name;
          const city = terr.municipality_name || 'Davao City';
          const province = terr.province_name || 'Davao del Sur';
          const street = `${streetNo} ${terr.territory_name} Rd`;
          const address = `${street}, ${barangay}, ${city}, ${province}`;
          const phone = `09${String(17 + (agent.id % 9))}${String(2000000 + agent.id * 20 + n).slice(-7)}`;
          const code = `SAY-C-${branch.id}-${agent.id}-${String(n + 1).padStart(2, '0')}`;
          const customer = await insertRow(client, 'customers', customerCols, {
            customer_code: code,
            first_name: first,
            middle_name: LAST[(n + 3) % LAST.length].slice(0, 20),
            last_name: last,
            contact_phone: phone,
            address,
            address_street: street,
            address_barangay: barangay,
            address_city: city,
            address_province: province,
            address_region: /oriental|mati|lupon|manay|cateel/i.test(`${city} ${province}`)
              ? 'Region XI (Davao Region)'
              : /general santos|south cotabato/i.test(`${city} ${province}`)
                ? 'Region XII (SOCCSKSARGEN)'
                : 'Region XI (Davao Region)',
            address_zip: /general santos/i.test(city) ? '9500' : /mati/i.test(city) ? '8200' : '8000',
            status,
            customer_type: n % 5 === 0 ? 'Business' : 'Individual',
            branch_id: branch.id,
            territory_id: terr.territory_id,
            assigned_sales_agent_id: agent.id,
            account_manager_id: pack.manager.id,
            latitude: jitter(terr.latitude || 7.07, agent.id * 100 + n),
            longitude: jitter(terr.longitude || 125.6, agent.id * 100 + n + 9),
            contact_person_fname: first,
            contact_person_lname: last,
            contact_person_phone: phone,
            contact_person_relationship: 'Self',
            civil_status: ['Single', 'Married', 'Widowed', 'Separated'][n % 4],
            id_type: 'PhilSys ID',
            id_number: `SAY-${branch.id}${agent.id}${String(100000 + n).slice(-6)}`,
            id_verification_status: status === 'Active'
              ? (n % 3 === 0 ? 'Pending Review' : 'Verified')
              : status === 'Pending Identity Review' ? 'Pending Review' : 'Unverified',
            created_at: when.toISOString(),
            updated_at: when.toISOString(),
          });

          const limit = [60000, 80000, 100000, 120000, 150000][n % 5];
          await insertRow(client, 'customer_credit_info', creditCols, {
            customer_id: customer.customer_id,
            credit_limit: status === 'Active' ? limit : 0,
            monthly_income: 18000 + (n % 8) * 3500,
            employment_status: n % 2 === 0 ? 'Self-Employed' : 'Employed',
            credit_score: 540 + (n % 20) * 12,
            payment_due_day: (n % 28) + 1,
            approved_by: status === 'Active' ? pack.manager.id : null,
            approved_date: status === 'Active' ? ymd(when) : null,
          });
          await insertRow(client, 'customer_activity', activityCols, {
            customer_id: customer.customer_id,
            outstanding_balance: 0,
            purchase_volume: 0,
            last_sales_visit: null,
          });

          allCustomers.push({
            ...customer,
            agent,
            branch,
            terr,
            created: when,
            status,
            dueDay: (n % 28) + 1,
            index: n,
          });
          customersCreated += 1;
        }
      }
    }

    for (const branch of branches) {
      const pack = byBranch.get(branch.id);
      for (let cursor = new Date(START); cursor <= END; cursor = addDays(cursor, 1)) {
        const weekday = cursor.getUTCDay();
        if (weekday !== 2 && weekday !== 4) continue;
        const usedTerr = new Set();
        const weekIndex = Math.floor((cursor - START) / (7 * 86400000));
        for (let agentIndex = 0; agentIndex < pack.sales.length; agentIndex += 1) {
          const agent = pack.sales[agentIndex];
          if (agent.created_at && new Date(agent.created_at) > cursor) continue;
          let terr = null;
          for (let step = 0; step < pack.territories.length; step += 1) {
            const candidate = pack.territories[(weekIndex * pack.sales.length + agentIndex + (weekday === 4 ? 3 : 0) + step) % pack.territories.length];
            if (!usedTerr.has(candidate.territory_id)) {
              terr = candidate;
              break;
            }
          }
          if (!terr) continue;
          usedTerr.add(terr.territory_id);

          const ageDays = Math.round((END - cursor) / 86400000);
          let status = 'Done';
          if (ageDays <= 3) status = 'In Progress';
          else if (ageDays <= 10 && hash(agent.id + Number(ymd(cursor).replace(/-/g, ''))) % 7 === 0) status = 'Incomplete';
          const started = status !== 'Assigned';
          const completed = status === 'Done';
          const outcome = OUTCOMES[hash(agent.id + terr.territory_id + cursor.getUTCDate()) % OUTCOMES.length];
          let assignment;
          try {
            assignment = await insertRow(client, 'sales_area_assignments', assignCols, {
              branch_id: branch.id,
              sales_agent_id: agent.id,
              assigned_by: pack.manager.id,
              territory_id: terr.territory_id,
              area_name: terr.territory_name,
              coverage_notes: `${TAG} ${terr.coverage_area || terr.territory_name}`,
              work_date: ymd(cursor),
              end_date: ymd(cursor),
              status,
              latitude: terr.latitude,
              longitude: terr.longitude,
              radius_meters: Math.min(Math.max(Number(terr.radius_meters) || 1500, 100), 20000),
              started_at: started ? addDays(cursor, 0).toISOString() : null,
              completed_at: completed ? addDays(cursor, 0).toISOString() : null,
              created_at: cursor.toISOString(),
              updated_at: cursor.toISOString(),
            });
          } catch {
            continue;
          }
          assignmentsCreated += 1;

          const catalog = products.filter((_, i) => i % 6 === agentIndex % 6).slice(0, 4);
          for (const product of catalog) {
            await client.query(
              `INSERT INTO sales_area_assignment_products (assignment_id, product_id)
               VALUES ($1,$2) ON CONFLICT DO NOTHING`,
              [assignment.assignment_id, product.id],
            );
          }

          if (status === 'Assigned') continue;
          const prospects = allCustomers.filter((c) => c.agent.id === agent.id && c.created <= cursor);
          const linked = prospects[hash(assignment.assignment_id) % Math.max(prospects.length, 1)] || null;
          const reviewRoll = hash(assignment.assignment_id + 19) % 5;
          const reviewStatus = reviewRoll === 0 ? 'Needs Follow-up' : reviewRoll === 1 ? 'Submitted' : 'Reviewed';
          await insertRow(client, 'field_activity_reports', farCols, {
            visit_id: null,
            assignment_id: assignment.assignment_id,
            customer_id: linked?.customer_id || null,
            user_id: agent.id,
            activity_type: outcome,
            remarks: `${TAG} ${outcome} in ${terr.territory_name}.`,
            photo: null,
            sync_status: 'Synced',
            review_status: reviewStatus,
            reviewed_by: reviewStatus === 'Reviewed' ? pack.manager.id : null,
            reviewed_at: reviewStatus === 'Reviewed' ? cursor.toISOString() : null,
            created_at: cursor.toISOString(),
          });
          farsCreated += 1;

          if (linked && linked.status === 'Active' && hash(assignment.assignment_id) % 4 === 0) {
            await insertRow(client, 'field_visits', visitCols, {
              customer_id: linked.customer_id,
              user_id: agent.id,
              visit_type: 'Sales',
              scheduled_date: ymd(cursor),
              status: 'Completed',
              visit_outcome: outcome.slice(0, 40),
              visit_remarks: `${TAG} follow-up at ${terr.territory_name}`,
              visited_at: cursor.toISOString(),
              created_at: cursor.toISOString(),
              updated_at: cursor.toISOString(),
            });
            visitsCreated += 1;
            if (activityCols.has('last_sales_visit')) {
              await client.query(
                `UPDATE customer_activity SET last_sales_visit = $1::date, updated_at = NOW() WHERE customer_id = $2`,
                [ymd(cursor), linked.customer_id],
              );
            }
          }
        }
      }
    }

    await client.query(
      `UPDATE customer_credit_info cci
       SET credit_limit = GREATEST(COALESCE(cci.credit_limit, 0), 80000)
       FROM customers c
       WHERE c.customer_id = cci.customer_id
         AND c.customer_code LIKE 'SAY-C-%'
         AND c.status = 'Active'`,
    );

    const catalog = pickCatalog(products);
    async function writeInvoice(customer, { when, product, qty, arrangement }) {
      if (!product || !customer?.agent?.id) return false;
      const unit = money(Math.max(Number(product.unit_price) || 0, 8500));
      const originalTotal = money(unit * qty);
      const firstDue = arrangement === 'confirmed_spot'
        ? ymd(when)
        : ymd(addDays(when, customer.dueDay || 15));
      const pricing = calculateSalesPricing({
        total: originalTotal,
        arrangement: arrangement === 'confirmed_spot' ? 'spot_cash' : 'installment',
        invoiceDate: ymd(when),
        firstDueDate: firstDue,
      });
      if (pricing.error) return false;

      let status = 'Confirmed';
      if (arrangement === 'pending_review') status = 'Pending Review';
      if (arrangement === 'cancelled') status = 'Cancelled';

      if (status === 'Confirmed') {
        await takeStock(client, {
          branchId: customer.branch.id,
          productId: product.id,
          qty,
          reorderLevel: product.reorder_point,
        });
      }

      const openInstallments = (pricing.schedule || []).filter((row) => {
        if (!row.dueDate) return true;
        return daysBetween(row.dueDate, todayStr) <= MAX_OVERDUE_DAYS;
      });
      const remainingDue = arrangement === 'confirmed_spot' || status !== 'Confirmed'
        ? 0
        : money(openInstallments.reduce((sum, row) => sum + Number(row.amount || 0), 0));
      const nextDue = status === 'Pending Review'
        ? ymd(addDays(new Date(`${todayStr}T01:00:00Z`), 14))
        : (arrangement === 'confirmed_spot'
          ? firstDue
          : (openInstallments[0]?.dueDate || firstDue));

      const invoiceNumber = `SAY-INV-${String(invoiceSeq).padStart(6, '0')}`;
      invoiceSeq += 1;
      const invoice = await insertRow(client, 'sales_invoices', invoiceCols, {
        invoice_number: invoiceNumber,
        customer_id: customer.customer_id,
        sales_agent_id: customer.agent.id,
        branch_id: customer.branch.id,
        invoices_date: ymd(when),
        due_date: nextDue,
        total_amount: pricing.finalObligation,
        status,
        payment_method_id: cashMethod.payment_method_id,
        pay_type: arrangement === 'confirmed_spot' ? 'full' : 'installment',
        notes: `${TAG} ${arrangement.replace(/_/g, ' ')}`,
        term_months: pricing.termMonths,
        monthly_amount: pricing.monthlyAmount,
        first_due_date: firstDue,
        payment_arrangement: arrangement === 'confirmed_spot' ? 'spot_cash' : 'installment',
        original_total_amount: originalTotal,
        discount_rate: pricing.discountRate || 0,
        discount_amount: pricing.discountAmount || 0,
        final_obligation: pricing.finalObligation,
        spot_cash_settlement: arrangement === 'confirmed_spot' && status === 'Confirmed' ? 'collected' : null,
        created_at: when.toISOString(),
        updated_at: when.toISOString(),
      });
      await client.query(
        `INSERT INTO sales_invoice_items (invoices_id, product_id, quantity, unit_price, line_total)
         VALUES ($1,$2,$3,$4,$5)`,
        [invoice.sales_invoices_id, product.id, qty, unit, originalTotal],
      );
      if (status === 'Confirmed' && pricing.schedule?.length) {
        try {
          for (const installment of pricing.schedule) {
            const tooOld = installment.dueDate
              ? daysBetween(installment.dueDate, todayStr) > MAX_OVERDUE_DAYS
              : false;
            await client.query(
              `INSERT INTO sales_invoice_installments
                 (invoice_id, installment_number, due_date, scheduled_amount, paid_amount, status)
               VALUES ($1,$2,$3::date,$4,$5,$6)`,
              [
                invoice.sales_invoices_id,
                installment.installmentNumber,
                installment.dueDate,
                installment.amount,
                tooOld ? installment.amount : 0,
                tooOld ? 'Paid' : 'Open',
              ],
            );
          }
        } catch {
          /* older schemas omit installments */
        }
      }
      if (status === 'Confirmed') {
        const collected = money(Number(pricing.finalObligation) - remainingDue);
        if (collected > 0) {
          await client.query(
            `INSERT INTO credit_history (
               customer_id, sales_id, collection_id, previous_balance, payment_amount,
               remaining_balance, payment_status, transaction_date
             ) VALUES ($1,$2,NULL,$3::numeric,$4::numeric,$5::numeric,$6,$7::date)`,
            [
              customer.customer_id,
              invoice.sales_invoices_id,
              pricing.finalObligation,
              collected,
              remainingDue,
              remainingDue > 0 ? 'Partial' : 'Paid',
              ymd(when),
            ],
          );
        }
        await chargeCustomerForSale(client, {
          customerId: customer.customer_id,
          amount: remainingDue,
          purchaseAmount: pricing.finalObligation,
        });
        await insertStockMovement(client, {
          performedBy: customer.agent.id,
          productId: product.id,
          branchId: customer.branch.id,
          quantity: -qty,
          type: 'Sale Deduction',
          movementRef: `SAY-MOV-${invoiceNumber}`,
          movementDate: ymd(when),
        });
      }
      invoicesCreated += 1;
      return true;
    }

    for (const customer of allCustomers) {
      if (customer.status !== 'Active') continue;
      const shapes = 3 + (customer.index % 2);
      for (let s = 0; s < shapes; s += 1) {
        const when = addDays(customer.created, 12 + s * 28);
        if (when > END) continue;
        const product = catalog[(customer.customer_id + s * 3) % catalog.length];
        const qty = 1 + ((customer.index + s) % 2);
        const arrangement = s < 3
          ? 'confirmed_installment'
          : INV_SHAPES[(customer.index + s) % INV_SHAPES.length];
        await writeInvoice(customer, { when, product, qty, arrangement });
      }
    }

    const todayBurst = new Map();
    for (const customer of allCustomers) {
      if (customer.status !== 'Active') continue;
      const key = customer.agent.id;
      const n = todayBurst.get(key) || 0;
      if (n >= 2) continue;
      const product = catalog[(customer.customer_id + 17) % catalog.length];
      const wrote = await writeInvoice(customer, {
        when: END,
        product,
        qty: 2,
        arrangement: 'confirmed_installment',
      });
      if (wrote) todayBurst.set(key, n + 1);
    }

    const monthStart = new Date(`${todayStr.slice(0, 8)}01T01:00:00Z`);
    const mtdByAgentDay = new Set();
    for (const customer of allCustomers) {
      if (customer.status !== 'Active') continue;
      if (customer.created > END) continue;
      for (let cursor = new Date(monthStart); cursor <= END; cursor = addDays(cursor, 1)) {
        const weekday = cursor.getUTCDay();
        if (weekday !== 2 && weekday !== 4) continue;
        if (customer.created > cursor) continue;
        const dayKey = `${customer.agent.id}|${ymd(cursor)}`;
        if (mtdByAgentDay.has(dayKey)) continue;
        if (ymd(cursor) === todayStr && (todayBurst.get(customer.agent.id) || 0) > 0) {
          mtdByAgentDay.add(dayKey);
          continue;
        }
        const product = catalog[(customer.customer_id + cursor.getUTCDate()) % catalog.length];
        const wrote = await writeInvoice(customer, {
          when: cursor,
          product,
          qty: 1,
          arrangement: 'confirmed_installment',
        });
        if (wrote) mtdByAgentDay.add(dayKey);
      }
    }

    for (const customer of allCustomers) {
      if (customer.status !== 'Active' && customer.status !== 'Pending Identity Review') continue;
      const pack = byBranch.get(customer.branch.id);
      const ciStatus = CI_STATUSES[customer.index % CI_STATUSES.length];
      const when = addDays(customer.created, 9);
      if (when > END) continue;
      try {
      await insertRow(client, 'credit_investigations', ciCols, {
        customer_id: customer.customer_id,
        branch_id: customer.branch.id,
        submitted_by: customer.agent.id,
        approved_by: ciStatus === 'Pending' || ciStatus === 'Revision Requested' ? null : pack.manager.id,
        status: ciStatus,
        purpose: `${TAG} credit review`,
        request_reason: 'New account credit limit',
        requested_credit_limit: 80000 + (customer.index % 5) * 15000,
        requested_payment_due_day: customer.dueDay,
        request_remarks: `${TAG} submitted by assigned sales agent`,
        form_remarks: `${TAG} household interview`,
        monthly_income: 28000 + customer.index * 2500,
        delinquency_status: ciStatus === 'Rejected' ? 'Review' : 'Clear',
        risk_level: ciStatus === 'Rejected' ? 'High' : ciStatus === 'Revision Requested' ? 'Medium' : 'Low',
        risk_score: ciStatus === 'Rejected' ? 78 : ciStatus === 'Pending' ? 42 : 18,
        leaflet_classification: ciStatus === 'Rejected' ? 'Review' : 'Clear',
        approved_credit_limit: ciStatus === 'Approved' ? 80000 + (customer.index % 5) * 15000 : null,
        decided_at: ciStatus === 'Pending' || ciStatus === 'Revision Requested' ? null : addDays(when, 3).toISOString(),
        decision_remarks: ciStatus === 'Approved' ? `${TAG} approved by branch manager`
          : ciStatus === 'Rejected' ? `${TAG} income documents incomplete`
            : ciStatus === 'Revision Requested' ? `${TAG} attach barangay clearance`
              : null,
        credit_consent_acknowledged_at: when.toISOString(),
        credit_consent_version: '1.0',
        created_at: when.toISOString(),
        updated_at: when.toISOString(),
      });
      ciCreated += 1;
      } catch {
        /* customer already has a credit investigation */
      }
    }

    await client.query('COMMIT');
    console.log(JSON.stringify({
      branches: branches.map((b) => b.name),
      customers: customersCreated,
      reusedCustomers: existingRows.length,
      assignments: assignmentsCreated,
      fieldReports: farsCreated,
      salesVisits: visitsCreated,
      invoices: invoicesCreated,
      todayInvoices: [...todayBurst.values()].reduce((sum, n) => sum + n, 0),
      monthToDateInvoices: mtdByAgentDay.size,
      creditReviews: ciCreated,
      from: ymd(START),
      to: ymd(END),
    }, null, 2));
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* no open transaction */ }
    console.error(err.message);
    if (err.detail) console.error(err.detail);
    if (err.hint) console.error(err.hint);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
