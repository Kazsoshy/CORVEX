/**
 * Seeder 2/5 — Coverage customers around today's In Progress area.
 *
 * Seeds referred / assigned-book / prospect customers inside the Matina canvass
 * radius so Sales Area → Customers + customer_tour route optimization have
 * realistic pins, referral_source labels, and open referral flags.
 *
 * Prefers the In Progress assignment from seed_sa_today_schedule_demo.
 *
 * Usage:
 *   npm run seed:sa-coverage-customers
 *   CONFIRM_MODULE_DEMO_SEED=YES npm run seed:sa-coverage-customers
 */
import {
  assertSeedAllowed,
  branchByName,
  createSeedPool,
  firstTerritory,
  manilaTodayIso,
  money,
  upsertMarkedCustomer,
  userByRoleBranch,
  ensureStaffUser,
} from '../lib/seedModuleDemoShared.js';

assertSeedAllowed('CONFIRM_MODULE_DEMO_SEED');

const MARKER = 'sa-coverage-customers-demo';
const SCHEDULE_MARKER = 'sa-today-schedule-demo / in-progress';

const CUSTOMERS = [
  {
    code: 'SA-COV-REF-01',
    first: 'Liza',
    last: 'Referral',
    phone: '+63 917 550 0101',
    kind: 'referral',
    dLat: 0.003,
    dLng: 0.002,
    outstanding: 0,
  },
  {
    code: 'SA-COV-BOOK-01',
    first: 'Marco',
    last: 'Booked',
    phone: '+63 917 550 0102',
    kind: 'book',
    dLat: -0.0025,
    dLng: 0.004,
    outstanding: 12500,
  },
  {
    code: 'SA-COV-BOOK-02',
    first: 'Helen',
    last: 'Assigned',
    phone: '+63 917 550 0103',
    kind: 'book',
    dLat: 0.0045,
    dLng: -0.0015,
    outstanding: 8200,
  },
  {
    code: 'SA-COV-PROS-01',
    first: 'Rico',
    last: 'Prospect',
    phone: '+63 917 550 0104',
    kind: 'prospect',
    dLat: -0.004,
    dLng: -0.003,
    outstanding: 0,
  },
  {
    code: 'SA-COV-PROS-02',
    first: 'Nina',
    last: 'Walkin',
    phone: '+63 917 550 0105',
    kind: 'prospect',
    dLat: 0.0015,
    dLng: 0.005,
    outstanding: 0,
  },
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

    const territory = await firstTerritory(client, branch.id);
    const today = manilaTodayIso();

    let assignment = (await client.query(
      `SELECT assignment_id, latitude::float AS latitude, longitude::float AS longitude, radius_meters, area_name
       FROM sales_area_assignments
       WHERE sales_agent_id = $1
         AND coverage_notes ILIKE $2
         AND work_date <= $3::date
         AND COALESCE(end_date, work_date) >= $3::date
       ORDER BY assignment_id DESC
       LIMIT 1`,
      [sales.id, `%${SCHEDULE_MARKER}%`, today]
    )).rows[0];

    if (!assignment) {
      assignment = (await client.query(
        `SELECT assignment_id, latitude::float AS latitude, longitude::float AS longitude, radius_meters, area_name
         FROM sales_area_assignments
         WHERE sales_agent_id = $1
           AND status = 'In Progress'
           AND work_date <= $2::date
           AND COALESCE(end_date, work_date) >= $2::date
         ORDER BY assignment_id DESC
         LIMIT 1`,
        [sales.id, today]
      )).rows[0];
    }

    if (!assignment) {
      throw new Error('No In Progress area assignment found. Run npm run seed:sa-today-schedule first.');
    }

    const centerLat = Number(assignment.latitude) || Number(branch.latitude) || 7.0731;
    const centerLng = Number(assignment.longitude) || Number(branch.longitude) || 125.6128;
    const seeded = [];

    for (const spec of CUSTOMERS) {
      const inBook = spec.kind === 'book' || spec.kind === 'referral';
      const customerId = await upsertMarkedCustomer(client, {
        branchId: branch.id,
        territoryId: territory?.territory_id || null,
        code: spec.code,
        firstName: spec.first,
        lastName: spec.last,
        phone: spec.phone,
        address: `${spec.first} ${spec.last} St, Matina, Davao City (${MARKER})`,
        lat: centerLat + spec.dLat,
        lng: centerLng + spec.dLng,
        assignedSalesAgentId: inBook ? sales.id : null,
        sourceAssignmentId: spec.kind === 'referral' || spec.kind === 'prospect' ? assignment.assignment_id : null,
        outstanding: spec.outstanding,
        markerNote: MARKER,
      });

      if (spec.kind === 'referral') {
        const openReq = await client.query(
          `SELECT request_id FROM purchase_requests
           WHERE customer_id = $1 AND notes ILIKE $2
           ORDER BY request_id DESC LIMIT 1`,
          [customerId, `%${MARKER}%`]
        );
        if (!openReq.rows[0]) {
          await client.query(
            `INSERT INTO purchase_requests (customer_id, branch_id, sales_agent_id, status, notes)
             VALUES ($1,$2,$3,'Pending',$4)`,
            [
              customerId,
              branch.id,
              sales.id,
              `[Assistance] Please visit about living-room set pricing this week. (${MARKER})`,
            ]
          );
        } else {
          await client.query(
            `UPDATE purchase_requests
             SET status = 'Pending',
                 sales_agent_id = $2,
                 notes = $3,
                 updated_at = CURRENT_TIMESTAMP
             WHERE request_id = $1`,
            [
              openReq.rows[0].request_id,
              sales.id,
              `[Assistance] Please visit about living-room set pricing this week. (${MARKER})`,
            ]
          );
        }
      }

      seeded.push({
        customer_id: customerId,
        code: spec.code,
        kind: spec.kind,
        outstanding: money(spec.outstanding),
      });
    }

    await client.query('COMMIT');
    console.log('✓ seed_sa_coverage_customers_demo');
    console.log(`  Assignment #${assignment.assignment_id} (${assignment.area_name})`);
    console.log(`  Sales agent: ${sales.email}`);
    for (const row of seeded) {
      console.log(`  ${row.code} [${row.kind}] customer #${row.customer_id} outstanding ₱${row.outstanding}`);
    }
    console.log('  Verify: Today\'s Schedule → Customers tab filters (source / visit / location).');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('seed_sa_coverage_customers_demo failed:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
