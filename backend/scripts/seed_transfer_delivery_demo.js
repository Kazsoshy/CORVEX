/**
 * Seed 5 inter-branch inventory transfers with delivery scheduling samples.
 * Reuses existing branches, warehouse staff, managers, products, and vehicles.
 * Does not create users.
 *
 * Usage:
 *   npm run seed:transfer-delivery
 *   CONFIRM_MODULE_DEMO_SEED=YES npm run seed:transfer-delivery
 */
import {
  assertSeedAllowed,
  branchByName,
  createSeedPool,
  firstProduct,
  manilaTodayIso,
  userByRoleBranch,
  ymdDaysAgo,
} from '../lib/seedModuleDemoShared.js';

assertSeedAllowed('CONFIRM_MODULE_DEMO_SEED');

const MARKER = '[transfer-delivery-demo]';
const PREFIX = 'TRF-DEL-';

function ymdDaysFromToday(days) {
  const today = manilaTodayIso();
  const d = new Date(`${today}T12:00:00`);
  d.setDate(d.getDate() + Number(days || 0));
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function ensureVehicle(client, branchId, label, plate) {
  const existing = await client.query(
    `SELECT vehicle_id, label, plate_number
     FROM branch_vehicles
     WHERE branch_id = $1
       AND is_active = TRUE
       AND label = $2
     ORDER BY vehicle_id
     LIMIT 1`,
    [branchId, label]
  );
  if (existing.rows[0]) return existing.rows[0];

  const any = await client.query(
    `SELECT vehicle_id, label, plate_number
     FROM branch_vehicles
     WHERE branch_id = $1 AND is_active = TRUE
     ORDER BY vehicle_id
     LIMIT 1`,
    [branchId]
  );
  if (any.rows[0]) return any.rows[0];

  const inserted = await client.query(
    `INSERT INTO branch_vehicles (branch_id, label, plate_number, vehicle_type, is_active)
     VALUES ($1, $2, $3, 'Delivery Truck', TRUE)
     RETURNING vehicle_id, label, plate_number`,
    [branchId, label, plate]
  );
  return inserted.rows[0];
}

async function upsertTransfer(client, spec) {
  const existing = await client.query(
    `SELECT transfer_id FROM inventory_transfers WHERE transfer_ref = $1 LIMIT 1`,
    [spec.ref]
  );

  let transferId;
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
         shipped_by = $11,
         shipped_at = $12::timestamptz,
         received_by = $13,
         received_at = $14::timestamptz,
         requested_delivery_date = $15::date,
         confirmed_delivery_date = $16::date,
         delivery_status = $17,
         vehicle_id = $18,
         source_schedule_confirmed_at = $19::timestamptz,
         source_schedule_confirmed_by = $20,
         destination_schedule_confirmed_at = $21::timestamptz,
         destination_schedule_confirmed_by = $22,
         delivery_schedule_notes = $23,
         schedule_updated_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
       WHERE transfer_id = $1`,
      [
        transferId,
        spec.sourceBranchId,
        spec.destBranchId,
        spec.status,
        spec.submittedBy,
        spec.approvedBy,
        spec.notes,
        spec.submittedDate,
        spec.approvalInfo,
        spec.completedDate,
        spec.shippedBy,
        spec.shippedAt,
        spec.receivedBy,
        spec.receivedAt,
        spec.requestedDeliveryDate,
        spec.confirmedDeliveryDate,
        spec.deliveryStatus,
        spec.vehicleId,
        spec.sourceConfirmedAt,
        spec.sourceConfirmedBy,
        spec.destConfirmedAt,
        spec.destConfirmedBy,
        spec.scheduleNotes,
      ]
    );
    await client.query(`DELETE FROM inventory_transfer_lines WHERE transfer_id = $1`, [transferId]);
  } else {
    const header = await client.query(
      `INSERT INTO inventory_transfers (
         transfer_ref, source_branch_id, destination_branch_id, status,
         submitted_by, approved_by, notes, submitted_date, approval_info, completed_date,
         shipped_by, shipped_at, received_by, received_at,
         requested_delivery_date, confirmed_delivery_date, delivery_status, vehicle_id,
         source_schedule_confirmed_at, source_schedule_confirmed_by,
         destination_schedule_confirmed_at, destination_schedule_confirmed_by,
         delivery_schedule_notes, schedule_updated_at, created_at, updated_at
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10::date,
         $11,$12::timestamptz,$13,$14::timestamptz,
         $15::date,$16::date,$17,$18,
         $19::timestamptz,$20,$21::timestamptz,$22,
         $23,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP
       )
       RETURNING transfer_id`,
      [
        spec.ref,
        spec.sourceBranchId,
        spec.destBranchId,
        spec.status,
        spec.submittedBy,
        spec.approvedBy,
        spec.notes,
        spec.submittedDate,
        spec.approvalInfo,
        spec.completedDate,
        spec.shippedBy,
        spec.shippedAt,
        spec.receivedBy,
        spec.receivedAt,
        spec.requestedDeliveryDate,
        spec.confirmedDeliveryDate,
        spec.deliveryStatus,
        spec.vehicleId,
        spec.sourceConfirmedAt,
        spec.sourceConfirmedBy,
        spec.destConfirmedAt,
        spec.destConfirmedBy,
        spec.scheduleNotes,
      ]
    );
    transferId = header.rows[0].transfer_id;
  }

  await client.query(
    `INSERT INTO inventory_transfer_lines (transfer_id, product_id, quantity)
     VALUES ($1, $2, $3)`,
    [transferId, spec.productId, spec.qty]
  );
  return transferId;
}

async function main() {
  const pool = createSeedPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const sourceBranch = await branchByName(client, 'Davao City')
      || (await client.query(
        `SELECT id, name FROM branches WHERE COALESCE(status,'Active')='Active' ORDER BY id LIMIT 1`
      )).rows[0];
    if (!sourceBranch) throw new Error('No active branch found.');

    const destBranch = (await client.query(
      `SELECT id, name FROM branches
       WHERE COALESCE(status,'Active') = 'Active'
         AND id <> $1
       ORDER BY id
       LIMIT 1`,
      [sourceBranch.id]
    )).rows[0];
    if (!destBranch) throw new Error('Need a second active branch for inter-branch transfers.');

    const sourceWh = await userByRoleBranch(client, 'inventory_staff', sourceBranch.id);
    const destWh = await userByRoleBranch(client, 'inventory_staff', destBranch.id);
    const sourceBm = await userByRoleBranch(client, 'branch_manager', sourceBranch.id);
    if (!sourceWh) throw new Error(`No inventory_staff at ${sourceBranch.name}.`);
    if (!destWh) throw new Error(`No inventory_staff at ${destBranch.name}.`);
    if (!sourceBm) throw new Error(`No branch_manager at ${sourceBranch.name}.`);

    const product = await firstProduct(client);
    if (!product) throw new Error('No active product found.');

    const vehicleA = await ensureVehicle(client, sourceBranch.id, 'Demo truck A', 'DAV-1001');
    const vehicleB = await ensureVehicle(client, sourceBranch.id, 'Demo truck B', 'DAV-1002');

    const specs = [
      {
        ref: `${PREFIX}01`,
        status: 'Pending Approval',
        deliveryStatus: 'Pending',
        submittedDate: ymdDaysAgo(1),
        requestedDeliveryDate: ymdDaysFromToday(5),
        confirmedDeliveryDate: ymdDaysFromToday(5),
        vehicleId: null,
        approvedBy: null,
        approvalInfo: null,
        completedDate: null,
        shippedBy: null,
        shippedAt: null,
        receivedBy: null,
        receivedAt: null,
        sourceConfirmedAt: null,
        sourceConfirmedBy: null,
        destConfirmedAt: null,
        destConfirmedBy: null,
        scheduleNotes: `${MARKER} awaiting manager approval`,
        qty: 3,
      },
      {
        ref: `${PREFIX}02`,
        status: 'Approved',
        deliveryStatus: 'Pending',
        submittedDate: ymdDaysAgo(3),
        requestedDeliveryDate: ymdDaysFromToday(4),
        confirmedDeliveryDate: ymdDaysFromToday(4),
        vehicleId: null,
        approvedBy: sourceBm.id,
        approvalInfo: `${MARKER} approved; schedule not finalized`,
        completedDate: null,
        shippedBy: null,
        shippedAt: null,
        receivedBy: null,
        receivedAt: null,
        sourceConfirmedAt: null,
        sourceConfirmedBy: null,
        destConfirmedAt: null,
        destConfirmedBy: null,
        scheduleNotes: `${MARKER} source must assign vehicle`,
        qty: 4,
      },
      {
        ref: `${PREFIX}03`,
        status: 'Approved',
        deliveryStatus: 'Approved',
        submittedDate: ymdDaysAgo(4),
        requestedDeliveryDate: ymdDaysFromToday(3),
        confirmedDeliveryDate: ymdDaysFromToday(3),
        vehicleId: vehicleA.vehicle_id,
        approvedBy: sourceBm.id,
        approvalInfo: `${MARKER} approved`,
        completedDate: null,
        shippedBy: null,
        shippedAt: null,
        receivedBy: null,
        receivedAt: null,
        sourceConfirmedAt: `${ymdDaysAgo(1)}T09:00:00+08:00`,
        sourceConfirmedBy: sourceWh.id,
        destConfirmedAt: null,
        destConfirmedBy: null,
        scheduleNotes: `${MARKER} waiting destination confirmation`,
        qty: 5,
      },
      {
        ref: `${PREFIX}04`,
        status: 'Approved',
        deliveryStatus: 'Scheduled',
        submittedDate: ymdDaysAgo(5),
        requestedDeliveryDate: ymdDaysFromToday(2),
        confirmedDeliveryDate: ymdDaysFromToday(2),
        vehicleId: vehicleB.vehicle_id,
        approvedBy: sourceBm.id,
        approvalInfo: `${MARKER} approved`,
        completedDate: null,
        shippedBy: null,
        shippedAt: null,
        receivedBy: null,
        receivedAt: null,
        sourceConfirmedAt: `${ymdDaysAgo(2)}T10:00:00+08:00`,
        sourceConfirmedBy: sourceWh.id,
        destConfirmedAt: `${ymdDaysAgo(1)}T14:30:00+08:00`,
        destConfirmedBy: destWh.id,
        scheduleNotes: `${MARKER} both branches confirmed; ready to ship`,
        qty: 6,
      },
      {
        ref: `${PREFIX}05`,
        status: 'Received',
        deliveryStatus: 'Delivered',
        submittedDate: ymdDaysAgo(10),
        requestedDeliveryDate: ymdDaysAgo(3),
        confirmedDeliveryDate: ymdDaysAgo(3),
        vehicleId: vehicleA.vehicle_id,
        approvedBy: sourceBm.id,
        approvalInfo: `${MARKER} approved`,
        completedDate: ymdDaysAgo(3),
        shippedBy: sourceWh.id,
        shippedAt: `${ymdDaysAgo(4)}T08:00:00+08:00`,
        receivedBy: destWh.id,
        receivedAt: `${ymdDaysAgo(3)}T16:00:00+08:00`,
        sourceConfirmedAt: `${ymdDaysAgo(8)}T11:00:00+08:00`,
        sourceConfirmedBy: sourceWh.id,
        destConfirmedAt: `${ymdDaysAgo(7)}T15:00:00+08:00`,
        destConfirmedBy: destWh.id,
        scheduleNotes: `${MARKER} completed delivery sample`,
        qty: 2,
      },
    ];

    const ids = [];
    for (const row of specs) {
      const transferId = await upsertTransfer(client, {
        ...row,
        sourceBranchId: sourceBranch.id,
        destBranchId: destBranch.id,
        submittedBy: sourceWh.id,
        productId: product.id,
        notes: `${MARKER} ${row.ref} ${sourceBranch.name} → ${destBranch.name}`,
      });
      ids.push({ ref: row.ref, transferId, status: row.status, deliveryStatus: row.deliveryStatus });
    }

    await client.query('COMMIT');
    console.log('Transfer delivery demo seed complete (no users created).');
    console.log(`  Source: ${sourceBranch.name} warehouse=${sourceWh.email}`);
    console.log(`  Dest:   ${destBranch.name} warehouse=${destWh.email}`);
    console.log(`  Product: ${product.name}`);
    for (const row of ids) {
      console.log(`  ${row.ref} id=${row.transferId} transfer=${row.status} delivery=${row.deliveryStatus}`);
    }
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('seed_transfer_delivery_demo failed:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
