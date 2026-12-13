/** Delivery schedule helpers for inter-branch inventory transfers. */

export const DELIVERY_STATUSES = new Set([
  'Pending',
  'Approved',
  'Scheduled',
  'In Transit',
  'Delivered',
]);

const OPEN_DELIVERY = new Set(['Pending', 'Approved', 'Scheduled', 'In Transit']);

export function parseIsoDateOnly(value) {
  if (value == null || value === '') return null;
  const raw = String(value).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const [y, m, d] = raw.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return raw;
}

export function computeDeliveryStatus(row) {
  const transferStatus = String(row.status || '');
  if (transferStatus === 'Received' || transferStatus === 'Completed') return 'Delivered';
  if (transferStatus === 'Shipped') return 'In Transit';
  if (transferStatus === 'Rejected') return row.delivery_status || 'Pending';

  const hasDate = Boolean(row.confirmed_delivery_date || row.requested_delivery_date);
  const hasVehicle = row.vehicle_id != null;
  const sourceOk = Boolean(row.source_schedule_confirmed_at);
  const destOk = Boolean(row.destination_schedule_confirmed_at);

  if (hasDate && hasVehicle && sourceOk && destOk) return 'Scheduled';
  if (hasDate && hasVehicle && sourceOk) return 'Approved';
  return 'Pending';
}

export function deliverySelectColumns(alias = 'it') {
  return `
    ${alias}.requested_delivery_date,
    ${alias}.confirmed_delivery_date,
    ${alias}.delivery_status,
    ${alias}.vehicle_id,
    ${alias}.source_schedule_confirmed_at,
    ${alias}.source_schedule_confirmed_by,
    ${alias}.destination_schedule_confirmed_at,
    ${alias}.destination_schedule_confirmed_by,
    ${alias}.delivery_schedule_notes,
    ${alias}.schedule_updated_at
  `;
}

/**
 * Returns conflicting open transfers for the same vehicle on the same delivery date.
 */
export async function findVehicleDeliveryConflicts(client, {
  vehicleId,
  deliveryDate,
  excludeTransferId = null,
}) {
  if (vehicleId == null || !deliveryDate) return [];
  const params = [vehicleId, deliveryDate, [...OPEN_DELIVERY]];
  let excludeSql = '';
  if (excludeTransferId != null) {
    params.push(excludeTransferId);
    excludeSql = `AND transfer_id <> $${params.length}`;
  }
  const result = await client.query(
    `SELECT transfer_id, transfer_ref, status, delivery_status,
            COALESCE(confirmed_delivery_date, requested_delivery_date) AS delivery_date
     FROM inventory_transfers
     WHERE vehicle_id = $1
       AND COALESCE(confirmed_delivery_date, requested_delivery_date) = $2::date
       AND status <> 'Rejected'
       AND delivery_status = ANY($3::text[])
       ${excludeSql}
     ORDER BY transfer_id`,
    params
  );
  return result.rows;
}

export async function loadVehicleForBranch(client, vehicleId, branchId) {
  if (vehicleId == null) return null;
  const result = await client.query(
    `SELECT vehicle_id, branch_id, label, plate_number, vehicle_type, is_active
     FROM branch_vehicles
     WHERE vehicle_id = $1`,
    [vehicleId]
  );
  const row = result.rows[0] || null;
  if (!row) return null;
  if (branchId != null && Number(row.branch_id) !== Number(branchId)) return null;
  return row;
}

export async function listBranchVehiclesWithAvailability(client, {
  branchId,
  deliveryDate = null,
  excludeTransferId = null,
}) {
  const vehicles = await client.query(
    `SELECT vehicle_id, branch_id, label, plate_number, vehicle_type, is_active
     FROM branch_vehicles
     WHERE branch_id = $1
       AND is_active = TRUE
     ORDER BY label ASC, vehicle_id ASC`,
    [branchId]
  );

  if (!deliveryDate) {
    return vehicles.rows.map((v) => ({
      ...v,
      available: true,
      conflict: null,
    }));
  }

  const conflicts = await client.query(
    `SELECT vehicle_id, transfer_id, transfer_ref, delivery_status,
            COALESCE(confirmed_delivery_date, requested_delivery_date) AS delivery_date
     FROM inventory_transfers
     WHERE vehicle_id IS NOT NULL
       AND COALESCE(confirmed_delivery_date, requested_delivery_date) = $1::date
       AND status <> 'Rejected'
       AND delivery_status = ANY($2::text[])
       AND ($3::int IS NULL OR transfer_id <> $3)`,
    [deliveryDate, [...OPEN_DELIVERY], excludeTransferId]
  );
  const byVehicle = new Map();
  for (const row of conflicts.rows) {
    if (!byVehicle.has(row.vehicle_id)) byVehicle.set(row.vehicle_id, row);
  }

  return vehicles.rows.map((v) => {
    const conflict = byVehicle.get(v.vehicle_id) || null;
    return {
      ...v,
      available: !conflict,
      conflict: conflict
        ? {
          transfer_id: conflict.transfer_id,
          transfer_ref: conflict.transfer_ref,
          delivery_status: conflict.delivery_status,
          delivery_date: conflict.delivery_date,
        }
        : null,
    };
  });
}
