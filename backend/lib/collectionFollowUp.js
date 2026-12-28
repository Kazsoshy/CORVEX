/**
 * Collection follow-up / Needs-decision case workflow.
 * Does not change SAW weights (40/30/30) or auto-publish routes.
 */
import { manilaDateString } from './sawCollection.js';
import { LONG_OVERDUE_DAYS, OPEN_OVERDUE_CTE, OVERDUE_CUSTOMER_SQL } from './customerStanding.js';

export const FOLLOW_UP = {
  PTP: 'ptp',
  RETRY: 'retry',
  BM_REVIEW: 'bm_review',
  DISPUTE_HOLD: 'dispute_hold',
  RETURN_VISIT: 'return_visit',
};

export const CASE_DECISION = {
  RETURN_VISIT: 'return_visit',
  SEND_COLLECTOR: 'send_collector',
  HOLD: 'hold',
  CLOSE: 'close',
};

export const CLOSING_REASONS = [
  'Balance verified',
  'Customer will pay by normal due date',
  'Resolved with customer',
  'Balance error found and referred',
  'Other',
];

export const REASON_GROUP = {
  CANNOT_PAY: 'cannot_pay',
  DISPUTE: 'dispute',
  HOSTILE: 'hostile',
  OTHER: 'other',
  NOT_HOME_3X: 'not_home_3x',
};

export const FOLLOW_UP_STATUS = {
  OPEN: 'open',
  KEPT: 'kept',
  BROKEN: 'broken',
  RESOLVED: 'resolved',
};

const OPEN_STRUCTURED_REASONS = [
  FOLLOW_UP.PTP,
  FOLLOW_UP.RETRY,
  FOLLOW_UP.BM_REVIEW,
  FOLLOW_UP.DISPUTE_HOLD,
  FOLLOW_UP.RETURN_VISIT,
];

const DEFAULTS = {
  retryDays: 1,
  maxNotAvailable: 3,
  ptpGraceDays: 1,
  ptpMaxDaysAhead: 7,
  bmResponseDays: 2,
};

const REFUSAL_LABEL_TO_ID = {
  'cannot pay': 'cannot_pay',
  'disputes amount': 'disputes_amount',
  'denies debt': 'denies_debt',
  hostile: 'hostile',
};

function httpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function isoToday(today = manilaDateString()) {
  return String(today || manilaDateString()).slice(0, 10);
}

function assertIsoDate(value, label = 'date') {
  const date = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw httpError(`Provide a valid ${label} (YYYY-MM-DD).`);
  }
  return date;
}

function assertNotPast(date, today, label = 'Date') {
  if (date < today) {
    throw httpError(`${label} cannot be in the past.`);
  }
  return date;
}

export function parsePromiseFromRemarks(remarks = '') {
  const text = String(remarks || '');
  const dateMatch = text.match(/Promised pay date:\s*(\d{4}-\d{2}-\d{2})/i);
  const amountMatch = text.match(/Promised amount \(monthly\):\s*([0-9]+(?:\.[0-9]+)?)/i);
  return {
    promiseDate: dateMatch?.[1] || null,
    promisedAmount: amountMatch?.[1] != null ? Number(amountMatch[1]) : null,
  };
}

/** Parse `Refusal reason: Denies debt` (or raw id) from remarks / refusalReasonId. */
export function parseRefusalReasonId(remarks = '', refusalReasonId = null) {
  const raw = String(refusalReasonId || '').trim().toLowerCase();
  if (raw && ['cannot_pay', 'disputes_amount', 'denies_debt', 'hostile', 'other'].includes(raw)) {
    return raw;
  }
  const text = String(remarks || '');
  const match = text.match(/Refusal reason:\s*([^\n]+)/i);
  if (!match) return raw || null;
  const label = String(match[1] || '').trim().toLowerCase();
  if (REFUSAL_LABEL_TO_ID[label]) return REFUSAL_LABEL_TO_ID[label];
  const asId = label.replace(/\s+/g, '_');
  if (['cannot_pay', 'disputes_amount', 'denies_debt', 'hostile', 'other'].includes(asId)) {
    return asId;
  }
  return raw || null;
}

export function reasonGroupForCase(row = {}) {
  const activity = String(row.activity_type || row.activityType || '').trim();
  const naCount = Number(row.not_available_count ?? row.notAvailableCount);
  if (activity === 'Customer Not Available' && Number.isFinite(naCount) && naCount >= 3) {
    return REASON_GROUP.NOT_HOME_3X;
  }
  const refusalId = parseRefusalReasonId(row.remarks, row.refusal_reason_id || row.refusalReasonId);
  if (refusalId === 'cannot_pay') return REASON_GROUP.CANNOT_PAY;
  if (refusalId === 'disputes_amount' || refusalId === 'denies_debt') return REASON_GROUP.DISPUTE;
  if (refusalId === 'hostile') return REASON_GROUP.HOSTILE;
  if (activity === 'Customer Refused' || activity === 'No Payment' || activity === 'Payment Dispute') {
    if (/disputes amount|denies debt/i.test(String(row.remarks || ''))) return REASON_GROUP.DISPUTE;
    if (/hostile/i.test(String(row.remarks || ''))) return REASON_GROUP.HOSTILE;
    if (/cannot pay/i.test(String(row.remarks || ''))) return REASON_GROUP.CANNOT_PAY;
  }
  return REASON_GROUP.OTHER;
}

