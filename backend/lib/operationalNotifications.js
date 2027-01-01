import { insertUserNotification } from './creditInvestigationNotifications.js';
import { manilaDateString } from './sawCollection.js';
import {
  upsertOpenOperationalAlert,
  resolveAlertsBySourceKey,
} from './operationalAlerts.js';
import { APPROVAL_DEADLINE_TYPES, loadApprovalDeadlines } from './alertAgingPolicies.js';
import { syncOverdueMonitoring } from './collectionFollowUp.js';

function guard(label, work) {
  return async (...args) => {
    try {
      await work(...args);
    } catch (err) {
      console.error(`[Notifications] ${label}:`, err.message);
    }
  };
}

async function claimDedup(pool, key) {
  const result = await pool.query(
    `INSERT INTO notification_dedup (dedup_key)
     VALUES ($1)
     ON CONFLICT DO NOTHING
     RETURNING dedup_key`,
    [key]
  );
  return result.rows.length > 0;
}

function scheduleMessage(visitType, scheduledDate, customerNames) {
  const names = customerNames.slice(0, 8);
  const extra = customerNames.length > names.length
    ? ` and ${customerNames.length - names.length} more`
    : '';
  const kind = visitType === 'Sales' ? 'sales' : 'collection';
  return `You have ${customerNames.length} ${kind} visit${customerNames.length === 1 ? '' : 's'} on ${scheduledDate}: ${names.join(', ')}${extra}.`;
}

export const notifyScheduleAssigned = guard('schedule', async (pool, {
  userId,
  scheduledDate,
  visitType,
  customerNames,
}) => {
  const names = (customerNames || []).map((name) => String(name || '').trim()).filter(Boolean);
  if (!userId || !names.length || !scheduledDate) return;

  const kind = visitType === 'Sales' ? 'Sales' : 'Collection';
  const label = kind === 'Sales' ? 'sales' : 'collection';
  const isCollection = kind === 'Collection';
  const message = isCollection
    ? `Today's route has been published. You have ${names.length} assigned stop${names.length === 1 ? '' : 's'} (${scheduledDate}): ${names.slice(0, 8).join(', ')}${names.length > 8 ? ` and ${names.length - 8} more` : ''}.`
    : `${names.length} ${label} visit${names.length === 1 ? '' : 's'} added to your schedule for ${scheduledDate}: ${names.slice(0, 8).join(', ')}${names.length > 8 ? ` and ${names.length - 8} more` : ''}.`;
  await insertUserNotification(pool, {
    userId,
    title: isCollection ? "Today's route published" : `${kind} schedule assigned`,
    message,
    category: 'Schedule',
  });
});

export const notifyAreaScheduleAssigned = guard('area schedule', async (pool, {
  userId,
  workDate,
  areaName,
}) => {
  if (!userId || !workDate || !areaName) return;
  await insertUserNotification(pool, {
    userId,
    title: 'Area assignment scheduled',
    message: `Your Branch Head assigned you to canvass ${areaName} on ${workDate}.`,
    category: 'Schedule',
  });
});

export const notifyTodaysSchedules = guard('schedule sweep', async (pool) => {
  const today = manilaDateString();
  const result = await pool.query(
    `SELECT
       fv.user_id,
       fv.visit_type,
       fv.scheduled_date::text AS scheduled_date,
       COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), 'Customer') AS customer_name
     FROM field_visits fv
     JOIN customers c ON c.customer_id = fv.customer_id
     JOIN users u ON u.id = fv.user_id
     JOIN roles r ON r.role_id = u.role_id
     WHERE fv.status = 'Pending'
       AND fv.scheduled_date = $1::date
       AND u.status = 'Active'
       AND (
         (r.slug = 'collector' AND fv.visit_type = 'Collection')
         OR (r.slug = 'sales_staff' AND fv.visit_type = 'Sales')
       )
     ORDER BY fv.user_id, fv.visit_id`,
    [today]
  );

  const groups = new Map();
  for (const row of result.rows) {
    const key = `${row.user_id}:${row.scheduled_date}:${row.visit_type}`;
    if (!groups.has(key)) {
      groups.set(key, {
        userId: row.user_id,
        scheduledDate: row.scheduled_date,
        visitType: row.visit_type,
        customerNames: [],
      });
    }
    groups.get(key).customerNames.push(row.customer_name);
  }

  for (const group of groups.values()) {
    const dedupKey = `schedule-digest:${group.userId}:${group.scheduledDate}:${group.visitType}`;
    const fresh = await claimDedup(pool, dedupKey);
    if (!fresh) continue;
    const kind = group.visitType === 'Sales' ? 'Sales' : 'Collection';
    await insertUserNotification(pool, {
      userId: group.userId,
      title: `${kind} schedule assigned`,
      message: scheduleMessage(kind, group.scheduledDate, group.customerNames),
      category: 'Schedule',
    });
  }
});

