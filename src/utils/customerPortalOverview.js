import { formatCurrency, formatDisplayDate } from './formatters.js';
import {
  customerDeadlineDate,
  customerDaysOverdue,
  overdueTone,
} from './customerDetailModel.js';
import { paymentStanding } from './customerStanding.js';

/** Account-level payment deadline copy for the customer portal overview. */
export function paymentDeadlineCopy(account) {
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
  const daysOverdue = Math.max(
    customerDaysOverdue(account),
    Number(account?.days_overdue) || 0,
  );
  const daysUntil = account?.days_until_due;
  const status = account?.payment_status || paymentStanding(account);
  if (daysOverdue > 0 || status === 'Overdue') {
    const overdueDays = daysOverdue > 0 ? daysOverdue : Math.abs(Number(daysUntil) || 0);
    return {
      status,
      badge: 'Overdue',
      remainingLabel: overdueDays > 0
        ? `${overdueDays} day${overdueDays === 1 ? '' : 's'} overdue`
        : 'Overdue',
      detail: 'Please settle your payment as soon as possible to avoid further delinquency.',
      tone: overdueTone(overdueDays),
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

/** Merge recent payments and invoices into a short account activity feed. */
export function buildAccountActivity({ payments = [], invoices = [] }) {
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

export function resolvePaymentTerms(account, invoices = []) {
  const monthlyAmount = Number(account?.monthly_amount || 0);
  const installment = monthlyAmount > 0 || invoices.some((inv) => {
    const payType = String(inv.pay_type || '').toLowerCase();
    const arrangement = String(inv.payment_arrangement || '').toLowerCase();
    return payType === 'installment' || payType === 'monthly' || arrangement === 'installment';
  });
  if (installment) return 'Monthly';
  if (invoices.length) return 'Spot Cash';
  return '—';
}
