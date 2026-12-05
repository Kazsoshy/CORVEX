import { paymentStanding as sharedPaymentStanding } from './customerStanding.js';
import {
  formatCustomerDisplayId,
  formatCustomerFullName,
  formatContactPersonName,
  formatSecondaryContactName,
} from './customerDisplay.js';

export function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

export function hasValidCoords(customer) {
  const lat = Number(customer?.latitude);
  const lng = Number(customer?.longitude);
  return Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);
}

export function customerOutstanding(customer) {
  return money(
    customer?.activity?.outstanding_balance
    ?? customer?.outstandingBalance
    ?? customer?.outstanding_balance
    ?? 0
  );
}

export function customerCreditLimit(customer) {
  return money(
    customer?.creditInfo?.credit_limit
    ?? customer?.credit_limit
    ?? customer?.creditLimit
    ?? customer?.approved_credit_limit
    ?? 0
  );
}

export function customerAvailableCredit(customer) {
  if (customer?.available_credit != null) {
    return Math.max(0, money(customer.available_credit));
  }
  const limit = customerCreditLimit(customer);
  if (limit <= 0) return null;
  return Math.max(0, limit - customerOutstanding(customer));
}

export function customerPaymentStanding(customer) {
  if (customer?.paymentStanding) return customer.paymentStanding;
  return sharedPaymentStanding(customer);
}

export function customerDaysOverdue(customer) {
  const explicit = Number(customer?.daysOverdue);
  if (Number.isFinite(explicit) && explicit >= 0) {
    if (customerPaymentStanding(customer) !== 'Overdue') return explicit > 0 ? explicit : 0;
    return explicit;
  }
  if (customerPaymentStanding(customer) !== 'Overdue') return 0;
  const due = customer?.earliestDueDate || customer?.earliest_due_date;
  if (!due) return 0;
  const manilaToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
  const diff = Math.floor(
    (new Date(`${manilaToday}T12:00:00`) - new Date(`${String(due).slice(0, 10)}T12:00:00`)) / 86400000
  );
  return Math.max(0, diff);
}

/** Overdue tone for badges and headers. */
export function overdueTone(days) {
  const n = Number(days) || 0;
  if (n <= 0) return { label: 'On time', color: 'var(--text-muted, #64748b)', severity: 'ok' };
  if (n >= 30) return { label: `${n} days overdue`, color: 'var(--palette-danger, #b91c1c)', severity: 'high' };
  return { label: `${n} days overdue`, color: 'var(--palette-warning, #b45309)', severity: 'mid' };
}

export function customerDisplayName(customer) {
  const formatted = formatCustomerFullName(customer);
  if (formatted && formatted !== '—') return formatted;
  return customer?.customerName || 'Customer';
}

export function customerCode(customer) {
  return formatCustomerDisplayId(customer);
}

export function customerPrimaryContact(customer) {
  return formatContactPersonName(customer);
}

export function customerSecondaryContact(customer) {
  return formatSecondaryContactName(customer);
}

export function openInvoices(customer) {
  return (customer?.recentSales || []).filter((sale) => Number(sale.balance) > 0);
}

export function isTerritoryExceptionHold(customer) {
  if (String(customer?.status || '') !== 'Pending Identity Review') return false;
  const profile = customer?.registration_profile_json || {};
  return String(profile.hold_reason || '') === 'territory_exception'
    || Boolean(profile.territory_outside_review)
    || Boolean(customer?.territory_override_note);
}

export const CUSTOMER_DETAIL_ROLES = Object.freeze({
  collector: 'collector',
  sales: 'sales',
  branch_manager: 'branch_manager',
  operating_manager: 'operating_manager',
});
