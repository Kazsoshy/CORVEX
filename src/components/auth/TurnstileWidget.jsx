import { useEffect, useRef, useState } from 'react';
import { getAuthPublicConfig } from '../../api/authService.js';

const SCRIPT_ID = 'cf-turnstile-api';
const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

function loadTurnstileScript() {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.turnstile) return Promise.resolve(window.turnstile);
  const existing = document.getElementById(SCRIPT_ID);
  if (existing) {
    return new Promise((resolve) => {
      const check = () => {
        if (window.turnstile) resolve(window.turnstile);
        else setTimeout(check, 50);
      };
      check();
    });
  }
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.id = SCRIPT_ID;
    script.src = SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(window.turnstile || null);
    script.onerror = () => reject(new Error('Failed to load Cloudflare Turnstile.'));
    document.head.appendChild(script);
  });
}

/**
 * Cloudflare Turnstile widget. Renders only when the API reports Turnstile enabled.
 * Bump `resetKey` after a failed submit to force a fresh challenge.
 */
export function TurnstileWidget({ onToken, onExpire, resetKey = 0, className = '' }) {
  const hostRef = useRef(null);
  const widgetIdRef = useRef(null);
  const onTokenRef = useRef(onToken);
  const onExpireRef = useRef(onExpire);
  const [siteKey, setSiteKey] = useState(null);
  const [enabled, setEnabled] = useState(false);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    onTokenRef.current = onToken;
    onExpireRef.current = onExpire;
  }, [onToken, onExpire]);

  useEffect(() => {
    let cancelled = false;
    getAuthPublicConfig()
      .then((cfg) => {
        if (cancelled) return;
        const turnstile = cfg?.turnstile;
        setEnabled(Boolean(turnstile?.enabled && turnstile?.siteKey));
        setSiteKey(turnstile?.siteKey || null);
      })
      .catch(() => {
        if (!cancelled) {
          setEnabled(false);
          setSiteKey(null);
        }
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!enabled || !siteKey || !hostRef.current) return undefined;
    let cancelled = false;

    loadTurnstileScript()
      .then((turnstile) => {
        if (cancelled || !turnstile || !hostRef.current) return;
        if (widgetIdRef.current != null) {
          try { turnstile.remove(widgetIdRef.current); } catch { /* ignore */ }
          widgetIdRef.current = null;
        }
        hostRef.current.innerHTML = '';
        widgetIdRef.current = turnstile.render(hostRef.current, {
          sitekey: siteKey,
          theme: 'light',
          callback: (token) => onTokenRef.current?.(token || ''),
          'expired-callback': () => {
            onTokenRef.current?.('');
            onExpireRef.current?.();
          },
          'error-callback': () => {
            onTokenRef.current?.('');
            setLoadError('Security check failed to load. Refresh the page.');
          },
        });
      })
      .catch(() => {
        if (!cancelled) setLoadError('Security check unavailable. Refresh the page.');
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current != null && window.turnstile) {
        try { window.turnstile.remove(widgetIdRef.current); } catch { /* ignore */ }
        widgetIdRef.current = null;
      }
    };
  }, [enabled, siteKey, resetKey]);

  if (!enabled) return null;

  return (
    <div className={`login-turnstile ${className}`.trim()}>
      <div ref={hostRef} className="login-turnstile__host" />
      {loadError ? (
        <p className="login-error-message" role="alert">{loadError}</p>
      ) : null}
    </div>
  );
}

let cachedRequired = null;

export async function isTurnstileRequired() {
  if (cachedRequired != null) return cachedRequired;
  try {
    const cfg = await getAuthPublicConfig();
    cachedRequired = Boolean(cfg?.turnstile?.enabled && cfg?.turnstile?.siteKey);
  } catch {
    cachedRequired = false;
  }
  return cachedRequired;
}
