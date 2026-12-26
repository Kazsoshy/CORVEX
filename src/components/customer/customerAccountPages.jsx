import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { StatsGrid } from '../shared/StatsGrid';
import { usePagination } from '../../hooks/usePagination';
import { Pagination } from '../shared/Pagination';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { OverdueReasonValue } from '../shared/customerDetail/OverdueReasonValue.jsx';
import { StatusBadge } from '../StatusBadge';
import { NavIcon } from '../../navIcons';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import { downloadPdf } from '../../utils/dataExport.js';
import {
  fetchCustomerPortalBalances,
  fetchCustomerPortalDashboard,
  fetchCustomerPortalInvoice,
  fetchCustomerPortalInvoices,
  fetchCustomerPortalMe,
  fetchCustomerPortalPayments,
} from '../../api/customerPortalService.js';
import { resolveProductImage } from '../../utils/productImage.js';
import {
  customerDeadlineDate,
} from '../../utils/customerDetailModel.js';
import {
  buildAccountActivity,
  paymentDeadlineCopy,
  resolvePaymentTerms,
} from '../../utils/customerPortalOverview.js';
import { paymentStanding, daysOverdue } from '../../utils/customerStanding.js';

function PurchasePhoto({ name, imageUrl, large = false }) {
  const [failed, setFailed] = useState(false);
  const src = failed ? '' : resolveProductImage({ product_name: name, image_url: imageUrl });
  const initial = String(name || '?').trim().charAt(0).toUpperCase() || '?';
  const className = `cp-photo${large ? ' cp-photo--lg' : ''}`;
  if (!src) {
    return <span className={`${className} cp-photo--empty`} aria-hidden="true">{initial}</span>;
  }
  return (
    <img
      className={className}
      src={src}
      alt=""
      onError={() => setFailed(true)}
    />
  );
}

function PurchasePreview({ invoice }) {
  const previews = Array.isArray(invoice.product_previews) ? invoice.product_previews.slice(0, 3) : [];
  return (
    <div className="cp-product-cell">
      {previews.length ? (
        <span className="cp-photo-row" aria-hidden="true">
          {previews.map((item, index) => (
            <PurchasePhoto
              key={`${item.product_name || 'product'}-${index}`}
              name={item.product_name}
              imageUrl={item.image_url}
            />
          ))}
        </span>
      ) : null}
      <span className="cp-clip" title={invoice.products_summary || ''}>{invoice.products_summary || '—'}</span>
    </div>
  );
}

function isInstallment(invoice) {
  return String(invoice?.pay_type || '').toLowerCase() === 'installment';
}

function payTypeLabel(invoice) {
  return isInstallment(invoice) ? 'Installment (Monthly)' : 'Pay in Full';
}

function termsLabel(invoice) {
  if (!isInstallment(invoice)) return 'Pay in Full';
  const months = Number(invoice.term_months);
  if (!months) return 'Installment (Monthly)';
  return `${months} month${months === 1 ? '' : 's'} · ${formatCurrency(invoice.monthly_amount || 0)}/month`;
}

function invoiceRows(invoices) {
  return (invoices || []).map((invoice) => ({
    invoice: invoice.invoice_number,
    date: formatDisplayDate(invoice.invoices_date),
    products: invoice.products_summary || '—',
    terms: termsLabel(invoice),
    total: formatCurrency(invoice.total_amount),
    paid: formatCurrency(invoice.amount_paid),
    remaining: formatCurrency(invoice.remaining_balance),
    due: formatDisplayDate(invoice.next_due_date || invoice.due_date || invoice.first_due_date),
    status: invoice.payment_status,
    agent: invoice.sales_agent_name || '—',
  }));
}

