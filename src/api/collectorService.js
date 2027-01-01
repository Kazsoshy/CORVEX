import { fetchCustomers, fetchCustomerById } from './salesService.js';
import { getCurrentUser } from './authService.js';
import apiClient from './apiClient.js';
import { formatDisplayDate } from '../utils/formatters.js';

function transformCustomerToAccount(customer) {
  // The list endpoint (GET /customers) returns activity fields FLAT at top level:
  //   outstandingBalance, totalPurchaseVolume, lastVisitDate
  // The detail endpoint (GET /customers/:id) returns them NESTED under customer.activity
  // We handle both shapes here.
  const activity = customer.activity || {};

  const outstandingBalance =
    Number(activity.outstanding_balance) ||
    Number(customer.outstandingBalance) ||
    Number(customer.outstandingbalance) ||   // pg lowercase fallback
    Number(customer.outstanding_balance) ||
    0;

  const purchaseVolume =
    Number(activity.purchase_volume) ||
    Number(customer.totalPurchaseVolume) ||
    Number(customer.totalpurchasevolume) ||  // pg lowercase fallback
    Number(customer.purchase_volume) ||
    0;

  const rawLastVisit =
    customer.lastFieldVisitDate ||
    activity.last_collection_date ||
    activity.last_sales_visit ||
    customer.lastVisitDate ||
    customer.lastvisitdate ||               // pg lowercase fallback
    customer.last_sales_visit ||
    customer.last_collection_date ||
    null;

  const lastVisitDate = rawLastVisit && rawLastVisit !== ''
    ? (() => { try { const formatted = formatDisplayDate(rawLastVisit); return formatted === '—' ? rawLastVisit : formatted; } catch { return rawLastVisit; } })()
    : 'No visits yet';

  // Calculate days overdue from earliest open invoice due_date (matches SAW model),
  // falling back to last collection date when invoice due date is unavailable.
  const earliestDueRaw =
    customer.earliestDueDate ||
    customer.earliest_due_date ||
    (Array.isArray(customer.recentSales)
      ? customer.recentSales
          .map((s) => s.due_date)
          .filter(Boolean)
          .sort()[0]
      : null);

  const lastCollectionRaw =
    activity.last_collection_date ||
    customer.lastCollectionDate ||
    customer.lastcollectiondate ||          // pg lowercase fallback
    customer.last_collection_date ||
    null;

  // Days overdue only from unpaid past-due invoices — never invent overdue from collection age.
  let daysOverdue = Number(customer.daysOverdue) || 0;
  const serverHasOverdue = Boolean(customer.hasOverdueInvoice ?? customer.has_overdue_invoice);
  if (serverHasOverdue && earliestDueRaw && !(Number.isFinite(daysOverdue) && daysOverdue > 0)) {
    const manilaToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
    const asOf = new Date(`${manilaToday}T12:00:00`);
    const due = new Date(earliestDueRaw);
    const diff = Math.floor((asOf - due) / 86400000);
    daysOverdue = Math.max(0, diff);
  }
  if (!serverHasOverdue) daysOverdue = 0;

  // Payment standing (not customer account status). Prefer server overdue flag when present.
  const hasOverdue = serverHasOverdue;
  const paymentStanding = outstandingBalance <= 0
    ? 'Current'
    : (hasOverdue ? 'Overdue' : 'Has Balance');

  const creditInfo = customer.creditInfo || {};
  const paymentHistory = (customer.paymentHistory || []).map((p) => ({
    date: p.payment_date || p.date,
    amount: Number(p.amount),
    collector: p.collector_name || p.collector || '—',
    receipt: p.receipt_number || p.receipt || '—',
    method: p.payment_method || 'Cash',
    status: p.payment_status || 'Completed',
  }));

  const customerCode = String(customer.customer_code || '').trim() || null;

  return {
    // Keep raw shared customer fields for Sales-aligned UIs
    ...customer,
    id: String(customer.customer_id),
    customer_id: customer.customer_id,
    customer_code: customerCode,
    customerName: `${customer.first_name || ''} ${customer.middle_name || ''} ${customer.last_name || ''}`.replace(/\s+/g, ' ').trim() || 'Unknown Customer',
    accountNumber: customerCode || '—',
    address: customer.address || '—',
    phone: customer.contact_phone || customer.phone || '—',
    outstandingBalance,
    purchaseVolume,
    daysOverdue: Number(customer.daysOverdue) || daysOverdue,
    overdueReason: customer.overdueReason || customer.overdue_reason || null,
    overdueReasonCode: customer.overdueReasonCode || customer.overdue_reason_code || null,
    overdueReasonDetail: customer.overdueReasonDetail || customer.overdue_reason_detail || null,
    overdueReasonRecordedAt: customer.overdueReasonRecordedAt || customer.overdue_reason_recorded_at || null,
    overdueReasonEditable: false,
    // Account status = DB customers.status (Active/Inactive)
    status: customer.status || 'Active',
    paymentStanding,
    delinquencyStatus: paymentStanding,
    rawStatus: customer.status,
    assignedToday: Boolean(customer.todayVisit),
    todayVisit: customer.todayVisit || null,
    lastVisitDate,
    lastFieldVisitDate: customer.lastFieldVisitDate || null,
    earliestDueDate: customer.earliestDueDate || earliestDueRaw || null,
    hasOverdueInvoice: Boolean(customer.hasOverdueInvoice) || hasOverdue,
    unpaidInvoiceCount: customer.unpaidInvoiceCount || 0,
    recentSales: customer.recentSales || [],
    distanceKm: 0,
    paymentHistory,
    branch_id: customer.branch_id,
    branch_name: customer.branch_name,
    account_manager_name: customer.account_manager_name || '—',
    assigned_sales_agent_name: customer.assigned_sales_agent_name || null,
    customer_since: customer.created_at ? formatDisplayDate(customer.created_at) : 'N/A',
    creditInfo,
    credit_limit: Number(creditInfo.credit_limit || 0),
    monthly_income: Number(creditInfo.monthly_income || 0),
    employment_status: creditInfo.employment_status || '—',
    credit_score: creditInfo.credit_score || '—',
    credit_score_approver: creditInfo.approved_by_name || '—',
    latitude: customer.latitude,
    longitude: customer.longitude,
    contact_person_fname: customer.contact_person_fname,
    contact_person_lname: customer.contact_person_lname,
    activity: customer.activity || activity,
    created_at: customer.created_at,
    updated_at: customer.updated_at,
  };
}

