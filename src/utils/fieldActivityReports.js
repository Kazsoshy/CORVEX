/**
 * Shared field-report helpers for BM / Sales / Collector UIs.
 * Field portals (Collector + Sales) label these as Visit Outcomes;
 * BM / OM keep Field Activity Reports as the management review name.
 */

export const SALES_LEGACY_ACTIVITY_TYPES = [
  'Canvassing',
  'Follow-up',
  'Site Check',
  'No Prospects Found',
];

export const SALES_ASSIGNMENT_OUTCOMES = [
  'Canvassing Completed – Prospects Identified',
  'Canvassing Completed – No Interested Prospects',
  'Follow-up Required',
  'Partially Completed',
  'Unable to Complete',
];

/** Combined for filters that need historical + new values. */
export const SALES_ACTIVITY_TYPES = [
  ...SALES_ASSIGNMENT_OUTCOMES,
  ...SALES_LEGACY_ACTIVITY_TYPES,
];

export const FAR_REVIEW_STATUSES = ['Submitted', 'Reviewed', 'Needs Follow-up'];

export const COLLECTOR_OUTCOME_TYPES = [
  'Promise to Pay',
  'Customer Not Available',
  'Follow-up',
  'No Payment',
];

/** Path to a Visit Outcomes detail row (FAR or closed unpaid visit). */
export function visitOutcomeDetailPath(row) {
  if (row?.report_id != null) return `/collector/field-reports/${row.report_id}`;
  if (row?.visit_id != null) return `/collector/field-reports/visit/${row.visit_id}`;
  return '/collector/field-reports';
}

export const COLLECTOR_LEGACY_OUTCOME_TYPES = [
  'Collection',
  'Partial Collection',
];

export const COLLECTOR_INCIDENT_TYPES = [
  'Payment Dispute',
  'Customer Refused',
  'Safety / Aggression',
  'Location Issue',
];

export const FAR_PERIOD_OPTIONS = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This Week' },
  { value: 'all', label: 'All Reports' },
];

export const FAR_ROLE_OPTIONS = [
  { value: 'all', label: 'All Roles' },
  { value: 'collector', label: 'Collectors' },
  { value: 'sales', label: 'Sales Agents' },
];

export const FAR_SEVERITY_OPTIONS = [
  { value: 'all', label: 'All Severities' },
  { value: 'High', label: 'High' },
  { value: 'Critical', label: 'Critical' },
];

export const FAR_ACTIVITY_FILTER_GROUPS = [
  {
    label: 'Sales Agent Outcomes',
    options: SALES_ASSIGNMENT_OUTCOMES,
  },
  {
    label: 'Legacy Sales Activities',
    options: SALES_LEGACY_ACTIVITY_TYPES,
  },
  {
    label: 'Collector Outcomes',
    options: COLLECTOR_OUTCOME_TYPES,
  },
  {
    label: 'Legacy Collector Outcomes',
    options: COLLECTOR_LEGACY_OUTCOME_TYPES,
  },
  {
    label: 'Collector Incidents',
    options: COLLECTOR_INCIDENT_TYPES,
  },
];

export function isIncidentActivity(activityType) {
  return COLLECTOR_INCIDENT_TYPES.includes(String(activityType || '').trim());
}

export function visitOutcomeChip(activityType) {
  switch (String(activityType || '').trim()) {
    case 'Promise to Pay': return 'PTP Active';
    case 'Follow-up': return 'Follow-up';
    case 'Customer Not Available':
    case 'Customer Unavailable': return 'Not available';
    case 'Customer Refused': return 'Refused';
    case 'No Payment': return 'No Payment';
    case 'Collection':
    case 'Collected': return 'Collected';
    case 'Partial Collection':
    case 'Partial': return 'Partial';
    default: return String(activityType || '').trim() || '—';
  }
}

