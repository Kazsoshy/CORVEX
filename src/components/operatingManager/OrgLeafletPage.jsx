import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import LeafletMap from '../common/LeafletMap';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { InfoTip } from '../shared/InfoTip.jsx';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import { ReportBranchSelect } from '../branchManager/ReportBranchSelect.jsx';
import { getBranchMap } from '../../api/branchManagerService.js';
import { getCurrentUser } from '../../api/authService.js';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import {
  NETWORK_COVERAGE_LEGEND,
  NETWORK_MAP_MODES,
  NETWORK_RISK_LEGEND,
  buildOrgNetworkMapView,
  defaultNetworkModeForPage,
  sortNetworkTableRows,
} from '../../utils/orgNetworkMap.js';
import { hasCoords } from '../../utils/branchLeafletLayers.js';
import {
  buildMapPageSearchParams,
  parseMapPageParams,
} from '../../utils/mapPageUrl.js';

const BREAKDOWN_TIPS = {
  activeAccounts: 'Customers with active credit or installment balances in this territory.',
  portfolioBalance: 'Total unpaid principal across active accounts in this territory.',
  overdueExposure: 'Geocoded accounts only. Full balance of accounts with an overdue invoice. May differ from Reports & Analytics.',
  parPct: 'PAR: overdue amount divided by portfolio balance. Shows No data when the territory has no portfolio.',
  status: 'Derived from PAR for this territory. Named risk bands will be removed in a later step.',
};

function managerLabel(name) {
  const trimmed = String(name || '').trim();
  return trimmed || 'No manager assigned';
}

