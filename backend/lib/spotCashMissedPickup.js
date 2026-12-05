/**
 * Spot Cash missed-pickup handling.
 * Flags unclosed awaiting_pickup invoices after Manila EOD — never auto-cancels.
 * BM may reassign, schedule next day, or void with a documented note.
 */
import { ApplyError } from './syncErrors.js';
import { AUDIT_STATUS, writeAuditLog } from './auditLog.js';
import { manilaDateString } from './sawCollection.js';
import { cancelSpotCashSaleForUnpaidVisit } from './spotCashPayment.js';
import { insertUserNotification } from './creditInvestigationNotifications.js';

export const SPOT_CASH_MISSED_SETTING_KEY = 'spot_cash_missed_pickup';
export const DEFAULT_BM_RESPONSE_DAYS = 2;
export const LATE_REASONS = new Set([
  'not_assigned',
  'collector_unavailable',
  'route_overload',
  'other',
]);

function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function addManilaDays(isoDate, days) {
  const [y, m, d] = String(isoDate).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + Number(days || 0), 12));
  return dt.toISOString().slice(0, 10);
}

export async function loadSpotCashMissedSettings(db) {
  try {
    const result = await db.query(
      `SELECT setting_value FROM system_settings WHERE setting_key = $1`,
      [SPOT_CASH_MISSED_SETTING_KEY]
    );
    if (!result.rows.length) return { bm_response_days: DEFAULT_BM_RESPONSE_DAYS };
    const raw = result.rows[0].setting_value;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const days = Number(parsed?.bm_response_days);
    return {
      bm_response_days: Number.isInteger(days) && days >= 1 && days <= 30
        ? days
        : DEFAULT_BM_RESPONSE_DAYS,
    };
  } catch {
    return { bm_response_days: DEFAULT_BM_RESPONSE_DAYS };
  }
}

export function requireLateNote({ note, lateReason }) {
  const text = String(note || '').trim();
  if (!text) {
    throw new ApplyError('A note is required for this Spot Cash action.', 400);
  }
  const reason = String(lateReason || '').trim();
  if (!LATE_REASONS.has(reason)) {
    throw new ApplyError(
      'late_reason must be not_assigned, collector_unavailable, route_overload, or other.',
      400
    );
  }
  return { note: text, lateReason: reason };
}

export async function insertSpotCashPickupNote(client, {
  invoiceId,
  action,
  note,
  lateReason = null,
  createdBy = null,
  meta = null,
}) {
  const result = await client.query(
    `INSERT INTO spot_cash_pickup_notes (
       sales_invoices_id, action, late_reason, note, meta_json, created_by
     ) VALUES ($1, $2, $3, $4, $5::jsonb, $6)
     RETURNING note_id, created_at`,
    [
      invoiceId,
      action,
      lateReason,
      note,
      meta ? JSON.stringify(meta) : null,
      createdBy,
    ]
  );
  return result.rows[0];
}

async function notifyBranchManagers(pool, { branchId, title, message, relatedId }) {
  const managers = await pool.query(
    `SELECT u.id
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.status = 'Active'
       AND r.slug = 'branch_manager'
       AND u.branch_id = $1`,
    [branchId]
  );
  await Promise.all(
    managers.rows.map((row) =>
      insertUserNotification(pool, {
        userId: row.id,
        title,
        message,
        category: 'Spot Cash',
        relatedEntity: 'sales_invoice',
        relatedId,
      })
    )
  );
}

async function notifyOperatingManagers(pool, { title, message, relatedId }) {
  const managers = await pool.query(
    `SELECT u.id
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.status = 'Active'
       AND r.slug = 'operating_manager'`
  );
  await Promise.all(
    managers.rows.map((row) =>
      insertUserNotification(pool, {
        userId: row.id,
        title,
        message,
        category: 'Spot Cash',
        relatedEntity: 'sales_invoice',
        relatedId,
      })
    )
  );
}

/**
 * Classify an awaiting_pickup invoice for missed flagging as of asOf (Manila date).
 * Returns null when still same-day / already settled / already flagged.
 */
