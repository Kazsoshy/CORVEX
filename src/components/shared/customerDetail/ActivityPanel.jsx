import { EmptyState } from '../EmptyState';
import { StatusBadge } from '../../StatusBadge';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime } from '../../../utils/formatters.js';
import { CUSTOMER_DETAIL_ROLES } from '../../../utils/customerDetailModel.js';
import { buildCollectionCaseTimeline } from '../../../utils/fieldActivityReports.js';

export function ActivityPanel({
  role,
  customer,
  hidePayments = false,
  supervisionLinks = null,
}) {
  const sales = customer?.recentSales || [];
  const payments = customer?.paymentHistory || [];
  const showPayments = !hidePayments;
  const isOm = role === CUSTOMER_DETAIL_ROLES.operating_manager;
  const isCollector = role === CUSTOMER_DETAIL_ROLES.collector;
  const activity = customer?.activity || {};
  const lastCollection = activity.last_collection_date
    || customer?.lastFieldVisitDate
    || null;
  const lastSalesVisit = activity.last_sales_visit || null;
  const caseTimeline = buildCollectionCaseTimeline(customer?.collectionCases || []);

  return (
    <div className="customer-detail-stack">
      {isOm ? (
        <section className="panel content-panel customer-detail-section">
          <h3 className="customer-detail-section__title">Activity summary</h3>
          <dl className="customer-detail-profile-grid">
            <div className="customer-detail-profile-grid__item">
              <dt>Last collection</dt>
              <dd>{lastCollection ? formatDisplayDate(lastCollection) : '—'}</dd>
            </div>
            <div className="customer-detail-profile-grid__item">
              <dt>Last sales visit</dt>
              <dd>{lastSalesVisit ? formatDisplayDate(lastSalesVisit) : '—'}</dd>
            </div>
            <div className="customer-detail-profile-grid__item">
              <dt>Purchase volume</dt>
              <dd>{formatCurrency(Number(activity.purchase_volume || 0))}</dd>
            </div>
          </dl>
        </section>
      ) : null}
      {isCollector ? (
        <section className="panel content-panel customer-detail-section">
          <h3 className="customer-detail-section__title">Field activity</h3>
          <dl className="customer-detail-profile-grid">
            <div className="customer-detail-profile-grid__item">
              <dt>Last collection</dt>
              <dd>{lastCollection ? formatDisplayDate(lastCollection) : '—'}</dd>
            </div>
            <div className="customer-detail-profile-grid__item">
              <dt>Last sales visit</dt>
              <dd>{lastSalesVisit ? formatDisplayDate(lastSalesVisit) : '—'}</dd>
            </div>
          </dl>
          <p className="muted" style={{ margin: '10px 0 0', fontSize: '0.82rem' }}>
            Visit outcomes and follow-ups for this stop are recorded under Visit Outcomes on Today&apos;s Route.
          </p>
        </section>
      ) : null}


      <section className="panel content-panel customer-detail-section">
        <h3 className="customer-detail-section__title">Collection case timeline</h3>
        {caseTimeline.length ? (
          <ol
            style={{
              listStyle: 'none',
              margin: 0,
              padding: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            {caseTimeline.map((entry) => (
              <li
                key={entry.key}
                style={{
                  borderLeft: '3px solid var(--border, #E2E8F0)',
                  paddingLeft: 12,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  <strong style={{ fontSize: '0.92rem' }}>{entry.title}</strong>
                  {entry.statusChip && entry.kind === 'visit' ? (
                    <StatusBadge status={entry.statusChip} />
                  ) : null}
                </div>
                <div className="muted" style={{ fontSize: '0.8rem', marginTop: 2 }}>
                  {entry.at ? formatDisplayDateTime(entry.at) : '—'}
                  {entry.collectorName ? ` · ${entry.collectorName}` : ''}
                  {entry.reportId != null ? ` · FAR-${String(entry.reportId).padStart(6, '0')}` : ''}
                </div>
                {entry.detail ? (
                  <p style={{ margin: '6px 0 0', whiteSpace: 'pre-wrap', fontSize: '0.88rem' }}>
                    {entry.detail.length > 220 ? `${entry.detail.slice(0, 217)}…` : entry.detail}
                  </p>
                ) : null}
              </li>
            ))}
          </ol>
        ) : (
          <EmptyState
            title="No collection cases yet"
            description="Refused, not available, and BM follow-up steps for this customer appear here."
          />
        )}
      </section>

      {showPayments ? (
        <section className="panel content-panel customer-detail-section">
          <h3 className="customer-detail-section__title">
            {isCollector ? 'Collection history' : 'Recent collections'}
          </h3>
          {payments.length ? (
            <div className="corvex-table-wrapper" style={{ marginBottom: 0 }}>
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Amount</th>
                    <th>Method</th>
                    {isCollector ? <th>Receipt</th> : null}
                    <th>Collector</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.slice(0, 12).map((pay, index) => {
                    const dateVal = pay.payment_date || pay.date;
                    const method = pay.payment_method || pay.method || '—';
                    const collector = pay.collector_name || pay.collector || '—';
                    const receipt = pay.receipt_number || pay.receipt || '—';
                    return (
                      <tr key={pay.receipt || pay.receipt_number || pay.collectionpayment_id || `${dateVal}-${index}`}>
                        <td>{dateVal ? formatDisplayDate(dateVal) : '—'}</td>
                        <td style={{ fontWeight: 600 }}>{formatCurrency(Number(pay.amount) || 0)}</td>
                        <td>{method}</td>
                        {isCollector ? (
                          <td className="customer-detail-mono">{receipt}</td>
                        ) : null}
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

      <section className="panel content-panel customer-detail-section">
        <h3 className="customer-detail-section__title">
          {isCollector ? 'Sales history' : 'Recent sales'}
        </h3>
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

      {supervisionLinks ? (
        <section className="panel content-panel customer-detail-section">
          {supervisionLinks}
        </section>
      ) : null}
    </div>
  );
}