/** Mirror backend CASE_DECISION / CLOSING_REASONS (collectionFollowUp.js). */
export const CASE_DECISION = {
  RETURN_VISIT: 'return_visit',
  SEND_COLLECTOR: 'send_collector',
  HOLD: 'hold',
  CLOSE: 'close',
};

export const CASE_DECISION_MENU_LABELS = {
  return_visit: 'Return visit',
  send_collector: 'Send another collector',
  hold: 'Hold for review',
  close: 'Close case',
};

export const CLOSING_REASONS = [
  'Balance verified',
  'Customer will pay by normal due date',
  'Resolved with customer',
  'Balance error found and referred',
  'Other',
];

/** Human label for field_activity_reports.follow_up_reason (DB codes). */
export function followUpReasonLabel(reason) {
  switch (String(reason || '').trim().toLowerCase()) {
    case 'ptp': return 'Promise to Pay';
    case 'retry': return 'Retry (Not Available)';
    case 'bm_review': return 'Needs Branch Manager decision';
    case 'dispute_hold': return 'Dispute hold';
    case 'return_visit': return 'Return visit';
    default: return String(reason || '').trim() || '—';
  }
}

/** Desk Reason column: real refusal text when present; never blank. */
export function collectionCaseReasonLabel(report = {}) {
  const refusal = parseRefusalReasonFromRemarks(report.remarks);
  if (refusal) return refusal;
  const cleaned = cleanVisitOutcomeRemarks(report.remarks);
  if (cleaned) {
    const line = cleaned
      .split('\n')
      .map((part) => part.trim())
      .find((part) => part && !/^BM decision:/i.test(part));
    if (line) return line.length > 100 ? `${line.slice(0, 97)}…` : line;
  }
  const fallback = reasonForNoPaymentLabel(report);
  if (fallback && fallback !== '—') return fallback;
  const activity = String(report.activity_type || '').trim();
  if (activity) return activity;
  const coded = followUpReasonLabel(report.follow_up_reason);
  return coded !== '—' ? coded : 'Needs decision';
}

function shortMonthDay(isoDate) {
  const raw = String(isoDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const date = new Date(`${raw}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/**
 * Status chip for Needs decision / On hold rows.
 * New · Seen, decision still open · On hold · Return Dec 9 · Sent to name
 */
export function collectionCaseStatusLabel(report = {}, { collectorNameById } = {}) {
  const reason = String(report.follow_up_reason || '').toLowerCase();
  if (reason === 'dispute_hold') {
    const review = shortMonthDay(report.review_by);
    return review ? `On hold · review ${review}` : 'On hold';
  }
  if (reason === 'return_visit') {
    const assigneeId = Number(report.assignee_collector_id);
    const excludedId = Number(report.excluded_collector_id);
    const next = shortMonthDay(report.next_visit_date);
    if (Number.isFinite(assigneeId) && assigneeId > 0
      && Number.isFinite(excludedId) && excludedId > 0
      && assigneeId !== excludedId) {
      const name = report.assignee_collector_name
        || collectorNameById?.get?.(String(assigneeId))
        || `collector #${assigneeId}`;
      return `Sent to ${name}`;
    }
    if (next) return `Return ${next}`;
    return 'Return visit';
  }
  if (report.acknowledged_at || String(report.review_badge || '') === 'Acknowledged') {
    return 'Seen, decision still open';
  }
  return 'New';
}