export function classifyMissedSpotCashPickup(row, asOf) {
  if (!row) return null;
  if (String(row.spot_cash_settlement || '') !== 'awaiting_pickup') return null;
  if (String(row.status || '') === 'Cancelled') return null;
  if (row.spot_cash_missed_kind) return null; // already flagged — idempotent

  const saleDay = String(row.invoices_date || row.due_date || '').slice(0, 10);
  const visitDay = row.visit_scheduled_date
    ? String(row.visit_scheduled_date).slice(0, 10)
    : null;
  const visitStatus = row.visit_status || null;
  const hasVisit = row.spot_cash_pickup_visit_id != null || row.visit_id != null;

  if (hasVisit) {
    if (visitStatus === 'Completed') return null;
    const day = visitDay || saleDay;
    if (!day || day >= asOf) return null;
    return { kind: 'assigned_not_closed', delay_fault: 'ops' };
  }

  if (!saleDay || saleDay >= asOf) return null;
  return { kind: 'unassigned', delay_fault: 'ops' };
}

/**
 * Idempotent end-of-day flagger. Never cancels. Sets delay_fault=ops.
 */
export async function flagMissedSpotCashPickups(pool, { asOfDate = null } = {}) {
  const asOf = asOfDate || manilaDateString();
  const settings = await loadSpotCashMissedSettings(pool);
  const bmDue = addManilaDays(asOf, settings.bm_response_days);

  const candidates = await pool.query(
    `SELECT si.sales_invoices_id,
            si.invoice_number,
            si.branch_id,
            si.customer_id,
            si.status,
            si.spot_cash_settlement,
            si.spot_cash_pickup_visit_id,
            si.spot_cash_missed_kind,
            si.invoices_date::text AS invoices_date,
            si.due_date::text AS due_date,
            si.total_amount::float AS total_amount,
            fv.visit_id,
            fv.status AS visit_status,
            fv.scheduled_date::text AS visit_scheduled_date,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), 'Customer') AS customer_name
     FROM sales_invoices si
     JOIN customers c ON c.customer_id = si.customer_id
     LEFT JOIN field_visits fv ON fv.visit_id = si.spot_cash_pickup_visit_id
     WHERE si.pay_type = 'full'
       AND si.spot_cash_settlement = 'awaiting_pickup'
       AND si.status IN ('Confirmed', 'Pending Review')
       AND si.spot_cash_missed_kind IS NULL`
  );

  const flagged = [];
  for (const row of candidates.rows) {
    const classified = classifyMissedSpotCashPickup(row, asOf);
    if (!classified) continue;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query(
        `SELECT sales_invoices_id, spot_cash_missed_kind, spot_cash_settlement, status
         FROM sales_invoices
         WHERE sales_invoices_id = $1
         FOR UPDATE`,
        [row.sales_invoices_id]
      );
      const inv = locked.rows[0];
      if (!inv || inv.spot_cash_missed_kind || inv.spot_cash_settlement !== 'awaiting_pickup') {
        await client.query('ROLLBACK');
        continue;
      }

      await client.query(
        `UPDATE sales_invoices
         SET spot_cash_missed_kind = $2,
             spot_cash_missed_at = CURRENT_TIMESTAMP,
             delay_fault = $3,
             spot_cash_bm_due_date = $4::date,
             updated_at = CURRENT_TIMESTAMP
         WHERE sales_invoices_id = $1`,
        [row.sales_invoices_id, classified.kind, classified.delay_fault, bmDue]
      );

      await insertSpotCashPickupNote(client, {
        invoiceId: row.sales_invoices_id,
        action: 'flag_missed',
        note: classified.kind === 'unassigned'
          ? `Missed Spot Cash pickup flagged: no collector assigned by end of ${asOf}.`
          : `Missed Spot Cash pickup flagged: assigned visit not closed by end of ${asOf}.`,
        lateReason: classified.kind === 'unassigned' ? 'not_assigned' : 'collector_unavailable',
        createdBy: null,
        meta: { asOf, kind: classified.kind },
      });

      await client.query('COMMIT');
      flagged.push({
        invoiceId: row.sales_invoices_id,
        invoiceNumber: row.invoice_number,
        branchId: row.branch_id,
        customerName: row.customer_name,
        kind: classified.kind,
        amount: money(row.total_amount),
      });
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { /* ignore */ }
      console.error('[spotCashMissedPickup] flag failed', row.sales_invoices_id, err.message);
    } finally {
      client.release();
    }
  }

  for (const item of flagged) {
    try {
      await notifyBranchManagers(pool, {
        branchId: item.branchId,
        title: 'Missed Spot Cash pickup',
        message: `${item.invoiceNumber} · ${item.customerName} · ₱${item.amount.toFixed(2)} (${item.kind.replace(/_/g, ' ')}). Open Missed Spot Cash pickups.`,
        relatedId: item.invoiceId,
      });
    } catch (err) {
      console.warn('[spotCashMissedPickup] BM notify failed:', err.message);
    }
  }

  return {
    asOf,
    bm_response_days: settings.bm_response_days,
    flaggedCount: flagged.length,
    flagged,
  };
}

