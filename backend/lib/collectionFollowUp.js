/**
 * Collection follow-up (PTP / Not Available / BM review / dispute hold).
 * Does not change SAW weights (40/30/30) or auto-publish routes.
 */
import { manilaDateString } from './sawCollection.js';

export const FOLLOW_UP = {
  PTP: 'ptp',
  RETRY: 'retry',
  BM_REVIEW: 'bm_review',
  DISPUTE_HOLD: 'dispute_hold',
};

export const FOLLOW_UP_STATUS = {
  OPEN: 'open',
  KEPT: 'kept',
  BROKEN: 'broken',
  RESOLVED: 'resolved',
};

const DEFAULTS = {
  retryDays: 1,
  maxNotAvailable: 3,
  ptpGraceDays: 1,
  ptpMaxDaysAhead: 7,
};

export function parsePromiseFromRemarks(remarks = '') {
  const text = String(remarks || '');
  const dateMatch = text.match(/Promised pay date:\s*(\d{4}-\d{2}-\d{2})/i);
  const amountMatch = text.match(/Promised amount \(monthly\):\s*([0-9]+(?:\.[0-9]+)?)/i);
  return {
    promiseDate: dateMatch?.[1] || null,
    promisedAmount: amountMatch?.[1] != null ? Number(amountMatch[1]) : null,
  };
}

/** Next calendar date + N days (business-day approximation: skip Sat/Sun). */
export function addBusinessDays(isoDate, days) {
  const n = Math.max(0, Number(days) || 0);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || '')) || n === 0) {
    return String(isoDate || '').slice(0, 10) || null;
  }
  const [y, m, d] = String(isoDate).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12));
  let left = n;
  while (left > 0) {
    dt.setUTCDate(dt.getUTCDate() + 1);
    const dow = dt.getUTCDay(); // 0 Sun … 6 Sat
    if (dow !== 0 && dow !== 6) left -= 1;
  }
  return dt.toISOString().slice(0, 10);
}