export async function fetchAccounts(params = {}) {
  const currentUser = getCurrentUser();
  const branchId = currentUser?.branch?.id;
  const query = branchId ? { ...params, branch_id: branchId } : params;

  const result = await fetchCustomers(query);
  if (result.success && Array.isArray(result.data)) {
    return {
      success: true,
      data: result.data.map(transformCustomerToAccount),
      pagination: result.pagination || null,
    };
  }
  return { success: false, data: [], pagination: { total: 0, page: 1, limit: 10, totalPages: 0 } };
}

export async function fetchAccountById(id) {
  const result = await fetchCustomerById(id);
  if (result.success && result.data) {
    return {
      success: true,
      data: transformCustomerToAccount(result.data),
    };
  }
  return { success: false, data: null };
}

export { transformCustomerToAccount };

// ──────────────────────────────────────────────────────────────────────────────
// Collection Payments
// ──────────────────────────────────────────────────────────────────────────────
export async function fetchCollectionPayments() {
  try {
    const response = await apiClient.get('/collector/payments');
    return response.data;
  } catch (error) {
    console.error('Failed to fetch collection payments:', error);
    return { success: false, data: [], count: 0 };
  }
}

export async function fetchDigitalReceipts() {
  try {
    const response = await apiClient.get('/collector/receipts');
    return response.data;
  } catch (error) {
    console.error('Failed to fetch digital receipts:', error);
    return { success: false, data: [], count: 0 };
  }
}

export async function sendReceiptToCustomer(receiptId) {
  try {
    const response = await apiClient.post(`/collector/receipts/${receiptId}/send`);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to send receipt.',
    };
  }
}

export async function fetchDigitalReceiptById(id) {
  try {
    const response = await apiClient.get(`/collector/receipts/${id}`);
    return response.data;
  } catch (error) {
    console.error('Failed to fetch digital receipt:', error);
    return { success: false, data: null };
  }
}

export async function fetchCollectionPaymentById(id) {
  try {
    const response = await apiClient.get(`/collector/payments/${id}`);
    return response.data;
  } catch (error) {
    console.error('Failed to fetch collection payment:', error);
    return { success: false, data: null };
  }
}

export async function fetchTodayFieldVisits() {
  try {
    const response = await apiClient.get('/collector/field-visits/today');
    return response.data;
  } catch (error) {
    console.error('Failed to fetch today field visits:', error);
    return { success: false, data: [], count: 0 };
  }
}

/** SAW-ranked collection priority (Simple Additive Weighting — matches sawmodel.ipynb). */
export async function fetchSawPriority(params = {}) {
  try {
    const response = await apiClient.get('/collector/saw-priority', { params });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch SAW priority:', error);
    return { success: false, data: [], meta: null };
  }
}