/**
 * Escalate flagged items past bm due date to Operating Manager. Idempotent.
 */
export async function escalateOverdueMissedSpotCash(pool, { asOfDate = null } = {}) {
  const asOf = asOfDate || manilaDateString();
  const due = await pool.query(
    `SELECT si.sales_invoices_id,
            si.invoice_number,
            si.branch_id,
            si.total_amount::float AS total_amount,
            si.spot_cash_missed_kind,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), 'Customer') AS customer_name,
            b.name AS branch_name
     FROM sales_invoices si
     JOIN customers c ON c.customer_id = si.customer_id
     JOIN branches b ON b.id = si.branch_id
     WHERE si.spot_cash_settlement = 'awaiting_pickup'
       AND si.spot_cash_missed_kind IS NOT NULL
       AND si.spot_cash_escalated_at IS NULL
       AND si.spot_cash_bm_due_date IS NOT NULL
       AND si.spot_cash_bm_due_date < $1::date
       AND si.status IN ('Confirmed', 'Pending Review')`,
    [asOf]
  );

  const escalated = [];
  for (const row of due.rows) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const upd = await client.query(
        `UPDATE sales_invoices
         SET spot_cash_escalated_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE sales_invoices_id = $1
           AND spot_cash_escalated_at IS NULL
           AND spot_cash_settlement = 'awaiting_pickup'
         RETURNING sales_invoices_id`,
        [row.sales_invoices_id]
      );
      if (!upd.rows.length) {
        await client.query('ROLLBACK');
        continue;
      }
      await insertSpotCashPickupNote(client, {
        invoiceId: row.sales_invoices_id,
        action: 'escalate_om',
        note: `Escalated to Operations Manager — BM response deadline passed (${asOf}).`,
        lateReason: 'other',
        createdBy: null,
        meta: { asOf },
      });
      await client.query('COMMIT');
      escalated.push(row);
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { /* ignore */ }
      console.error('[spotCashMissedPickup] escalate failed', row.sales_invoices_id, err.message);
    } finally {
      client.release();
    }
  }

  for (const row of escalated) {
    try {
      await notifyOperatingManagers(pool, {
        title: 'Spot Cash missed pickup escalated',
        message: `${row.branch_name}: ${row.invoice_number} · ${row.customer_name} still awaiting pickup after BM deadline.`,
        relatedId: row.sales_invoices_id,
      });
    } catch (err) {
      console.warn('[spotCashMissedPickup] OM notify failed:', err.message);
    }
  }

  return { asOf, escalatedCount: escalated.length, escalated };
}

export async function assertSpotCashGoodsReleaseAllowed(client, invoiceId) {
  const result = await client.query(
    `SELECT sales_invoices_id, invoice_number, pay_type, spot_cash_settlement, goods_released_at, status
     FROM sales_invoices
     WHERE sales_invoices_id = $1
     FOR UPDATE`,
    [invoiceId]
  );
  const inv = result.rows[0];
  if (!inv) throw new ApplyError('Invoice not found.', 404);
  if (String(inv.pay_type || '').toLowerCase() !== 'full') {
    return inv; // not Spot Cash — no gate
  }
  if (inv.spot_cash_settlement == null) {
    return inv; // non Spot Cash full sale
  }
  const settled = ['collected', 'gcash_recorded'].includes(String(inv.spot_cash_settlement));
  if (!settled) {
    throw new ApplyError(
      'Spot Cash goods cannot be released until payment is collected (or GCash recorded).',
      409
    );
  }
  return inv;
}

