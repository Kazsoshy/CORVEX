/**
 * Keep in sync with src/privacy/creditConsent.js when bumping consent text.
 */

export const CREDIT_CONSENT_VERSION = 'corvex-credit-consent-2026';

export const CREDIT_CONSENT_REQUIRED_MESSAGE =
  'Customer credit data consent is required before submitting a credit application.';

/**
 * Normalize consent fields from a request body.
 * @returns {{ acknowledged: boolean, version: string|null }}
 */
export function readCreditConsentInput(body = {}) {
  const rawAck = body.credit_consent_acknowledged
    ?? body.creditConsentAcknowledged
    ?? body.credit_consent_acknowledged_at;
  const acknowledged = Boolean(rawAck)
    || String(rawAck || '').toLowerCase() === 'true';
  const versionRaw = body.credit_consent_version ?? body.creditConsentVersion ?? null;
  const version = versionRaw != null && String(versionRaw).trim()
    ? String(versionRaw).trim().slice(0, 40)
    : null;
  return { acknowledged, version };
}

/**
 * @throws {{ status: number, message: string }}
 */
export function requireCreditConsent(body = {}) {
  const { acknowledged, version } = readCreditConsentInput(body);
  if (!acknowledged) {
    const err = new Error(CREDIT_CONSENT_REQUIRED_MESSAGE);
    err.status = 400;
    throw err;
  }
  return {
    acknowledged: true,
    version: version || CREDIT_CONSENT_VERSION,
  };
}

/**
 * Persist standing consent on the customer row (latest version acknowledged).
 */
export async function persistCustomerCreditConsent(client, customerId, version) {
  await client.query(
    `UPDATE customers
     SET credit_consent_acknowledged_at = CURRENT_TIMESTAMP,
         credit_consent_version = $2,
         updated_at = CURRENT_TIMESTAMP
     WHERE customer_id = $1`,
    [customerId, version || CREDIT_CONSENT_VERSION]
  );
}
