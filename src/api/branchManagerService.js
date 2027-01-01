import apiClient, { getApiErrorMessage } from './apiClient.js';

export async function getBranchAnalytics(params = {}) {
  try {
    const response = await apiClient.get('/branch-manager/analytics', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch branch analytics:', error);
    return {
      success: false,
      data: null,
      message: error?.response?.data?.message || 'Failed to fetch analytics.',
    };
  }
}

export async function getBranchStaff(params = {}) {
  try {
    const response = await apiClient.get('/branch-manager/staff', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch branch staff:', error);
    return { success: false, data: { collectors: [], salesAgents: [] } };
  }
}

/** Period-scoped evaluation metrics. Supports from/to/preset (and legacy period). */
export async function getStaffPerformance(params = {}) {
  try {
    const response = await apiClient.get('/branch-manager/staff-performance', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch staff performance:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load staff performance.',
      data: null,
    };
  }
}

/** Optional BM targets (system_settings JSON per branch). */
export async function getStaffPerformanceTargets() {
  try {
    const response = await apiClient.get('/branch-manager/staff-performance/targets');
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load staff performance targets.',
      data: null,
    };
  }
}

export async function saveStaffPerformanceTargets(targets) {
  try {
    const response = await apiClient.put('/branch-manager/staff-performance/targets', { targets });
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to save staff performance targets.',
      data: null,
    };
  }
}

/** Scorecard detail for one staff member. role: 'collector' | 'sales' */
export async function getStaffPerformanceScorecard(role, staffId, params = {}) {
  try {
    const response = await apiClient.get(
      `/branch-manager/staff-performance/${encodeURIComponent(role)}/${encodeURIComponent(staffId)}`,
      { params },
    );
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load staff scorecard.',
      data: null,
    };
  }
}

export async function getBranchCustomers() {
  try {
    const response = await apiClient.get('/branch-manager/customers');
    return response.data;
  } catch (error) {
    console.error('Failed to fetch branch customers:', error);
    return { success: false, data: { customers: [], mapAccounts: [] } };
  }
}

export async function getSawMapRoads(params = {}) {
  try {
    const response = await apiClient.get('/branch-manager/map/saw-roads', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch SAW road routes:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load SAW road routes.',
      data: [],
    };
  }
}

export async function getBranchMap(params = {}) {
  try {
    const response = await apiClient.get('/branch-manager/map', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch branch map:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load map data.',
      data: null,
    };
  }
}

export async function getBranchCustomerById(id) {
  try {
    const response = await apiClient.get(`/branch-manager/customers/${id}`);
    return response.data;
  } catch (error) {
    console.error('Failed to fetch branch customer:', error);
    return { success: false, data: null };
  }
}

export async function getBranchAlerts() {
  try {
    const response = await apiClient.get('/branch-manager/alerts');
    return response.data;
  } catch (error) {
    console.error('Failed to fetch branch alerts:', error);
    return {
      success: false,
      data: { alerts: [] },
      message: getApiErrorMessage(error, 'Failed to load alerts.'),
    };
  }
}

