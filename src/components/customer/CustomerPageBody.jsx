import { Pagination } from '../shared/Pagination';
import { usePagination } from '../../hooks/usePagination';
import { useEffect, useMemo, useState } from 'react';
import { login as apiLogin, getEntryPathForRole } from '../../api/authService.js';
import {
  fetchCustomerPortalMe,
  fetchCustomerPortalPayments,
  fetchCustomerPortalReceiptById,
  fetchCustomerPortalReceipts,
  fetchCustomerPortalInvoices,
  fetchCustomerStatementSummary,
} from '../../api/customerPortalService.js';
import {
  CustomerBalancesPage,
  CustomerDashboardPage,
  CustomerPurchaseDetailPage,
  CustomerPurchasesPage,
} from './customerAccountPages.jsx';
import { downloadPdf } from '../../utils/dataExport.js';
import { NotificationsInbox } from '../shared/NotificationsInbox';
import { formatDisplayDate, formatCurrency, formatPhone } from '../../utils/formatters.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import { UserSettingsPanel } from '../shared/UserSettingsPanel';
import { CustomerProfilePanel } from '../shared/CustomerProfilePanel';
import { CustomerPaymentSchedulePage } from './CustomerPaymentSchedulePage.jsx';
import { CustomerSalesHistoryPage } from './CustomerSalesHistoryPage.jsx';
import { NavIcon } from '../../navIcons.jsx';
import {
  customerDeadlineDate,
  customerDaysOverdue,
  overdueTone,
} from '../../utils/customerDetailModel.js';
import { paymentStanding } from '../../utils/customerStanding.js';
import { useI18n } from '../../i18n/I18nProvider.jsx';

function portalStatusLabel(status) {
  switch (String(status || '').toLowerCase()) {
    case 'invited':
    case 'pending':
      return 'Pending portal activation';
    case 'active':
      return 'Portal active';
    case 'none':
    case '':
      return 'No portal account';
    default:
      return String(status);
  }
}

