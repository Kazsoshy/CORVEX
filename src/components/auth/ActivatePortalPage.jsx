import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { activatePortalAccount, fetchPortalInvitation } from '../../api/customerPortalService.js';
import logo from '../../assets/corvex-logo.png';
import './LoginPage.css';

export function ActivatePortalPage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') || '';
  const navigate = useNavigate();
  const [invite, setInvite] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    async function load() {
      if (!token) {
        setError('Missing activation token.');
        setLoading(false);
        return;
      }
      const result = await fetchPortalInvitation(token);
      if (result.success) {
        setInvite(result.data);
      } else {
        setError(result.message || 'Invalid activation link.');
      }
      setLoading(false);
    }
    load();
  }, [token]);

  async function handleActivate(e) {
    e.preventDefault();
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    setError('');
    const result = await activatePortalAccount({
      token,
      password,
      confirm_password: confirmPassword,
    });
    setSubmitting(false);
    if (!result.success) {
      setError(result.message || 'Activation failed.');
      return;
    }
    setDone(true);
  }

  return (
    <div className="login-page">
      <div className="login-shell" style={{ maxWidth: 480, width: '100%' }}>
        <div className="login-form-panel" style={{ width: '100%', padding: '36px 32px' }}>
          <div className="login-form-inner" style={{ maxWidth: '100%' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
              <img src={logo} alt="Corvex" style={{ height: 36 }} />
              <h2 style={{ margin: 0, fontSize: 20 }}>Activate Customer Portal</h2>
            </div>
            {loading ? <p className="muted">Validating invitation…</p> : null}
            {!loading && error && !invite && !done ? (
              <p className="form-error" role="alert">{error}</p>
            ) : null}
            {done ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <p style={{ margin: 0 }}>
                  Your account is active. Sign in with your email and the password you just created.
                </p>
                <button type="button" className="button" onClick={() => navigate('/login')}>
                  Go to Login
                </button>
              </div>
            ) : null}
            {!loading && invite && !done ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <p className="muted" style={{ margin: 0, lineHeight: 1.5 }}>
                  Account <strong>{invite.customerCode}</strong> ({invite.customerName}) was registered by your sales representative.
                  Create your password to access the customer portal.
                </p>
                <p style={{ margin: 0, padding: '10px 12px', background: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: 8, fontSize: 14 }}>
                  <strong>Email:</strong> {invite.email}
                </p>
                <form onSubmit={handleActivate} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label htmlFor="activate-password">Password</label>
                    <input
                      id="activate-password"
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="new-password"
                      placeholder="At least 8 characters"
                    />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label htmlFor="activate-confirm-password">Confirm password</label>
                    <input
                      id="activate-confirm-password"
                      type="password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      autoComplete="new-password"
                      placeholder="Re-enter password"
                    />
                  </div>
                  {error ? <p className="form-error" role="alert" style={{ margin: 0 }}>{error}</p> : null}
                  <button type="submit" className="button" disabled={submitting} style={{ width: '100%', minHeight: 42 }}>
                    {submitting ? 'Activating…' : 'Activate My Account'}
                  </button>
                </form>
              </div>
            ) : null}
            <p style={{ marginTop: 20, marginBottom: 0, textAlign: 'center' }}>
              <Link to="/login">Back to login</Link>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