export async function markSpotCashGoodsReleased(client, {
  invoiceId,
  actorUserId,
  note,
  lateReason = 'other',
}) {
  const { note: noteText, lateReason: reason } = requireLateNote({ note, lateReason });
  const inv = await assertSpotCashGoodsReleaseAllowed(client, invoiceId);
  if (inv.goods_released_at) {
    return { alreadyReleased: true, invoiceId: inv.sales_invoices_id, invoiceNumber: inv.invoice_number };
  }
  await client.query(
    `UPDATE sales_invoices
     SET goods_released_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
     WHERE sales_invoices_id = $1`,
    [invoiceId]
  );
  await insertSpotCashPickupNote(client, {
    invoiceId,
    action: 'release_goods',
    note: noteText,
    lateReason: reason,
    createdBy: actorUserId,
  });
  return { alreadyReleased: false, invoiceId: inv.sales_invoices_id, invoiceNumber: inv.invoice_number };
}

/**
 * Move or create pickup visit; allows next-day for missed items.
 * force=true reassigns away from another collector's Pending visit.
 */
export async function reassignOrScheduleMissedSpotCash(pool, {
  invoiceId,
  collectorId,
  scheduledDate,
  actorUserId,
  note,
  lateReason,
  action = 'reassign',
  ipAddress = '127.0.0.1',
}) {
  const { note: noteText, lateReason: reason } = requireLateNote({ note, lateReason });
  const date = scheduledDate || manilaDateString();
  const today = manilaDateString();
  if (date < today) {
    throw new ApplyError('Pickup date cannot be in the past.', 400);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const invRes = await client.query(
      `SELECT si.sales_invoices_id, si.invoice_number, si.customer_id, si.branch_id,
              si.spot_cash_settlement, si.spot_cash_pickup_visit_id, si.spot_cash_missed_kind,
              si.delay_fault, si.status, si.pay_type,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), 'Customer') AS customer_name
       FROM sales_invoices si
       JOIN customers c ON c.customer_id = si.customer_id
       WHERE si.sales_invoices_id = $1
       FOR UPDATE OF si`,
      [invoiceId]
    );
    const inv = invRes.rows[0];
    if (!inv) throw new ApplyError('Invoice not found.', 404);
    if (String(inv.pay_type || '').toLowerCase() !== 'full' || inv.spot_cash_settlement !== 'awaiting_pickup') {
      throw new ApplyError('Only Spot Cash invoices awaiting pickup can be reassigned.', 400);
    }
    if (String(inv.status || '') === 'Cancelled') {
      throw new ApplyError('Invoice is already cancelled.', 409);
    }

    // Close/repoint prior Pending spot visit so another collector can take it.
    if (inv.spot_cash_pickup_visit_id) {
      await client.query(
        `UPDATE field_visits
         SET status = 'Completed',
             visit_outcome = 'Rescheduled',
             visit_remarks = $2,
             visited_at = COALESCE(visited_at, CURRENT_TIMESTAMP),
             updated_at = CURRENT_TIMESTAMP
         WHERE visit_id = $1
           AND status = 'Pending'
           AND sales_invoice_id = $3`,
        [
          inv.spot_cash_pickup_visit_id,
          `BM ${action}: moved pickup to ${date}. ${noteText}`.slice(0, 500),
          invoiceId,
        ]
      );
      await client.query(
        `UPDATE sales_invoices
         SET spot_cash_pickup_visit_id = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE sales_invoices_id = $1`,
        [invoiceId]
      );
    }

    // Delete any other Pending visit for this invoice (safety).
    await client.query(
      `DELETE FROM field_visits
       WHERE sales_invoice_id = $1
         AND status = 'Pending'
         AND visit_type = 'Collection'`,
      [invoiceId]
    );

    const ins = await client.query(
      `INSERT INTO field_visits (
         customer_id, user_id, visit_type, scheduled_date, status, sales_invoice_id
       ) VALUES ($1, $2, 'Collection', $3::date, 'Pending', $4)
       RETURNING visit_id, status, scheduled_date::text AS scheduled_date`,
      [inv.customer_id, collectorId, date, invoiceId]
    );
    const visit = ins.rows[0];

    await client.query(
      `UPDATE sales_invoices
       SET spot_cash_pickup_visit_id = $1,
           delay_fault = COALESCE(delay_fault, 'ops'),
           updated_at = CURRENT_TIMESTAMP
       WHERE sales_invoices_id = $2`,
      [visit.visit_id, invoiceId]
    );

    await insertSpotCashPickupNote(client, {
      invoiceId,
      action,
      note: noteText,
      lateReason: reason,
      createdBy: actorUserId,
      meta: { collectorId, scheduledDate: date, visitId: visit.visit_id },
    });

    await writeAuditLog(client, {
      userId: actorUserId,
      userName: null,
      roleName: null,
      module: 'Collections and Payments',
      activity: action === 'schedule_next_day' ? 'Schedule Spot Cash next day' : 'Reassign Spot Cash pickup',
      action: action === 'schedule_next_day' ? 'Schedule Spot Cash next day' : 'Reassign Spot Cash pickup',
      description: `${inv.invoice_number} → collector ${collectorId} on ${date}`.slice(0, 150),
      status: AUDIT_STATUS.UPDATED,
      ipAddress,
      affectedRecord: `sales_invoices:${invoiceId}`,
      branchId: inv.branch_id,
    });

    await client.query('COMMIT');
    return {
      ok: true,
      visit_id: visit.visit_id,
      scheduledDate: visit.scheduled_date,
      invoice_number: inv.invoice_number,
      customer_id: inv.customer_id,
      customer_name: inv.customer_name,
      branch_id: inv.branch_id,
    };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
}

export async function voidMissedSpotCashSale(pool, {
  invoiceId,
  actorUserId,
  note,
  lateReason,
  ipAddress = '127.0.0.1',
}) {
  const { note: noteText, lateReason: reason } = requireLateNote({ note, lateReason });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const invRes = await client.query(
      `SELECT sales_invoices_id, invoice_number, spot_cash_pickup_visit_id, spot_cash_settlement,
              branch_id, customer_id, status
       FROM sales_invoices
       WHERE sales_invoices_id = $1
       FOR UPDATE`,
      [invoiceId]
    );
    const inv = invRes.rows[0];
    if (!inv) throw new ApplyError('Invoice not found.', 404);
    if (inv.spot_cash_settlement !== 'awaiting_pickup') {
      throw new ApplyError('Only awaiting Spot Cash pickups can be voided this way.', 400);
    }

    let visitId = inv.spot_cash_pickup_visit_id;
    if (!visitId) {
      // Create a short-lived visit link so cancel helper can reverse stock/charge.
      const visit = await client.query(
        `INSERT INTO field_visits (
           customer_id, user_id, visit_type, scheduled_date, status, sales_invoice_id
         ) VALUES ($1, $2, 'Collection', $3::date, 'Pending', $4)
         RETURNING visit_id`,
        [inv.customer_id, actorUserId, manilaDateString(), invoiceId]
      );
      visitId = visit.rows[0].visit_id;
      await client.query(
        `UPDATE sales_invoices
         SET spot_cash_pickup_visit_id = $1, updated_at = CURRENT_TIMESTAMP
         WHERE sales_invoices_id = $2`,
        [visitId, invoiceId]
      );
    }

    await client.query(
      `UPDATE sales_invoices
       SET delay_fault = 'ops',
           updated_at = CURRENT_TIMESTAMP
       WHERE sales_invoices_id = $1`,
      [invoiceId]
    );

    const cancelled = await cancelSpotCashSaleForUnpaidVisit(client, {
      visitId,
      actorUserId,
      reason: `BM void (ops): ${noteText}`,
      delayFault: 'ops',
    });

    await client.query(
      `UPDATE field_visits
       SET status = 'Completed',
           visit_outcome = 'No Payment',
           visit_remarks = $2,
           visited_at = COALESCE(visited_at, CURRENT_TIMESTAMP),
           updated_at = CURRENT_TIMESTAMP
       WHERE visit_id = $1`,
      [visitId, `BM void: ${noteText}`.slice(0, 500)]
    );

    await insertSpotCashPickupNote(client, {
      invoiceId,
      action: 'void',
      note: noteText,
      lateReason: reason,
      createdBy: actorUserId,
      meta: { cancelled },
    });

    await writeAuditLog(client, {
      userId: actorUserId,
      userName: null,
      roleName: null,
      module: 'Sales',
      activity: 'Void missed Spot Cash sale',
      action: 'Void missed Spot Cash sale',
      description: `${inv.invoice_number} voided by BM`.slice(0, 150),
      status: AUDIT_STATUS.REJECTED,
      ipAddress,
      affectedRecord: `sales_invoices:${invoiceId}`,
      branchId: inv.branch_id,
    });

    await client.query('COMMIT');
    return cancelled;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
}

/** Pure helpers exported for tests */
export const __test = {
  addManilaDays,
  money,
};
