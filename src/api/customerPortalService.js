import apiClient from './apiClient.js';

export async function fetchPortalInvitation(token) {
  try {
    const response = await apiClient.get(`/auth/portal/invitation/${encodeURIComponent(token)}`);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Invalid activation link.',
    };
  }
}

export async function activatePortalAccount({ token, password, confirm_password }) {
  try {
    const response = await apiClient.post('/auth/portal/activate', {
      token,
      password,
      confirm_password,
    });
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Activation failed.',
    };
  }
}

export async function fetchCustomerPortalMe() {
  try {
    const response = await apiClient.get('/customer-portal/me');
    return response.data;
  } catch (error) {
    return { success: false, data: null };
  }
}

export async function updateCustomerPortalContact({ contact_phone, portal_email }) {
  try {
    const response = await apiClient.put('/customer-portal/me', { contact_phone, portal_email });
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to update contact information.',
    };
  }
}

export async function fetchCustomerPortalDashboard() {
  try {
    const response = await apiClient.get('/customer-portal/dashboard');
    return response.data;
  } catch (error) {
    return { success: false, data: null };
  }
}

export async function fetchCustomerPortalInvoices() {
  try {
    const response = await apiClient.get('/customer-portal/invoices');
    return response.data;
  } catch (error) {
    return { success: false, data: [] };
  }
}

export async function fetchCustomerPortalInvoice(invoiceId) {
  try {
    const response = await apiClient.get(`/customer-portal/invoices/${invoiceId}`);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Invoice not found.',
    };
  }
}

export async function fetchCustomerPortalBalances() {
  try {
    const response = await apiClient.get('/customer-portal/balances');
    return response.data;
  } catch (error) {
    return { success: false, data: null };
  }
}

export async function fetchCustomerPortalProducts() {
  try {
    const response = await apiClient.get('/customer-portal/products');
    return response.data;
  } catch (error) {
    return { success: false, data: [] };
  }
}

export async function fetchCustomerPurchaseRequests() {
  try {
    const response = await apiClient.get('/customer-portal/purchase-requests');
    return response.data;
  } catch (error) {
    return { success: false, data: [] };
  }
}

export async function fetchCustomerSalesAgents() {
  try {
    const response = await apiClient.get('/customer-portal/sales-agents');
    return response.data;
  } catch (error) {
    return { success: false, data: [], assigned_sales_agent_id: null };
  }
}

export async function submitCustomerPurchaseRequest(payload) {
  try {
    const response = await apiClient.post('/customer-portal/purchase-requests', payload);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to submit request.',
    };
  }
}

export async function lookupCustomersForDuplicate(params) {
  try {
    const response = await apiClient.get('/customers/lookup', { params });
    return response.data;
  } catch (error) {
    return {
      success: false,
      data: [],
      summary: 'error',
      message: error?.response?.data?.message || error?.message || 'Lookup failed.',
    };
  }
}

export async function fetchOverdueAccounts({ aging = 'all', branchId = null, ownAccount = false } = {}) {
  try {
    const response = ownAccount
      ? await apiClient.get('/customer-portal/overdue')
      : await apiClient.get('/customers/overdue', { params: { aging, branch_id: branchId || undefined } });
    return response.data;
  } catch (error) {
    return {
      success: false,
      data: [],
      message: error?.response?.data?.message || error?.message || 'Failed to load overdue accounts.',
    };
  }
}

export async function fetchCustomerPortalPayments(params = {}) {
  try {
    const response = await apiClient.get('/customer-portal/payments', { params });
    return response.data;
  } catch (error) {
    return { success: false, data: [] };
  }
}

export async function fetchCustomerPortalReceipts() {
  try {
    const response = await apiClient.get('/customer-portal/receipts');
    return response.data;
  } catch (error) {
    return { success: false, data: [] };
  }
}

export async function fetchCustomerPortalReceiptById(receiptId) {
  try {
    const response = await apiClient.get(`/customer-portal/receipts/${receiptId}`);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Receipt not found.',
    };
  }
}

export async function fetchCustomerStatementSummary() {
  try {
    const response = await apiClient.get('/customer-portal/statements/summary');
    return response.data;
  } catch (error) {
    return { success: false, data: null };
  }
}

export async function fetchCustomerPortalInvoiceById(invoiceId) {
  return fetchCustomerPortalInvoice(invoiceId);
}

export async function fetchCustomerPortalLedger(params = {}) {
  try {
    const response = await apiClient.get('/customer-portal/ledger', { params });
    return response.data;
  } catch (error) {
    return {
      success: false,
      data: [],
      count: 0,
      message: error?.response?.data?.message || 'Failed to load payment history.',
    };
  }
}

export async function fetchCustomerPortalLedgerById(id) {
  try {
    const response = await apiClient.get(`/customer-portal/ledger/${id}`);
    return response.data;
  } catch (error) {
    return {
      success: false,
      data: null,
      message: error?.response?.data?.message || 'Failed to load payment record.',
    };
  }
}
export async function resendCustomerPortalInvitation(customerId, portalEmail) {
  try {
    const response = await apiClient.post(`/customers/${customerId}/portal/resend`, { portal_email: portalEmail });
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to resend invitation.',
    };
  }
}

export async function fetchCustomerLoginIdentifier(customerId) {
  try {
    const response = await apiClient.get(`/customers/${customerId}/portal/login-identifier`);
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to generate the login identifier.',
      status: error.response?.status,
      code: error.response?.data?.code,
    };
  }
}

export async function createCustomerLoginAccount(customerId, portalEmail) {
  try {
    const response = await apiClient.post(`/customers/${customerId}/portal/resend`, {
      portal_email: portalEmail || undefined,
    });
    return response.data;
  } catch (error) {
    return {
      success: false,
      message: error.response?.data?.message || 'Failed to create the customer login.',
      status: error.response?.status,
      code: error.response?.data?.code,
    };
  }
}