export const notifyStockThreshold = guard('stock threshold', async (pool, {
  branchId,
  productId,
  productName,
  previousAvailable,
  available,
  reorderLevel,
}) => {
  const prevRaw = Number(previousAvailable);
  const prev = Number.isFinite(prevRaw) ? prevRaw : Number.POSITIVE_INFINITY;
  const next = Number(available);
  const reorder = Number(reorderLevel) || 0;
  if (!Number.isFinite(next) || branchId == null) return;

  const crossedOut = prev > 0 && next <= 0;
  const crossedReorder = reorder > 0 && prev > reorder && next <= reorder && next > 0;
  const recoveredFromOut = prev <= 0 && next > 0;
  const stockoutKey = productId != null ? `stockout:${branchId}:${productId}` : null;

  // Stock recovered: close open stockout exception (preserve history; recurrence can open a new row).
  if (recoveredFromOut && stockoutKey) {
    await resolveAlertsBySourceKey(pool, stockoutKey, {
      resolutionNote: 'Auto-resolved: branch stock restored above zero.',
    });
  }

  if (!crossedOut && !crossedReorder) return;

  let name = productName;
  if (!name && productId) {
    const product = await pool.query(`SELECT name FROM products WHERE id = $1`, [productId]);
    name = product.rows[0]?.name || 'A product';
  }
  name = name || 'A product';

  // Critical stockout → operational alert for BM exception desk (deduped while Open).
  // Routine low-stock remains a warehouse notification only.
  if (crossedOut && stockoutKey) {
    await upsertOpenOperationalAlert(pool, {
      branchId,
      alertType: 'Inventory Stockout',
      severity: 'Critical',
      title: `${name} out of stock`,
      message: `${name} reached zero available units at this branch. Reorder level is ${reorder}.`,
      sourceKey: stockoutKey,
      entityType: 'product',
      entityId: productId,
      linkPath: 'branch-inventory',
    });
  }

  const staff = await pool.query(
    `SELECT u.id
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.status = 'Active'
       AND r.slug = 'inventory_staff'
       AND u.branch_id = $1`,
    [branchId]
  );
  if (!staff.rows.length) return;

  const title = crossedOut ? 'Inventory out of stock' : 'Inventory reached reorder level';
  const message = crossedOut
    ? `${name} is out of stock (0 units). Reorder level is ${reorder}.`
    : `${name} is at ${next} units, at or below the reorder level of ${reorder}.`;

  await Promise.all(staff.rows.map((row) => insertUserNotification(pool, {
    userId: row.id,
    title,
    message,
    category: 'Stock',
    relatedEntity: 'product',
    relatedId: productId,
  })));
});

export async function publishStockAlerts(pool, snapshots) {
  for (const snapshot of snapshots || []) {
    await notifyStockThreshold(pool, snapshot);
  }
}

