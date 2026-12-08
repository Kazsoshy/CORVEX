/**
 * Strip per-customer identity and coordinates from the shared /map payload
 * for org-scoped viewers (Operating Manager / Super Admin).
 * Keeps branch hubs, territory centers, and aggregate metrics only.
 */

function standingIsOverdue(account) {
  if (account?.paymentStatus === 'Overdue') return true;
  if (account?.hasOverdueInvoice) return true;
  return false;
}

function metricsFromAccounts(accounts) {
  const list = Array.isArray(accounts) ? accounts : [];
  const portfolioBalance = list.reduce((sum, a) => sum + (Number(a.balance) || 0), 0);
  const overdueExposure = list
    .filter((a) => standingIsOverdue(a))
    .reduce((sum, a) => sum + (Number(a.balance) || 0), 0);
  return {
    activeAccounts: list.length,
    portfolioBalance,
    overdueExposure,
    parPct: portfolioBalance > 0 ? (overdueExposure / portfolioBalance) * 100 : 0,
  };
}

/**
 * @param {object} data - Full BM map payload
 * @returns {object} Aggregate-only OM map payload
 */
export function stripMapPayloadForOrgViewer(data) {
  const accounts = Array.isArray(data?.accounts) ? data.accounts : [];
  const territories = Array.isArray(data?.territories) ? data.territories : [];
  const branches = Array.isArray(data?.branches) ? data.branches : [];

  const nextTerritories = territories.map((territory) => {
    const members = accounts.filter((account) => (
      territory.id != null && Number(account.territoryId) === Number(territory.id)
    ));
    const metrics = metricsFromAccounts(members);
    return {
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
      activeAccounts: metrics.activeAccounts,
      portfolioBalance: metrics.portfolioBalance,
      overdueExposure: metrics.overdueExposure,
      parPct: metrics.parPct,
    };
  });

  const nextBranches = branches.map((branch) => {
    const branchAccounts = accounts.filter((a) => Number(a.branchId) === Number(branch.id));
    const metrics = metricsFromAccounts(branchAccounts);
    const unassigned = branchAccounts.filter((a) => !a.territoryId);
    const unassignedMetrics = metricsFromAccounts(unassigned);
    return {
      id: branch.id,
      name: branch.name,
      lat: branch.lat ?? null,
      lng: branch.lng ?? null,
      address: branch.address || null,
      managerName: branch.managerName || null,
      activeAccounts: metrics.activeAccounts,
      portfolioBalance: metrics.portfolioBalance,
      overdueExposure: metrics.overdueExposure,
      parPct: metrics.parPct,
      unassignedAccounts: unassignedMetrics.activeAccounts,
      unassignedPortfolioBalance: unassignedMetrics.portfolioBalance,
      unassignedOverdueExposure: unassignedMetrics.overdueExposure,
    };
  });

  const summary = {
    ...(data?.summary || {}),
    customersOnMap: Number(data?.summary?.customersOnMap) || accounts.filter((a) => a.hasMapLocation).length,
    customersMissingLocation: Number(data?.summary?.customersMissingLocation) || 0,
    totalActiveCustomers: Number(data?.summary?.totalActiveCustomers)
      || (accounts.length + (Array.isArray(data?.accountsMissingLocation) ? data.accountsMissingLocation.length : 0)),
    privacy: 'org-aggregates',
  };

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
  return missing.some((account) => Boolean(account.customerName) || Boolean(account.customerCode));
}
