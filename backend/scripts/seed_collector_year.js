/**
 * One year of collector work on the customers already in the database.
 * Aligns each customer to the collector who owns their territory so they
 * appear on /collector/accounts (permanent book) and seeds today's route.
 *
 *   node backend/scripts/seed_collector_year.js
 *   COLLECTOR_YEAR_REPLACE=1 node backend/scripts/seed_collector_year.js
 *   SETTLE_ONLY=1 node backend/scripts/seed_collector_year.js
 *
 * SETTLE_ONLY keeps collector balances. It only pulls unpaid due dates
 * into a live 15–60 day overdue window and refreshes SAW.
 *
 * Does not wipe warehouse WHY- or sales SAY- invoices. Payments and visits
 * are tagged CAY. Dates run 10 Dec 2025 – Manila today.
 */
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import pg from 'pg';
import { ensureSawResultsFreshForManilaDate } from '../lib/sawRefresh.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const START = new Date('2025-12-10T01:00:00Z');
const REPLACE = process.env.COLLECTOR_YEAR_REPLACE === '1';
const SETTLE_ONLY = process.env.SETTLE_ONLY === '1';
const MAX_OVERDUE_DAYS = 60;
const TAG = 'CAY year:';
const OUTCOMES = [
  'Collected',
  'Partial',
  'Promise to Pay',
  'No Payment',
  'Customer Unavailable',
  'Rescheduled',
  'Early Settlement',
  'Other',
];
const FAR_TYPES = {
  'Promise to Pay': 'Promise to Pay',
  'Customer Unavailable': 'Customer Not Available',
  'Rescheduled': 'Follow-up',
  Partial: 'Follow-up',
  'No Payment': 'Follow-up',
  Other: 'Follow-up',
  'Early Settlement': 'Follow-up',
};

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

