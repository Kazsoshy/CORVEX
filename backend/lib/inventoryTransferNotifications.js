import { insertUserNotification } from './creditInvestigationNotifications.js';

async function insertNotificationOnce(pool, payload) {
  const {
    userId,
    title,
    message,
    category = 'Transfer',
    relatedEntity = null,
    relatedId = null,
  } = payload;
  if (!userId) return;
  const entity = relatedEntity ? String(relatedEntity).trim().toLowerCase() : null;
  const related = relatedId == null || relatedId === '' ? null : String(relatedId).trim();
  const dup = await pool.query(
    `SELECT id
     FROM notifications
     WHERE user_id = $1
       AND title = $2
       AND COALESCE(related_entity, '') = COALESCE($3, '')
       AND COALESCE(related_id, '') = COALESCE($4, '')
       AND created_at > CURRENT_TIMESTAMP - INTERVAL '10 minutes'
     LIMIT 1`,
    [userId, title, entity, related]
  );
  if (dup.rows.length) return;
  await insertUserNotification(pool, {
    userId,
    title,
    message,
    category,
    relatedEntity: entity,
    relatedId: related,
  });
}

function deliveryContextBits({
  sourceBranchName,
  destinationBranchName,
  deliveryDate,
  deliveryStatus,
  vehicleLabel,
  remarks,
  transportAvailable,
}) {
  const bits = [];
  if (sourceBranchName || destinationBranchName) {
    bits.push(`Route: ${sourceBranchName || '—'} → ${destinationBranchName || '—'}`);
  }
  if (deliveryDate) bits.push(`Delivery date: ${deliveryDate}`);
  if (deliveryStatus) bits.push(`Delivery status: ${deliveryStatus}`);
  if (transportAvailable === false) bits.push('Transportation: unavailable');
  else if (vehicleLabel) bits.push(`Vehicle: ${vehicleLabel}`);
  if (remarks) bits.push(`Remarks: ${remarks}`);
  return bits.length ? ` ${bits.join('. ')}.` : '';
}

async function notifyApprovers(pool, {
  sourceBranchId,
  title,
  message,
  category = 'Transfer',
  relatedEntity = null,
  relatedId = null,
}) {
  const approvers = await pool.query(
    `SELECT DISTINCT u.id
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.status = 'Active'
       AND r.slug IN ('branch_manager', 'operating_manager')
       AND (r.slug = 'operating_manager' OR u.branch_id = $1)`,
    [sourceBranchId]
  );
  await Promise.all(
    approvers.rows.map((row) =>
      insertNotificationOnce(pool, {
        userId: row.id,
        title,
        message,
        category,
        relatedEntity,
        relatedId,
      })
    )
  );
}

/** Notify branch managers (source branch) and operating managers when a transfer is submitted. */
export async function notifyTransferSubmitted(pool, {
  sourceBranchId,
  transferId,
  transferRef,
  productName,
  quantity,
  lineCount = 1,
  submitterName,
  sourceBranchName = null,
  destinationBranchName = null,
  deliveryDate = null,
  transportAvailable = true,
  vehicleLabel = null,
  remarks = null,
}) {
  const title = 'Transfer approval required';
  const linesLabel = Number(lineCount) > 1 ? `${lineCount} products` : productName;
  const transportBit = transportAvailable === false
    ? ' Transportation unavailable — alternative arrangements noted.'
    : '';
  const message = `${submitterName} requested transfer ${transferRef} (${linesLabel}, ${quantity} units).`
    + deliveryContextBits({
      sourceBranchName,
      destinationBranchName,
      deliveryDate,
      deliveryStatus: 'Pending',
      vehicleLabel,
      remarks,
      transportAvailable,
    })
    + transportBit
    + ' Open Approval Center to review.';
  await notifyApprovers(pool, {
    sourceBranchId,
    title,
    message,
    relatedEntity: 'transfer',
    relatedId: transferId,
  });
}

export async function notifyTransferDecision(pool, {
  submitterId,
  transferId,
  transferRef,
  status,
  rejectionReason,
  sourceBranchName = null,
  destinationBranchName = null,
  deliveryDate = null,
  deliveryStatus = null,
}) {
  if (!submitterId) return;
  const title = status === 'Approved' ? 'Transfer approved' : 'Transfer rejected';
  let message = `Transfer ${transferRef} was ${status.toLowerCase()}.`
    + deliveryContextBits({
      sourceBranchName,
      destinationBranchName,
      deliveryDate,
      deliveryStatus: status === 'Rejected' ? 'Rejected' : deliveryStatus,
      remarks: status === 'Rejected' ? rejectionReason : null,
    });
  if (status === 'Approved') {
    message += ' Confirm delivery date and vehicle with the destination branch, then ship (stock leaves source). Destination receives separately.';
  }
  await insertNotificationOnce(pool, {
    userId: submitterId,
    title,
    message,
    category: 'Transfer',
    relatedEntity: 'transfer',
    relatedId: transferId,
  });
}

