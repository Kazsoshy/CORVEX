import { useState } from 'react';
import { createPortal } from 'react-dom';
import { issueTemporaryPortalPassword } from '../../../api/salesService.js';
import { customerDisplayName } from '../../../utils/customerDetailModel.js';

function ModalOverlay({ onDismiss, children }) {
  return createPortal(
    <div className="modal-overlay" onClick={onDismiss}>{children}</div>,
    document.body
  );
}

export function CustomerCredentialNotice({ customer, credential, title = 'Temporary Password Issued', onClose }) {
  const [copied, setCopied] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const password = credential?.temporaryPassword || '';
  const email = customer?.portal_email || customer?.email || '';
  const name = customerDisplayName(customer);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(password);
      setCopied(true);
    } catch {
      setRevealed(true);
    }
  };

  return (
    <ModalOverlay>
      <div
        className="modal-content"
        style={{ maxWidth: 520 }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="portal-credential-title"
      >
        <h3 id="portal-credential-title" style={{ marginTop: 0 }}>{title}</h3>
        <p style={{ fontSize: '0.9rem' }}>
          Give this temporary password to <strong>{name}</strong> in person or through a secure channel.
          It is shown <strong>only once</strong> and is not stored in readable form.
        </p>
        {password ? (
          <div className="credential-box">
            <code aria-label="Temporary password">{revealed ? password : '•'.repeat(password.length)}</code>
            <button type="button" className="button ghost" onClick={() => setRevealed((v) => !v)}>
              {revealed ? 'Hide' : 'Show'}
            </button>
            <button type="button" className="button secondary" onClick={copy}>
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        ) : null}
        {email ? (
          <p className="text-ink/70" style={{ fontSize: '0.85rem' }}>
            Sign-in email: <strong>{email}</strong>. The customer must set a new password the first time they sign in.
          </p>
        ) : null}
        <div className="modal-actions">
          <button className="button" type="button" onClick={onClose}>I have handed this over securely</button>
        </div>
      </div>
    </ModalOverlay>
  );
}

/**
 * OM/BM recovery modal for customer portal passwords.
 */
export function TemporaryPortalPasswordModal({ customer, onClose, showToast }) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [credential, setCredential] = useState(null);

  if (credential) {
    return (
      <CustomerCredentialNotice
        customer={customer}
        credential={credential}
        onClose={onClose}
      />
    );
  }

  const submit = async () => {
    setSubmitting(true);
    setError('');
    const res = await issueTemporaryPortalPassword(customer.customer_id, reason.trim());
    setSubmitting(false);
    if (!res.success) {
      setError(res.message || 'Failed to issue a temporary portal password.');
      return;
    }
    showToast?.(res.message || 'Temporary portal password issued.', 'success');
    setCredential(res.initialCredential || null);
  };

  return (
    <ModalOverlay onDismiss={() => !submitting && onClose()}>
      <div
        className="modal-content"
        style={{ maxWidth: 520 }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="portal-temp-pw-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="portal-temp-pw-title" style={{ marginTop: 0 }}>Issue Temporary Portal Password</h3>
        <p className="text-ink/70" style={{ fontSize: '0.88rem' }}>
          Use this when the customer cannot sign in to the portal. Their current password stops working,
          active sessions end, and they must set a new password at next sign-in. Hand the temporary
          password over securely. This action is audited.
        </p>
        <div className="form-group">
          <label htmlFor="portal-temp-pw-reason">
            Reason <span className="required">*</span>
          </label>
          <input
            id="portal-temp-pw-reason"
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Customer forgot password; identity verified by phone"
          />
        </div>
        {error ? <p className="form-error">{error}</p> : null}
        <div className="modal-actions">
          <button className="button secondary" type="button" disabled={submitting} onClick={onClose}>
            Cancel
          </button>
          <button
            className="button"
            type="button"
            disabled={submitting || reason.trim().length < 5}
            onClick={submit}
          >
            {submitting ? 'Issuing…' : 'Issue Temporary Password'}
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}