function BalanceTable({ title, rows, onOpen, showOverdueDetails = false }) {
  const pagination = usePagination(rows);
  return (
    <section className="panel content-panel relative overflow-hidden">
      <div className="list-section-header"><h3>{title} <span className="text-ink/70">({rows.length})</span></h3></div>
      {rows.length === 0 ? <EmptyState title={`No ${title.toLowerCase()}`} description="Invoices in this group will appear here." /> : (
        <>
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Terms</th>
                  <th>Original Amount</th>
                  <th>Amount Paid</th>
                  <th>Remaining Balance</th>
                  <th>Payment Deadline</th>
                  {showOverdueDetails ? <th>Overdue</th> : null}
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {pagination.paginatedData.map((invoice) => (
                  <tr key={invoice.sales_invoices_id}>
                    <td>{invoice.invoice_number}</td>
                    <td>{termsLabel(invoice)}</td>
                    <td>{formatCurrency(invoice.total_amount)}</td>
                    <td>{formatCurrency(invoice.amount_paid)}</td>
                    <td>{formatCurrency(invoice.remaining_balance)}</td>
                    <td>{formatDisplayDate(invoice.payment_deadline || invoice.next_due_date || invoice.due_date || invoice.first_due_date)}</td>
                    {showOverdueDetails ? (
                      <td>
                        <div>{invoice.days_overdue > 0 ? `${invoice.days_overdue} day${invoice.days_overdue === 1 ? '' : 's'}` : '—'}</div>
                        <div className="muted" title={invoice.status_reason || ''}>
                          {invoice.overdue_reason || invoice.status_reason || 'No recorded explanation'}
                        </div>
                      </td>
                    ) : null}
                    <td><span className={paymentPill(invoice.payment_status)}>{invoice.payment_status}</span></td>
                    <td className="table-actions">
                      <button className="icon-action-button" type="button" title="View invoice" onClick={() => onOpen(invoice.sales_invoices_id)}>
                        <NavIcon name="view" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination {...pagination} />
        </>
      )}
    </section>
  );
}

function paymentPill(status) {
  const key = String(status || '').toLowerCase();
  if (key === 'paid') return 'cp-pill cp-pill--paid';
  if (key === 'partial') return 'cp-pill cp-pill--partial';
  if (key === 'overdue') return 'cp-pill cp-pill--overdue';
  return 'cp-pill cp-pill--unpaid';
}

function timeGreeting(date = new Date()) {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return 'Good Morning';
  if (hour >= 12 && hour < 18) return 'Good Afternoon';
  return 'Good Evening';
}

/** Single customer landing: KPIs + payment standing + purchases/payments/activity (no Home twin). */
export function CustomerDashboardPage() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [account, setAccount] = useState(null);
  const [invoices, setInvoices] = useState([]);
  const [payments, setPayments] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    async function load() {
      const [dash, meRes, invoiceRes, paymentRes] = await Promise.all([
        fetchCustomerPortalDashboard(),
        fetchCustomerPortalMe(),
        fetchCustomerPortalInvoices(),
        fetchCustomerPortalPayments(),
      ]);
      if (!active) return;
      if (dash.success) setData(dash.data);
      if (meRes.success) setAccount(meRes.data);
      setInvoices(invoiceRes.success ? (invoiceRes.data || []) : []);
      setPayments(
        (paymentRes.success ? paymentRes.data || [] : []).filter((payment) => payment.status !== 'Cancelled')
      );
      setLoading(false);
    }
    load();
    return () => { active = false; };
  }, []);

  const purchases = useMemo(
    () => invoices.filter((invoice) => invoice.workflow_status === 'Confirmed').slice(0, 4),
    [invoices]
  );
  const deadlineInfo = useMemo(() => paymentDeadlineCopy(account || data), [account, data]);
  const deadline = useMemo(() => customerDeadlineDate(account || data), [account, data]);
  const monthlyAmount = Number(account?.monthly_amount || data?.monthly_amount || 0);
  const paymentTerms = useMemo(
    () => resolvePaymentTerms(account || data, invoices),
    [account, data, invoices]
  );
  const activity = useMemo(
    () => buildAccountActivity({ payments, invoices }),
    [payments, invoices]
  );
  const paymentsPagination = usePagination(payments, 5);

  if (loading) return <LoadingState message="Loading your dashboard…" />;
  if (!data && !account) {
    return <EmptyState title="Dashboard unavailable" description="Could not load your account summary." />;
  }

  const summary = data || {};
  const customerName = account
    ? `${account.first_name || ''} ${account.last_name || ''}`.trim() || 'Customer'
    : 'Customer';
  const accountNumber = account?.customer_code || '—';
  const outstanding = Number(summary.outstanding_balance ?? account?.outstanding_balance ?? 0);
  const totalPurchases = Number(summary.total_purchases ?? 0);
  const totalPayments = Number(summary.total_payments ?? 0);
  const activeInvoices = summary.active_unpaid_invoices || 0;
  const standing = paymentStanding(account || data);
  const overdueDays = daysOverdue({
    ...(account || data || {}),
    daysOverdue: account?.days_overdue ?? data?.days_overdue,
    has_overdue_invoice: account?.has_overdue_invoice ?? data?.has_overdue_invoice,
  });
  const recordedOverdue = account?.recorded_overdue_reason || data?.recorded_overdue_reason || null;

  return (
    <div className="page customer-page">
      <div className="customer-home-main customer-dash">
        <section className="customer-dash-banner">
          <div className="customer-dash-welcome">
            <div className="customer-dash-welcome__identity">
              <div>
                <p className="customer-dash-welcome__eyebrow">{timeGreeting()}</p>
                <h2 className="customer-dash-welcome__name">{customerName}</h2>
                <p className="customer-dash-welcome__account">Account No. {accountNumber}</p>
              </div>
            </div>
          </div>

          <div className="cp-stats" aria-label="Account summary">
            <button className="cp-stat cp-stat--blue" type="button" onClick={() => navigate('/customer/balances')}>
              <span className="cp-stat-icon"><NavIcon name="peso" /></span>
              <span>Outstanding Balance</span>
              <strong>{formatCurrency(outstanding)}</strong>
            </button>
            <button className="cp-stat cp-stat--mint" type="button" onClick={() => navigate('/customer/purchases')}>
              <span className="cp-stat-icon"><NavIcon name="package" /></span>
              <span>Total Purchases</span>
              <strong>{formatCurrency(totalPurchases)}</strong>
            </button>
            <button className="cp-stat cp-stat--green" type="button" onClick={() => navigate('/customer/payment-history')}>
              <span className="cp-stat-icon"><NavIcon name="credit-card" /></span>
              <span>Total Payments</span>
              <strong>{formatCurrency(totalPayments)}</strong>
            </button>
            <button className="cp-stat cp-stat--lilac" type="button" onClick={() => navigate('/customer/purchases')}>
              <span className="cp-stat-icon"><NavIcon name="reports" /></span>
              <span>Active Invoices</span>
              <strong>{activeInvoices}</strong>
            </button>
          </div>
        </section>

        <section className="customer-dash-priority">
          <article className="customer-dash-card customer-dash-priority-card">
            <div className="customer-dash-icon customer-dash-icon--brand" aria-hidden="true">
              <NavIcon name="check-circle" />
            </div>
            <div className="customer-dash-priority-card__center">
              <span className={`customer-dash-pill customer-dash-pill--${standing === 'Overdue' ? 'overdue' : (standing === 'Has Balance' ? 'due-soon' : 'on-track')}`}>
                {standing}
              </span>
              <p className="customer-dash-hint">
                {standing === 'Overdue'
                  ? `${overdueDays} day${overdueDays === 1 ? '' : 's'} past due`
                  : standing === 'Has Balance'
                    ? 'Open balance, still within due dates'
                    : 'No outstanding balance'}
              </p>
            </div>
            <p className="customer-dash-kicker">Payment Standing</p>
          </article>

          <article className="customer-dash-card customer-dash-priority-card">
            <div className="customer-dash-icon customer-dash-icon--brand" aria-hidden="true">
              <NavIcon name="calendar" />
            </div>
            <div className="customer-dash-priority-card__center">
              <p className="customer-dash-value">
                {deadline ? formatDisplayDate(deadline) : '—'}
              </p>
              <span className={`customer-dash-pill customer-dash-pill--${deadlineInfo.severity || 'ok'}`}>
                <NavIcon name="clock" />
                {deadlineInfo.remainingLabel}
              </span>
            </div>
            <p className="customer-dash-kicker">Payment Deadline</p>
          </article>

          <article className="customer-dash-card customer-dash-priority-card">
            <div className="customer-dash-icon customer-dash-icon--brand" aria-hidden="true">
              <NavIcon name={deadlineInfo.severity === 'overdue' ? 'alert-triangle' : 'check-circle'} />
            </div>
            <div className="customer-dash-priority-card__center">
              <span className={`customer-dash-pill customer-dash-pill--${deadlineInfo.severity || 'ok'}`}>
                {deadlineInfo.badge}
              </span>
              <p className="customer-dash-hint">{deadlineInfo.detail}</p>
            </div>
            <p className="customer-dash-kicker">Payment Status</p>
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
                <p className="customer-dash-hint">Spot Cash</p>
              ) : paymentTerms === 'Monthly' ? (
                <p className="customer-dash-hint">Monthly terms</p>
              ) : null}
            </div>
            <p className="customer-dash-kicker">Monthly Payment</p>
          </article>
        </section>

        {standing === 'Overdue' ? (
          <section className="panel content-panel">
            <div className="list-section-header">
              <h3>Overdue reason</h3>
            </div>
            <DetailRowsTable rows={[
              {
                label: 'Recorded reason',
                value: (
                  <OverdueReasonValue
                    source={{ recorded_overdue_reason: recordedOverdue }}
                  />
                ),
              },
            ]} />
            <div className="flex flex-wrap gap-2 mt-3">
              <button className="button secondary" type="button" onClick={() => navigate('/customer/balances')}>
                View overdue accounts
              </button>
            </div>
          </section>
        ) : null}

        <section className="cp-card">
          <header>
            <h3><NavIcon name="package" /> Recent Purchases</h3>
            <button type="button" onClick={() => navigate('/customer/purchases')}>View All</button>
          </header>
          {purchases.length === 0 ? (
            <EmptyState title="No purchases yet" description="Confirmed invoices will appear here." />
          ) : (
            <div className="corvex-table-wrapper">
              <table className="corvex-table cp-table">
                <thead>
                  <tr>
                    <th>Invoice #</th>
                    <th>Date</th>
                    <th>Products</th>
                    <th>Terms</th>
                    <th>Total Amount</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {purchases.map((invoice) => (
                    <tr
                      key={invoice.sales_invoices_id}
                      onClick={() => navigate(`/customer/purchases/${invoice.sales_invoices_id}`)}
                    >
                      <td>{invoice.invoice_number}</td>
                      <td>{formatDisplayDate(invoice.invoices_date)}</td>
                      <td><PurchasePreview invoice={invoice} /></td>
                      <td>{termsLabel(invoice)}</td>
                      <td>{formatCurrency(invoice.total_amount)}</td>
                      <td><span className={paymentPill(invoice.payment_status)}>{invoice.payment_status}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="customer-dash-bottom">
          <article className="customer-dash-card customer-dash-payments">
            <div className="customer-dash-section-header">
              <div className="customer-dash-section-header__title">
                <NavIcon name="philippine-peso" />
                <h3>Recent Payments</h3>
              </div>
              <button
                type="button"
                className="customer-dash-view-all"
                onClick={() => navigate('/customer/payment-history')}
              >
                View All <NavIcon name="chevronRight" />
              </button>
            </div>
            {payments.length ? (
              <>
                <div className="corvex-table-wrapper">
                  <table className="corvex-table customer-dash-table">
                    <thead>
                      <tr>
                        <th>Receipt No.</th>
                        <th>Payment Date</th>
                        <th>Amount</th>
                        <th>Method</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paymentsPagination.paginatedData.map((payment) => (
                        <tr key={payment.collectionpayment_id}>
                          <td>
                            <button
                              type="button"
                              className="customer-dash-linkish"
                              onClick={() => {
                                if (payment.receipts_id) navigate(`/customer/receipts/${payment.receipts_id}`);
                                else navigate('/customer/payment-history');
                              }}
                            >
                              {payment.receipt_number || `PAY-${payment.collectionpayment_id}`}
                            </button>
                          </td>
                          <td>{formatDisplayDate(payment.payment_date)}</td>
                          <td>{formatCurrency(Number(payment.amount))}</td>
                          <td>
                            <span className="customer-dash-method">
                              <NavIcon name={/gcash|transfer|bank|card/i.test(String(payment.payment_method || '')) ? 'credit-card' : 'philippine-peso'} />
                              {payment.payment_method || '—'}
                            </span>
                          </td>
                          <td>
                            <StatusBadge status={payment.ledger_status || payment.status || 'Paid'} />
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
                title="No payments yet"
                description="Your payment history will appear here after collections are recorded."
              />
            )}
          </article>

          <article className="customer-dash-card customer-dash-activity">
            <div className="customer-dash-section-header">
              <div className="customer-dash-section-header__title">
                <NavIcon name="clock" />
                <h3>Account Activity</h3>
              </div>
              <button
                type="button"
                className="customer-dash-view-all"
                onClick={() => navigate('/customer/sales-history')}
              >
                View All <NavIcon name="chevronRight" />
              </button>
            </div>
            {activity.length ? (
              <ol className="customer-dash-timeline">
                {activity.map((event) => (
                  <li key={event.key} className={`customer-dash-timeline__item customer-dash-timeline__item--${event.type}`}>
                    <span className="customer-dash-timeline__dot" aria-hidden="true" />
                    <div className="customer-dash-timeline__body">
                      <div className="customer-dash-timeline__copy">
                        <strong>{event.title}</strong>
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
                title="No activity yet"
                description="Payments and invoices will show up here as they are recorded."
              />
            )}
          </article>
        </section>
      </div>
    </div>
  );
}

export function CustomerPurchasesPage({ showToast }) {
  const navigate = useNavigate();
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    async function load() {
      const res = await fetchCustomerPortalInvoices();
      if (!active) return;
      if (res.success) setInvoices((res.data || []).filter((invoice) => invoice.workflow_status !== 'Pending Review'));
      setLoading(false);
    }
    load();
    return () => { active = false; };
  }, []);
  const pagination = usePagination(invoices);
  const exportHistory = () => {
    const ok = downloadPdf(invoiceRows(invoices), {
      filename: 'purchase-history.pdf',
      title: 'Purchase History',
    });
    showToast?.(ok ? 'Purchase history exported as PDF.' : 'Nothing to export.', ok ? 'success' : 'error');
  };
  if (loading) return <LoadingState message="Loading purchases…" />;
  return (
    <div className="page customer-page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header">
          <h3>Purchase History</h3>
          <button className="button secondary" type="button" onClick={exportHistory}>Download PDF</button>
        </div>
        {invoices.length === 0 ? <EmptyState title="No purchases yet" description="Confirmed invoices will appear here." /> : (
          <>
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Invoice Number</th>
                    <th>Purchase Date</th>
                    <th>Products Purchased</th>
                    <th>Total Amount</th>
                    <th>Terms</th>
                    <th>Sales Agent</th>
                    <th>Payment Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {pagination.paginatedData.map((invoice) => (
                    <tr key={invoice.sales_invoices_id}>
                      <td>{invoice.invoice_number}</td>
                      <td>{formatDisplayDate(invoice.invoices_date)}</td>
                      <td><PurchasePreview invoice={invoice} /></td>
                      <td>{formatCurrency(invoice.total_amount)}</td>
                      <td>{termsLabel(invoice)}</td>
                      <td className="cp-clip" title={invoice.sales_agent_name || ''}>{invoice.sales_agent_name || '—'}</td>
                      <td><StatusBadge status={invoice.payment_status} /></td>
                      <td className="table-actions">
                        <button className="icon-action-button" type="button" title="View invoice details" onClick={() => navigate(`/customer/purchases/${invoice.sales_invoices_id}`)}>
                          <NavIcon name="view" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination {...pagination} />
          </>
        )}
      </section>
    </div>
  );
}

export function CustomerPurchaseDetailPage({ invoiceId, showToast }) {
  const navigate = useNavigate();
  const [invoice, setInvoice] = useState(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    async function load() {
      const res = await fetchCustomerPortalInvoice(invoiceId);
      if (!active) return;
      if (res.success) setInvoice(res.data);
      setLoading(false);
    }
    load();
    return () => { active = false; };
  }, [invoiceId]);
  if (loading) return <LoadingState message="Loading invoice…" />;
  if (!invoice) return <EmptyState title="Invoice not found" actionLabel="Back to purchases" onAction={() => navigate('/customer/purchases')} />;
  const exportInvoice = () => {
    const rows = (invoice.items || []).map((item) => ({
      product: item.product_name,
      quantity: item.quantity,
      unit_price: item.unit_price,
      line_total: item.line_total,
    }));
    const ok = downloadPdf(rows.length ? rows : [{ invoice: invoice.invoice_number, total: invoice.total_amount }], {
      filename: `${invoice.invoice_number}.pdf`,
      title: `Invoice ${invoice.invoice_number}`,
      subtitle: `${formatDisplayDate(invoice.invoices_date)} · ${payTypeLabel(invoice)} · ${invoice.payment_status}`,
    });
    showToast?.(ok ? 'Invoice exported as PDF.' : 'Nothing to export.', ok ? 'success' : 'error');
  };
  return (
    <div className="page customer-page">
      <section className="panel content-panel">
        <div className="list-section-header">
          <h3>Invoice {invoice.invoice_number}</h3>
          <button className="button secondary" type="button" onClick={exportInvoice}>Download PDF</button>
        </div>
        <DetailRowsTable rows={[
          { label: 'Purchase Date', value: formatDisplayDate(invoice.invoices_date) },
          { label: 'Sales Agent', value: invoice.sales_agent_name || '—' },
          { label: 'Pay Type', value: payTypeLabel(invoice) },
          { label: 'Payment Method', value: invoice.payment_method || '—' },
          ...(isInstallment(invoice) ? [
            { label: 'Down Payment', value: formatCurrency(invoice.down_payment || 0) },
            { label: 'Months', value: invoice.term_months ?? '—' },
            { label: 'Monthly Amount', value: formatCurrency(invoice.monthly_amount || 0) },
            { label: 'First Due Date', value: formatDisplayDate(invoice.first_due_date) },
            { label: 'Next Due Date', value: formatDisplayDate(invoice.next_due_date) },
          ] : [
            { label: 'Due Date', value: formatDisplayDate(invoice.due_date) },
          ]),
          { label: 'Original Amount', value: formatCurrency(invoice.total_amount) },
          { label: 'Amount Paid', value: formatCurrency(invoice.amount_paid) },
          { label: 'Remaining Balance', value: formatCurrency(invoice.remaining_balance) },
          { label: 'Payment Status', value: <StatusBadge status={invoice.payment_status} /> },
          ...(invoice.payment_status === 'Overdue' ? [
            {
              label: 'Overdue reason',
              value: (
                <OverdueReasonValue
                  reason={invoice.overdue_reason || invoice.status_reason}
                  detail={invoice.overdue_remarks}
                />
              ),
            },
          ] : []),
        ]} />
      </section>
      <section className="panel content-panel">
        <div className="list-section-header"><h3>Products Purchased</h3></div>
        {(invoice.items || []).length === 0 ? <EmptyState title="No product lines" /> : (
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead><tr><th>Product</th><th>Quantity</th><th>Unit Price</th><th>Line Total</th></tr></thead>
              <tbody>
                {invoice.items.map((item) => (
                  <tr key={item.item_id}>
                    <td>
                      <div className="cp-product-cell">
                        <PurchasePhoto name={item.product_name} imageUrl={item.image_url} large />
                        <span>{item.product_name}</span>
                      </div>
                    </td>
                    <td>{item.quantity}</td>
                    <td>{formatCurrency(item.unit_price)}</td>
                    <td>{formatCurrency(item.line_total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export function CustomerBalancesPage() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    async function load() {
      const res = await fetchCustomerPortalBalances();
      if (!active) return;
      if (res.success) setData(res.data);
      setLoading(false);
    }
    load();
    return () => { active = false; };
  }, []);
  if (loading) return <LoadingState message="Loading outstanding balances…" />;
  if (!data) return <EmptyState title="Balances unavailable" description="Could not load your open invoices." />;
  const open = (invoice) => navigate(`/customer/purchases/${invoice}`);
  const overdueRows = data.overdue || [];
  const longestOverdue = overdueRows.reduce((max, row) => Math.max(max, Number(row.days_overdue) || 0), 0);
  return (
    <div className="page customer-page">
      <StatsGrid stats={[
        { label: 'Total Outstanding Balance', value: formatCurrency(data.outstanding_balance) },
        { label: 'Total Overdue Balance', value: formatCurrency(data.overdue_total || 0) },
        { label: 'Overdue Payments', value: String(data.overdue_count ?? overdueRows.length) },
        { label: 'Longest Overdue', value: longestOverdue > 0 ? `${longestOverdue} day${longestOverdue === 1 ? '' : 's'}` : 'None' },
      ]} />

      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header">
          <div>
            <h3>Overdue Account Monitoring</h3>
            <p className="list-section-subtitle">
              Open invoices past their payment deadline, with remaining balances and recorded overdue reasons.
            </p>
          </div>
        </div>
        {!overdueRows.length ? (
          <EmptyState
            title="No overdue accounts"
            description="You have no invoices past their payment deadline right now."
          />
        ) : (
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Outstanding</th>
                  <th>Overdue Amount</th>
                  <th>Payment Deadline</th>
                  <th>Duration</th>
                  <th>Reason / Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {overdueRows.map((invoice) => (
                  <tr key={`monitor-${invoice.sales_invoices_id}`}>
                    <td>
                      <strong>{invoice.invoice_number}</strong>
                      <div className="muted">{termsLabel(invoice)}</div>
                    </td>
                    <td>{formatCurrency(invoice.total_amount)}</td>
                    <td>{formatCurrency(invoice.overdue_amount ?? invoice.remaining_balance)}</td>
                    <td>{formatDisplayDate(invoice.payment_deadline || invoice.next_due_date || invoice.due_date)}</td>
                    <td>{invoice.days_overdue > 0 ? `${invoice.days_overdue} day${invoice.days_overdue === 1 ? '' : 's'}` : '—'}</td>
                    <td>
                      <span className={paymentPill(invoice.payment_status)}>{invoice.payment_status}</span>
                      <div className="muted" style={{ marginTop: 4 }}>
                        {invoice.overdue_reason || invoice.status_reason || 'No recorded explanation'}
                        {invoice.overdue_remarks ? ` · ${invoice.overdue_remarks}` : ''}
                      </div>
                    </td>
                    <td className="table-actions">
                      <button className="button secondary" type="button" onClick={() => open(invoice.sales_invoices_id)}>
                        Details
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <BalanceTable title="Unpaid Invoices" rows={data.unpaid || []} onOpen={open} />
      <BalanceTable title="Partially Paid Invoices" rows={data.partial || []} onOpen={open} />
      <BalanceTable title="Overdue Invoices" rows={overdueRows} onOpen={open} showOverdueDetails />
    </div>
  );
}