/** Confirmation for the warehouse user who recorded a restock (not an approval ping). */
export async function notifyRestockRecorded(pool, {
  userId,
  restockId,
  restockRef,
  deliveryRef,
  lineCount = 1,
  totalQuantity,
}) {
  if (!userId) return;
  const linesLabel = Number(lineCount) > 1 ? `${lineCount} products` : '1 product';
  await insertNotificationOnce(pool, {
    userId,
    title: 'Restock posted',
    message: `${restockRef} (${deliveryRef}): ${linesLabel}, +${totalQuantity} units posted to your branch stock.`,
    category: 'Restock',
    relatedEntity: 'restock',
    relatedId: restockId,
  });
}

export async function notifyRestockSubmitted(pool, {
  branchId,
  restockId,
  restockRef,
  deliveryRef,
  lineCount = 1,
  totalQuantity,
  submitterName,
}) {
  const title = 'Restock approval required';
  const linesLabel = Number(lineCount) > 1 ? `${lineCount} products` : '1 product';
  const message = `${submitterName || 'Warehouse'} submitted ${restockRef} (${deliveryRef}): ${linesLabel}, +${totalQuantity} units. Review in Approval Center.`;
  await notifyApprovers(pool, {
    sourceBranchId: branchId,
    title,
    message,
    category: 'Restock',
    relatedEntity: 'restock',
    relatedId: restockId,
  });
}

export async function notifyRestockDecision(pool, {
  submitterId,
  restockId,
  restockRef,
  status,
  rejectionReason,
}) {
  if (!submitterId) return;
  const approved = status === 'Posted' || status === 'Approved';
  const title = approved ? 'Restock approved & posted' : 'Restock rejected';
  let message = approved
    ? `Restock ${restockRef} was approved and stock was posted.`
    : `Restock ${restockRef} was rejected.`;
  if (!approved && rejectionReason) message += ` Reason: ${rejectionReason}`;
  await insertNotificationOnce(pool, {
    userId: submitterId,
    title,
    message,
    category: 'Restock',
    relatedEntity: 'restock',
    relatedId: restockId,
  });
}

export async function notifyStockCountSubmitted(pool, {
  branchId,
  countId,
  countRef,
  discrepancyCount,
  submitterName,
}) {
  const title = 'Stock count approval required';
  const message = `${submitterName || 'Warehouse'} submitted ${countRef} with ${discrepancyCount} variance line(s). Review in Approval Center.`;
  await notifyApprovers(pool, {
    sourceBranchId: branchId,
    title,
    message,
    category: 'Stock Count',
    relatedEntity: 'stock_count',
    relatedId: countId,
  });
}

export async function notifyStockCountDecision(pool, {
  submitterId,
  countId,
  countRef,
  status,
  rejectionReason,
}) {
  if (!submitterId) return;
  const approved = status === 'Completed' || status === 'Approved';
  const title = approved ? 'Stock count approved' : 'Stock count rejected';
  let message = approved
    ? `Stock count ${countRef} was approved and inventory adjustments were posted.`
    : `Stock count ${countRef} was rejected.`;
  if (!approved && rejectionReason) message += ` Reason: ${rejectionReason}`;
  await insertNotificationOnce(pool, {
    userId: submitterId,
    title,
    message,
    category: 'Stock Count',
    relatedEntity: 'stock_count',
    relatedId: countId,
  });
}

export async function notifyTransferShipped(pool, {
  transferId,
  transferRef,
  productName,
  lineCount = 1,
  totalQuantity,
  destinationBranchId,
  sourceBranchName,
  destinationBranchName = null,
  deliveryDate = null,
  vehicleLabel = null,
}) {
  const recipients = await pool.query(
    `SELECT DISTINCT u.id FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.status = 'Active'
       AND r.slug = 'inventory_staff'
       AND u.branch_id = $1`,
    [destinationBranchId]
  );
  const linesLabel = Number(lineCount) > 1 ? `${lineCount} products` : productName;
  const qtyLabel = totalQuantity != null ? `, ${totalQuantity} units` : '';
  const fromLabel = sourceBranchName ? ` from ${sourceBranchName}` : '';
  const message = `Transfer ${transferRef} (${linesLabel}${qtyLabel}) shipped${fromLabel}. Confirm receipt to add stock.`
    + deliveryContextBits({
      sourceBranchName,
      destinationBranchName,
      deliveryDate,
      deliveryStatus: 'In Transit',
      vehicleLabel,
    });
  await Promise.all(
    recipients.rows.map((row) =>
      insertNotificationOnce(pool, {
        userId: row.id,
        title: 'Transfer ready to receive',
        message,
        category: 'Transfer',
        relatedEntity: 'transfer',
        relatedId: transferId,
      })
    )
  );
}

