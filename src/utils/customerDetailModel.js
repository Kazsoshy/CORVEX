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

/**
 * Calendar payment deadline for the account: earliest unpaid invoice due_date
 * (past or upcoming). Prefer this over payment_due_day (day-of-month only).
 */
export function customerDeadlineDate(customer) {
  return customer?.earliestDueDate
    || customer?.earliest_due_date
    || customer?.dueDate
    || customer?.due_date
    || null;
}

export function customerDaysOverdue(customer) {
  // Never show overdue days when standing is Current / Has Balance (e.g. early settlement
  // cleared cash but a stale daysOverdue field was still on the payload).
  if (customerPaymentStanding(customer) !== 'Overdue') return 0;
  const explicit = Number(customer?.daysOverdue);
  if (Number.isFinite(explicit) && explicit >= 0) {
    return explicit;
  }
  const due = customerDeadlineDate(customer);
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

/**
 * Payment progress for an invoice row (collector / BM / sales Money panel).
 * Honors early-settlement write-downs on final_obligation / discount fields.
 * @returns {{ label: string, paid: number, obligation: number, balance: number, percent: number, paidInstallments: number|null, termInstallments: number|null, earlySettled: boolean }}
 */
export function invoicePaymentProgress(sale) {
  const originalObligation = money(
    sale?.original_total_amount
    ?? sale?.total_amount
    ?? sale?.final_obligation
    ?? 0
  );
  const obligation = money(
    sale?.final_obligation
    ?? sale?.original_total_amount
    ?? sale?.total_amount
    ?? 0
  );
  const balance = money(sale?.balance ?? 0);
  const paid = Math.max(0, money(obligation - balance));
  const earlySettled = Boolean(sale?.early_settled)
    || (
      money(sale?.discount_amount) > 0.009
      && obligation + 0.009 < originalObligation
      && ['installment', 'monthly'].includes(String(sale?.pay_type || '').toLowerCase())
    );

  const percent = obligation > 0
    ? Math.min(100, Math.round((paid / obligation) * 100))
    : (balance <= 0.009 ? 100 : 0);

  let label = 'In progress';
  if (balance <= 0.009) {
    label = earlySettled ? 'Paid (early discount)' : 'Paid';
  } else if (paid <= 0.009) {
    label = 'Not started';
  }

  const schedule = Array.isArray(sale?.installment_schedule) ? sale.installment_schedule : [];
  let paidInstallments = null;
  let termInstallments = null;
  const monthly = money(sale?.monthly_amount);

  if (schedule.length) {
    termInstallments = schedule.length;
    paidInstallments = schedule.filter((row) => {
      const scheduled = money(row.scheduled_amount ?? row.amount);
      const rowPaid = money(row.paid_amount);
      const status = String(row.status || '').toLowerCase();
      if (status === 'paid') return true;
      return scheduled > 0 && rowPaid + 0.009 >= scheduled;
    }).length;
  } else if (sale?.term_months != null && Number(sale.term_months) > 0) {
    termInstallments = Number(sale.term_months);
  }

  // Schedule rows are often not updated on collection — derive count from cash when needed.
  if (termInstallments != null) {
    if (balance <= 0.009) {
      paidInstallments = termInstallments;
    } else if ((paidInstallments == null || paidInstallments === 0) && paid > 0.009 && monthly > 0) {
      paidInstallments = Math.min(
        termInstallments,
        Math.max(1, Math.floor((paid + 0.009) / monthly))
      );
    } else if (paidInstallments == null) {
      paidInstallments = 0;
    }
  }

  return {
    label,
    paid,
    obligation,
    balance,
    percent: balance <= 0.009 ? 100 : percent,
    paidInstallments,
    termInstallments,
    earlySettled,
  };
}

export function customerIsOverdue(customer) {
  if (customerPaymentStanding(customer) === 'Overdue') return true;
  if (customer?.hasOverdueInvoice || customer?.has_overdue_invoice) return true;
  return customerDaysOverdue(customer) > 0;
}

export function customerOverdueReasonText(customer) {
  const recorded = customer?.recorded_overdue_reason;
  return customer?.overdueReason
    || customer?.overdue_reason
    || recorded?.label
    || recorded?.remarks
    || 'No recorded explanation';
}

export function customerOverdueReasonDetail(customer) {
  const recorded = customer?.recorded_overdue_reason;
  return customer?.overdueReasonDetail
    || customer?.overdue_reason_detail
    || recorded?.remarks
    || null;
}

export function customerOverdueReasonRecordedAt(customer) {
  const recorded = customer?.recorded_overdue_reason;
  return customer?.overdueReasonRecordedAt
    || customer?.overdue_reason_recorded_at
    || recorded?.recorded_at
    || null;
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
  customer: 'customer',
});
