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

export function mapOperationalAlertRow(row) {
  const created = row.created_at || row.time || row.date;
  const ageMs = created ? Date.now() - new Date(created).getTime() : null;
  const ageHours = ageMs != null && Number.isFinite(ageMs) ? Math.max(0, Math.floor(ageMs / 3600000)) : null;
  let ageLabel = '—';
  if (ageHours != null) {
    if (ageHours < 24) ageLabel = `${ageHours}h`;
    else ageLabel = `${Math.floor(ageHours / 24)}d`;
  }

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
    resolved: row.status === 'Resolved',
    assignedTo: row.assigned_to,
    assignedToName: row.assigned_to_name || null,
    assignedAt: row.assigned_at || null,
    resolvedAt: row.resolved_at || null,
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
  const title = String(alert?.title || '').trim();
  if (title) return title;
  return String(alert?.type || 'Alert').trim() || 'Alert';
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

/** Build a deep-link path under the role ops base. */
export function alertDeepLink(alert, opsBase = '/branch-manager') {
  const raw = String(alert?.linkPath || '').trim();
  if (raw) {
    if (
      raw.startsWith('/operating-manager')
      || raw.startsWith('/branch-manager')
      || raw.startsWith('/sales')
      || raw.startsWith('/collector')
    ) {
      return raw;
    }
    const path = raw.replace(/^\//, '');
    return `${opsBase}/${path}`;
  }
  if (alert?.entityType === 'field_report' && alert.entityId) {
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
    return `${opsBase}/field-operations/collectors?desk=needs_decision`;
  }
  if (cat.includes('inventor') || cat.includes('stock')) {
    return `${opsBase}/branch-inventory`;
  }
  return `${opsBase}/alerts`;
}
