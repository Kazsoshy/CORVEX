/**
 * Branch Manager / collector notifications for visit outcomes and BM decisions.
 * Called from collector FAR POST and BM follow-up resolve — not from UI alone.
 */
import { insertUserNotification } from './creditInvestigationNotifications.js';
import { FOLLOW_UP } from './collectionFollowUp.js';

const URGENT_ACTIVITIES = new Set([
  'Customer Refused',
  'Payment Dispute',
  'Safety / Aggression',
]);

const OUTCOME_NOTIFY_ACTIVITIES = new Set([
  'Promise to Pay',
  'Customer Not Available',
  'Customer Refused',
  'No Payment',
  'Payment Dispute',
  'Safety / Aggression',
  'Location Issue',
]);

export function isUrgentFieldOutcome({ activityType, followUpReason } = {}) {
  const activity = String(activityType || '').trim();
  const reason = String(followUpReason || '').trim().toLowerCase();
  if (URGENT_ACTIVITIES.has(activity)) return true;
  if (reason === FOLLOW_UP.DISPUTE_HOLD) return true;
  return false;
}

export function shouldNotifyFieldOutcome(activityType) {
  return OUTCOME_NOTIFY_ACTIVITIES.has(String(activityType || '').trim());
}

async function listBranchManagers(pool, branchId) {
  const bid = Number(branchId);
  if (!Number.isFinite(bid) || bid <= 0) return [];
  const res = await pool.query(
    `SELECT u.id
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.status = 'Active'
       AND r.slug = 'branch_manager'
       AND u.branch_id = $1`,
    [bid]
  );
  return res.rows.map((row) => row.id);
}

/**
 * Notify the collector's Branch Managers when a visit outcome is saved.
 */
export async function notifyBranchManagersOfFieldOutcome(pool, {
  branchId,
  reportId,
  customerId,
  customerName = null,
  customerCode = null,
  collectorName = null,
  activityType,
  followUpReason = null,
  remarks = null,
  escalatedToBmQueue = false,
}) {
  if (!shouldNotifyFieldOutcome(activityType) && !escalatedToBmQueue) return { notified: 0 };

  const managers = await listBranchManagers(pool, branchId);
  if (!managers.length) return { notified: 0 };

  const urgent = isUrgentFieldOutcome({ activityType, followUpReason });
  const customerLabel = [customerName, customerCode ? `(${customerCode})` : customerId ? `#${customerId}` : null]
    .filter(Boolean)
    .join(' ')
    || 'Customer';
  const collectorLabel = collectorName || 'Collector';
  const outcome = String(activityType || 'Visit outcome').trim();
  const reasonLine = String(remarks || '').trim().split('\n').find(Boolean) || null;

  const title = escalatedToBmQueue || followUpReason === FOLLOW_UP.BM_REVIEW
    || followUpReason === FOLLOW_UP.DISPUTE_HOLD
    ? (urgent ? 'Urgent: needs BM decision' : 'Needs BM decision')
    : (urgent ? `Urgent visit outcome: ${outcome}` : `Visit outcome: ${outcome}`);

  const message = [
    `Customer: ${customerLabel}`,
    `Collector: ${collectorLabel}`,
    `Outcome: ${outcome}`,
    reasonLine ? `Reason: ${reasonLine}` : null,
    escalatedToBmQueue ? 'Escalated to the Branch Manager queue.' : null,
    `Report #${reportId}`,
  ].filter(Boolean).join('\n');

  await Promise.all(
    managers.map((userId) =>
      insertUserNotification(pool, {
        userId,
        title,
        message,
        category: 'Field Outcome',
        relatedEntity: 'field_report',
        relatedId: reportId,
        priority: urgent ? 'urgent' : 'normal',
      })
    )
  );

  return { notified: managers.length, urgent };
}

/**
 * Notify a collector when the BM saves a follow-up decision.
 * Used for the original recorder (return/hold/close) or the selected collector (send).
 */
export async function notifyCollectorOfFollowUpDecision(pool, {
  collectorUserId,
  reportId,
  customerName = null,
  customerCode = null,
  action,
  retryDate = null,
  nextVisitDate = null,
  note = null,
  forSelectedCollector = false,
}) {
  const uid = Number(collectorUserId);
  if (!Number.isFinite(uid) || uid <= 0) return { notified: 0 };

  const customerLabel = [customerName, customerCode ? `(${customerCode})` : null]
    .filter(Boolean)
    .join(' ')
    || 'Customer';

  const visitDate = nextVisitDate || retryDate || null;
  const normalized = String(action || '').trim();
  let decision = 'updated the case';
  if (normalized === 'return_visit' || normalized === 'retry_date') {
    decision = visitDate
      ? `scheduled a return visit (${visitDate})`
      : 'scheduled a return visit';
  } else if (normalized === 'send_collector' || normalized === 'reassign_note' || normalized === 'reassign') {
    decision = forSelectedCollector
      ? (visitDate
        ? `assigned you a return visit (${visitDate})`
        : 'assigned you a return visit')
      : 'sent another collector for a return visit';
  } else if (normalized === 'hold') {
    decision = 'placed the case on hold';
  } else if (normalized === 'close') {
    decision = 'closed the case';
  }

  const title = forSelectedCollector
    ? 'Branch Manager assigned you a return visit'
    : 'Branch Manager decision on your visit outcome';
  const message = [
    `Customer: ${customerLabel}`,
    forSelectedCollector
      ? `Your Branch Manager ${decision}.`
      : `Your Branch Manager ${decision}.`,
    note ? `Note: ${String(note).trim()}` : null,
    `Report #${reportId}`,
  ].filter(Boolean).join('\n');

  await insertUserNotification(pool, {
    userId: uid,
    title,
    message,
    category: 'Field Outcome',
    relatedEntity: 'field_report',
    relatedId: reportId,
    priority: 'normal',
  });

  return { notified: 1 };
}
