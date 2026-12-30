import { Pagination } from '../shared/Pagination';
import { usePagination } from '../../hooks/usePagination';
import { useEffect, useState } from 'react';
import { login as apiLogin, getEntryPathForRole } from '../../api/authService.js';
import {
  fetchCustomerPortalMe,
  fetchCustomerPortalBalances,
  fetchCustomerPortalLedger,
  fetchCustomerPortalLedgerById,
  fetchCustomerPortalReceiptById,
  fetchCustomerPortalReceipts,
  fetchCustomerStatementSummary,
} from '../../api/customerPortalService.js';
import { CreditHistoryListPage } from '../shared/CreditHistoryPages';
import {
  CustomerBalancesPage,
  CustomerDashboardPage,
  CustomerPurchaseDetailPage,
  CustomerPurchasesPage,
} from './customerAccountPages.jsx';
import { CustomerPurchaseRequestsPage } from './CustomerPurchaseRequestsPage.jsx';
import { downloadPdf } from '../../utils/dataExport.js';
import { NotificationsInbox } from '../shared/NotificationsInbox';
import { inferNotificationEntity } from '../../api/notificationService.js';
import { formatDisplayDate, formatCurrency, formatPhone } from '../../utils/formatters.js';
import { paymentStanding, daysOverdue, overdueBandLabel } from '../../utils/customerStanding.js';
import { CUSTOMER_DETAIL_ROLES } from '../../utils/customerDetailModel.js';
import { CustomerDetailShell } from '../shared/customerDetail/CustomerDetailShell.jsx';
import { ProfileFact, copyProfileValue } from '../shared/profileParts';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { OverdueReasonValue } from '../shared/customerDetail/OverdueReasonValue.jsx';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import { UserSettingsPanel } from '../shared/UserSettingsPanel';
import { CustomerProfilePanel } from '../shared/CustomerProfilePanel';
import { CustomerPaymentSchedulePage } from './CustomerPaymentSchedulePage.jsx';
import { CustomerSalesHistoryPage } from './CustomerSalesHistoryPage.jsx';
import { NavIcon } from '../../navIcons.jsx';
import { useNavigate } from 'react-router-dom';
function portalStatusLabel(status) {
  switch (String(status || '').toLowerCase()) {
    case 'invited':
    case 'pending':
      return 'Invitation Sent';
    case 'invite_failed':
      return 'Invitation Failed';
    case 'active':
      return 'Active';
    case 'none':
    case '':
      return 'Not Yet Created';
    default:
      return String(status);
  }
}

