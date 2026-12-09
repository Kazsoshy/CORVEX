/**
 * Platform maintenance mode state and backend enforcement helpers.
 * Persisted in the existing system_settings table (setting_key = 'maintenance_mode').
 */

export const MAINTENANCE_SETTING_KEY = 'maintenance_mode';
export const DEFAULT_MAINTENANCE_MESSAGE =
  'CORVEX is currently undergoing scheduled maintenance. Please try again later.';

const CACHE_TTL_MS = 5000;
const MAX_MESSAGE_LENGTH = 300;

let cachedState = null;
let cacheExpiresAt = 0;

export function resetMaintenanceCache() {
  cachedState = null;
  cacheExpiresAt = 0;
}

export function sanitizeMaintenanceMessage(raw) {
  if (raw == null) return DEFAULT_MAINTENANCE_MESSAGE;
  const cleaned = String(raw)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, MAX_MESSAGE_LENGTH);
  return cleaned || DEFAULT_MAINTENANCE_MESSAGE;
}

export function parseMaintenanceSetting(rawValue, updatedAt = null) {
  const fallback = {
    enabled: false,
    message: DEFAULT_MAINTENANCE_MESSAGE,
    updatedAt: updatedAt ? new Date(updatedAt).toISOString() : null,
    updatedBy: null,
  };
  if (rawValue == null || rawValue === '') return fallback;

  if (typeof rawValue === 'boolean') {
    return { ...fallback, enabled: rawValue };
  }

  const trimmed = String(rawValue).trim();
  if (trimmed === 'true' || trimmed === 'false') {
    return { ...fallback, enabled: trimmed === 'true' };
  }

  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object') {
      return {
        enabled: Boolean(parsed.enabled),
        message: sanitizeMaintenanceMessage(parsed.message),
        updatedAt: parsed.updatedAt || fallback.updatedAt,
        updatedBy: parsed.updatedBy ? String(parsed.updatedBy).slice(0, 150) : null,
      };
    }
  } catch {
    // Fall back safely when stored value is malformed.
  }

  return fallback;
}

export async function getMaintenanceState(pool, { bypassCache = false } = {}) {
  const now = Date.now();
  if (!bypassCache && cachedState && now < cacheExpiresAt) {
    return cachedState;
  }

  if (!pool || typeof pool.query !== 'function') {
    return parseMaintenanceSetting(null);
  }

  try {
    const result = await pool.query(
      `SELECT setting_value, updated_at
       FROM system_settings
       WHERE setting_key = $1
       LIMIT 1`,
      [MAINTENANCE_SETTING_KEY]
    );
    const row = result.rows[0] || null;
    const state = parseMaintenanceSetting(row?.setting_value, row?.updated_at);
    cachedState = state;
    cacheExpiresAt = now + CACHE_TTL_MS;
    return state;
  } catch (err) {
    console.error('[MaintenanceMode] Failed to read state:', err.message);
    return cachedState || parseMaintenanceSetting(null);
  }
}

export async function setMaintenanceState(pool, { enabled, message, updatedBy = null } = {}) {
  const before = await getMaintenanceState(pool, { bypassCache: true });
  const next = {
    enabled: Boolean(enabled),
    message: message !== undefined
      ? sanitizeMaintenanceMessage(message)
      : before.message || DEFAULT_MAINTENANCE_MESSAGE,
    updatedAt: new Date().toISOString(),
    updatedBy: updatedBy ? String(updatedBy).trim().slice(0, 150) : null,
  };

  await pool.query(
    `INSERT INTO system_settings (setting_key, setting_value, updated_at)
     VALUES ($1, $2, CURRENT_TIMESTAMP)
     ON CONFLICT (setting_key)
     DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = CURRENT_TIMESTAMP`,
    [MAINTENANCE_SETTING_KEY, JSON.stringify(next)]
  );

  cachedState = next;
  cacheExpiresAt = Date.now() + CACHE_TTL_MS;
  return { before, after: next };
}

export function isMaintenanceExemptRequest(req) {
  if (req?.currentUser?.roleSlug === 'super_admin') {
    return true;
  }
  const url = String(req?.originalUrl || req?.url || '');
  if (req?.method === 'POST' && url.startsWith('/api/auth/logout')) {
    return true;
  }
  return false;
}

export function sendMaintenanceUnavailable(res, state) {
  const message = sanitizeMaintenanceMessage(state?.message);
  if (typeof res.setHeader === 'function') {
    res.setHeader('Retry-After', '300');
  }
  return res.status(503).json({
    success: false,
    code: 'MAINTENANCE_MODE',
    maintenanceMode: true,
    message,
  });
}
