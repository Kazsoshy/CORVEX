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

/** Human label for field_activity_reports.follow_up_reason (DB codes). */
export function followUpReasonLabel(reason) {
  switch (String(reason || '').trim().toLowerCase()) {
    case 'ptp': return 'Promise to Pay';
    case 'retry': return 'Retry (Not Available)';
    case 'bm_review': return 'Needs Branch Manager decision';
    case 'dispute_hold': return 'Dispute hold';
    default: return String(reason || '').trim() || '—';
  }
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
 * Status shown on BM FAR Needs decision / Waiting desk — aligned with follow-up state.
 */
export function collectionFollowUpDeskStatus(report = {}) {
  const reason = String(report.follow_up_reason || '').toLowerCase();
  const status = String(report.follow_up_status || '').toLowerCase();
  const remarks = String(report.remarks || '');

  if (status === 'open' && (reason === 'bm_review' || reason === 'dispute_hold')) {
    return 'Needs BM decision';
  }
  if (status === 'open' && reason === 'ptp') return 'Promise to Pay';
  if (status === 'open' && reason === 'retry') return 'Waiting on follow-up';
  if (status === 'resolved' || status === 'kept' || status === 'broken') {
    if (/BM decision: retry on/i.test(remarks)) {
      const m = remarks.match(/BM decision: retry on\s+(\d{4}-\d{2}-\d{2})/i);
      return m ? `Retry on ${m[1]}` : 'Retry scheduled';
    }
    if (/BM decision: hold/i.test(remarks)) return 'Held';
    if (/BM decision: reassign/i.test(remarks)) return 'Reassigned';
    if (status === 'broken') return 'Broken promise';
    if (status === 'kept') return 'Promise kept';
    return 'Decided';
  }
  return null;
}

export function collectionFollowUpAckBadge(report = {}) {
  if (!isOpenCollectionFollowUp(report)) return null;
  if (report.acknowledged_at) {
    return report.acknowledged_by_name
      ? `Acknowledged · ${report.acknowledged_by_name}`
      : 'Acknowledged';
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
