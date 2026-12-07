/**
 * Operating Manager "Payments & Ledger" tab shell routes.
 * One sidebar link, three tabs; the active tab lives in the URL (?tab=).
 * The old list URLs stay reachable and redirect here (query params preserved).
 */

export const OM_LEDGER_PATH = '/operating-manager/ledger';
export const BM_LEDGER_PATH = '/branch-manager/ledger';

export const LEDGER_TABS = [
  { key: 'payments', label: 'Payments' },
  { key: 'receipts', label: 'Receipts' },
  { key: 'sales', label: 'Sales History' },
];

export const DEFAULT_LEDGER_TAB = 'payments';

/** Old OM list routes -> the tab that now hosts them. Detail routes are NOT listed. */
const LEGACY_LIST_TABS = {
  '/operating-manager/operations/payment-history': 'payments',
  '/operating-manager/operations/credit-history': 'payments',
  '/operating-manager/digital-receipts': 'receipts',
  '/operating-manager/sales-history': 'sales',
};

export function normalizeLedgerTab(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  return LEDGER_TABS.some((tab) => tab.key === value) ? value : DEFAULT_LEDGER_TAB;
}

function stripTrailingSlash(pathname) {
  const clean = String(pathname || '').split('?')[0];
  return clean.length > 1 ? clean.replace(/\/+$/, '') : clean;
}

/** Tab for an old OM list path, or null when the path is not an old ledger list route. */
export function getLedgerLegacyTab(pathname) {
  return LEGACY_LIST_TABS[stripTrailingSlash(pathname)] ?? null;
}

/**
 * Build `/operating-manager/ledger?tab=<tab>&...rest`.
 * `search` may be a "?a=b" string, a "a=b" string, or URLSearchParams; any `tab` in it is replaced.
 */
export function buildLedgerUrl(tab, search = '', basePath = OM_LEDGER_PATH) {
  const incoming = new URLSearchParams(search instanceof URLSearchParams ? search : String(search || ''));
  incoming.delete('tab');
  const params = new URLSearchParams();
  params.set('tab', normalizeLedgerTab(tab));
  incoming.forEach((value, key) => params.append(key, value));
  return `${basePath}?${params.toString()}`;
}

/** Redirect target for an old list URL (query kept), or null when `pathname` is not one. */
export function getOmLedgerLegacyRedirect(pathname, search = '') {
  const tab = getLedgerLegacyTab(pathname);
  return tab ? buildLedgerUrl(tab, search) : null;
}

/** Query string (no `tab`) of the current ledger URL, e.g. "?status=Paid". */
export function ledgerQueryWithoutTab(search = '') {
  const params = new URLSearchParams(String(search || ''));
  params.delete('tab');
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

/** True for the paths where the single "Payments & Ledger" nav link should be highlighted. */
export function isLedgerPath(pathname) {
  const path = stripTrailingSlash(pathname);
  return path === OM_LEDGER_PATH
    || path.startsWith('/operating-manager/operations/payment-history')
    || path.startsWith('/operating-manager/operations/credit-history')
    || path.startsWith('/operating-manager/sales-history')
    || path === '/operating-manager/digital-receipts';
}
