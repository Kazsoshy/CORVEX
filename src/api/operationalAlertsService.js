import apiClient from './apiClient.js';

/** Age cue thresholds from created time (hours). Override with VITE_ALERT_AGE_AMBER_HOURS / VITE_ALERT_AGE_RED_HOURS. */
export const ALERT_AGE_AMBER_HOURS = Number(
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_ALERT_AGE_AMBER_HOURS
) || 24;
export const ALERT_AGE_RED_HOURS = Number(
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_ALERT_AGE_RED_HOURS
) || 48;

export const ALERT_DESK_CATEGORIES = ['Field Incident', 'Inventory', 'Other'];

export async function fetchOperationalAlerts(params = {}) {
  try {
    const response = await apiClient.get('/operational-alerts', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch operational alerts:', error);
    return {
      success: false,
      data: [],
      message: error?.response?.data?.message || 'Failed to load alerts.',
    };
  }
}

export async function patchOperationalAlert(id, body) {
  try {
    const response = await apiClient.patch(`/operational-alerts/${id}`, body);
    return response.data;
  } catch (error) {
    console.error('Failed to update operational alert:', error);
    return { success: false, message: error.response?.data?.message || 'Update failed.' };
  }
}

export async function fetchAlertAgingPolicies() {
  try {
    const response = await apiClient.get('/operational-alerts/aging-policies');
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error?.response?.data?.message || 'Failed to load alert aging policies.',
      data: {
        amberHours: ALERT_AGE_AMBER_HOURS,
        redHours: ALERT_AGE_RED_HOURS,
      },
      meta: null,
    };
  }
}

export async function saveAlertAgingPolicies(payload) {
  try {
    const response = await apiClient.put('/operational-alerts/aging-policies', payload);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error?.response?.data?.message || 'Failed to save alert aging policies.',
    };
  }
}

function formatDurationHours(ageHours) {
  if (ageHours == null || !Number.isFinite(ageHours)) return '—';
  if (ageHours < 24) return `${Math.max(0, ageHours)}h`;
  return `${Math.floor(ageHours / 24)}d`;
}

/** Turn raw enum / snake_case labels into readable copy (e.g. denies_debt → Denies Debt). */
export function formatAlertDisplayText(value) {
  const raw = String(value || '').trim();
  if (!raw) return '—';
  const spaced = raw
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!spaced) return '—';
  return spaced.replace(/\b([a-z])/g, (ch) => ch.toUpperCase());
}

export function mapOperationalAlertRow(row) {
  const created = row.created_at || row.time || row.date;
  const resolvedAt = row.resolved_at || null;
  const resolved = row.status === 'Resolved';
  const endMs = resolved && resolvedAt
    ? new Date(resolvedAt).getTime()
    : Date.now();
  const startMs = created ? new Date(created).getTime() : null;
  const ageMs = startMs != null && Number.isFinite(startMs) && Number.isFinite(endMs)
    ? Math.max(0, endMs - startMs)
    : null;
  const ageHours = ageMs != null ? Math.floor(ageMs / 3600000) : null;
  const ageLabel = formatDurationHours(ageHours);

  return {
    id: row.alert_id,
    type: row.alert_type,
    category: row.category || row.alert_type,
    branch: row.branch_name || '—',
    branchId: row.branch_id,
    title: row.title,
    message: row.message,
    severity: row.severity,
    time: created,
    date: created,
    status: row.status,
    resolved,
    assignedTo: row.assigned_to,
    assignedToName: row.assigned_to_name || null,
    assignedAt: row.assigned_at || null,
    resolvedAt,
    resolvedByName: row.resolved_by_name || null,
    resolutionNote: row.resolution_note || null,
    escalated: Boolean(row.escalated_at || row.escalated),
    escalatedAt: row.escalated_at || null,
    escalationReason: row.escalation_reason || null,
    entityType: row.entity_type || null,
    entityId: row.entity_id || null,
    linkPath: row.link_path || null,
    sourceKey: row.source_key || null,
    ageLabel,
    ageHours,
  };
}

/** One-line title for the list cell (no overlapping subtitle). */
export function alertListTitle(alert) {
  const title = formatAlertDisplayText(alert?.title);
  if (title && title !== '—') return title;
  const type = formatAlertDisplayText(alert?.type);
  return type !== '—' ? type : 'Alert';
}

/**
 * Parse labeled triage lines from alert.message (Collector, Customer code, Work date, Photo, …).
 * Unlabeled lines are remarks / description.
 */
