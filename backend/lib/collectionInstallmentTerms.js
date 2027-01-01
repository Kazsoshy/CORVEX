/**
 * Collection Log installment terms + early-settlement (Phase 2 apply-capable).
 * Rates/windows come only from salesPricingPolicy helpers — no frontend duplication.
 *
 * Eligibility (industry-aligned for BH ladder wording "Within 1 month"):
 * Manila calendar date asOf is on/before sale_date + 1 calendar month.
 * settle_amount = cash the customer pays; savings_amount is written off on POST
 * when early_settlement=true.
 */

import {
  addCalendarMonths,
  determineInstallmentTerm,
  earlySettlementOptions,
} from './salesPricingPolicy.js';

function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function isoDate(value) {
  if (!value) return null;
  const text = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

/** Amount due this period = min(monthly installment, outstanding). */
export function amountDueThisPeriod(monthlyAmount, outstanding) {
  const monthly = money(monthlyAmount);
  const due = money(outstanding);
  if (monthly <= 0 || due <= 0) return 0;
  return Math.min(monthly, due);
}

/**
 * First-month early settlement info from policy ladder.
 * Caps displayed savings to what remaining balance could still realize.
 */
export function buildEarlySettlementInfo({
  originalTotal,
  termMonths,
  saleDate,
  invoiceBalance,
  asOfDate,
} = {}) {
  const original = money(originalTotal);
  const balance = money(invoiceBalance);
  const asOf = isoDate(asOfDate);
  const sale = isoDate(saleDate);
  const term = Number(termMonths) || determineInstallmentTerm(original);

  const empty = {
    eligible: false,
    window_label: null,
    rate: null,
    rate_percent: null,
    savings_amount: 0,
    settle_amount: 0,
    discounted_obligation: null,
    clears_invoice_balance: 0,
    window_ends_on: null,
    can_apply: false,
  };

  if (!term || original <= 0 || balance <= 0 || !sale || !asOf) return empty;

  const options = earlySettlementOptions(term);
  const firstMonth = options.find((row) => String(row.timing).toLowerCase() === 'within 1 month')
    || options[0];
  if (!firstMonth) return empty;

  const windowEndsOn = addCalendarMonths(sale, 1);
  if (!windowEndsOn || asOf > windowEndsOn) return empty;

  const rate = Number(firstMonth.rate) || 0;
  if (rate <= 0) return empty;

  const policySavings = money(Math.round(original * 100 * rate) / 100);
  const discountedObligation = money(original - policySavings);
  const alreadyPaid = money(Math.max(0, original - balance));
  // Already paid through the discounted obligation — no remaining early-settle teaser.
  if (alreadyPaid >= discountedObligation) return empty;
  const amountIfSettleEarly = money(Math.max(0, discountedObligation - alreadyPaid));
  const realisticSavings = money(Math.max(0, balance - amountIfSettleEarly));

  if (realisticSavings <= 0 || amountIfSettleEarly <= 0) return empty;

  return {
    eligible: true,
    window_label: firstMonth.timing || 'Within 1 month',
    rate,
    rate_percent: firstMonth.ratePercent ?? rate * 100,
    savings_amount: realisticSavings,
    settle_amount: amountIfSettleEarly,
    discounted_obligation: discountedObligation,
    clears_invoice_balance: balance,
    window_ends_on: windowEndsOn,
    can_apply: true,
  };
}

/** Oldest unpaid installment invoice wins for Collection Log display. */
export function selectPrimaryOpenInstallment(invoices = []) {
  const rows = (Array.isArray(invoices) ? invoices : [])
    .filter((row) => {
      const payType = String(row.pay_type || '').trim().toLowerCase();
      const balance = money(row.invoice_balance ?? row.balance ?? row.outstanding);
      return (payType === 'installment' || payType === 'monthly') && balance > 0;
    })
    .slice()
    .sort((a, b) => {
      const aDue = isoDate(a.first_due_date) || isoDate(a.due_date) || '9999-12-31';
      const bDue = isoDate(b.first_due_date) || isoDate(b.due_date) || '9999-12-31';
      if (aDue !== bDue) return aDue.localeCompare(bDue);
      const aSale = isoDate(a.sale_date || a.invoices_date) || '9999-12-31';
      const bSale = isoDate(b.sale_date || b.invoices_date) || '9999-12-31';
      if (aSale !== bSale) return aSale.localeCompare(bSale);
      return Number(a.sales_invoices_id || 0) - Number(b.sales_invoices_id || 0);
    });
  return rows[0] || null;
}

/**
 * Build Collection Log terms payload for one customer.
 * Non-installment → is_installment false (UI keeps collect-outstanding model).
 */
export function buildCollectionTermsPayload({
  invoices = [],
  customerOutstanding = 0,
  asOfDate,
} = {}) {
  const outstanding = money(customerOutstanding);
  const primary = selectPrimaryOpenInstallment(invoices);

  const spotPickup = (invoices || []).find((row) => (
    String(row.pay_type || '').toLowerCase() === 'full'
    && String(row.spot_cash_settlement || '') === 'awaiting_pickup'
  )) || null;

  if (!primary) {
    const spotDue = spotPickup
      ? money(spotPickup.invoice_balance ?? spotPickup.total_amount ?? outstanding)
      : null;
    return {
      is_installment: false,
      pay_type: 'full',
      is_spot_cash_pickup: Boolean(spotPickup),
      spot_cash_missed_kind: spotPickup?.spot_cash_missed_kind || null,
      delay_fault: spotPickup?.delay_fault || null,
      monthly_amount: null,
      amount_due_this_period: spotDue > 0
        ? Math.min(spotDue, outstanding > 0 ? outstanding : spotDue)
        : (outstanding > 0 ? outstanding : 0),
      original_total: spotPickup
        ? money(spotPickup.original_total_amount ?? spotPickup.total_amount)
        : null,
      term_months: null,
      sale_date: spotPickup?.invoices_date || null,
      first_due_date: null,
      invoice_balance: spotDue,
      sales_invoices_id: spotPickup?.sales_invoices_id ?? null,
      outstanding,
      early_settlement: {
        eligible: false,
        window_label: null,
        rate: null,
        rate_percent: null,
        savings_amount: 0,
        settle_amount: 0,
        discounted_obligation: null,
        clears_invoice_balance: 0,
        window_ends_on: null,
        can_apply: false,
      },
    };
  }

  const originalTotal = money(
    primary.original_total_amount ?? primary.original_total ?? primary.final_obligation ?? primary.total_amount
  );
  const monthlyAmount = money(primary.monthly_amount);
  const invoiceBalance = money(primary.invoice_balance ?? primary.balance);
  const termMonths = Number(primary.term_months) || determineInstallmentTerm(originalTotal);
  const saleDate = isoDate(primary.sale_date || primary.invoices_date);
  const firstDueDate = isoDate(primary.first_due_date) || isoDate(primary.due_date);
  const periodDue = amountDueThisPeriod(monthlyAmount, outstanding);

  return {
    is_installment: true,
    pay_type: 'installment',
    is_spot_cash_pickup: false,
    monthly_amount: monthlyAmount > 0 ? monthlyAmount : null,
    amount_due_this_period: periodDue,
    original_total: originalTotal > 0 ? originalTotal : null,
    term_months: termMonths || null,
    sale_date: saleDate,
    first_due_date: firstDueDate,
    invoice_balance: invoiceBalance,
    sales_invoices_id: primary.sales_invoices_id != null ? Number(primary.sales_invoices_id) : null,
    outstanding,
    early_settlement: buildEarlySettlementInfo({
      originalTotal,
      termMonths,
      saleDate,
      invoiceBalance: invoiceBalance > 0 ? invoiceBalance : outstanding,
      asOfDate,
    }),
  };
}

/** Pure GCash field checks for Collection Log (proof is recommended, not required). */
export function validateCollectorGCashFields({ reference, settingsConfigured = true } = {}) {
  const errors = {};
  if (!settingsConfigured) {
    errors.paymentMethod = 'Branch GCash QR is not configured.';
  }
  const ref = String(reference || '').trim();
  if (!ref || ref.length < 6) {
    errors.gcashReference = 'Enter a valid GCash reference number (at least 6 characters).';
  }
  return {
    ok: Object.keys(errors).length === 0,
    errors,
  };
}

export async function loadOpenInvoicesForCollectionTerms(pool, customerId) {
  const result = await pool.query(
    `SELECT si.sales_invoices_id,
            si.pay_type,
            si.spot_cash_settlement,
            si.spot_cash_missed_kind,
            si.delay_fault,
            si.monthly_amount,
            si.term_months,
            si.invoices_date::text AS invoices_date,
            si.first_due_date::text AS first_due_date,
            si.due_date::text AS due_date,
            si.original_total_amount,
            si.final_obligation,
            si.total_amount,
            GREATEST(0, COALESCE(si.final_obligation, si.total_amount, 0) - COALESCE(ip.paid, 0))::float AS invoice_balance
     FROM sales_invoices si
     LEFT JOIN (
       SELECT sales_id, COALESCE(SUM(payment_amount), 0) AS paid
       FROM credit_history
       WHERE sales_id IS NOT NULL
       GROUP BY sales_id
     ) ip ON ip.sales_id = si.sales_invoices_id
     WHERE si.customer_id = $1
       AND si.status IN ('Pending Review', 'Confirmed')
       AND COALESCE(ip.paid, 0) < COALESCE(si.final_obligation, si.total_amount, 0)
     ORDER BY COALESCE(si.first_due_date, si.due_date, si.invoices_date) ASC NULLS LAST,
              si.sales_invoices_id ASC`,
    [customerId]
  );
  return result.rows;
}

function isInstallmentInvoiceRow(inv) {
  const payType = String(inv?.pay_type || '').toLowerCase();
  const arrangement = String(inv?.payment_arrangement || '').toLowerCase();
  return payType === 'installment' || payType === 'monthly' || arrangement === 'installment';
}

function resolveInvoiceTotalFromItems(items) {
  if (!Array.isArray(items) || !items.length) return 0;
  return money(
    items.reduce((sum, item) => {
      const lineTotal = Number(item?.line_total);
      if (Number.isFinite(lineTotal) && lineTotal > 0) return sum + lineTotal;
      const qty = Number(item?.quantity || 0);
      const price = Number(item?.unit_price || 0);
      return sum + (Number.isFinite(qty * price) ? qty * price : 0);
    }, 0)
  );
}

/**
 * Derive a customer's total monthly payment across all open installment invoices.
 * Uses the recorded sales transaction (payment schedule, recorded monthly_amount,
 * or line items / final_obligation minus down_payment divided by term_months).
 * Spot Cash / non-installment invoices contribute 0.
 */
export function calculateCustomerMonthlyPayment(invoices = []) {
  let totalMonthly = 0;
  let openInstallmentInvoices = 0;

  for (const inv of invoices || []) {
    if (!isInstallmentInvoiceRow(inv)) continue;
    const balance = money(inv.balance ?? inv.invoice_balance ?? inv.final_obligation ?? inv.total_amount ?? 0);
    if (balance <= 0.009) continue;

    openInstallmentInvoices += 1;

    const schedule = Array.isArray(inv.installment_schedule) ? inv.installment_schedule : [];
    const nextUnpaid = schedule.find((row) => {
      const scheduled = money(row?.scheduled_amount ?? row?.amount ?? 0);
      const paid = money(row?.paid_amount ?? 0);
      const status = String(row?.status || '').toLowerCase();
      return status !== 'paid' && scheduled > paid + 0.009;
    });

    if (nextUnpaid) {
      const scheduled = money(nextUnpaid.scheduled_amount ?? nextUnpaid.amount ?? 0);
      if (scheduled > 0) {
        totalMonthly += scheduled;
        continue;
      }
    }

    const recordedMonthly = money(inv.monthly_amount);
    if (recordedMonthly > 0) {
      totalMonthly += recordedMonthly;
      continue;
    }

    const itemsTotal = resolveInvoiceTotalFromItems(inv.items);
    const grossTotal = money(inv.final_obligation ?? inv.total_amount ?? inv.original_total_amount ?? itemsTotal);
    const downPayment = money(inv.down_payment);
    const financed = Math.max(0, money(grossTotal - downPayment));
    const termMonths = Number(inv.term_months) || determineInstallmentTerm(grossTotal) || 0;
    if (financed > 0 && termMonths > 0) {
      totalMonthly += money(financed / termMonths);
    }
  }

  return {
    monthlyAmount: money(totalMonthly),
    openInstallmentInvoices,
  };
}


/**
 * Rebuild a missing installment schedule from the terms stored on the invoice.
 * The earliest unpaid installment is aligned with the invoice's current due_date.
 */
export function buildScheduleFromInvoiceTerms({
  obligation,
  termMonths,
  firstDueDate,
  dueDate,
  paid = 0,
} = {}) {
  const totalCents = Math.round(money(obligation) * 100);
  const term = Number(termMonths) || 0;
  const start = isoDate(firstDueDate) || isoDate(dueDate);
  if (totalCents <= 0 || term <= 0 || !start) return [];

  const baseCents = Math.floor(totalCents / term);
  let paidLeft = Math.max(0, Math.round(money(paid) * 100));
  const rows = Array.from({ length: term }, (_, index) => {
    const cents = index === term - 1 ? totalCents - baseCents * (term - 1) : baseCents;
    const applied = Math.min(cents, paidLeft);
    paidLeft -= applied;
    return {
      installmentNumber: index + 1,
      amount: cents / 100,
      paidAmount: applied / 100,
      status: applied >= cents ? 'Paid' : (applied > 0 ? 'Partial' : 'Open'),
    };
  });

  const current = isoDate(dueDate);
  const openIndex = rows.findIndex((row) => row.status !== 'Paid');
  return rows.map((row, index) => ({
    ...row,
    dueDate: current && openIndex >= 0
      ? addCalendarMonths(current, index - openIndex)
      : addCalendarMonths(start, index),
  }));
}

/** Insert schedules only for installment invoices that have none. Invoice rows are not changed. */
export async function backfillMissingInstallmentSchedules(client, { invoiceIds = null, dryRun = false } = {}) {
  const params = [];
  let filter = '';
  if (Array.isArray(invoiceIds)) {
    params.push(invoiceIds.map(Number));
    filter = 'AND si.sales_invoices_id = ANY($1::int[])';
  }
  const { rows } = await client.query(
    `SELECT si.sales_invoices_id, si.invoice_number, si.term_months,
            GREATEST(COALESCE(si.final_obligation, si.total_amount) - COALESCE(si.down_payment, 0), 0)::float AS obligation,
            si.first_due_date::text AS first_due_date,
            si.due_date::text AS due_date,
            COALESCE((SELECT SUM(ch.payment_amount) FROM credit_history ch WHERE ch.sales_id = si.sales_invoices_id), 0)::float AS paid
     FROM sales_invoices si
     WHERE LOWER(COALESCE(si.pay_type, '')) IN ('installment', 'monthly')
       AND si.status IN ('Confirmed', 'Pending Review')
       AND NOT EXISTS (SELECT 1 FROM sales_invoice_installments i WHERE i.invoice_id = si.sales_invoices_id)
       ${filter}
     ORDER BY si.sales_invoices_id`,
    params
  );

  const created = [];
  const skipped = [];
  for (const row of rows) {
    const schedule = buildScheduleFromInvoiceTerms({
      obligation: row.obligation,
      termMonths: row.term_months,
      firstDueDate: row.first_due_date,
      dueDate: row.due_date,
      paid: row.paid,
    });
    if (!schedule.length) {
      skipped.push(row.invoice_number);
      continue;
    }
    if (!dryRun) {
      for (const item of schedule) {
        await client.query(
          `INSERT INTO sales_invoice_installments
             (invoice_id, installment_number, due_date, scheduled_amount, paid_amount, status)
           VALUES ($1, $2, $3::date, $4, $5, $6)
           ON CONFLICT (invoice_id, installment_number) DO NOTHING`,
          [row.sales_invoices_id, item.installmentNumber, item.dueDate, item.amount, item.paidAmount, item.status]
        );
      }
    }
    created.push(row.invoice_number);
  }
  return { created, skipped };
}
