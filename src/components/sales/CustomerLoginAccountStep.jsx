import { useEffect, useState } from 'react';
import { createCustomerLoginAccount, fetchCustomerLoginIdentifier } from '../../api/customerPortalService.js';
import { formatCustomerDisplayId, formatCustomerFullName, formatMiddleNameDisplay } from '../../utils/customerDisplay.js';
import './CustomerRegistrationForm.css';

const DEFAULT_PASSWORD = 'Corvex@2026';

function loginLocalPart(email) {
  return String(email || '').trim().toLowerCase().replace(/@corvex\.ph$/i, '');
}

function toLoginEmail(localPart) {
  const local = String(localPart || '').trim().toLowerCase().replace(/@.*$/, '');
  return local ? `${local}@corvex.ph` : '';
}

export function CustomerLoginAccountStep({
  customer,
  showToast,
  onCreated,
  onSkip,
  skipLabel = 'Create login later',
  heading = 'Create Customer Login Account',
  confirmation = null,
  onViewProfile,
  onGoToList,
  onDone,
}) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);
  const [localPart, setLocalPart] = useState('');

  const customerId = customer?.customer_id;
  const displayName = formatCustomerFullName(preview || customer);
  const canCreate = preview ? Boolean(preview.can_create) : customer?.status === 'Active';
  const loginEmail = toLoginEmail(localPart);
  const confirmedEmail = confirmation?.portal_email || confirmation?.email || customer?.portal_email || '';
  const confirmedPassword = confirmation?.temporaryPassword || DEFAULT_PASSWORD;

  const applyIdentifierResult = (res) => {
    if (!res.success) {
      setPreview(null);
      setError(res.message || 'Could not generate the login identifier.');
      return;
    }
    setPreview(res.data);
    setLocalPart(loginLocalPart(res.data?.login_email));
    setError('');
  };

  const loadIdentifier = async () => {
    if (!customerId) return;
    setLoading(true);
    setError('');
    const res = await fetchCustomerLoginIdentifier(customerId);
    setLoading(false);
    applyIdentifierResult(res);
  };

  useEffect(() => {
    let cancelled = false;
    if (confirmation || !customerId) return undefined;
    fetchCustomerLoginIdentifier(customerId)
      .then((res) => {
        if (cancelled) return;
        setLoading(false);
        applyIdentifierResult(res);
      })
      .catch(() => {
        if (cancelled) return;
        setLoading(false);
        setPreview(null);
        setError('Could not generate the login identifier.');
      });
    return () => {
      cancelled = true;
    };
  }, [customerId, confirmation]);

  const copyCredentials = async (email, password) => {
    try {
      await navigator.clipboard.writeText(`Login: ${email}\nPassword: ${password}`);
      showToast?.('Login credentials copied.', 'success');
    } catch {
      showToast?.('Could not copy the credentials.', 'error');
    }
  };

  const submit = async () => {
    const email = toLoginEmail(localPart);
    if (!email) {
      setError('A @corvex.ph login email is required.');
      return;
    }
    if (!/^[^\s@]+@corvex\.ph$/.test(email)) {
      setError('Login email must end in @corvex.ph.');
      return;
    }
    if (!DEFAULT_PASSWORD) {
      setError('The default password is required to create the login account.');
      return;
    }
    setBusy(true);
    setError('');
    const res = await createCustomerLoginAccount(customerId, email);
    setBusy(false);
    if (!res.success) {
      setError(res.message || 'Could not create the login account.');
      showToast?.(res.message || 'Could not create the login account.', 'error');
      return;
    }
    onCreated?.(res);
  };

  if (confirmation) {
    return (
      <section className="customer-login-account-step">
        <h4 className="crf-section-title">{heading}</h4>
        <p className="crf-account-confirm" role="status">
          Customer login account created successfully. Give these credentials to {displayName || 'the customer'}.
        </p>
        <div className="crf-review-grid">
          <div className="crf-review-box">
            <h5 className="crf-review-box-title">Saved customer</h5>
            <div className="crf-review-item">
              <span className="crf-review-label">Customer ID</span>
              <span className="crf-review-value">{formatCustomerDisplayId(confirmation.customer_code ? confirmation : customer)}</span>
            </div>
            <div className="crf-review-item">
              <span className="crf-review-label">Complete name</span>
              <span className="crf-review-value">{displayName}</span>
            </div>
          </div>
          <div className="crf-review-box">
            <h5 className="crf-review-box-title">Login credentials</h5>
            <div className="crf-review-item">
              <span className="crf-review-label">Login email</span>
              <span className="crf-review-value">{confirmedEmail || 'Not set'}</span>
            </div>
            <div className="crf-field">
              <span className="crf-label" id="customer-created-password-label">Default password</span>
              <div className="credential-box">
                <code aria-labelledby="customer-created-password-label">{confirmedPassword}</code>
              </div>
            </div>
            <p className="crf-hint">The customer can sign in with this email and password, then must set a new password.</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2" style={{ marginTop: 16 }}>
          <button
            className="button"
            type="button"
            style={{ minHeight: 44 }}
            onClick={() => copyCredentials(confirmedEmail, confirmedPassword)}
          >
            Copy credentials
          </button>
          {onViewProfile ? (
            <button className="button secondary" type="button" style={{ minHeight: 44 }} onClick={onViewProfile}>
              View customer profile
            </button>
          ) : null}
          {onGoToList ? (
            <button className="button secondary" type="button" style={{ minHeight: 44 }} onClick={onGoToList}>
              Proceed to customer list
            </button>
          ) : null}
          {onDone ? (
            <button className="button ghost" type="button" style={{ minHeight: 44 }} onClick={onDone}>
              Done
            </button>
          ) : null}
        </div>
      </section>
    );
  }

  return (
    <section className="customer-login-account-step">
      <h4 className="crf-section-title">{heading}</h4>
      <p className="muted" style={{ marginTop: 0 }}>
        Create the customer CORVEX login after registration is saved. The email and default password below are required. Email verification is not used.
      </p>

      {loading ? <p className="muted">Generating the login email...</p> : null}
      {error ? <p className="form-error" role="alert">{error}</p> : null}

      {!loading && preview ? (
        <>
          <div className="crf-review-grid">
            <div className="crf-review-box">
              <h5 className="crf-review-box-title">Saved customer</h5>
              <div className="crf-review-item">
                <span className="crf-review-label">Customer ID</span>
                <span className="crf-review-value">{formatCustomerDisplayId(preview)}</span>
              </div>
              <div className="crf-review-item">
                <span className="crf-review-label">First name</span>
                <span className="crf-review-value">{preview.first_name || 'Not recorded'}</span>
              </div>
              <div className="crf-review-item">
                <span className="crf-review-label">Middle name</span>
                <span className="crf-review-value">{formatMiddleNameDisplay(preview.middle_name)}</span>
              </div>
              <div className="crf-review-item">
                <span className="crf-review-label">Last name</span>
                <span className="crf-review-value">{preview.last_name || 'Not recorded'}</span>
              </div>
              {preview.name_suffix ? (
                <div className="crf-review-item">
                  <span className="crf-review-label">Suffix</span>
                  <span className="crf-review-value">{preview.name_suffix}</span>
                </div>
              ) : null}
              <div className="crf-review-item">
                <span className="crf-review-label">Complete name</span>
                <span className="crf-review-value">{displayName}</span>
              </div>
            </div>

            <div className="crf-review-box">
              <h5 className="crf-review-box-title">Login credentials</h5>
              <div className="crf-field">
                <label className="crf-label" htmlFor="customer-login-identifier">Login email *</label>
                <div className="crf-login-id-row">
                  <input
                    id="customer-login-identifier"
                    className="crf-input"
                    value={localPart}
                    onChange={(e) => setLocalPart(e.target.value.replace(/@.*$/, '').replace(/\s+/g, ''))}
                    autoComplete="off"
                    disabled={busy || !canCreate}
                    required
                    aria-required="true"
                  />
                  <span className="crf-login-id-domain">@corvex.ph</span>
                </div>
                <p className="crf-hint">Generated from the registered name: {loginEmail || 'pending'}.</p>
              </div>
              <div className="crf-field">
                <label className="crf-label" htmlFor="customer-login-password">Default password *</label>
                <div className="credential-box">
                  <code id="customer-login-password">{DEFAULT_PASSWORD}</code>
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => copyCredentials(loginEmail, DEFAULT_PASSWORD)}
                    disabled={!loginEmail}
                  >
                    Copy credentials
                  </button>
                </div>
                <p className="crf-hint">The customer must change this password at first sign-in.</p>
              </div>
            </div>
          </div>

          {!canCreate ? (
            <p className="muted">Create the login after this customer record is Active.</p>
          ) : null}

          <div className="flex flex-wrap gap-2" style={{ marginTop: 16 }}>
            <button
              className="button"
              type="button"
              style={{ minHeight: 44 }}
              disabled={busy || !canCreate || !localPart.trim()}
              onClick={submit}
            >
              {busy ? 'Creating…' : 'Create account'}
            </button>
            <button
              className="button secondary"
              type="button"
              style={{ minHeight: 44 }}
              disabled={busy}
              onClick={loadIdentifier}
            >
              Generate again
            </button>
            {onSkip ? (
              <button
                className="button ghost"
                type="button"
                style={{ minHeight: 44 }}
                disabled={busy}
                onClick={onSkip}
              >
                {skipLabel}
              </button>
            ) : null}
          </div>
        </>
      ) : null}

      {!loading && !preview ? (
        <div className="flex flex-wrap gap-2" style={{ marginTop: 12 }}>
          <button className="button secondary" type="button" onClick={loadIdentifier}>Try again</button>
          {onSkip ? (
            <button className="button ghost" type="button" onClick={onSkip}>{skipLabel}</button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
