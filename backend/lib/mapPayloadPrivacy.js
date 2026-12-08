/**
 * Strip per-customer identity and coordinates from the shared /map payload
 * for org-scoped viewers (Operating Manager / Super Admin).
 * Keeps branch hubs, territory centers, and aggregate metrics only.
 */

/**
 * @param {object} data - Full BM map payload
 * @returns {object} Aggregate-only OM map payload
 */
export function stripMapPayloadForOrgViewer(data) {
  const territories = Array.isArray(data?.territories) ? data.territories : [];
  const branches = Array.isArray(data?.branches) ? data.branches : [];

  const nextTerritories = territories.map((territory) => ({
    id: territory.id,
    name: territory.name,
    coverageArea: territory.coverageArea || null,
    status: territory.status || 'Active',
    lat: territory.lat ?? null,
    lng: territory.lng ?? null,
    radiusMeters: territory.radiusMeters || 800,
    hasMapLocation: Boolean(territory.hasMapLocation),
    barangayCode: territory.barangayCode || null,
    barangayName: territory.barangayName || null,
    branchId: territory.branchId ?? null,
    branchName: territory.branchName || null,
    activeAccounts: Number(territory.activeAccounts) || 0,
    portfolioBalance: Number(territory.portfolioBalance) || 0,
    overdueExposure: Number(territory.overdueExposure) || 0,
    overdueAccounts: Number(territory.overdueAccounts) || 0,
    parPct: Number(territory.parPct) || 0,
  }));

  const nextBranches = branches.map((branch) => ({
    id: branch.id,
    name: branch.name,
    lat: branch.lat ?? null,
    lng: branch.lng ?? null,
    address: branch.address || null,
    managerName: branch.managerName || null,
    activeAccounts: Number(branch.activeAccounts) || 0,
    portfolioBalance: Number(branch.portfolioBalance) || 0,
    overdueExposure: Number(branch.overdueExposure) || 0,
    overdueAccounts: Number(branch.overdueAccounts) || 0,
    parPct: Number(branch.parPct) || 0,
    unassignedAccounts: Number(branch.unassignedAccounts) || 0,
    unassignedPortfolioBalance: Number(branch.unassignedPortfolioBalance) || 0,
    unassignedOverdueExposure: Number(branch.unassignedOverdueExposure) || 0,
  }));

  const summary = {
    ...(data?.summary || {}),
    customersOnMap: 0,
    customersMissingLocation: 0,
    totalActiveCustomers: Number(data?.summary?.portfolioAccounts)
      || Number(data?.summary?.totalActiveCustomers)
      || 0,
    privacy: 'org-aggregates',
  };

  // Keep branch/territory aggregates only — never customer rows from delinquency.
  const delinquency = data?.delinquency
    ? {
      asOf: data.delinquency.asOf,
      definition: data.delinquency.definition,
      summary: data.delinquency.summary,
      branches: data.delinquency.branches || [],
      territories: data.delinquency.territories || [],
      customers: [],
      customerById: {},
    }
    : undefined;

  return {
    period: data?.period,
    range: data?.range || null,
    branches: nextBranches,
    staff: { collectors: [], salesAgents: [] },
    accounts: [],
    accountsMissingLocation: [],
    visits: [],
    territories: nextTerritories,
    areaAssignments: [],
    summary,
    delinquency,
  };
}

/** True when a payload still contains customer identity or per-account pins. */
export function mapPayloadContainsCustomerPii(data) {
  const accounts = Array.isArray(data?.accounts) ? data.accounts : [];
  if (accounts.length) {
    return accounts.some((account) => (
      Boolean(account.customerName)
      || Boolean(account.customerCode)
      || (account.lat != null && account.lng != null)
      || Boolean(account.first_name)
      || Boolean(account.last_name)
    ));
  }
  const visits = Array.isArray(data?.visits) ? data.visits : [];
  if (visits.some((visit) => Boolean(visit.customerName) || Boolean(visit.customerCode))) {
    return true;
  }
  const missing = Array.isArray(data?.accountsMissingLocation) ? data.accountsMissingLocation : [];
  if (missing.some((account) => Boolean(account.customerName) || Boolean(account.customerCode))) {
    return true;
  }
  const delinquencyCustomers = Array.isArray(data?.delinquency?.customers)
    ? data.delinquency.customers
    : [];
  return delinquencyCustomers.length > 0
    || Object.keys(data?.delinquency?.customerById || {}).length > 0;
}
