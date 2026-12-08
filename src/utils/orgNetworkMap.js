import { formatCurrency } from './formatters.js';
import { paymentStanding } from './customerStanding.js';
import { branchMarkerColor, hasCoords } from './branchLeafletLayers.js';

export const NETWORK_MAP_MODES = [
  { key: 'coverage', label: 'Territory coverage' },
  { key: 'risk', label: 'Overdue exposure' },
];

export const PAR_NO_DATA_COLOR = '#94a3b8';
export const PAR_SCALE_LOW = '#fde68a';
export const PAR_SCALE_HIGH = '#b91c1c';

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

function coverageColor(index) {
  const colors = ['#153450', '#1A629E', '#0e7490', '#1d4ed8', '#0369a1', '#334155'];
  return colors[index % colors.length];
}

function hexToRgb(hex) {
  const raw = String(hex || '').replace('#', '');
  if (raw.length !== 6) return { r: 148, g: 163, b: 184 };
  return {
    r: Number.parseInt(raw.slice(0, 2), 16),
    g: Number.parseInt(raw.slice(2, 4), 16),
    b: Number.parseInt(raw.slice(4, 6), 16),
  };
}

function rgbToHex({ r, g, b }) {
  const to = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

/** Continuous single-hue PAR fill. Zero portfolio → neutral gray. */
export function parFillColor(parPct, minPar, maxPar, hasPortfolio) {
  if (!hasPortfolio) return PAR_NO_DATA_COLOR;
  const low = hexToRgb(PAR_SCALE_LOW);
  const high = hexToRgb(PAR_SCALE_HIGH);
  let t = 0;
  if (Number.isFinite(maxPar) && Number.isFinite(minPar) && maxPar > minPar) {
    t = Math.min(1, Math.max(0, (Number(parPct) - minPar) / (maxPar - minPar)));
  } else if (Number(parPct) > 0) {
    t = 1;
  }
  return rgbToHex({
    r: low.r + (high.r - low.r) * t,
    g: low.g + (high.g - low.g) * t,
    b: low.b + (high.b - low.b) * t,
  });
}

export function formatParLabel(parPct, portfolioBalance) {
  if (!(Number(portfolioBalance) > 0)) return 'No data';
  return `${Number(parPct || 0).toFixed(1)}%`;
}

function territoryMetricsFromMembers(members) {
  // Prefer installment portfolio / overdue remainders from the shared Delinquency loader.
  const portfolioBalance = members.reduce(
    (sum, a) => sum + (Number(a.installmentPortfolio ?? a.balance) || 0),
    0
  );
  const overdueExposure = members
    .filter((a) => standingOf(a) === 'Overdue')
    .reduce((sum, a) => sum + (Number(a.installmentOverdueAmount ?? a.balance) || 0), 0);
  const parPct = portfolioBalance > 0 ? (overdueExposure / portfolioBalance) * 100 : 0;
  return {
    activeAccounts: members.length,
    portfolioBalance,
    overdueExposure,
    parPct,
    hasPortfolio: portfolioBalance > 0,
  };
}

function territoryMetricsFromPayload(territory, members) {
  if (
    territory
    && (
      territory.activeAccounts != null
      || territory.portfolioBalance != null
      || territory.overdueExposure != null
    )
  ) {
    const portfolioBalance = Number(territory.portfolioBalance) || 0;
    const overdueExposure = Number(territory.overdueExposure) || 0;
    const activeAccounts = Number(territory.activeAccounts);
    return {
      activeAccounts: Number.isFinite(activeAccounts) ? activeAccounts : members.length,
      portfolioBalance,
      overdueExposure,
      parPct: portfolioBalance > 0 ? (overdueExposure / portfolioBalance) * 100 : 0,
      hasPortfolio: portfolioBalance > 0,
    };
  }
  return territoryMetricsFromMembers(members);
}

/** Unique short hub labels (e.g. DC, DO, GS) derived from branch names. */
export function uniqueHubLabels(branches) {
  const used = new Set();
  return (branches || []).map((branch) => {
    const cleaned = String(branch?.name || 'B')
      .replace(/\bbranch\b/gi, ' ')
      .replace(/[^A-Za-z0-9\s]/g, ' ')
      .trim();
    const words = cleaned.split(/\s+/).filter(Boolean);
    let base = words.map((w) => w[0]).join('').slice(0, 2).toUpperCase();
    if (base.length < 2) {
      base = cleaned.replace(/\s+/g, '').slice(0, 2).toUpperCase() || 'B';
    }
    let label = base;
    let n = 2;
    while (used.has(label)) {
      const longer = cleaned.replace(/\s+/g, '').slice(0, n).toUpperCase();
      label = longer && !used.has(longer) ? longer : `${base}${n - 1}`;
      n += 1;
    }
    used.add(label);
    return { id: branch.id, label };
  });
}

export const NETWORK_COVERAGE_LEGEND = [
  { color: '#153450', label: 'Branch hub', shape: 'hub' },
  { color: '#1A629E', label: 'Territory boundary', shape: 'boundary' },
  { color: '#0e7490', label: 'Account cluster', shape: 'cluster' },
];

/** @deprecated Named risk bands removed — kept empty so old imports do not crash. */
export const NETWORK_RISK_LEGEND = [];

function searchHaystack(values, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return values.some((value) => String(value || '').toLowerCase().includes(q));
}

/**
 * Executive Network Map overlays for Operating Manager.
 * Modes: coverage | risk — no customer pins, no daily staff routes.
 * Prefers server-side territory aggregates when accounts[] is empty (OM privacy strip).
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
  const hubLabelMap = new Map(uniqueHubLabels(allBranches).map((row) => [String(row.id), row.label]));

  const markers = [];
  const circles = [];
  const polygons = [];
  const bounds = [];
  const legend = [];

  const branchColorIndex = new Map();
  allBranches.forEach((branch, index) => {
    branchColorIndex.set(Number(branch.id), index);
  });

  const branchSummaries = branches.map((branch) => {
    const branchAccounts = allAccounts.filter((a) => Number(a.branchId) === Number(branch.id));
    const branchTerritories = allTerritories.filter((t) => Number(t.branchId) === Number(branch.id));
    let metrics;
    if (branchAccounts.length) {
      metrics = territoryMetricsFromMembers(branchAccounts);
    } else if (branch.activeAccounts != null || branch.portfolioBalance != null) {
      const portfolioBalance = Number(branch.portfolioBalance) || 0;
      const overdueExposure = Number(branch.overdueExposure) || 0;
      metrics = {
        activeAccounts: Number(branch.activeAccounts) || 0,
        portfolioBalance,
        overdueExposure,
        parPct: portfolioBalance > 0 ? (overdueExposure / portfolioBalance) * 100 : 0,
        hasPortfolio: portfolioBalance > 0,
      };
    } else {
      metrics = branchTerritories.reduce((acc, territory) => {
        const m = territoryMetricsFromPayload(territory, []);
        return {
          activeAccounts: acc.activeAccounts + m.activeAccounts,
          portfolioBalance: acc.portfolioBalance + m.portfolioBalance,
          overdueExposure: acc.overdueExposure + m.overdueExposure,
          parPct: 0,
          hasPortfolio: acc.hasPortfolio || m.hasPortfolio,
        };
      }, {
        activeAccounts: 0,
        portfolioBalance: 0,
        overdueExposure: 0,
        parPct: 0,
        hasPortfolio: false,
      });
      metrics.parPct = metrics.portfolioBalance > 0
        ? (metrics.overdueExposure / metrics.portfolioBalance) * 100
        : 0;
    }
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
      hasPortfolio: metrics.hasPortfolio,
      territoryCount: branchTerritories.length,
      hubLabel: hubLabelMap.get(String(branch.id)) || 'B',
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

  const territoryMetricRows = filteredTerritories.map((territory) => {
    const members = allAccounts.filter((account) => (
      territory.id
      && Number(account.territoryId) === Number(territory.id)
      && matchesBranch(account, branchId)
    ));
    return {
      territory,
      members,
      metrics: territoryMetricsFromPayload(territory, members),
    };
  });

  const parValues = territoryMetricRows
    .filter((row) => row.metrics.hasPortfolio)
    .map((row) => row.metrics.parPct);
  const minPar = parValues.length ? Math.min(...parValues) : 0;
  const maxPar = parValues.length ? Math.max(...parValues) : 0;

  territoryMetricRows.forEach((row, index) => {
    const { territory, members, metrics } = row;
    const color = resolvedMode === 'risk'
      ? parFillColor(metrics.parPct, minPar, maxPar, metrics.hasPortfolio)
      : coverageColor(index);

    const popup = [
      territory.name,
      territory.barangayName ? `Barangay: ${territory.barangayName}` : null,
      territory.branchName ? `Branch: ${territory.branchName}` : null,
      `${metrics.activeAccounts} active accounts`,
      `Portfolio: ${formatCurrency(metrics.portfolioBalance)}`,
      `Overdue: ${formatCurrency(metrics.overdueExposure)}`,
      `PAR: ${formatParLabel(metrics.parPct, metrics.portfolioBalance)}`,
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
        fillOpacity: resolvedMode === 'risk' ? 0.32 : 0.16,
        weight: 2,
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
          fillOpacity: resolvedMode === 'risk' ? 0.28 : 0.14,
          weight: 2,
          popup,
        });
      } else {
        circles.push({
          id: `net-territory-fallback-${territory.id}`,
          center,
          radius: coverRadius(points, center),
          color,
          fillColor: color,
          fillOpacity: resolvedMode === 'risk' ? 0.24 : 0.12,
          weight: 2,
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
          cluster: false,
          zIndexOffset: 200,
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
    const label = summary?.hubLabel || hubLabelMap.get(String(branch.id)) || 'B';
    markers.push({
      id: `net-hub-${branch.id}`,
      position: [branch.lat, branch.lng],
      label,
      color,
      iconSize: 40,
      selected: true,
      title: branch.name,
      ariaLabel: branch.name,
      cluster: false,
      zIndexOffset: 1000,
      popup: [
        branch.name,
        `Manager: ${String(summary?.managerName || branch.managerName || '').trim() || 'No manager assigned'}`,
        summary ? `${summary.territoryCount} territories` : null,
        summary ? `Overdue amount: ${formatCurrency(summary.overdueExposure)}` : null,
        summary ? `PAR: ${formatParLabel(summary.parPct, summary.portfolioBalance)}` : null,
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
    legend.push({
      color: PAR_SCALE_LOW,
      label: parValues.length
        ? `PAR ${minPar.toFixed(1)}% – ${maxPar.toFixed(1)}%`
        : 'PAR scale',
      shape: 'boundary',
    });
    legend.push({
      color: PAR_SCALE_HIGH,
      label: 'Higher PAR',
      shape: 'boundary',
    });
    legend.push({
      color: PAR_NO_DATA_COLOR,
      label: 'No data',
      shape: 'boundary',
    });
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
    const metrics = territoryMetricsFromPayload(territory, members);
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
      hasPortfolio: metrics.hasPortfolio,
      parLabel: formatParLabel(metrics.parPct, metrics.portfolioBalance),
    });
  });

  branches.forEach((branch) => {
    const unassignedMembers = allAccounts.filter((account) => (
      Number(account.branchId) === Number(branch.id) && !account.territoryId
    ));
    const unassignedFromBranch = Number(branch.unassignedAccounts) || 0;
    if (!unassignedMembers.length && unassignedFromBranch <= 0) return;
    if (search.trim() && !searchHaystack([branch.name, 'Unassigned'], search)) return;
    const metrics = unassignedMembers.length
      ? territoryMetricsFromMembers(unassignedMembers)
      : {
        activeAccounts: unassignedFromBranch,
        portfolioBalance: Number(branch.unassignedPortfolioBalance) || 0,
        overdueExposure: Number(branch.unassignedOverdueExposure) || 0,
        parPct: 0,
        hasPortfolio: Number(branch.unassignedPortfolioBalance) > 0,
      };
    if (!(metrics.portfolioBalance > 0) && metrics.activeAccounts > 0) {
      metrics.parPct = 0;
      metrics.hasPortfolio = false;
    } else if (metrics.portfolioBalance > 0) {
      metrics.parPct = (metrics.overdueExposure / metrics.portfolioBalance) * 100;
      metrics.hasPortfolio = true;
    }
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
      hasPortfolio: metrics.hasPortfolio,
      parLabel: formatParLabel(metrics.parPct, metrics.portfolioBalance),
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
    parScale: { minPar, maxPar, hasValues: parValues.length > 0 },
    emptyMessage: !markers.length && !circles.length && !polygons.length
      ? 'No branch data'
      : null,
  };
}

export function sortNetworkTableRows(rows, sortKey, sortDir) {
  const dir = sortDir === 'asc' ? 1 : -1;
  const copy = [...rows];
  copy.sort((a, b) => {
    if (sortKey === 'parPct') {
      const aMissing = !a.hasPortfolio && !(Number(a.portfolioBalance) > 0);
      const bMissing = !b.hasPortfolio && !(Number(b.portfolioBalance) > 0);
      if (aMissing && !bMissing) return 1;
      if (!aMissing && bMissing) return -1;
    }
    const av = a[sortKey];
    const bv = b[sortKey];
    if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
    return String(av || '').localeCompare(String(bv || ''), undefined, { sensitivity: 'base' }) * dir;
  });
  return copy;
}
