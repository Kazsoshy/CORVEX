import test from 'node:test';
import assert from 'node:assert/strict';
import {
  amountDueThisPeriod,
  buildCollectionTermsPayload,
  buildEarlySettlementInfo,
  selectPrimaryOpenInstallment,
  validateCollectorGCashFields,
} from '../lib/collectionInstallmentTerms.js';

test('amount due this period is min(monthly, outstanding)', () => {
  assert.equal(amountDueThisPeriod(2000, 19080), 2000);
  assert.equal(amountDueThisPeriod(2000, 1500), 1500);
  assert.equal(amountDueThisPeriod(0, 19080), 0);
  assert.equal(amountDueThisPeriod(2000, 0), 0);
});

test('selects oldest unpaid installment invoice', () => {
  const primary = selectPrimaryOpenInstallment([
    {
      sales_invoices_id: 2,
      pay_type: 'installment',
      first_due_date: '2026-12-15',
      invoice_balance: 5000,
    },
    {
      sales_invoices_id: 1,
      pay_type: 'installment',
      first_due_date: '2026-11-15',
      invoice_balance: 19080,
    },
    {
      sales_invoices_id: 3,
      pay_type: 'full',
      first_due_date: '2026-10-01',
      invoice_balance: 1000,
    },
  ]);
  assert.equal(primary.sales_invoices_id, 1);
});

test('early settlement eligible inside first-month window (7-mo / 25%)', () => {
  const info = buildEarlySettlementInfo({
    originalTotal: 19080,
    termMonths: 7,
    saleDate: '2026-11-04',
    invoiceBalance: 19080,
    asOfDate: '2026-12-04',
  });
  assert.equal(info.eligible, true);
  assert.equal(info.window_label, 'Within 1 month');
  assert.equal(info.rate, 0.25);
  assert.equal(info.savings_amount, 4770);
  assert.equal(info.settle_amount, 14310);
  assert.equal(info.window_ends_on, '2026-12-04');
  assert.equal(info.can_apply, true);
});

test('early settlement ineligible outside first-month window', () => {
  const info = buildEarlySettlementInfo({
    originalTotal: 19080,
    termMonths: 7,
    saleDate: '2026-11-04',
    invoiceBalance: 19080,
    asOfDate: '2026-12-05',
  });
  assert.equal(info.eligible, false);
  assert.equal(info.savings_amount, 0);
});

test('early settlement uses 20% for 4-month terms', () => {
  const info = buildEarlySettlementInfo({
    originalTotal: 2500,
    termMonths: 4,
    saleDate: '2026-12-01',
    invoiceBalance: 2500,
    asOfDate: '2026-12-15',
  });
  assert.equal(info.eligible, true);
  assert.equal(info.rate, 0.2);
  assert.equal(info.savings_amount, 500);
});

test('early settlement caps savings after partial payments', () => {
  // Paid 5000 already; discounted obligation 14310 → remaining early settle 9310
  // vs invoice balance 14080 → savings 4770 still, wait:
  // original 19080, 25% = 4770, discounted = 14310
  // alreadyPaid = 5000, amountIfSettleEarly = 14310 - 5000 = 9310
  // balance = 14080, savings = 14080 - 9310 = 4770
  const info = buildEarlySettlementInfo({
    originalTotal: 19080,
    termMonths: 7,
    saleDate: '2026-11-04',
    invoiceBalance: 14080,
    asOfDate: '2026-12-01',
  });
  assert.equal(info.eligible, true);
  assert.equal(info.savings_amount, 4770);
});

test('early settlement hides when remaining already below discounted obligation', () => {
  const info = buildEarlySettlementInfo({
    originalTotal: 19080,
    termMonths: 7,
    saleDate: '2026-11-04',
    invoiceBalance: 4000,
    asOfDate: '2026-12-01',
  });
  assert.equal(info.eligible, false);
  assert.equal(info.savings_amount, 0);
});

test('buildCollectionTermsPayload for installment customer', () => {
  const payload = buildCollectionTermsPayload({
    customerOutstanding: 19080,
    asOfDate: '2026-12-01',
    invoices: [{
      sales_invoices_id: 26,
      pay_type: 'installment',
      monthly_amount: 2725.71,
      term_months: 7,
      invoices_date: '2026-11-04',
      first_due_date: '2026-12-04',
      original_total_amount: 19080,
      invoice_balance: 19080,
    }],
  });
  assert.equal(payload.is_installment, true);
  assert.equal(payload.amount_due_this_period, 2725.71);
  assert.equal(payload.early_settlement.eligible, true);
  assert.ok(payload.early_settlement.savings_amount > 0);
  assert.ok(payload.early_settlement.settle_amount > 0);
  assert.equal(
    moneySum(payload.early_settlement.settle_amount, payload.early_settlement.savings_amount),
    19080
  );
});

function moneySum(a, b) {
  return Math.round((Number(a) + Number(b)) * 100) / 100;
}

test('buildCollectionTermsPayload skips installment UI for spot cash only', () => {
  const payload = buildCollectionTermsPayload({
    customerOutstanding: 7000,
    asOfDate: '2026-12-01',
    invoices: [{
      sales_invoices_id: 9,
      pay_type: 'full',
      invoices_date: '2026-12-01',
      original_total_amount: 10000,
      invoice_balance: 7000,
    }],
  });
  assert.equal(payload.is_installment, false);
  assert.equal(payload.amount_due_this_period, 7000);
  assert.equal(payload.early_settlement.eligible, false);
});

test('GCash validation requires reference and configured QR; proof is optional', () => {
  assert.equal(validateCollectorGCashFields({ reference: 'ABC123', settingsConfigured: true }).ok, true);
  assert.equal(validateCollectorGCashFields({ reference: '123', settingsConfigured: true }).ok, false);
  assert.equal(validateCollectorGCashFields({ reference: 'ABC123456', settingsConfigured: false }).ok, false);
  assert.ok(validateCollectorGCashFields({ reference: '', settingsConfigured: true }).errors.gcashReference);
});