export function deriveCaseStatusChip(row = {}, asOfDate = null) {
  const asOf = asOfDate || manilaDateString();
  const reason = String(row.follow_up_reason || row.followUpReason || '');
  const status = String(row.follow_up_status || row.followUpStatus || '');
  const next = row.next_visit_date || row.nextVisitDate
    ? String(row.next_visit_date || row.nextVisitDate).slice(0, 10)
    : null;

  if (status === FOLLOW_UP_STATUS.BROKEN) return 'Broken promise';
  if (reason === FOLLOW_UP.PTP && next && next <= asOf) return 'PTP due today';
  if (reason === FOLLOW_UP.PTP) return 'Promise to Pay';
  if (reason === FOLLOW_UP.RETRY) {
    const n = Number(row.not_available_count ?? row.notAvailableCount) || 1;
    return `Retry (${n} of 3)`;
  }
  if (reason === FOLLOW_UP.RETURN_VISIT) {
    const assignee = Number(row.assignee_collector_id ?? row.assigneeCollectorId);
    const original = Number(
      row.user_id ?? row.collector_id ?? row.userId ?? row.collectorId
    );
    const excluded = Number(row.excluded_collector_id ?? row.excludedCollectorId);
    if (Number.isFinite(excluded) && excluded > 0) return 'Assigned by BM';
    if (
      Number.isFinite(assignee) && assignee > 0
      && Number.isFinite(original) && original > 0
      && assignee !== original
    ) {
      return 'Assigned by BM';
    }
    return 'Return visit';
  }
  if (reason === FOLLOW_UP.BM_REVIEW) return 'Needs BM decision';
  if (reason === FOLLOW_UP.DISPUTE_HOLD) return 'Dispute hold';
  return null;
}

export function allowedDecisionsForReasonGroup(group, followUpReason) {
  const reason = String(followUpReason || '');
  if (group === REASON_GROUP.DISPUTE) {
    if (reason === FOLLOW_UP.BM_REVIEW) return [CASE_DECISION.HOLD];
    if (reason === FOLLOW_UP.DISPUTE_HOLD) {
      return [CASE_DECISION.RETURN_VISIT, CASE_DECISION.SEND_COLLECTOR, CASE_DECISION.CLOSE];
    }
    return [CASE_DECISION.HOLD];
  }
  if (group === REASON_GROUP.HOSTILE) {
    return [CASE_DECISION.SEND_COLLECTOR, CASE_DECISION.HOLD, CASE_DECISION.CLOSE];
  }
  if (group === REASON_GROUP.CANNOT_PAY) {
    return [CASE_DECISION.RETURN_VISIT, CASE_DECISION.SEND_COLLECTOR, CASE_DECISION.CLOSE];
  }
  // OTHER + NOT_HOME_3X (and flexible fallbacks)
  return [
    CASE_DECISION.RETURN_VISIT,
    CASE_DECISION.SEND_COLLECTOR,
    CASE_DECISION.HOLD,
    CASE_DECISION.CLOSE,
  ];
}

function normalizeDecisionAction(action) {
  const raw = String(action || '').trim();
  if (raw === 'retry_date') return CASE_DECISION.RETURN_VISIT;
  if (raw === 'reassign_note' || raw === 'reassign') return CASE_DECISION.SEND_COLLECTOR;
  return raw;
}

function revisionEvent({ actorUserId, action, note = null, meta = {} }) {
  return {
    at: new Date().toISOString(),
    by: actorUserId != null ? Number(actorUserId) : null,
    action,
    note: note != null ? String(note) : null,
    meta: meta && typeof meta === 'object' ? meta : {},
  };
}