export async function getBranchAuditLogs(params = {}) {
  try {
    const response = await apiClient.get('/branch-manager/audit-logs', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch branch audit logs:', error);
    return {
      success: false,
      data: [],
      message: getApiErrorMessage(error, 'Failed to load branch activity.'),
    };
  }
}

export async function getBranchCollectorDetail(collectorId, params = {}) {
  try {
    const response = await apiClient.get(`/branch-manager/staff/collectors/${collectorId}`, {
      params,
      timeout: 30000,
    });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch collector detail:', error);
    return {
      success: false,
      message: error.response?.data?.message || error.message || 'Failed to load collector detail.',
      data: null,
    };
  }
}

export async function fetchCollectorSawPriority(collectorId, params = {}) {
  try {
    const response = await apiClient.get(
      `/branch-manager/staff/collectors/${collectorId}/saw-priority`,
      { params }
    );
    return response.data;
  } catch (error) {
    console.error('Failed to fetch collector priority list:', error);
    return { success: false, data: [], meta: null };
  }
}

export async function previewCollectorCollectionRoute(collectorId, body) {
  try {
    // Road geometry (OSRM) can exceed the default 10s client timeout.
    const response = await apiClient.post(
      `/branch-manager/staff/collectors/${collectorId}/route-preview`,
      body,
      { timeout: 45000 }
    );
    return response.data;
  } catch (error) {
    console.error('Failed to preview collection route:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to preview route.',
      data: [],
      meta: null,
    };
  }
}

export async function assignCollectorCollectionRoute(collectorId, body) {
  try {
    const response = await apiClient.post(
      `/branch-manager/staff/collectors/${collectorId}/collection-assignments`,
      body
    );
    return response.data;
  } catch (error) {
    console.error('Failed to assign collection route:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to assign collection visits.',
      data: error.response?.data?.data || null,
    };
  }
}

export async function unpublishCollectorCollectionRoute(collectorId, body) {
  try {
    const response = await apiClient.delete(
      `/branch-manager/staff/collectors/${collectorId}/collection-assignments`,
      { data: body }
    );
    return response.data;
  } catch (error) {
    console.error('Failed to unpublish collection route:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to unpublish collection visits.',
      data: error.response?.data?.data || null,
    };
  }
}

/** Clear earlier Pending stops and return candidates for the target work date (does not publish). */
export async function rebookCollectorIncompleteCollection(collectorId, body) {
  try {
    const response = await apiClient.post(
      `/branch-manager/staff/collectors/${collectorId}/collection-rebook-incomplete`,
      body,
      { timeout: 45000 }
    );
    return response.data;
  } catch (error) {
    console.error('Failed to rebook incomplete collection visits:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to rebook incomplete visits.',
      data: error.response?.data?.data || null,
    };
  }
}

export async function fetchCollectorTerritories(collectorId) {
  try {
    const response = await apiClient.get(
      `/branch-manager/staff/collectors/${collectorId}/territories`
    );
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load collector territories.',
      data: [],
    };
  }
}

export async function updateCollectorTerritories(collectorId, territoryIds) {
  try {
    const response = await apiClient.put(
      `/branch-manager/staff/collectors/${collectorId}/territories`,
      { territory_ids: territoryIds }
    );
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to update collector territories.',
      data: [],
    };
  }
}

export async function fetchTerritoryCollectors(territoryId) {
  try {
    const response = await apiClient.get(`/branch-manager/territories/${territoryId}/collectors`);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load territory collectors.',
      data: [],
    };
  }
}

export async function updateTerritoryCollectors(territoryId, collectorIds) {
  try {
    const response = await apiClient.put(
      `/branch-manager/territories/${territoryId}/collectors`,
      { collector_ids: collectorIds }
    );
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to update territory collectors.',
      data: [],
    };
  }
}

export async function fetchCollectorUnavailability(params = {}) {
  try {
    const response = await apiClient.get('/branch-manager/collector-unavailability', { params });
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load unavailability.',
      data: [],
    };
  }
}

export async function updateCollectorUnavailability(id, body) {
  try {
    const response = await apiClient.patch(`/branch-manager/collector-unavailability/${id}`, body);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to update unavailability.',
    };
  }
}

export async function fetchCollectorBookCoverage(params = {}) {
  try {
    const response = await apiClient.get('/branch-manager/collector-book-coverage', { params });
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load book coverage.',
      data: [],
    };
  }
}

export async function fetchCoverSuggestions(params = {}) {
  try {
    const response = await apiClient.get('/branch-manager/collector-book-coverage/suggestions', { params });
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load cover suggestions.',
      data: { suggestions: [], splitByZone: [] },
    };
  }
}

export async function createCollectorBookCoverage(body) {
  try {
    const response = await apiClient.post('/branch-manager/collector-book-coverage', body);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to create coverage.',
      data: error.response?.data?.data || null,
    };
  }
}

export async function cancelCollectorBookCoverage(id) {
  try {
    const response = await apiClient.patch(`/branch-manager/collector-book-coverage/${id}`, {
      status: 'Cancelled',
    });
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to cancel coverage.',
    };
  }
}

/** Branch-wide (or collector-filtered) synthetic collection route history — read-only. */
export async function getCollectorRouteHistory(params = {}) {
  try {
    const response = await apiClient.get('/branch-manager/collection-routes', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch collection route history:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load collection route history.',
      data: [],
    };
  }
}

export async function getCollectorRouteDetail(collectorId, workDate) {
  try {
    const response = await apiClient.get(
      `/branch-manager/collection-routes/${collectorId}/${workDate}`
    );
    return response.data;
  } catch (error) {
    console.error('Failed to fetch collection route detail:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load route detail.',
      data: null,
    };
  }
}

