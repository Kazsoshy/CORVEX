const REPORTS_PAGE = '/operating-manager/reports';

/** Redirect entries for the retired per-tab report paths under `base`; `withRoot` also redirects `base` itself. */
function reportsRedirects(base, tabs, withRoot = false) {
  const entries = {};
  if (withRoot) entries[base] = { to: REPORTS_PAGE, title: 'Reports & Analytics' };
  for (const [segment, tab] of Object.entries(tabs)) {
    entries[`${base}/${segment}`] = {
      to: REPORTS_PAGE,
      title: 'Reports & Analytics',
      ...(tab ? { defaultParams: { tab } } : {}),
    };
  }
  return entries;
}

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
  // The report tab now lives only in ?tab= on the one page. `tab` is added only when the old URL has none.
  ...reportsRedirects('/operating-manager/reports', {
    collections: 'collection',
    collection: 'collection',
    sales: 'sales',
    inventory: 'inventory',
    delinquency: 'delinquency',
    'executive-summary': null,
  }),
  ...reportsRedirects('/operating-manager/operations/reports', {
    collections: 'collection',
    collection: 'collection',
    sales: 'sales',
    inventory: 'inventory',
    delinquency: 'delinquency',
    invoices: 'sales',
  }, true),
  // Retired Branch Performance hub / comparison → Reports Branch Comparison tab.
  '/operating-manager/branch-performance': {
    to: REPORTS_PAGE,
    title: 'Reports & Analytics',
    defaultParams: { tab: 'comparison' },
  },
  '/operating-manager/branch-performance/comparison': {
    to: REPORTS_PAGE,
    title: 'Reports & Analytics',
    defaultParams: { tab: 'comparison' },
  },
};

function stripTrailingSlash(pathname) {
  const clean = String(pathname || '').split('?')[0];
  return clean.length > 1 ? clean.replace(/\/+$/, '') : clean;
}

/** `{ to, title }` for a retired OM path, or null. */
export function getOmLegacyRedirectEntry(pathname) {
  const clean = stripTrailingSlash(pathname);
  if (OM_LEGACY_REDIRECTS[clean]) return OM_LEGACY_REDIRECTS[clean];
  // OM Field Operations / Field Activity Reports removed from OM surface → Alerts Escalated.
  if (
    clean.startsWith('/operating-manager/operations/field-operations')
    || clean.startsWith('/operating-manager/operations/field-activity-reports')
  ) {
    return {
      to: '/operating-manager/operations/alerts',
      title: 'Alerts & Exceptions',
      defaultStatus: 'Escalated',
    };
  }
  return null;
}

/** Redirect target for a retired OM path with its query string kept, or null. */
export function getOmLegacyRedirect(pathname, search = '') {
  const entry = getOmLegacyRedirectEntry(pathname);
  if (!entry) return null;
  const params = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  if (entry.defaultStatus && !params.get('status')) params.set('status', entry.defaultStatus);
  for (const [key, value] of Object.entries(entry.defaultParams || {})) {
    if (!params.get(key)) params.set(key, value);
  }
  const qs = params.toString();
  return qs ? `${entry.to}?${qs}` : entry.to;
}