async function appendRevisionHistory(client, reportId, event) {
  await client.query(
    `UPDATE field_activity_reports
     SET revision_history_json = COALESCE(revision_history_json, '[]'::jsonb) || $2::jsonb
     WHERE report_id = $1`,
    [reportId, JSON.stringify([event])]
  );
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
              collection_ptp_grace_days, collection_ptp_max_days_ahead,
              collection_bm_response_days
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
      bmResponseDays: Number(row.collection_bm_response_days) > 0
        ? Number(row.collection_bm_response_days)
        : DEFAULTS.bmResponseDays,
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
      bumpNotAvailable: false,
      excludeRecorder: false,
      reasonGroup: REASON_GROUP.OTHER,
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
        excludeRecorder: false,
        reasonGroup: REASON_GROUP.NOT_HOME_3X,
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
      excludeRecorder: false,
      reasonGroup: REASON_GROUP.OTHER,
      config,
    };
  }

  if (activity === 'Customer Refused' || activity === 'No Payment') {
    const refusalId = parseRefusalReasonId('', refusalReasonId);
    const group = refusalId === 'cannot_pay'
      ? REASON_GROUP.CANNOT_PAY
      : (refusalId === 'disputes_amount' || refusalId === 'denies_debt')
        ? REASON_GROUP.DISPUTE
        : refusalId === 'hostile'
          ? REASON_GROUP.HOSTILE
          : REASON_GROUP.OTHER;
    // All refusals (including disputes) go to Needs decision — never auto dispute_hold.
    return {
      ok: true,
      followUpReason: FOLLOW_UP.BM_REVIEW,
      followUpStatus: FOLLOW_UP_STATUS.OPEN,
      promiseDate: null,
      promisedAmount: null,
      nextVisitDate: null,
      notAvailableCount: null,
      toastMessage: 'Sent to Branch Manager for decision',
      bumpNotAvailable: false,
      excludeRecorder: group === REASON_GROUP.HOSTILE,
      reasonGroup: group,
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
    excludeRecorder: false,
    reasonGroup: REASON_GROUP.OTHER,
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
         follow_up_reason IN ('ptp', 'retry', 'bm_review', 'dispute_hold', 'return_visit')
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
         older.follow_up_reason IN ('ptp', 'retry', 'bm_review', 'dispute_hold', 'return_visit')
         OR older.activity_type IN (
           'Promise to Pay', 'Follow-up', 'Customer Not Available',
           'Customer Refused', 'No Payment'
         )
       )
       AND COALESCE(newer.is_superseded, false) = false
       AND newer.follow_up_status = 'open'
       AND newer.follow_up_reason IN ('ptp', 'retry', 'bm_review', 'dispute_hold', 'return_visit')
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

const OVERDUE_ACCOUNT_SQL = `SELECT c.customer_id, o.days_overdue, o.earliest_due::text AS earliest_due
  FROM customers c
  JOIN open_overdue o ON o.customer_id = c.customer_id
  JOIN customer_activity ca ON ca.customer_id = c.customer_id
  WHERE ca.outstanding_balance > 0`;

/**
 * Open monitoring for long overdue accounts, refresh the recorded reason,
 * and close monitoring only once the account is no longer overdue.
 */
export async function syncOverdueMonitoring(db, { customerId = null } = {}) {
  const { explainOverdueAccount, loadOverdueExplanations } = await import('./branchReports.js');
  const scope = customerId != null ? [Number(customerId)] : [null];
  const overdue = (await db.query(
    `WITH ${OPEN_OVERDUE_CTE}
     ${OVERDUE_ACCOUNT_SQL}
       AND ($1::int IS NULL OR c.customer_id = $1::int)`,
    scope
  )).rows;
  const overdueById = new Map(overdue.map((row) => [Number(row.customer_id), row]));
  const existing = new Map((await db.query(
    `SELECT customer_id, monitoring_status, overdue_reason, reason_recorded_at
     FROM collection_follow_up_counters
     WHERE monitoring_status IS NOT NULL
       AND ($1::int IS NULL OR customer_id = $1::int)`,
    scope
  )).rows.map((row) => [Number(row.customer_id), row]));

  const summary = { opened: 0, updated: 0, closed: 0 };
  for (const [id, row] of existing) {
    if (row.monitoring_status !== 'open' || overdueById.has(id)) continue;
    await db.query(
      `UPDATE collection_follow_up_counters
       SET monitoring_status = 'closed',
           monitoring_closed_at = CURRENT_TIMESTAMP,
           monitoring_history = monitoring_history || $2::jsonb,
           updated_at = CURRENT_TIMESTAMP
       WHERE customer_id = $1`,
      [id, JSON.stringify([revisionEvent({ action: 'closed', note: 'Account is no longer overdue.' })])]
    );
    summary.closed += 1;
  }

  const tracked = overdue.filter((row) => (
    Number(row.days_overdue) >= LONG_OVERDUE_DAYS
    || existing.get(Number(row.customer_id))?.monitoring_status === 'open'
  ));
  const explanations = await loadOverdueExplanations(db, tracked.map((row) => row.customer_id));

  for (const row of tracked) {
    const id = Number(row.customer_id);
    const current = existing.get(id);
    const source = explanations.get(id) || null;
    const reason = source ? explainOverdueAccount(source).label : null;
    const recordedAt = source?.recordedAt ? new Date(source.recordedAt).toISOString() : null;
    const isOpen = current?.monitoring_status === 'open';
    const previousAt = current?.reason_recorded_at ? new Date(current.reason_recorded_at).toISOString() : null;
    const reasonChanged = Boolean(reason) && (reason !== current?.overdue_reason || recordedAt !== previousAt);
    if (isOpen && !reasonChanged) continue;

    const events = [];
    if (!isOpen) {
      events.push(revisionEvent({
        action: 'opened',
        meta: { days_overdue: Number(row.days_overdue), overdue_since: row.earliest_due },
      }));
    }
    if (reason && (!isOpen || reasonChanged)) {
      events.push(revisionEvent({
        actorUserId: source.recordedBy,
        action: 'reason_recorded',
        note: reason,
        meta: { report_id: source.reportId, activity_type: source.activityType, recorded_at: recordedAt },
      }));
    }

    await db.query(
      `INSERT INTO collection_follow_up_counters (
         customer_id, monitoring_status, overdue_reason, reason_recorded_by, reason_recorded_at,
         monitoring_started_at, monitoring_history, updated_at
       ) VALUES ($1, 'open', $2, $3, $4, CURRENT_TIMESTAMP, $5::jsonb, CURRENT_TIMESTAMP)
       ON CONFLICT (customer_id) DO UPDATE
         SET monitoring_status = 'open',
             overdue_reason = EXCLUDED.overdue_reason,
             reason_recorded_by = EXCLUDED.reason_recorded_by,
             reason_recorded_at = EXCLUDED.reason_recorded_at,
             monitoring_started_at = CASE
               WHEN collection_follow_up_counters.monitoring_status = 'open'
                 THEN collection_follow_up_counters.monitoring_started_at
               ELSE CURRENT_TIMESTAMP END,
             monitoring_closed_at = NULL,
             monitoring_history = collection_follow_up_counters.monitoring_history || EXCLUDED.monitoring_history,
             updated_at = CURRENT_TIMESTAMP`,
      [id, reason, source?.recordedBy ?? null, recordedAt, JSON.stringify(events)]
    );
    if (isOpen) summary.updated += 1;
    else summary.opened += 1;
  }
  return summary;
}

export async function loadOverdueMonitoring(db, customerIds) {
  const ids = [...new Set((customerIds || []).map(Number).filter((n) => Number.isFinite(n) && n > 0))];
  if (!ids.length) return new Map();
  const res = await db.query(
    `SELECT f.customer_id, f.monitoring_status, f.overdue_reason, f.reason_recorded_by,
            f.reason_recorded_at, f.monitoring_started_at, f.monitoring_closed_at,
            f.monitoring_history, u.full_name AS reason_recorded_by_name
     FROM collection_follow_up_counters f
     LEFT JOIN users u ON u.id = f.reason_recorded_by
     WHERE f.customer_id = ANY($1::int[]) AND f.monitoring_status IS NOT NULL`,
    [ids]
  );
  return new Map(res.rows.map((row) => [Number(row.customer_id), row]));
}

export async function resetFollowUpCountersOnPayment(client, customerId) {
  await client.query(
    `UPDATE collection_follow_up_counters
     SET not_available_count = 0, updated_at = CURRENT_TIMESTAMP
     WHERE customer_id = $1`,
    [customerId]
  );
  const stillOverdue = await client.query(
    `SELECT 1 FROM customers c
     JOIN customer_activity ca ON ca.customer_id = c.customer_id
     WHERE c.customer_id = $1 AND ca.outstanding_balance > 0 AND ${OVERDUE_CUSTOMER_SQL}`,
    [customerId]
  );
  if (stillOverdue.rows.length) return;
  await client.query(
    `UPDATE collection_follow_up_counters
     SET monitoring_status = 'closed',
         monitoring_closed_at = CURRENT_TIMESTAMP,
         monitoring_history = monitoring_history || $2::jsonb
     WHERE customer_id = $1 AND monitoring_status = 'open'`,
    [customerId, JSON.stringify([revisionEvent({ action: 'closed', note: 'Account is no longer overdue.' })])]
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
         follow_up_reason IN ('ptp', 'retry', 'bm_review', 'dispute_hold', 'return_visit')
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
 * Customer IDs that must stay out of SAW on asOfDate for a collector.
 * - open dispute_hold always (bm_review stays dispatchable)
 * - open ptp/retry/return_visit with next_visit_date null or > asOf
 * - open case with excluded_collector_id = collectorId
 * - open return_visit with assignee set and !== collectorId (even when due)
 */
export async function loadSawExcludedCustomerIds(pool, customerIds, asOfDate, {
  collectorId = null,
} = {}) {
  const ids = (customerIds || []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (!ids.length) return new Set();
  const asOf = asOfDate || manilaDateString();
  const cid = collectorId != null && Number(collectorId) > 0 ? Number(collectorId) : null;
  const res = await pool.query(
    `SELECT customer_id
     FROM (
       SELECT DISTINCT ON (customer_id)
              customer_id, follow_up_reason, next_visit_date,
              assignee_collector_id, excluded_collector_id
       FROM field_activity_reports
       WHERE customer_id = ANY($1::int[])
         AND follow_up_status = 'open'
         AND COALESCE(is_superseded, false) = false
         AND follow_up_reason = ANY($3::text[])
       ORDER BY customer_id, created_at DESC
     ) latest
     WHERE follow_up_reason = 'dispute_hold'
        OR (
          follow_up_reason IN ('ptp', 'retry', 'return_visit')
          AND (next_visit_date IS NULL OR next_visit_date > $2::date)
        )
        OR ($4::int IS NOT NULL AND excluded_collector_id = $4::int)
        OR (
          $4::int IS NOT NULL
          AND follow_up_reason = 'return_visit'
          AND assignee_collector_id IS NOT NULL
          AND assignee_collector_id <> $4::int
        )`,
    [ids, asOf, OPEN_STRUCTURED_REASONS, cid]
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
       not_available_count, remarks, photo, created_at,
       user_id, assignee_collector_id, excluded_collector_id, review_by::text AS review_by,
       balance_checked, closing_reason
     FROM field_activity_reports
     WHERE customer_id = ANY($1::int[])
       AND follow_up_status IN ('open', 'broken')
       AND COALESCE(is_superseded, false) = false
       AND follow_up_reason = ANY($2::text[])
     ORDER BY customer_id, created_at DESC`,
    [ids, OPEN_STRUCTURED_REASONS]
  );
  const map = new Map();
  for (const row of res.rows) {
    const chip = deriveCaseStatusChip(row, asOf);
    map.set(Number(row.customer_id), {
      ...row,
      chip,
      reason_group: reasonGroupForCase(row),
    });
  }
  return map;
}

function mapBmCaseRow(row, asOfDate = null) {
  return {
    ...row,
    case_status_chip: deriveCaseStatusChip(row, asOfDate),
    reason_group: reasonGroupForCase(row),
    allowed_decisions: allowedDecisionsForReasonGroup(
      reasonGroupForCase(row),
      row.follow_up_reason
    ),
  };
}

const BM_CASE_SELECT = `
  SELECT far.report_id, far.customer_id, far.activity_type, far.follow_up_reason,
         far.follow_up_status, far.promise_date::text AS promise_date,
         far.promised_amount, far.next_visit_date::text AS next_visit_date,
         far.not_available_count, far.remarks, far.photo, far.created_at, far.updated_at,
         far.visit_id, far.user_id AS collector_id,
         far.acknowledged_by, far.acknowledged_at,
         far.assignee_collector_id, far.excluded_collector_id,
         far.review_by::text AS review_by, far.balance_checked, far.closing_reason,
         far.revision_history_json,
         c.customer_code, c.branch_id,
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
`;

/** Open undecided Needs-decision cases (bm_review only). */
export async function listBmNeedsDecision(pool, { branchId, limit = 100 } = {}) {
  const res = await pool.query(
    `${BM_CASE_SELECT}
     WHERE far.follow_up_status = 'open'
       AND far.follow_up_reason = 'bm_review'
       AND COALESCE(far.is_superseded, false) = false
       AND ($1::int IS NULL OR c.branch_id = $1::int)
     ORDER BY
       CASE WHEN far.acknowledged_at IS NULL THEN 0 ELSE 1 END,
       far.created_at DESC
     LIMIT $2`,
    [branchId ?? null, limit]
  );
  return res.rows.map((row) => mapBmCaseRow(row));
}

/** Open on-hold cases (dispute_hold). */
export async function listBmOnHold(pool, { branchId, limit = 100 } = {}) {
  const res = await pool.query(
    `${BM_CASE_SELECT}
     WHERE far.follow_up_status = 'open'
       AND far.follow_up_reason = 'dispute_hold'
       AND COALESCE(far.is_superseded, false) = false
       AND ($1::int IS NULL OR c.branch_id = $1::int)
     ORDER BY
       CASE WHEN far.review_by IS NULL THEN 1 ELSE 0 END,
       far.review_by ASC NULLS LAST,
       far.updated_at DESC
     LIMIT $2`,
    [branchId ?? null, limit]
  );
  return res.rows.map((row) => mapBmCaseRow(row));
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
            far.user_id AS collector_id, far.assignee_collector_id, far.excluded_collector_id,
            far.balance_checked, far.review_by::text AS review_by,
            c.customer_code,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name)), ''), 'Customer')
              AS customer_name,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.full_name, 'Collector')
              AS recorded_by_name
     FROM field_activity_reports far
     JOIN customers c ON c.customer_id = far.customer_id
     LEFT JOIN users u ON u.id = far.user_id
     WHERE far.follow_up_status = 'open'
       AND far.follow_up_reason IN ('ptp', 'retry', 'return_visit')
       AND far.next_visit_date IS NOT NULL
       AND far.next_visit_date > $3::date
       AND COALESCE(far.is_superseded, false) = false
       AND ($1::int IS NULL OR c.branch_id = $1::int)
     ORDER BY far.next_visit_date ASC, far.created_at DESC
     LIMIT $2`,
    [branchId ?? null, limit, asOf]
  );
  return res.rows.map((row) => mapBmCaseRow(row, asOf));
}

/**
 * BM acknowledges an open Needs-decision / on-hold follow-up (submitted → acknowledged).
 */
export async function acknowledgeBmFollowUp(client, { reportId, actorUserId, note = null }) {
  const locked = await client.query(
    `SELECT report_id, customer_id, follow_up_reason, follow_up_status,
            acknowledged_by, acknowledged_at, user_id
     FROM field_activity_reports
     WHERE report_id = $1
     FOR UPDATE`,
    [reportId]
  );
  const row = locked.rows[0];
  if (!row) throw httpError('Follow-up outcome not found.', 404);
  if (row.follow_up_status !== FOLLOW_UP_STATUS.OPEN
    || !['bm_review', 'dispute_hold'].includes(String(row.follow_up_reason || ''))) {
    throw httpError('Only open Needs-decision or On-hold follow-ups can be acknowledged.', 409);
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

  await appendRevisionHistory(client, reportId, revisionEvent({
    actorUserId,
    action: 'acknowledge',
    note: note != null ? String(note).trim() || null : null,
    meta: { follow_up_reason: row.follow_up_reason },
  }));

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

async function createEscalatedCollectionAlert(pool, {
  reportId,
  branchId,
  customerName,
  customerCode = null,
  sourceKey,
  title,
  linkDesk = 'needs_decision',
  message = null,
}) {
  const { upsertOpenOperationalAlert } = await import('./operationalAlerts.js');
  const desk = linkDesk === 'on_hold' ? 'on_hold' : 'needs_decision';
  const { row } = await upsertOpenOperationalAlert(pool, {
    branchId,
    alertType: 'Collection Case',
    severity: 'High',
    title: String(title).slice(0, 200),
    message: message || [
      `Customer: ${customerName}${customerCode ? ` (${customerCode})` : ''}`,
      `Report #${reportId}`,
      'BM response window exceeded — escalated for Operating Manager attention.',
    ].join('\n'),
    sourceKey,
    entityType: 'field_report',
    entityId: reportId,
    linkPath: `field-operations/collectors?desk=${desk}`,
  });
  if (row?.alert_id && !row.escalated_at) {
    await pool.query(
      `UPDATE operational_alerts
       SET escalated_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE alert_id = $1 AND escalated_at IS NULL`,
      [row.alert_id]
    );
  }
  return row;
}

/**
 * Escalate overdue undecided / on-hold collection cases past BM response business days.
 * Idempotent via source_key far-escalate:{reportId}.
 */
export async function escalateOverdueCollectionCases(pool, { asOfDate = null } = {}) {
  const asOf = asOfDate || manilaDateString();
  const res = await pool.query(
    `SELECT far.report_id, far.follow_up_reason, far.customer_id,
            far.created_at, far.updated_at,
            (far.created_at AT TIME ZONE 'Asia/Manila')::date::text AS created_day,
            (far.updated_at AT TIME ZONE 'Asia/Manila')::date::text AS updated_day,
            c.branch_id, c.customer_code,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name)), ''), 'Customer')
              AS customer_name,
            COALESCE(b.collection_bm_response_days, $1) AS bm_response_days
     FROM field_activity_reports far
     JOIN customers c ON c.customer_id = far.customer_id
     LEFT JOIN branches b ON b.id = c.branch_id
     WHERE far.follow_up_status = 'open'
       AND COALESCE(far.is_superseded, false) = false
       AND far.follow_up_reason IN ('bm_review', 'dispute_hold')
       AND NOT EXISTS (
         SELECT 1 FROM operational_alerts oa
         WHERE oa.source_key = ('far-escalate:' || far.report_id::text)
           AND oa.status = 'Open'
           AND oa.escalated_at IS NOT NULL
       )`,
    [DEFAULTS.bmResponseDays]
  );

  const escalated = [];
  for (const row of res.rows) {
    const days = Number(row.bm_response_days) > 0
      ? Number(row.bm_response_days)
      : DEFAULTS.bmResponseDays;
    const anchor = row.follow_up_reason === FOLLOW_UP.DISPUTE_HOLD
      ? (row.updated_day || row.created_day)
      : row.created_day;
    const due = addBusinessDays(anchor, days);
    if (!due || due >= asOf) continue;

    try {
      await createEscalatedCollectionAlert(pool, {
        reportId: row.report_id,
        branchId: row.branch_id,
        customerName: row.customer_name,
        customerCode: row.customer_code,
        sourceKey: `far-escalate:${row.report_id}`,
        title: `Collection case overdue: ${row.customer_name}`.slice(0, 200),
        linkDesk: row.follow_up_reason === FOLLOW_UP.DISPUTE_HOLD ? 'on_hold' : 'needs_decision',
      });
      escalated.push({
        reportId: row.report_id,
        followUpReason: row.follow_up_reason,
        due,
      });
    } catch (err) {
      console.error('[collectionFollowUp] escalate failed', row.report_id, err.message);
    }
  }

  return { asOf, escalatedCount: escalated.length, escalated };
}

async function ensureBalanceErrorEscalationAlert(poolOrClient, {
  reportId,
  branchId,
  customerName,
  customerCode = null,
}) {
  return createEscalatedCollectionAlert(poolOrClient, {
    reportId,
    branchId,
    customerName,
    customerCode,
    sourceKey: `far-balance-error:${reportId}`,
    title: `Balance error referred: ${customerName || `Report #${reportId}`}`.slice(0, 200),
    linkDesk: 'needs_decision',
    message: [
      `Customer: ${customerName || `#${reportId}`}${customerCode ? ` (${customerCode})` : ''}`,
      `Report #${reportId}`,
      'Closing reason: Balance error found and referred.',
    ].join('\n'),
  });
}

/**
 * BM resolves a Needs-decision / On-hold case.
 * Actions: return_visit | send_collector | hold | close
 * Compat maps: retry_date → return_visit, reassign_note → send_collector.
 * Never marks resolved on return_visit / send_collector / hold.
 */
export async function resolveBmFollowUp(client, {
  reportId,
  actorUserId,
  action,
  retryDate = null,
  nextVisitDate = null,
  reviewBy = null,
  note = null,
  reassignCollectorId = null,
  assigneeCollectorId = null,
  balanceChecked = null,
  closingReason = null,
  today = manilaDateString(),
}) {
  const reasonNote = String(note || '').trim();
  if (!reasonNote) {
    throw httpError('A note is required for Branch Manager follow-up decisions.');
  }

  const normalized = normalizeDecisionAction(action);
  const known = Object.values(CASE_DECISION);
  if (!known.includes(normalized)) {
    throw httpError(
      'action must be return_visit, send_collector, hold, or close'
      + ' (legacy retry_date / reassign_note are mapped automatically).'
    );
  }

  const locked = await client.query(
    `SELECT report_id, customer_id, activity_type, follow_up_reason, follow_up_status,
            acknowledged_at, user_id AS collector_id,
            assignee_collector_id, excluded_collector_id,
            balance_checked, remarks, not_available_count,
            review_by::text AS review_by, next_visit_date::text AS next_visit_date
     FROM field_activity_reports
     WHERE report_id = $1
     FOR UPDATE`,
    [reportId]
  );
  const row = locked.rows[0];
  if (!row) throw httpError('Follow-up outcome not found.', 404);
  if (row.follow_up_status !== FOLLOW_UP_STATUS.OPEN) {
    throw httpError('This follow-up is no longer open.', 409);
  }
  if (!['bm_review', 'dispute_hold'].includes(String(row.follow_up_reason || ''))) {
    throw httpError('Only Needs-decision or On-hold cases can be decided here.', 409);
  }
  if (!row.acknowledged_at) {
    throw httpError('Acknowledge this item before saving a decision.');
  }

  const group = reasonGroupForCase(row);
  const allowed = allowedDecisionsForReasonGroup(group, row.follow_up_reason);
  if (!allowed.includes(normalized)) {
    throw httpError(
      `Action "${normalized}" is not allowed for this case`
      + ` (${group.replace(/_/g, ' ')}, ${row.follow_up_reason}).`
      + ` Allowed: ${allowed.join(', ')}.`
    );
  }

  const asOf = isoToday(today);
  let effectiveBalanceChecked = Boolean(row.balance_checked);
  if (balanceChecked === true || balanceChecked === 'true' || balanceChecked === 1) {
    effectiveBalanceChecked = true;
  }

  const disputeNeedsBalance = group === REASON_GROUP.DISPUTE
    && row.follow_up_reason === FOLLOW_UP.DISPUTE_HOLD
    && [
      CASE_DECISION.RETURN_VISIT,
      CASE_DECISION.SEND_COLLECTOR,
      CASE_DECISION.CLOSE,
    ].includes(normalized);
  if (disputeNeedsBalance && !effectiveBalanceChecked) {
    throw httpError('Mark balance_checked before Return visit, Send collector, or Close on a dispute case.');
  }

  const originalCollectorId = Number(row.collector_id) || null;
  const visitDateInput = nextVisitDate || retryDate || null;
  const selectedCollector = assigneeCollectorId != null && Number(assigneeCollectorId) > 0
    ? Number(assigneeCollectorId)
    : (reassignCollectorId != null && Number(reassignCollectorId) > 0
      ? Number(reassignCollectorId)
      : null);

  const baseReturn = {
    reportId,
    action: normalized,
    customerId: row.customer_id,
    collectorId: originalCollectorId,
    reasonGroup: group,
  };

  if (normalized === CASE_DECISION.RETURN_VISIT) {
    const date = assertNotPast(assertIsoDate(visitDateInput, 'return visit date'), asOf, 'Return visit date');
    const assignee = Number(row.assignee_collector_id) > 0
      ? Number(row.assignee_collector_id)
      : originalCollectorId;
    await client.query(
      `UPDATE field_activity_reports
       SET follow_up_reason = $2,
           follow_up_status = $3,
           next_visit_date = $4::date,
           review_by = NULL,
           assignee_collector_id = $5,
           balance_checked = $6,
           remarks = TRIM(BOTH FROM COALESCE(remarks, '') || E'\nBM decision: return visit on '
             || $4::text || ' — ' || $7),
           updated_at = CURRENT_TIMESTAMP,
           updated_by = $8
       WHERE report_id = $1`,
      [
        reportId,
        FOLLOW_UP.RETURN_VISIT,
        FOLLOW_UP_STATUS.OPEN,
        date,
        assignee,
        effectiveBalanceChecked,
        reasonNote,
        actorUserId,
      ]
    );
    await appendRevisionHistory(client, reportId, revisionEvent({
      actorUserId,
      action: normalized,
      note: reasonNote,
      meta: { next_visit_date: date, assignee_collector_id: assignee },
    }));
    return {
      ...baseReturn,
      nextVisitDate: date,
      assigneeCollectorId: assignee,
      followUpReason: FOLLOW_UP.RETURN_VISIT,
      followUpStatus: FOLLOW_UP_STATUS.OPEN,
    };
  }

  if (normalized === CASE_DECISION.SEND_COLLECTOR) {
    if (!selectedCollector) {
      throw httpError('Select a collector to send.');
    }
    const date = visitDateInput
      ? assertNotPast(assertIsoDate(visitDateInput, 'visit date'), asOf, 'Visit date')
      : asOf;
    await client.query(
      `UPDATE field_activity_reports
       SET follow_up_reason = $2,
           follow_up_status = $3,
           next_visit_date = $4::date,
           review_by = NULL,
           assignee_collector_id = $5,
           excluded_collector_id = $6,
           balance_checked = $7,
           remarks = TRIM(BOTH FROM COALESCE(remarks, '') || E'\nBM decision: send collector #'
             || $5::text || ' on ' || $4::text || ' — ' || $8),
           updated_at = CURRENT_TIMESTAMP,
           updated_by = $9
       WHERE report_id = $1`,
      [
        reportId,
        FOLLOW_UP.RETURN_VISIT,
        FOLLOW_UP_STATUS.OPEN,
        date,
        selectedCollector,
        originalCollectorId,
        effectiveBalanceChecked,
        reasonNote,
        actorUserId,
      ]
    );
    await appendRevisionHistory(client, reportId, revisionEvent({
      actorUserId,
      action: normalized,
      note: reasonNote,
      meta: {
        next_visit_date: date,
        assignee_collector_id: selectedCollector,
        excluded_collector_id: originalCollectorId,
      },
    }));
    return {
      ...baseReturn,
      nextVisitDate: date,
      assigneeCollectorId: selectedCollector,
      reassignCollectorId: selectedCollector,
      excludedCollectorId: originalCollectorId,
      followUpReason: FOLLOW_UP.RETURN_VISIT,
      followUpStatus: FOLLOW_UP_STATUS.OPEN,
    };
  }

  if (normalized === CASE_DECISION.HOLD) {
    const reviewDate = assertNotPast(
      assertIsoDate(reviewBy || visitDateInput, 'review_by date'),
      asOf,
      'Review-by date'
    );
    await client.query(
      `UPDATE field_activity_reports
       SET follow_up_reason = $2,
           follow_up_status = $3,
           next_visit_date = NULL,
           review_by = $4::date,
           balance_checked = $5,
           remarks = TRIM(BOTH FROM COALESCE(remarks, '') || E'\nBM decision: hold until '
             || $4::text || ' — ' || $6),
           updated_at = CURRENT_TIMESTAMP,
           updated_by = $7
       WHERE report_id = $1`,
      [
        reportId,
        FOLLOW_UP.DISPUTE_HOLD,
        FOLLOW_UP_STATUS.OPEN,
        reviewDate,
        effectiveBalanceChecked,
        reasonNote,
        actorUserId,
      ]
    );
    await appendRevisionHistory(client, reportId, revisionEvent({
      actorUserId,
      action: normalized,
      note: reasonNote,
      meta: { review_by: reviewDate },
    }));
    return {
      ...baseReturn,
      reviewBy: reviewDate,
      followUpReason: FOLLOW_UP.DISPUTE_HOLD,
      followUpStatus: FOLLOW_UP_STATUS.OPEN,
    };
  }

  // CLOSE
  const closing = String(closingReason || '').trim();
  if (!CLOSING_REASONS.includes(closing)) {
    throw httpError(`closing_reason must be one of: ${CLOSING_REASONS.join('; ')}.`);
  }
  await client.query(
    `UPDATE field_activity_reports
     SET follow_up_status = $2,
         closing_reason = $3,
         balance_checked = $4,
         next_visit_date = NULL,
         review_by = NULL,
         assignee_collector_id = NULL,
         excluded_collector_id = NULL,
         remarks = TRIM(BOTH FROM COALESCE(remarks, '') || E'\nBM decision: close — '
           || $3 || ' — ' || $5),
         updated_at = CURRENT_TIMESTAMP,
         updated_by = $6
     WHERE report_id = $1`,
    [
      reportId,
      FOLLOW_UP_STATUS.RESOLVED,
      closing,
      effectiveBalanceChecked,
      reasonNote,
      actorUserId,
    ]
  );
  await appendRevisionHistory(client, reportId, revisionEvent({
    actorUserId,
    action: normalized,
    note: reasonNote,
    meta: { closing_reason: closing },
  }));

  if (closing === 'Balance error found and referred') {
    try {
      const meta = await client.query(
        `SELECT c.branch_id, c.customer_code,
                COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name)), ''), 'Customer')
                  AS customer_name
         FROM field_activity_reports far
         JOIN customers c ON c.customer_id = far.customer_id
         WHERE far.report_id = $1`,
        [reportId]
      );
      const m = meta.rows[0];
      if (m?.branch_id != null) {
        await ensureBalanceErrorEscalationAlert(client, {
          reportId,
          branchId: m.branch_id,
          customerName: m.customer_name,
          customerCode: m.customer_code,
        });
      }
    } catch (alertErr) {
      console.error('[collectionFollowUp] balance-error alert:', alertErr.message);
    }
  }

  return {
    ...baseReturn,
    closingReason: closing,
    followUpStatus: FOLLOW_UP_STATUS.RESOLVED,
  };
}

/**
 * Recent collection FAR rows for customer Activity timeline (no new tables).
 */
export async function listCustomerCollectionCases(pool, {
  customerId,
  limit = 20,
} = {}) {
  const cid = Number(customerId);
  if (!Number.isFinite(cid) || cid <= 0) return [];
  const res = await pool.query(
    `SELECT far.report_id, far.visit_id, far.customer_id, far.activity_type,
            far.follow_up_reason, far.follow_up_status, far.remarks, far.photo,
            far.created_at, far.updated_at, far.revision_history_json,
            far.next_visit_date::text AS next_visit_date,
            far.promise_date::text AS promise_date,
            far.promised_amount, far.not_available_count,
            far.closing_reason, far.acknowledged_at, far.acknowledged_by,
            far.assignee_collector_id, far.excluded_collector_id,
            far.review_by::text AS review_by, far.balance_checked,
            far.user_id AS collector_id,
            fv.visit_outcome, fv.visit_remarks,
            fv.scheduled_date::text AS scheduled_date,
            fv.status AS visit_status,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.full_name, 'Collector')
              AS collector_name
     FROM field_activity_reports far
     LEFT JOIN field_visits fv ON fv.visit_id = far.visit_id
     LEFT JOIN users u ON u.id = far.user_id
     WHERE far.customer_id = $1
       AND (
         far.follow_up_reason IS NOT NULL
         OR far.activity_type = ANY($2::text[])
       )
     ORDER BY far.created_at DESC
     LIMIT $3`,
    [
      cid,
      [
        'Promise to Pay',
        'Customer Not Available',
        'Follow-up',
        'No Payment',
        'Customer Refused',
        'Payment Dispute',
        'Safety / Aggression',
        'Location Issue',
        'Partial Collection',
        'Collection',
      ],
      Math.min(Math.max(Number(limit) || 20, 1), 50),
    ]
  );
  return res.rows.map((row) => ({
    ...row,
    case_status_chip: deriveCaseStatusChip(row),
    reason_group: reasonGroupForCase(row),
  }));
}

/** Close linked operational alerts when BM decides a Needs-decision follow-up. */
export async function resolveLinkedFieldIncidentAlert(poolOrClient, {
  reportId,
  actorUserId = null,
  action = null,
} = {}) {
  if (!reportId) return 0;
  const { resolveAlertsBySourceKey } = await import('./operationalAlerts.js');
  const actionLabel = action ? ` (${action})` : '';
  const note = `System: BM decided follow-up on Collector Dispatch${actionLabel}.`;
  const a = await resolveAlertsBySourceKey(poolOrClient, `far:${reportId}`, {
    resolvedBy: actorUserId,
    resolutionNote: note,
  });
  const b = await resolveAlertsBySourceKey(poolOrClient, `far-escalate:${reportId}`, {
    resolvedBy: actorUserId,
    resolutionNote: note,
  });
  return (a || 0) + (b || 0);
}

export {
  DEFAULTS as FOLLOW_UP_DEFAULTS,
  OPEN_STRUCTURED_REASONS,
};