export async function recomputeSawPriority() {
  try {
    const response = await apiClient.post('/collector/saw/recompute');
    return response.data;
  } catch (error) {
    console.error('Failed to recompute SAW:', error);
    return { success: false, message: error.response?.data?.message || 'Failed to recompute SAW.' };
  }
}

export function mapSawRowToRouteStop(row, visitByCustomer = new Map()) {
  const id = String(row.customer_id);
  const visit = visitByCustomer.get(id) || (row.visit_id
    ? {
        visit_id: row.visit_id,
        status: row.visit_status,
        visit_type: 'Collection',
        visit_outcome: row.visit_outcome,
        visit_remarks: row.visit_remarks,
        visited_at: row.visited_at,
        sales_invoice_id: row.sales_invoice_id ?? row.salesInvoiceId ?? null,
      }
    : null);
  const visitDone = visit?.status === 'Completed' || row.visit_status === 'Completed';
  const daysOverdue = Number(row.days_overdue) || 0;
  const outstandingBalance = Number(row.outstanding_balance) || 0;
  const amountDueRaw = Number(row.amount_due_now ?? row.amountDueNow);
  const amountDueNow = Number.isFinite(amountDueRaw) && amountDueRaw > 0
    ? amountDueRaw
    : outstandingBalance;
  const payType = String(row.pay_type || row.payType || 'full').trim().toLowerCase();
  const monthlyAmount = row.monthly_amount != null || row.monthlyAmount != null
    ? Number(row.monthly_amount ?? row.monthlyAmount)
    : null;
  const visitReasons = Array.isArray(row.visit_reasons)
    ? row.visit_reasons
    : (Array.isArray(row.visitReasons) ? row.visitReasons : []);
  const salesInvoiceId = row.sales_invoice_id ?? row.salesInvoiceId
    ?? visit?.sales_invoice_id ?? null;
  const isSpotCash = Boolean(
    salesInvoiceId
    || row.is_spot_cash
    || row.isSpotCash
    || visitReasons.includes('Spot Cash')
  );
  const delinquencyStatus = outstandingBalance > 0 && daysOverdue > 0
    ? 'Overdue'
    : (outstandingBalance > 0 ? 'Current' : 'Paid');
  // Prefer published route_sequence (matches BM stop #). Do not fall back to SAW rank —
  // that reordered Collector vs BM lists.
  const routeSequence = Number.isFinite(Number(row.route_sequence))
    ? Number(row.route_sequence)
    : (Number.isFinite(Number(row.routeIndex)) ? Number(row.routeIndex) : null);

  return {
    id,
    customerName: row.customer_name || 'Customer',
    accountNumber: String(row.customer_code || '').trim() || '—',
    customer_code: String(row.customer_code || '').trim() || null,
    address: row.address || '—',
    phone: row.phone || row.contact_phone || '—',
    outstandingBalance,
    amountDueNow,
    payType,
    monthlyAmount: Number.isFinite(monthlyAmount) ? monthlyAmount : null,
    salesInvoiceId: salesInvoiceId != null ? Number(salesInvoiceId) : null,
    isSpotCash,
    daysOverdue,
    distanceKm: Number(row.distance_km) || 0,
    sawScore: row.score == null || row.score === '' ? null : Number(row.score),
    sawRank: Number.isFinite(Number(row.rank)) ? Number(row.rank) : null,
    rank: Number.isFinite(Number(row.rank)) ? Number(row.rank) : null,
    routeSequence,
    routeIndex: routeSequence,
    legDistanceKm: row.leg_distance_km ?? null,
    legDurationMin: row.leg_duration_min ?? null,
    // Official route visit status is strictly Pending or Completed
    status: visitDone ? 'Completed' : 'Pending',
    visitStatus: visitDone ? 'Completed' : 'Pending',
    delinquencyStatus,
    visitId: visit?.visit_id ?? row.visit_id ?? null,
    visitType: visit?.visit_type || 'Collection',
    visitOutcome: row.visit_outcome ?? visit?.visit_outcome ?? null,
    visitRemarks: row.visit_remarks ?? visit?.visit_remarks ?? null,
    visitedAt: row.visited_at ?? visit?.visited_at ?? null,
    rawStatus: 'Active',
    // API maps cust_lat→latitude; accept either so pins match customer geo.
    latitude: row.latitude ?? row.cust_lat ?? null,
    longitude: row.longitude ?? row.cust_lon ?? null,
    locationVerified: Boolean(row.location_verified ?? row.locationVerified),
    locationStatus: row.location_status
      || row.locationStatus
      || ((row.latitude ?? row.cust_lat) == null ? 'missing'
        : (row.location_verified || row.locationVerified ? 'verified' : 'unverified')),
    invoiceStatus: row.invoice_status,
    dueDate: row.due_date,
    visitReasons,
    followUpChip: row.follow_up_chip || row.followUpChip || null,
    followUpReason: row.follow_up_reason || row.followUpReason || null,
    followUpStatus: row.follow_up_status || row.followUpStatus || null,
    nextVisitDate: row.next_visit_date || row.nextVisitDate || null,
    followupRemark: row.followup_remark || row.far_followup_remark || null,
    ptpRemark: row.ptp_remark || row.far_ptp_remark || null,
    bookStatus: row.book_status || row.bookStatus || null,
    accountManagerId: row.account_manager_id ?? row.accountManagerId ?? null,
    accountManagerName: row.account_manager_name || row.accountManagerName || null,
    isCoverStop: String(row.book_status || row.bookStatus || '') === 'coverage',
    territoryId: row.territory_id != null ? Number(row.territory_id) : null,
    territory_id: row.territory_id != null ? Number(row.territory_id) : null,
    territoryName: row.territory_name || row.territoryName || null,
    territory_name: row.territory_name || row.territoryName || null,
  };
}

