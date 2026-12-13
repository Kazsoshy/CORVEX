/**
 * Seeder 3/5 — Today's Sales field visits (mapped stops for route optimization).
 *
 * Creates Manila-today Sales field_visits (Pending + Completed) for coverage
 * customers so Field Visits + POST /sales/visits/route-preview have a real tour.
 *
 * Prefers customers from seed_sa_coverage_customers_demo.
 *
 * Usage:
 *   npm run seed:sa-field-visits
 *   CONFIRM_MODULE_DEMO_SEED=YES npm run seed:sa-field-visits
 */
import {
  assertSeedAllowed,
  branchByName,
  createSeedPool,
  ensureStaffUser,
  manilaTodayIso,
  userByRoleBranch,
} from '../lib/seedModuleDemoShared.js';

assertSeedAllowed('CONFIRM_MODULE_DEMO_SEED');

const MARKER = 'sa-field-visits-demo';
const COVERAGE_CODES = [
  'SA-COV-REF-01',
  'SA-COV-BOOK-01',
  'SA-COV-BOOK-02',
  'SA-COV-PROS-01',
  'SA-COV-PROS-02',
];

async function main() {
  const pool = createSeedPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const branch = await branchByName(client, 'Davao City');
    if (!branch) throw new Error('Davao City branch not found.');

    let sales = await userByRoleBranch(client, 'sales_staff', branch.id);
    if (!sales) {
      sales = await ensureStaffUser(client, {
        roleSlug: 'sales_staff',
        branchId: branch.id,
        email: 'sa.schedule.demo@corvexph.site',
        firstName: 'Sofia',
        lastName: 'Canvass',
        employeeId: 'SA-SCHED-DEMO',
      });
    }

    const today = manilaTodayIso();
    const customers = await client.query(
      `SELECT customer_id, customer_code, first_name, last_name,
              latitude::float AS latitude, longitude::float AS longitude
       FROM customers
       WHERE customer_code = ANY($1::text[])
         AND branch_id = $2
       ORDER BY customer_code`,
      [COVERAGE_CODES, branch.id]
    );

    if (!customers.rows.length) {
      throw new Error('Coverage customers missing. Run npm run seed:sa-coverage-customers first.');
    }

    const seeded = [];
    for (let i = 0; i < customers.rows.length; i += 1) {
      const customer = customers.rows[i];
      const status = i % 3 === 0 ? 'Completed' : 'Pending';
      const existing = await client.query(
        `SELECT visit_id
         FROM field_visits
         WHERE customer_id = $1
           AND user_id = $2
           AND scheduled_date = $3::date
           AND visit_type = 'Sales'
         ORDER BY visit_id DESC
         LIMIT 1`,
        [customer.customer_id, sales.id, today]
      );

      let visitId;
      const isCompleted = status === 'Completed';
      if (existing.rows[0]) {
        visitId = existing.rows[0].visit_id;
        await client.query(
          `UPDATE field_visits
           SET status = $2::varchar,
               visit_outcome = CASE WHEN $4::boolean THEN 'Follow-up Required' ELSE NULL END,
               visit_remarks = $3,
               visited_at = CASE WHEN $4::boolean THEN COALESCE(visited_at, CURRENT_TIMESTAMP) ELSE NULL END,
               updated_at = CURRENT_TIMESTAMP
           WHERE visit_id = $1`,
          [visitId, status, `${MARKER} seeded visit`, isCompleted]
        );
      } else {
        const inserted = await client.query(
          `INSERT INTO field_visits (
             customer_id, user_id, visit_type, scheduled_date, status,
             visit_outcome, visit_remarks, visited_at
           ) VALUES (
             $1,$2,'Sales',$3::date,$4::varchar,
             CASE WHEN $6::boolean THEN 'Follow-up Required' ELSE NULL END,
             $5,
             CASE WHEN $6::boolean THEN CURRENT_TIMESTAMP ELSE NULL END
           )
           RETURNING visit_id`,
          [customer.customer_id, sales.id, today, status, `${MARKER} seeded visit`, isCompleted]
        );
        visitId = inserted.rows[0].visit_id;
      }

      seeded.push({
        visit_id: visitId,
        customer_code: customer.customer_code,
        status,
        has_coords: Number.isFinite(Number(customer.latitude)) && Number.isFinite(Number(customer.longitude)),
      });
    }

    await client.query('COMMIT');
    console.log('✓ seed_sa_field_visits_demo');
    console.log(`  Sales agent: ${sales.email}`);
    console.log(`  Scheduled date: ${today}`);
    for (const row of seeded) {
      console.log(`  Visit #${row.visit_id}: ${row.customer_code} [${row.status}] coords=${row.has_coords}`);
    }
    console.log('  Verify: Sales → Field Visits → Refresh route (OSRM/optimized sequence).');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('seed_sa_field_visits_demo failed:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