export async function getFieldActivityReports(params = {}) {
  try {
    const response = await apiClient.get('/branch-manager/field-activity-reports', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch field activity reports:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load field activity reports.',
      data: [],
    };
  }
}

export async function getFieldActivityReport(reportId) {
  try {
    const response = await apiClient.get(`/branch-manager/field-activity-reports/${reportId}`);
    return response.data;
  } catch (error) {
    console.error('Failed to fetch field activity report:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load field activity report.',
      data: null,
    };
  }
}

export async function reviewFieldActivityReport(reportId, body = {}) {
  try {
    const response = await apiClient.patch(`/branch-manager/field-activity-reports/${reportId}/review`, body);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to update report review.',
      data: null,
    };
  }
}

export async function reopenFieldActivityReportEdit(reportId, body = {}) {
  try {
    const response = await apiClient.post(`/branch-manager/field-activity-reports/${reportId}/reopen-edit`, body);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to reopen report editing.',
      data: null,
    };
  }
}

export async function getCollectionFollowUpNeedsDecision(params = {}) {
  try {
    const response = await apiClient.get('/branch-manager/collection-follow-up/needs-decision', {
      params,
    });
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load Needs decision list.',
      data: [],
      count: 0,
    };
  }
}

export async function getCollectionFollowUpOnHold(params = {}) {
  try {
    const response = await apiClient.get('/branch-manager/collection-follow-up/on-hold', {
      params,
    });
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load On hold list.',
      data: [],
      count: 0,
    };
  }
}

export async function getCollectionFollowUpWaiting(params = {}) {
  try {
    const response = await apiClient.get('/branch-manager/collection-follow-up/waiting', {
      params,
    });
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load Waiting follow-up list.',
      data: [],
      count: 0,
    };
  }
}

export async function acknowledgeCollectionFollowUp(reportId) {
  try {
    const response = await apiClient.post(
      `/branch-manager/collection-follow-up/${reportId}/acknowledge`
    );
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to acknowledge follow-up.',
      data: null,
    };
  }
}

/**
 * Resolve a Needs-decision / On-hold case.
 * body.action: return_visit | send_collector | hold | close
 *   (legacy retry_date / reassign_note still accepted by API)
 * Common: note (required)
 * return_visit: next_visit_date | retry_date
 * send_collector: assignee_collector_id | reassign_collector_id, optional next_visit_date
 * hold: review_by
 * close: closing_reason; dispute cases may require balance_checked
 */
export async function resolveCollectionFollowUp(reportId, body = {}) {
  try {
    const response = await apiClient.post(
      `/branch-manager/collection-follow-up/${reportId}/resolve`,
      body
    );
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to save follow-up decision.',
      data: null,
    };
  }
}

