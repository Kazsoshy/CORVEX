import { useEffect, useId, useMemo } from 'react';
import { formatCurrency, formatDisplayDate } from '../../../utils/formatters.js';
import { buildLocalSalesPricing } from '../../../utils/calculateSale.js';
import { EmptyState } from '../EmptyState';

function isInstallmentSale(sale) {
  const payType = String(sale?.pay_type || '').toLowerCase();
  return payType === 'installment' || payType === 'monthly';
}

function normalizeSchedule(sale, localPricing) {
  const stored = Array.isArray(sale?.installment_schedule) ? sale.installment_schedule : [];
  if (stored.length) {
    return stored.map((row) => {
      const scheduled = Number(row.scheduled_amount ?? row.amount) || 0;
      const paid = Number(row.paid_amount) || 0;
      const rawStatus = String(row.status || '').trim();
      let status = rawStatus || 'Scheduled';
      if (!rawStatus || rawStatus.toLowerCase() === 'open') {
        if (paid <= 0) status = 'Scheduled';
        else if (paid + 0.009 >= scheduled) status = 'Paid';
        else status = 'Partial';
      }
      return {
        installmentNumber: row.installment_number ?? row.installmentNumber,
        dueDate: row.due_date || row.dueDate || null,
        amount: scheduled,
        paid,
        remaining: Math.max(0, Number(row.remaining_amount ?? (scheduled - paid))),
        status,
      };
    });
  }

  return (localPricing?.schedule || []).map((row) => ({
    installmentNumber: row.installmentNumber,
    dueDate: row.dueDate,
    amount: row.amount,
    paid: 0,
    remaining: Number(row.amount) || 0,
    status: 'Scheduled',
  }));
}

function normalizeItems(sale) {
  const items = Array.isArray(sale?.items) ? sale.items : [];
  return items.map((item, index) => ({
    key: item.product_id || item.product_name || index,
    name: item.product_name || item.name || 'Product',
    quantity: Number(item.quantity) || 0,
    unitPrice: Number(item.unit_price ?? item.unitPrice) || 0,
    lineTotal: Number(item.line_total ?? item.lineTotal)
      || ((Number(item.unit_price) || 0) * (Number(item.quantity) || 0)),
  }));
}

/**
 * Open-invoice detail: products, payment schedule, and early settlement
 * (same tables shown during Log a Sale).
 */
export function InvoiceTermsModal({ open, sale, onClose }) {
  const titleId = useId();

  useEffect(() => {
    if (!open) return undefined;
    function onKey(event) {
      if (event.key === 'Escape') onClose?.();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const installment = isInstallmentSale(sale);
  const localPricing = useMemo(() => {
    if (!sale || !installment) return null;
    const total = Number(
      sale.final_obligation ?? sale.original_total_amount ?? sale.total_amount
    ) || 0;
    return buildLocalSalesPricing({
      total,
      arrangement: 'installment',
      invoiceDate: sale.invoices_date,
      firstDueDate: sale.first_due_date || sale.due_date,
    });
  }, [sale, installment]);

  const schedule = useMemo(
    () => (sale && installment ? normalizeSchedule(sale, localPricing) : []),
    [sale, installment, localPricing]
  );
  const settlementOptions = localPricing?.settlementOptions || [];
  const products = useMemo(() => (sale ? normalizeItems(sale) : []), [sale]);

  if (!open || !sale) return null;

  return (
    <div
      className="modal-overlay modal-overlay--elevated"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={onClose}
    >
      <div
        className="modal-content"
        style={{ maxWidth: 640, width: 'min(640px, 96vw)', maxHeight: '90vh', overflow: 'auto' }}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          className="modal-header"
          style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start' }}
        >
          <div>
            <h3 id={titleId} style={{ margin: 0 }}>
              {sale.invoice_number || 'Invoice'}
            </h3>
            <p className="muted" style={{ margin: '6px 0 0', fontSize: '0.85rem' }}>
              {installment
                ? 'Products, payment schedule, and early settlement terms from this sale. Settlements are recorded by your collector.'
                : 'Products on this invoice.'}
            </p>
          </div>
          <button
            type="button"
            className="button ghost"
            aria-label="Close"
            onClick={onClose}
            style={{
              width: 36,
              height: 36,
              minWidth: 36,
              padding: 0,
              fontSize: '1.25rem',
              lineHeight: 1,
              color: 'var(--text-secondary)',
            }}
          >
            ×
          </button>
        </div>

        <h4 className="subsection-title" style={{ marginTop: 4, marginBottom: 8 }}>Products</h4>
        {products.length ? (
          <div className="corvex-table-wrapper" style={{ marginBottom: 16 }}>
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Unit price</th>
                  <th>Qty</th>
                  <th>Line total</th>
                </tr>
              </thead>
              <tbody>
                {products.map((row) => (
                  <tr key={row.key}>
                    <td><strong>{row.name}</strong></td>
                    <td>{formatCurrency(row.unitPrice)}</td>
                    <td>{row.quantity}</td>
                    <td>{formatCurrency(row.lineTotal)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState compact icon="sales" title="No product lines on file for this invoice." />
        )}

        {installment ? (
          <>
            <h4 className="subsection-title" style={{ marginTop: 8, marginBottom: 8 }}>
              Payment schedule
            </h4>
            {schedule.length ? (
              <div className="corvex-table-wrapper" style={{ marginBottom: 16 }}>
                <table className="corvex-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Due Date</th>
                      <th>Amount</th>
                      <th>Paid</th>
                      <th>Remaining</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {schedule.map((row) => (
                      <tr key={row.installmentNumber}>
                        <td>{row.installmentNumber}</td>
                        <td>{row.dueDate ? formatDisplayDate(row.dueDate) : '—'}</td>
                        <td>{formatCurrency(row.amount)}</td>
                        <td>{formatCurrency(row.paid || 0)}</td>
                        <td>{formatCurrency(row.remaining ?? row.amount)}</td>
                        <td>{row.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="muted" style={{ marginTop: 0 }}>
                No installment schedule is stored for this invoice yet.
              </p>
            )}

            <h4 className="subsection-title" style={{ marginTop: 8, marginBottom: 8 }}>
              Early settlement savings
            </h4>
            <p className="muted" style={{ marginTop: 0, marginBottom: 8, fontSize: '0.85rem' }}>
              Potential future savings only. Discounts are earned after full qualifying settlement.
            </p>
            {settlementOptions.length ? (
              <div className="corvex-table-wrapper">
                <table className="corvex-table">
                  <thead>
                    <tr>
                      <th>Timing</th>
                      <th>Discount</th>
                      <th>Savings</th>
                      <th>Total after</th>
                    </tr>
                  </thead>
                  <tbody>
                    {settlementOptions.map((option) => (
                      <tr key={`${option.ratePercent}-${option.timing}`}>
                        <td>{option.timing}</td>
                        <td>{option.ratePercent}%</td>
                        <td>{formatCurrency(option.discountAmount)}</td>
                        <td>{formatCurrency(option.discountedObligation)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="muted" style={{ marginTop: 0 }}>
                Early settlement options are unavailable for this invoice.
              </p>
            )}
          </>
        ) : null}

        <div className="modal-actions">
          <button className="button secondary" type="button" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

export { isInstallmentSale };
