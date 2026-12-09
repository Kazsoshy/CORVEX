import { useCallback, useEffect, useState } from 'react';
import { notifyDesktop, playToastSound } from '../../settings/feedback.js';
import { getPreferences } from '../../settings/preferences.js';
import { useI18n } from '../../i18n/I18nProvider.jsx';
import { translateUi } from '../../i18n/translate.js';

export function useToast() {
  const [toast, setToast] = useState(null);

  const showToast = useCallback((message, type = 'success') => {
    setToast({ message, type, id: Date.now() });
  }, []);

  const clearToast = useCallback(() => setToast(null), []);

  useEffect(() => {
    if (!toast) return undefined;
    const prefs = getPreferences();
    if (prefs.toastSound) {
      try { playToastSound(); } catch { /* sound is optional */ }
    }
    if (prefs.desktopNotifications && document.hidden) {
      notifyDesktop('CORVEX', translateUi(toast.message, prefs.language));
    }
    const timer = window.setTimeout(() => setToast(null), prefs.longerToasts ? 8000 : 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  return { toast, showToast, clearToast };
}

export function Toast({ toast, onDismiss }) {
  const { t, tu } = useI18n();
  if (!toast) return null;

  const message = tu(toast.message);

  return (
    <div className={`toast toast-${toast.type}`} role="status">
      <span>{message}</span>
      <button className="toast-dismiss" type="button" onClick={onDismiss} aria-label={t('action.close')}>
        ×
      </button>
    </div>
  );
}