function LoginPage({
  navigate,
  showToast: _showToast,
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState({});
  const [apiError, setApiError] = useState('');
  const [loading, setLoading] = useState(false);
  const handleLogin = async () => {
    const next = {};
    if (!email.trim()) next.email = 'Email is required.';
    if (!password.trim()) next.password = 'Password is required.';
    setErrors(next);
    if (Object.keys(next).length) return;
    setLoading(true);
    setApiError('');
    try {
      const data = await apiLogin(email.trim(), password);
      if (data.success && data.user?.role?.slug === 'customer') {
        if (data.user.mustChangePassword) {
          navigate('/login');
          return;
        }
        navigate(getEntryPathForRole('customer'));
        return;
      }
      if (data.success) {
        setApiError('This login is for customer portal accounts only. Use the main login page for staff.');
        return;
      }
      setApiError(data.message || 'Login failed.');
    } catch (err) {
      setApiError(err?.response?.data?.message || 'Login failed.');
    } finally {
      setLoading(false);
    }
  };
  return <div className="page customer-login-page">
    <section className="panel form-panel narrow customer-login-panel">
      <div className="brand-card login-brand">
        <div className="brand-mark">C</div>
        <div className="brand-copy">
          <div className="brand-title">CORVEX</div>
          <div className="brand-subtitle">Customer Self-Service Portal</div>
        </div>
      </div>

      <h2>Sign in to your account</h2>
      <p className="text-ink/70">Use your @corvex.ph login email and password. First sign-in requires a new password before the dashboard opens.</p>

      <label>
        Email
        <input value={email} onChange={e => setEmail(e.target.value)} placeholder="name@corvex.ph" autoComplete="username" />
        {errors.email ? <span className="form-error">{errors.email}</span> : null}
      </label>

      <label>
        Password
        <input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" />
        {errors.password ? <span className="form-error">{errors.password}</span> : null}
      </label>

      {apiError ? <p className="form-error" role="alert">{apiError}</p> : null}

      <div className="form-actions">
        <button className="button" type="button" onClick={handleLogin} disabled={loading}>{loading ? 'Signing in…' : 'Login'}</button>
        <button className="button secondary" type="button" onClick={() => navigate('/login')}>Staff login</button>
      </div>
    </section>
  </div>;
}
function formatStatementMonth(monthStart) {
  if (!monthStart) return '—';
  const d = new Date(monthStart);
  if (Number.isNaN(d.getTime())) return String(monthStart);
  return d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

function monthStartKey(monthStart) {
  if (!monthStart) return '';
  return String(monthStart).slice(0, 10);
}

function AccountSection({ title, facts, showToast, children }) {
  return (
    <section className="panel content-panel customer-detail-section">
      <h3 className="customer-detail-section__title">{title}</h3>
      <div className="profile-facts">
        {facts.filter(Boolean).map((fact) => (
          <ProfileFact
            key={fact.label}
            label={fact.label}
            value={fact.value}
            copyText={fact.copy || ''}
            onCopy={(value, label) => copyProfileValue(value, label, showToast)}
          />
        ))}
      </div>
      {children ? <div className="flex flex-wrap gap-2 mt-3">{children}</div> : null}
    </section>
  );
}

function AccountDetailsPage({ showToast }) {
  const navigate = useNavigate();
  const [account, setAccount] = useState(null);
  const [balances, setBalances] = useState(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      const [meRes, balRes] = await Promise.all([
        fetchCustomerPortalMe(),
        fetchCustomerPortalBalances(),
      ]);
      if (!active) return;
      setAccount(meRes.success && meRes.data ? meRes.data : null);
      setBalances(balRes.success ? (balRes.data || null) : null);
      setLoading(false);
    }
    load();
    return () => { active = false; };
  }, [reloadKey]);
  if (loading) return <LoadingState message="Loading account details…" />;
  if (!account) {
    return (
      <EmptyState
        title="Account unavailable"
        description="Could not load your customer record."
        actionLabel="Try again"
        onAction={() => setReloadKey((n) => n + 1)}
      />
    );
  }
  const customer = { ...account, daysOverdue: account.days_overdue };
  const standing = paymentStanding(account);
  const overdueDays = daysOverdue(customer);
  const recorded = balances?.recorded_overdue_reason || account.recorded_overdue_reason;
  const isOverdue = overdueDays > 0 || Number(balances?.overdue_count) > 0;
  const name = [account.first_name, account.middle_name, account.last_name].filter(Boolean).join(' ') || 'Customer';
  const customerId = account.customer_code || String(account.customer_id);
  const phone = account.contact_phone ? (formatPhone(account.contact_phone) || account.contact_phone) : '';
  const link = (label, path) => (
    <button className="button secondary" type="button" onClick={() => navigate(path)}>{label}</button>
  );

  return (
    <CustomerDetailShell
      role={CUSTOMER_DETAIL_ROLES.customer}
      customer={customer}
      primaryActions={[{
        key: 'settings',
        label: 'Update contact information',
        variant: 'secondary',
        onClick: () => navigate('/customer/account-settings'),
      }]}
      overview={(
        <div className="customer-detail-stack">
          <AccountSection title="Personal information" showToast={showToast} facts={[
            { label: 'Customer ID', value: customerId, copy: customerId },
            { label: 'Full Name', value: name },
            { label: 'Email Address', value: account.portal_email, copy: account.portal_email },
            { label: 'Sign-in email', value: account.sign_in_email, copy: account.sign_in_email },
            { label: 'Contact Number', value: phone, copy: account.contact_phone },
            { label: 'Account Registration Date', value: formatDisplayDate(account.created_at) },
            { label: 'Account Status', value: <StatusBadge status={account.status || '—'} /> },
            { label: 'Portal status', value: <StatusBadge status={portalStatusLabel(account.portal_status)} /> },
          ]} />
          <AccountSection title="Assigned staff" showToast={showToast} facts={[
            { label: 'Branch', value: account.branch_name },
            { label: 'Sales agent', value: account.assigned_sales_agent_name || 'Not assigned yet' },
            account.assigned_sales_agent_employee_id
              ? { label: 'Agent employee ID', value: account.assigned_sales_agent_employee_id }
              : null,
          ]}>
            {link('Contact sales agent', '/customer/purchase-requests?view=help')}
          </AccountSection>
        </div>
      )}
      money={(
        <div className="customer-detail-stack">
          <AccountSection title="Balance" showToast={showToast} facts={[
            { label: 'Outstanding balance', value: formatCurrency(Number(account.outstanding_balance || 0)) },
            { label: 'Overdue balance', value: formatCurrency(Number(balances?.overdue_total || 0)) },
            { label: 'Credit limit', value: formatCurrency(Number(account.credit_limit || 0)) },
            { label: 'Purchase volume', value: formatCurrency(account.purchase_volume) },
            { label: 'Last collection', value: formatDisplayDate(account.last_collection_date) },
          ]}>
            {link('Payment history', '/customer/payment-history')}
          </AccountSection>
          <AccountSection title="Payment terms" showToast={showToast} facts={[
            { label: 'Next payment deadline', value: account.earliest_due_date ? formatDisplayDate(account.earliest_due_date) : '—' },
            { label: 'Payment due day', value: account.payment_due_day ? `Day ${account.payment_due_day}` : '—' },
            { label: 'Monthly payment', value: Number(account.monthly_amount) > 0 ? formatCurrency(Number(account.monthly_amount)) : '—' },
          ]}>
            {link('Payment schedule', '/customer/payment-schedule')}
          </AccountSection>
        </div>
      )}
      activity={(
        <div className="customer-detail-stack">
          <AccountSection title="Account standing" showToast={showToast} facts={[
            { label: 'Payment standing', value: <StatusBadge status={standing} /> },
            { label: 'Payment status', value: <StatusBadge status={account.payment_status || '—'} /> },
            { label: 'Overdue payments', value: String(balances?.overdue_count ?? 0) },
            {
              label: 'Overdue duration',
              value: overdueDays > 0
                ? `${overdueDays} day${overdueDays === 1 ? '' : 's'} · ${overdueBandLabel(overdueDays)}`
                : 'None',
            },
            isOverdue ? {
              label: 'Recorded overdue reason',
              value: <OverdueReasonValue source={{ recorded_overdue_reason: recorded }} />,
            } : null,
          ]}>
            {link('View balances', '/customer/balances')}
          </AccountSection>
        </div>
      )}
      location={(
        <div className="customer-detail-stack">
          <AccountSection title="Location" showToast={showToast} facts={[
            { label: 'Complete Address', value: account.complete_address || account.address },
            { label: 'Assigned Territory', value: account.territory_name || 'Unassigned' },
            account.address_barangay ? { label: 'Barangay', value: account.address_barangay } : null,
            account.address_city ? { label: 'City / Municipality', value: account.address_city } : null,
            account.address_province ? { label: 'Province', value: account.address_province } : null,
            { label: 'Branch', value: account.branch_name },
          ]} />
        </div>
      )}
    />
  );
}
function ReceiptsPage({
  navigate,
  showToast
}) {
  const [receipts, setReceipts] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    async function load() {
      const res = await fetchCustomerPortalReceipts();
      if (res.success) setReceipts(res.data || []);
      setLoading(false);
    }
    load();
  }, []);
  const pagination_RECEIPTS = usePagination(receipts);
  const paginated_RECEIPTS = pagination_RECEIPTS.paginatedData;
  if (loading) return <LoadingState message="Loading digital receipts…" />;
  return <div className="page customer-page">
    {receipts.length === 0 ? <EmptyState title="No receipts" description="Digital receipts appear here after collector payments are recorded." /> : <section className="panel content-panel relative overflow-hidden">
      <><div className="corvex-table-wrapper">
        <table className="corvex-table">
          <thead><tr><th>Receipt #</th><th>Date</th><th>Amount</th><th>Method</th><th>Actions</th></tr></thead>
          <tbody>
            {paginated_RECEIPTS.map(r => <tr key={r.receipts_id}>
              <td>{r.receipt_number || '—'}</td>
              <td>{formatDisplayDate(r.receipt_date || r.payment_date)}</td>
              <td>{formatCurrency(Number(r.amount))}</td>
              <td>{r.payment_method || '—'}</td>
              <td className="table-actions">
                <button className="icon-action-button" type="button" title="View" onClick={() => navigate(`/customer/receipts/${r.receipts_id}`)}>
                  <NavIcon name="view" />
                </button>
                <button className="icon-action-button" type="button" title="Download PDF" onClick={() => {
                  const ok = downloadPdf([{
                    receipt: r.receipt_number,
                    date: formatDisplayDate(r.receipt_date || r.payment_date),
                    amount: r.amount,
                    method: r.payment_method || '',
                    collector: r.collector_name || '',
                    invoices: linkedInvoices(r),
                  }], { filename: `receipt-${r.receipt_number || r.receipts_id}.pdf`, title: `Receipt ${r.receipt_number || ''}` });
                  if (ok) showToast('Receipt exported as PDF.', 'success');
                  else showToast('Nothing to export.', 'error');
                }}>
                  <NavIcon name="download" />
                </button>
              </td>
            </tr>)}
          </tbody>
        </table>
      </div><Pagination {...pagination_RECEIPTS} /></>
    </section>}
  </div>;
}
function ReceiptDetailPage({
  receiptId,
  showToast
}) {
  const [receipt, setReceipt] = useState(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    async function load() {
      const res = await fetchCustomerPortalReceiptById(receiptId);
      if (res.success) setReceipt(res.data);
      setLoading(false);
    }
    load();
  }, [receiptId]);
  if (loading) return <LoadingState message="Loading receipt…" />;
  if (!receipt) return <EmptyState title="Receipt not found" description="Select a receipt from Digital Receipts." />;
  const exportReceiptPdf = () => {
    const rows = [{
      receipt: receipt.receipt_number || '',
      date: receipt.receipt_date || receipt.payment_date,
      amount: receipt.amount,
      method: receipt.payment_method || '',
      invoice: receipt.invoice_number || receipt.early_settlement_invoice_number || '',
      remaining_balance: receipt.remaining_balance,
      collector: receipt.collector_name || '',
      account: receipt.customer_code || '',
      branch: receipt.branch_name || '',
      status: receipt.ledger_status || receipt.status || '',
    }];
    const ref = receipt.receipt_number || receipt.receipts_id;
    if (downloadPdf(rows, { filename: `receipt-${ref}.pdf`, title: 'Digital Receipt' })) {
      showToast('Receipt exported as PDF.', 'success');
    } else {
      showToast('Nothing to export.', 'error');
    }
  };
  return <div className="page customer-page">
    <section className="panel content-panel receipt-preview">
      <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
        <h3 style={{ margin: 0 }}>Receipt {receipt.receipt_number}</h3>
        <button className="button secondary" type="button" onClick={exportReceiptPdf}>
          Download PDF
        </button>
      </div>
      <DetailRowsTable rows={[
        { label: 'Date', value: formatDisplayDate(receipt.receipt_date || receipt.payment_date) },
        { label: 'Amount', value: formatCurrency(Number(receipt.amount)) },
        { label: 'Payment method', value: receipt.payment_method || '—' },
        { label: 'Related invoice', value: receipt.invoice_number || receipt.early_settlement_invoice_number || linkedInvoices(receipt) },
        {
          label: 'Remaining balance',
          value: receipt.remaining_balance != null
            ? formatCurrency(Number(receipt.remaining_balance))
            : '—',
        },
        { label: 'Collector', value: receipt.collector_name || '—' },
        { label: 'Account', value: receipt.customer_code || '—' },
        { label: 'Branch', value: receipt.branch_name || '—' },
        { label: 'Status', value: <StatusBadge status={receipt.ledger_status || receipt.status || '—'} /> },
      ]} />
    </section>
  </div>;
}
function StatementsPage({
  navigate,
  showToast
}) {
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    async function load() {
      const res = await fetchCustomerStatementSummary();
      if (res.success) setSummary(res.data);
      setLoading(false);
    }
    load();
  }, []);
  const months = summary?.months || [];
  const pagination_STATEMENTS = usePagination(months);
  const paginated_STATEMENTS = pagination_STATEMENTS.paginatedData;
  if (loading) return <LoadingState message="Loading statements…" />;
  return <div className="page customer-page">
    {!months.length ? <EmptyState title="No statements" description="Monthly payment totals will appear here after collections are recorded." /> : <section className="panel content-panel relative overflow-hidden">
      <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4"><h3>Monthly Payment Summary</h3></div>
      <><div className="corvex-table-wrapper">
        <table className="corvex-table">
          <thead><tr><th>Month</th><th>Total Paid</th><th>Actions</th></tr></thead>
          <tbody>
            {paginated_STATEMENTS.map(s => {
              const id = monthStartKey(s.month_start);
              const label = formatStatementMonth(s.month_start);
              return <tr key={id}>
                <td>{label}</td>
                <td>{formatCurrency(Number(s.total_paid || 0))}</td>
                <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                  <RowActionMenu
                    label={`Actions for ${label}`}
                    items={[
                      {
                        key: 'view',
                        label: 'View',
                        onSelect: () => navigate(`/customer/statements/${encodeURIComponent(id)}`),
                      },
                      {
                        key: 'export-pdf',
                        label: 'Export PDF',
                        onSelect: () => {
                          const ok = downloadPdf([{
                            month: label,
                            total_paid: s.total_paid,
                            outstanding_balance: summary?.outstanding_balance || 0,
                          }], { filename: `statement-${id}.pdf`, title: `${label} Statement` });
                          if (ok) showToast('Statement exported as PDF.', 'success');
                          else showToast('Nothing to export.', 'error');
                        },
                      },
                    ]}
                  />
                </td>
              </tr>;
            })}
          </tbody>
        </table>
      </div><Pagination {...pagination_STATEMENTS} /></>
    </section>}
  </div>;
}
function StatementDetailPage({
  statementId,
  showToast
}) {
  const [account, setAccount] = useState(null);
  const [monthRow, setMonthRow] = useState(null);
  const [loading, setLoading] = useState(true);
  const monthKey = decodeURIComponent(statementId || '').slice(0, 10);
  useEffect(() => {
    async function load() {
      const [meRes, summaryRes] = await Promise.all([
        fetchCustomerPortalMe(),
        fetchCustomerStatementSummary(),
      ]);
      if (meRes.success) setAccount(meRes.data);
      if (summaryRes.success) {
        const match = (summaryRes.data?.months || []).find(
          (m) => monthStartKey(m.month_start) === monthKey
        );
        setMonthRow(match || null);
      }
      setLoading(false);
    }
    load();
  }, [monthKey]);
  if (loading) return <LoadingState message="Loading statement…" />;
  if (!monthRow) return <EmptyState title="Statement not found" description="Select a month from the Statements page." />;
  const label = formatStatementMonth(monthRow.month_start);
  return <div className="page customer-page">
    <section className="panel content-panel relative overflow-hidden">
      <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4"><h3>{label}</h3></div>
      <DetailRowsTable rows={[
        { label: 'Period', value: label },
        { label: 'Total Paid This Month', value: formatCurrency(Number(monthRow.total_paid || 0)) },
        { label: 'Current Outstanding Balance', value: formatCurrency(Number(account?.outstanding_balance || 0)) },
        { label: 'Account', value: account?.customer_code || '—' },
      ]} />
    </section>
    <div className="flex justify-end mt-4">
      <button className="button" type="button" onClick={() => {
        const ok = downloadPdf([{
          period: label,
          total_paid: monthRow.total_paid,
          outstanding_balance: account?.outstanding_balance || 0,
          account: account?.customer_code || '',
        }], { filename: `statement-${monthKey}.pdf`, title: `${label} Statement` });
        if (ok) showToast('Statement exported as PDF.', 'success');
        else showToast('Nothing to export.', 'error');
      }}>Export PDF</button>
    </div>
  </div>;
}
function NotificationsPage({
  navigate,
  showToast
}) {
  return (
    <NotificationsInbox
      navigate={navigate}
      showToast={showToast}
      roleKey="customer"
      resolveRelatedPath={(item) => {
        const category = String(item.category || '').toLowerCase();
        if (inferNotificationEntity(item) === 'purchase_request') return '/customer/purchase-requests';
        if (category.includes('receipt') || category.includes('payment') || category.includes('collection')) return '/customer/payment-history';
        if (category.includes('invoice') || category.includes('purchase')) return '/customer/purchases';
        if (category.includes('overdue') || category.includes('due')) return '/customer/balances';
        if (category.includes('account')) return '/customer/my-profile';
        return null;
      }}
    />
  );
}
function linkedInvoices(payment) {
  const invoices = Array.isArray(payment?.invoices) ? payment.invoices : [];
  return invoices.map((invoice) => invoice.invoice_number).filter(Boolean).join(', ') || '—';
}

