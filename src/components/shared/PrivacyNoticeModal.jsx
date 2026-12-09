import { createPortal } from 'react-dom';
import { useEffect, useId } from 'react';
import { Link } from 'react-router-dom';
import { PrivacyNoticeContent } from './PrivacyNoticeContent.jsx';
import { PRIVACY_NOTICE_VERSION } from '../../privacy/privacyNotice.js';

/**
 * Scrollable Privacy Notice dialog for customer registration.
 */
export function PrivacyNoticeModal({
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
            <h3 id={titleId} style={{ margin: 0 }}>Privacy Notice</h3>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Version {PRIVACY_NOTICE_VERSION}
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
          <PrivacyNoticeContent compact />
        </div>

        <div className="privacy-notice-modal__actions">
          <Link className="button ghost" to="/privacy" target="_blank" rel="noreferrer" onClick={onClose}>
            Open full page
          </Link>
          <div className="privacy-notice-modal__actions-end">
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
                I have read this notice
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
