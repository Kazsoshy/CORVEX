import { EmptyState } from '../EmptyState';
import { formatCurrency, formatDisplayDate } from '../../../utils/formatters.js';
import { CUSTOMER_DETAIL_ROLES } from '../../../utils/customerDetailModel.js';

export function ActivityPanel({
  role,
  customer,
  hidePayments = false,
  supervisionLinks = null,
}) {
  const sales = customer?.recentSales || [];
  const payments = customer?.paymentHistory || [];
  const showPayments = !hidePayments
    && role !== CUSTOMER_DETAIL_ROLES.operating_manager;
  const lightOm = role === CUSTOMER_DETAIL_ROLES.operating_manager;

  if (lightOm) {
    const activity = customer?.activity || {};
    return (
      <section className="panel content-panel customer-detail-section">
        <h3 className="customer-detail-section__title">Activity</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          Last collection {activity.last_collection_date ? formatDisplayDate(activity.last_collection_date) : '—'}
          {' · '}
          Last sales visit {activity.last_sales_visit ? formatDisplayDate(activity.last_sales_visit) : '—'}
        </p>
        <p className="muted" style={{ fontSize: '0.85rem', marginBottom: 0 }}>
          Purchase volume {formatCurrency(Number(activity.purchase_volume || 0))}
        </p>
      </section>
    );
  }

  return (
    <div className="customer-detail-stack">
      <section className="panel content-panel customer-detail-section">
        <h3 className="customer-detail-section__title">Recent sales</h3>
        {sales.length ? (
          <div className="corvex-table-wrapper" style={{ marginBottom: 0 }}>
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Invoice</th>
                  <th>Amount</th>
                  <th>Balance</th>
                </tr>
              </thead>
              <tbody>
                {sales.slice(0, 10).map((sale) => (
                  <tr key={sale.sales_invoices_id || sale.invoice_number}>
                    <td>{sale.invoices_date ? formatDisplayDate(sale.invoices_date) : '—'}</td>
                    <td>{sale.invoice_number || '—'}</td>
                    <td>{formatCurrency(Number(sale.total_amount || sale.final_obligation || 0))}</td>
                    <td>{formatCurrency(Number(sale.balance) || 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState title="No sales yet" description="No recent sales invoices for this customer." />
        )}
      </section>

      {showPayments ? (
        <section className="panel content-panel customer-detail-section">
          <h3 className="customer-detail-section__title">Recent collections</h3>
          {payments.length ? (
            <div className="corvex-table-wrapper" style={{ marginBottom: 0 }}>
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Amount</th>
                    <th>Method</th>
                    <th>Collector</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.slice(0, 10).map((pay, index) => {
                    const dateVal = pay.payment_date || pay.date;
                    const method = pay.payment_method || pay.method || '—';
                    const collector = pay.collector_name || pay.collector || '—';
                    return (
                      <tr key={pay.receipt || pay.receipt_number || pay.collectionpayment_id || `${dateVal}-${index}`}>
                        <td>{dateVal ? formatDisplayDate(dateVal) : '—'}</td>
                        <td style={{ fontWeight: 600 }}>{formatCurrency(Number(pay.amount) || 0)}</td>
                        <td>{method}</td>
                        <td>{collector}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState title="No collections yet" description="No payment history on file." />
          )}
        </section>
      ) : null}

      {supervisionLinks ? (
        <section className="panel content-panel customer-detail-section">
          {supervisionLinks}
        </section>
      ) : null}
    </div>
  );
}