export async function loadBranchFollowUpConfig(pool, branchId) {
  const bid = Number(branchId);
  if (!Number.isFinite(bid) || bid <= 0) return { ...DEFAULTS };
  try {
    const res = await pool.query(
      `SELECT collection_retry_days, collection_max_not_available,
              collection_ptp_grace_days, collection_ptp_max_days_ahead
       FROM branches WHERE id = $1`,
      [bid]
    );
    const row = res.rows[0];
    if (!row) return { ...DEFAULTS };
    return {
      retryDays: Number(row.collection_retry_days) > 0
        ? Number(row.collection_retry_days)
        : DEFAULTS.retryDays,
      maxNotAvailable: Number(row.collection_max_not_available) > 0
        ? Number(row.collection_max_not_available)
        : DEFAULTS.maxNotAvailable,
      ptpGraceDays: Number(row.collection_ptp_grace_days) >= 0
        ? Number(row.collection_ptp_grace_days)
        : DEFAULTS.ptpGraceDays,
      ptpMaxDaysAhead: Number(row.collection_ptp_max_days_ahead) > 0
        ? Number(row.collection_ptp_max_days_ahead)
        : DEFAULTS.ptpMaxDaysAhead,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function validatePromiseDate(promiseDate, {
  today = manilaDateString(),
  ptpMaxDaysAhead = DEFAULTS.ptpMaxDaysAhead,
} = {}) {
  const date = String(promiseDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { ok: false, message: 'Enter a valid promise date (YYYY-MM-DD).' };
  }
  if (date < today) {
    return { ok: false, message: 'Promise date cannot be in the past.' };
  }
  const max = addBusinessDays(today, 0); // start from today
  // Max ahead is calendar days for PTP window (spec: ptp_max_days_ahead).
  const [y, m, d] = today.split('-').map(Number);
  const limit = new Date(Date.UTC(y, m - 1, d + Number(ptpMaxDaysAhead), 12));
  const limitIso = limit.toISOString().slice(0, 10);
  if (date > limitIso) {
    return {
      ok: false,
      message: `Promise date must be within ${ptpMaxDaysAhead} days.`,
    };
  }
  void max;
  return { ok: true, promiseDate: date };
}

/**
 * Build follow-up fields for a No Payment outcome before FAR insert.
 */
export async function planFollowUpForOutcome(pool, {
  branchId,
  customerId,
  activityType,
  refusalReasonId = null,
  promiseDate = null,
  promisedAmount = null,
  outstanding = 0,
  today = manilaDateString(),
}) {
  const config = await loadBranchFollowUpConfig(pool, branchId);
  const activity = String(activityType || '').trim();

  if (activity === 'Promise to Pay') {
    const dateCheck = validatePromiseDate(promiseDate, {
      today,
      ptpMaxDaysAhead: config.ptpMaxDaysAhead,
    });
    if (!dateCheck.ok) return { ok: false, message: dateCheck.message };
    const amount = Number(promisedAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return { ok: false, message: 'Promised amount must be greater than zero.' };
    }
    if (amount - 0.009 > Number(outstanding || 0)) {
      return { ok: false, message: 'Promised amount cannot exceed outstanding balance.' };
    }
    return {
      ok: true,
      followUpReason: FOLLOW_UP.PTP,
      followUpStatus: FOLLOW_UP_STATUS.OPEN,
      promiseDate: dateCheck.promiseDate,
      promisedAmount: Math.round(amount * 100) / 100,
      nextVisitDate: dateCheck.promiseDate,
      notAvailableCount: null,
      toastMessage: `Next visit: ${dateCheck.promiseDate}`,
      config,
    };
  }

  if (activity === 'Customer Not Available') {
    const countRes = await pool.query(
      `SELECT not_available_count FROM collection_follow_up_counters WHERE customer_id = $1`,
      [customerId]
    );
    const prev = Number(countRes.rows[0]?.not_available_count) || 0;
    const nextCount = prev + 1;
    if (nextCount >= config.maxNotAvailable) {
      return {
        ok: true,
        followUpReason: FOLLOW_UP.BM_REVIEW,
        followUpStatus: FOLLOW_UP_STATUS.OPEN,
        promiseDate: null,
        promisedAmount: null,
        nextVisitDate: null,
        notAvailableCount: nextCount,
        toastMessage: 'Sent to Branch Manager for decision',
        bumpNotAvailable: true,
        config,
      };
    }
    const nextVisit = addBusinessDays(today, config.retryDays);
    return {
      ok: true,
      followUpReason: FOLLOW_UP.RETRY,
      followUpStatus: FOLLOW_UP_STATUS.OPEN,
      promiseDate: null,
      promisedAmount: null,
      nextVisitDate: nextVisit,
      notAvailableCount: nextCount,
      toastMessage: `Next visit: ${nextVisit}`,
      bumpNotAvailable: true,
      config,
    };
  }

  if (activity === 'Customer Refused' || activity === 'No Payment') {
    const dispute = String(refusalReasonId || '').toLowerCase() === 'disputes_amount'
      || /disputes amount/i.test(String(refusalReasonId || ''));
    return {
      ok: true,
      followUpReason: dispute ? FOLLOW_UP.DISPUTE_HOLD : FOLLOW_UP.BM_REVIEW,
      followUpStatus: FOLLOW_UP_STATUS.OPEN,
      promiseDate: null,
      promisedAmount: null,
      nextVisitDate: null,
      notAvailableCount: null,
      toastMessage: 'Sent to Branch Manager for decision',
      bumpNotAvailable: false,
      config,
    };
  }

  return {
    ok: true,
    followUpReason: null,
    followUpStatus: FOLLOW_UP_STATUS.OPEN,
    promiseDate: null,
    promisedAmount: null,
    nextVisitDate: null,
    notAvailableCount: null,
    toastMessage: null,
    bumpNotAvailable: false,
    config,
  };
}

export async function bumpNotAvailableCounter(client, customerId, salesInvoiceId = null) {
  await client.query(
    `INSERT INTO collection_follow_up_counters (customer_id, sales_invoice_id, not_available_count, updated_at)
     VALUES ($1, $2, 1, CURRENT_TIMESTAMP)
     ON CONFLICT (customer_id) DO UPDATE
       SET not_available_count = collection_follow_up_counters.not_available_count + 1,
           sales_invoice_id = COALESCE(EXCLUDED.sales_invoice_id, collection_follow_up_counters.sales_invoice_id),
           updated_at = CURRENT_TIMESTAMP`,
    [customerId, salesInvoiceId]
  );
}

/** Close prior open follow-ups so only the latest outcome drives SAW exclusion. */
export async function supersedeOpenFollowUps(client, customerId) {
  await client.query(
    `UPDATE field_activity_reports
     SET is_superseded = TRUE,
         updated_at = CURRENT_TIMESTAMP
     WHERE customer_id = $1
       AND follow_up_status = 'open'
       AND COALESCE(is_superseded, false) = false
       AND (
         follow_up_reason IN ('ptp', 'retry', 'bm_review', 'dispute_hold')
         OR activity_type IN (
           'Promise to Pay',
           'Follow-up',
           'Customer Not Available',
           'Customer Refused',
           'No Payment'
         )
       )`,
    [customerId]
  );
}

/**
 * Repair stale follow-up rows that break SAW / Waiting:
 * - supersede older open structured outcomes when a newer one exists
 * - backfill missing next_visit_date for open ptp/retry
 * - resolve orphan demo "Follow-up" FARs with no structured reason after a Collected visit
 */
export async function repairOpenFollowUpConsistency(pool, { asOfDate = null } = {}) {
  const asOf = asOfDate || manilaDateString();
  const summary = { supersededStale: 0, backfilledDates: 0, resolvedLegacyFollowUps: 0 };

  const stale = await pool.query(
    `UPDATE field_activity_reports older
     SET is_superseded = TRUE,
         updated_at = CURRENT_TIMESTAMP
     FROM field_activity_reports newer
     WHERE older.customer_id = newer.customer_id
       AND older.report_id <> newer.report_id
       AND older.created_at < newer.created_at
       AND COALESCE(older.is_superseded, false) = false
       AND older.follow_up_status = 'open'
       AND (
         older.follow_up_reason IN ('ptp', 'retry', 'bm_review', 'dispute_hold')
         OR older.activity_type IN (
           'Promise to Pay', 'Follow-up', 'Customer Not Available',
           'Customer Refused', 'No Payment'
         )
       )
       AND COALESCE(newer.is_superseded, false) = false
       AND newer.follow_up_status = 'open'
       AND newer.follow_up_reason IN ('ptp', 'retry', 'bm_review', 'dispute_hold')
     RETURNING older.report_id`
  );
  summary.supersededStale = stale.rowCount || 0;

  const needDates = await pool.query(
    `SELECT report_id, follow_up_reason, promise_date::text AS promise_date,
            (created_at AT TIME ZONE 'Asia/Manila')::date::text AS created_day
     FROM field_activity_reports
     WHERE follow_up_status = 'open'
       AND COALESCE(is_superseded, false) = false
       AND follow_up_reason IN ('ptp', 'retry')
       AND next_visit_date IS NULL`
  );
  for (const row of needDates.rows) {
    let next = null;
    if (row.follow_up_reason === FOLLOW_UP.PTP && row.promise_date) {
      next = String(row.promise_date).slice(0, 10);
    } else {
      next = addBusinessDays(row.created_day || asOf, DEFAULTS.retryDays);
    }
    if (!next) continue;
    await pool.query(
      `UPDATE field_activity_reports
       SET next_visit_date = $2::date,
           promise_date = COALESCE(promise_date, CASE WHEN follow_up_reason = 'ptp' THEN $2::date ELSE NULL END),
           not_available_count = COALESCE(not_available_count, CASE WHEN follow_up_reason = 'retry' THEN 1 ELSE NULL END),
           updated_at = CURRENT_TIMESTAMP
       WHERE report_id = $1`,
      [row.report_id, next]
    );
    summary.backfilledDates += 1;
  }

  const legacy = await pool.query(
    `UPDATE field_activity_reports far
     SET follow_up_status = $1,
         is_superseded = TRUE,
         updated_at = CURRENT_TIMESTAMP
     WHERE far.follow_up_status = 'open'
       AND COALESCE(far.is_superseded, false) = false
       AND far.follow_up_reason IS NULL
       AND far.activity_type = 'Follow-up'
       AND EXISTS (
         SELECT 1 FROM field_visits fv
         WHERE fv.customer_id = far.customer_id
           AND fv.status = 'Completed'
           AND fv.visit_outcome IN ('Collected', 'Partial', 'Early Settlement')
           AND fv.scheduled_date >= (far.created_at AT TIME ZONE 'Asia/Manila')::date
       )
     RETURNING far.report_id`,
    [FOLLOW_UP_STATUS.RESOLVED]
  );
  summary.resolvedLegacyFollowUps = legacy.rowCount || 0;

  return summary;
}

export async function resetFollowUpCountersOnPayment(client, customerId) {
  await client.query(
    `UPDATE collection_follow_up_counters
     SET not_available_count = 0, updated_at = CURRENT_TIMESTAMP
     WHERE customer_id = $1`,
    [customerId]
  );
  await client.query(
    `UPDATE field_activity_reports
     SET follow_up_status = $2,
         is_superseded = TRUE,
         updated_at = CURRENT_TIMESTAMP
     WHERE customer_id = $1
       AND follow_up_status = $3
       AND COALESCE(is_superseded, false) = false
       AND (
         follow_up_reason IN ('ptp', 'retry', 'bm_review', 'dispute_hold')
         OR activity_type IN (
           'Promise to Pay', 'Follow-up', 'Customer Not Available',
           'Customer Refused', 'No Payment'
         )
       )`,
    [customerId, FOLLOW_UP_STATUS.RESOLVED, FOLLOW_UP_STATUS.OPEN]
  );
}

/** Mark PTP kept when payment covers promised amount (or any payment on/after promise). */
export async function markPromiseKeptIfApplicable(client, customerId, paymentAmount) {
  const amount = Number(paymentAmount) || 0;
  if (amount <= 0) return;
  await client.query(
    `UPDATE field_activity_reports
     SET follow_up_status = $3
     WHERE customer_id = $1
       AND follow_up_reason = $2
       AND follow_up_status = $4
       AND COALESCE(is_superseded, false) = false
       AND (
         promised_amount IS NULL
         OR promised_amount <= 0
         OR $5 + 0.009 >= promised_amount
       )`,
    [customerId, FOLLOW_UP.PTP, FOLLOW_UP_STATUS.KEPT, FOLLOW_UP_STATUS.OPEN, amount]
  );
}

/** Flip open PTP past promise_date + grace to broken (call from SAW load). */
export async function markBrokenPromises(pool, { asOfDate, ptpGraceDays = DEFAULTS.ptpGraceDays } = {}) {
  const asOf = asOfDate || manilaDateString();
  const grace = Math.max(0, Number(ptpGraceDays) || 0);
  await pool.query(
    `UPDATE field_activity_reports
     SET follow_up_status = $2
     WHERE follow_up_reason = $3
       AND follow_up_status = $4
       AND COALESCE(is_superseded, false) = false
       AND promise_date IS NOT NULL
       AND (promise_date + ($5::int)) < $1::date`,
    [asOf, FOLLOW_UP_STATUS.BROKEN, FOLLOW_UP.PTP, FOLLOW_UP_STATUS.OPEN, grace]
  );
}

/**
 * Customer IDs that must stay out of SAW on asOfDate.
 * - open PTP/retry with next_visit_date > asOf
 * - open bm_review / dispute_hold (no next date)
 */
export async function loadSawExcludedCustomerIds(pool, customerIds, asOfDate) {
  const ids = (customerIds || []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (!ids.length) return new Set();
  const asOf = asOfDate || manilaDateString();
  // Only the latest open structured follow-up per customer drives exclusion.
  // Stale older rows (e.g. demo PTP with null next_visit_date) must not permanently hide them.
  const res = await pool.query(
    `SELECT customer_id
     FROM (
       SELECT DISTINCT ON (customer_id)
              customer_id, follow_up_reason, next_visit_date
       FROM field_activity_reports
       WHERE customer_id = ANY($1::int[])
         AND follow_up_status = 'open'
         AND COALESCE(is_superseded, false) = false
         AND follow_up_reason IN ('ptp', 'retry', 'bm_review', 'dispute_hold')
       ORDER BY customer_id, created_at DESC
     ) latest
     WHERE follow_up_reason IN ('bm_review', 'dispute_hold')
        OR next_visit_date IS NULL
        OR next_visit_date > $2::date`,
    [ids, asOf]
  );
  return new Set(res.rows.map((r) => Number(r.customer_id)));
}

/**
 * Open follow-up annotations for chips / BM waiting tab.
 */
export async function loadOpenFollowUpsByCustomer(pool, customerIds, asOfDate) {
  const ids = (customerIds || []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (!ids.length) return new Map();
  const asOf = asOfDate || manilaDateString();
  const res = await pool.query(
    `SELECT DISTINCT ON (customer_id)
       report_id, customer_id, activity_type, follow_up_reason, follow_up_status,
       promise_date::text AS promise_date, promised_amount, next_visit_date::text AS next_visit_date,
       not_available_count, remarks, photo, created_at
     FROM field_activity_reports
     WHERE customer_id = ANY($1::int[])
       AND follow_up_status IN ('open', 'broken')
       AND COALESCE(is_superseded, false) = false
       AND follow_up_reason IN ('ptp', 'retry', 'bm_review', 'dispute_hold')
     ORDER BY customer_id, created_at DESC`,
    [ids]
  );
  const map = new Map();
  for (const row of res.rows) {
    const next = row.next_visit_date ? String(row.next_visit_date).slice(0, 10) : null;
    let chip = null;
    if (row.follow_up_status === 'broken') chip = 'Broken promise';
    else if (row.follow_up_reason === 'ptp' && next && next <= asOf) chip = 'PTP due today';
    else if (row.follow_up_reason === 'ptp') chip = 'Promise to Pay';
    else if (row.follow_up_reason === 'retry') {
      // Always surface attempt count (waiting OR due today) so BM/collector see Retry n of 3.
      const n = Number(row.not_available_count) || 1;
      chip = `Retry (${n} of 3)`;
    } else if (row.follow_up_reason === 'bm_review') chip = 'Needs BM decision';
    else if (row.follow_up_reason === 'dispute_hold') chip = 'Dispute hold';
    map.set(Number(row.customer_id), { ...row, chip });
  }
  return map;
}

export async function listBmNeedsDecision(pool, { branchId, limit = 100 } = {}) {
  const res = await pool.query(
    `SELECT far.report_id, far.customer_id, far.activity_type, far.follow_up_reason,
            far.follow_up_status, far.promise_date::text AS promise_date,
            far.promised_amount, far.next_visit_date::text AS next_visit_date,
            far.not_available_count, far.remarks, far.photo, far.created_at,
            far.visit_id, far.user_id AS collector_id,
            far.acknowledged_by, far.acknowledged_at,
            c.customer_code,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name)), ''), 'Customer')
              AS customer_name,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.full_name, 'Collector')
              AS collector_name,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', ack.first_name, ack.last_name)), ''), ack.full_name)
              AS acknowledged_by_name,
            CASE WHEN far.acknowledged_at IS NULL THEN 'New' ELSE 'Acknowledged' END AS review_badge
     FROM field_activity_reports far
     JOIN customers c ON c.customer_id = far.customer_id
     LEFT JOIN users u ON u.id = far.user_id
     LEFT JOIN users ack ON ack.id = far.acknowledged_by
     WHERE far.follow_up_status = 'open'
       AND far.follow_up_reason IN ('bm_review', 'dispute_hold')
       AND COALESCE(far.is_superseded, false) = false
       AND ($1::int IS NULL OR c.branch_id = $1::int)
     ORDER BY
       CASE WHEN far.acknowledged_at IS NULL THEN 0 ELSE 1 END,
       far.created_at DESC
     LIMIT $2`,
    [branchId ?? null, limit]
  );
  return res.rows;
}

export async function listBmWaitingFollowUp(pool, {
  branchId,
  limit = 100,
  asOfDate = null,
} = {}) {
  const asOf = asOfDate || manilaDateString();
  const res = await pool.query(
    `SELECT far.report_id, far.customer_id, far.activity_type, far.follow_up_reason,
            far.next_visit_date::text AS next_visit_date, far.promise_date::text AS promise_date,
            far.promised_amount, far.not_available_count, far.remarks, far.created_at,
            far.user_id AS collector_id,
            c.customer_code,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name)), ''), 'Customer')
              AS customer_name,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.full_name, 'Collector')
              AS recorded_by_name
     FROM field_activity_reports far
     JOIN customers c ON c.customer_id = far.customer_id
     LEFT JOIN users u ON u.id = far.user_id
     WHERE far.follow_up_status = 'open'
       AND far.follow_up_reason IN ('ptp', 'retry')
       AND far.next_visit_date IS NOT NULL
       AND far.next_visit_date > $3::date
       AND COALESCE(far.is_superseded, false) = false
       AND ($1::int IS NULL OR c.branch_id = $1::int)
     ORDER BY far.next_visit_date ASC, far.created_at DESC
     LIMIT $2`,
    [branchId ?? null, limit, asOf]
  );
  return res.rows;
}

/**
 * BM acknowledges an open Needs-decision follow-up (submitted → acknowledged).
 */
export async function acknowledgeBmFollowUp(client, { reportId, actorUserId }) {
  const locked = await client.query(
    `SELECT report_id, customer_id, follow_up_reason, follow_up_status,
            acknowledged_by, acknowledged_at, user_id
     FROM field_activity_reports
     WHERE report_id = $1
     FOR UPDATE`,
    [reportId]
  );
  const row = locked.rows[0];
  if (!row) {
    const err = new Error('Follow-up outcome not found.');
    err.status = 404;
    throw err;
  }
  if (row.follow_up_status !== FOLLOW_UP_STATUS.OPEN
    || !['bm_review', 'dispute_hold'].includes(String(row.follow_up_reason || ''))) {
    const err = new Error('Only open Needs-decision follow-ups can be acknowledged.');
    err.status = 409;
    throw err;
  }
  if (row.acknowledged_at) {
    return {
      reportId: row.report_id,
      customerId: row.customer_id,
      alreadyAcknowledged: true,
      acknowledgedBy: row.acknowledged_by,
      acknowledgedAt: row.acknowledged_at,
    };
  }

  const updated = await client.query(
    `UPDATE field_activity_reports
     SET acknowledged_by = $2,
         acknowledged_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP,
         updated_by = $2
     WHERE report_id = $1
     RETURNING report_id, customer_id, acknowledged_by, acknowledged_at`,
    [reportId, actorUserId]
  );
  const out = updated.rows[0];

  // Legacy sync: mark linked operational alert as owned by acknowledging BM (no UI Assign).
  try {
    await client.query(
      `UPDATE operational_alerts
       SET assigned_to = $2,
           assigned_at = COALESCE(assigned_at, CURRENT_TIMESTAMP),
           updated_at = CURRENT_TIMESTAMP
       WHERE source_key = $1
         AND status = 'Open'
         AND (assigned_to IS NULL OR assigned_to <> $2)`,
      [`far:${reportId}`, actorUserId]
    );
  } catch { /* non-fatal */ }

  return {
    reportId: out.report_id,
    customerId: out.customer_id,
    alreadyAcknowledged: false,
    acknowledgedBy: out.acknowledged_by,
    acknowledgedAt: out.acknowledged_at,
  };
}

/**
 * BM resolves hold: set retry date (re-open as retry), or resolve hold.
 */
export async function resolveBmFollowUp(client, {
  reportId,
  actorUserId,
  action, // retry_date | reassign_note | hold
  retryDate = null,
  note = null,
  reassignCollectorId = null,
}) {
  const reasonNote = String(note || '').trim();
  if (!reasonNote) {
    const err = new Error('A note is required for Branch Manager follow-up decisions.');
    err.status = 400;
    throw err;
  }
  const locked = await client.query(
    `SELECT report_id, customer_id, follow_up_reason, follow_up_status,
            acknowledged_at, user_id AS collector_id
     FROM field_activity_reports
     WHERE report_id = $1
     FOR UPDATE`,
    [reportId]
  );
  const row = locked.rows[0];
  if (!row) {
    const err = new Error('Follow-up outcome not found.');
    err.status = 404;
    throw err;
  }
  if (row.follow_up_status !== 'open') {
    const err = new Error('This follow-up is no longer open.');
    err.status = 409;
    throw err;
  }
  if (!row.acknowledged_at) {
    const err = new Error('Acknowledge this item before saving a decision.');
    err.status = 400;
    throw err;
  }

  if (action === 'retry_date') {
    const date = String(retryDate || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const err = new Error('Provide a retry date (YYYY-MM-DD).');
      err.status = 400;
      throw err;
    }
    await client.query(
      `UPDATE field_activity_reports
       SET follow_up_reason = $2,
           next_visit_date = $3::date,
           remarks = TRIM(BOTH FROM COALESCE(remarks, '') || E'\nBM decision: retry on ' || $3::text || ' — ' || $4),
           updated_at = CURRENT_TIMESTAMP,
           updated_by = $5
       WHERE report_id = $1`,
      [reportId, FOLLOW_UP.RETRY, date, reasonNote, actorUserId]
    );
    return {
      reportId,
      action,
      nextVisitDate: date,
      customerId: row.customer_id,
      collectorId: row.collector_id,
    };
  }

  if (action === 'hold') {
    await client.query(
      `UPDATE field_activity_reports
       SET follow_up_reason = $2,
           next_visit_date = NULL,
           remarks = TRIM(BOTH FROM COALESCE(remarks, '') || E'\nBM decision: hold — ' || $3),
           updated_at = CURRENT_TIMESTAMP,
           updated_by = $4
       WHERE report_id = $1`,
      [reportId, FOLLOW_UP.DISPUTE_HOLD, reasonNote, actorUserId]
    );
    return {
      reportId,
      action,
      customerId: row.customer_id,
      collectorId: row.collector_id,
    };
  }

  // reassign_note — resolve open hold; BM still publishes manually (no auto-assign).
  const reassignId = reassignCollectorId != null && Number(reassignCollectorId) > 0
    ? Number(reassignCollectorId)
    : null;
  if (!reassignId) {
    const err = new Error('Select a collector for reassignment.');
    err.status = 400;
    throw err;
  }
  await client.query(
    `UPDATE field_activity_reports
     SET follow_up_status = $2,
         remarks = TRIM(BOTH FROM COALESCE(remarks, '') || E'\nBM decision: reassign'
           || ' to collector #' || $3::text
           || ' — ' || $4),
         updated_at = CURRENT_TIMESTAMP,
         updated_by = $5
     WHERE report_id = $1`,
    [reportId, FOLLOW_UP_STATUS.RESOLVED, reassignId, reasonNote, actorUserId]
  );
  return {
    reportId,
    action: 'reassign_note',
    customerId: row.customer_id,
    collectorId: row.collector_id,
    reassignCollectorId: reassignId,
  };
}

/** Close linked operational alert when BM decides a Needs-decision follow-up. */
export async function resolveLinkedFieldIncidentAlert(poolOrClient, {
  reportId,
  actorUserId = null,
  action = null,
} = {}) {
  if (!reportId) return 0;
  const { resolveAlertsBySourceKey } = await import('./operationalAlerts.js');
  const actionLabel = action ? ` (${action})` : '';
  return resolveAlertsBySourceKey(poolOrClient, `far:${reportId}`, {
    resolvedBy: actorUserId,
    resolutionNote: `System: BM decided follow-up on Collector Dispatch${actionLabel}.`,
  });
}

export { DEFAULTS as FOLLOW_UP_DEFAULTS };
