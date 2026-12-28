import apiClient, { getApiErrorMessage } from './apiClient.js';

export async function fetchCreditInvestigations(params = {}) {
  try {
    const response = await apiClient.get('/approvals/credit-investigations', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch credit investigations:', error);
    return {
      success: false,
      data: [],
      message: getApiErrorMessage(error, 'Failed to load credit investigations.'),
    };
  }
}

export async function fetchCreditInvestigationById(id) {
  try {
    const response = await apiClient.get(`/approvals/credit-investigations/${id}`);
    return response.data;
  } catch (error) {
    console.error('Failed to fetch credit investigation:', error);
    return {
      success: false,
      data: null,
      message: getApiErrorMessage(error, 'Failed to load credit investigation.'),
    };
  }
}

export async function patchCreditInvestigation(id, body) {
  try {
    const response = await apiClient.patch(`/approvals/credit-investigations/${id}`, body);
    return response.data;
  } catch (error) {
    console.error('Failed to update credit investigation:', error);
    const payload = error.response?.data;
    return {
      success: false,
      message: getApiErrorMessage(error, 'Update failed.'),
      code: payload?.code || null,
      data: payload?.data || null,
    };
  }
}

/** BM/OM consolidated cross-branch obligations for a credit investigation. */
export async function fetchCustomerCreditProfile(customerId) {
  try {
    const response = await apiClient.get(`/approvals/customers/${customerId}/credit-profile`);
    return response.data;
  } catch (error) {
    return {
      success: false,
      data: null,
      message: getApiErrorMessage(error, 'Failed to load credit profile.'),
    };
  }
}

export async function fetchCiConsolidatedVerification(ciId) {
  try {
    const response = await apiClient.get(
      `/approvals/credit-investigations/${ciId}/consolidated-verification`
    );
    return response.data;
  } catch (error) {
    console.error('Failed to fetch consolidated verification:', error);
    return {
      success: false,
      data: null,
      message: getApiErrorMessage(error, 'Failed to load consolidated verification.'),
    };
  }
}

export async function patchCreditInvestigationPreferredDueDay(id, paymentDueDay) {
  try {
    const response = await apiClient.patch(`/approvals/credit-investigations/${id}/preferred-due-day`, {
      requested_payment_due_day: Number(paymentDueDay),
    });
    return response.data;
  } catch (error) {
    console.error('Failed to set preferred due day:', error);
    return {
      success: false,
      message: getApiErrorMessage(error, 'Failed to set preferred due day.'),
    };
  }
}

export async function fetchSpecialCollectionRequests() {
  try {
    const response = await apiClient.get('/approvals/special-collections');
    return response.data;
  } catch (error) {
    console.error('Failed to fetch special collections:', error);
    return {
      success: false,
      data: [],
      message: getApiErrorMessage(error, 'Failed to load special collections.'),
    };
  }
}

export async function patchSpecialCollectionRequest(id, body) {
  try {
    const response = await apiClient.patch(`/approvals/special-collections/${id}`, body);
    return response.data;
  } catch (error) {
    console.error('Failed to update special collection:', error);
    return { success: false, message: getApiErrorMessage(error, 'Update failed.') };
  }
}

export async function fetchPendingSalesInvoices() {
  try {
    const response = await apiClient.get('/approvals/sales-invoices');
    return response.data;
  } catch (error) {
    console.error('Failed to fetch invoices for review:', error);
    return {
      success: false,
      data: [],
      message: getApiErrorMessage(error, 'Failed to load invoices for review.'),
    };
  }
}

export async function fetchPendingSalesInvoiceById(id) {
  try {
    const response = await apiClient.get(`/approvals/sales-invoices/${id}`);
    return response.data;
  } catch (error) {
    return {
      success: false,
      data: null,
      message: getApiErrorMessage(error, 'Failed to load invoice detail.'),
    };
  }
}

export async function patchSalesInvoiceReview(id, body) {
  try {
    const response = await apiClient.patch(`/approvals/sales-invoices/${id}`, body);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: getApiErrorMessage(error, 'Update failed.'),
    };
  }
}

export async function fetchCollectionsForReview(status = 'Pending') {
  try {
    const response = await apiClient.get('/approvals/collections', { params: { status } });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch collections for review:', error);
    return {
      success: false,
      data: [],
      message: getApiErrorMessage(error, 'Failed to load collections for review.'),
    };
  }
}

export async function patchCollectionReview(id, body) {
  try {
    const response = await apiClient.patch(`/approvals/collections/${id}`, body);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: getApiErrorMessage(error, 'Update failed.'),
    };
  }
}

export async function fetchApprovalCenterSummary() {
  try {
    const response = await apiClient.get('/approvals/center-summary');
    return response.data;
  } catch (error) {
    console.error('Failed to fetch approval summary:', error);
    return {
      success: false,
      data: null,
      message: getApiErrorMessage(error, 'Failed to load approval summary.'),
    };
  }
}

export async function fetchCustomerChangeRequests(params = {}) {
  try {
    const response = await apiClient.get('/approvals/customer-change-requests', { params });
    return response.data;
  } catch (error) {
    return {
      success: false,
      data: [],
      message: getApiErrorMessage(error, 'Failed to load customer changes.'),
    };
  }
}

export async function fetchCustomerChangeRequestById(id) {
  try {
    const response = await apiClient.get(`/approvals/customer-change-requests/${id}`);
    return response.data;
  } catch (error) {
    return {
      success: false,
      data: null,
      message: getApiErrorMessage(error, 'Failed to load customer change.'),
    };
  }
}

export async function patchCustomerChangeRequest(id, body) {
  try {
    const response = await apiClient.patch(`/approvals/customer-change-requests/${id}`, body);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: getApiErrorMessage(error, 'Failed to decide customer change.'),
    };
  }
}

