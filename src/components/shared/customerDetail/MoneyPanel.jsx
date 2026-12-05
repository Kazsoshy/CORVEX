import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { EmptyState } from '../EmptyState';
import { RowActionMenu } from '../RowActionMenu';
import { StatusBadge } from '../../StatusBadge';
import { formatCurrency, formatDisplayDate } from '../../../utils/formatters.js';
import {
  CUSTOMER_DETAIL_ROLES,
  customerAvailableCredit,
  customerCreditLimit,
  customerDaysOverdue,
  customerOutstanding,
  customerPaymentStanding,
  invoicePaymentProgress,
  overdueTone,
} from '../../../utils/customerDetailModel.js';
import { InvoiceTermsModal, isInstallmentSale } from './InvoiceTermsModal.jsx';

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
}) {
  const navigate = useNavigate();
  const [termsSale, setTermsSale] = useState(null);
  const outstanding = customerOutstanding(customer);
  const limit = customerCreditLimit(customer);
  const available = customerAvailableCredit(customer);
  const standing = customerPaymentStanding(customer);
  const days = customerDaysOverdue(customer);
  const tone = overdueTone(days);
  // Recent invoices (open + paid) so Progress can show Paid as well as In progress.
  const invoices = Array.isArray(customer?.recentSales) ? customer.recentSales : [];
  const openCount = invoices.filter((sale) => Number(sale.balance) > 0).length;
  const showFullCredit = role === CUSTOMER_DETAIL_ROLES.branch_manager
    || role === CUSTOMER_DETAIL_ROLES.operating_manager
    || role === CUSTOMER_DETAIL_ROLES.sales;
  const showInvoices = !hideInvoices
    && role !== CUSTOMER_DETAIL_ROLES.operating_manager;

  const summaryRows = [
    { label: 'Outstanding', value: <strong>{formatCurrency(outstanding)}</strong> },
    { label: 'Days overdue', value: <strong style={{ color: tone.color }}>{tone.label}</strong> },
    { label: 'Payment standing', value: standing },
    customer.earliestDueDate
      ? { label: 'Oldest due date', value: formatDisplayDate(customer.earliestDueDate) }
      : null,
  ];

  if (showFullCredit) {
    summaryRows.push(
      { label: 'Credit limit', value: limit > 0 ? formatCurrency(limit) : 'No credit line' },
      { label: 'Available credit', value: available == null ? '—' : formatCurrency(available) },
    );
    if (role !== CUSTOMER_DETAIL_ROLES.collector && customer.creditInfo) {
      summaryRows.push(
        {
          label: 'Monthly income',
          value: customer.creditInfo.monthly_income != null
            ? formatCurrency(Number(customer.creditInfo.monthly_income))
            : '—',
        },
        { label: 'Credit score', value: customer.creditInfo.credit_score || '—' },
        { label: 'Employment', value: customer.creditInfo.employment_status || '—' },
      );
      if (role === CUSTOMER_DETAIL_ROLES.branch_manager
        || role === CUSTOMER_DETAIL_ROLES.operating_manager) {
        summaryRows.push(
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
  } else if (limit > 0) {
    summaryRows.push(
      { label: 'Credit limit', value: formatCurrency(limit) },
      { label: 'Available credit', value: available == null ? '—' : formatCurrency(available) },
    );
  }

  return (
    <div className="customer-detail-stack">
      <section className="panel content-panel customer-detail-section">
        <h3 className="customer-detail-section__title">Balance &amp; credit</h3>
        <ProfileGrid rows={summaryRows} />
      </section>

      {creditExtra ? (
        <section className="panel content-panel customer-detail-section">
          {creditExtra}
        </section>
      ) : null}

      {showInvoices ? (
        <section className="panel content-panel customer-detail-section">
          <h3 className="customer-detail-section__title">
            Invoices ({invoices.length})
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
                    <th>Due</th>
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
