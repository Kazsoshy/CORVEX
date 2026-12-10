import { createElement } from 'react';
import { formatCurrency } from './formatters.js';
import { mapSeries, palette } from '../theme/palette.js';
import { paymentStanding, standingFilterMatches } from './customerStanding.js';
import {
  ROUTE_MAP_LEGEND_ITEMS,
  resolveRouteMapPinKind,
  routeMapCompletionSummary,
  routeMapPinColor,
} from './routeMapPins.js';

/** @deprecated Use MAP_MODES — kept so older imports do not crash during rollout. */
export const LAYER_OPTIONS = [
  'Today\'s Routes',
  'Customers',
  'Coverage',
];

export const MAP_MODES = [
  { key: 'customers', label: 'Customers' },
  { key: 'routes', label: "Today's routes" },
  { key: 'coverage', label: 'Coverage' },
];

export const PERIOD_OPTIONS = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This week' },
  { value: 'month', label: 'This month' },
];

export const STAFF_TYPE_OPTIONS = [
  { value: 'all', label: 'All staff' },
  { value: 'collectors', label: 'Collectors' },
  { value: 'sales', label: 'Sales agents' },
];

export const STANDING_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'Overdue', label: 'Overdue' },
  { value: 'Has Balance', label: 'With balance' },
  { value: 'Current', label: 'Current' },
];

const STAFF_COLORS = mapSeries;
const TERRITORY_COLORS = [palette.navy, palette.cyan, palette.midnight, palette.powder, '#2A9B6A', '#d97706'];

export function defaultModeForPage(pageType) {
  if (pageType === 'leafletTerritory') return 'coverage';
  if (pageType === 'leafletDelinquency' || pageType === 'leafletProfitability') return 'customers';
  return 'routes';
}

/** @deprecated Prefer defaultModeForPage */
export function defaultLayersForPage(pageType) {
  const mode = defaultModeForPage(pageType);
  if (mode === 'coverage') return ['Coverage'];
  if (mode === 'customers') return ['Customers'];
  return ["Today's Routes"];
}

export function manilaMapDate() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function hasCoords(lat, lng) {
  const a = Number(lat);
  const b = Number(lng);
  return Number.isFinite(a) && Number.isFinite(b) && !(a === 0 && b === 0);
}