function ProfilePage({
  showToast
}) {
  return <CustomerProfilePanel mode="profile" showToast={showToast} />;
}

function AccountSettingsPage({
  showToast
}) {
  return <CustomerProfilePanel mode="settings" showToast={showToast} />;
}

/** Pages whose in-page title and subtitle block is not shown (the top bar already names the page). */
const PAGES_WITHOUT_HEADER = new Set([
  'purchases',
  'balances',
  'accountDetails',
  'purchaseRequests',
  'paymentSchedule',
  'paymentHistory',
  'salesHistory',
  'receipts',
]);

export function CustomerPageBody({
  page,
  navigate,
  showToast
}) {
  if (!page) return <EmptyState title="Page not found" description="Use the menu to open a supported screen." />;
  if (page.pageType === 'login') return <LoginPage navigate={navigate} showToast={showToast} />;
  const props = {
    receiptId: page.params?.receiptId,
    invoiceId: page.params?.invoiceId,
    statementId: page.params?.statementId,
    navigate,
    showToast
  };
  let body;
  switch (page.pageType) {
    case 'dashboard':
      body = <CustomerDashboardPage {...props} />;
      break;
    case 'accountDetails':
      body = <AccountDetailsPage {...props} />;
      break;
    case 'purchases':
      body = <CustomerPurchasesPage {...props} />;
      break;
    case 'purchaseDetail':
      body = <CustomerPurchaseDetailPage {...props} />;
      break;
    case 'balances':
      body = <CustomerBalancesPage {...props} />;
      break;
    case 'purchaseRequests':
      body = <CustomerPurchaseRequestsPage {...props} />;
      break;
    case 'paymentSchedule':
      body = <CustomerPaymentSchedulePage {...props} />;
      break;
    case 'paymentHistory':
      body = (
        <div className="customer-page">
          <CreditHistoryListPage
            navigate={navigate}
            showToast={showToast}
            basePath="/customer/payment-history"
            variant="customer"
            fetchList={fetchCustomerPortalLedger}
            fetchDetail={fetchCustomerPortalLedgerById}
          />
        </div>
      );
      break;
    case 'salesHistory':
      body = <CustomerSalesHistoryPage {...props} />;
      break;
    case 'receipts':
      body = <ReceiptsPage {...props} />;
      break;
    case 'receiptDetail':
      body = <ReceiptDetailPage {...props} />;
      break;
    case 'statements':
      body = <StatementsPage {...props} />;
      break;
    case 'statementDetail':
      body = <StatementDetailPage statementId={page.params?.statementId} {...props} />;
      break;
    case 'notifications':
      body = <NotificationsPage {...props} />;
      break;
    case 'accountSettings':
      body = <AccountSettingsPage {...props} />;
      break;
    case 'settings':
      body = <UserSettingsPanel role="customer" showToast={showToast} />;
      break;
    case 'profile':
      body = <ProfilePage {...props} />;
      break;
    default:
      body = <EmptyState title="Page not found" description="This screen is not configured yet." />;
  }
  return (
    <div className="cp-canvas">
      {page.pageType !== 'dashboard' && page.pageType !== 'home' && !PAGES_WITHOUT_HEADER.has(page.pageType) ? (
        <header className="cp-page-head">
          <h2>{page.title}</h2>
          {page.description ? <p>{page.description}</p> : null}
        </header>
      ) : null}
      {body}
    </div>
  );
}