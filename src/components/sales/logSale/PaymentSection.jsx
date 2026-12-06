import { formatDisplayDate } from '../../../utils/formatters.js';
import { formatCurrency } from '../../../utils/formatters.js';
import { SpotCashSummary } from './SpotCashSummary';
import { InstallmentSummary } from './InstallmentSummary';
import { GCashSpotCashPanel } from './GCashSpotCashPanel';

function methodIsGCash(methods, paymentMethodId) {
  const method = methods.find((m) => String(m.payment_method_id) === String(paymentMethodId));
  return String(method?.method_name || '').trim().toLowerCase() === 'gcash';
}

function methodIsCash(methods, paymentMethodId) {
  const method = methods.find((m) => String(m.payment_method_id) === String(paymentMethodId));
  return String(method?.method_name || '').trim().toLowerCase() === 'cash';
}

export function PaymentSection({
  payType,
  paymentMethodId,
  paymentMethods,
  invoicesDate,
  firstDueDate,
  paymentDueDay = null,
  paymentDueDayLabel = '',
  pricing,
  cartTotal = 0,
  errors = {},
  creditLimitExceeded,
  overBy,
  installmentAllowed = true,
  installmentBlockedReason = null,
  branchPaymentSettings,
  branchPaymentLoading,
  gcashReference,
  gcashPaymentProof,
  onGcashReferenceChange,
  onGcashPaymentProofChange,
  onPayTypeChange,
  onPaymentMethodChange,
  onFirstDueDateChange,
  onOpenSchedule,
  onOpenSettlement,
  onRequestCreditReview,
  installmentHelpLabel = 'Apply for Credit',
  locked = false,
  lockReason = '',
}) {
  const isGCash = payType === 'full' && methodIsGCash(paymentMethods, paymentMethodId);
  const isCashPickup = payType === 'full' && methodIsCash(paymentMethods, paymentMethodId);
  return (
    <section className="panel content-panel log-sale-step" aria-labelledby="log-sale-step-payment">
      <div className="log-sale-step-header">
        <span className="log-sale-step-num" aria-hidden="true">3</span>
        <div>
          <h3 id="log-sale-step-payment">Payment</h3>
          <p className="muted" style={{ margin: 0 }}>
            {payType === 'full'
              ? 'Spot Cash settles today — Cash pickup or GCash.'
              : 'Installment terms with BM-locked monthly due day.'}
          </p>
        </div>
      </div>

      <div className="form-group">
        <span className="muted" id="log-sale-pay-type-label">Payment arrangement *</span>
        <div className="segmented-control" role="group" aria-labelledby="log-sale-pay-type-label" style={{ marginTop: 6 }}>
          <button
            type="button"
            className={payType === 'full' ? 'segment active' : 'segment'}
            disabled={locked}
            onClick={() => onPayTypeChange('full')}
          >
            Spot Cash
          </button>
          <button
            type="button"
            className={payType === 'installment' ? 'segment active' : 'segment'}
            title={installmentAllowed
              ? 'Installment (Monthly)'
              : (installmentBlockedReason || 'This customer is Spot Cash only until a credit limit is approved.')}
            aria-disabled={!installmentAllowed}
            disabled={locked}
            onClick={() => onPayTypeChange('installment')}
          >
            Installment (Monthly)
          </button>
        </div>
        {!installmentAllowed ? (
          <div style={{ marginTop: 8 }}>
            <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>
              {installmentBlockedReason
                || 'Eligibility is Spot Cash only. Installment unlocks after Branch Manager approves a credit limit.'}
            </p>
            {onRequestCreditReview ? (
              <button
                className="button secondary"
                type="button"
                style={{ marginTop: 8 }}
                onClick={onRequestCreditReview}
              >
                {installmentHelpLabel}
              </button>
            ) : null}
          </div>
        ) : null}
        {errors.payType ? <p className="form-error">{errors.payType}</p> : null}
        {locked && lockReason ? (
          <p className="muted" style={{ marginTop: 8 }}>{lockReason}</p>
        ) : null}
      </div>

      <div className="log-sale-payment-fields">
        {payType === 'full' ? (
          <div className="form-group">
            <label htmlFor="log-sale-payment">Payment method *</label>
            <select
              id="log-sale-payment"
              className="filter-select"
              value={paymentMethodId}
              disabled={locked}
              onChange={(e) => onPaymentMethodChange(e.target.value)}
            >
              <option value="">Select payment method</option>
              {paymentMethods.map((method) => (
                <option key={method.payment_method_id} value={method.payment_method_id}>
                  {method.method_name}
                </option>
              ))}
            </select>
            <p className="muted" style={{ fontSize: '0.78rem', marginTop: 4 }}>
              Cash = same-day collector pickup. GCash = settle now with reference and proof.
            </p>
            {errors.paymentMethodId ? <p className="form-error">{errors.paymentMethodId}</p> : null}
          </div>
        ) : (
          <div className="form-group">
            <span className="muted">Payment method</span>
            <strong style={{ display: 'block', marginTop: 6 }}>Chosen at collection</strong> 
          </div>
        )}

        <div className="form-group">
          <span className="muted">Invoice date</span>
          <strong style={{ display: 'block', marginTop: 6 }}>{formatDisplayDate(invoicesDate)}</strong>
        </div>

        {payType === 'installment' ? (
          <div className="form-group">
            <span className="muted">First due date</span>
            <strong style={{ display: 'block', marginTop: 6 }}>
              {firstDueDate ? formatDisplayDate(firstDueDate) : '—'}
            </strong>
            {errors.firstDueDate ? <p className="form-error">{errors.firstDueDate}</p> : null}
            {errors.termMonths ? <p className="form-error">{errors.termMonths}</p> : null}
          </div>
        ) : null}
      </div>

      {payType === 'full' ? (
        <>
          <SpotCashSummary pricing={pricing} />
          {isGCash ? (
            <GCashSpotCashPanel
              settings={branchPaymentSettings}
              loading={branchPaymentLoading}
              amountDue={pricing?.finalObligation}
              reference={gcashReference}
              paymentProof={gcashPaymentProof}
              disabled={locked}
              error={errors.gcashReference}
              proofError={errors.gcashPaymentProof}
              onReferenceChange={onGcashReferenceChange}
              onPaymentProofChange={onGcashPaymentProofChange}
            />
          ) : null}
          {isCashPickup ? (
            <div className="log-sale-cash-pickup-note">
              <strong>Same-day collector pickup</strong>
              <p className="muted" style={{ margin: '4px 0 0' }}>
                After submit, Branch Manager must acknowledge the invoice first, then assign a collector
                on Collector Dispatch to collect the full cash price today.
              </p>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <InstallmentSummary
            pricing={pricing}
            cartTotal={cartTotal}
            firstDueDate={firstDueDate}
            onOpenSchedule={onOpenSchedule}
            onOpenSettlement={onOpenSettlement}
          />
          {creditLimitExceeded ? (
            <div className="log-sale-credit-alert" role="alert">
              <div>
                <strong>Exceeds credit limit by {formatCurrency(overBy)}</strong>
                <p className="muted" style={{ margin: '4px 0 0' }}>
                  Reduce the cart or request a credit review before submitting this installment sale.
                </p>
              </div>
              <button className="button secondary" type="button" onClick={onRequestCreditReview}>
                Request Credit Review
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