export async function submitFieldVisitOutcome(body) {
  try {
    const response = await apiClient.post('/collector/field-visits/outcome', body);
    return response.data;
  } catch (error) {
    console.error('Failed to record visit outcome:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to record visit outcome.',
    };
  }
}

export async function fetchFieldActivityReports() {
  try {
    const response = await apiClient.get('/collector/field-reports');
    return response.data;
  } catch (error) {
    console.error('Failed to fetch field activity reports:', error);
    return { success: false, data: [], count: 0 };
  }
}

export async function fetchFieldActivityReportById(reportId) {
  try {
    const response = await apiClient.get(`/collector/field-reports/${reportId}`);
    return response.data;
  } catch (error) {
    console.error('Failed to fetch field activity report:', error);
    return {
      success: false,
      data: null,
      message: error.response?.data?.message || 'Failed to load report.',
    };
  }
}

export async function fetchFieldActivityReportByVisit(visitId) {
  try {
    const response = await apiClient.get(`/collector/field-reports/visit/${visitId}`);
    return response.data;
  } catch (error) {
    console.error('Failed to fetch visit outcome:', error);
    return {
      success: false,
      data: null,
      message: error.response?.data?.message || 'Failed to load visit outcome.',
    };
  }
}

export async function submitFieldActivityReport(payload) {
  try {
    const response = await apiClient.post('/collector/field-reports', payload);
    return response.data;
  } catch (error) {
    console.error('Failed to submit field activity report:', error);
    return {
      success: false,
      offline: !error.response,
      message: error.response?.data?.message || 'Failed to submit report.',
    };
  }
}

export async function fetchCollectorDashboard() {
  try {
    const response = await apiClient.get('/collector/dashboard');
    return response.data;
  } catch (error) {
    console.error('Failed to fetch collector dashboard:', error);
    return { success: false, data: null, message: error.response?.data?.message || 'Failed to load dashboard.' };
  }
}

/** Authorized barangay collection zones for the signed-in collector (map overlays). */
export async function fetchMyCollectionAreas() {
  try {
    const response = await apiClient.get('/collector/collection-areas');
    return response.data;
  } catch (error) {
    console.error('Failed to fetch collection areas:', error);
    return {
      success: false,
      data: [],
      count: 0,
      message: error.response?.data?.message || 'Failed to load collection areas.',
    };
  }
}

export async function fetchMyUnavailability() {
  try {
    const response = await apiClient.get('/collector/unavailability');
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to load unavailability.',
      data: [],
    };
  }
}

export async function submitMyUnavailability(body) {
  try {
    const response = await apiClient.post('/collector/unavailability', body);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to submit unavailability.',
    };
  }
}

export async function cancelMyUnavailability(id) {
  try {
    const response = await apiClient.patch(`/collector/unavailability/${id}/cancel`);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to cancel unavailability.',
    };
  }
}

export async function fetchCollectorCollectionTerms(customerId) {
  try {
    const response = await apiClient.get(`/collector/customers/${customerId}/collection-terms`);
    return response.data;
  } catch (error) {
    console.error('Failed to fetch collection terms:', error);
    return { success: false, data: null, message: error.response?.data?.message || 'Failed to load collection terms.' };
  }
}

