import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { requestPasswordReset } from '../../api/authService.js';
import { useDialogA11y } from '../../hooks/useDialogA11y.js';
import { TurnstileWidget, isTurnstileRequired } from './TurnstileWidget.jsx';

/**
 * Forgot-password dialog on the login screen.
 * Notifies OM/BM in-app; credentials stay out-of-band.
 */
export function ForgotPasswordModal({ open, onClose }) {
  const titleId = useId();
  const panelRef = useRef(null);
  const [identifier, setIdentifier] = useState('');
  const [contactNote, setContactNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);

  useDialogA11y({
    active: open,
    containerRef: panelRef,
    onClose: () => {
      if (!loading) onClose?.();
    },
  });

  useEffect(() => {
    if (!open) return undefined;
    setIdentifier('');
    setContactNote('');
    setLoading(false);
    setError('');
    setSubmitted(false);
    setSuccessMessage('');
    setTurnstileToken('');
    setTurnstileResetKey((k) => k + 1);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  const onSubmit = async (event) => {
    event.preventDefault();
    const value = identifier.trim();
    if (!value) {
      setError('Enter your username, email, or employee ID.');
      return;
    }
    const needsTurnstile = await isTurnstileRequired();
    if (needsTurnstile && !turnstileToken) {
      setError('Complete the security check before continuing.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      const result = await requestPasswordReset({
        identifier: value,
        contactNote: contactNote.trim() || undefined,
        turnstileToken: turnstileToken || undefined,
      });
      setSuccessMessage(
        result?.message
        || 'If an account matches, a Branch Manager or Operating Manager was notified. They will reset the password and contact you.',
      );
      setSubmitted(true);
    } catch (err) {
      setError(
        err?.response?.data?.message
        || (!err?.response ? 'Cannot connect to the server.' : 'Unable to submit password reset request.'),
      );
      setTurnstileToken('');
      setTurnstileResetKey((k) => k + 1);
    } finally {
      setLoading(false);
    }
  };

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="modal-overlay modal-overlay--elevated"
      role="presentation"
      onClick={loading ? undefined : onClose}
    >
      <div
        ref={panelRef}
        className="modal-content modal-content--sm"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header" style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start' }}>
          <h3 id={titleId} style={{ margin: 0 }}>Password reset</h3>
          <button
            type="button"
            className="button ghost"
            aria-label="Close"
            disabled={loading}
            onClick={onClose}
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

        {submitted ? (
          <>
            <p className="muted modal-confirm-copy">{successMessage}</p>
            <p className="muted" style={{ fontSize: '0.9rem', marginTop: 0 }}>
              Your temporary password will not appear in this app. Wait for your Branch Manager or Operating Manager to contact you, then return to sign in.
            </p>
            <div className="modal-actions modal-actions--single">
              <button className="button" type="button" onClick={onClose}>
                Back to sign in
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="muted modal-confirm-copy">
              Submit your account identifier. A Branch Manager or Operating Manager will be notified in CORVEX, reset your password, and contact you to hand over a temporary password.
            </p>
            <form onSubmit={onSubmit} style={{ display: 'grid', gap: 12 }}>
              <div className="form-group">
                <label htmlFor="password-reset-identifier">
                  Username, email, or employee ID <span className="required">*</span>
                </label>
                <input
                  id="password-reset-identifier"
                  className="filter-input"
                  autoComplete="username"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  disabled={loading}
                  maxLength={255}
                  required
                />
              </div>
              <div className="form-group">
                <label htmlFor="password-reset-contact">How can they reach you? (optional)</label>
                <input
                  id="password-reset-contact"
                  className="filter-input"
                  value={contactNote}
                  onChange={(e) => setContactNote(e.target.value)}
                  disabled={loading}
                  maxLength={500}
                  placeholder="Phone number or branch contact note"
                />
              </div>
              <TurnstileWidget
                resetKey={turnstileResetKey}
                onToken={setTurnstileToken}
                onExpire={() => setTurnstileToken('')}
              />
              {error ? (
                <p className="form-error" role="alert">{error}</p>
              ) : null}
              <div className="modal-actions">
                <button
                  className="button secondary"
                  type="button"
                  disabled={loading}
                  onClick={onClose}
                >
                  Cancel
                </button>
                <button className="button" type="submit" disabled={loading}>
                  {loading ? 'Submitting…' : 'Notify manager'}
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
