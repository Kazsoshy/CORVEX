/**
 * Map legacy /credit-history URLs to /payment-history for BM, Sales, and OM ops.
 * Preserves detail id and query string (e.g. customerId).
 * Warehouse legacy paths stay handled by warehouseRoutes (dashboard redirect).
 */
export function getPaymentHistoryLegacyRedirect(pathname, search = '') {
  const qs = search && search !== '?' ? search : '';
  const rules = [
    [/^\/branch-manager\/credit-history(?:\/([^/]+))?$/, '/branch-manager/payment-history'],
    [/^\/sales\/credit-history(?:\/([^/]+))?$/, '/sales/payment-history'],
    [/^\/operating-manager\/operations\/credit-history(?:\/([^/]+))?$/, '/operating-manager/operations/payment-history'],
  ];
  for (const [pattern, base] of rules) {
    const match = pathname.match(pattern);
    if (!match) continue;
    const id = match[1] ? `/${match[1]}` : '';
    return `${base}${id}${qs}`;
  }
  return null;
}