/** Age since recorded (created_at), e.g. 3h / 2d. */
export function collectionCaseAgeLabel(createdAt) {
  if (!createdAt) return '—';
  const start = new Date(createdAt).getTime();
  if (!Number.isFinite(start)) return '—';
  const hours = Math.max(0, Math.floor((Date.now() - start) / 3600000));
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** Visit id formatted like other CORVEX codes (e.g. FV-000023). */
export function formatVisitCode(visitId) {
  const n = Number(visitId);
  if (!Number.isFinite(n) || n <= 0) return '—';
  return `FV-${String(Math.trunc(n)).padStart(6, '0')}`;
}

export function parseRefusalReasonFromRemarks(remarks = '') {
  const match = String(remarks || '').match(/Refusal reason:\s*(.+)/i);
  return match?.[1]?.trim() || null;
}

/** Strip GPS / captured-at lines from stored remarks for display. */
export function cleanVisitOutcomeRemarks(remarks = '') {
  return String(remarks || '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      if (/^GPS:\s*/i.test(line)) return false;
      if (/^Captured at:\s*/i.test(line)) return false;
      if (/^Suggested next attempt:\s*/i.test(line)) return false;
      return true;
    })
    .join('\n')
    .trim();
}

/**
 * Second list column: follow-up / reason for no payment (not the outcome itself).
 */
export function reasonForNoPaymentLabel(report = {}) {
  const status = String(report.follow_up_status || '').toLowerCase();
  const reason = String(report.follow_up_reason || '').toLowerCase();
  const na = Number(report.not_available_count);
  if (status === 'broken') return 'Broken promise';
  if (reason === 'ptp') {
    const date = report.promise_date ? String(report.promise_date).slice(0, 10) : null;
    return date ? `Promise date ${date}` : 'Promise to Pay';
  }
  if (reason === 'retry') {
    return Number.isFinite(na) && na > 0 ? `Retry (${na} of 3)` : 'Retry (Not Available)';
  }
  if (reason === 'bm_review') return 'Needs Branch Manager decision';
  if (reason === 'dispute_hold') return 'Dispute hold';
  const refusal = parseRefusalReasonFromRemarks(report.remarks);
  if (refusal) return refusal;
  return '—';
}

export function isOpenCollectionFollowUp(report = {}) {
  const status = String(report.follow_up_status || '').toLowerCase();
  const reason = String(report.follow_up_reason || '').toLowerCase();
  return status === 'open'
    && ['bm_review', 'dispute_hold'].includes(reason)
    && !report.is_superseded;
}

/**
 * Collector follow-up status for BM FAR + Dispatch desk labels.
 * Needs BM decision / On hold / Waiting on follow-up / Resolved.
 */
export function collectionFollowUpDeskStatus(report = {}) {
  const reason = String(report.follow_up_reason || '').toLowerCase();
  const status = String(report.follow_up_status || '').toLowerCase();

  if (status === 'open' && reason === 'dispute_hold') return 'On hold';
  if (status === 'open' && reason === 'bm_review') return 'Needs BM decision';
  if (status === 'open') return 'Waiting on follow-up';
  if (status === 'resolved' || status === 'kept' || status === 'broken') {
    return 'Resolved';
  }
  return null;
}

/** Collector list/detail Status column: Dispatch desk label. */
export function collectorFarStatusLabel(report = {}) {
  return collectionFollowUpDeskStatus(report) || 'Resolved';
}

/**
 * FAR status aligned with Needs decision desk chips when a collection case is open.
 */
export function collectionFarDeskAlignedStatus(report = {}, options = {}) {
  const reason = String(report.follow_up_reason || '').toLowerCase();
  const status = String(report.follow_up_status || '').toLowerCase();
  if (status === 'open' && ['bm_review', 'dispute_hold', 'return_visit'].includes(reason)) {
    return collectionCaseStatusLabel(report, options);
  }
  return collectorFarStatusLabel(report);
}