export async function fetchPendingRestocks() {
  try {
    const response = await apiClient.get('/approvals/restocks');
    return response.data;
  } catch (error) {
    console.error('Failed to fetch restock approvals:', error);
    return {
      success: false,
      data: [],
      message: getApiErrorMessage(error, 'Failed to load restock approvals.'),
    };
  }
}

export async function fetchRestockApprovalById(id) {
  try {
    const response = await apiClient.get(`/approvals/restocks/${id}`);
    return response.data;
  } catch (error) {
    return {
      success: false,
      data: null,
      message: getApiErrorMessage(error, 'Failed to load restock.'),
    };
  }
}

export async function patchRestockApproval(id, body) {
  try {
    const response = await apiClient.patch(`/approvals/restocks/${id}`, body);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: getApiErrorMessage(error, 'Failed to decide restock.'),
    };
  }
}

export async function fetchPendingStockCounts() {
  try {
    const response = await apiClient.get('/approvals/stock-counts');
    return response.data;
  } catch (error) {
    console.error('Failed to fetch stock count approvals:', error);
    return {
      success: false,
      data: [],
      message: getApiErrorMessage(error, 'Failed to load stock count approvals.'),
    };
  }
}

export async function fetchStockCountApprovalById(id) {
  try {
    const response = await apiClient.get(`/approvals/stock-counts/${id}`);
    return response.data;
  } catch (error) {
    return {
      success: false,
      data: null,
      message: getApiErrorMessage(error, 'Failed to load stock count.'),
    };
  }
}

export async function patchStockCountApproval(id, body) {
  try {
    const response = await apiClient.patch(`/approvals/stock-counts/${id}`, body);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: getApiErrorMessage(error, 'Failed to decide stock count.'),
    };
  }
}

export async function evaluateCreditRecommendations(body = {}) {
  try {
    const response = await apiClient.post('/approvals/credit-recommendations/evaluate', body);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to evaluate recommendations.',
    };
  }
}

export async function fetchCreditRecommendations(params = {}) {
  try {
    const response = await apiClient.get('/approvals/credit-recommendations', { params });
    return response.data;
  } catch (error) {
    return { success: false, data: [], message: error.response?.data?.message || 'Failed to load recommendations.' };
  }
}

export async function patchCreditRecommendation(id, body) {
  try {
    const response = await apiClient.patch(`/approvals/credit-recommendations/${id}`, body);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to update recommendation.',
    };
  }
}

export async function convertCreditRecommendation(id, body = {}) {
  try {
    const response = await apiClient.post(`/approvals/credit-recommendations/${id}/convert`, body);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to convert recommendation.',
      data: error.response?.data?.data || null,
    };
  }
}

export function mapCreditInvestigationRow(row) {
  // Prefer the shared Credit Review mapper; keep legacy shape for older screens.
  const flags = row.delinquency_flags_json ?? row.risk_reasons ?? [];
  const payments = row.payment_history_json
    || row.snapshot?.financial?.payment_history
    || [];
  const reason = row.request_reason || row.purpose;
  const snapshot = row.snapshot || row.financial_snapshot_json || null;
  const snapSuggestion = snapshot?.suggestion?.suggested_limit
    ?? snapshot?.financial?.suggested_limit
    ?? null;
  return {
    id: String(row.ci_id),
    ciId: row.ci_id,
    customerId: row.customer_id,
    customerName: row.customer_name,
    customerCode: row.customer_code,
    submittedBy: row.submitted_by_name,
    submissionDate: row.created_at,
    delinquencyStatus: row.delinquency_status,
    status: row.status,
    displayStatus: row.display_status || (row.status === 'Pending' ? 'Needs BM' : row.status),
    purpose: reason,
    requestReason: reason,
    requestedLimit: row.requested_credit_limit != null ? Number(row.requested_credit_limit) : null,
    suggestedLimit: snapSuggestion != null ? Number(snapSuggestion) : null,
    approvedLimit: row.approved_credit_limit != null ? Number(row.approved_credit_limit) : null,
    approvedPaymentDueDay: row.approved_payment_due_day != null
      ? Number(row.approved_payment_due_day)
      : null,
    requestedPaymentDueDay: row.requested_payment_due_day != null
      ? Number(row.requested_payment_due_day)
      : null,
    livePaymentDueDay: row.live_payment_due_day != null
      ? Number(row.live_payment_due_day)
      : (row.live?.financial?.payment_due_day != null
        ? Number(row.live.financial.payment_due_day)
        : null),
    riskLevel: row.risk_level || row.leaflet_classification || null,
    monthlyIncome: Number(row.monthly_income || 0),
    businessType: row.business_type,
    references: row.references_summary,
    formRemarks: row.request_remarks || row.form_remarks,
    riskScore: row.risk_score ?? 0,
    leafletClassification: row.leaflet_classification || row.risk_level,
    rejectionReason: row.rejection_reason,
    decisionRemarks: row.decision_remarks || null,
    snapshot,
    live: row.live || null,
    delinquencyFlags: Array.isArray(flags) ? flags : [],
    paymentHistory: Array.isArray(payments)
      ? payments.map((p) => ({
          date: p.payment_date || p.date,
          amount: Number(p.amount || p.amount_paid || 0),
          status: p.status || 'Completed',
          reference_number: p.reference_number || null,
        }))
      : [],
  };
}

export function mapSpecialCollectionRow(row) {
  return {
    id: String(row.request_id),
    requestId: row.request_id,
    customerName: row.customer_name,
    accountNumber: row.customer_code,
    requestType: row.request_type,
    requestedBy: row.requested_by_name,
    date: row.created_at,
    amount: Number(row.amount || 0),
    status: row.status,
    notes: row.notes,
  };
}
