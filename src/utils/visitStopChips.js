/**
 * Visit reason vs outcome chips for collection stops.
 * Pending stops keep publish/schedule reasons; completed stops show outcome only.
 */

import { resolveRouteMapPinKind } from './routeMapPins.js';

const SCHEDULE_REASON_LABELS = new Set([
  'Overdue',
  'Due',
  'Spot Cash',
  'Promise to Pay',
  'Promise to Pay Today',
  'PTP due today',
  'Follow-up',
  'Broken promise',
  'Needs BM decision',
  'Dispute hold',
  'Return visit',
  'Assigned by BM',
]);

/**
 * Map stored visit outcome → chip label for completed stops.
 * Never returns Overdue / Due.
 */
export function completedStopOutcomeChip(stopOrFields = {}) {
  const status = String(stopOrFields.status || stopOrFields.visitStatus || '').trim();
  if (status.toLowerCase() !== 'completed') return null;

  const outcome = String(
    stopOrFields.visitOutcome || stopOrFields.visit_outcome || ''
  ).trim();
  const lower = outcome.toLowerCase();

  if (
    lower.includes('refus')
    || lower === 'customer refused'
  ) {
    return 'Refused';
  }
  if (
    lower.includes('unavailable')
    || lower.includes('not available')
  ) {
    return 'Not available';
  }
  if (
    lower.includes('promise')
    || lower === 'promise to pay'
  ) {
    return 'Promise to Pay';
  }
  if (lower.includes('partial')) {
    return 'Partial';
  }
  if (
    lower === 'early settlement'
    || lower.includes('early')
    || lower === 'settled in full'
  ) {
    return 'Settled (early discount)';
  }

  const kind = resolveRouteMapPinKind({
    status: 'Completed',
    visitOutcome: outcome,
    visitRemarks: stopOrFields.visitRemarks || stopOrFields.visit_remarks,
    earlySettlement: Boolean(
      stopOrFields.earlySettlement
      || stopOrFields.early_settlement
    ),
  });

  if (kind === 'earlySettlement') return 'Settled (early discount)';
  if (kind === 'collected') return 'Collected';
  if (kind === 'partial') return 'Partial';
  if (kind === 'promiseToPay') return 'Promise to Pay';
  if (kind === 'noCash') {
    if (lower.includes('refus')) return 'Refused';
    if (lower.includes('unavailable') || lower.includes('not available')) return 'Not available';
    if (lower === 'no payment' || lower === 'other' || lower === 'rescheduled') {
      return outcome || 'Not available';
    }
    return outcome || 'Not available';
  }
  return outcome || 'Collected';
}

/** Raw publish/schedule reason list from a stop row (never mutates snapshot). */
export function publishedVisitReasons(stopOrFields = {}) {
  const reasons = Array.isArray(stopOrFields.visit_reasons) && stopOrFields.visit_reasons.length
    ? stopOrFields.visit_reasons
    : (Array.isArray(stopOrFields.visitReasons) ? stopOrFields.visitReasons : []);
  return reasons.map((r) => String(r || '').trim()).filter(Boolean);
}

/** "Published as: Overdue" line for detail panels only. */
export function publishedAsLabel(stopOrFields = {}) {
  const reasons = publishedVisitReasons(stopOrFields);
  if (!reasons.length) return null;
  return `Published as: ${reasons.join(', ')}`;
}

/**
 * Chips to show in list/table cells.
 * Completed → single outcome chip; pending → schedule reasons.
 */
export function displayVisitReasonChips(stopOrFields = {}) {
  const status = String(stopOrFields.status || stopOrFields.visitStatus || '').trim();
  if (status.toLowerCase() === 'completed') {
    const chip = completedStopOutcomeChip(stopOrFields);
    return chip ? [chip] : [];
  }
  return publishedVisitReasons(stopOrFields);
}

export function isScheduleReasonChip(label) {
  const text = String(label || '').trim();
  if (SCHEDULE_REASON_LABELS.has(text)) return true;
  if (text.startsWith('Retry')) return true;
  return false;
}