function LoginPage({
  navigate,
  showToast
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
      <p className="text-ink/70">Use the email and password you set when activating your portal account.</p>

      <label>
        Email
        <input value={email} onChange={e => setEmail(e.target.value)} placeholder="you@business.com" autoComplete="username" />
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

function paymentDeadlineCopy(account) {
  const outstanding = Number(account?.outstanding_balance || 0);
  if (outstanding <= 0.009) {
    return {
      status: 'Fully Paid',
      badge: 'Fully Paid',
      remainingLabel: 'No balance due',
      detail: 'No outstanding balance on this account.',
      tone: overdueTone(0),
      severity: 'paid',
    };
  }
  const deadline = customerDeadlineDate(account);
  const daysOverdue = customerDaysOverdue(account);
  const daysUntil = account?.days_until_due;
  const status = account?.payment_status || paymentStanding(account);
  if (daysOverdue > 0) {
    return {
      status,
      badge: 'Overdue',
      remainingLabel: `${daysOverdue} day${daysOverdue === 1 ? '' : 's'} overdue`,
      detail: 'Please settle your payment as soon as possible to avoid further delinquency.',
      tone: overdueTone(daysOverdue),
      severity: 'overdue',
    };
  }
  if (daysUntil === 0) {
    return {
      status: 'Due Today',
      badge: 'Due Soon',
      remainingLabel: 'Due today',
      detail: 'Please settle your payment today to avoid late fees.',
      tone: { label: 'Due today', color: 'var(--palette-warning, #b45309)', severity: 'mid' },
      severity: 'soon',
    };
  }
  if (Number.isFinite(Number(daysUntil)) && Number(daysUntil) > 0) {
    const remaining = Number(daysUntil);
    const dueSoon = remaining <= 7;
    return {
      status: status || 'Upcoming',
      badge: dueSoon ? 'Due Soon' : 'On Track',
      remainingLabel: `${remaining} day${remaining === 1 ? '' : 's'} remaining`,
      detail: 'Please settle your payment before the due date to avoid late fees.',
      tone: dueSoon
        ? { label: 'Due soon', color: 'var(--palette-warning, #b45309)', severity: 'mid' }
        : { label: 'On track', color: 'var(--palette-success, #15803d)', severity: 'ok' },
      severity: dueSoon ? 'soon' : 'ok',
    };
  }
  return {
    status: status || 'Has Balance',
    badge: 'On Track',
    remainingLabel: deadline ? 'Deadline on file' : 'No due date',
    detail: deadline ? `Next deadline ${formatDisplayDate(deadline)}.` : 'No unpaid invoice due date on file.',
    tone: overdueTone(0),
    severity: 'ok',
  };
}

function buildAccountActivity({ payments = [], invoices = [] }) {
  const events = [];
  for (const payment of payments.slice(0, 8)) {
    events.push({
      key: `pay-${payment.collectionpayment_id}`,
      type: 'payment',
      title: 'Payment Received',
      detail: `${payment.receipt_number || `Payment #${payment.collectionpayment_id}`} · ${formatCurrency(Number(payment.amount || 0))}`,
      date: payment.payment_date || payment.receipt_date,
      sort: String(payment.payment_date || ''),
    });
  }
  for (const invoice of invoices.slice(0, 8)) {
    events.push({
      key: `inv-${invoice.sales_invoices_id}`,
      type: 'invoice',
      title: 'Invoice Generated',
      detail: invoice.invoice_number || `Invoice #${invoice.sales_invoices_id}`,
      date: invoice.invoices_date,
      sort: String(invoice.invoices_date || ''),
    });
    const items = Array.isArray(invoice.items) ? invoice.items : [];
    if (items[0]) {
      events.push({
        key: `buy-${invoice.sales_invoices_id}-${items[0].product_id || 0}`,
        type: 'purchase',
        title: 'Purchase Made',
        detail: `${items[0].product_name || 'Product'}${items[0].quantity != null ? ` · Qty: ${items[0].quantity}` : ''}`,
        date: invoice.invoices_date,
        sort: String(invoice.invoices_date || ''),
      });
    }
  }
  return events
    .sort((a, b) => String(b.sort).localeCompare(String(a.sort)))
    .slice(0, 6);
}

const ACTIVITY_TITLE_KEYS = {
  'Payment Received': 'customer.activity.paymentReceived',
  'Invoice Generated': 'customer.activity.invoiceGenerated',
  'Purchase Made': 'customer.activity.purchaseMade',
};

function HomePage({ navigate }) {
  const { t } = useI18n();
  const [account, setAccount] = useState(null);
  const [payments, setPayments] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function load() {
      setLoading(true);
      const [meRes, payRes, invRes] = await Promise.all([
        fetchCustomerPortalMe(),
        fetchCustomerPortalPayments(),
        fetchCustomerPortalInvoices(),
      ]);
      if (meRes.success) setAccount(meRes.data);
      if (payRes.success) setPayments(payRes.data || []);
      if (invRes.success) setInvoices(invRes.data || []);
      setLoading(false);
    }
    load();
  }, []);

  const outstanding = Number(account?.outstanding_balance || 0);
  const amountPaid = useMemo(
    () => payments.reduce((sum, row) => sum + Number(row.amount || 0), 0),
    [payments]
  );
  const customerName = account
    ? `${account.first_name || ''} ${account.last_name || ''}`.trim() || t('customer.defaultName')
    : t('customer.defaultName');
  const accountNumber = account?.customer_code || '—';
  const deadlineInfo = paymentDeadlineCopy(account);
  const monthlyAmount = Number(account?.monthly_amount || 0);
  const deadline = customerDeadlineDate(account);
  const paymentTerms = monthlyAmount > 0 || invoices.some((inv) => {
    const payType = String(inv.pay_type || '').toLowerCase();
    const arrangement = String(inv.payment_arrangement || '').toLowerCase();
    return payType === 'installment' || payType === 'monthly' || arrangement === 'installment';
  })
    ? 'Monthly'
    : (invoices.length ? 'Spot Cash' : '—');
  const activity = useMemo(
    () => buildAccountActivity({ payments, invoices }),
    [payments, invoices]
  );
  const paymentsPagination = usePagination(payments, 5);
  const paymentTermsDisplay = paymentTerms === 'Monthly'
    ? t('customer.terms.monthly')
    : paymentTerms === 'Spot Cash'
      ? t('customer.terms.spotCash')
      : paymentTerms;

  if (loading) return <LoadingState message={t('customer.loadingAccount')} />;

  return (
    <div className="page customer-page">
      <div className="customer-home-main customer-dash">
        <section className="customer-dash-banner">
          <div className="customer-dash-welcome">
            <div className="customer-dash-welcome__identity">
              <div>
                <p className="customer-dash-welcome__eyebrow">{t('customer.welcomeBack')}</p>
                <h2 className="customer-dash-welcome__name">{customerName}</h2>
                <p className="customer-dash-welcome__account">{t('customer.accountNo', { number: accountNumber })}</p>
              </div>
            </div>
            <svg
              className="customer-dash-welcome__art"
              viewBox="0 0 460 120"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
              focusable="false"
            >
              {/* Soft orbital arcs */}
              <path
                d="M110 126C160 66 218 46 286 60C350 73 400 42 456 -8"
                stroke="#153450"
                strokeOpacity="0.08"
                strokeWidth="1.5"
              />
              <path
                d="M180 132C225 84 282 76 346 88C395 97 434 74 470 36"
                stroke="#153450"
                strokeOpacity="0.07"
                strokeWidth="1.5"
              />
              <path
                d="M250 -10C284 38 338 56 410 38"
                stroke="#153450"
                strokeOpacity="0.06"
                strokeWidth="1.5"
              />

              {/* Faint background document / receipt / calendar silhouettes */}
              <g opacity="0.1" fill="#153450">
                <rect x="138" y="14" width="22" height="26" rx="5" transform="rotate(-12 138 14)" />
                <rect x="242" y="10" width="24" height="20" rx="5" transform="rotate(10 242 10)" />
                <circle cx="94" cy="96" r="14" />
              </g>

              {/* Floating CORVEX-palette nodes (clustered right, cropped cleanly) */}
              <g>
                <circle cx="176" cy="86" r="18" fill="#153450" fillOpacity="0.14" />
                <path d="M170 86h12M176 80v12" stroke="#153450" strokeOpacity="0.55" strokeWidth="2" strokeLinecap="round" />

                <circle cx="222" cy="54" r="11" fill="#0F766E" fillOpacity="0.18" />
                <path d="M218 54l3 3 5-6" stroke="#0F766E" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />

                <circle cx="256" cy="94" r="15" fill="#D97706" fillOpacity="0.18" />
                <circle cx="256" cy="94" r="5" stroke="#B45309" strokeWidth="1.8" />

                <circle cx="294" cy="48" r="20" fill="#153450" fillOpacity="0.88" />
                <rect x="286" y="42" width="16" height="12" rx="2.5" stroke="#FFFFFF" strokeWidth="1.7" />
                <path d="M286 46h16" stroke="#FFFFFF" strokeWidth="1.5" />

                <circle cx="332" cy="96" r="22" fill="#1E4B73" fillOpacity="0.85" />
                <path d="M325 97l4 4 9-10" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />

                <circle cx="364" cy="42" r="14" fill="#15803D" fillOpacity="0.2" />
                <circle cx="364" cy="42" r="5" fill="#15803D" fillOpacity="0.7" />

                <circle cx="394" cy="80" r="16" fill="#D97706" fillOpacity="0.22" />
                <path d="M394 74v12M390 78h6.5a2 2 0 0 1 0 4H390" stroke="#B45309" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />

                <circle cx="430" cy="36" r="24" fill="#153450" fillOpacity="0.12" />
                <circle cx="430" cy="36" r="12" fill="#153450" fillOpacity="0.22" />

                <circle cx="442" cy="102" r="19" fill="#0F766E" fillOpacity="0.16" />
                <circle cx="204" cy="106" r="8" fill="#153450" fillOpacity="0.18" />
                <circle cx="342" cy="18" r="7" fill="#D97706" fillOpacity="0.25" />
                <circle cx="272" cy="18" r="6" fill="#153450" fillOpacity="0.16" />
              </g>
            </svg>
          </div>

          <div className="customer-dash-summary" aria-label={t('customer.paymentSummary')}>
            <article className="customer-dash-card customer-dash-summary-card">
              <div className="customer-dash-icon customer-dash-icon--brand" aria-hidden="true">
                <NavIcon name="package" />
              </div>
              <div className="customer-dash-card__body">
                <p className="customer-dash-kicker">{t('customer.outstandingBalance')}</p>
                <p className="customer-dash-value customer-dash-value--md kpi-money">{formatCurrency(outstanding)}</p>
              </div>
            </article>
            <article className="customer-dash-card customer-dash-summary-card">
              <div className="customer-dash-icon customer-dash-icon--success" aria-hidden="true">
                <NavIcon name="check-circle" />
              </div>
              <div className="customer-dash-card__body">
                <p className="customer-dash-kicker">{t('customer.amountPaid')}</p>
                <p className="customer-dash-value customer-dash-value--md kpi-money">{formatCurrency(amountPaid)}</p>
              </div>
            </article>
            <article className="customer-dash-card customer-dash-summary-card">
              <div className="customer-dash-icon customer-dash-icon--muted" aria-hidden="true">
                <NavIcon name="calendar" />
              </div>
              <div className="customer-dash-card__body">
                <p className="customer-dash-kicker">{t('customer.paymentTerms')}</p>
                <p className="customer-dash-value customer-dash-value--md">{paymentTermsDisplay}</p>
              </div>
            </article>
          </div>
        </section>

        <section className="customer-dash-priority">
          <article className="customer-dash-card customer-dash-priority-card">
            <div className="customer-dash-icon customer-dash-icon--brand" aria-hidden="true">
              <NavIcon name="calendar" />
            </div>
            <div className="customer-dash-priority-card__center">
              <p className="customer-dash-value">
                {deadline ? formatDisplayDate(deadline) : '—'}
              </p>
              <span className={`customer-dash-pill customer-dash-pill--${deadlineInfo.severity}`}>
                <NavIcon name="clock" />
                {deadlineInfo.remainingLabel}
              </span>
            </div>
            <p className="customer-dash-kicker">{t('customer.paymentDeadline')}</p>
          </article>

          <article className="customer-dash-card customer-dash-priority-card">
            <div className="customer-dash-icon customer-dash-icon--brand" aria-hidden="true">
              <NavIcon name={deadlineInfo.severity === 'overdue' ? 'alert-triangle' : 'check-circle'} />
            </div>
            <div className="customer-dash-priority-card__center">
              <span className={`customer-dash-pill customer-dash-pill--${deadlineInfo.severity}`}>
                {deadlineInfo.badge}
              </span>
              <p className="customer-dash-hint">{deadlineInfo.detail}</p>
            </div>
            <p className="customer-dash-kicker">{t('customer.paymentStatus')}</p>
          </article>

          <article className="customer-dash-card customer-dash-priority-card">
            <div className="customer-dash-icon customer-dash-icon--brand" aria-hidden="true">
              <NavIcon name="philippine-peso" />
            </div>
            <div className="customer-dash-priority-card__center">
              <p className="customer-dash-value">
                {monthlyAmount > 0
                  ? formatCurrency(monthlyAmount)
                  : (paymentTerms === 'Spot Cash' ? '—' : formatCurrency(0))}
              </p>
              {monthlyAmount <= 0 && paymentTerms === 'Spot Cash' ? (
                <p className="customer-dash-hint">{t('customer.terms.spotCash')}</p>
              ) : null}
            </div>
            <p className="customer-dash-kicker">{t('customer.monthlyPayment')}</p>
          </article>
        </section>

        <section className="customer-dash-bottom">
          <article className="customer-dash-card customer-dash-payments">
            <div className="customer-dash-section-header">
              <div className="customer-dash-section-header__title">
                <NavIcon name="philippine-peso" />
                <h3>{t('customer.recentPayments')}</h3>
              </div>
              <button
                type="button"
                className="customer-dash-view-all"
                onClick={() => navigate('/customer/payment-history')}
              >
                {t('customer.viewAll')} <NavIcon name="chevronRight" />
              </button>
            </div>
            {payments.length ? (
              <>
                <div className="corvex-table-wrapper">
                  <table className="corvex-table customer-dash-table">
                    <thead>
                      <tr>
                        <th>{t('customer.receiptNo')}</th>
                        <th>{t('customer.paymentDate')}</th>
                        <th>{t('customer.amount')}</th>
                        <th>{t('customer.paymentMethod')}</th>
                        <th>{t('customer.status')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paymentsPagination.paginatedData.map((p) => (
                        <tr key={p.collectionpayment_id}>
                          <td>
                            <button
                              type="button"
                              className="customer-dash-linkish"
                              onClick={() => {
                                if (p.receipts_id) navigate(`/customer/receipts/${p.receipts_id}`);
                                else navigate('/customer/payment-history');
                              }}
                            >
                              {p.receipt_number || `PAY-${p.collectionpayment_id}`}
                            </button>
                          </td>
                          <td>{formatDisplayDate(p.payment_date)}</td>
                          <td>{formatCurrency(Number(p.amount))}</td>
                          <td>
                            <span className="customer-dash-method">
                              <NavIcon name={/gcash|transfer|bank|card/i.test(String(p.payment_method || '')) ? 'credit-card' : 'philippine-peso'} />
                              {p.payment_method || '—'}
                            </span>
                          </td>
                          <td>
                            <StatusBadge status={p.ledger_status || p.status || 'Paid'} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Pagination {...paymentsPagination} />
              </>
            ) : (
              <EmptyState
                title={t('customer.noPaymentsYet')}
                description={t('customer.noPaymentsDesc')}
              />
            )}
          </article>

          <article className="customer-dash-card customer-dash-activity">
            <div className="customer-dash-section-header">
              <div className="customer-dash-section-header__title">
                <NavIcon name="clock" />
                <h3>{t('customer.accountActivity')}</h3>
              </div>
              <button
                type="button"
                className="customer-dash-view-all"
                onClick={() => navigate('/customer/sales-history')}
              >
                {t('customer.viewAll')} <NavIcon name="chevronRight" />
              </button>
            </div>
            {activity.length ? (
              <ol className="customer-dash-timeline">
                {activity.map((event) => (
                  <li key={event.key} className={`customer-dash-timeline__item customer-dash-timeline__item--${event.type}`}>
                    <span className="customer-dash-timeline__dot" aria-hidden="true" />
                    <div className="customer-dash-timeline__body">
                      <div className="customer-dash-timeline__copy">
                        <strong>{ACTIVITY_TITLE_KEYS[event.title] ? t(ACTIVITY_TITLE_KEYS[event.title]) : event.title}</strong>
                        <span>{event.detail}</span>
                      </div>
                      <time dateTime={String(event.date || '').slice(0, 10)}>
                        {event.date ? formatDisplayDate(event.date) : '—'}
                      </time>
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <EmptyState
                title={t('customer.noActivityYet')}
                description={t('customer.noActivityDesc')}
              />
            )}
          </article>
        </section>
      </div>
    </div>
  );
}
function AccountDetailsPage() {
  const [account, setAccount] = useState(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    async function load() {
      const res = await fetchCustomerPortalMe();
      if (res.success && res.data) setAccount(res.data);
      setLoading(false);
    }
    load();
  }, []);
  if (loading) return <LoadingState message="Loading account details…" />;
  if (!account) return <EmptyState title="Account unavailable" description="Could not load your customer record." />;
  return <div className="page customer-page">
    <section className="panel content-panel relative overflow-hidden">
      <div className="list-section-header"><h3>Account Information</h3></div>
      <DetailRowsTable rows={[
        { label: 'Customer Name', value: <strong>{`${account.first_name || ''} ${account.last_name || ''}`.trim() || '—'}</strong> },
        { label: 'Account Number', value: <span className="mono-cell">{account.customer_code || account.customer_id || '—'}</span> },
        { label: 'Address', value: account.address || '—' },
        { label: 'Branch', value: account.branch_name || '—' },
        { label: 'Account Status', value: <StatusBadge status={account.status || '—'} /> },
        { label: 'Portal Status', value: <StatusBadge status={portalStatusLabel(account.portal_status)} /> },
      ]} />
    </section>

    <section className="panel content-panel relative overflow-hidden">
      <div className="list-section-header"><h3>Contact Information</h3></div>
      <DetailRowsTable rows={[
        { label: 'Contact Number', value: formatPhone(account.contact_phone) },
        { label: 'Email', value: account.portal_email || '—' },
      ]} />
    </section>
  </div>;
}
function PaymentHistoryPage({
  navigate,
  showToast
}) {
  const [filters, setFilters] = useState({
    search: '',
    dateFrom: '',
    dateTo: '',
    paymentType: 'All'
  });
  const [payments, setPayments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedPayment, setSelectedPayment] = useState(null);
  useEffect(() => {
    async function load() {
      setLoading(true);
      const params = {};
      if (filters.dateFrom) params.start_date = filters.dateFrom;
      if (filters.dateTo) params.end_date = filters.dateTo;
      if (filters.paymentType !== 'All') params.payment_method = filters.paymentType;
      const res = await fetchCustomerPortalPayments(params);
      if (res.success) setPayments(res.data || []);
      setLoading(false);
    }
    load();
  }, [filters.dateFrom, filters.dateTo, filters.paymentType]);
  const paymentTypes = useMemo(() => {
    const set = new Set((payments || []).map((p) => p.payment_method).filter(Boolean));
    return ['All', ...set];
  }, [payments]);
  const filtered = useMemo(() => {
    const q = filters.search.trim().toLowerCase();
    if (!q) return payments;
    return payments.filter((p) => {
      const hay = [
        p.receipt_number,
        p.collector_name,
        p.payment_method,
        p.invoice_number,
        p.early_settlement_invoice_number,
        p.ledger_status,
        p.status,
        p.amount,
        formatDisplayDate(p.payment_date),
      ].map((v) => String(v || '').toLowerCase()).join(' ');
      return hay.includes(q);
    });
  }, [payments, filters.search]);
  const pagination_filtered = usePagination(filtered);
  const paginated_filtered = pagination_filtered.paginatedData;

  const exportAllPdf = () => {
    const rows = filtered.map((p) => ({
      date: p.payment_date,
      amount: p.amount,
      method: p.payment_method,
      collector: p.collector_name || '',
      receipt: p.receipt_number || '',
      invoices: linkedInvoices(p),
      invoice: p.invoice_number || '',
      remaining_balance: p.remaining_balance,
      status: p.ledger_status || p.status || '',
    }));
    if (downloadPdf(rows, { filename: 'payment-ledger.pdf', title: 'Payment Ledger' })) {
      showToast('Payment ledger exported as PDF.', 'success');
    } else showToast('Nothing to export.', 'error');
  };

  const exportSelectedPdf = () => {
    if (!selectedPayment) return;
    const rows = [{
      date: selectedPayment.payment_date,
      amount: selectedPayment.amount,
      method: selectedPayment.payment_method,
      collector: selectedPayment.collector_name || '',
      receipt: selectedPayment.receipt_number || '',
      invoices: linkedInvoices(selectedPayment),
      invoice: selectedPayment.invoice_number || '',
      previous_balance: selectedPayment.previous_balance,
      remaining_balance: selectedPayment.remaining_balance,
      status: selectedPayment.ledger_status || selectedPayment.status || '',
    }];
    const ref = selectedPayment.receipt_number || selectedPayment.collectionpayment_id;
    if (downloadPdf(rows, { filename: `payment-${ref}.pdf`, title: 'Payment Details' })) {
      showToast('Payment exported as PDF.', 'success');
    } else showToast('Nothing to export.', 'error');
  };

  if (loading) return <LoadingState message="Loading payment history…" />;
  return <div className="page customer-page">
    <section className="panel content-panel relative overflow-hidden">
      <div className="list-section-header">
        <h3>Payment ledger</h3>
        <p className="list-section-subtitle">
          Collections recorded on your account, including receipt numbers, methods, related invoices, and remaining balances.
        </p>
      </div>
      <div className="list-section-toolbar suppliers-toolbar audit-logs-toolbar payment-history-toolbar">
        <div className="list-section-controls audit-logs-filters payment-history-filters">
          <input
            className="filter-input search"
            type="search"
            placeholder="Search receipt, collector, amount…"
            value={filters.search}
            onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))}
            aria-label="Search payments"
          />
          <input
            className="filter-input"
            type="date"
            value={filters.dateFrom}
            onChange={(e) => setFilters((f) => ({ ...f, dateFrom: e.target.value }))}
            aria-label="From date"
            title="From date"
          />
          <input
            className="filter-input"
            type="date"
            value={filters.dateTo}
            onChange={(e) => setFilters((f) => ({ ...f, dateTo: e.target.value }))}
            aria-label="To date"
            title="To date"
          />
          <select
            className="filter-select"
            value={filters.paymentType}
            onChange={(e) => setFilters((f) => ({ ...f, paymentType: e.target.value }))}
            aria-label="Payment type"
          >
            {paymentTypes.map((type) => (
              <option key={type} value={type}>
                {type === 'All' ? 'All Payment Types' : type}
              </option>
            ))}
          </select>
        </div>
        <div className="list-section-actions suppliers-toolbar-actions">
          <button className="button secondary whitespace-nowrap" type="button" onClick={exportAllPdf}>
            Export PDF
          </button>
        </div>
      </div>
      {filtered.length === 0 ? <EmptyState title="No payments found" description="Try adjusting your search or filters." /> : <><div className="corvex-table-wrapper">
        <table className="corvex-table">
          <thead>
            <tr>
              <th>Receipt #</th>
              <th>Payment Date</th>
              <th>Amount</th>
              <th>Method</th>
              <th>Invoice</th>
              <th>Remaining</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {paginated_filtered.map(p => <tr key={p.collectionpayment_id}>
              <td><span className="mono-cell">{p.receipt_number || '—'}</span></td>
              <td>{formatDisplayDate(p.payment_date)}</td>
              <td>{formatCurrency(Number(p.amount))}</td>
              <td>{p.payment_method || '—'}</td>
              <td>{p.invoice_number || p.early_settlement_invoice_number || '—'}</td>
              <td>{p.remaining_balance != null ? formatCurrency(Number(p.remaining_balance)) : '—'}</td>
              <td><StatusBadge status={p.ledger_status || p.status || '—'} /></td>
              <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                <RowActionMenu
                  label={`Actions for payment ${p.receipt_number || p.collectionpayment_id}`}
                  items={[
                    { key: 'view', label: 'View', onSelect: () => setSelectedPayment(p) },
                    ...(p.receipts_id ? [{
                      key: 'receipt',
                      label: 'Open receipt',
                      onSelect: () => navigate(`/customer/receipts/${p.receipts_id}`),
                    }] : []),
                  ]}
                />
              </td>
            </tr>)}
          </tbody>
        </table>
      </div><Pagination {...pagination_filtered} /></>
      }
    </section>

    {selectedPayment ? (
      <div
        className="modal-overlay"
        role="dialog"
        aria-modal="true"
        aria-labelledby="customer-payment-detail-title"
        onClick={() => setSelectedPayment(null)}
      >
        <div className="modal-content" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
          <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
            <div>
              <h3 id="customer-payment-detail-title" style={{ margin: 0 }}>Payment Details</h3>
              <p className="text-ink/70" style={{ margin: '4px 0 0', fontSize: '0.82rem' }}>
                {selectedPayment.receipt_number || `Payment #${selectedPayment.collectionpayment_id}`}
              </p>
            </div>
            <StatusBadge status={selectedPayment.ledger_status || selectedPayment.status || '—'} />
          </div>
          <DetailRowsTable rows={[
            { label: 'Payment Date', value: formatDisplayDate(selectedPayment.payment_date) },
            { label: 'Amount', value: <strong>{formatCurrency(Number(selectedPayment.amount))}</strong> },
            { label: 'Payment Method', value: selectedPayment.payment_method || '—' },
            { label: 'Collector', value: selectedPayment.collector_name || '—' },
            { label: 'Receipt #', value: <span className="mono-cell">{selectedPayment.receipt_number || '—'}</span> },
            { label: 'Related invoice', value: selectedPayment.invoice_number || selectedPayment.early_settlement_invoice_number || linkedInvoices(selectedPayment) },
            {
              label: 'Previous balance',
              value: selectedPayment.previous_balance != null
                ? formatCurrency(Number(selectedPayment.previous_balance))
                : '—',
            },
            {
              label: 'Remaining balance',
              value: selectedPayment.remaining_balance != null
                ? formatCurrency(Number(selectedPayment.remaining_balance))
                : '—',
            },
            ...(Number(selectedPayment.early_settlement_discount) > 0
              ? [{
                label: 'Early settlement discount',
                value: formatCurrency(Number(selectedPayment.early_settlement_discount)),
              }]
              : []),
            ...(selectedPayment.notes ? [{ label: 'Notes', value: selectedPayment.notes }] : []),
          ]} />
          <div className="modal-actions">
            <button className="button secondary" type="button" onClick={exportSelectedPdf}>
              Export PDF
            </button>
            <button className="button" type="button" onClick={() => setSelectedPayment(null)}>
              Close
            </button>
          </div>
        </div>
      </div>
    ) : null}
  </div>;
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
    case 'home':
      body = <HomePage {...props} />;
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
    case 'paymentSchedule':
      body = <CustomerPaymentSchedulePage {...props} />;
      break;
    case 'paymentHistory':
      body = <PaymentHistoryPage {...props} />;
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
      {page.pageType !== 'dashboard' && page.pageType !== 'home' ? (
        <header className="cp-page-head">
          <h2>{page.title}</h2>
          {page.description ? <p>{page.description}</p> : null}
        </header>
      ) : null}
      {body}
    </div>
  );
}