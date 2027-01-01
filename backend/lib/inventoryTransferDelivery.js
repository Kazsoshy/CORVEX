/** Delivery schedule helpers for inter-branch inventory transfers. */

export const DELIVERY_STATUSES = new Set([
  'Pending',
  'Approved',
  'Scheduled',
  'In Transit',
  'Delivered',
  'Delayed',
  'Rejected',
  'Cancelled',
]);

const OPEN_DELIVERY = new Set(['Pending', 'Approved', 'Scheduled', 'In Transit', 'Delayed']);

export function parseIsoDateOnly(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) return toIsoDateOnly(value);
  const raw = String(value).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const [y, m, d] = raw.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return raw;
}

/** Normalize a DATE column or ISO date into YYYY-MM-DD. */
export function toIsoDateOnly(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  return parseIsoDateOnly(value);
}

/** Keep transfer DATE fields as YYYY-MM-DD in API payloads. */
export function withIsoTransferDates(row) {
  if (!row || typeof row !== 'object') return row;
  const next = { ...row };
  if (Object.prototype.hasOwnProperty.call(next, 'requested_delivery_date')) {
    next.requested_delivery_date = toIsoDateOnly(next.requested_delivery_date);
  }
  if (Object.prototype.hasOwnProperty.call(next, 'confirmed_delivery_date')) {
    next.confirmed_delivery_date = toIsoDateOnly(next.confirmed_delivery_date);
  }
  if (Object.prototype.hasOwnProperty.call(next, 'completed_date') && next.completed_date != null) {
    next.completed_date = toIsoDateOnly(next.completed_date);
  }
  if (Object.prototype.hasOwnProperty.call(next, 'delivery_date') && next.delivery_date != null) {
    next.delivery_date = toIsoDateOnly(next.delivery_date);
  }
  if (Object.prototype.hasOwnProperty.call(next, 'next_delivery_date') && next.next_delivery_date != null) {
    next.next_delivery_date = toIsoDateOnly(next.next_delivery_date);
  }
  return next;
}

export function computeDeliveryStatus(row) {
  const transferStatus = String(row.status || '');
  if (transferStatus === 'Rejected') return 'Rejected';
  if (transferStatus === 'Received' || transferStatus === 'Completed') return 'Delivered';
  if (transferStatus === 'Shipped') return 'In Transit';

  const forced = String(row.delivery_status || '');
  if (forced === 'Cancelled') return 'Cancelled';
  if (forced === 'Delayed') return 'Delayed';

  const hasDate = Boolean(row.confirmed_delivery_date || row.requested_delivery_date);
  const hasVehicle = row.vehicle_id != null;
  const transportOk = row.transport_available !== false;
  const sourceOk = Boolean(row.source_schedule_confirmed_at);
  const destOk = Boolean(row.destination_schedule_confirmed_at);

  if (hasDate && hasVehicle && transportOk && sourceOk && destOk) return 'Scheduled';
  if (hasDate && hasVehicle && transportOk && sourceOk) return 'Approved';
  return 'Pending';
}

export function deliverySelectColumns(alias = 'it') {
  return `
    ${alias}.requested_delivery_date,
    ${alias}.confirmed_delivery_date,
    ${alias}.delivery_status,
    ${alias}.vehicle_id,
    COALESCE(${alias}.transport_available, TRUE) AS transport_available,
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
       AND status NOT IN ('Rejected', 'Cancelled')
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
       AND status NOT IN ('Rejected', 'Cancelled')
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

export async function recordDeliveryHistory(client, {
  transferId,
  eventType,
  deliveryStatus = null,
  requestedDeliveryDate = null,
  confirmedDeliveryDate = null,
  vehicleId = null,
  transportAvailable = null,
  remarks = null,
  changedBy = null,
}) {
  await client.query(
    `INSERT INTO inventory_transfer_delivery_history (
       transfer_id, event_type, delivery_status,
       requested_delivery_date, confirmed_delivery_date,
       vehicle_id, transport_available, remarks, changed_by
     ) VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, $8, $9)`,
    [
      transferId,
      eventType,
      deliveryStatus,
      toIsoDateOnly(requestedDeliveryDate),
      toIsoDateOnly(confirmedDeliveryDate),
      vehicleId,
      transportAvailable,
      remarks,
      changedBy,
    ]
  );
}

export async function loadDeliveryHistory(client, transferId, limit = 40) {
  const result = await client.query(
    `SELECT h.history_id, h.transfer_id, h.event_type, h.delivery_status,
            h.requested_delivery_date, h.confirmed_delivery_date,
            h.vehicle_id, h.transport_available, h.remarks, h.changed_by, h.created_at,
            u.full_name AS changed_by_name,
            bv.label AS vehicle_label, bv.plate_number AS vehicle_plate
     FROM inventory_transfer_delivery_history h
     LEFT JOIN users u ON u.id = h.changed_by
     LEFT JOIN branch_vehicles bv ON bv.vehicle_id = h.vehicle_id
     WHERE h.transfer_id = $1
     ORDER BY h.created_at DESC, h.history_id DESC
     LIMIT $2`,
    [transferId, limit]
  );
  return result.rows;
}
