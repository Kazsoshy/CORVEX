/**
 * Seeder 1/5 — Sales Agent today's schedule (area assignments).
 *
 * Creates/refreshes two Manila-today canvassing assignments for a Davao sales agent:
 *   - one In Progress (route tour ready)
 *   - one Assigned (upcoming start)
 * Attaches active products and pins near the branch for map/radius discovery.
 *
 * Safe: additive + idempotent via coverage_notes marker. Does not wipe users.
 *
 * Usage (local):
 *   npm run seed:sa-today-schedule
 *
 * Remote:
 *   CONFIRM_MODULE_DEMO_SEED=YES npm run seed:sa-today-schedule
 */
import {
  assertSeedAllowed,
  branchByName,
  createSeedPool,
  firstProduct,
  firstTerritory,
  manilaTodayIso,
  userByRoleBranch,
  ensureStaffUser,
} from '../lib/seedModuleDemoShared.js';

assertSeedAllowed('CONFIRM_MODULE_DEMO_SEED');

const MARKER = 'sa-today-schedule-demo';
const AREA_SPECS = [
  {
    key: 'in-progress',
    areaName: 'Matina Canvass Corridor',
    status: 'In Progress',
    latOffset: 0.008,
    lngOffset: 0.006,
    radius: 1000,
  },
  {
    key: 'assigned',
    areaName: 'Bajada Prospect Pocket',
    status: 'Assigned',
    latOffset: -0.006,
    lngOffset: 0.009,
    radius: 900,
  },
];

async function main() {
  const pool = createSeedPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const branch = await branchByName(client, 'Davao City');
    if (!branch) throw new Error('Davao City branch not found. Run foundation migrations/seeds first.');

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

    let bm = await userByRoleBranch(client, 'branch_manager', branch.id);
    if (!bm) {
      bm = await userByRoleBranch(client, 'operating_manager', null);
    }

    const territory = await firstTerritory(client, branch.id);
    const product = await firstProduct(client);
    const today = manilaTodayIso();
    const branchLat = Number(branch.latitude) || 7.0731;
    const branchLng = Number(branch.longitude) || 125.6128;

    const created = [];
    for (const spec of AREA_SPECS) {
      const note = `${MARKER} / ${spec.key}`;
      const existing = await client.query(
        `SELECT assignment_id
         FROM sales_area_assignments
         WHERE sales_agent_id = $1
           AND coverage_notes ILIKE $2
         ORDER BY assignment_id DESC
         LIMIT 1`,
        [sales.id, `%${note}%`]
      );

      const lat = branchLat + spec.latOffset;
      const lng = branchLng + spec.lngOffset;
      let assignmentId;
      if (existing.rows[0]) {
        assignmentId = existing.rows[0].assignment_id;
        await client.query(
          `UPDATE sales_area_assignments SET
             branch_id = $2,
             assigned_by = $3,
             territory_id = $4,
             area_name = $5,
             coverage_notes = $6,
             work_date = $7::date,
             end_date = $7::date,
             status = $8::varchar,
             latitude = $9,
             longitude = $10,
             radius_meters = $11,
             started_at = CASE WHEN $12::boolean THEN COALESCE(started_at, CURRENT_TIMESTAMP) ELSE NULL END,
             completed_at = NULL,
             updated_at = CURRENT_TIMESTAMP
           WHERE assignment_id = $1`,
          [
            assignmentId,
            branch.id,
            bm?.id || null,
            territory?.territory_id || null,
            spec.areaName,
            `Canvass furniture prospects in this pocket (${note}).`,
            today,
            spec.status,
            lat,
            lng,
            spec.radius,
            spec.status === 'In Progress',
          ]
        );
      } else {
        const inserted = await client.query(
          `INSERT INTO sales_area_assignments (
             branch_id, sales_agent_id, assigned_by, territory_id, area_name, coverage_notes,
             work_date, end_date, status, latitude, longitude, radius_meters, started_at
           ) VALUES (
             $1,$2,$3,$4,$5,$6,
             $7::date,$7::date,$8::varchar,$9,$10,$11,
             CASE WHEN $12::boolean THEN CURRENT_TIMESTAMP ELSE NULL END
           )
           RETURNING assignment_id`,
          [
            branch.id,
            sales.id,
            bm?.id || null,
            territory?.territory_id || null,
            spec.areaName,
            `Canvass furniture prospects in this pocket (${note}).`,
            today,
            spec.status,
            lat,
            lng,
            spec.radius,
            spec.status === 'In Progress',
          ]
        );
        assignmentId = inserted.rows[0].assignment_id;
      }

      if (product?.id) {
        await client.query(
          `INSERT INTO sales_area_assignment_products (assignment_id, product_id)
           VALUES ($1,$2)
           ON CONFLICT DO NOTHING`,
          [assignmentId, product.id]
        );
      }

      created.push({
        assignment_id: assignmentId,
        area_name: spec.areaName,
        status: spec.status,
        lat,
        lng,
      });
    }

    await client.query('COMMIT');
    console.log('✓ seed_sa_today_schedule_demo');
    console.log(`  Branch: ${branch.name} (#${branch.id})`);
    console.log(`  Sales agent: ${sales.email} (#${sales.id})`);
    console.log(`  Work date: ${today}`);
    for (const row of created) {
      console.log(`  Assignment #${row.assignment_id}: ${row.area_name} [${row.status}] @ ${row.lat.toFixed(5)}, ${row.lng.toFixed(5)}`);
    }
    console.log('  Verify: Sales → Today\'s Schedule → open In Progress area → Route tab.');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('seed_sa_today_schedule_demo failed:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
