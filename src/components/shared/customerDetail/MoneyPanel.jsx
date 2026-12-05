import { EmptyState } from '../EmptyState';
import { formatCurrency, formatDisplayDate } from '../../../utils/formatters.js';
import {
  CUSTOMER_DETAIL_ROLES,
  customerAvailableCredit,
  customerCreditLimit,
  customerDaysOverdue,
  customerOutstanding,
  customerPaymentStanding,
  openInvoices,
  overdueTone,
} from '../../../utils/customerDetailModel.js';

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

export function MoneyPanel({
  role,
  customer,
  creditExtra = null,
  hideInvoices = false,
}) {
  const outstanding = customerOutstanding(customer);
  const limit = customerCreditLimit(customer);
  const available = customerAvailableCredit(customer);
  const standing = customerPaymentStanding(customer);
  const days = customerDaysOverdue(customer);
  const tone = overdueTone(days);
  const invoices = openInvoices(customer);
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
            Open invoices ({invoices.length})
          </h3>
          {invoices.length ? (
            <div className="corvex-table-wrapper" style={{ marginBottom: 0 }}>
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Invoice</th>
                    <th>Payment</th>
                    <th>Balance</th>
                    <th>Due</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.slice(0, 12).map((sale) => {
                    const payType = String(sale.pay_type || '').toLowerCase();
                    const isInstallment = payType === 'installment' || payType === 'monthly';
                    return (
                      <tr key={sale.sales_invoices_id || sale.invoice_number}>
                        <td>
                          <strong>{sale.invoice_number || '—'}</strong>
                          <div className="muted" style={{ fontSize: '0.75rem' }}>
                            {sale.invoices_date ? formatDisplayDate(sale.invoices_date) : '—'}
                          </div>
                        </td>
                        <td>
                          {isInstallment ? 'Installment' : 'Spot Cash'}
                          {isInstallment && sale.monthly_amount != null ? (
                            <div className="muted" style={{ fontSize: '0.75rem' }}>
                              {formatCurrency(Number(sale.monthly_amount))}/mo
                            </div>
                          ) : null}
                        </td>
                        <td style={{ fontWeight: 600 }}>{formatCurrency(Number(sale.balance) || 0)}</td>
                        <td>{sale.due_date ? formatDisplayDate(sale.due_date) : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState title="No open invoices" description="This customer has no unpaid invoices on file." />
          )}
        </section>
      ) : null}
    </div>
  );
}