export async function fetchCollectorBranchPaymentSettings() {
  try {
    const response = await apiClient.get('/collector/branch-payment-settings');
    return response.data;
  } catch (error) {
    console.error('Failed to fetch collector branch payment settings:', error);
    return { success: false, data: null, message: error.response?.data?.message || 'Failed to load GCash settings.' };
  }
}

export async function fetchCollectorPaymentMethods() {
  try {
    const response = await apiClient.get('/collector/payment-methods');
    return response.data;
  } catch (error) {
    console.error('Failed to fetch payment methods:', error);
    return { success: false, data: [] };
  }
}

export async function submitCollectionPayment(body) {
  try {
    const response = await apiClient.post('/collector/payments', body);
    return response.data;
  } catch (error) {
    console.error('Failed to submit collection payment:', error);
    return {
      success: false,
      offline: !error.response,
      message: error.response?.data?.message || 'Failed to log collection.',
    };
  }
}

/** Per-member office/walk-in collections — each line posts to that customer account. */
export async function submitOfficeCollectionBatch(body) {
  try {
    const response = await apiClient.post('/collector/payments/office-batch', body);
    return response.data;
  } catch (error) {
    console.error('Failed to submit office collection batch:', error);
    return {
      success: false,
      offline: !error.response,
      message: error.response?.data?.message || 'Failed to record office collections.',
    };
  }
}

/** Long-overdue accounts in the collector's permanent book (reasons read-only). */
export async function fetchCollectorLongOverdue({ aging = 'long' } = {}) {
  try {
    const response = await apiClient.get('/collector/long-overdue', { params: { aging } });
    return response.data;
  } catch (error) {
    console.error('Failed to fetch long-overdue accounts:', error);
    return {
      success: false,
      data: [],
      message: error.response?.data?.message || 'Failed to load long-overdue accounts.',
    };
  }
}

/** Build the VisitOutcomeDrawer stop used for long-overdue not-present proof. */
export function buildNotPresentProofStop({ row = null, account = null, visitId = null } = {}) {
  const source = account || row || {};
  const sales = source.recentSales || source.recent_sales || [];
  const openSale = sales.find((sale) => Number(sale.balance ?? sale.outstanding) > 0) || sales[0] || {};
  const visit = source.todayVisit || null;
  const outstanding = Number(
    source.outstandingBalance ?? source.outstanding_balance ?? row?.outstanding_balance
  ) || 0;
  const daysOverdue = Number(source.daysOverdue ?? source.days_overdue ?? row?.days_overdue) || 0;
  const dueDate = source.earliestDueDate || source.earliest_due_date || row?.earliest_due_date || null;
  const resolvedVisitId = visitId || visit?.visit_id || source.today_visit_id || row?.today_visit_id || null;

  return {
    id: String(source.customer_id || source.id || row?.customer_id || ''),
    customerName: source.customerName || source.customer_name || row?.customer_name || 'Customer',
    visitId: resolvedVisitId,
    outstandingBalance: outstanding,
    amountDueNow: Number(source.overdue_amount ?? row?.overdue_amount ?? outstanding) || outstanding,
    payType: String(openSale.pay_type || openSale.payType || source.pay_type || 'installment').toLowerCase(),
    monthlyAmount: openSale.monthly_amount ?? openSale.monthlyAmount ?? null,
    daysOverdue,
    dueDate,
    earliestDueDate: dueDate,
    status: visit?.status || 'Pending',
    visitStatus: visit?.status || 'Pending',
    visitOutcome: visit?.visit_outcome || visit?.visitOutcome || null,
    salesInvoiceId: visit?.sales_invoice_id || null,
  };
}

/** Open or reuse today's visit so not-present photo evidence can be attached. */
export async function ensureLongOverdueNotPresentVisit(customerId) {
  try {
    const response = await apiClient.post(
      `/collector/long-overdue/${customerId}/not-present-visit`
    );
    return response.data;
  } catch (error) {
    console.error('Failed to open not-present visit:', error);
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to open not-present visit.',
    };
  }
}

/** @deprecated Collectors cannot submit formal CI — use flagCustomerForCreditReview. */
export async function submitCollectorCreditInvestigation(body) {
  try {
    const response = await apiClient.post('/collector/credit-investigations', body);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Collectors cannot submit formal credit investigations.',
    };
  }
}

export async function flagCustomerForCreditReview(body) {
  try {
    const response = await apiClient.post('/collector/credit-review-flags', body);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to flag customer for credit review.',
    };
  }
}

