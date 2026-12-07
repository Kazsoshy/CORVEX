/**
 * Retired Operating Manager URLs that now redirect to an existing page (query params kept).
 * Pure helpers so route resolution and tests can share one table.
 */
export const OM_LEGACY_REDIRECTS = {
  // Old OM "Alerts Center" -> the full Alerts & Exceptions desk.
  '/operating-manager/alerts': {
    to: '/operating-manager/operations/alerts',
    title: 'Alerts & Exceptions',
  },
};

function stripTrailingSlash(pathname) {
  const clean = String(pathname || '').split('?')[0];
  return clean.length > 1 ? clean.replace(/\/+$/, '') : clean;
}

/** `{ to, title }` for a retired OM path, or null. */
export function getOmLegacyRedirectEntry(pathname) {
  return OM_LEGACY_REDIRECTS[stripTrailingSlash(pathname)] ?? null;
}

/** Redirect target for a retired OM path with its query string kept, or null. */
export function getOmLegacyRedirect(pathname, search = '') {
  const entry = getOmLegacyRedirectEntry(pathname);
  if (!entry) return null;
  const qs = String(search || '');
  if (!qs || qs === '?') return entry.to;
  return `${entry.to}${qs.startsWith('?') ? qs : `?${qs}`}`;
}
