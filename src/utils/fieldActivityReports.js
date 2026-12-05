/** Shared Field Activity Report labels for BM / Sales / Collector UIs. */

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