export async function getBranchSalesAgentDetail(agentId, params = {}) {
  try {
    const response = await apiClient.get(`/branch-manager/staff/sales/${agentId}`, { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch sales agent detail:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load sales agent detail.',
      data: null,
    };
  }
}

export async function getSalesAgentAreaAssignments(agentId, params = {}) {
  try {
    const response = await apiClient.get(`/branch-manager/staff/sales/${agentId}/area-assignments`, { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch sales area assignments:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load area assignments.',
      data: [],
    };
  }
}

/** Referred customers, book accounts, and prospects for one sales area — read-only. */
export async function getSalesAreaAssignmentCustomers(agentId, assignmentId) {
  try {
    const response = await apiClient.get(
      `/branch-manager/staff/sales/${agentId}/area-assignments/${assignmentId}/customers`
    );
    return response.data;
  } catch (error) {
    console.error('Failed to fetch area customers:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load area customers.',
      data: [],
    };
  }
}

/** Branch-wide (or agent-filtered) sales assignment history — read-only. */
export async function getSalesAreaAssignmentHistory(params = {}) {
  try {
    const response = await apiClient.get('/branch-manager/sales-area-assignments', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch sales assignment history:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load assignment history.',
      data: [],
    };
  }
}

export async function assignSalesAgentArea(agentId, body) {
  try {
    const response = await apiClient.post(
      `/branch-manager/staff/sales/${agentId}/area-assignments`,
      body
    );
    return response.data;
  } catch (error) {
    console.error('Failed to assign sales area:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to assign area.',
      data: error.response?.data?.data || null,
    };
  }
}

export async function updateSalesAgentAreaAssignment(agentId, assignmentId, body) {
  try {
    const response = await apiClient.patch(
      `/branch-manager/staff/sales/${agentId}/area-assignments/${assignmentId}`,
      body
    );
    return response.data;
  } catch (error) {
    console.error('Failed to update sales area assignment:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to update assignment.',
      data: error.response?.data?.data || null,
    };
  }
}

export async function fetchBranchProducts(params = {}) {
  try {
    const response = await apiClient.get('/products', {
      params: { limit: 100, status: undefined, ...params },
    });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch products:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load products.',
      data: [],
    };
  }
}

export async function fetchOfficeCollectionCandidates() {
  try {
    const response = await apiClient.get('/branch-manager/office-collections/candidates');
    return response.data;
  } catch (error) {
    console.error('Failed to load office collection members:', error);
    return {
      success: false,
      data: { members: [], pending: [] },
      message: error.response?.data?.message || 'Failed to load office collection members.',
    };
  }
}

export async function submitBranchOfficeCollectionBatch(body) {
  try {
    const response = await apiClient.post('/branch-manager/office-collections/batch', body);
    return response.data;
  } catch (error) {
    console.error('Failed to record office collections:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to record office collections.',
    };
  }
}

export async function getBranchPaymentSettings() {
  try {
    const response = await apiClient.get('/branches/me/payment-settings');
    return response.data;
  } catch (error) {
    console.error('Failed to load branch payment settings:', error);
    return {
      success: false,
      message: error?.response?.data?.message || 'Failed to load payment settings.',
      data: null,
    };
  }
}

export async function updateBranchPaymentSettings(payload) {
  try {
    const response = await apiClient.patch('/branches/me/payment-settings', payload);
    return response.data;
  } catch (error) {
    console.error('Failed to update branch payment settings:', error);
    return {
      success: false,
      message: error?.response?.data?.message || 'Failed to save payment settings.',
      data: null,
    };
  }
}

export async function getSpotCashPickups() {
  try {
    const response = await apiClient.get('/branch-manager/spot-cash-pickups');
    return response.data;
  } catch (error) {
    console.error('Failed to load Spot Cash pickups:', error);
    return {
      success: false,
      message: error?.response?.data?.message || 'Failed to load Spot Cash pickups.',
      data: [],
    };
  }
}

export async function assignSpotCashPickup(invoiceId, body) {
  try {
    const response = await apiClient.post(
      `/branch-manager/spot-cash-pickups/${invoiceId}/assign`,
      body
    );
    return response.data;
  } catch (error) {
    console.error('Failed to assign Spot Cash pickup:', error);
    return {
      success: false,
      message: error?.response?.data?.message || 'Failed to assign pickup.',
      data: error?.response?.data?.data || null,
    };
  }
}

export async function getMissedSpotCashPickups() {
  try {
    const response = await apiClient.get('/branch-manager/spot-cash-missed');
    return response.data;
  } catch (error) {
    console.error('Failed to load missed Spot Cash pickups:', error);
    return {
      success: false,
      message: error?.response?.data?.message || 'Failed to load missed Spot Cash pickups.',
      data: [],
    };
  }
}

export async function getMissedSpotCashReport() {
  try {
    const response = await apiClient.get('/branch-manager/spot-cash-missed/report');
    return response.data;
  } catch (error) {
    console.error('Failed to load missed Spot Cash report:', error);
    return {
      success: false,
      message: error?.response?.data?.message || 'Failed to load report.',
      data: { by_cause: [], by_collector: [] },
    };
  }
}

export async function reassignMissedSpotCash(invoiceId, body) {
  try {
    const response = await apiClient.post(
      `/branch-manager/spot-cash-missed/${invoiceId}/reassign`,
      body
    );
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error?.response?.data?.message || 'Failed to reassign.',
      data: null,
    };
  }
}

export async function scheduleNextDayMissedSpotCash(invoiceId, body) {
  try {
    const response = await apiClient.post(
      `/branch-manager/spot-cash-missed/${invoiceId}/schedule-next-day`,
      body
    );
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error?.response?.data?.message || 'Failed to schedule next-day pickup.',
      data: null,
    };
  }
}

export async function voidMissedSpotCash(invoiceId, body) {
  try {
    const response = await apiClient.post(
      `/branch-manager/spot-cash-missed/${invoiceId}/void`,
      body
    );
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error?.response?.data?.message || 'Failed to void Spot Cash sale.',
      data: null,
    };
  }
}
