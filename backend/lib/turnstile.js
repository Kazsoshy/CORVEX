/**
 * Cloudflare Turnstile helpers for login / forgot-password bot checks.
 * Enabled only when both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are set.
 */

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export function getTurnstileSiteKey() {
  const key = String(process.env.TURNSTILE_SITE_KEY || '').trim();
  return key || null;
}

export function getTurnstileSecretKey() {
  const key = String(process.env.TURNSTILE_SECRET_KEY || '').trim();
  return key || null;
}

/** True when both public and secret keys are configured. */
export function isTurnstileEnabled() {
  return Boolean(getTurnstileSiteKey() && getTurnstileSecretKey());
}

/**
 * Verify a Turnstile response token with Cloudflare.
 * @param {string} token
 * @param {string} [remoteIp]
 * @returns {Promise<{ ok: true } | { ok: false, message: string }>}
 */
export async function verifyTurnstileToken(token, remoteIp) {
  if (!isTurnstileEnabled()) {
    return { ok: true };
  }

  const response = String(token || '').trim();
  if (!response) {
    return { ok: false, message: 'Complete the security check before continuing.' };
  }

  const body = new URLSearchParams();
  body.set('secret', getTurnstileSecretKey());
  body.set('response', response);
  if (remoteIp) body.set('remoteip', String(remoteIp));

  let payload;
  try {
    const res = await fetch(SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    payload = await res.json();
  } catch (err) {
    console.error('[Turnstile] siteverify failed:', err.message);
    return { ok: false, message: 'Security check could not be verified. Try again.' };
  }

  if (payload?.success === true) {
    return { ok: true };
  }

  const codes = Array.isArray(payload?.['error-codes']) ? payload['error-codes'] : [];
  console.warn('[Turnstile] verification rejected:', codes.join(', ') || 'unknown');
  return { ok: false, message: 'Security check failed. Refresh and try again.' };
}
