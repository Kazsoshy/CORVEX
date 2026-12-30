import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { issueTemporaryPortalPassword } from '../../../api/salesService.js';
import { customerDisplayName } from '../../../utils/customerDetailModel.js';
import { formatCustomerDisplayId, formatCustomerFullName } from '../../../utils/customerDisplay.js';
import { formatDisplayDateTime } from '../../../utils/formatters.js';
import { downloadPdf } from '../../../utils/dataExport.js';

function ModalOverlay({ onDismiss, children }) {
  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') onDismiss?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onDismiss]);

  return createPortal(
    <div className="modal-overlay" onClick={onDismiss}>{children}</div>,
    document.body
  );
}

export function CustomerCredentialNotice({
  customer,
  credential,
  title = 'Temporary Password Issued',
  onClose,
  confirmation = null,
  onViewProfile,
  onGoToList,
}) {
  const [copied, setCopied] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const password = credential?.temporaryPassword || '';
  const email = confirmation?.portal_email || customer?.portal_email || customer?.email || '';
  const name = confirmation
    ? formatCustomerFullName(confirmation)
    : customerDisplayName(customer);
  const isDefaultPassword = password === 'Corvex@2026';
  const isCreated = Boolean(confirmation);

  const credentialText = [`Login: ${email}`, `Password: ${password}`].filter(Boolean).join('\n');

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(isCreated ? credentialText : password);
      setCopied(true);
    } catch {
      setRevealed(true);
    }
  };

  const downloadCredentials = () => {
    downloadPdf(
      [{
        customer: name,
        customer_id: formatCustomerDisplayId(confirmation || customer),
        login: email,
        temporary_password: password,
        account_id: confirmation?.user_id || '',
        created: confirmation?.account_created_at
          ? formatDisplayDateTime(confirmation.account_created_at)
          : '',
        status: confirmation?.account_status || 'Successfully Created',
      }],
      {
        filename: 'customer-login-credentials.pdf',
        title: 'Customer login credentials',
        subtitle: name,
      }
    );
  };

  return (
    <ModalOverlay onDismiss={onClose}>
      <div
        className="modal-content"
        style={{ maxWidth: 560 }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="portal-credential-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="portal-credential-title" style={{ marginTop: 0 }}>
          {isCreated ? 'Customer login account created' : title}
        </h3>
        {isCreated ? (
          <p style={{ fontSize: '0.9rem' }}>
            Account creation status: Successfully Created. Give these credentials to <strong>{name}</strong> in person. The password is not stored in readable form.
          </p>
        ) : (
          <p style={{ fontSize: '0.9rem' }}>
            {isDefaultPassword
              ? <>Give this default password to <strong>{name}</strong> in person or through a secure channel. It is not stored in readable form.</>
              : <>Give this temporary password to <strong>{name}</strong> in person or through a secure channel. It is shown <strong>only once</strong> and is not stored in readable form.</>}
          </p>
        )}

        {isCreated ? (
          <div className="crf-review-box" style={{ marginBottom: 12 }}>
            <div className="crf-review-item">
              <span className="crf-review-label">Complete name</span>
              <span className="crf-review-value">{name}</span>
            </div>
            <div className="crf-review-item">
              <span className="crf-review-label">Customer ID</span>
              <span className="crf-review-value">{formatCustomerDisplayId(confirmation)}</span>
            </div>
            <div className="crf-review-item">
              <span className="crf-review-label">Login identifier</span>
              <span className="crf-review-value">{email || 'Not set'}</span>
            </div>
            {confirmation?.user_id ? (
              <div className="crf-review-item">
                <span className="crf-review-label">Account ID</span>
                <span className="crf-review-value">{confirmation.user_id}</span>
              </div>
            ) : null}
            <div className="crf-review-item">
              <span className="crf-review-label">Created</span>
              <span className="crf-review-value">{formatDisplayDateTime(confirmation?.account_created_at)}</span>
            </div>
            <div className="crf-review-item">
              <span className="crf-review-label">Status</span>
              <span className="crf-review-value">Successfully Created</span>
            </div>
          </div>
        ) : null}

        {password ? (
          <div className="credential-box">
            <code aria-label={isDefaultPassword ? 'Default password' : 'Temporary password'}>{revealed ? password : '•'.repeat(password.length)}</code>
            <button type="button" className="button ghost" onClick={() => setRevealed((v) => !v)}>
              {revealed ? 'Hide' : 'Show'}
            </button>
            <button type="button" className="button secondary" onClick={copy}>
              {copied ? 'Copied' : (isCreated ? 'Copy login credentials' : 'Copy')}
            </button>
          </div>
        ) : null}
        {!isCreated && email ? (
          <p className="text-ink/70" style={{ fontSize: '0.85rem' }}>
            Sign-in email: <strong>{email}</strong>. The customer must set a new password before opening the dashboard.
            {isDefaultPassword ? ' The default password stops working after that change.' : ''}
          </p>
        ) : null}
        {isCreated ? (
          <p className="text-ink/70" style={{ fontSize: '0.85rem' }}>
            The customer can sign in now with the login identifier and default password, then must set a new password.
          </p>
        ) : null}
        <div className="modal-actions" style={{ flexWrap: 'wrap' }}>
          {isCreated ? (
            <>
              <button className="button secondary" type="button" onClick={downloadCredentials}>
                Download credentials
              </button>
              {onViewProfile ? (
                <button className="button secondary" type="button" onClick={onViewProfile}>
                  View customer profile
                </button>
              ) : null}
              {onGoToList ? (
                <button className="button secondary" type="button" onClick={onGoToList}>
                  Proceed to customer list
                </button>
              ) : null}
            </>
          ) : null}
          <button className="button" type="button" onClick={onClose}>
            {isCreated ? 'Done' : 'I have handed this over securely'}
          </button>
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
            onClick={async () => {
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
            }}
          >
            {submitting ? 'Issuing…' : 'Issue Temporary Password'}
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}
