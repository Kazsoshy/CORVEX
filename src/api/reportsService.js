import apiClient from './apiClient.js';

function normalizeReportParams(input) {
  if (input === undefined || input === null) return {};
  if (typeof input === 'number' || typeof input === 'string') {
    return { branch_id: input };
  }
  return { ...input };
}

export async function getReportCollection(branchId) {
  try {
    const params = normalizeReportParams(branchId);
    const response = await apiClient.get('/reports/collection', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch collection report:', error);
    return {
      success: false,
      data: null,
      message: error.response?.data?.message || 'Failed to load collection report.',
    };
  }
}

export async function getReportSales(branchId) {
  try {
    const params = normalizeReportParams(branchId);
    const response = await apiClient.get('/reports/sales', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch sales report:', error);
    return {
      success: false,
      data: null,
      message: error.response?.data?.message || 'Failed to load sales report.',
    };
  }
}

export async function getReportInventory(branchId) {
  try {
    const params = normalizeReportParams(branchId);
    const response = await apiClient.get('/reports/inventory', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch inventory report:', error);
    return { success: false, data: null };
  }
}

/** Server-paged product movement (OM / Super Admin tables). params: from, to, preset, branch_id, movement_branch_id, page. */
/**
 * Records one export in the audit log. The server resolves the branches itself.
 * @param {{ tab: string, format: 'pdf'|'excel', from: string, to: string, preset?: string, branch_id?: string, rows: number, detail?: string }} payload
 */
export async function logReportExport(payload) {
  try {
    const response = await apiClient.post('/reports/export-audit', payload);
    return response.data;
  } catch (error) {
    console.error('Failed to record report export:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Could not record the export.',
    };
  }
}

export async function getReportInventoryAnalysis(params) {
  try {
    const response = await apiClient.get('/reports/inventory/analysis', { params: normalizeReportParams(params) });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch inventory analysis:', error);
    return {
      success: false,
      data: null,
      message: error.response?.data?.message || 'Failed to load inventory analysis.',
    };
  }
}

export async function getReportInventoryMovement(params) {
  try {
    const response = await apiClient.get('/reports/inventory/movement', { params: normalizeReportParams(params) });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch product movement:', error);
    return {
      success: false,
      data: null,
      message: error.response?.data?.message || 'Failed to load product movement.',
    };
  }
}

export async function getReportDelinquency(branchId) {
  try {
    const params = normalizeReportParams(branchId);
    const response = await apiClient.get('/reports/delinquency', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch delinquency report:', error);
    return {
      success: false,
      data: null,
      message: error.response?.data?.message || 'Failed to load delinquency report.',
    };
  }
}

export async function getReportCompliance(branchId) {
  try {
    const params = normalizeReportParams(branchId);
    const response = await apiClient.get('/reports/compliance', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch compliance report:', error);
    return { success: false, data: null };
  }
}

export async function getReportKPI(branchId) {
  try {
    const params = normalizeReportParams(branchId);
    const response = await apiClient.get('/reports/kpi', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch KPI report:', error);
    return {
      success: false,
      data: null,
      message: error.response?.data?.message || 'Failed to load KPI report.',
    };
  }
}

export async function getExecutiveDashboard(branchId) {
  try {
    const params = normalizeReportParams(branchId);
    const response = await apiClient.get('/reports/executive', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch executive dashboard:', error);
    return { success: false, data: null };
  }
}

export async function savePerformanceTargets(collectionDaily, salesDaily) {
  try {
    const response = await apiClient.patch('/reports/targets', { collectionDaily, salesDaily });
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error?.response?.data?.message || 'Failed to save targets.',
    };
  }
}

/** OM / Super Admin staff oversight (teams, exceptions, directory). */
export async function getReportStaffOversight(params = {}) {
  try {
    const response = await apiClient.get('/reports/staff-oversight', { params: normalizeReportParams(params) });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch staff oversight:', error);
    return {
      success: false,
      data: null,
      message: error.response?.data?.message || 'Failed to load staff oversight.',
    };
  }
}

/** OM / Super Admin Branch Comparison (shared loaders only). */
export async function getReportBranchComparison(params = {}) {
  try {
    const response = await apiClient.get('/reports/branch-comparison', { params: normalizeReportParams(params) });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch branch comparison:', error);
    return {
      success: false,
      data: null,
      message: error.response?.data?.message || 'Failed to load branch comparison.',
    };
  }
}

export async function getOperatingManagerAnalytics(params = {}) {
  try {
    const response = await apiClient.get('/reports/operating-manager', { params: normalizeReportParams(params) });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch operating manager analytics:', error);
    return {
      success: false,
      data: null,
      message: error.response?.data?.message || 'Failed to load operating manager analytics.',
    };
  }
}

export async function getReportInvoices(params = {}) {
  try {
    const response = await apiClient.get('/reports/invoices', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch invoices report:', error);
    return { success: false, data: [] };
  }
}

export async function getPerformanceHistory(branchId) {
  try {
    const params = normalizeReportParams(branchId);
    const response = await apiClient.get('/reports/performance-history', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch performance history:', error);
    return { success: false, data: null };
  }
}

export async function getCreditHistory(params = {}) {
  try {
    const response = await apiClient.get('/reports/credit-history', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch payment history:', error);
    return {
      success: false,
      data: [],
      count: 0,
      message: error?.response?.data?.message || 'Failed to load payment history.',
    };
  }
}

export async function getCreditHistoryById(id) {
  try {
    const response = await apiClient.get(`/reports/credit-history/${id}`);
    return response.data;
  } catch (error) {
    return {
      success: false,
      data: null,
      message: error?.response?.data?.message || 'Failed to load payment record.',
    };
  }
}

export async function logPaymentProofAccess(id, action = 'download') {
  try {
    const response = await apiClient.post(`/reports/credit-history/${id}/proof-access`, { action });
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error?.response?.data?.message || 'Failed to log proof access.',
    };
  }
}

export async function requestPaymentVoidCorrection(id, reason) {
  try {
    const response = await apiClient.post(`/reports/credit-history/${id}/void-request`, { reason });
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error?.response?.data?.message || 'Failed to submit void/correction request.',
    };
  }
}

/** Underlying records for a clicked chart slice (Sales / BM / OM). */
export async function fetchChartDetails(params = {}) {
  try {
    const response = await apiClient.get('/reports/chart-details', { params: normalizeReportParams(params) });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch chart details:', error);
    return {
      success: false,
      data: null,
      message: error?.response?.data?.message || 'Failed to load chart details.',
    };
  }
}
