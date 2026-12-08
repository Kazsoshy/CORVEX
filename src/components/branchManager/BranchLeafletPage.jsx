import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import LeafletMap from '../common/LeafletMap';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { InfoTip } from '../shared/InfoTip.jsx';
import { MapFilterSearch } from '../shared/MapFilterSearch';
import { Pagination } from '../shared/Pagination';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import { getBranchMap, getSawMapRoads } from '../../api/branchManagerService.js';
import { getCurrentUser } from '../../api/authService.js';
import { usePagination } from '../../hooks/usePagination';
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

function FieldMapFooterLegend({ mode, legend, legendVariant }) {
  if (mode === 'customers') {
    return (
      <div className="map-card-footer-legend" aria-label="Map legend">
        <span className="map-card-footer-legend__item">Standing filters above color the pins</span>
      </div>
    );
  }

  if (legendVariant === 'routePins') {
    return (
      <div className="map-card-footer-legend" aria-label="Map legend">
        {(legend || []).map((item) => (
          <span key={item.key || item.label} className="map-card-footer-legend__item">
            <span
              className="map-card-footer-legend__swatch"
              style={{ background: item.color, borderColor: item.color }}
              aria-hidden="true"
            />
            {item.label}
          </span>
        ))}
      </div>
    );
  }

  return (
    <div className="map-card-footer-legend" aria-label="Map legend">
      <span className="map-card-footer-legend__item">
        <span className="map-card-footer-legend__swatch is-hub" aria-hidden="true" />
        Branch hub
      </span>
      <span className="map-card-footer-legend__item">
        <span className="map-card-footer-legend__swatch is-boundary" aria-hidden="true" />
        Territory boundary
      </span>
      <span className="map-card-footer-legend__item">
        <span className="map-card-footer-legend__swatch is-cluster" aria-hidden="true" />
        Account cluster
      </span>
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
  const [missingOnly, setMissingOnly] = useState(Boolean(parsed.missing));
  const [focusCustomerId, setFocusCustomerId] = useState(parsed.customer || null);
  const [payload, setPayload] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [plannedRoads, setPlannedRoads] = useState([]);
  const [fitRevision, setFitRevision] = useState(0);
  const mapSectionRef = useRef(null);

  const scrollToMap = () => {
    mapSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const syncUrl = (patch) => {
    const next = buildMapPageSearchParams(searchParams, {
      view: patch.view ?? mode,
      staff: patch.staff ?? staffId,
      standing: patch.standing ?? standing,
      branch: 'all',
      q: patch.q ?? search,
      page: patch.page ?? page,
      customer: patch.customer !== undefined ? patch.customer : focusCustomerId,
      missing: patch.missing !== undefined ? patch.missing : missingOnly,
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
    if (Boolean(next.missing) !== missingOnly) setMissingOnly(Boolean(next.missing));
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
      setLoadError('');
      const result = await getBranchMap({ period });
      if (cancelled) return;
      if (result.success) {
        setPayload(result.data);
      } else {
        setPayload(null);
        setLoadError(result.message || 'Failed to load map data.');
        showToast?.(result.message || 'Failed to load map data.', 'error');
      }
      setLoading(false);
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [period, showToast, reloadKey]);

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

  const selectAccount = (account, { scroll = false } = {}) => {
    if (!account?.id) return;
    setMode('customers');
    setFocusCustomerId(account.id);
    setMissingOnly(false);
    syncUrl({ customer: account.id, missing: false, view: 'customers' });
    if (scroll) {
      window.requestAnimationFrame(() => scrollToMap());
    }
  };

  const selectedStaffLabel = useMemo(() => {
    if (!staffId || staffId === 'all') return null;
    const collector = staffPool.collectors.find((row) => String(row.id) === String(staffId));
    if (collector) return `Staff: ${collector.name}`;
    const agent = staffPool.salesAgents.find((row) => String(row.id) === String(staffId));
    if (agent) return `Staff: ${agent.name}`;
    return `Staff #${staffId}`;
  }, [staffId, staffPool]);

  const view = useMemo(
    () => buildBranchLeafletView({
      payload,
      mode,
      staffId,
      staffType,
      paymentStatus: mode === 'customers' ? standing : 'all',
      search: mode === 'coverage' ? '' : search,
      navigate,
      opsBase,
      branchId: 'all',
      sawRoads: plannedRoads,
      focusCustomerId,
      onAccountSelect: selectAccount,
    }),
    // syncUrl intentionally omitted — selectAccount closes over latest URL helpers via render
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [payload, mode, staffId, staffType, standing, search, navigate, opsBase, plannedRoads, focusCustomerId]
  );

  const selectedBranch = (payload?.branches || []).find((branch) => hasCoords(branch.lat, branch.lng));
  const mapCenter = selectedBranch && hasCoords(selectedBranch.lat, selectedBranch.lng)
    ? [selectedBranch.lat, selectedBranch.lng]
    : (view.bounds[0] || [7.0731, 125.6128]);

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
  const delinquencySummary = payload?.summary || {};
  const overdueTotal = Number(delinquencySummary.overdueAccounts ?? branchTotals.overdue) || 0;
  const overdueOnMap = Number(delinquencySummary.overdueOnMap ?? branchTotals.overdue) || 0;
  const overdueMissing = Number(
    delinquencySummary.overdueMissingLocation
      ?? Math.max(0, overdueTotal - overdueOnMap)
  ) || 0;
  const asOfLabel = delinquencySummary.delinquencyAsOf || delinquencySummary.asOf || manilaMapDate();
  const summaryLine = (() => {
    if (stopsToday === 0 && publishedRouteCount === 0 && mode === 'routes' && period === 'today') {
      return 'No route published today';
    }
    if (mode === 'customers') {
      return `${overdueTotal} overdue, ${overdueOnMap} on the map, ${overdueMissing} without a saved location · Showing ${view.accountCount} customers · As of ${asOfLabel}`;
    }
    return `Showing ${view.accountCount} customers . ${overdueTotal} overdue . ${stopsToday} stops today`;
  })();

  const missingRows = useMemo(() => {
    const rows = payload?.accountsMissingLocation || [];
    return rows.filter((account) => {
      if (staffId !== 'all') {
        const matchStaff = String(account.collectorId) === String(staffId)
          || String(account.salesAgentId) === String(staffId);
        if (!matchStaff) return false;
      }
      if (standing !== 'all' && paymentStanding(account) !== standing) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const hay = [account.customerName, account.customerCode, account.collectorName, account.salesAgentName]
          .some((value) => String(value || '').toLowerCase().includes(q));
        if (!hay) return false;
      }
      return true;
    });
  }, [payload, staffId, standing, search]);

  const customerTableRows = missingOnly ? missingRows : (view.tableRows || []);

  const filteredRouteStaffRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q || staffId !== 'all') return routeStaffRows;
    return routeStaffRows.filter((row) => String(row.name || '').toLowerCase().includes(q));
  }, [routeStaffRows, search, staffId]);

  const activeTableRows = mode === 'customers'
    ? customerTableRows
    : mode === 'routes'
      ? filteredRouteStaffRows
      : coverageRows;

  const tablePagination = usePagination(activeTableRows, {
    pageSize: 10,
    resetKey: `${mode}-${staffId}-${standing}-${search}-${missingOnly}-${period}-${reloadKey}`,
  });

  useEffect(() => {
    if (tablePagination.currentPage !== page) {
      setPage(tablePagination.currentPage);
      syncUrl({ page: tablePagination.currentPage });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tablePagination.currentPage]);

  useEffect(() => {
    if (page !== tablePagination.currentPage) {
      tablePagination.goToPage(page);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  useEffect(() => {
    if (!focusCustomerId || mode !== 'customers' || missingOnly) return;
    const index = customerTableRows.findIndex((row) => String(row.id) === String(focusCustomerId));
    if (index < 0) return;
    const targetPage = Math.floor(index / 10) + 1;
    if (targetPage !== tablePagination.currentPage) {
      tablePagination.goToPage(targetPage);
      setPage(targetPage);
      syncUrl({ page: targetPage });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusCustomerId, customerTableRows, mode, missingOnly]);

  const filtersActive = staffId !== 'all'
    || (mode === 'customers' && standing !== 'all')
    || Boolean(search.trim())
    || (mode === 'routes' && period !== 'today')
    || missingOnly;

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

  const searchGroups = useMemo(() => {
    const q = searchInput.trim().toLowerCase();
    const groups = [];

    if (mode === 'customers' || mode === 'routes') {
      const collectors = (staffPool.collectors || [])
        .filter((row) => !q || String(row.name || '').toLowerCase().includes(q))
        .map((row) => ({
          id: String(row.id),
          label: row.name,
          meta: 'Collector',
          onSelect: () => {
            changeStaff(String(row.id));
            setSearchInput('');
            setSearch('');
            syncUrl({ staff: String(row.id), q: '', page: 1, customer: null });
          },
        }));
      const agents = (staffPool.salesAgents || [])
        .filter((row) => !q || String(row.name || '').toLowerCase().includes(q))
        .map((row) => ({
          id: String(row.id),
          label: row.name,
          meta: 'Sales agent',
          onSelect: () => {
            changeStaff(String(row.id));
            setSearchInput('');
            setSearch('');
            syncUrl({ staff: String(row.id), q: '', page: 1, customer: null });
          },
        }));
      if (staffId !== 'all') {
        groups.push({
          key: 'staff-all',
          label: 'Filters',
          items: [{
            id: 'all',
            label: 'All staff',
            meta: 'Clear staff filter',
            onSelect: () => {
              changeStaff('all');
              setSearchInput('');
              setSearch('');
              syncUrl({ staff: 'all', q: '', page: 1 });
            },
          }],
        });
      }
      // Only list people once the user has typed — avoids a huge overlapping menu on focus.
      if (q) {
        if (collectors.length) groups.push({ key: 'collectors', label: 'Collectors', items: collectors });
        if (agents.length) groups.push({ key: 'sales', label: 'Sales agents', items: agents });
      }
    }

    if (mode === 'customers' && q) {
      const customers = (customerTableRows || [])
        .filter((row) => {
          const hay = [row.customerName, row.customerCode, row.collectorName, row.salesAgentName]
            .some((value) => String(value || '').toLowerCase().includes(q));
          return hay;
        })
        .slice(0, 8)
        .map((row) => ({
          id: String(row.id),
          label: row.customerName,
          meta: row.customerCode || 'Customer',
          onSelect: () => {
            setSearchInput('');
            setSearch('');
            selectAccount(row, { scroll: true });
          },
        }));
      if (customers.length) groups.push({ key: 'customers', label: 'Customers', items: customers });
    }

    return groups;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput, mode, staffPool, staffId, customerTableRows]);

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
    setMissingOnly(false);
    setFocusCustomerId(null);
    setPage(1);
    syncUrl({
      staff: 'all',
      standing: 'all',
      q: '',
      page: 1,
      customer: null,
      missing: false,
    });
  };

  const showMissingOnly = () => {
    setMode('customers');
    setMissingOnly(true);
    setFocusCustomerId(null);
    setPage(1);
    syncUrl({ view: 'customers', missing: true, page: 1, customer: null });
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

      <section className="panel content-panel map-toolbar-card map-toolbar-card--filters" aria-label="Field map filters">
        <div className="map-toolbar-row">
          <MapFilterSearch
            id="bm-field-map-search"
            value={searchInput}
            onChange={(next) => {
              setSearchInput(next);
              setPage(1);
            }}
            placeholder={mode === 'customers' ? 'Search customer or staff' : 'Search staff'}
            ariaLabel={mode === 'customers' ? 'Search customer or staff' : 'Search staff'}
            disabled={mode === 'coverage'}
            groups={searchGroups}
            selectedChip={selectedStaffLabel
              ? {
                label: selectedStaffLabel,
                onClear: () => {
                  changeStaff('all');
                  setSearchInput('');
                  setSearch('');
                  syncUrl({ staff: 'all', q: '', page: 1 });
                },
              }
              : null}
            emptyMessage="No customers or staff match"
          />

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
            <label className="map-toolbar-period">
              <span className="sr-only">Period</span>
              <select
                className="filter-select map-toolbar-period__select"
                aria-label="Period"
                value={period}
                onChange={(e) => setPeriod(e.target.value)}
              >
                {PERIOD_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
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

        <p className="map-toolbar-summary">
          {summaryLine}
          {' '}
          <InfoTip
            placement="end"
            label="About overdue on the Field Map"
            text={`Past-due installment or monthly remainders only. Spot Cash and cancelled invoices are excluded. Same formula as Reports & Analytics Delinquency. As of ${asOfLabel}.`}
          />
          {branchTotals.missingLocation > 0 ? (
            <>
              {' · '}
              <button
                type="button"
                className="button ghost"
                style={{ padding: 0, minHeight: 0, fontSize: 'inherit', textDecoration: missingOnly ? 'underline' : undefined }}
                onClick={showMissingOnly}
              >
                {branchTotals.missingLocation} customers without a saved location
              </button>
            </>
          ) : null}
        </p>

      </section>

      <section
        ref={mapSectionRef}
        className="panel content-panel relative overflow-hidden"
        id="bm-field-map-panel"
      >
        {loadError ? (
          <div className="map-inline-error" role="alert">
            <span>{loadError}</span>
            <button type="button" className="button secondary" onClick={() => setReloadKey((n) => n + 1)}>
              Retry
            </button>
          </div>
        ) : null}

        <div className="org-leaflet-map-shell org-network-map-shell">
          <LeafletMap
            center={focusCustomerId
              ? (view.markers.find((m) => String(m.id) === `acct-${focusCustomerId}`)?.position || mapCenter)
              : mapCenter}
            zoom={focusCustomerId ? 15 : 12}
            height={520}
            fitBounds={!focusCustomerId && view.bounds.length ? view.bounds : null}
            fitBoundsPadding={[40, 40]}
            fitRevision={fitRevision}
            showFullscreen
            showResetView
            onResetView={resetView}
            markers={view.markers}
            polylines={view.polylines}
            circles={view.circles}
            polygons={view.polygons}
            clusterMarkers={mode === 'customers' || mode === 'coverage'}
            clusterRadius={40}
            emptyMessage={view.emptyMessage}
            ariaLabel="Field map"
          />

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

        <FieldMapFooterLegend mode={mode} legend={view.legend} legendVariant={view.legendVariant} />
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
              {mode === 'customers' && `${customerTableRows.length} customers${missingOnly ? ' without a saved location' : ''}`}
              {mode === 'routes' && `${filteredRouteStaffRows.length} staff`}
              {mode === 'coverage' && `${coverageRows.length} territories`}
            </p>
          </div>
        </div>

        {mode === 'customers' ? (
          customerTableRows.length ? (
            <>
              <div className="corvex-table-wrapper map-table-scroll">
                <table className="corvex-table">
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th>Standing</th>
                      <th className="is-numeric">Balance</th>
                      <th>Collector</th>
                      <th>Sales agent</th>
                      <th>
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {tablePagination.paginatedData.map((row) => (
                      <tr
                        key={row.id}
                        className={String(focusCustomerId) === String(row.id) ? 'is-highlighted' : undefined}
                      >
                        <td>{row.customerName}</td>
                        <td><StatusBadge status={row.paymentStatus || paymentStanding(row)} /></td>
                        <td className="is-numeric">{formatCurrency(row.balance || 0)}</td>
                        <td>{row.collectorName || 'Unassigned'}</td>
                        <td>{row.salesAgentName || 'Unassigned'}</td>
                        <td>
                          <RowActionMenu
                            label={`Actions for ${row.customerName}`}
                            items={[
                              missingOnly
                                ? null
                                : {
                                  key: 'show-on-map',
                                  label: 'Show on map',
                                  onSelect: () => selectAccount(row, { scroll: true }),
                                },
                              {
                                key: 'view-customer',
                                label: 'View customer',
                                onSelect: () => navigate(`${opsBase}/customers/${row.id}`),
                              },
                            ]}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination
                {...tablePagination}
                goToPage={(nextPage) => {
                  tablePagination.goToPage(nextPage);
                  setPage(nextPage);
                  syncUrl({ page: nextPage });
                }}
                nextPage={() => {
                  const nextPage = Math.min(tablePagination.totalPages, tablePagination.currentPage + 1);
                  tablePagination.goToPage(nextPage);
                  setPage(nextPage);
                  syncUrl({ page: nextPage });
                }}
                prevPage={() => {
                  const nextPage = Math.max(1, tablePagination.currentPage - 1);
                  tablePagination.goToPage(nextPage);
                  setPage(nextPage);
                  syncUrl({ page: nextPage });
                }}
              />
            </>
          ) : (
            <EmptyState
              title={missingOnly ? 'No customers missing a location in this filter' : 'No customers in this view'}
              description={missingOnly
                ? 'Clear filters to return to mapped customers.'
                : 'Clear search or standing filters to see mapped customers for this branch.'}
            />
          )
        ) : null}

        {mode === 'routes' ? (
          filteredRouteStaffRows.length ? (
            <>
              <div className="corvex-table-wrapper map-table-scroll">
                <table className="corvex-table">
                  <thead>
                    <tr>
                      <th>Staff</th>
                      <th>Role</th>
                      <th className="is-numeric">Planned stops</th>
                      <th>
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {tablePagination.paginatedData.map((row) => (
                      <tr key={row.id}>
                        <td>{row.name}</td>
                        <td>{row.role}</td>
                        <td className="is-numeric">{row.stops}</td>
                        <td>
                          <RowActionMenu
                            label={`Actions for ${row.name}`}
                            items={[
                              {
                                key: 'focus-route',
                                label: 'Focus route',
                                onSelect: () => {
                                  changeMode('routes');
                                  changeStaff(row.id);
                                  scrollToMap();
                                },
                              },
                            ]}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination
                {...tablePagination}
                goToPage={(nextPage) => {
                  tablePagination.goToPage(nextPage);
                  setPage(nextPage);
                  syncUrl({ page: nextPage });
                }}
                nextPage={() => {
                  const nextPage = Math.min(tablePagination.totalPages, tablePagination.currentPage + 1);
                  tablePagination.goToPage(nextPage);
                  setPage(nextPage);
                  syncUrl({ page: nextPage });
                }}
                prevPage={() => {
                  const nextPage = Math.max(1, tablePagination.currentPage - 1);
                  tablePagination.goToPage(nextPage);
                  setPage(nextPage);
                  syncUrl({ page: nextPage });
                }}
              />
            </>
          ) : (
            <EmptyState
              title="No planned stops in this period"
              description="Pick another period or staff filter, or assign collection routes for today."
            />
          )
        ) : null}

        {mode === 'coverage' ? (
          coverageRows.length ? (
            <>
              <div className="corvex-table-wrapper map-table-scroll">
                <table className="corvex-table">
                  <thead>
                    <tr>
                      <th>Territory</th>
                      <th>Barangay</th>
                      <th className="is-numeric">Customers</th>
                      <th>Map pin</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tablePagination.paginatedData.map((row) => (
                      <tr key={row.id}>
                        <td>{row.name}</td>
                        <td>{row.barangayName || 'Not set'}</td>
                        <td className="is-numeric">{row.accounts}</td>
                        <td>{row.hasPin ? 'Set' : 'Missing'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination
                {...tablePagination}
                goToPage={(nextPage) => {
                  tablePagination.goToPage(nextPage);
                  setPage(nextPage);
                  syncUrl({ page: nextPage });
                }}
                nextPage={() => {
                  const nextPage = Math.min(tablePagination.totalPages, tablePagination.currentPage + 1);
                  tablePagination.goToPage(nextPage);
                  setPage(nextPage);
                  syncUrl({ page: nextPage });
                }}
                prevPage={() => {
                  const nextPage = Math.max(1, tablePagination.currentPage - 1);
                  tablePagination.goToPage(nextPage);
                  setPage(nextPage);
                  syncUrl({ page: nextPage });
                }}
              />
            </>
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