function SortHeader({ label, sortKey, activeKey, direction, onSort, tip, tipLabel }) {
  const active = activeKey === sortKey;
  return (
    <th>
      <span className="org-network-th">
        <button
          type="button"
          className="org-network-sort-btn"
          onClick={() => onSort(sortKey)}
          aria-sort={active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'}
        >
          {label}
          {active ? (direction === 'asc' ? ' ↑' : ' ↓') : ''}
        </button>
        {tip ? (
          <InfoTip placement="end" label={tipLabel || `About ${label}`} text={tip} />
        ) : null}
      </span>
    </th>
  );
}

function NetworkMapLegend({ mode }) {
  const isRisk = mode === 'risk';
  const items = isRisk ? NETWORK_RISK_LEGEND : NETWORK_COVERAGE_LEGEND;
  return (
    <div className="org-network-map-legend" aria-label="Map legend">
      {isRisk ? (
        <p className="org-network-map-legend-note">
          Numbered circles show account count. Color follows territory PAR.
        </p>
      ) : (
        <p className="org-network-map-legend-note">Branch hubs, territory boundaries, and account clusters</p>
      )}
      <ul className="org-network-map-legend-list">
        {items.map((item) => (
          <li key={item.label}>
            <span
              className={`org-network-map-legend-swatch${item.shape ? ` is-${item.shape}` : ''}`}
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

export function OrgLeafletPage({
  pageType = 'leafletMap',
  navigate,
  showToast,
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const currentUser = getCurrentUser();
  const defaultView = defaultNetworkModeForPage(pageType);
  const parsed = useMemo(() => parseMapPageParams(searchParams, { role: 'om' }), [searchParams]);

  const [branchId, setBranchId] = useState(parsed.branch);
  const [searchInput, setSearchInput] = useState(parsed.q);
  const [search, setSearch] = useState(parsed.q);
  const [mode, setMode] = useState(() => parsed.view || defaultView);
  const [page, setPage] = useState(parsed.page);
  const [payload, setPayload] = useState(null);
  const [loading, setLoading] = useState(true);
  const [fitRevision, setFitRevision] = useState(0);
  const [sortKey, setSortKey] = useState('branchName');
  const [sortDir, setSortDir] = useState('asc');
  const [highlightBranchId, setHighlightBranchId] = useState(null);

  const syncUrl = useCallback((patch) => {
    const next = buildMapPageSearchParams(searchParams, {
      view: patch.view ?? mode,
      staff: 'all',
      standing: 'all',
      branch: patch.branch ?? branchId,
      q: patch.q ?? search,
      page: patch.page ?? page,
      customer: null,
    }, { role: 'om', defaultView });
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, mode, branchId, search, page, defaultView]);

  useEffect(() => {
    setMode(parsed.view || defaultNetworkModeForPage(pageType));
  }, [pageType, parsed.view]);

  useEffect(() => {
    const next = parseMapPageParams(searchParams, { role: 'om' });
    if (next.branch !== branchId) setBranchId(next.branch);
    if (next.q !== search) {
      setSearch(next.q);
      setSearchInput(next.q);
    }
    if (next.page !== page) setPage(next.page);
    if (next.view && next.view !== mode) setMode(next.view);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  useEffect(() => {
    const timer = setTimeout(() => {
      const nextQ = searchInput.trim();
      if (nextQ === search) return;
      setSearch(nextQ);
      setPage(1);
      syncUrl({ q: nextQ, page: 1 });
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput, search, syncUrl]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      const result = await getBranchMap({ period: 'month' });
      if (cancelled) return;
      if (result.success) {
        setPayload(result.data);
      } else {
        setPayload(null);
        showToast?.(result.message || 'Failed to load network map data.', 'error');
      }
      setLoading(false);
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [showToast]);

  const focusBranchOnMap = useCallback((branch) => {
    if (!branch?.id) return;
    const nextId = String(branch.id);
    setBranchId(nextId);
    setHighlightBranchId(nextId);
    setPage(1);
    setFitRevision((n) => n + 1);
    syncUrl({ branch: nextId, page: 1 });
  }, [syncUrl]);

  const view = useMemo(
    () => buildOrgNetworkMapView({
      payload,
      mode,
      branchId,
      search,
      onBranchSelect: focusBranchOnMap,
      zoomedOut: branchId === 'all',
    }),
    [payload, mode, branchId, search, focusBranchOnMap]
  );

  const mapCenter = useMemo(() => {
    if (branchId !== 'all') {
      const selected = (payload?.branches || []).find((b) => String(b.id) === String(branchId));
      if (selected && hasCoords(selected.lat, selected.lng)) {
        return [selected.lat, selected.lng];
      }
    }
    return view.bounds[0] || [7.1907, 125.4553];
  }, [branchId, payload, view.bounds]);

  const sortedRows = useMemo(
    () => sortNetworkTableRows(view.tableRows || [], sortKey, sortDir),
    [view.tableRows, sortKey, sortDir]
  );

  const branchOptions = useMemo(() => {
    const summaries = view.branchSummary || [];
    const byId = new Map(summaries.map((b) => [String(b.id), b]));
    return (payload?.branches || []).map((branch) => {
      const summary = byId.get(String(branch.id));
      const accounts = summary?.accounts ?? 0;
      return {
        id: String(branch.id),
        name: branch.name,
        noData: accounts <= 0,
      };
    });
  }, [payload, view.branchSummary]);

  const stripMetrics = useMemo(() => {
    const summaries = view.branchSummary || [];
    const scoped = branchId === 'all'
      ? summaries
      : summaries.filter((branch) => String(branch.id) === String(branchId));
    const accounts = scoped.reduce((sum, branch) => sum + (Number(branch.accounts) || 0), 0);
    const overdueAmount = scoped.reduce((sum, branch) => sum + (Number(branch.overdueExposure) || 0), 0);
    const territories = scoped.reduce((sum, branch) => sum + (Number(branch.territoryCount) || 0), 0);
    const emptyBranches = (payload?.branches || []).filter((branch) => {
      const summary = summaries.find((row) => Number(row.id) === Number(branch.id));
      return !summary || Number(summary.accounts) <= 0;
    }).length;
    return { accounts, overdueAmount, territories, emptyBranches };
  }, [view.branchSummary, branchId, payload]);

  const asOfLabel = formatDisplayDate(payload?.summary?.asOf || payload?.range?.end);

  const overdueTip = `${BREAKDOWN_TIPS.overdueExposure} As of ${asOfLabel}.`;

  const handleSort = (key) => {
    if (sortKey === key) {
      setSortDir((dir) => (dir === 'asc' ? 'desc' : 'asc'));
      return;
    }
    setSortKey(key);
    setSortDir(key === 'branchName' || key === 'territoryName' || key === 'status' ? 'asc' : 'desc');
  };

  const resetView = () => {
    setFitRevision((n) => n + 1);
  };

  const changeMode = (nextMode) => {
    setMode(nextMode);
    setPage(1);
    syncUrl({ view: nextMode, page: 1 });
  };

  const changeBranch = (nextId) => {
    const next = !nextId ? 'all' : String(nextId);
    setBranchId(next);
    setHighlightBranchId(next === 'all' ? null : next);
    setPage(1);
    setFitRevision((n) => n + 1);
    syncUrl({ branch: next, page: 1 });
  };

  if (loading && !payload) {
    return <LoadingState variant="map" message="Loading network map..." />;
  }

  const filtersActive = branchId !== 'all' || Boolean(search.trim());

  return (
    <div className="page org-leaflet-page org-network-map-page">
      <section className="panel content-panel map-page-header-card relative overflow-hidden">
        <div className="map-page-header-row">
          <p className="map-page-header-subtitle">
            Accounts, territories and overdue by branch
          </p>
          <div className="map-page-header-controls">
            <ReportBranchSelect
              currentUser={currentUser}
              value={branchId === 'all' ? '' : branchId}
              options={branchOptions}
              onChange={changeBranch}
            />
            <div className="segmented-control org-leaflet-layers" role="group" aria-label="Map view">
              {NETWORK_MAP_MODES.map((item) => (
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

      <section className="map-summary-strip" aria-label="Network summary">
        <div className="map-summary-strip__item">
          <span className="map-summary-strip__label">Accounts</span>
          <span className="map-summary-strip__value">{stripMetrics.accounts}</span>
        </div>
        <div className="map-summary-strip__item">
          <span className="map-summary-strip__label">
            Overdue amount
            <InfoTip placement="end" label="About Overdue amount" text={overdueTip} />
          </span>
          <span className="map-summary-strip__value">{formatCurrency(stripMetrics.overdueAmount)}</span>
        </div>
        <div className="map-summary-strip__item">
          <span className="map-summary-strip__label">Territories</span>
          <span className="map-summary-strip__value">{stripMetrics.territories}</span>
        </div>
        <div className="map-summary-strip__item">
          <span className="map-summary-strip__label">Branches</span>
          {stripMetrics.emptyBranches > 0 ? (
            <span className="map-summary-strip__note">
              {stripMetrics.emptyBranches} {stripMetrics.emptyBranches === 1 ? 'branch has' : 'branches have'} no accounts yet
            </span>
          ) : (
            <span className="map-summary-strip__value">{(payload?.branches || []).length}</span>
          )}
        </div>
      </section>

      <section className="panel content-panel relative overflow-hidden">
        <div className="map-toolbar-row" style={{ marginBottom: 12 }}>
          <div className="map-toolbar-search">
            <label className="sr-only" htmlFor="om-network-map-search">Search branch or territory</label>
            <input
              id="om-network-map-search"
              className="filter-input"
              type="search"
              value={searchInput}
              placeholder="Search branch or territory"
              onChange={(e) => setSearchInput(e.target.value)}
              aria-label="Search branch or territory"
            />
            {searchInput ? (
              <button
                type="button"
                className="map-toolbar-search-clear"
                onClick={() => {
                  setSearchInput('');
                  setSearch('');
                  setPage(1);
                  syncUrl({ q: '', page: 1 });
                }}
                aria-label="Clear search"
              >
                Clear
              </button>
            ) : null}
          </div>
          {filtersActive ? (
            <button
              type="button"
              className="map-toolbar-clear"
              onClick={() => {
                setBranchId('all');
                setHighlightBranchId(null);
                setSearchInput('');
                setSearch('');
                setPage(1);
                syncUrl({ branch: 'all', q: '', page: 1 });
              }}
            >
              Clear
            </button>
          ) : null}
        </div>

        <div className="org-leaflet-map-shell org-network-map-shell">
          <LeafletMap
            center={mapCenter}
            zoom={branchId === 'all' ? 10 : 12}
            height={520}
            fitBounds={view.bounds.length ? view.bounds : null}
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

          <NetworkMapLegend mode={mode} />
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
            <h3>Branch and territory breakdown</h3>
            <p className="text-ink/70" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
              {branchId === 'all' ? 'All branches' : ((view.branchSummary || []).find((b) => String(b.id) === String(branchId))?.name || 'Selected branch')}
              {' · '}
              {sortedRows.length} territories
            </p>
          </div>
        </div>

        {sortedRows.length ? (
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <SortHeader label="Branch" sortKey="branchName" activeKey={sortKey} direction={sortDir} onSort={handleSort} />
                  <SortHeader label="Territory" sortKey="territoryName" activeKey={sortKey} direction={sortDir} onSort={handleSort} />
                  <SortHeader
                    label="Accounts"
                    sortKey="activeAccounts"
                    activeKey={sortKey}
                    direction={sortDir}
                    onSort={handleSort}
                    tip={BREAKDOWN_TIPS.activeAccounts}
                    tipLabel="About Accounts"
                  />
                  <SortHeader
                    label="Portfolio balance"
                    sortKey="portfolioBalance"
                    activeKey={sortKey}
                    direction={sortDir}
                    onSort={handleSort}
                    tip={BREAKDOWN_TIPS.portfolioBalance}
                    tipLabel="About Portfolio balance"
                  />
                  <SortHeader
                    label="Overdue amount"
                    sortKey="overdueExposure"
                    activeKey={sortKey}
                    direction={sortDir}
                    onSort={handleSort}
                    tip={overdueTip}
                    tipLabel="About Overdue amount"
                  />
                  <SortHeader
                    label="PAR %"
                    sortKey="parPct"
                    activeKey={sortKey}
                    direction={sortDir}
                    onSort={handleSort}
                    tip={BREAKDOWN_TIPS.parPct}
                    tipLabel="About PAR %"
                  />
                  <SortHeader
                    label="Status"
                    sortKey="status"
                    activeKey={sortKey}
                    direction={sortDir}
                    onSort={handleSort}
                    tip={BREAKDOWN_TIPS.status}
                    tipLabel="About Status"
                  />
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedRows.map((row) => (
                  <tr
                    key={row.id}
                    className={highlightBranchId && String(row.branchId) === String(highlightBranchId) ? 'is-highlighted' : undefined}
                  >
                    <td>
                      <div className="map-table-branch-cell">
                        <strong>{row.branchName}</strong>
                        <span className="map-table-branch-manager">{managerLabel(row.managerName)}</span>
                      </div>
                    </td>
                    <td>{row.territoryName}</td>
                    <td>{row.activeAccounts}</td>
                    <td>{formatCurrency(row.portfolioBalance)}</td>
                    <td>{formatCurrency(row.overdueExposure)}</td>
                    <td>{`${Number(row.parPct || 0).toFixed(1)}%`}</td>
                    <td><StatusBadge status={row.status} /></td>
                    <td>
                      <RowActionMenu
                        label={`Actions for ${row.branchName} ${row.territoryName}`}
                        items={[
                          {
                            key: 'view-on-map',
                            label: 'View on map',
                            onSelect: () => focusBranchOnMap({ id: row.branchId, name: row.branchName }),
                          },
                          {
                            key: 'open-reports',
                            label: 'Open in Reports & Analytics',
                            onSelect: () => navigate(`/operating-manager/reports?tab=comparison&branch=${encodeURIComponent(row.branchId)}`),
                          },
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            title="No territories in this view"
            description="Try All branches or clear the search to see branch and territory coverage."
          />
        )}
      </section>
    </div>
  );
}