/** Latest BM decision line from FAR remarks (collector stop details). */
export function extractBmDecisionNote(remarks = '') {
  const lines = String(remarks || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const bm = lines.filter((line) => /^BM decision:/i.test(line)).pop();
  return bm || null;
}

function parseRevisionHistoryJson(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function visitStoryTitle(report = {}) {
  const activity = String(report.activity_type || report.visit_outcome || '').trim();
  const refusal = parseRefusalReasonFromRemarks(report.remarks || report.visit_remarks);
  if (/refus/i.test(activity) || refusal) {
    return refusal
      ? `Customer refused (${refusal}), no cash taken`
      : 'Customer refused, no cash taken';
  }
  if (/not available|unavailable/i.test(activity)) {
    return 'Customer not available, no cash taken';
  }
  if (/promise/i.test(activity)) return 'Promise to pay recorded, no cash taken';
  if (/dispute/i.test(activity)) return 'Payment dispute recorded, no cash taken';
  if (activity) return `${activity}, no cash taken`;
  return 'Visit outcome recorded, no cash taken';
}

function decisionTimelineTitle(action, event = {}) {
  const key = String(action || '').trim();
  if (CASE_DECISION_MENU_LABELS[key]) return CASE_DECISION_MENU_LABELS[key];
  if (key === 'acknowledged' || key === 'acknowledge') return 'Marked seen';
  if (key === 'balance_checked') return 'Balance checked';
  if (event?.meta?.closing_reason) return `Closed: ${event.meta.closing_reason}`;
  return String(key || 'Case update').replace(/_/g, ' ');
}

/** One timeline entry per visit + each revision step for customer Activity. */
export function buildCollectionCaseTimeline(cases = []) {
  const entries = [];
  for (const report of cases || []) {
    const reportId = report.report_id;
    const visitAt = report.created_at || report.scheduled_date || null;
    entries.push({
      key: `visit-${reportId || report.visit_id || visitAt}`,
      at: visitAt,
      kind: 'visit',
      title: visitStoryTitle(report),
      detail: cleanVisitOutcomeRemarks(report.remarks || report.visit_remarks) || null,
      reportId,
      visitId: report.visit_id || null,
      statusChip: report.case_status_chip
        || collectionFarDeskAlignedStatus(report)
        || null,
      collectorName: report.collector_name || null,
    });

    const history = parseRevisionHistoryJson(report.revision_history_json || report.revision_history);
    for (const event of history) {
      const action = String(event?.action || '').trim();
      if (!action) continue;
      entries.push({
        key: `rev-${reportId}-${event.at || ''}-${action}`,
        at: event.at || null,
        kind: 'decision',
        title: decisionTimelineTitle(action, event),
        detail: event.note ? String(event.note).trim() : null,
        reportId,
        visitId: report.visit_id || null,
        meta: event.meta || null,
        collectorName: null,
      });
    }
  }

  return entries
    .filter((entry) => entry.at)
    .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}

export function collectionFollowUpAckBadge(report = {}) {
  if (!isOpenCollectionFollowUp(report)) return null;
  if (report.acknowledged_at) {
    return report.acknowledged_by_name
      ? `Seen, decision still open · ${report.acknowledged_by_name}`
      : 'Seen, decision still open';
  }
  return 'New';
}

/** Stable list key for FAR rows or visit-only orphan outcomes. */
export function visitOutcomeListKey(row) {
  if (row?.report_id != null) return `report-${row.report_id}`;
  if (row?.visit_id != null) return `visit-${row.visit_id}`;
  return `row-${row?.created_at || Math.random()}`;
}

export function isSalesAssignmentOutcome(activityType) {
  return SALES_ASSIGNMENT_OUTCOMES.includes(String(activityType || '').trim());
}

export function severityTone(severity) {
  const value = String(severity || '').toLowerCase();
  if (value === 'critical') return 'critical';
  if (value === 'high') return 'high';
  return null;
}

export function reportPhotoSrc(photo) {
  if (typeof photo === 'string') {
    if (photo.startsWith('data:image/') || photo.startsWith('http://') || photo.startsWith('https://')) return photo;
  }
  return '';
}

export function outcomeLabel(activityType) {
  const value = String(activityType || '').trim();
  if (!value) return '—';
  if (isSalesAssignmentOutcome(value)) return value;
  if (SALES_LEGACY_ACTIVITY_TYPES.includes(value)) return `${value} (legacy)`;
  return value;
}
