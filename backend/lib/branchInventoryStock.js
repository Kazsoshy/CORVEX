import { AUDIT_STATUS, writeAuditLog } from './auditLog.js';

export function deriveStockStatus(availableStock, reorderLevel) {
  const available = Number(availableStock) || 0;
  const reorder = Number(reorderLevel) || 0;
  if (available <= 0) return 'Out of Stock';
  if (reorder > 0 && available <= reorder * 0.3) return 'Critical Stock';
  if (reorder > 0 && available <= reorder) return 'Low Stock';
  return 'Sufficient';
}

export async function getBranchInventoryRow(client, branchId, productId) {
  const result = await client.query(
    `SELECT inventory_id, branch_id, product_id, available_stock, reorder_level, stock_status
     FROM branch_inventory
     WHERE branch_id = $1 AND product_id = $2`,
    [branchId, productId]
  );
  return result.rows[0] || null;
}

/** Enterprise stock is the central_inventory view. Nothing is written here. */
export async function alignCentralInventory() {
  return null;
}

export async function upsertBranchInventoryStock(client, {
  branchId,
  productId,
  delta,
  reorderLevel,
  defaultReorderLevel = 5,
}) {
  await client.query('SELECT pg_advisory_xact_lock(748392100, $1)', [Number(productId)]);
  const existing = await getBranchInventoryRow(client, branchId, productId);
  const reorder = reorderLevel != null
    ? Number(reorderLevel)
    : existing?.reorder_level != null ? Number(existing.reorder_level) : Number(defaultReorderLevel);

  const snapshot = {
    branchId,
    productId,
    reorderLevel: reorder,
    previousAvailable: existing ? Number(existing.available_stock) : Number.POSITIVE_INFINITY,
  };

  if (!existing) {
    if (delta < 0) {
      throw new Error('INSUFFICIENT_STOCK');
    }
    const available = delta;
    await client.query(
      `INSERT INTO branch_inventory (branch_id, product_id, available_stock, reorder_level, last_updated)
       VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)`,
      [branchId, productId, available, reorder]
    );
    return { ...snapshot, available };
  }

  const nextStock = Number(existing.available_stock) + Number(delta);
  if (nextStock < 0) {
    throw new Error('INSUFFICIENT_STOCK');
  }
  const updated = await client.query(
    `UPDATE branch_inventory
     SET available_stock = $1,
         reorder_level = COALESCE($2, reorder_level),
         last_updated = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
     WHERE branch_id = $3 AND product_id = $4
     RETURNING available_stock`,
    [nextStock, reorderLevel != null ? reorder : null, branchId, productId]
  );
  return {
    ...snapshot,
    available: Number(updated.rows[0]?.available_stock ?? nextStock),
  };
}

export async function insertStockMovement(client, {
  performedBy,
  productId,
  branchId,
  quantity,
  type,
  movementRef,
  movementDate,
}) {
  await client.query(
    `INSERT INTO stock_movements (performed_by, product_id, branch_id, quantity, type, movement_ref, movement_date)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [performedBy, productId, branchId, quantity, type, movementRef, movementDate]
  );
}

export async function logWarehouseAudit(pool, userId, action, detail, ipAddress = '127.0.0.1', extras = {}) {
  const userRow = await pool.query(
    `SELECT COALESCE(NULLIF(TRIM(full_name), ''), email, 'User') AS name,
            (SELECT role_name FROM roles r WHERE r.role_id = users.role_id) AS role_name,
            branch_id
     FROM users WHERE id = $1`,
    [userId]
  );
  const userName = userRow.rows[0]?.name || 'User';
  const roleName = userRow.rows[0]?.role_name || null;
  const actionText = String(action || 'Inventory Activity');
  const lower = actionText.toLowerCase();
  let status = AUDIT_STATUS.SUCCESS;
  if (lower.includes('reject')) status = AUDIT_STATUS.REJECTED;
  else if (lower.includes('approve') || lower.includes('posted') || lower.includes('receive')) status = AUDIT_STATUS.APPROVED;
  else if (lower.includes('create') || lower.includes('restock') || lower.includes('transfer') || lower.includes('submit')) status = AUDIT_STATUS.CREATED;
  else if (lower.includes('update') || lower.includes('adjust')) status = AUDIT_STATUS.UPDATED;
  else if (lower.includes('delete')) status = AUDIT_STATUS.DELETED;
  else if (lower.includes('archive')) status = AUDIT_STATUS.ARCHIVED;
  else if (lower.includes('restore')) status = AUDIT_STATUS.RESTORED;

  await writeAuditLog(pool, {
    userId,
    userName,
    roleName,
    module: 'Inventory Management',
    activity: actionText,
    action: actionText,
    description: String(detail || ''),
    status,
    ipAddress,
    affectedRecord: extras.affectedRecord || null,
    branchId: extras.branchId ?? userRow.rows[0]?.branch_id ?? null,
  });
}