export function parseAlertTriageFields(message) {
  const lines = String(message || '').split(/\r?\n/);
  const remarks = [];
  const meta = {};
  for (const line of lines) {
    const match = String(line).match(
      /^(Collector|Reporter|Customer code|Work date|Photo|Location|GPS|Customer ID|Report #)\s*:\s*(.*)$/i
    );
    if (match) {
      const label = match[1].toLowerCase();
      const value = String(match[2] || '').trim();
      if (label === 'collector' || label === 'reporter') meta.collector = value;
      else if (label === 'customer code') meta.customerCode = value;
      else if (label === 'work date') meta.workDate = value;
      else if (label === 'photo') meta.photo = value;
      else if (label === 'location') meta.location = value;
      else if (label === 'gps') meta.gps = value;
      else if (label === 'customer id') meta.customerId = value;
      else if (label === 'report #') meta.reportId = value;
      continue;
    }
    const reportMatch = String(line).match(/^Report\s*#\s*(\d+)\s*$/i);
    if (reportMatch) {
      meta.reportId = reportMatch[1];
      continue;
    }
    // Skip legacy duplicate meta that belonged on title/severity column.
    if (/^Activity:\s*/i.test(line) || /^Severity:\s*/i.test(line)) continue;
    if (String(line).trim()) remarks.push(line);
  }
  return {
    remarks: remarks.join('\n').trim(),
    collector: meta.collector || null,
    customerCode: meta.customerCode || null,
    workDate: meta.workDate || null,
    photo: meta.photo || null,
    location: meta.location || null,
    gps: meta.gps || null,
    customerId: meta.customerId || null,
    reportId: meta.reportId || null,
  };
}

/** First-line remarks teaser for the Alerts list. */
export function alertRemarksTeaser(alert, maxLen = 120) {
  const { remarks } = parseAlertTriageFields(alert?.message);
  let text = remarks;
  if (!text) {
    const first = String(alert?.message || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !/^(Activity|Severity|Collector|Reporter|Customer code|Work date|Photo|Location|GPS|Customer ID|Report)\b/i.test(l));
    text = first || '';
  }
  const oneLine = String(text).replace(/\s+/g, ' ').trim();
  if (!oneLine) return '';
  if (oneLine.length <= maxLen) return oneLine;
  return `${oneLine.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

/** True when View should land on Collector Dispatch Needs decision. */
export function alertLinksToDispatch(alert) {
  const path = String(alert?.linkPath || '').toLowerCase();
  return path.includes('needs_decision');
}

/** Severity label aligned with Field Activity Reports (Critical / High / Medium / Low). */
export function alertSeverityLabel(severity) {
  const value = String(severity || '').trim();
  if (value === 'Warning') return 'Medium';
  if (value === 'Informational' || value === 'Info') return 'Low';
  if (['Critical', 'High', 'Medium', 'Low'].includes(value)) return value;
  return value || 'Medium';
}

/**
 * Age cue based on created time (not assignment). Open alerts only.
 * @returns {'amber'|'red'|null}
 */
export function alertAgeCue(alert, {
  amberHours = ALERT_AGE_AMBER_HOURS,
  redHours = ALERT_AGE_RED_HOURS,
} = {}) {
  if (!alert || alert.resolved) return null;
  const hours = alert.ageHours;
  if (hours == null || !Number.isFinite(hours)) return null;
  if (hours >= redHours) return 'red';
  if (hours >= amberHours) return 'amber';
  return null;
}

const ALERT_DESK_VIEWS = new Set(['open', 'escalated', 'resolved']);

/**
 * Status tab for the Alerts & Exceptions desk.
 * Reads ?status= (open | escalated | resolved). Defaults to open for BM and OM.
 */
export function resolveAlertDeskView(search = '', { isOperatingManager: _isOm = false } = {}) {
  const raw = new URLSearchParams(String(search || '')).get('status');
  const key = String(raw || '').trim().toLowerCase();
  if (ALERT_DESK_VIEWS.has(key)) return key;
  return 'open';
}

/** Build a deep-link path under the role ops base. */
export function alertDeepLink(alert, opsBase = '/branch-manager') {
  const omOps = String(opsBase || '').startsWith('/operating-manager');
  const omAlerts = '/operating-manager/operations/alerts?status=Escalated';
  const remapOmFieldPath = (path) => {
    if (!path) return path;
    if (/\/field-operations(\/|$)/.test(path) || /\/field-activity-reports(\/|$)/.test(path)) {
      return omOps || path.startsWith('/operating-manager') ? omAlerts : path;
    }
    return path;
  };

  const raw = String(alert?.linkPath || '').trim();
  if (raw) {
    if (
      raw.startsWith('/operating-manager')
      || raw.startsWith('/branch-manager')
      || raw.startsWith('/sales')
      || raw.startsWith('/collector')
    ) {
      return remapOmFieldPath(raw);
    }
    const path = raw.replace(/^\//, '');
    return remapOmFieldPath(`${opsBase}/${path}`);
  }
  if (alert?.entityType === 'field_report' && alert.entityId) {
    if (omOps) return omAlerts;
    const tip = `${alert.title || ''} ${alert.type || ''}`.toLowerCase();
    if (tip.includes('refused') || tip.includes('dispute')) {
      return `${opsBase}/field-operations/collectors?desk=needs_decision`;
    }
    return `${opsBase}/field-activity-reports/${alert.entityId}`;
  }
  if (alert?.entityType === 'product') {
    return `${opsBase}/branch-inventory`;
  }
  if (alert?.entityType === 'stock_count') {
    return `${opsBase}/approval-center`;
  }
  if (alert?.entityType === 'customer' && alert.entityId) {
    return `${opsBase}/customers/${alert.entityId}`;
  }
  const cat = String(alert?.category || alert?.type || '').toLowerCase();
  if (cat.includes('field')) {
    if (omOps) return omAlerts;
    return `${opsBase}/field-operations/collectors?desk=needs_decision`;
  }
  if (cat.includes('inventor') || cat.includes('stock')) {
    return `${opsBase}/branch-inventory`;
  }
  return `${opsBase}/alerts`;
}
