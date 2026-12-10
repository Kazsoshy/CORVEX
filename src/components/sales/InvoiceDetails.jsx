import { useState } from 'react';
import { StatusBadge } from '../StatusBadge';
import { formatCurrency, formatDisplayDate, formatPaymentTimestamp } from '../../utils/formatters.js';
import { ProofLightbox } from '../shared/ProofLightbox';

export const INVOICE_DETAIL_TABS = [
  { id: 'receipt', label: 'Receipt' },
  { id: 'payment', label: 'Payment' },
  { id: 'details', label: 'Details' },
];

export function InvoiceDetailTabs({
  activeTab,
  onTabChange,
  idPrefix = 'inv-tab',
}) {
  return (
    <div className="inv-details__tabs" role="tablist" aria-label="Invoice sections">
      {INVOICE_DETAIL_TABS.map((tab) => {
        const selected = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`${idPrefix}-${tab.id}`}
            aria-selected={selected}
            aria-controls={`inv-panel-${tab.id}`}
            tabIndex={selected ? 0 : -1}
            className={`inv-details__tab${selected ? ' is-active' : ''}`}
            onClick={() => onTabChange?.(tab.id)}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

function sameCalendarDay(a, b) {
  const left = formatDisplayDate(a);
  const right = formatDisplayDate(b);
  return Boolean(left && right && left !== '—' && left === right);
}

function payTypeLabel(invoice) {
  const payType = String(invoice?.pay_type || '').toLowerCase();
  if (payType === 'installment') return 'Installment';
  if (payType === 'full' || invoice?.payment_arrangement === 'spot_cash') return 'Spot Cash';
  return payType ? 'Pay in Full' : '—';
}

function isNonCashMethod(method) {
  const text = String(method || '').toLowerCase();
  if (!text || text === 'cash' || text === '—') return false;
  return text.includes('gcash') || text.includes('bank') || text.includes('transfer') || text.includes('check');
}

/**
 * Map API invoice + line items into the receipt view model.
 */
export function mapInvoiceDetails(invoice, items = []) {
  if (!invoice) return null;

  const lineItems = (items || []).map((item) => ({
    key: item.sales_invoices_items_id || `${item.product_name}-${item.sku}-${item.quantity}`,
    name: item.product_name || 'Item',
    sku: item.sku || '',
    qty: Number(item.quantity) || 0,
    unitPrice: Number(item.unit_price) || 0,
    lineTotal: Number(item.line_total) || 0,
  }));

  const itemsSubtotal = lineItems.reduce((sum, row) => sum + row.lineTotal, 0);
  const originalTotal = invoice.original_total_amount != null
    ? Number(invoice.original_total_amount)
    : null;
  const finalTotal = invoice.final_obligation != null
    ? Number(invoice.final_obligation)
    : Number(invoice.total_amount || 0);
  const discountRate = Number(invoice.discount_rate) || 0;
  const discountPercent = discountRate > 0 ? Math.round(discountRate * 100) : 0;
  const discountAmount = Number(invoice.discount_amount) || 0;
  const showDiscount = discountAmount > 0.009 || (originalTotal != null && Math.abs(originalTotal - finalTotal) > 0.009);
  const subtotal = originalTotal != null && showDiscount ? originalTotal : itemsSubtotal;
  const method = invoice.payment_method || '—';
  const customerName = invoice.customer_name
    || `${invoice.first_name || ''} ${invoice.last_name || ''}`.trim()
    || '—';
  const dueDate = invoice.due_date;
  const invoiceDate = invoice.invoices_date;
  const showDueDate = Boolean(dueDate) && !sameCalendarDay(dueDate, invoiceDate);

  return {
    number: invoice.invoice_number || '—',
    date: invoiceDate,
    dueDate: showDueDate ? dueDate : null,
    status: invoice.status || '—',
    branch: invoice.branch_name || '—',
    agent: invoice.sales_agent_name || '—',
    customer: customerName,
    notes: String(invoice.notes || '').trim(),
    items: lineItems,
    itemCount: lineItems.length,
    subtotal,
    total: finalTotal,
    discountLabel: showDiscount
      ? (discountPercent > 0 ? `Spot Cash Discount ${discountPercent}%` : 'Spot Cash Discount')
      : null,
    discountPercent: showDiscount ? discountPercent : 0,
    discountAmount: showDiscount ? discountAmount : 0,
    payment: {
      type: payTypeLabel(invoice),
      method,
      receiptNo: invoice.payment_receipt_number || null,
      paidOn: invoice.payment_date
        ? (formatPaymentTimestamp(invoice.payment_date, invoice.payment_time)
          || formatDisplayDate(invoice.payment_date))
        : null,
      amountPaid: invoice.payment_amount != null
        ? Number(invoice.payment_amount)
        : (String(invoice.pay_type || '').toLowerCase() !== 'installment' ? finalTotal : null),
      status: invoice.status || '—',
      reference: invoice.gcash_reference || null,
      proofUrl: invoice.payment_proof_image || null,
      showProof: isNonCashMethod(method) && Boolean(invoice.payment_proof_image || invoice.has_payment_proof),
      termMonths: invoice.term_months ?? null,
      monthlyAmount: invoice.monthly_amount != null ? Number(invoice.monthly_amount) : null,
    },
  };
}

function ReceiptHeader({ invoice }) {
  return (
    <header className="inv-receipt__head">
      <div className="inv-receipt__brand">CORVEX</div>
      <p className="inv-receipt__branch">{invoice.branch}</p>
      <p className="inv-receipt__number">{invoice.number}</p>
      <p className="inv-receipt__date">{formatDisplayDate(invoice.date)}</p>
      <div className="inv-receipt__status">
        <StatusBadge status={invoice.status} />
      </div>
    </header>
  );
}

function ReceiptFooter() {
  return (
    <footer className="inv-receipt__foot">
      <p>Thank you for your purchase</p>
    </footer>
  );
}

function ReceiptTab({ invoice }) {
  const paidMethod = invoice.payment.method && invoice.payment.method !== '—'
    ? invoice.payment.method
    : 'Cash';
  return (
    <article className="inv-receipt">
      <ReceiptHeader invoice={invoice} />
      <div className="inv-receipt__rule" aria-hidden="true" />
      <ul className="inv-receipt__items">
        {invoice.items.length ? invoice.items.map((item) => (
          <li key={item.key} className="inv-receipt__item">
            <div className="inv-receipt__item-top">
              <strong>{item.name}</strong>
              <span>{formatCurrency(item.lineTotal)}</span>
            </div>
            <p className="inv-receipt__item-meta">
              {item.qty} × {formatCurrency(item.unitPrice)}
              {item.sku ? ` · ${item.sku}` : ''}
            </p>
          </li>
        )) : (
          <li className="inv-receipt__item inv-receipt__item--empty">No line items</li>
        )}
      </ul>
      <div className="inv-receipt__rule" aria-hidden="true" />
      <dl className="inv-receipt__totals">
        <div className="inv-receipt__row">
          <dt>
            Subtotal
            {invoice.itemCount ? ` (${invoice.itemCount} item${invoice.itemCount === 1 ? '' : 's'})` : ''}
          </dt>
          <dd>{formatCurrency(invoice.subtotal)}</dd>
        </div>
        {invoice.discountLabel ? (
          <div className="inv-receipt__row">
            <dt>{invoice.discountLabel}</dt>
            <dd>−{formatCurrency(invoice.discountAmount)}</dd>
          </div>
        ) : null}
        <div className="inv-receipt__row inv-receipt__row--total">
          <dt>Total</dt>
          <dd>{formatCurrency(invoice.total)}</dd>
        </div>
        {invoice.payment.amountPaid != null ? (
          <div className="inv-receipt__row">
            <dt>{`Paid · ${paidMethod}`}</dt>
            <dd>{formatCurrency(invoice.payment.amountPaid)}</dd>
          </div>
        ) : null}
      </dl>
      <div className="inv-receipt__rule" aria-hidden="true" />
      <ReceiptFooter />
    </article>
  );
}

function PaymentTab({ invoice, onOpenProof }) {
  const payment = invoice.payment;
  return (
    <article className="inv-receipt">
      <ReceiptHeader invoice={invoice} />
      <div className="inv-receipt__rule" aria-hidden="true" />
      <dl className="inv-receipt__kv">
        <div className="inv-receipt__row">
          <dt>Payment type</dt>
          <dd>{payment.type}</dd>
        </div>
        <div className="inv-receipt__row">
          <dt>Method</dt>
          <dd>{payment.method}</dd>
        </div>
        {payment.receiptNo ? (
          <div className="inv-receipt__row">
            <dt>Receipt no.</dt>
            <dd>{payment.receiptNo}</dd>
          </div>
        ) : null}
        {payment.paidOn ? (
          <div className="inv-receipt__row">
            <dt>Paid on</dt>
            <dd>{payment.paidOn}</dd>
          </div>
        ) : null}
        {payment.reference ? (
          <div className="inv-receipt__row">
            <dt>Reference</dt>
            <dd>{payment.reference}</dd>
          </div>
        ) : null}
        {payment.termMonths != null ? (
          <div className="inv-receipt__row">
            <dt>Months</dt>
            <dd>{payment.termMonths}</dd>
          </div>
        ) : null}
        {payment.monthlyAmount != null ? (
          <div className="inv-receipt__row">
            <dt>Monthly amount</dt>
            <dd>{formatCurrency(payment.monthlyAmount)}</dd>
          </div>
        ) : null}
        {payment.amountPaid != null ? (
          <div className="inv-receipt__row inv-receipt__row--emphasis">
            <dt>Amount paid</dt>
            <dd>{formatCurrency(payment.amountPaid)}</dd>
          </div>
        ) : null}
        <div className="inv-receipt__row">
          <dt>Status</dt>
          <dd><StatusBadge status={payment.status} /></dd>
        </div>
        {payment.showProof ? (
          <div className="inv-receipt__row inv-receipt__row--stack">
            <dt>Proof of payment</dt>
            <dd>
              {payment.proofUrl ? (
                <button type="button" className="inv-receipt__proof-btn" onClick={onOpenProof}>
                  View proof
                </button>
              ) : (
                <span className="muted">No proof uploaded</span>
              )}
            </dd>
          </div>
        ) : null}
      </dl>
      <div className="inv-receipt__rule" aria-hidden="true" />
      <ReceiptFooter />
    </article>
  );
}

function DetailsTab({ invoice }) {
  return (
    <article className="inv-receipt">
      <ReceiptHeader invoice={invoice} />
      <div className="inv-receipt__rule" aria-hidden="true" />
      <dl className="inv-receipt__kv">
        <div className="inv-receipt__row">
          <dt>Customer</dt>
          <dd>{invoice.customer}</dd>
        </div>
        <div className="inv-receipt__row">
          <dt>Sales agent</dt>
          <dd>{invoice.agent}</dd>
        </div>
        <div className="inv-receipt__row">
          <dt>Invoice date</dt>
          <dd>{formatDisplayDate(invoice.date)}</dd>
        </div>
        {invoice.dueDate ? (
          <div className="inv-receipt__row">
            <dt>Due date</dt>
            <dd>{formatDisplayDate(invoice.dueDate)}</dd>
          </div>
        ) : null}
        <div className="inv-receipt__row inv-receipt__row--stack">
          <dt>Notes</dt>
          <dd>{invoice.notes || '—'}</dd>
        </div>
      </dl>
      <div className="inv-receipt__rule" aria-hidden="true" />
      <ReceiptFooter />
    </article>
  );
}

/**
 * Receipt-style, tabbed invoice view used by the modal and the full page.
 */
export function InvoiceDetails({
  invoice,
  activeTab: controlledTab,
  onTabChange,
  showTabs = true,
}) {
  const [internalTab, setInternalTab] = useState('receipt');
  const [proofOpen, setProofOpen] = useState(false);
  const activeTab = controlledTab || internalTab;
  const setTab = onTabChange || setInternalTab;

  if (!invoice) return null;

  return (
    <div className="inv-details">
      {showTabs ? (
        <InvoiceDetailTabs activeTab={activeTab} onTabChange={setTab} />
      ) : null}

      <div
        className="inv-details__panel"
        role="tabpanel"
        id={`inv-panel-${activeTab}`}
        aria-labelledby={`inv-tab-${activeTab}`}
      >
        {activeTab === 'receipt' ? <ReceiptTab invoice={invoice} /> : null}
        {activeTab === 'payment' ? (
          <PaymentTab invoice={invoice} onOpenProof={() => setProofOpen(true)} />
        ) : null}
        {activeTab === 'details' ? <DetailsTab invoice={invoice} /> : null}
      </div>

      <ProofLightbox
        open={proofOpen}
        src={invoice.payment?.proofUrl}
        title="Proof of payment"
        meta={[
          invoice.payment?.receiptNo,
          invoice.payment?.reference ? `Ref ${invoice.payment.reference}` : null,
        ].filter(Boolean).join(' · ') || null}
        onClose={() => setProofOpen(false)}
      />
    </div>
  );
}

export default InvoiceDetails;