async function cols(client, table) {
  const result = await client.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1`,
    [table],
  );
  return new Set(result.rows.map((row) => row.column_name));
}

async function settleAgedInvoices(client, asOf) {
  const before = await client.query(
    `SELECT
       COUNT(*)::int AS old_invoices,
       COALESCE(MAX(($1::date - si.due_date::date)), 0)::int AS max_days
     FROM sales_invoices si
     WHERE si.status IN ('Confirmed', 'Pending Review')
       AND si.due_date IS NOT NULL
       AND si.due_date::date < ($1::date - $2::int)`,
    [asOf, MAX_OVERDUE_DAYS],
  );

  const pending = await client.query(
    `UPDATE sales_invoices
     SET due_date = ($1::date + 14)
     WHERE status = 'Pending Review'
       AND due_date IS NOT NULL
       AND due_date::date < $1::date
     RETURNING sales_invoices_id`,
    [asOf],
  );

  let installmentsClamped = 0;
  try {
    const inst = await client.query(
      `UPDATE sales_invoice_installments
       SET due_date = $1::date - ((15 + (ABS(installment_id) % 45))::int)
       WHERE status IS DISTINCT FROM 'Paid'
         AND COALESCE(paid_amount, 0) < COALESCE(scheduled_amount, 0)
         AND due_date IS NOT NULL
         AND due_date::date < ($1::date - $2::int)
       RETURNING installment_id`,
      [asOf, MAX_OVERDUE_DAYS],
    );
    installmentsClamped = inst.rowCount;
  } catch {
    /* older schemas omit installments */
  }

  const clamped = await client.query(
    `UPDATE sales_invoices si
     SET due_date = $1::date - ((15 + (ABS(si.sales_invoices_id) % 45))::int)
     WHERE si.status IN ('Confirmed', 'Pending Review')
       AND si.due_date IS NOT NULL
       AND si.due_date::date < ($1::date - $2::int)
       AND (
         EXISTS (
           SELECT 1 FROM customer_activity ca
           WHERE ca.customer_id = si.customer_id
             AND COALESCE(ca.outstanding_balance, 0) > 0
         )
         OR COALESCE((
           SELECT SUM(ch.payment_amount) FROM credit_history ch WHERE ch.sales_id = si.sales_invoices_id
         ), 0) < COALESCE(NULLIF(si.final_obligation, 0), si.total_amount, 0)
       )
     RETURNING si.sales_invoices_id`,
    [asOf, MAX_OVERDUE_DAYS],
  );

  const leftoverOld = await client.query(
    `UPDATE sales_invoices
     SET due_date = $1::date - ((15 + (ABS(sales_invoices_id) % 45))::int)
     WHERE status IN ('Confirmed', 'Pending Review')
       AND due_date IS NOT NULL
       AND due_date::date < ($1::date - $2::int)
     RETURNING sales_invoices_id`,
    [asOf, MAX_OVERDUE_DAYS],
  );

  const aging = await client.query(
    `SELECT
       COALESCE(MAX(($1::date - si.due_date::date)), 0)::int AS max_days,
       COALESCE(MIN(($1::date - si.due_date::date)) FILTER (WHERE si.due_date::date < $1::date), 0)::int AS min_overdue_days
     FROM sales_invoices si
     JOIN customer_activity ca ON ca.customer_id = si.customer_id
     WHERE si.status IN ('Confirmed', 'Pending Review')
       AND si.due_date IS NOT NULL
       AND COALESCE(ca.outstanding_balance, 0) > 0`,
    [asOf],
  );

  return {
    clampVersion: 'due-window-v2',
    oldInvoicesBefore: Number(before.rows[0]?.old_invoices) || 0,
    maxDaysOverdueBefore: Number(before.rows[0]?.max_days) || 0,
    pendingReviewShifted: pending.rowCount,
    dueDatesClamped: clamped.rowCount + leftoverOld.rowCount,
    installmentsClamped,
    maxDaysOverdueAfter: Number(aging.rows[0]?.max_days) || 0,
    minDaysOverdueAfter: Number(aging.rows[0]?.min_overdue_days) || 0,
  };
}

async function insertRow(client, table, columns, values) {
  const keys = Object.keys(values).filter((key) => columns.has(key) && values[key] !== undefined);
  const params = keys.map((key) => values[key]);
  const placeholders = keys.map((_, i) => `$${i + 1}`);
  const result = await client.query(
    `INSERT INTO ${table} (${keys.join(',')}) VALUES (${placeholders.join(',')}) RETURNING *`,
    params,
  );
  return result.rows[0];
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
    if (SETTLE_ONLY) {
      await client.query('BEGIN');
      const result = await settleAgedInvoices(client, manilaToday());
      await client.query('COMMIT');
      let saw = { refreshed: false };
      try {
        saw = await ensureSawResultsFreshForManilaDate(pool, { force: true });
      } catch (err) {
        console.error('SAW refresh after settle failed:', err.message);
      }
      const sawAging = await pool.query(
        `SELECT COALESCE(MAX(days_overdue), 0)::int AS max_days,
                COUNT(*)::int AS rows
         FROM saw_results`,
      );
      console.log(JSON.stringify({
        ...result,
        maxOverdueDays: MAX_OVERDUE_DAYS,
        today: manilaToday(),
        saw,
        sawMaxDaysAfter: Number(sawAging.rows[0]?.max_days) || 0,
        sawRows: Number(sawAging.rows[0]?.rows) || 0,
      }, null, 2));
      return;
    }

    const existing = await client.query(
      `SELECT COUNT(*)::int AS n FROM collection_payment WHERE receipt_number LIKE 'CAY-%'`,
    );
    if (existing.rows[0].n > 0 && !REPLACE) {
      throw new Error(`Collector year already seeded (${existing.rows[0].n} CAY receipts). Set COLLECTOR_YEAR_REPLACE=1 to rebuild it.`);
    }

    const [visitCols, farCols, payCols, unavailCols, coverCols] = await Promise.all([
      cols(client, 'field_visits'),
      cols(client, 'field_activity_reports'),
      cols(client, 'collection_payment'),
      cols(client, 'collector_unavailability'),
      cols(client, 'collector_book_coverage'),
    ]);

    const today = manilaToday();
    const end = new Date(`${today}T01:00:00Z`);
    const branches = (await client.query(
      `SELECT id, name FROM branches WHERE status = 'Active' ORDER BY id`,
    )).rows;
    const collectors = (await client.query(
      `SELECT u.id, u.branch_id, u.created_at, u.first_name, u.last_name
       FROM users u JOIN roles r ON r.role_id = u.role_id
       WHERE r.slug = 'collector' AND u.status = 'Active'
       ORDER BY u.branch_id, u.id`,
    )).rows;
    const managers = (await client.query(
      `SELECT u.id, u.branch_id FROM users u JOIN roles r ON r.role_id = u.role_id
       WHERE r.slug = 'branch_manager' AND u.status = 'Active'`,
    )).rows;
    const payMethods = (await client.query(
      `SELECT payment_method_id, method_name FROM payment_methods
       WHERE COALESCE(status, 'Active') = 'Active' ORDER BY payment_method_id`,
    )).rows;
    const cashMethod = payMethods.find((m) => /cash/i.test(m.method_name)) || payMethods[0];
    if (!cashMethod) throw new Error('No payment method found.');
    if (!collectors.length) throw new Error('No active collectors.');

    const byBranch = new Map();
    for (const branch of branches) {
      const mine = collectors.filter((c) => Number(c.branch_id) === Number(branch.id));
      const manager = managers.find((m) => Number(m.branch_id) === Number(branch.id));
      if (!mine.length) throw new Error(`${branch.name} has no active collectors.`);
      if (!manager) throw new Error(`${branch.name} has no branch manager.`);
      byBranch.set(branch.id, { branch, collectors: mine, manager });
    }

    await client.query('BEGIN');

    if (REPLACE) {
      await client.query(`DELETE FROM digital_receipts WHERE receipt_number LIKE 'CAY%'`);
      await client.query(`DELETE FROM credit_history WHERE collection_id IN (
        SELECT collectionpayment_id FROM collection_payment WHERE receipt_number LIKE 'CAY-%'
      )`);
      await client.query(`DELETE FROM collection_payment WHERE receipt_number LIKE 'CAY-%'`);
      await client.query(`DELETE FROM field_activity_reports WHERE remarks LIKE $1`, [`${TAG}%`]);
      await client.query(`DELETE FROM field_visits WHERE visit_remarks LIKE $1`, [`${TAG}%`]);
      await client.query(`DELETE FROM collector_book_coverage WHERE notes LIKE $1`, [`${TAG}%`]);
      await client.query(`DELETE FROM collector_unavailability WHERE reason LIKE $1`, [`${TAG}%`]);

      // Recompute pre-CAY outstanding balances from confirmed credit invoices minus non-CAY payments
      // (clamped to credit_limit when set) so re-runs never start from balances drained to 0.
      await client.query(`
        WITH ledger AS (
          SELECT
            c.customer_id,
            COALESCE(inv.credit_total, 0)::numeric AS credit_total,
            COALESCE(pay.paid_total, 0)::numeric AS paid_total,
            COALESCE(cci.credit_limit, 0)::numeric AS credit_limit
          FROM customers c
          LEFT JOIN (
            SELECT customer_id, SUM(total_amount) AS credit_total
            FROM sales_invoices
            WHERE status = 'Confirmed' AND COALESCE(pay_type, '') <> 'full'
            GROUP BY customer_id
          ) inv ON inv.customer_id = c.customer_id
          LEFT JOIN (
            SELECT customer_id, SUM(amount) AS paid_total
            FROM collection_payment
            WHERE status = 'Completed' AND COALESCE(receipt_number, '') NOT LIKE 'CAY-%'
            GROUP BY customer_id
          ) pay ON pay.customer_id = c.customer_id
          LEFT JOIN customer_credit_info cci ON cci.customer_id = c.customer_id
        ),
        computed AS (
          SELECT
            customer_id,
            CASE
              WHEN credit_limit > 0 THEN LEAST(credit_limit, GREATEST(0, credit_total - paid_total))
              ELSE GREATEST(0, credit_total - paid_total)
            END AS restored_balance
          FROM ledger
          WHERE credit_total > 0
        )
        INSERT INTO customer_activity (customer_id, outstanding_balance, purchase_volume)
        SELECT customer_id, restored_balance, 0 FROM computed
        ON CONFLICT (customer_id) DO UPDATE SET
          outstanding_balance = EXCLUDED.outstanding_balance,
          updated_at = NOW()
      `);
    }

    const aligned = await client.query(`
      UPDATE customers c
      SET account_manager_id = picked.collector_id, updated_at = NOW()
      FROM (
        SELECT DISTINCT ON (t.territory_id)
          t.territory_id, u.id AS collector_id
        FROM territories t
        JOIN territory_assignments ta ON ta.territory_id = t.territory_id
        JOIN users u ON u.id = ta.user_id
        JOIN roles r ON r.role_id = u.role_id
        WHERE r.slug = 'collector' AND u.status = 'Active'
        ORDER BY t.territory_id, u.id
      ) picked
      WHERE c.territory_id = picked.territory_id
        AND (c.account_manager_id IS DISTINCT FROM picked.collector_id)
      RETURNING c.customer_id
    `);

    const leftover = (await client.query(`
      SELECT c.customer_id, c.branch_id, c.territory_id
      FROM customers c
      WHERE c.account_manager_id IS NULL
         OR c.account_manager_id NOT IN (
           SELECT id FROM users u JOIN roles r ON r.role_id = u.role_id WHERE r.slug = 'collector'
         )
      ORDER BY c.customer_id
    `)).rows;
    for (const row of leftover) {
      const pack = byBranch.get(row.branch_id);
      if (!pack?.collectors?.length) continue;
      let collector = null;
      if (row.territory_id != null) {
        const zonePick = await client.query(
          `SELECT u.id
           FROM territory_assignments ta
           JOIN users u ON u.id = ta.user_id
           JOIN roles r ON r.role_id = u.role_id
           WHERE ta.territory_id = $1
             AND r.slug = 'collector'
             AND u.status = 'Active'
             AND u.branch_id = $2
           ORDER BY u.id
           LIMIT 1`,
          [row.territory_id, row.branch_id],
        );
        collector = zonePick.rows[0] || null;
      }
      if (!collector) {
        // No authorized zone collector — leave unassigned rather than scatter to a distant book.
        continue;
      }
      await client.query(
        `UPDATE customers SET account_manager_id = $1, updated_at = NOW() WHERE customer_id = $2`,
        [collector.id, row.customer_id],
      );
    }

    const book = (await client.query(`
      SELECT c.customer_id, c.branch_id, c.account_manager_id, c.status, c.territory_id, c.created_at,
             COALESCE(ca.outstanding_balance, 0)::numeric AS outstanding
      FROM customers c
      LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
      WHERE c.account_manager_id IS NOT NULL
      ORDER BY c.customer_id
    `)).rows.map((row) => {
      const initial = money(Math.max(Number(row.outstanding) || 0, 0));
      // Keep a live collectible floor (>= 35% of balance or ₱500, capped at 50% of initial)
      // so historical CAY payments never drain active customers to ₱0.00 before Today's Route.
      const collectibleFloor = initial > 0 ? money(Math.min(initial * 0.5, Math.max(500, initial * 0.35))) : 0;
      const totalRoom = money(Math.max(0, initial - collectibleFloor));
      // Reserve 40% of the collectible room for the last 30 days so Collection History's
      // default 30-day window has real completed payments for every collector.
      const historicalFloor = money(collectibleFloor + totalRoom * 0.4);
      return {
        ...row,
        outstanding: initial,
        collectibleFloor,
        historicalFloor,
      };
    });

    // Ensure collectors staffed on zones have book customers — never move a customer
    // outside the recipient's authorized territories (prevents Buhangin↔Tibungco scatter).
    const zoneStaff = (await client.query(`
      SELECT ta.user_id AS collector_id, ta.territory_id
      FROM territory_assignments ta
      JOIN users u ON u.id = ta.user_id
      JOIN roles r ON r.role_id = u.role_id
      WHERE r.slug = 'collector' AND u.status = 'Active'
    `)).rows;
    const zonesByCollector = new Map();
    for (const row of zoneStaff) {
      const cid = Number(row.collector_id);
      if (!zonesByCollector.has(cid)) zonesByCollector.set(cid, new Set());
      zonesByCollector.get(cid).add(Number(row.territory_id));
    }

    for (const branch of branches) {
      const pack = byBranch.get(branch.id);
      if (!pack) continue;
      const activeByCollector = new Map(pack.collectors.map((col) => [Number(col.id), []]));
      for (const row of book) {
        if (Number(row.branch_id) !== Number(branch.id) || row.status !== 'Active') continue;
        const list = activeByCollector.get(Number(row.account_manager_id));
        if (list) list.push(row);
      }
      const emptyCollectors = pack.collectors.filter((col) => (activeByCollector.get(Number(col.id)) || []).length === 0);
      for (const recipient of emptyCollectors) {
        const recipientId = Number(recipient.id);
        const recipientZones = zonesByCollector.get(recipientId) || new Set();
        if (!recipientZones.size) continue;
        const recipientList = activeByCollector.get(recipientId);
        for (let take = 0; take < 3; take += 1) {
          const donors = pack.collectors
            .filter((col) => Number(col.id) !== recipientId)
            .filter((col) => (activeByCollector.get(Number(col.id)) || []).length > 2)
            .sort((a, b) => (activeByCollector.get(Number(b.id)).length) - (activeByCollector.get(Number(a.id)).length));
          if (!donors.length) break;

          let moved = null;
          for (const donor of donors) {
            const donorList = activeByCollector.get(Number(donor.id));
            const pickIdx = donorList.findIndex((c) => (
              Number(c.outstanding) > 0
              && c.territory_id != null
              && recipientZones.has(Number(c.territory_id))
            ));
            if (pickIdx < 0) continue;
            [moved] = donorList.splice(pickIdx, 1);
            break;
          }
          if (!moved) break;

          moved.account_manager_id = recipientId;
          recipientList.push(moved);
          await client.query(
            `UPDATE customers SET account_manager_id = $1, updated_at = NOW() WHERE customer_id = $2`,
            [recipientId, moved.customer_id],
          );
        }
      }
    }

    const recentCutoff = addDays(end, -30);

    const invoicesByCustomer = new Map();
    const invoices = (await client.query(`
      SELECT sales_invoices_id, customer_id, total_amount, status, invoices_date
      FROM sales_invoices
      WHERE status = 'Confirmed' AND COALESCE(pay_type, '') <> 'full'
      ORDER BY invoices_date, sales_invoices_id
    `)).rows;
    for (const inv of invoices) {
      const list = invoicesByCustomer.get(inv.customer_id) || [];
      list.push(inv);
      invoicesByCustomer.set(inv.customer_id, list);
    }

    let visits = 0;
    let fars = 0;
    let payments = 0;
    let unavail = 0;
    let covers = 0;
    let paySeq = 1;
    const visitKeys = new Set();

    async function addVisit(customer, collector, when, outcome, status = 'Completed') {
      const key = `${customer.customer_id}|${ymd(when)}`;
      if (visitKeys.has(key)) return null;
      visitKeys.add(key);
      await client.query('SAVEPOINT sp_visit');
      try {
        const visit = await insertRow(client, 'field_visits', visitCols, {
          customer_id: customer.customer_id,
          user_id: collector.id,
          visit_type: 'Collection',
          scheduled_date: ymd(when),
          status,
          visit_outcome: status === 'Completed' ? outcome : null,
          visit_remarks: `${TAG} ${outcome || 'scheduled'}`,
          visited_at: status === 'Completed' ? when.toISOString() : null,
          created_at: when.toISOString(),
          updated_at: when.toISOString(),
        });
        await client.query('RELEASE SAVEPOINT sp_visit');
        visits += 1;
        return visit;
      } catch {
        await client.query('ROLLBACK TO SAVEPOINT sp_visit');
        await client.query('RELEASE SAVEPOINT sp_visit');
        return null;
      }
    }

    async function closeStop(pack, customer, collector, when, visit, outcome) {
      const farType = FAR_TYPES[outcome];
      if (farType) {
        const needsFollow = hash(visit.visit_id) % 4 === 0;
        await insertRow(client, 'field_activity_reports', farCols, {
          visit_id: visit.visit_id,
          customer_id: customer.customer_id,
          user_id: collector.id,
          activity_type: farType,
          remarks: `${TAG} ${outcome} at stop.`,
          sync_status: 'Synced',
          review_status: needsFollow ? 'Needs Follow-up' : 'Reviewed',
          reviewed_by: needsFollow ? null : pack.manager.id,
          reviewed_at: needsFollow ? null : when.toISOString(),
          follow_up_reason: outcome === 'Promise to Pay' ? 'ptp' : (outcome === 'No Payment' || outcome === 'Customer Unavailable' ? 'retry' : null),
          promise_date: outcome === 'Promise to Pay' ? ymd(addDays(when, 7)) : null,
          promised_amount: outcome === 'Promise to Pay' ? money(Math.max(250, Number(customer.outstanding) * 0.4)) : null,
          next_visit_date: outcome === 'Rescheduled' || outcome === 'Customer Unavailable' ? ymd(addDays(when, 3)) : null,
          follow_up_status: needsFollow ? 'open' : 'open',
          created_at: when.toISOString(),
        });
        fars += 1;
      }

      if (outcome !== 'Collected' && outcome !== 'Partial' && outcome !== 'Early Settlement') return;

      const outstanding = money(Math.max(Number(customer.outstanding) || 0, 0));
      const floor = when < recentCutoff
        ? money(Math.max(Number(customer.historicalFloor) || 0, 0))
        : money(Math.max(Number(customer.collectibleFloor) || 0, 0));
      const room = money(outstanding - floor);
      if (room < 250) return;

      const monthly = money(Math.max(800, outstanding * 0.14));
      const rawAmount = outcome === 'Partial'
        ? money(Math.max(250, monthly * 0.45))
        : outcome === 'Early Settlement'
          ? money(monthly * 2.5)
          : monthly;
      const amount = money(Math.min(room, rawAmount));
      if (amount <= 0) return;
      const receipt = `CAY-${String(paySeq).padStart(6, '0')}`;
      const shortReceipt = `CAY${String(paySeq).padStart(5, '0')}`;
      paySeq += 1;
      const pay = await insertRow(client, 'collection_payment', payCols, {
        receipt_number: receipt,
        customer_id: customer.customer_id,
        collector_id: collector.id,
        branch_id: pack.branch.id,
        amount,
        payment_date: ymd(when),
        payment_time: '10:00:00',
        payment_method_id: cashMethod.payment_method_id,
        status: 'Completed',
        notes: `${TAG} ${outcome}`,
        created_at: when.toISOString(),
        updated_at: when.toISOString(),
      });
      payments += 1;
      await client.query(
        `INSERT INTO digital_receipts (collection_id, receipt_number, receipt_date, generated_by)
         VALUES ($1,$2,($3::date + TIME '10:00:00')::timestamp,$4)
         ON CONFLICT (receipt_number) DO NOTHING`,
        [pay.collectionpayment_id, shortReceipt, ymd(when), collector.id],
      );
      const remaining = money(Math.max(0, outstanding - amount));
      const inv = (invoicesByCustomer.get(customer.customer_id) || [])[0];
      await client.query(
        `INSERT INTO credit_history (
           customer_id, sales_id, collection_id, previous_balance, payment_amount,
           remaining_balance, payment_status, transaction_date
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date)`,
        [
          customer.customer_id,
          inv?.sales_invoices_id || null,
          pay.collectionpayment_id,
          outstanding,
          amount,
          remaining,
          remaining <= 0 ? 'Paid' : 'Partial',
          ymd(when),
        ],
      );
      await client.query(
        `INSERT INTO customer_activity (customer_id, outstanding_balance, purchase_volume, last_collection_date)
         VALUES ($3, GREATEST(0, $4::numeric - $1::numeric), 0, $2::date)
         ON CONFLICT (customer_id) DO UPDATE SET
           outstanding_balance = GREATEST(0, customer_activity.outstanding_balance - $1::numeric),
           last_collection_date = EXCLUDED.last_collection_date,
           updated_at = NOW()`,
        [amount, ymd(when), customer.customer_id, outstanding],
      );
      customer.outstanding = remaining;
    }

    async function addLeave(pack, collector, start, endDate, status, source, reason, reviewNotes, createdAt) {
      await client.query('SAVEPOINT sp_leave');
      try {
        const row = await insertRow(client, 'collector_unavailability', unavailCols, {
          branch_id: pack.branch.id,
          collector_id: collector.id,
          start_date: ymd(start),
          end_date: ymd(endDate),
          status,
          source,
          reason: `${TAG} ${reason}`,
          created_by: collector.id,
          reviewed_by: status === 'Requested' ? null : pack.manager.id,
          reviewed_at: status === 'Requested' ? null : createdAt.toISOString(),
          review_notes: reviewNotes ? `${TAG} ${reviewNotes}` : null,
          created_at: createdAt.toISOString(),
          updated_at: createdAt.toISOString(),
        });
        unavail += 1;
        if (status === 'Confirmed' && pack.collectors.length > 1) {
          const cover = pack.collectors.find((c) => c.id !== collector.id);
          await insertRow(client, 'collector_book_coverage', coverCols, {
            branch_id: pack.branch.id,
            primary_collector_id: collector.id,
            covering_collector_id: cover.id,
            start_date: ymd(start),
            end_date: ymd(endDate),
            status: 'Active',
            notes: `${TAG} cover while ${collector.first_name} is out`,
            unavailability_id: row.unavailability_id,
            created_by: pack.manager.id,
            created_at: createdAt.toISOString(),
            updated_at: createdAt.toISOString(),
          });
          covers += 1;
        }
        await client.query('RELEASE SAVEPOINT sp_leave');
      } catch {
        await client.query('ROLLBACK TO SAVEPOINT sp_leave');
        await client.query('RELEASE SAVEPOINT sp_leave');
        /* skip overlapping or rejected-status-not-migrated rows */
      }
    }

    const minHistoryStart = addDays(end, -45);
    for (const branch of branches) {
      const pack = byBranch.get(branch.id);
      for (const collector of pack.collectors) {
        const hire = collector.created_at ? new Date(collector.created_at) : START;
        const loopStart = hire > START && hire < minHistoryStart ? hire : START;
        const myBook = book.filter((c) => Number(c.account_manager_id) === Number(collector.id));
        const activeBook = myBook.filter((c) => c.status === 'Active');

        for (let cursor = new Date(loopStart); cursor < end; cursor = addDays(cursor, 1)) {
          const weekday = cursor.getUTCDay();
          if (weekday !== 1 && weekday !== 3 && weekday !== 5) continue;
          const slice = activeBook.filter((_, i) => (i + cursor.getUTCDate()) % 3 === 0).slice(0, 6);
          for (const customer of slice) {
            const custCreated = customer.created_at ? new Date(customer.created_at) : START;
            const custStart = custCreated > START && custCreated < minHistoryStart ? custCreated : START;
            if (custStart > cursor) continue;
            const outcome = OUTCOMES[hash(customer.customer_id + Number(ymd(cursor).replace(/-/g, ''))) % OUTCOMES.length];
            const visit = await addVisit(customer, collector, cursor, outcome, 'Completed');
            if (!visit) continue;
            await closeStop(pack, customer, collector, cursor, visit, outcome);
          }
        }

        const todayWhen = new Date(`${today}T01:00:00Z`);
        const todayOutcomes = ['Collected', 'Partial', 'Promise to Pay', 'No Payment', 'Customer Unavailable'];
        const todayPool = [
          ...activeBook.filter((c) => Number(c.outstanding) > 0),
          ...activeBook.filter((c) => Number(c.outstanding) <= 0),
        ];
        const todayCustomers = todayPool.slice(0, Math.min(8, todayPool.length));
        const pendingCount = todayCustomers.length <= 3 ? Math.max(1, todayCustomers.length - 1) : 3;
        for (let i = 0; i < todayCustomers.length; i += 1) {
          const customer = todayCustomers[i];
          const pending = i < pendingCount;
          const outcome = pending ? null : todayOutcomes[(i - pendingCount) % todayOutcomes.length];
          const visit = await addVisit(
            customer,
            collector,
            todayWhen,
            outcome,
            pending ? 'Pending' : 'Completed',
          );
          if (!visit || pending) continue;
          await closeStop(pack, customer, collector, todayWhen, visit, outcome);
        }

        const leaveStart = addDays(hire > START ? hire : START, 40 + (collector.id % 20));
        await addLeave(pack, collector, leaveStart, addDays(leaveStart, 2), 'Confirmed', 'bm', 'medical leave', 'confirmed', leaveStart);
        await addLeave(pack, collector, addDays(leaveStart, 70), addDays(leaveStart, 71), 'Cancelled', 'self', 'changed plans', null, addDays(leaveStart, 70));
        await addLeave(pack, collector, addDays(leaveStart, 140), addDays(leaveStart, 142), 'Rejected', 'self', 'family matter', 'peak collection week — stay on book', addDays(leaveStart, 140));

        const recentCancel = addDays(todayWhen, -12);
        const pendingStart = addDays(todayWhen, 3);
        await addLeave(pack, collector, recentCancel, addDays(recentCancel, 1), 'Cancelled', 'self', 'changed plans', null, recentCancel);
        await addLeave(pack, collector, pendingStart, addDays(pendingStart, 1), 'Requested', 'self', 'family matter', null, todayWhen);
      }
    }

    const aging = await settleAgedInvoices(client, today);

    const books = (await client.query(`
      SELECT b.name AS branch, CONCAT(u.first_name, ' ', u.last_name) AS collector,
             COUNT(*)::int AS customers,
             COUNT(*) FILTER (WHERE c.status = 'Active')::int AS active
      FROM customers c
      JOIN users u ON u.id = c.account_manager_id
      JOIN branches b ON b.id = c.branch_id
      GROUP BY b.name, u.first_name, u.last_name
      ORDER BY b.name, u.last_name
    `)).rows;

    await client.query('COMMIT');
    let saw = { refreshed: false };
    try {
      saw = await ensureSawResultsFreshForManilaDate(pool, { force: true });
    } catch (err) {
      console.error('SAW refresh after collector year failed:', err.message);
    }
    console.log(JSON.stringify({
      alignedCustomers: aligned.rowCount + leftover.length,
      collectors: collectors.length,
      visits,
      fieldReports: fars,
      payments,
      unavailability: unavail,
      coverage: covers,
      today,
      from: ymd(START),
      maxOverdueDays: MAX_OVERDUE_DAYS,
      aging,
      saw,
      books,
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