/** Daily digest of SKUs already at/below reorder for warehouse staff (FR-36). */
export const notifyLowStockDigest = guard('stock digest', async (pool) => {
  const today = manilaDateString();
  const rows = await pool.query(
    `SELECT
       bi.branch_id,
       bi.product_id,
       p.name AS product_name,
       bi.available_stock,
       bi.reorder_level,
       b.name AS branch_name
     FROM branch_inventory bi
     JOIN products p ON p.id = bi.product_id
     JOIN branches b ON b.id = bi.branch_id
     WHERE COALESCE(p.status, 'Active') = 'Active'
       AND COALESCE(b.status, 'Active') = 'Active'
       AND (
         bi.available_stock <= 0
         OR (bi.reorder_level > 0 AND bi.available_stock <= bi.reorder_level)
       )
     ORDER BY bi.branch_id, bi.available_stock ASC, p.name`
  );
  if (!rows.rows.length) return;

  const byBranch = new Map();
  for (const row of rows.rows) {
    const branchId = Number(row.branch_id);
    if (!byBranch.has(branchId)) byBranch.set(branchId, []);
    byBranch.get(branchId).push(row);
  }

  for (const [branchId, items] of byBranch.entries()) {
    const staff = await pool.query(
      `SELECT u.id
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
       WHERE u.status = 'Active'
         AND r.slug = 'inventory_staff'
         AND u.branch_id = $1`,
      [branchId]
    );
    if (!staff.rows.length) continue;

    const fresh = await claimDedup(pool, `stock-digest:${today}:${branchId}`);
    if (!fresh) continue;

    const out = items.filter((item) => Number(item.available_stock) <= 0).length;
    const low = items.length - out;
    const sample = items.slice(0, 6).map((item) => {
      const qty = Number(item.available_stock) || 0;
      return `${item.product_name} (${qty})`;
    });
    const extra = items.length > sample.length ? ` and ${items.length - sample.length} more` : '';
    const title = out > 0 ? 'Daily inventory threshold alert' : 'Daily low-stock digest';
    const message = `${items[0].branch_name}: ${out} out of stock, ${low} at/below reorder. ${sample.join(', ')}${extra}.`;

    await Promise.all(staff.rows.map((row) => insertUserNotification(pool, {
      userId: row.id,
      title,
      message,
      category: 'Stock',
      relatedEntity: 'stock',
      relatedId: branchId,
    })));
  }
});

