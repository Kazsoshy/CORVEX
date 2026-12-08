import { formatCurrency } from './formatters.js';
import { paymentStanding } from './customerStanding.js';
import { branchMarkerColor, hasCoords } from './branchLeafletLayers.js';

export const NETWORK_MAP_MODES = [
  { key: 'coverage', label: 'Territory coverage' },
  { key: 'risk', label: 'Overdue exposure' },
];

export function defaultNetworkModeForPage(pageType) {
  if (pageType === 'leafletDelinquency') return 'risk';
  return 'coverage';
}

function matchesBranch(item, branchId) {
  if (!branchId || branchId === 'all') return true;
  return Number(item?.branchId ?? item?.id) === Number(branchId);
}

function standingOf(account) {
  return paymentStanding(account);
}

function convexHull(points) {
  const pts = points
    .map((p) => [Number(p[1]), Number(p[0])])
    .filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts.map(([lng, lat]) => [lat, lng]);

  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i -= 1) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper).map(([lng, lat]) => [lat, lng]);
}

function centroid(points) {
  const sum = points.reduce(
    (acc, p) => ({ lat: acc.lat + Number(p[0]), lng: acc.lng + Number(p[1]) }),
    { lat: 0, lng: 0 }
  );
  return [sum.lat / points.length, sum.lng / points.length];
}

