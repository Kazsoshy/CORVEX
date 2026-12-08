import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import LeafletMap from '../common/LeafletMap';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { StatusBadge } from '../StatusBadge';
import { getBranchMap, getSawMapRoads } from '../../api/branchManagerService.js';
import { getCurrentUser } from '../../api/authService.js';
import { formatCurrency } from '../../utils/formatters.js';
import { paymentStanding } from '../../utils/customerStanding.js';
import {
  MAP_MODES,
  PERIOD_OPTIONS,
  buildBranchLeafletView,
  defaultModeForPage,
  hasCoords,
  manilaMapDate,
} from '../../utils/branchLeafletLayers.js';
import {
  STANDING_CHIP_COLORS,
  buildMapPageSearchParams,
  parseMapPageParams,
} from '../../utils/mapPageUrl.js';

function isCollectorStaffId(staffId, staff) {
  if (!staffId || staffId === 'all') return false;
  return (staff?.collectors || []).some((c) => String(c.id) === String(staffId));
}

function isSalesStaffId(staffId, staff) {
  if (!staffId || staffId === 'all') return false;
  return (staff?.salesAgents || []).some((a) => String(a.id) === String(staffId));
}

function FieldMapLegend({ mode, legend, legendVariant }) {
  if (legendVariant === 'routePins') {
    return (
      <div className="org-network-map-legend" aria-label="Map legend">
        <p className="org-network-map-legend-note">
          Numbered pins follow visit order. Colors match visit outcomes. Lines are planned routes, not live GPS.
        </p>
        <ul className="org-network-map-legend-list">
          {(legend || []).map((item) => (
            <li key={item.key || item.label}>
              <span
                className="org-network-map-legend-swatch"
                style={{ background: item.color, borderColor: item.color }}
                aria-hidden="true"
              />
              <span>{item.label}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  if (!legend?.length) {
    const note = mode === 'coverage'
      ? 'Coverage shapes are approximate from territory pins and customer clusters'
      : 'Branch hub and mapped field locations';
    return (
      <div className="org-network-map-legend" aria-label="Map legend">
        <p className="org-network-map-legend-note">{note}</p>
      </div>
    );
  }

  if (mode === 'customers') return null;

  return (
    <div className="org-network-map-legend" aria-label="Map legend">
      <p className="org-network-map-legend-note">Territory boundaries and account clusters</p>
      <ul className="org-network-map-legend-list">
        {legend.map((item) => (
          <li key={item.label}>
            <span
              className="org-network-map-legend-swatch"
              style={{ background: item.color, borderColor: item.color }}
              aria-hidden="true"
            />
            <span>{item.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const STANDING_CHIPS = [
  { value: 'all', label: 'All' },
  { value: 'Current', label: 'Current' },
  { value: 'Has Balance', label: 'With balance' },
  { value: 'Overdue', label: 'Overdue' },
];

export function BranchLeafletPage({
  pageType,
  navigate,
  showToast,
  opsBase,
  branchName,
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const parsed = useMemo(() => parseMapPageParams(searchParams, { role: 'bm' }), [searchParams]);
  const defaultView = defaultModeForPage(pageType);
  const currentUser = getCurrentUser();
  const scopedBranchLabel = branchName
    || currentUser?.branch?.name
    || 'Your Branch';

  const [mode, setMode] = useState(() => (
    parsed.customer ? 'customers' : (parsed.view || (parsed.staff !== 'all' ? 'routes' : defaultView))
  ));
  const [period, setPeriod] = useState('today');
  const [staffId, setStaffId] = useState(parsed.staff);
  const [standing, setStanding] = useState(parsed.standing);
  const [searchInput, setSearchInput] = useState(parsed.q);
  const [search, setSearch] = useState(parsed.q);
  const [page, setPage] = useState(parsed.page);
  const [focusCustomerId, setFocusCustomerId] = useState(parsed.customer || null);
  const [payload, setPayload] = useState(null);
  const [loading, setLoading] = useState(true);
  const [plannedRoads, setPlannedRoads] = useState([]);
  const [fitRevision, setFitRevision] = useState(0);

  const syncUrl = (patch) => {
    const next = buildMapPageSearchParams(searchParams, {
      view: patch.view ?? mode,
      staff: patch.staff ?? staffId,
      standing: patch.standing ?? standing,
      branch: 'all',
      q: patch.q ?? search,
      page: patch.page ?? page,
      customer: patch.customer !== undefined ? patch.customer : focusCustomerId,
    }, { role: 'bm', defaultView });
    setSearchParams(next, { replace: true });
  };

  useEffect(() => {
    const next = parseMapPageParams(searchParams, { role: 'bm' });
    if (next.view && next.view !== mode) setMode(next.view);
    if (next.staff !== staffId) setStaffId(next.staff);
    if (next.standing !== standing) setStanding(next.standing);
    if (next.q !== search) {
      setSearch(next.q);
      setSearchInput(next.q);
    }
    if (next.page !== page) setPage(next.page);
    if (next.customer && String(next.customer) !== String(focusCustomerId || '')) {
      setFocusCustomerId(next.customer);
      setMode('customers');
    }
    // Sync from URL only when the query string changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  useEffect(() => {
    const timer = setTimeout(() => {
      const nextQ = searchInput.trim();
      if (nextQ === search) return;
      setSearch(nextQ);
      setFocusCustomerId(null);
      setPage(1);
      syncUrl({ q: nextQ, page: 1, customer: null });
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      const result = await getBranchMap({ period });
      if (cancelled) return;
      if (result.success) {
        setPayload(result.data);
      } else {
        setPayload(null);
        showToast?.(result.message || 'Failed to load map data.', 'error');
      }
      setLoading(false);
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [period, showToast]);

  const staffPool = useMemo(() => (
    payload?.staff || { collectors: [], salesAgents: [] }
  ), [payload]);

  const staffType = useMemo(() => {
    if (staffId === 'all') return 'all';
    if (isCollectorStaffId(staffId, staffPool)) return 'collectors';
    if (isSalesStaffId(staffId, staffPool)) return 'sales';
    return 'all';
  }, [staffId, staffPool]);

  const shouldLoadPlannedRoads = mode === 'routes'
    && staffType !== 'sales'
    && !isSalesStaffId(staffId, staffPool);

  useEffect(() => {
    if (!shouldLoadPlannedRoads) {
      setPlannedRoads([]);
      return undefined;
    }
    let cancelled = false;
    const date = period === 'today'
      ? manilaMapDate()
      : (payload?.range?.end || manilaMapDate());
    const params = { date };
    if (staffId !== 'all' && isCollectorStaffId(staffId, staffPool)) {
      params.collector_id = staffId;
    }
    getSawMapRoads(params).then((result) => {
      if (cancelled) return;
      const roads = result.success ? (result.data || []) : [];
      setPlannedRoads(roads.filter((road) => road.listSource === 'assigned'));
      if (!result.success) {
        showToast?.(result.message || 'Planned collection routes are unavailable.', 'error');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [shouldLoadPlannedRoads, staffId, period, payload?.range?.end, staffPool, showToast]);

  const view = useMemo(
    () => buildBranchLeafletView({
      payload,
      mode,
      staffId,
      staffType,
      paymentStatus: mode === 'customers' ? standing : 'all',
      search: mode === 'customers' ? search : '',
      navigate,
      opsBase,
      branchId: 'all',
      sawRoads: plannedRoads,
      focusCustomerId,
    }),
    [payload, mode, staffId, staffType, standing, search, navigate, opsBase, plannedRoads, focusCustomerId]
  );

  const selectedBranch = (payload?.branches || []).find((branch) => hasCoords(branch.lat, branch.lng));
  const mapCenter = selectedBranch && hasCoords(selectedBranch.lat, selectedBranch.lng)
    ? [selectedBranch.lat, selectedBranch.lng]
    : (view.bounds[0] || [7.0731, 125.6128]);

  const searchMatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q || mode !== 'customers') return [];
    return (view.tableRows || []).slice(0, 8);
  }, [search, mode, view.tableRows]);

  const focusedAccount = useMemo(() => {
    if (!focusCustomerId) return null;
    return (view.tableRows || []).find((row) => String(row.id) === String(focusCustomerId)) || null;
  }, [focusCustomerId, view.tableRows]);

  const branchTotals = useMemo(() => {
    const accounts = (payload?.accounts || []).filter((account) => hasCoords(account.lat, account.lng));
    const staffFiltered = accounts.filter((account) => {
      if (staffId === 'all') return true;
      return String(account.collectorId) === String(staffId)
        || String(account.salesAgentId) === String(staffId);
    });
    const visits = (payload?.visits || []).filter((visit) => hasCoords(visit.lat, visit.lng));
    return {
      accounts: staffFiltered.length,
      current: staffFiltered.filter((a) => paymentStanding(a) === 'Current').length,
      withBalance: staffFiltered.filter((a) => paymentStanding(a) === 'Has Balance').length,
      overdue: staffFiltered.filter((a) => paymentStanding(a) === 'Overdue').length,
      visits: visits.length,
      missingLocation: Number(payload?.summary?.customersMissingLocation || 0),
    };
  }, [payload, staffId]);

  const coverageRows = useMemo(() => {
    const territories = payload?.territories || [];
    const accounts = (payload?.accounts || []).filter((account) => hasCoords(account.lat, account.lng));
    return territories.map((territory) => {
      const members = accounts.filter((account) => (
        territory.id && Number(account.territoryId) === Number(territory.id)
      ));
      return {
        id: territory.id,
        name: territory.name || 'Territory',
        barangayName: territory.barangayName || '',
        accounts: members.length,
        hasPin: Boolean(territory.hasMapLocation && hasCoords(territory.lat, territory.lng)),
      };
    });
  }, [payload]);

  const routeStaffRows = useMemo(() => {
    const byStaff = new Map();
    (payload?.visits || []).forEach((visit) => {
      if (!hasCoords(visit.lat, visit.lng)) return;
      if (staffType === 'collectors' && visit.roleSlug === 'sales_staff') return;
      if (staffType === 'sales' && visit.roleSlug !== 'sales_staff') return;
      if (staffId !== 'all' && String(visit.staffId) !== String(staffId)) return;
      const key = String(visit.staffId);
      if (!byStaff.has(key)) {
        byStaff.set(key, {
          id: key,
          name: visit.staffName || `Staff #${key}`,
          role: visit.roleSlug === 'sales_staff' ? 'Sales' : 'Collector',
          stops: 0,
        });
      }
      byStaff.get(key).stops += 1;
    });
    return [...byStaff.values()].sort((a, b) => b.stops - a.stops || a.name.localeCompare(b.name));
  }, [payload, staffId, staffType]);

  const publishedRouteCount = (plannedRoads || []).length;
  const stopsToday = view.visitCount;
  const summaryLine = (() => {
    if (stopsToday === 0 && publishedRouteCount === 0 && mode === 'routes' && period === 'today') {
      return 'No route published today';
    }
    return `Showing ${view.accountCount} customers . ${branchTotals.overdue} overdue . ${stopsToday} stops today`;
  })();

  const filtersActive = staffId !== 'all'
    || (mode === 'customers' && standing !== 'all')
    || Boolean(search.trim())
    || (mode === 'routes' && period !== 'today');

  const changeMode = (nextMode) => {
    setMode(nextMode);
    setFocusCustomerId(null);
    setPage(1);
    syncUrl({ view: nextMode, page: 1, customer: null });
  };

  const changeStaff = (next) => {
    setStaffId(next);
    setPage(1);
    syncUrl({ staff: next, page: 1 });
  };

  const changeStanding = (next) => {
    setStanding(next);
    setFocusCustomerId(null);
    setPage(1);
    syncUrl({ standing: next, page: 1, customer: null });
  };

  const clearFilters = () => {
    setStaffId('all');
    setStanding('all');
    setSearch('');
    setSearchInput('');
    setPeriod('today');
    setFocusCustomerId(null);
    setPage(1);
    syncUrl({
      staff: 'all',
      standing: 'all',
      q: '',
      page: 1,
      customer: null,
    });
  };

  const resetView = () => {
    setFocusCustomerId(null);
    setFitRevision((n) => n + 1);
    syncUrl({ customer: null });
  };

  if (loading && !payload) {
    return <LoadingState variant="map" message="Loading field map..." />;
  }

  const standingCounts = {
    all: branchTotals.accounts,
    Current: branchTotals.current,
    'Has Balance': branchTotals.withBalance,
    Overdue: branchTotals.overdue,
  };

  return (
    <div className="page org-leaflet-page org-network-map-page branch-field-map-page">
      <section className="panel content-panel map-page-header-card relative overflow-hidden">
        <div className="map-page-header-row">
          <p className="map-page-header-subtitle">
            {scopedBranchLabel}
            {' · '}
            customers and stops on the map
          </p>
          <div className="map-page-header-controls">
            <div className="segmented-control org-leaflet-layers" role="group" aria-label="Map view">
              {MAP_MODES.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={mode === item.key ? 'segment active' : 'segment'}
                  onClick={() => changeMode(item.key)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="panel content-panel map-toolbar-card relative overflow-hidden" aria-label="Field map filters">
        <div className="map-toolbar-row">
          <div className="map-toolbar-search">
            <label className="sr-only" htmlFor="bm-field-map-search">Search customer</label>
            <input
              id="bm-field-map-search"
              className="filter-input"
              type="search"
              value={searchInput}
              placeholder="Search customer"
              disabled={mode !== 'customers'}
              onChange={(e) => setSearchInput(e.target.value)}
              aria-label="Search customer"
            />
            {searchInput ? (
              <button
                type="button"
                className="map-toolbar-search-clear"
                onClick={() => {
                  setSearchInput('');
                  setSearch('');
                  setPage(1);
                  syncUrl({ q: '', page: 1, customer: null });
                }}
                aria-label="Clear search"
              >
                Clear
              </button>
            ) : null}
          </div>

          <select
            className="filter-select map-toolbar-staff"
            aria-label="Staff"
            value={staffId}
            onChange={(e) => changeStaff(e.target.value)}
          >
            <option value="all">All staff</option>
            <optgroup label="Collectors">
              {staffPool.collectors.map((collector) => (
                <option key={`collector-${collector.id}`} value={collector.id}>
                  {collector.name}
                </option>
              ))}
            </optgroup>
            <optgroup label="Sales agents">
              {staffPool.salesAgents.map((agent) => (
                <option key={`sales-${agent.id}`} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </optgroup>
          </select>

          {mode === 'customers' ? (
            <div className="map-standing-chips" role="group" aria-label="Standing filters">
              {STANDING_CHIPS.map((chip) => (
                <button
                  key={chip.value}
                  type="button"
                  className={`map-standing-chip${standing === chip.value ? ' is-active' : ''}`}
                  style={{ '--chip-accent': STANDING_CHIP_COLORS[chip.value] }}
                  onClick={() => changeStanding(chip.value)}
                >
                  <span
                    className="org-leaflet-chip-dot"
                    style={{ background: STANDING_CHIP_COLORS[chip.value] }}
                    aria-hidden="true"
                  />
                  {chip.label}
                  <em>{standingCounts[chip.value] ?? 0}</em>
                </button>
              ))}
            </div>
          ) : null}

          {mode === 'routes' ? (
            <select
              className="filter-select map-toolbar-staff"
              aria-label="Period"
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
            >
              {PERIOD_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          ) : null}

          {filtersActive ? (
            <button type="button" className="map-toolbar-clear" onClick={clearFilters}>
              Clear
            </button>
          ) : null}
        </div>

        {mode !== 'customers' ? (
          <p className="map-filter-reason">
            {mode === 'routes'
              ? 'Standing chips apply to the Customers view.'
              : 'Search and standing chips apply to the Customers view.'}
          </p>
        ) : null}

        <p className="map-toolbar-summary">{summaryLine}</p>

        {mode === 'customers' && searchMatches.length > 0 && search.trim() ? (
          <div className="org-leaflet-branch-chips branch-field-map-search-hits" role="list" aria-label="Matching customers">
            {searchMatches.map((account) => (
              <button
                key={`search-${account.id}`}
                type="button"
                role="listitem"
                className={`org-leaflet-chip${String(focusCustomerId) === String(account.id) ? ' active' : ''}`}
                onClick={() => {
                  setFocusCustomerId(account.id);
                  syncUrl({ customer: account.id });
                }}
              >
                {account.customerName}
              </button>
            ))}
          </div>
        ) : null}

        {mode === 'customers' && branchTotals.missingLocation > 0 ? (
          <p className="map-toolbar-summary">
            <button
              type="button"
              className="button ghost"
              style={{ padding: 0, minHeight: 0, fontSize: 'inherit' }}
              onClick={() => navigate(`${opsBase}/customers`)}
            >
              {branchTotals.missingLocation} without a saved location
            </button>
          </p>
        ) : null}
      </section>

      <section className="panel content-panel relative overflow-hidden">
        <section className="org-leaflet-branch-grid org-network-branch-grid" aria-label="Branch map summary">
          <button
            type="button"
            className={`org-leaflet-branch-card${mode === 'customers' && standing === 'all' ? ' is-active' : ''}`}
            onClick={() => {
              changeMode('customers');
              changeStanding('all');
            }}
          >
            <div className="org-leaflet-branch-card-top">
              <strong>Customers on map</strong>
            </div>
            <p className="org-network-branch-manager">With saved locations</p>
            <div className="org-leaflet-branch-metrics">
              <div className="org-leaflet-branch-metric">
                <em>{branchTotals.accounts}</em>
                <span>accounts</span>
              </div>
            </div>
          </button>
          <button
            type="button"
            className={`org-leaflet-branch-card${mode === 'customers' && standing === 'Overdue' ? ' is-active' : ''}`}
            onClick={() => {
              changeMode('customers');
              changeStanding('Overdue');
            }}
          >
            <div className="org-leaflet-branch-card-top">
              <strong>Overdue</strong>
            </div>
            <p className="org-network-branch-manager">Accounts</p>
            <div className="org-leaflet-branch-metrics">
              <div className="org-leaflet-branch-metric">
                <em>{branchTotals.overdue}</em>
                <span>accounts</span>
              </div>
            </div>
          </button>
          <button
            type="button"
            className={`org-leaflet-branch-card${mode === 'routes' ? ' is-active' : ''}`}
            onClick={() => changeMode('routes')}
          >
            <div className="org-leaflet-branch-card-top">
              <strong>Planned stops</strong>
            </div>
            <p className="org-network-branch-manager">{period === 'today' ? 'Today' : period === 'week' ? 'This week' : 'This month'}</p>
            <div className="org-leaflet-branch-metrics">
              <div className="org-leaflet-branch-metric">
                <em>{branchTotals.visits}</em>
                <span>stops</span>
              </div>
            </div>
          </button>
        </section>

        <div className="org-leaflet-map-shell org-network-map-shell">
          <LeafletMap
            center={focusCustomerId
              ? (view.markers.find((m) => String(m.id) === `acct-${focusCustomerId}`)?.position || mapCenter)
              : mapCenter}
            zoom={focusCustomerId ? 15 : 12}
            height={520}
            fitBounds={!focusCustomerId && view.bounds.length ? view.bounds : null}
            fitBoundsPadding={[48, 48]}
            fitRevision={fitRevision}
            showFullscreen
            showResetView
            onResetView={resetView}
            markers={view.markers}
            polylines={view.polylines}
            circles={view.circles}
            polygons={view.polygons}
          />

          <FieldMapLegend mode={mode} legend={view.legend} legendVariant={view.legendVariant} />

          {focusedAccount ? (
            <aside className="org-network-drawer" aria-label={`${focusedAccount.customerName} details`}>
              <div className="org-network-drawer-head">
                <div>
                  <p className="org-network-drawer-kicker">Customer</p>
                  <strong>{focusedAccount.customerName}</strong>
                </div>
                <button
                  type="button"
                  className="button ghost"
                  onClick={() => {
                    setFocusCustomerId(null);
                    syncUrl({ customer: null });
                  }}
                  aria-label="Close customer details"
                >
                  Close
                </button>
              </div>
              <dl className="org-network-drawer-metrics">
                <div>
                  <dt>Standing</dt>
                  <dd>{focusedAccount.paymentStatus || 'Current'}</dd>
                </div>
                <div>
                  <dt>Balance</dt>
                  <dd>{formatCurrency(focusedAccount.balance || 0)}</dd>
                </div>
                <div>
                  <dt>Collector</dt>
                  <dd>{focusedAccount.collectorName || 'Unassigned'}</dd>
                </div>
                <div>
                  <dt>Sales agent</dt>
                  <dd>{focusedAccount.salesAgentName || 'Unassigned'}</dd>
                </div>
              </dl>
              <button
                type="button"
                className="button secondary org-network-drawer-link"
                onClick={() => navigate(`${opsBase}/customers/${focusedAccount.id}`)}
              >
                Open customer record
              </button>
            </aside>
          ) : null}
        </div>

        {view.emptyMessage ? (
          <p className="text-ink/70" style={{ marginTop: 12, fontSize: '0.85rem' }}>
            {view.emptyMessage}
          </p>
        ) : null}
      </section>

      <section className="panel content-panel relative overflow-hidden">
        <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
          <div>
            <h3>
              {mode === 'customers' && 'Customers on map'}
              {mode === 'routes' && 'Staff with planned stops'}
              {mode === 'coverage' && 'Territory coverage'}
            </h3>
            <p className="text-ink/70" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
              {scopedBranchLabel}
              {' · '}
              {mode === 'customers' && `${view.tableRows.length} customers`}
              {mode === 'routes' && `${routeStaffRows.length} staff`}
              {mode === 'coverage' && `${coverageRows.length} territories`}
            </p>
          </div>
        </div>

        {mode === 'customers' ? (
          view.tableRows.length ? (
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th>Standing</th>
                    <th>Balance</th>
                    <th>Collector</th>
                    <th>Sales agent</th>
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {view.tableRows.slice(0, 50).map((row) => (
                    <tr key={row.id}>
                      <td>{row.customerName}</td>
                      <td><StatusBadge status={row.paymentStatus} /></td>
                      <td>{formatCurrency(row.balance || 0)}</td>
                      <td>{row.collectorName || 'Unassigned'}</td>
                      <td>{row.salesAgentName || 'Unassigned'}</td>
                      <td>
                        <button
                          type="button"
                          className="button ghost"
                          onClick={() => {
                            setFocusCustomerId(row.id);
                            syncUrl({ customer: row.id });
                          }}
                        >
                          Show on map
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              title="No customers in this view"
              description="Clear search or standing filters to see mapped customers for this branch."
            />
          )
        ) : null}

        {mode === 'routes' ? (
          routeStaffRows.length ? (
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Staff</th>
                    <th>Role</th>
                    <th>Planned stops</th>
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {routeStaffRows.map((row) => (
                    <tr key={row.id}>
                      <td>{row.name}</td>
                      <td>{row.role}</td>
                      <td>{row.stops}</td>
                      <td>
                        <button
                          type="button"
                          className="button ghost"
                          onClick={() => {
                            changeMode('routes');
                            changeStaff(row.id);
                          }}
                        >
                          Focus route
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              title="No planned stops in this period"
              description="Pick another period or staff filter, or assign collection routes for today."
            />
          )
        ) : null}

        {mode === 'coverage' ? (
          coverageRows.length ? (
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Territory</th>
                    <th>Barangay</th>
                    <th>Customers</th>
                    <th>Map pin</th>
                  </tr>
                </thead>
                <tbody>
                  {coverageRows.map((row) => (
                    <tr key={row.id}>
                      <td>{row.name}</td>
                      <td>{row.barangayName || 'Not set'}</td>
                      <td>{row.accounts}</td>
                      <td>{row.hasPin ? 'Set' : 'Missing'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              title="No territories for this branch"
              description="Create territories under Branch Territories to show coverage on the map."
            />
          )
        ) : null}
      </section>
    </div>
  );
}