export const notifyOverdueAccounts = guard('overdue', async (pool) => {
  try {
    await syncOverdueMonitoring(pool);
  } catch (err) {
    console.error('[Notifications] overdue monitoring:', err.message);
  }
  const today = manilaDateString();
  const overdue = await pool.query(
    `SELECT
       c.customer_id,
       c.user_id,
       COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), 'Customer') AS customer_name,
       b.name AS branch_name,
       ca.outstanding_balance,
       MIN(si.due_date)::text AS due_date
     FROM customers c
     JOIN customer_activity ca ON ca.customer_id = c.customer_id
     JOIN sales_invoices si ON si.customer_id = c.customer_id
     LEFT JOIN branches b ON b.id = c.branch_id
     WHERE c.status = 'Active'
       AND ca.outstanding_balance > 0
       AND si.status IN ('Confirmed', 'Pending Review')
       AND si.due_date IS NOT NULL
       AND si.due_date < $1::date
     GROUP BY c.customer_id, c.user_id, c.first_name, c.last_name, b.name, ca.outstanding_balance
     ORDER BY ca.outstanding_balance DESC, MIN(si.due_date) ASC`,
    [today]
  );
  if (!overdue.rows.length) return;

  for (const row of overdue.rows) {
    if (!row.user_id) continue;
    const fresh = await claimDedup(pool, `overdue-customer:${row.customer_id}:${row.due_date}`);
    if (!fresh) continue;
    const balance = Number(row.outstanding_balance || 0).toLocaleString('en-PH', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    await insertUserNotification(pool, {
      userId: row.user_id,
      title: 'Payment overdue',
      message: `Your account is overdue since ${row.due_date}. Outstanding balance is ₱${balance}.`,
      category: 'Overdue',
    });
  }

  const managers = await pool.query(
    `SELECT u.id
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.status = 'Active'
       AND r.slug IN ('operating_manager', 'super_admin')`
  );
  if (!managers.rows.length) return;

  for (const row of overdue.rows) {
    const fresh = await claimDedup(pool, `overdue:${row.customer_id}:${row.due_date}`);
    if (!fresh) continue;
    const balance = Number(row.outstanding_balance || 0).toLocaleString('en-PH', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const title = 'Overdue customer account';
    const message = `${row.customer_name} at ${row.branch_name || 'a branch'} is overdue since ${row.due_date}. Outstanding balance is ₱${balance}.`;
    await Promise.all(managers.rows.map((manager) => insertUserNotification(pool, {
      userId: manager.id,
      title,
      message,
      category: 'Overdue',
      relatedEntity: 'customer',
      relatedId: row.customer_id,
    })));
  }

  // Compact daily summary for OM dashboards (FR-37 / FR-38)
  const digestFresh = await claimDedup(pool, `overdue-digest:${today}`);
  if (digestFresh) {
    const totalBalance = overdue.rows.reduce((sum, row) => sum + (Number(row.outstanding_balance) || 0), 0);
    const top = overdue.rows.slice(0, 5).map((row) => row.customer_name);
    const extra = overdue.rows.length > top.length ? ` and ${overdue.rows.length - top.length} more` : '';
    const totalFormatted = totalBalance.toLocaleString('en-PH', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const message = `${overdue.rows.length} overdue account${overdue.rows.length === 1 ? '' : 's'} totaling ₱${totalFormatted}. Top: ${top.join(', ')}${extra}.`;
    await Promise.all(managers.rows.map((manager) => insertUserNotification(pool, {
      userId: manager.id,
      title: 'Daily overdue accounts summary',
      message,
      category: 'Overdue',
      relatedEntity: 'overdue',
      relatedId: today,
    })));
  }
});

export const notifyCustomerUpcomingDues = guard('customer due dates', async (pool) => {
  const due = await pool.query(
    `SELECT si.sales_invoices_id,
            si.invoice_number,
            COALESCE(si.due_date, si.first_due_date)::text AS due_date,
            c.user_id,
            GREATEST(si.total_amount - COALESCE(paid.amount_paid, 0), 0) AS remaining
     FROM sales_invoices si
     JOIN customers c ON c.customer_id = si.customer_id
     LEFT JOIN (
       SELECT sales_id, SUM(payment_amount) AS amount_paid
       FROM credit_history
       WHERE sales_id IS NOT NULL
       GROUP BY sales_id
     ) paid ON paid.sales_id = si.sales_invoices_id
     WHERE c.user_id IS NOT NULL
       AND c.status = 'Active'
       AND si.status = 'Confirmed'
       AND COALESCE(si.due_date, si.first_due_date) BETWEEN CURRENT_DATE AND CURRENT_DATE + INTERVAL '3 days'
       AND GREATEST(si.total_amount - COALESCE(paid.amount_paid, 0), 0) > 0`
  );
  for (const row of due.rows) {
    const fresh = await claimDedup(pool, `due-soon:${row.sales_invoices_id}:${row.due_date}`);
    if (!fresh) continue;
    const remaining = Number(row.remaining || 0).toLocaleString('en-PH', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    await insertUserNotification(pool, {
      userId: row.user_id,
      title: 'Payment due soon',
      message: `Invoice ${row.invoice_number} is due on ${row.due_date}. Remaining balance is ₱${remaining}.`,
      category: 'Due',
    });
  }
});

export const clearOverdueDedup = guard('overdue clear', async (pool, customerId) => {
  if (!customerId) return;
  await pool.query(
    `DELETE FROM notification_dedup
     WHERE dedup_key LIKE $1 OR dedup_key LIKE $2`,
    [`overdue:${customerId}:%`, `overdue-customer:${customerId}:%`]
  );
});

export const notifyInvoicePendingReview = guard('invoice review', async (pool, {
  branchId,
  invoiceId = null,
  invoiceNumber,
  customerId,
  agentId,
}) => {
  if (branchId == null || !invoiceNumber) return;
  const agent = agentId
    ? await pool.query(
      `SELECT COALESCE(NULLIF(TRIM(CONCAT_WS(' ', first_name, last_name)), ''), 'A sales agent') AS agent_name
       FROM users WHERE id = $1`,
      [agentId]
    )
    : { rows: [] };
  const agentName = agent.rows[0]?.agent_name || 'A sales agent';
  const customer = await pool.query(
    `SELECT COALESCE(NULLIF(TRIM(CONCAT_WS(' ', first_name, last_name)), ''), 'Customer') AS customer_name
     FROM customers WHERE customer_id = $1`,
    [customerId]
  );
  const customerName = customer.rows[0]?.customer_name || 'a customer';
  const managers = await pool.query(
    `SELECT u.id
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.status = 'Active'
       AND r.slug = 'branch_manager'
       AND u.branch_id = $1`,
    [branchId]
  );
  const recipients = managers.rows.length
    ? managers.rows
    : (await pool.query(
      `SELECT u.id
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
       WHERE u.status = 'Active' AND r.slug = 'operating_manager'`
    )).rows;
  if (!recipients.length) return;
  await Promise.all(recipients.map((row) => insertUserNotification(pool, {
    userId: row.id,
    title: 'Sale waiting for review',
    message: `${agentName} logged invoice ${invoiceNumber} for ${customerName}. Open the Approval Center to confirm or reject it.`,
    category: 'Approval',
    relatedEntity: 'invoice',
    relatedId: invoiceId || invoiceNumber,
  })));
});

export const notifyInvoiceReviewDecision = guard('invoice decision', async (pool, {
  salesAgentId,
  invoiceId = null,
  invoiceNumber,
  status,
  reviewNote,
  reopenedRequest,
}) => {
  if (!salesAgentId || !invoiceNumber) return;
  const confirmed = status === 'Confirmed';
  const reason = reviewNote ? ` Reason: ${reviewNote}` : '';
  const reopen = reopenedRequest ? ' The purchase request is ready to log again.' : '';
  await insertUserNotification(pool, {
    userId: salesAgentId,
    title: confirmed ? 'Sale confirmed' : 'Sale rejected',
    message: confirmed
      ? `Your branch manager confirmed invoice ${invoiceNumber}.`
      : `Your branch manager rejected invoice ${invoiceNumber}.${reason} Stock was returned.${reopen}`,
    category: 'Invoice',
    relatedEntity: 'invoice',
    relatedId: invoiceNumber || invoiceId,
  });
});

export const notifyFarSubmittedToBranchManagers = guard('far submitted', async (pool, {
  branchId,
  reportId,
  areaName,
  workDate,
  salesAgentName,
}) => {
  if (branchId == null || !reportId) return;
  const managers = await pool.query(
    `SELECT u.id
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.status = 'Active'
       AND r.slug = 'branch_manager'
       AND u.branch_id = $1`,
    [branchId]
  );
  if (!managers.rows.length) return;
  const who = String(salesAgentName || 'A sales agent').trim() || 'A sales agent';
  const where = String(areaName || 'an assigned area').trim() || 'an assigned area';
  const when = workDate ? ` (${workDate})` : '';
  await Promise.all(managers.rows.map((row) => insertUserNotification(pool, {
    userId: row.id,
    title: 'Field report submitted',
    message: `${who} submitted a Field Activity Report for ${where}${when}.`,
    category: 'Field Report',
    relatedEntity: 'field_report',
    relatedId: reportId,
  })));
});

export const notifyFarReviewDecisionToSalesAgent = guard('far review decision', async (pool, {
  salesAgentId,
  reportId,
  reviewStatus,
  reviewNotes,
}) => {
  if (!salesAgentId || !reportId || !reviewStatus) return;
  const note = String(reviewNotes || '').trim();
  const notePart = note ? ` Note: ${note}` : '';
  await insertUserNotification(pool, {
    userId: salesAgentId,
    title: reviewStatus === 'Reviewed' ? 'Field report reviewed' : 'Field report needs follow-up',
    message: reviewStatus === 'Reviewed'
      ? `Your Field Activity Report #${reportId} was marked Reviewed.${notePart}`
      : `Your Field Activity Report #${reportId} was marked Needs Follow-up.${notePart}`,
    category: 'Field Report',
    relatedEntity: 'field_report',
    relatedId: reportId,
  });
});

export const notifyFarReopenedToSalesAgent = guard('far reopen edit', async (pool, {
  salesAgentId,
  reportId,
  reopenUntilIso,
}) => {
  if (!salesAgentId || !reportId) return;
  const until = reopenUntilIso ? ` until ${reopenUntilIso}` : '';
  await insertUserNotification(pool, {
    userId: salesAgentId,
    title: 'Field report reopened for edit',
    message: `Branch Manager reopened Field Activity Report #${reportId} for editing${until}.`,
    category: 'Field Report',
    relatedEntity: 'field_report',
    relatedId: reportId,
  });
});

/** Inform Operating Managers when a Branch Manager creates/edits/disables branch staff. */
export const notifyOmBranchUserChange = guard('bm user change', async (pool, {
  actorName,
  branchName,
  actionLabel,
  targetName,
  targetEmployeeId = null,
  targetUserId = null,
  branchId = null,
}) => {
  if (!actionLabel || !targetName) return;
  const managers = await pool.query(
    `SELECT u.id
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.status = 'Active'
       AND r.slug = 'operating_manager'`
  );
  if (!managers.rows.length) return;

  const who = actorName || 'Branch Manager';
  const branch = branchName || (branchId != null ? `branch #${branchId}` : 'their branch');
  const emp = targetEmployeeId ? ` (${targetEmployeeId})` : '';
  const title = `Branch staff ${String(actionLabel).toLowerCase()}`;
  const message = `${who} ${String(actionLabel).toLowerCase()} ${targetName}${emp} at ${branch}. Review User Management or Audit Logs.`;

  await Promise.all(managers.rows.map((row) => insertUserNotification(pool, {
    userId: row.id,
    title,
    message,
    category: 'User Management',
    relatedEntity: 'user',
    relatedId: targetUserId != null ? String(targetUserId) : null,
  })));
});

/**
 * Day summary for a collector's published Collection route on one Manila date.
 * Used by dashboard + route-complete notifications (FR-16 / FR-39).
 */
export async function loadCollectorRouteDaySummary(pool, { collectorId, scheduledDate }) {
  const date = scheduledDate || manilaDateString();
  const id = Number(collectorId);
  if (!Number.isFinite(id) || id <= 0) {
    return {
      scheduledDate: date,
      routePublished: false,
      routeComplete: false,
      stopsTotal: 0,
      stopsCompleted: 0,
      stopsRemaining: 0,
      collectionsCount: 0,
      amountCollected: 0,
      paidCollected: 0,
      earlySettled: 0,
      partial: 0,
      promiseToPay: 0,
      noCash: 0,
    };
  }

  const [visits, payments] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE status = 'Completed')::int AS completed,
         COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'Completed')::int AS remaining,
         COUNT(*) FILTER (
           WHERE status = 'Completed'
             AND LOWER(COALESCE(visit_outcome, '')) IN ('collected', 'paid')
         )::int AS paid_collected,
         COUNT(*) FILTER (
           WHERE status = 'Completed'
             AND (
               LOWER(COALESCE(visit_outcome, '')) = 'early settlement'
               OR LOWER(COALESCE(visit_outcome, '')) = 'settled in full'
             )
         )::int AS early_settled,
         COUNT(*) FILTER (
           WHERE status = 'Completed'
             AND LOWER(COALESCE(visit_outcome, '')) LIKE '%partial%'
         )::int AS partial,
         COUNT(*) FILTER (
           WHERE status = 'Completed'
             AND (
               LOWER(COALESCE(visit_outcome, '')) LIKE '%promise%'
             )
         )::int AS promise_to_pay,
         COUNT(*) FILTER (
           WHERE status = 'Completed'
             AND (
               LOWER(COALESCE(visit_outcome, '')) IN (
                 'no payment', 'customer unavailable', 'customer not available',
                 'rescheduled', 'other'
               )
               OR LOWER(COALESCE(visit_outcome, '')) LIKE '%refus%'
             )
         )::int AS no_cash
       FROM field_visits
       WHERE user_id = $1
         AND visit_type = 'Collection'
         AND scheduled_date = $2::date`,
      [id, date]
    ),
    pool.query(
      `SELECT COUNT(*)::int AS count, COALESCE(SUM(amount), 0)::float AS total
       FROM collection_payment
       WHERE collector_id = $1
         AND payment_date = $2::date
         AND status = 'Completed'`,
      [id, date]
    ),
  ]);

  const v = visits.rows[0] || {};
  const p = payments.rows[0] || {};
  const stopsTotal = Number(v.total) || 0;
  const stopsCompleted = Number(v.completed) || 0;
  const stopsRemaining = Number(v.remaining) || Math.max(0, stopsTotal - stopsCompleted);
  const routePublished = stopsTotal > 0;
  const routeComplete = routePublished && stopsRemaining === 0;

  return {
    scheduledDate: date,
    routePublished,
    routeComplete,
    stopsTotal,
    stopsCompleted,
    stopsRemaining,
    collectionsCount: Number(p.count) || 0,
    amountCollected: Number(p.total) || 0,
    paidCollected: Number(v.paid_collected) || 0,
    earlySettled: Number(v.early_settled) || 0,
    partial: Number(v.partial) || 0,
    promiseToPay: Number(v.promise_to_pay) || 0,
    noCash: Number(v.no_cash) || 0,
  };
}

export function buildRouteCompleteNotificationCopy({
  scheduledDate,
  stopsTotal,
  amountCollected,
  collectionsCount,
  collectorName = null,
}) {
  const dateLabel = scheduledDate || manilaDateString();
  const pesos = Number(amountCollected) || 0;
  const money = `₱${pesos.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const stops = Number(stopsTotal) || 0;
  const payments = Number(collectionsCount) || 0;
  const who = String(collectorName || '').trim() || 'Collector';

  return {
    collectorTitle: "Today's route complete",
    collectorMessage:
      `You finished all ${stops} assigned stop${stops === 1 ? '' : 's'} for ${dateLabel}. `
      + `${payments} collection${payments === 1 ? '' : 's'} recorded · ${money} collected. `
      + 'Review Collection History and Visit Outcomes, then you are done for today.',
    bmTitle: 'Collector route complete',
    bmMessage:
      `${who} finished today's collection route (${dateLabel}): `
      + `${stops} stop${stops === 1 ? '' : 's'} · ${payments} payment${payments === 1 ? '' : 's'} · ${money} collected.`,
  };
}

/**
 * When a collector's last Collection stop for the day closes, notify the collector
 * and branch managers once (FR-39 operational update). Safe to call after every stop.
 */
export const notifyRouteCompletedIfDone = guard('route complete', async (pool, {
  collectorId,
  branchId,
  scheduledDate,
  collectorName = null,
} = {}) => {
  const id = Number(collectorId);
  const date = scheduledDate || manilaDateString();
  if (!Number.isFinite(id) || id <= 0 || !date) return;

  const summary = await loadCollectorRouteDaySummary(pool, {
    collectorId: id,
    scheduledDate: date,
  });
  if (!summary.routeComplete) return;

  const dedupKey = `route-complete:${id}:${date}`;
  const fresh = await claimDedup(pool, dedupKey);
  if (!fresh) return;

  let displayName = collectorName;
  if (!displayName) {
    const nameRes = await pool.query(
      `SELECT COALESCE(
         NULLIF(TRIM(full_name), ''),
         NULLIF(TRIM(CONCAT_WS(' ', first_name, last_name)), ''),
         'Collector'
       ) AS display_name,
       branch_id
       FROM users WHERE id = $1`,
      [id]
    );
    displayName = nameRes.rows[0]?.display_name || 'Collector';
    if (branchId == null && nameRes.rows[0]?.branch_id != null) {
      branchId = nameRes.rows[0].branch_id;
    }
  }

  const copy = buildRouteCompleteNotificationCopy({
    scheduledDate: date,
    stopsTotal: summary.stopsTotal,
    amountCollected: summary.amountCollected,
    collectionsCount: summary.collectionsCount,
    collectorName: displayName,
  });

  await insertUserNotification(pool, {
    userId: id,
    title: copy.collectorTitle,
    message: copy.collectorMessage,
    category: 'Schedule',
    relatedEntity: 'field_visit',
    relatedId: `${id}:${date}`,
  });

  const bid = Number(branchId);
  if (!Number.isFinite(bid) || bid <= 0) return;

  const managers = await pool.query(
    `SELECT u.id
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.status = 'Active'
       AND r.slug = 'branch_manager'
       AND u.branch_id = $1`,
    [bid]
  );
  await Promise.all(
    managers.rows.map((row) =>
      insertUserNotification(pool, {
        userId: row.id,
        title: copy.bmTitle,
        message: copy.bmMessage,
        category: 'Schedule',
        relatedEntity: 'field_visit',
        relatedId: `${id}:${date}`,
      })
    )
  );
});

export const notifyOverdueApprovals = guard('approval deadlines', async (pool) => {
  const overdue = (await loadApprovalDeadlines(pool)).filter((item) => item.overdue);
  const activeKeys = [];
  const managers = overdue.length
    ? (await pool.query(
      `SELECT u.id FROM users u JOIN roles r ON r.role_id = u.role_id
       WHERE u.status = 'Active' AND r.slug = 'operating_manager'`
    )).rows
    : [];

  for (const item of overdue) {
    const meta = APPROVAL_DEADLINE_TYPES[item.type];
    const sourceKey = `approval-deadline:${item.type}:${item.id}:${item.deadline_at}`;
    activeKeys.push(sourceKey);
    const title = `Approval overdue: ${item.ref}`;
    const due = new Date(item.deadline_at).toLocaleString('en-PH', {
      timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short',
    });
    const message = `${meta.label} ${item.ref} passed its approval deadline on ${due}.`;
    if (item.branch_id != null) {
      await upsertOpenOperationalAlert(pool, {
        branchId: item.branch_id,
        alertType: 'Approval Deadline',
        severity: 'High',
        title,
        message,
        sourceKey,
        entityType: meta.entityType,
        entityId: item.id,
        linkPath: `/operating-manager/operations/approval-center?tab=${meta.tab}&highlight=${item.id}`,
      });
    }
    if (managers.length && await claimDedup(pool, sourceKey)) {
      await Promise.all(managers.map((manager) => insertUserNotification(pool, {
        userId: manager.id,
        title,
        message,
        category: 'Approval',
        relatedEntity: meta.entityType,
        relatedId: item.id,
      })));
    }
  }

  const stale = await pool.query(
    `SELECT source_key FROM operational_alerts
     WHERE status = 'Open' AND source_key LIKE 'approval-deadline:%'
       AND NOT (source_key = ANY($1::text[]))`,
    [activeKeys]
  );
  for (const row of stale.rows) await resolveAlertsBySourceKey(pool, row.source_key);
});

export function startOperationalNotificationSweep(pool) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await notifyTodaysSchedules(pool);
      await notifyLowStockDigest(pool);
      await notifyOverdueAccounts(pool);
      await notifyCustomerUpcomingDues(pool);
      await notifyOverdueApprovals(pool);
    } finally {
      running = false;
    }
  };
  run();
  const timer = setInterval(run, 15 * 60 * 1000);
  if (typeof timer.unref === 'function') timer.unref();
  return () => clearInterval(timer);
}