function haversineMeters(a, b) {
  const toRad = (n) => (n * Math.PI) / 180;
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const lat1 = toRad(a[0]);
  const lat2 = toRad(b[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

function coverRadius(points, center) {
  if (points.length <= 1) return 280;
  const farthest = points.reduce((max, p) => Math.max(max, haversineMeters(center, p)), 0);
  return Math.min(1400, Math.max(280, farthest * 1.15));
}

function riskColor(parPct) {
  if (parPct >= 20) return '#b91c1c';
  if (parPct >= 10) return '#d97706';
  if (parPct > 0) return '#ca8a04';
  return '#2A9B6A';
}

function coverageColor(index) {
  const colors = ['#153450', '#1A629E', '#0e7490', '#1d4ed8', '#0369a1', '#334155'];
  return colors[index % colors.length];
}

function territoryMetrics(members) {
  const portfolioBalance = members.reduce((sum, a) => sum + (Number(a.balance) || 0), 0);
  const overdueExposure = members
    .filter((a) => standingOf(a) === 'Overdue')
    .reduce((sum, a) => sum + (Number(a.balance) || 0), 0);
  const parPct = portfolioBalance > 0 ? (overdueExposure / portfolioBalance) * 100 : 0;
  return {
    activeAccounts: members.length,
    portfolioBalance,
    overdueExposure,
    parPct,
  };
}

function statusFromPar(parPct, territoryStatus) {
  if (String(territoryStatus || '').toLowerCase() !== 'active') return territoryStatus || 'Inactive';
  if (parPct >= 20) return 'High Risk';
  if (parPct >= 10) return 'Medium Risk';
  if (parPct > 0) return 'Low Risk';
  return 'Healthy';
}

export const NETWORK_RISK_LEGEND = [
  { color: '#2A9B6A', label: 'Healthy: 0% PAR' },
  { color: '#ca8a04', label: 'Low Risk: 0.1% – 9.9% PAR' },
  { color: '#d97706', label: 'Medium Risk (Watch): 10% – 19.9% PAR' },
  { color: '#b91c1c', label: 'High Risk: 20%+ PAR' },
];

export const NETWORK_COVERAGE_LEGEND = [
  { color: '#153450', label: 'Branch Hub', shape: 'hub' },
  { color: '#1A629E', label: 'Territory Boundary', shape: 'boundary' },
  { color: '#0e7490', label: 'Account Cluster', shape: 'cluster' },
];

function searchHaystack(values, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return values.some((value) => String(value || '').toLowerCase().includes(q));
}

/**
 * Executive Network Map overlays for Operating Manager.
 * Modes: coverage | risk — no customer pins, no daily staff routes.
 */
export function buildOrgNetworkMapView({
  payload,
  mode = 'coverage',
  branchId = 'all',
  search = '',
  onBranchSelect,
  zoomedOut = true,
}) {
  const resolvedMode = mode === 'risk' ? 'risk' : 'coverage';
  const allBranches = payload?.branches || [];
  const branches = allBranches.filter((branch) => matchesBranch(branch, branchId));
  const allAccounts = payload?.accounts || [];
  const allTerritories = payload?.territories || [];

  const branchColorIndex = new Map();
  allBranches.forEach((branch, index) => {
    branchColorIndex.set(Number(branch.id), index);
  });

  const markers = [];
  const circles = [];
  const polygons = [];
  const bounds = [];
  const legend = [];

  const branchSummaries = branches.map((branch) => {
    const branchAccounts = allAccounts.filter((a) => Number(a.branchId) === Number(branch.id));
    const branchTerritories = allTerritories.filter((t) => Number(t.branchId) === Number(branch.id));
    const metrics = territoryMetrics(branchAccounts);
    const color = branchMarkerColor(branchColorIndex.get(Number(branch.id)) ?? 0);
    return {
      id: branch.id,
      name: branch.name,
      managerName: branch.managerName || branch.manager_name || null,
      lat: branch.lat,
      lng: branch.lng,
      address: branch.address || null,
      color,
      accounts: metrics.activeAccounts,
      overdueExposure: metrics.overdueExposure,
      portfolioBalance: metrics.portfolioBalance,
      parPct: metrics.parPct,
      territoryCount: branchTerritories.length,
    };
  });

  const filteredTerritories = allTerritories.filter((territory) => {
    if (!matchesBranch(territory, branchId)) return false;
    return searchHaystack(
      [territory.name, territory.barangayName, territory.branchName, territory.coverageArea],
      search
    );
  });

  const searchMatchedBranches = branches.filter((branch) => searchHaystack(
    [branch.name, branch.address, branch.managerName, branch.manager_name],
    search
  ));

  filteredTerritories.forEach((territory, index) => {
    const members = allAccounts.filter((account) => (
      territory.id
      && Number(account.territoryId) === Number(territory.id)
      && matchesBranch(account, branchId)
    ));
    const metrics = territoryMetrics(members);
    const color = resolvedMode === 'risk'
      ? riskColor(metrics.parPct)
      : coverageColor(index);

    const popup = [
      territory.name,
      territory.barangayName ? `Barangay: ${territory.barangayName}` : null,
      territory.branchName ? `Branch: ${territory.branchName}` : null,
      `${metrics.activeAccounts} active accounts`,
      `Portfolio: ${formatCurrency(metrics.portfolioBalance)}`,
      `Overdue: ${formatCurrency(metrics.overdueExposure)}`,
      `PAR: ${metrics.parPct.toFixed(1)}%`,
    ].filter(Boolean).join(' · ');

    let center = null;
    if (territory.hasMapLocation && hasCoords(territory.lat, territory.lng)) {
      center = [territory.lat, territory.lng];
      circles.push({
        id: `net-territory-${territory.id}`,
        center,
        radius: Number(territory.radiusMeters) || 800,
        color,
        fillColor: color,
        fillOpacity: resolvedMode === 'risk' ? 0.28 : 0.16,
        weight: 1.5,
        popup,
      });
    } else if (members.length) {
      const points = members.map((a) => [a.lat, a.lng]);
      center = centroid(points);
      const hull = convexHull(points);
      if (hull.length >= 3) {
        polygons.push({
          id: `net-territory-poly-${territory.id}`,
          positions: hull,
          color,
          fillColor: color,
          fillOpacity: resolvedMode === 'risk' ? 0.26 : 0.14,
          weight: 1.5,
          popup,
        });
      } else {
        circles.push({
          id: `net-territory-fallback-${territory.id}`,
          center,
          radius: coverRadius(points, center),
          color,
          fillColor: color,
          fillOpacity: resolvedMode === 'risk' ? 0.22 : 0.12,
          popup,
        });
      }
    }

    if (center) {
      bounds.push(center);
      if (zoomedOut || branchId === 'all') {
        markers.push({
          id: `net-cluster-${territory.id}`,
          position: center,
          label: String(metrics.activeAccounts || 0),
          color,
          iconSize: metrics.activeAccounts >= 20 ? 34 : 28,
          popup,
        });
      }
    }
  });

  const hubs = (search.trim() ? searchMatchedBranches : branches).filter((branch) => (
    hasCoords(branch.lat, branch.lng)
  ));

  hubs.forEach((branch) => {
    const summary = branchSummaries.find((row) => Number(row.id) === Number(branch.id));
    const color = summary?.color || branchMarkerColor(0);
    const label = String(branch.name || 'B')
      .replace(/\s*Branch\s*/i, '')
      .trim()
      .slice(0, 2)
      .toUpperCase() || 'B';
    markers.push({
      id: `net-hub-${branch.id}`,
      position: [branch.lat, branch.lng],
      label,
      color,
      iconSize: 40,
      selected: true,
      popup: [
        branch.name,
        `Manager: ${String(summary?.managerName || branch.managerName || '').trim() || 'No manager assigned'}`,
        summary ? `${summary.territoryCount} territories` : null,
        summary ? `Overdue amount: ${formatCurrency(summary.overdueExposure)}` : null,
      ].filter(Boolean).join(' · '),
      onClick: onBranchSelect
        ? () => onBranchSelect(summary || {
          id: branch.id,
          name: branch.name,
          managerName: branch.managerName || null,
          color,
          overdueExposure: 0,
          territoryCount: 0,
        })
        : undefined,
    });
    bounds.push([branch.lat, branch.lng]);
  });

  if (resolvedMode === 'risk') {
    legend.push(...NETWORK_RISK_LEGEND);
  } else {
    legend.push(...NETWORK_COVERAGE_LEGEND);
  }

  const tableRows = [];
  const territorySource = allTerritories.filter((t) => matchesBranch(t, branchId));
  territorySource.forEach((territory) => {
    const members = allAccounts.filter((account) => (
      territory.id && Number(account.territoryId) === Number(territory.id)
    ));
    if (search.trim() && !searchHaystack(
      [territory.name, territory.barangayName, territory.branchName, territory.coverageArea],
      search
    )) {
      return;
    }
    const metrics = territoryMetrics(members);
    const branchMeta = branchSummaries.find((row) => Number(row.id) === Number(territory.branchId));
    tableRows.push({
      id: `row-${territory.branchId}-${territory.id}`,
      branchId: territory.branchId,
      branchName: territory.branchName || '—',
      managerName: branchMeta?.managerName || null,
      territoryId: territory.id,
      territoryName: territory.name || '—',
      activeAccounts: metrics.activeAccounts,
      portfolioBalance: metrics.portfolioBalance,
      overdueExposure: metrics.overdueExposure,
      parPct: metrics.parPct,
      status: statusFromPar(metrics.parPct, territory.status),
    });
  });

  // Include branches that have accounts but no territory assignment under an Unassigned row.
  branches.forEach((branch) => {
    const unassigned = allAccounts.filter((account) => (
      Number(account.branchId) === Number(branch.id) && !account.territoryId
    ));
    if (!unassigned.length) return;
    if (search.trim() && !searchHaystack([branch.name, 'Unassigned'], search)) return;
    const metrics = territoryMetrics(unassigned);
    const branchMeta = branchSummaries.find((row) => Number(row.id) === Number(branch.id));
    tableRows.push({
      id: `row-${branch.id}-unassigned`,
      branchId: branch.id,
      branchName: branch.name,
      managerName: branchMeta?.managerName || branch.managerName || null,
      territoryId: null,
      territoryName: 'Unassigned',
      activeAccounts: metrics.activeAccounts,
      portfolioBalance: metrics.portfolioBalance,
      overdueExposure: metrics.overdueExposure,
      parPct: metrics.parPct,
      status: statusFromPar(metrics.parPct, 'Active'),
    });
  });

  return {
    mode: resolvedMode,
    markers,
    circles,
    polygons,
    polylines: [],
    legend,
    bounds,
    branchSummary: branchSummaries,
    tableRows,
    emptyMessage: !markers.length && !circles.length && !polygons.length
      ? 'No branch hubs or territories match this view. Widen the branch filter or clear search.'
      : null,
  };
}

export function sortNetworkTableRows(rows, sortKey, sortDir) {
  const dir = sortDir === 'asc' ? 1 : -1;
  const copy = [...rows];
  copy.sort((a, b) => {
    const av = a[sortKey];
    const bv = b[sortKey];
    if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
    return String(av || '').localeCompare(String(bv || ''), undefined, { sensitivity: 'base' }) * dir;
  });
  return copy;
}