async function notifyTransferBranchStaff(pool, {
  branchIds,
  title,
  message,
  transferId,
  includeManagers = true,
  includeOperatingManagers = true,
}) {
  const roles = includeManagers
    ? ['inventory_staff', 'branch_manager']
    : ['inventory_staff'];
  const recipients = await pool.query(
    `SELECT DISTINCT u.id FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.status = 'Active'
       AND (
         (r.slug = ANY($1::text[]) AND u.branch_id = ANY($2::int[]))
         OR ($3::boolean AND r.slug = 'operating_manager')
       )`,
    [roles, branchIds.filter((id) => id != null), includeOperatingManagers]
  );
  await Promise.all(
    recipients.rows.map((row) =>
      insertNotificationOnce(pool, {
        userId: row.id,
        title,
        message,
        category: 'Transfer',
        relatedEntity: 'transfer',
        relatedId: transferId,
      })
    )
  );
}

/** Notify both branches (+ OM) when a delivery schedule is approved, changed, or delayed. */
export async function notifyTransferScheduleChange(pool, {
  transferId,
  transferRef,
  sourceBranchId,
  destinationBranchId,
  kind,
  deliveryDate,
  vehicleLabel,
  sourceBranchName = null,
  destinationBranchName = null,
  deliveryStatus = null,
  remarks = null,
  transportAvailable = null,
}) {
  const dateLabel = deliveryDate || 'unset';
  const vehicleBit = vehicleLabel ? ` Vehicle: ${vehicleLabel}.` : '';
  let title = 'Transfer delivery schedule updated';
  let message = `Transfer ${transferRef} delivery date is ${dateLabel}.${vehicleBit}`;
  let statusLabel = deliveryStatus || 'Pending';

  if (kind === 'approved') {
    title = 'Transfer delivery schedule approved';
    message = `Transfer ${transferRef} delivery is confirmed for ${dateLabel}.${vehicleBit}`;
    statusLabel = deliveryStatus || 'Approved';
  } else if (kind === 'scheduled') {
    title = 'Transfer delivery scheduled';
    message = `Transfer ${transferRef} is scheduled for ${dateLabel}.${vehicleBit} Both branches confirmed.`;
    statusLabel = 'Scheduled';
  } else if (kind === 'delayed' || kind === 'rescheduled') {
    title = kind === 'delayed' ? 'Transfer delivery delayed' : 'Transfer delivery rescheduled';
    message = kind === 'delayed'
      ? `Transfer ${transferRef} delivery was marked Delayed.`
      : `Transfer ${transferRef} delivery was moved to ${dateLabel}.${vehicleBit} Re-confirm if needed.`;
    statusLabel = kind === 'delayed' ? 'Delayed' : (deliveryStatus || 'Pending');
  } else if (kind === 'transport_unavailable') {
    title = 'Transfer transportation unavailable';
    message = `Transfer ${transferRef} has no available truck for ${dateLabel}. Coordinate an alternative or reschedule.`;
    statusLabel = deliveryStatus || 'Pending';
  } else if (kind === 'cancelled') {
    title = 'Transfer delivery cancelled';
    message = `Transfer ${transferRef} delivery schedule was cancelled.`;
    statusLabel = 'Cancelled';
  }

  message += deliveryContextBits({
    sourceBranchName,
    destinationBranchName,
    deliveryDate: dateLabel === 'unset' ? null : dateLabel,
    deliveryStatus: statusLabel,
    vehicleLabel: null,
    remarks,
    transportAvailable,
  });

  await notifyTransferBranchStaff(pool, {
    branchIds: [sourceBranchId, destinationBranchId],
    title,
    message,
    transferId,
    includeOperatingManagers: true,
  });
}

export async function notifyTransferCompleted(pool, {
  transferId,
  transferRef,
  productName,
  lineCount = 1,
  totalQuantity,
  destinationBranchId,
  sourceBranchName = null,
  destinationBranchName = null,
  deliveryDate = null,
}) {
  const recipients = await pool.query(
    `SELECT DISTINCT u.id FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.status = 'Active'
       AND (
         (r.slug IN ('inventory_staff', 'branch_manager') AND u.branch_id = $1)
         OR r.slug = 'operating_manager'
       )`,
    [destinationBranchId]
  );
  const linesLabel = Number(lineCount) > 1 ? `${lineCount} products` : productName;
  const qtyLabel = totalQuantity != null ? `, ${totalQuantity} units` : '';
  const message = `Transfer ${transferRef} (${linesLabel}${qtyLabel}) was received and destination stock was updated.`
    + deliveryContextBits({
      sourceBranchName,
      destinationBranchName,
      deliveryDate,
      deliveryStatus: 'Delivered',
    });
  await Promise.all(
    recipients.rows.map((row) =>
      insertNotificationOnce(pool, {
        userId: row.id,
        title: 'Transfer completed',
        message,
        category: 'Transfer',
        relatedEntity: 'transfer',
        relatedId: transferId,
      })
    )
  );
}
