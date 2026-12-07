/**
 * Retired Operating Manager URLs that now redirect to an existing page (query params kept).
 * Pure helpers so route resolution and tests can share one table.
 */
export const OM_LEGACY_REDIRECTS = {
  // Old OM "Alerts Center" -> the full Alerts & Exceptions desk.
  '/operating-manager/alerts': {
    to: '/operating-manager/operations/alerts',
    title: 'Alerts & Exceptions',
    // The retired page opened on Escalated. Add it when the old URL has no status.
    defaultStatus: 'Escalated',
  },
  // Retired Administration dashboard -> the one Operating Dashboard (bookmarks keep working).
  '/operating-manager/admin/dashboard': {
    to: '/operating-manager/dashboard',
    title: 'Operating Dashboard',
  },
  '/admin/dashboard': {
    to: '/operating-manager/dashboard',
    title: 'Operating Dashboard',
  },
  // Retired System Reports (a small subset of Reports & Analytics) -> Reports & Analytics.
  '/operating-manager/admin/reports': {
    to: '/operating-manager/reports',
    title: 'Reports & Analytics',
  },
  '/admin/reports': {
    to: '/operating-manager/reports',
    title: 'Reports & Analytics',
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
  const params = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  if (entry.defaultStatus && !params.get('status')) params.set('status', entry.defaultStatus);
  const qs = params.toString();
  return qs ? `${entry.to}?${qs}` : entry.to;
}
