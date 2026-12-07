import { createPortal } from 'react-dom';
import { useEffect, useId } from 'react';
import { useI18n } from '../../i18n/I18nProvider.jsx';

/**
 * Shared confirmation dialog using CORVEX modal-overlay patterns.
 * Portaled to document.body so page transforms cannot offset centering.
 */
export function ConfirmModal({
  open,
  title,
  description,
  details = [],
  children = null,
  confirmLabel,
  cancelLabel,
  /** When false, only the confirm action is shown (plus the header ×). */
  showCancel = true,
  confirmTone = 'primary',
  busy = false,
  busyLabel,
  onConfirm,
  onCancel,
}) {
  const { t, tu } = useI18n();
  const titleId = useId();
  const resolvedConfirm = confirmLabel || t('action.confirm');
  const resolvedCancel = cancelLabel || t('action.cancel');
  const resolvedBusy = busyLabel || t('confirm.busy');
  const displayTitle = tu(title);
  const displayDescription = description ? tu(description) : null;

  useEffect(() => {
    if (!open) return undefined;
    function onKey(event) {
      if (event.key === 'Escape' && !busy) onCancel?.();
    }
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, busy, onCancel]);

  if (!open || typeof document === 'undefined') return null;

  const confirmClass = confirmTone === 'danger'
    ? 'button danger'
    : confirmTone === 'secondary'
      ? 'button secondary'
      : 'button';

  return createPortal(
    <div
      className="modal-overlay modal-overlay--elevated"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={busy ? undefined : onCancel}
    >
      <div
        className="modal-content modal-content--sm"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header" style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start' }}>
          <h3 id={titleId} style={{ margin: 0 }}>{displayTitle}</h3>
          <button
            type="button"
            className="button ghost"
            aria-label={t('action.close')}
            disabled={busy}
            onClick={onCancel}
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
        {displayDescription ? (
          <p className="muted modal-confirm-copy">{displayDescription}</p>
        ) : null}
        {details.length ? (
          <dl className="confirm-modal-details">
            {details.map((row) => (
              <div
                key={row.label}
                className={row.fullWidth ? 'confirm-modal-details__row confirm-modal-details__row--full' : 'confirm-modal-details__row'}
              >
                <dt>{row.label}</dt>
                <dd>{row.value ?? '—'}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {children}
        <div className={`modal-actions${showCancel ? '' : ' modal-actions--single'}`}>
          {showCancel ? (
            <button className="button secondary" type="button" disabled={busy} onClick={onCancel}>
              {resolvedCancel}
            </button>
          ) : null}
          <button className={confirmClass} type="button" disabled={busy} onClick={onConfirm}>
            {busy ? resolvedBusy : resolvedConfirm}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