function staffColor(index) {
  return STAFF_COLORS[index % STAFF_COLORS.length];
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

function accountMatchesStaff(account, staffId) {
  if (!staffId || staffId === 'all') return true;
  const id = Number(staffId);
  return Number(account.collectorId) === id || Number(account.salesAgentId) === id;
}

function matchesBranch(item, branchId) {
  if (!branchId || branchId === 'all') return true;
  return Number(item?.branchId) === Number(branchId);
}

function matchesStaffType(roleSlug, staffType) {
  if (!staffType || staffType === 'all') return true;
  if (staffType === 'collectors') return roleSlug === 'collector';
  if (staffType === 'sales') return roleSlug === 'sales_staff';
  return true;
}

function matchesSearch(account, search) {
  const q = String(search || '').trim().toLowerCase();
  if (!q) return true;
  return [
    account.customerName,
    account.customerCode,
    account.assignedStaff,
    account.collectorName,
    account.salesAgentName,
    account.branchName,
    account.territoryName,
    account.address,
  ].some((value) => String(value || '').toLowerCase().includes(q));
}

function resolveMode({ mode, layers }) {
  if (mode === 'routes' || mode === 'customers' || mode === 'coverage') return mode;
  const active = new Set(layers || []);
  if (active.has('Coverage') || active.has('Sales Territories')) return 'coverage';
  if (active.has('Customers') || active.has('Delinquency Clusters') || active.has('Profitability Zones')) return 'customers';
  return 'routes';
}

export const BRANCH_MARKER_COLORS = [
  palette.navy,
  palette.midnight,
  palette.cyan,
  '#2A9B6A',
  palette.powder,
  '#d97706',
];

export function branchMarkerColor(index) {
  return BRANCH_MARKER_COLORS[index % BRANCH_MARKER_COLORS.length];
}

function standingOf(account) {
  return paymentStanding(account);
}

function standingColor(standing) {
  if (standing === 'Overdue') return '#dc2626';
  if (standing === 'Has Balance') return '#d97706';
  return '#153450';
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function accountPopupLines(account) {
  const days = account.daysOverdue != null && Number(account.daysOverdue) > 0
    ? `Days overdue: ${Number(account.daysOverdue)}`
    : null;
  return [
    account.customerName || 'Customer',
    account.customerCode ? `Code: ${account.customerCode}` : null,
    `Outstanding: ${formatCurrency(account.balance || 0)}`,
    days,
    account.collectorName ? `Collector: ${account.collectorName}` : 'Collector: —',
  ].filter(Boolean);
}

function accountPopupContent(account, { navigate, opsBase } = {}) {
  const openCustomer = () => {
    if (navigate && opsBase) navigate(`${opsBase}/customers/${account.id}`);
  };
  const line = (text) => createElement('div', null, text);
  const lines = accountPopupLines(account);
  return createElement(
    'div',
    { style: { minWidth: 200, maxWidth: 260, fontSize: '0.82rem', lineHeight: 1.45 } },
    createElement('strong', { style: { display: 'block', marginBottom: 4 } }, lines[0]),
    ...lines.slice(1).map((text) => line(text)),
    navigate && opsBase
      ? createElement(
        'button',
        {
          type: 'button',
          className: 'button secondary',
          style: { marginTop: 8, width: '100%', fontSize: '0.78rem', padding: '6px 8px' },
          onClick: openCustomer,
        },
        'View customer'
      )
      : null
  );
}

function visitPopup(visit) {
  const summary = routeMapCompletionSummary({
    status: visit.status === 'Missed' ? 'Pending' : visit.status,
    visitOutcome: visit.visitOutcome,
    visitRemarks: visit.visitRemarks,
  });
  const statusLabel = summary
    || (visit.status === 'Missed' ? 'Not completed (past due)' : visit.status);
  return `${visit.customerName} · ${visit.visitType} · ${statusLabel}`;
}

function visitPinColor(visit) {
  if (visit.status === 'Missed') {
    return routeMapPinColor(resolveRouteMapPinKind({ status: 'Pending' }));
  }
  return routeMapPinColor(resolveRouteMapPinKind({
    status: visit.status,
    visitOutcome: visit.visitOutcome,
    visitRemarks: visit.visitRemarks,
  }));
}

/**
 * Build Field Map overlays for BM / OM.
 * Modes: routes | customers | coverage
 */
export function buildBranchLeafletView({
  payload,
  mode,
  layers,
  staffId,
  navigate,
  opsBase,
  branchId = 'all',
  staffType = 'all',
  paymentStatus = 'all',
  search = '',
  sawRoads = [],
  focusCustomerId = null,
  onAccountSelect = null,
}) {
  const resolvedMode = resolveMode({ mode, layers });
  const allBranches = payload?.branches || [];
  const branches = allBranches.filter((branch) => (
    !branchId || branchId === 'all' || Number(branch.id) === Number(branchId)
  ));
  const staff = payload?.staff || { collectors: [], salesAgents: [] };
  const filteredCollectors = (staff.collectors || []).filter((person) => matchesBranch(person, branchId));
  const filteredSales = (staff.salesAgents || []).filter((person) => matchesBranch(person, branchId));

  const allAccounts = (payload?.accounts || []).filter((a) => hasCoords(a.lat, a.lng));
  const accounts = allAccounts.filter((a) => {
    if (!matchesBranch(a, branchId)) return false;
    if (!accountMatchesStaff(a, staffId)) return false;
    const standing = standingOf(a);
    if (!standingFilterMatches(standing, paymentStatus)) return false;
    if (!matchesSearch(a, search)) return false;
    if (staffType === 'collectors' && !a.collectorId) return false;
    if (staffType === 'sales' && !a.salesAgentId) return false;
    return true;
  });

  const visits = (payload?.visits || []).filter((v) => {
    if (!hasCoords(v.lat, v.lng)) return false;
    if (!matchesBranch(v, branchId)) return false;
    if (!matchesStaffType(v.roleSlug, staffType)) return false;
    if (staffId && staffId !== 'all') {
      return String(v.staffId) === String(staffId);
    }
    const staffQ = String(search || '').trim().toLowerCase();
    if (!staffQ || resolvedMode !== 'routes') return true;
    return String(v.staffName || '').toLowerCase().includes(staffQ);
  });
  const territories = (payload?.territories || []).filter((territory) => matchesBranch(territory, branchId));

  const markers = [];
  const polylines = [];
  const circles = [];
  const polygons = [];
  const legend = [];
  const bounds = [];
  const branchColorIndex = new Map(allBranches.map((branch, index) => [Number(branch.id), index]));

  branches.forEach((branch) => {
    if (!hasCoords(branch.lat, branch.lng)) return;
    const color = branchMarkerColor(branchColorIndex.get(Number(branch.id)) ?? 0);
    markers.push({
      id: `branch-${branch.id}`,
      position: [branch.lat, branch.lng],
      label: String(branch.name || 'B').slice(0, 2).toUpperCase(),
      color,
      popup: `${branch.name} · Branch`,
      cluster: false,
      zIndexOffset: 1000,
      title: branch.name,
    });
    bounds.push([branch.lat, branch.lng]);
  });

  const collectorIndex = new Map(filteredCollectors.map((c, i) => [String(c.id), i]));

  if (resolvedMode === 'routes') {
    const salesAgentIds = new Set(filteredSales.map((person) => String(person.id)));
    const selectedIsSales = staffId !== 'all' && salesAgentIds.has(String(staffId));
    const showSalesAreas = staffType === 'sales' || selectedIsSales || staffType === 'all';
    const showCollectorRoutes = staffType !== 'sales' && !selectedIsSales;

    if (showSalesAreas) {
      const areaAssignments = (payload?.areaAssignments || []).filter((area) => {
        if (!matchesBranch(area, branchId)) return false;
        if (staffType === 'collectors') return false;
        if (staffId && staffId !== 'all' && String(area.salesAgentId) !== String(staffId)) return false;
        return true;
      });
      const salesIndex = new Map(filteredSales.map((person, index) => [String(person.id), index]));
      areaAssignments.forEach((area) => {
        const color = staffColor(salesIndex.get(String(area.salesAgentId)) ?? 0);
        if (!area.hasMapLocation || !hasCoords(area.lat, area.lng)) return;
        markers.push({
          id: `area-${area.assignmentId}`,
          position: [area.lat, area.lng],
          label: 'A',
          color: area.status === 'Done' ? '#2A9B6A' : color,
          popup: [
            area.salesAgentName,
            area.areaName,
            area.territoryName,
            area.status,
            area.workDate,
            `${area.radiusMeters || 800} m coverage`,
          ].filter(Boolean).join(' · '),
        });
        circles.push({
          id: `area-radius-${area.assignmentId}`,
          center: [area.lat, area.lng],
          radius: Number(area.radiusMeters) || 800,
          color: area.status === 'Done' ? '#2A9B6A' : color,
          fillOpacity: 0.12,
        });
        bounds.push([area.lat, area.lng]);
      });
      // Canvass pins stay on the map for sales filters; detailed canvass legends live on Sales Dispatch.
    }

    if (showCollectorRoutes) {
      const visibleRoads = (sawRoads || []).filter((road) => {
        if (staffType === 'sales') return false;
        if (staffId && staffId !== 'all' && String(road.collectorId) !== String(staffId)) return false;
        if (branchId && branchId !== 'all' && Number(road.branchId) !== Number(branchId)) return false;
        if (road.listSource && road.listSource !== 'assigned') return false;
        return Array.isArray(road.positions) && road.positions.length >= 2;
      });
      const roadByCollector = new Map(visibleRoads.map((road) => [String(road.collectorId), road]));
      const drawnRoadIds = new Set();
      const visitByCustomerStaff = new Map();
      visits.forEach((visit) => {
        if (visit.roleSlug === 'sales_staff' || visit.visitType === 'Sales') return;
        visitByCustomerStaff.set(`${visit.staffId}:${visit.customerId}`, visit);
      });

      function drawPlannedRoad(road, lineColor) {
        const distance = road.distanceKm != null ? `${road.distanceKm} km` : null;
        polylines.push({
          id: `planned-road-${road.collectorId}`,
          positions: road.positions,
          color: lineColor,
          weight: 5,
          opacity: 0.9,
          popup: [road.collectorName, 'Collection route', `${road.stops?.length || 0} stops`, distance, road.scheduledDate]
            .filter(Boolean)
            .join(' · '),
        });
        (road.stops || []).forEach((stop) => {
          const linked = visitByCustomerStaff.get(`${road.collectorId}:${stop.customerId}`);
          const pinVisit = linked || {
            status: 'Pending',
            visitOutcome: null,
            visitRemarks: null,
            customerName: stop.customerName,
            visitType: 'Collection',
          };
          markers.push({
            id: `planned-stop-${road.collectorId}-${stop.customerId}`,
            position: [Number(stop.lat), Number(stop.lng)],
            label: stop.rank == null ? '•' : String(stop.rank),
            color: visitPinColor(pinVisit),
            popup: linked
              ? `${road.collectorName} · ${visitPopup(linked)}`
              : `${stop.customerName || 'Customer'} · Stop ${stop.rank ?? '—'}`,
          });
          bounds.push([Number(stop.lat), Number(stop.lng)]);
        });
        drawnRoadIds.add(String(road.collectorId));
      }

      const byStaff = new Map();
      visits.forEach((visit) => {
        if (visit.roleSlug === 'sales_staff' || visit.visitType === 'Sales') return;
        const key = String(visit.staffId);
        if (!byStaff.has(key)) byStaff.set(key, []);
        byStaff.get(key).push(visit);
      });

      byStaff.forEach((stops, key) => {
        const ordered = [...stops].sort((a, b) => {
          const dateCmp = String(a.scheduledDate || '').localeCompare(String(b.scheduledDate || ''));
          if (dateCmp) return dateCmp;
          return Number(a.visitId) - Number(b.visitId);
        });
        const lineColor = staffColor(collectorIndex.get(key) ?? Number(key) % STAFF_COLORS.length);
        const staffName = ordered[0]?.staffName || `Staff #${key}`;
        const road = roadByCollector.get(key);
        if (road) {
          drawPlannedRoad(road, lineColor);
          return;
        }
        ordered.forEach((stop, index) => {
          markers.push({
            id: `stop-${stop.visitId}`,
            position: [stop.lat, stop.lng],
            label: String(index + 1),
            color: visitPinColor(stop),
            popup: `${staffName} · ${visitPopup(stop)}`,
          });
          bounds.push([stop.lat, stop.lng]);
        });
      });

      roadByCollector.forEach((road, key) => {
        if (drawnRoadIds.has(key)) return;
        drawPlannedRoad(road, staffColor(collectorIndex.get(key) ?? 0));
      });

      // Match Collector Dispatch pin legend (not the old Completed/Missed/Planned labels).
      ROUTE_MAP_LEGEND_ITEMS.forEach((item) => {
        legend.push({ color: item.color, label: item.label, key: item.key });
      });
    }
  }

  if (resolvedMode === 'customers') {
    accounts.forEach((account) => {
      const standing = standingOf(account);
      const focused = focusCustomerId != null && String(focusCustomerId) === String(account.id);
      const overdue = standing === 'Overdue';
      const lines = accountPopupLines(account);
      const popupHtml = [
        `<strong>${escapeHtml(lines[0])}</strong>`,
        ...lines.slice(1).map((text) => `<div>${escapeHtml(text)}</div>`),
        opsBase
          ? `<div style="margin-top:8px"><a href="${opsBase}/customers/${encodeURIComponent(account.id)}">View customer</a></div>`
          : '',
      ].join('');
      markers.push({
        id: `acct-${account.id}`,
        position: [account.lat, account.lng],
        label: '',
        plainDot: true,
        overdue,
        iconSize: 14,
        color: focused ? '#7c3aed' : standingColor(standing),
        title: account.customerName || 'Customer',
        ariaLabel: account.customerName || 'Customer',
        cluster: true,
        popupHtml,
        popup: lines.join(' · '),
        onClick: typeof onAccountSelect === 'function'
          ? () => onAccountSelect(account)
          : undefined,
      });
      bounds.push([account.lat, account.lng]);
    });
    // Standing chips on the page replace the map legend overlay for customers.
  }

  if (resolvedMode === 'coverage') {
    territories.forEach((territory, index) => {
      const members = allAccounts.filter((account) => {
        if (!matchesBranch(account, branchId)) return false;
        return territory.id && Number(account.territoryId) === Number(territory.id);
      });
      if (staffId && staffId !== 'all') {
        const selected = Number(staffId);
        const staffLinked = members.some((account) => (
          Number(account.collectorId) === selected
          || Number(account.salesAgentId) === selected
        ));
        if (!staffLinked) return;
      }
      const color = TERRITORY_COLORS[index % TERRITORY_COLORS.length];
      const popup = [
        territory.name,
        territory.barangayName ? `Barangay: ${territory.barangayName}` : null,
        'Approximate Territory Coverage',
        `${members.length} customers in territory`,
        territory.radiusMeters ? `${territory.radiusMeters} m operational zone` : null,
        territory.coverageArea ? `Notes: ${territory.coverageArea}` : null,
      ].filter(Boolean).join(' · ');

      if (territory.hasMapLocation && hasCoords(territory.lat, territory.lng)) {
        markers.push({
          id: `territory-pin-${territory.id}`,
          position: [territory.lat, territory.lng],
          label: 'T',
          color,
          popup,
        });
        circles.push({
          id: `territory-${territory.id}`,
          center: [territory.lat, territory.lng],
          radius: Number(territory.radiusMeters) || 800,
          color,
          fillColor: color,
          fillOpacity: 0.14,
          popup,
        });
        bounds.push([territory.lat, territory.lng]);
        members.forEach((account) => {
          const standing = standingOf(account);
          markers.push({
            id: `territory-cust-${territory.id}-${account.id}`,
            position: [account.lat, account.lng],
            label: '',
            plainDot: true,
            overdue: standing === 'Overdue',
            iconSize: 14,
            color,
            cluster: true,
            title: account.customerName || 'Customer',
            popupContent: accountPopupContent(account, { navigate, opsBase }),
          });
          bounds.push([account.lat, account.lng]);
        });
        return;
      }

      // No invented geometry for territories without a stored pin.
      if (!members.length) return;
      const points = members.map((a) => [a.lat, a.lng]);
      const center = centroid(points);
      circles.push({
        id: `territory-fallback-${territory.id}`,
        center,
        radius: coverRadius(points, center),
        color,
        fillColor: color,
        fillOpacity: 0.1,
        popup: `${popup} · Pin missing — customer cluster only`,
      });
      bounds.push(center);
    });
    legend.push({ color: '#153450', label: 'Approximate Territory Coverage' });
  }

  const overdueCount = accounts.filter((account) => standingOf(account) === 'Overdue').length;
  const missingLocationCount = Number(payload?.summary?.customersMissingLocation || 0);
  const branchSummary = branches.map((branch) => {
    const branchAccounts = allAccounts.filter((account) => Number(account.branchId) === Number(branch.id));
    return {
      id: branch.id,
      name: branch.name,
      accounts: branchAccounts.length,
      overdue: branchAccounts.filter((account) => standingOf(account) === 'Overdue').length,
      visits: visits.filter((visit) => Number(visit.branchId) === Number(branch.id)).length,
      color: branchMarkerColor(branchColorIndex.get(Number(branch.id)) ?? 0),
    };
  });

  const legendVariant = resolvedMode === 'customers'
    ? 'standing'
    : resolvedMode === 'coverage'
      ? 'coverage'
      : (legend.some((item) => item.key === 'pending' || item.key === 'collected') ? 'routePins' : 'none');

  return {
    mode: resolvedMode,
    markers,
    polylines,
    circles,
    polygons,
    legend,
    legendVariant,
    bounds,
    tableRows: accounts.map((account) => ({
      ...account,
      paymentStatus: standingOf(account),
      onOpen: navigate && opsBase ? () => navigate(`${opsBase}/customers/${account.id}`) : undefined,
    })),
    accountCount: accounts.length,
    visitCount: visits.length,
    overdueCount,
    missingLocationCount,
    customersOnMap: Number(payload?.summary?.customersOnMap ?? accounts.length),
    branchSummary,
    filteredStaff: {
      collectors: filteredCollectors,
      salesAgents: filteredSales,
    },
    emptyMessage: (() => {
      if (resolvedMode === 'routes' && !visits.length && !(sawRoads || []).some((r) => r.listSource === 'assigned')) {
        return staffId !== 'all'
          ? 'No planned stops for this staff member in the selected period.'
          : 'No planned field stops for this period.';
      }
      if (resolvedMode === 'customers' && !accounts.length) {
        if (String(search || '').trim()) return 'No customers match your search.';
        if (paymentStatus && paymentStatus !== 'all') return 'No customers match this standing filter.';
        return 'No customers with saved locations';
      }
      if (resolvedMode === 'coverage' && !polygons.length && !circles.length) {
        return 'No Active territory coverage to show. Set a map pin and radius on Branch Territories.';
      }
      return null;
    })(),
  };
}
