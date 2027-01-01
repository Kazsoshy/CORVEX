import React, { useState, useCallback, useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Mail, Lock, Eye, EyeOff, AlertCircle, ArrowRight } from 'lucide-react';
import {
  login as apiLogin,
  getEntryPathForRole,
  getCurrentUser,
  completeRequiredPasswordChange,
  logout as clearSession,
} from '../../api/authService.js';
import { consumeAuthNotice } from '../../api/sessionActivity.js';
import { LANGUAGE_OPTIONS } from '../../i18n/languages.js';
import { useI18n } from '../../i18n/I18nProvider.jsx';
import whiteLogo from '../../assets/corvex-logo.png';
import bgImage from '../../assets/corvex-bg.png';
import { ForgotPasswordModal } from './ForgotPasswordModal.jsx';
import { TurnstileWidget, isTurnstileRequired } from './TurnstileWidget.jsx';
import './LoginPage.css';

const fieldIconProps = {
  size: 18,
  strokeWidth: 1.75,
  className: 'login-field-icon',
  'aria-hidden': true,
};

export function LoginPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { t, language, setLanguage } = useI18n();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [forgotOpen, setForgotOpen] = useState(() => searchParams.get('forgot') === '1');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);

  const [errors, setErrors] = useState({});
  const [apiError, setApiError] = useState('');
  const [loading, setLoading] = useState(false);

  const [mustChange, setMustChange] = useState(() => {
    const stored = getCurrentUser();
    return Boolean(stored?.mustChangePassword && localStorage.getItem('corvex_token'));
  });
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  useEffect(() => {
    const notice = consumeAuthNotice();
    if (notice) setApiError(notice);
  }, []);

  useEffect(() => {
    if (searchParams.get('forgot') === '1') setForgotOpen(true);
  }, [searchParams]);

  const openForgotPassword = () => {
    setForgotOpen(true);
    if (searchParams.get('forgot') !== '1') {
      const next = new URLSearchParams(searchParams);
      next.set('forgot', '1');
      setSearchParams(next, { replace: true });
    }
  };

  const closeForgotPassword = () => {
    setForgotOpen(false);
    if (searchParams.has('forgot')) {
      const next = new URLSearchParams(searchParams);
      next.delete('forgot');
      setSearchParams(next, { replace: true });
    }
  };

  const handlePasswordChange = useCallback(async (e) => {
    e?.preventDefault();
    const next = {};
    if (!currentPassword) next.currentPassword = t('login.error.tempRequired');
    if (newPassword.length < 8) next.newPassword = t('login.error.minLength');
    else if (newPassword === currentPassword) next.newPassword = t('login.error.different');
    else if (newPassword === 'Corvex@2026') next.newPassword = t('login.error.defaultPassword');
    if (!confirmPassword) next.confirmPassword = t('login.error.confirmRequired');
    else if (confirmPassword !== newPassword) next.confirmPassword = t('login.error.mismatch');
    setErrors(next);
    if (Object.keys(next).length) return;

    setApiError('');
    setLoading(true);
    try {
      await completeRequiredPasswordChange(currentPassword, newPassword, confirmPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      navigate(getEntryPathForRole(getCurrentUser()?.role?.slug));
    } catch (err) {
      if (!err?.response) setApiError(t('login.error.server'));
      else if (err.response.status === 401 && !localStorage.getItem('corvex_token')) {
        setMustChange(false);
        setApiError(err.response.data?.message || t('login.error.sessionEnded'));
      } else {
        setApiError(err.response.data?.message || t('login.error.updatePassword'));
      }
    } finally {
      setLoading(false);
    }
  }, [currentPassword, newPassword, confirmPassword, navigate, t]);

  const cancelPasswordChange = () => {
    clearSession();
    setMustChange(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setErrors({});
    setApiError('');
  };

  const handleLogin = useCallback(async (e) => {
    e?.preventDefault();
    const newErrors = {};
    if (!email.trim()) newErrors.email = t('login.error.emailRequired');
    if (!password.trim()) newErrors.password = t('login.error.passwordRequired');

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return;
    }

    const needsTurnstile = await isTurnstileRequired();
    if (needsTurnstile && !turnstileToken) {
      setApiError('Complete the security check before signing in.');
      return;
    }

    setErrors({});
    setApiError('');
    setLoading(true);

    try {
      const data = await apiLogin(email.trim(), password, { turnstileToken: turnstileToken || undefined });
      if (data.success && data.user && data.token && data.user.mustChangePassword) {
        setCurrentPassword(password);
        setPassword('');
        setMustChange(true);
      } else if (data.success && data.user && data.token) {
        const entryPath = getEntryPathForRole(data.user.role?.slug);
        navigate(entryPath);
      } else {
        setApiError(data.message || t('login.error.failed'));
        setTurnstileToken('');
        setTurnstileResetKey((k) => k + 1);
      }
    } catch (err) {
      const msg = err?.response?.data?.message;
      if (err?.response?.status === 401 || err?.response?.status === 403) {
        setApiError(msg || t('login.error.invalid'));
      } else if (!err?.response) {
        setApiError(t('login.error.server'));
      } else {
        setApiError(msg || t('login.error.generic'));
      }
      setTurnstileToken('');
      setTurnstileResetKey((k) => k + 1);
    } finally {
      setLoading(false);
    }
  }, [email, password, turnstileToken, navigate, t]);

  const headline = t('login.headline').split('\n');

  return (
    <div className="login-page login-page--split">
      <div className="login-shell login-shell--split">
        <aside className="login-visual" aria-label="CORVEX branding">
          <img
            src={bgImage}
            alt="CORVEX commercial furniture showroom interior"
            className="login-visual-image"
          />
          <div className="login-visual-overlay" aria-hidden="true" />

          <Link to="/" className="login-visual-brand" aria-label="Go to CORVEX landing page">
            <div className="login-visual-logo-wrap">
              <img src={whiteLogo} alt="CORVEX logo" className="login-visual-logo" />
            </div>
            <div className="login-visual-brand-text">
              <span className="login-visual-brand-name">CORVEX</span>
            </div>
          </Link>

          <div className="login-visual-copy">
            <h2 className="login-visual-headline">
              {headline[0]}
              <br />
              {headline[1] || ''}
            </h2>
            <p className="login-visual-sub">
              {t('login.visualSub')}
            </p>
          </div>
        </aside>

        <div className="login-form-panel">
          <div className="login-language-bar" role="group" aria-label={t('login.language')}>
            {LANGUAGE_OPTIONS.map((option) => {
              const selected = language === option.code;
              return (
                <button
                  key={option.code}
                  type="button"
                  className={selected ? 'login-language-btn is-selected' : 'login-language-btn'}
                  aria-pressed={selected}
                  onClick={() => setLanguage(option.code)}
                >
                  {option.shortLabel}
                </button>
              );
            })}
          </div>

          <motion.div
            className="login-form-inner"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
          >
            <div className="login-form-header">
              <h1 className="login-heading">{mustChange ? t('login.setPassword') : t('login.welcome')}</h1>
              <p className="login-subtitle">
                {mustChange
                  ? t('login.setPassword.subtitle')
                  : t('login.subtitle')}
              </p>
            </div>

            <AnimatePresence>
              {apiError && (
                <motion.div
                  initial={{ opacity: 0, height: 0, marginBottom: 0 }}
                  animate={{ opacity: 1, height: 'auto', marginBottom: 20 }}
                  exit={{ opacity: 0, height: 0, marginBottom: 0 }}
                  className="login-api-error-box"
                  role="alert"
                >
                  <AlertCircle size={18} className="shrink-0 mt-0.5" />
                  <span className="leading-relaxed">{apiError}</span>
                </motion.div>
              )}
            </AnimatePresence>

            {mustChange ? (
              <form onSubmit={handlePasswordChange} noValidate className="login-form-wrapper">
                {[
                  { id: 'currentPassword', label: t('login.tempPassword'), value: currentPassword, set: setCurrentPassword, auto: 'current-password' },
                  { id: 'newPassword', label: t('login.newPassword'), value: newPassword, set: setNewPassword, auto: 'new-password' },
                  { id: 'confirmPassword', label: t('login.confirmPassword'), value: confirmPassword, set: setConfirmPassword, auto: 'new-password' },
                ].map((field) => (
                  <div className="login-input-group" key={field.id}>
                    <label htmlFor={`pw-${field.id}`} className="login-label">{field.label}</label>
                    <div className="login-input-control group">
                      <span className="login-input-icon">
                        <Lock {...fieldIconProps} />
                      </span>
                      <input
                        id={`pw-${field.id}`}
                        type={showPassword ? 'text' : 'password'}
                        value={field.value}
                        onChange={(e) => field.set(e.target.value)}
                        className={`login-input login-input-password ${errors[field.id] ? 'has-error' : ''}`}
                        autoComplete={field.auto}
                        disabled={loading}
                        aria-invalid={!!errors[field.id]}
                      />
                      {field.id === 'newPassword' ? (
                        <button
                          type="button"
                          className="password-toggle"
                          onClick={() => setShowPassword(!showPassword)}
                          aria-label={showPassword ? t('login.hidePasswords') : t('login.showPasswords')}
                        >
                          {showPassword ? <EyeOff {...fieldIconProps} /> : <Eye {...fieldIconProps} />}
                        </button>
                      ) : null}
                    </div>
                    {errors[field.id] && (
                      <span className="login-error-message" role="alert">{errors[field.id]}</span>
                    )}
                  </div>
                ))}
                <button type="submit" className="login-submit-button" disabled={loading}>
                  {loading ? <span className="login-spinner" aria-hidden="true" /> : (
                    <>
                      <span>{t('login.savePassword')}</span>
                      <ArrowRight size={18} strokeWidth={2} aria-hidden="true" />
                    </>
                  )}
                </button>
                <button type="button" className="login-link" onClick={cancelPasswordChange} disabled={loading}>
                  {t('login.backToSignIn')}
                </button>
              </form>
            ) : (
            <form onSubmit={handleLogin} noValidate className="login-form-wrapper">
              <div className="login-input-group">
                <label htmlFor="login-email" className="login-label">{t('login.email')}</label>
                <div className="login-input-control group">
                  <span className="login-input-icon">
                    <Mail {...fieldIconProps} />
                  </span>
                  <input
                    id="login-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={t('login.email.placeholder')}
                    className={`login-input ${errors.email ? 'has-error' : ''}`}
                    autoComplete="username"
                    disabled={loading}
                    aria-invalid={!!errors.email}
                    aria-describedby={errors.email ? 'login-email-error' : undefined}
                  />
                </div>
                {errors.email && (
                  <span id="login-email-error" className="login-error-message" role="alert">
                    {errors.email}
                  </span>
                )}
              </div>

              <div className="login-input-group">
                <label htmlFor="login-password" className="login-label">{t('login.password')}</label>
                <div className="login-input-control group">
                  <span className="login-input-icon">
                    <Lock {...fieldIconProps} />
                  </span>
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t('login.password.placeholder')}
                    className={`login-input login-input-password ${errors.password ? 'has-error' : ''}`}
                    autoComplete="current-password"
                    disabled={loading}
                    aria-invalid={!!errors.password}
                    aria-describedby={errors.password ? 'login-password-error' : undefined}
                  />
                  <button
                    type="button"
                    className="password-toggle"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? t('login.hidePassword') : t('login.showPassword')}
                  >
                    {showPassword ? <EyeOff {...fieldIconProps} /> : <Eye {...fieldIconProps} />}
                  </button>
                </div>
                <div className="login-password-footer">
                  {errors.password && (
                    <span id="login-password-error" className="login-error-message" role="alert">
                      {errors.password}
                    </span>
                  )}
                  <button
                    type="button"
                    className="login-link login-forgot"
                    onClick={openForgotPassword}
                  >
                    {t('login.forgot')}
                  </button>
                </div>
              </div>

              <TurnstileWidget
                resetKey={turnstileResetKey}
                onToken={setTurnstileToken}
                onExpire={() => setTurnstileToken('')}
              />

              <button
                type="submit"
                className="login-submit-button"
                disabled={loading}
              >
                {loading ? (
                  <span className="login-spinner" aria-hidden="true" />
                ) : (
                  <>
                    <span>{t('login.signIn')}</span>
                    <ArrowRight size={18} strokeWidth={2} aria-hidden="true" />
                  </>
                )}
              </button>
            </form>
            )}
          </motion.div>
        </div>
      </div>

      <ForgotPasswordModal open={forgotOpen} onClose={closeForgotPassword} />
    </div>
  );
}

export default LoginPage;
