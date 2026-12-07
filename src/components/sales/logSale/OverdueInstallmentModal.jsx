import { useEffect } from 'react';
import { formatCurrency } from '../../../utils/formatters.js';

/**
 * Blocks installment when the customer has overdue credit.
 * Guides SA to Spot Cash or wait for real collection (collector / GCash) — no SA settle.
 */
export function OverdueInstallmentModal({
  open,
  overdueCount = null,
  overdueAmount = null,
  busy = false,
  onClose,
  onSwitchToSpotCash,
  onViewCustomer,
}) {
  useEffect(() => {
    if (!open) return undefined;
    function onKey(e) {
      if (e.key === 'Escape' && !busy) onClose?.();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  const countLabel = overdueCount != null && Number(overdueCount) > 0
    ? String(overdueCount)
    : null;
  const amountLabel = overdueAmount != null && Number(overdueAmount) > 0
    ? formatCurrency(overdueAmount)
    : null;

  return (
    <div
      className="modal-overlay modal-overlay--elevated"
      role="dialog"
      aria-modal="true"
      aria-labelledby="log-sale-overdue-title"
      onClick={busy ? undefined : onClose}
    >
      <div className="modal-content modal-content--sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 id="log-sale-overdue-title">Installment blocked — overdue credit</h3>
        </div>
        <p className="muted modal-confirm-copy">
          This customer has unpaid past-due balance. New installment credit stays locked until that
          overdue is settled through a collector visit or a recorded GCash payment — not by Sales
          marking it paid.
        </p>
        <dl className="confirm-modal-details">
          {countLabel ? (
            <div className="confirm-modal-details__row">
              <dt>Overdue invoices</dt>
              <dd>{countLabel}</dd>
            </div>
          ) : null}
          {amountLabel ? (
            <div className="confirm-modal-details__row">
              <dt>Overdue amount</dt>
              <dd>{amountLabel}</dd>
            </div>
          ) : null}
          <div className="confirm-modal-details__row confirm-modal-details__row--full">
            <dt>What you can do now</dt>
            <dd>
              Continue as Spot Cash (Cash pickup or GCash today), or wait until collections clear the overdue.
            </dd>
          </div>
        </dl>
        <div className="modal-actions" style={{ flexWrap: 'wrap', gap: 8 }}>
          {onViewCustomer ? (
            <button className="button ghost" type="button" disabled={busy} onClick={onViewCustomer}>
              View customer
            </button>
          ) : null}
          <button className="button secondary" type="button" disabled={busy} onClick={onClose}>
            Keep editing
          </button>
          <button className="button" type="button" disabled={busy} onClick={onSwitchToSpotCash}>
            Switch to Spot Cash
          </button>
        </div>
      </div>
    </div>
  );
}
