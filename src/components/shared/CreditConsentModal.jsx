import { createPortal } from 'react-dom';
import { useEffect, useId } from 'react';
import { CreditConsentContent } from './CreditConsentContent.jsx';
import { CREDIT_CONSENT_VERSION } from '../../privacy/creditConsent.js';

/**
 * Scrollable credit / cross-branch consent dialog for credit applications.
 */
export function CreditConsentModal({
  open,
  onClose,
  onAcknowledge,
}) {
  const titleId = useId();

  useEffect(() => {
    if (!open) return undefined;
    function onKey(event) {
      if (event.key === 'Escape') onClose?.();
    }
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="modal-overlay modal-overlay--elevated"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={onClose}
    >
      <div
        className="modal-content modal-content--lg privacy-notice-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header privacy-notice-modal__header">
          <div>
            <h3 id={titleId} style={{ margin: 0 }}>Credit Data Consent</h3>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Version {CREDIT_CONSENT_VERSION}
            </p>
          </div>
          <button
            type="button"
            className="button ghost"
            aria-label="Close"
            onClick={onClose}
            style={{ width: 36, height: 36, minWidth: 36, padding: 0, fontSize: '1.25rem', lineHeight: 1 }}
          >
            ×
          </button>
        </div>

        <div className="privacy-notice-modal__body">
          <CreditConsentContent compact />
        </div>

        <div className="privacy-notice-modal__actions">
          <button type="button" className="button secondary" onClick={onClose}>
            Close
          </button>
          {typeof onAcknowledge === 'function' ? (
            <button
              type="button"
              className="button"
              onClick={() => {
                onAcknowledge();
                onClose?.();
              }}
            >
              I agree to this consent
            </button>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}
