import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { EmptyState } from '../EmptyState';
import { RowActionMenu } from '../RowActionMenu';
import { StatusBadge } from '../../StatusBadge';
import { formatCurrency, formatDisplayDate } from '../../../utils/formatters.js';
import { normalizePaymentDueDay } from '../../../utils/calculateSale.js';
import { formatEveryNthOfMonth } from '../../../utils/creditReview.js';
import {
  CUSTOMER_DETAIL_ROLES,
  customerAvailableCredit,
  customerCreditLimit,
  customerDaysOverdue,
  customerDeadlineDate,
  customerIsOverdue,
  customerOutstanding,
  customerPaymentStanding,
  invoicePaymentProgress,
  money,
  overdueTone,
} from '../../../utils/customerDetailModel.js';
import { InvoiceTermsModal, isInstallmentSale } from './InvoiceTermsModal.jsx';
import { OverdueReasonValue } from './OverdueReasonValue.jsx';
import { CreditProfileSummary, useCustomerCreditProfile } from './CreditProfileSummary.jsx';

function ProfileGrid({ rows }) {
  const visible = (rows || []).filter((row) => row && row.value != null && row.value !== '');
  if (!visible.length) return null;
  return (
    <dl className="customer-detail-profile-grid">
      {visible.map((row) => (
        <div key={row.key || row.label} className="customer-detail-profile-grid__item">
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function invoiceActionItems(sale, { role, navigate, onViewTerms }) {
  const installment = isInstallmentSale(sale);
  const items = [
    {
      key: 'terms',
      label: installment ? 'View schedule & settlement' : 'View products',
      onSelect: () => onViewTerms(sale),
    },
  ];

  if (role === CUSTOMER_DETAIL_ROLES.sales && sale.invoice_number) {
    items.push({
      key: 'open',
      label: 'Open invoice',
      onSelect: () => navigate(`/sales/invoices/${encodeURIComponent(sale.invoice_number)}`),
    });
  }

  return items;
}

export function MoneyPanel({
  role,
  customer,
  creditExtra = null,
  hideInvoices = false,
  onBlacklistChange = null,
  blacklistBusy = false,
}) {
  const navigate = useNavigate();
  const [termsSale, setTermsSale] = useState(null);
  const [blacklistReason, setBlacklistReason] = useState('');
  const outstanding = customerOutstanding(customer);
  const limit = customerCreditLimit(customer);
  const available = customerAvailableCredit(customer);
  const standing = customerPaymentStanding(customer);
  const days = customerDaysOverdue(customer);
  const tone = overdueTone(days);
  const isBlacklisted = Boolean(
    customer?.creditInfo?.is_blacklisted
    ?? customer?.is_blacklisted
  );
  // Recent invoices (open + paid) so Progress can show Paid as well as In progress.
  const invoices = Array.isArray(customer?.recentSales) ? customer.recentSales : [];
  const openCount = invoices.filter((sale) => Number(sale.balance) > 0).length;
  const showFullCredit = role === CUSTOMER_DETAIL_ROLES.branch_manager
    || role === CUSTOMER_DETAIL_ROLES.operating_manager;
  const canManageBlacklist = showFullCredit && typeof onBlacklistChange === 'function';
  const creditProfile = useCustomerCreditProfile(
    showFullCredit ? (customer?.customer_id || customer?.customerId || null) : null
  );
  const isSales = role === CUSTOMER_DETAIL_ROLES.sales;
  const showInvoices = !hideInvoices
    && role !== CUSTOMER_DETAIL_ROLES.operating_manager;

  const deadline = customerDeadlineDate(customer);
  const isCollector = role === CUSTOMER_DETAIL_ROLES.collector;
  const invoicePaidTotal = money(
    invoices.reduce((sum, sale) => sum + invoicePaymentProgress(sale).paid, 0)
  );
  const openInvoicesBalance = money(
    invoices
      .filter((sale) => Number(sale.balance) > 0)
      .reduce((sum, sale) => sum + (Number(sale.balance) || 0), 0)
  );

  const balanceRows = [
    !isSales
      ? { label: 'Outstanding balance', value: <strong>{formatCurrency(outstanding)}</strong> }
      : null,
    isCollector && invoices.length
      ? { label: 'Total amount paid', value: formatCurrency(invoicePaidTotal) }
      : null,
    isCollector && invoices.length
      ? {
        label: 'Remaining balance',
        value: formatCurrency(openInvoicesBalance > 0 ? openInvoicesBalance : outstanding),
      }
      : null,
    { label: 'Payment standing', value: <StatusBadge status={standing} /> },
  ].filter(Boolean);

  const dueDay = normalizePaymentDueDay(
    customer?.creditInfo?.payment_due_day
    ?? customer?.payment_due_day
    ?? customer?.credit_info?.payment_due_day
  );

  const paymentRows = [
    deadline
      ? { label: 'Deadline date', value: <strong>{formatDisplayDate(deadline)}</strong> }
      : dueDay != null
        ? { label: 'Deadline date', value: <strong>{formatEveryNthOfMonth(dueDay)}</strong> }
        : { label: 'Deadline date', value: '—' },
    {
      label: 'Overdue status',
      value: <strong style={{ color: tone.color }}>{tone.label}</strong>,
    },
    customerIsOverdue(customer)
      ? {
        label: 'Overdue reason',
        value: <OverdueReasonValue source={customer} showStaffNote />,
      }
      : null,
  ].filter(Boolean);

  if (showFullCredit) {
    balanceRows.push(
      { label: 'Credit limit', value: limit > 0 ? formatCurrency(limit) : 'No credit line' },
      { label: 'Available credit', value: available == null ? '—' : formatCurrency(available) },
      {
        label: 'Blacklist',
        value: isBlacklisted
          ? <StatusBadge status="Blacklisted" />
          : <span className="muted">Not blacklisted</span>,
      },
    );
    if (isBlacklisted && customer?.creditInfo?.blacklist_reason) {
      balanceRows.push({
        label: 'Blacklist reason',
        value: customer.creditInfo.blacklist_reason,
      });
    }
    if (customer.creditInfo) {
      balanceRows.push(
        {
          label: 'Monthly income',
          value: customer.creditInfo.monthly_income != null
            ? formatCurrency(Number(customer.creditInfo.monthly_income))
            : '—',
        },
        { label: 'Credit score', value: customer.creditInfo.credit_score || '—' },
        { label: 'Employment', value: customer.creditInfo.employment_status || '—' },
        { label: 'Approved by', value: customer.creditInfo.approved_by_name || '—' },
        {
          label: 'Approved date',
          value: customer.creditInfo.approved_date
            ? formatDisplayDate(customer.creditInfo.approved_date)
            : '—',
        },
      );
    }
  }

  return (
    <div className="customer-detail-stack">
      <section className="panel content-panel customer-detail-section">
        <h3 className="customer-detail-section__title">
          {isCollector ? 'Account information' : 'Balance & credit'}
        </h3>
        <ProfileGrid rows={balanceRows} />
        {isSales && isBlacklisted ? (
          <p className="muted" style={{ margin: '12px 0 0', fontSize: '0.85rem' }}>
            This account is blacklisted. New installment arrangements stay blocked until a Branch Manager clears the flag. Spot Cash may still be allowed.
          </p>
        ) : null}
        {canManageBlacklist ? (
          <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>
              Blacklisted accounts cannot start new installment arrangements until a manager clears the flag.
            </p>
            {isBlacklisted ? (
              <button
                type="button"
                className="button secondary"
                style={{ minHeight: 44, alignSelf: 'flex-start' }}
                disabled={blacklistBusy}
                onClick={() => onBlacklistChange({ blacklisted: false })}
              >
                Clear blacklist
              </button>
            ) : (
              <>
                <label className="muted" style={{ fontSize: '0.8rem' }} htmlFor="bm-blacklist-reason">
                  Reason for blacklist
                </label>
                <input
                  id="bm-blacklist-reason"
                  className="input"
                  value={blacklistReason}
                  onChange={(e) => setBlacklistReason(e.target.value)}
                  placeholder="e.g. repeated delinquency / dispute"
                  disabled={blacklistBusy}
                />
                <button
                  type="button"
                  className="button danger"
                  style={{ minHeight: 44, alignSelf: 'flex-start' }}
                  disabled={blacklistBusy || !blacklistReason.trim()}
                  onClick={() => {
                    onBlacklistChange({ blacklisted: true, reason: blacklistReason.trim() });
                    setBlacklistReason('');
                  }}
                >
                  Blacklist account
                </button>
              </>
            )}
          </div>
        ) : null}
      </section>

      <section className="panel content-panel customer-detail-section">
        <h3 className="customer-detail-section__title">Payment information</h3>
        <p className="muted customer-detail-section__hint">
          Deadline is the earliest unpaid invoice due date for this account.
        </p>
        <ProfileGrid rows={paymentRows} />
      </section>

      {showFullCredit ? (
        <section className="panel content-panel customer-detail-section">
          <h3 className="customer-detail-section__title">Credit profile</h3>
          <CreditProfileSummary {...creditProfile} showFollowUps />
        </section>
      ) : null}

      {creditExtra ? (
        <section className="panel content-panel customer-detail-section">
          {creditExtra}
        </section>
      ) : null}

      {showInvoices ? (
        <section className="panel content-panel customer-detail-section">
          <h3 className="customer-detail-section__title">
            {isCollector ? 'Payment schedule' : 'Invoices'}
            {' '}
            ({invoices.length})
            {invoices.length ? (
              <span className="muted" style={{ fontWeight: 500, fontSize: '0.85rem', marginLeft: 8 }}>
                {openCount} open
              </span>
            ) : null}
          </h3>
          {invoices.length ? (
            <div className="corvex-table-wrapper" style={{ marginBottom: 0 }}>
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Invoice</th>
                    <th>Payment</th>
                    <th>Progress</th>
                    <th>Balance</th>
                    <th>Deadline</th>
                    <th className="table-actions" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {invoices.slice(0, 12).map((sale) => {
                    const installment = isInstallmentSale(sale);
                    const progress = invoicePaymentProgress(sale);
                    const progressDetail = installment
                      && progress.termInstallments != null
                      && progress.paidInstallments != null
                      ? `${progress.paidInstallments} of ${progress.termInstallments} payments`
                      : `${formatCurrency(progress.paid)} of ${formatCurrency(progress.obligation)}`;
                    return (
                      <tr key={sale.sales_invoices_id || sale.invoice_number}>
                        <td>
                          <strong>{sale.invoice_number || '—'}</strong>
                          <div className="muted" style={{ fontSize: '0.75rem' }}>
                            {sale.invoices_date ? formatDisplayDate(sale.invoices_date) : '—'}
                          </div>
                        </td>
                        <td>
                          {installment ? 'Installment' : 'Spot Cash'}
                          {installment && sale.monthly_amount != null ? (
                            <div className="muted" style={{ fontSize: '0.75rem' }}>
                              {formatCurrency(Number(sale.monthly_amount))}/mo
                              {sale.term_months != null ? ` · ${sale.term_months} mo` : ''}
                            </div>
                          ) : null}
                        </td>
                        <td>
                          <StatusBadge status={progress.label} />
                          <div className="muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
                            {progressDetail}
                            {progress.obligation > 0 ? ` · ${progress.percent}%` : ''}
                          </div>
                        </td>
                        <td style={{ fontWeight: 600 }}>{formatCurrency(Number(sale.balance) || 0)}</td>
                        <td>{sale.due_date ? formatDisplayDate(sale.due_date) : '—'}</td>
                        <td className="table-actions" onClick={(event) => event.stopPropagation()}>
                          <RowActionMenu
                            label={`Actions for invoice ${sale.invoice_number || sale.sales_invoices_id || ''}`}
                            items={invoiceActionItems(sale, {
                              role,
                              navigate,
                              onViewTerms: setTermsSale,
                            })}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState title="No invoices" description="This customer has no recent invoices on file." />
          )}
        </section>
      ) : null}

      <InvoiceTermsModal
        open={Boolean(termsSale)}
        sale={termsSale}
        onClose={() => setTermsSale(null)}
      />
    </div>
  );
}
