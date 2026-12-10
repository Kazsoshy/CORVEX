import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import LeafletMap from '../common/LeafletMap';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { InfoTip } from '../shared/InfoTip.jsx';
import { MapFilterSearch } from '../shared/MapFilterSearch';
import { Pagination } from '../shared/Pagination';
import { RowActionMenu } from '../shared/RowActionMenu';
import { ReportBranchSelect } from '../branchManager/ReportBranchSelect.jsx';
import { getBranchMap } from '../../api/branchManagerService.js';
import { getCurrentUser } from '../../api/authService.js';
import { usePagination } from '../../hooks/usePagination';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import {
  NETWORK_COVERAGE_LEGEND,
  NETWORK_MAP_MODES,
  buildOrgNetworkMapView,
  defaultNetworkModeForPage,
  formatParLabel,
  sortNetworkTableRows,
} from '../../utils/orgNetworkMap.js';
import { hasCoords } from '../../utils/branchLeafletLayers.js';
import {
  buildMapPageSearchParams,
  parseMapPageParams,
} from '../../utils/mapPageUrl.js';

const BREAKDOWN_TIPS = {
  activeAccounts: 'Customers with an open installment or monthly balance in this territory (Reports delinquency portfolio).',
  portfolioBalance: 'Open installment or monthly remainders in this territory. Spot Cash and cancelled invoices are excluded.',
  overdueExposure: 'Past-due installment or monthly remainders only. Spot Cash and cancelled invoices are excluded. Same formula as Reports & Analytics Delinquency.',
  parPct: 'PAR: overdue amount ÷ portfolio balance from the shared Delinquency loader. Shows No data when the territory has no portfolio.',
};

function managerLabel(name) {
  const trimmed = String(name || '').trim();
  return trimmed || 'No manager assigned';
}

function SortHeader({ label, sortKey, activeKey, direction, onSort, tip, tipLabel, align = 'left' }) {
  const active = activeKey === sortKey;
  return (
    <th className={align === 'right' ? 'is-numeric' : undefined}>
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

function NetworkMapFooterLegend({ mode, legend, parScale }) {
  if (mode === 'risk') {
    return (
      <div className="map-card-footer-legend" aria-label="Map legend">
        <span className="map-card-footer-legend__item">
          <span className="map-card-footer-legend__swatch is-hub" aria-hidden="true" />
          Branch hub
        </span>
        <span className="map-card-footer-legend__item">
          <span className="map-card-footer-legend__swatch is-cluster" aria-hidden="true" />
          Account cluster
        </span>
        <span className="map-card-footer-legend__item">
          <span className="map-card-footer-legend__swatch is-boundary" aria-hidden="true" />
          Territory boundary
        </span>
        <span className="map-card-footer-legend__item map-card-footer-legend__scale">
          PAR
          {' '}
          {parScale?.hasValues
            ? `${Number(parScale.minPar).toFixed(1)}% → ${Number(parScale.maxPar).toFixed(1)}%`
            : 'No data'}
          <span className="map-par-scale" aria-hidden="true" />
        </span>
      </div>
    );
  }

  const items = legend?.length ? legend : NETWORK_COVERAGE_LEGEND;
  return (
    <div className="map-card-footer-legend" aria-label="Map legend">
      {items.map((item) => (
        <span key={item.label} className="map-card-footer-legend__item">
          <span
            className={`map-card-footer-legend__swatch${item.shape ? ` is-${item.shape}` : ''}`}
            style={{ background: item.shape === 'boundary' ? 'transparent' : item.color, borderColor: item.color }}
            aria-hidden="true"
          />
          {item.label}
        </span>
      ))}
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
  const [loadError, setLoadError] = useState('');
  const [fitRevision, setFitRevision] = useState(0);
  const [sortKey, setSortKey] = useState(parsed.sort || 'branchName');
  const [sortDir, setSortDir] = useState(parsed.sortDir || 'asc');
  const [highlightBranchId, setHighlightBranchId] = useState(null);
  const [highlightRowId, setHighlightRowId] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const mapSectionRef = useRef(null);

  const scrollToMap = () => {
    mapSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const syncUrl = useCallback((patch) => {
    const next = buildMapPageSearchParams(searchParams, {
      view: patch.view ?? mode,
      staff: 'all',
      standing: 'all',
      branch: patch.branch ?? branchId,
      q: patch.q ?? search,
      page: patch.page ?? page,
      customer: null,
      sort: patch.sort ?? sortKey,
      sortDir: patch.sortDir ?? sortDir,
    }, { role: 'om', defaultView });
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, mode, branchId, search, page, defaultView, sortKey, sortDir]);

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
    if (next.sort && next.sort !== sortKey) setSortKey(next.sort);
    if (next.sortDir && next.sortDir !== sortDir) setSortDir(next.sortDir);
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
      setLoadError('');
      const result = await getBranchMap({ period: 'month' });
      if (cancelled) return;
      if (result.success) {
        setPayload(result.data);
      } else {
        setPayload(null);
        setLoadError(result.message || 'Failed to load network map data.');
        showToast?.(result.message || 'Failed to load network map data.', 'error');
      }
      setLoading(false);
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [showToast, reloadKey]);

  const focusBranchOnMap = useCallback((branch, rowId = null, { scroll = false } = {}) => {
    if (!branch?.id) return;
    const nextId = String(branch.id);
    setBranchId(nextId);
    setHighlightBranchId(nextId);
    setHighlightRowId(rowId);
    setPage(1);
    setFitRevision((n) => n + 1);
    syncUrl({ branch: nextId, page: 1 });
    if (scroll) {
      window.requestAnimationFrame(() => scrollToMap());
    }
  }, [syncUrl]);

  const view = useMemo(
    () => buildOrgNetworkMapView({
      payload,
      mode,
      branchId,
      search,
      onBranchSelect: (branch) => focusBranchOnMap(branch),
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

  const pagination = usePagination(sortedRows, {
    pageSize: 10,
    resetKey: `${branchId}-${search}-${mode}-${sortKey}-${sortDir}-${reloadKey}`,
  });

  useEffect(() => {
    if (pagination.currentPage !== page) {
      setPage(pagination.currentPage);
      syncUrl({ page: pagination.currentPage });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pagination.currentPage]);

  useEffect(() => {
    if (page !== pagination.currentPage) {
      pagination.goToPage(page);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  const totals = useMemo(() => {
    const rows = sortedRows;
    return {
      activeAccounts: rows.reduce((sum, row) => sum + (Number(row.activeAccounts) || 0), 0),
      portfolioBalance: rows.reduce((sum, row) => sum + (Number(row.portfolioBalance) || 0), 0),
      overdueExposure: rows.reduce((sum, row) => sum + (Number(row.overdueExposure) || 0), 0),
    };
  }, [sortedRows]);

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
    const fromSummary = payload?.summary;
    const accounts = branchId === 'all' && fromSummary?.portfolioAccounts != null
      ? Number(fromSummary.portfolioAccounts) || 0
      : scoped.reduce((sum, branch) => sum + (Number(branch.accounts) || 0), 0);
    const overdueAmount = branchId === 'all' && fromSummary?.overdueAmount != null
      ? Number(fromSummary.overdueAmount) || 0
      : scoped.reduce((sum, branch) => sum + (Number(branch.overdueExposure) || 0), 0);
    const territories = scoped.reduce((sum, branch) => sum + (Number(branch.territoryCount) || 0), 0);
    const emptyBranches = (payload?.branches || []).filter((branch) => {
      const summary = summaries.find((row) => Number(row.id) === Number(branch.id));
      return !summary || Number(summary.accounts) <= 0;
    }).length;
    return { accounts, overdueAmount, territories, emptyBranches };
  }, [view.branchSummary, branchId, payload]);

  const asOfLabel = formatDisplayDate(
    payload?.summary?.delinquencyAsOf || payload?.summary?.asOf || payload?.range?.end
  );
  const overdueTip = `${BREAKDOWN_TIPS.overdueExposure} As of ${asOfLabel}.`;

  const handleSort = (key) => {
    const nextDir = sortKey === key
      ? (sortDir === 'asc' ? 'desc' : 'asc')
      : (key === 'branchName' || key === 'territoryName' ? 'asc' : 'desc');
    setSortKey(key);
    setSortDir(nextDir);
    setPage(1);
    pagination.goToPage(1);
    syncUrl({ sort: key, sortDir: nextDir, page: 1 });
  };

  const resetView = () => {
    setHighlightRowId(null);
    setFitRevision((n) => n + 1);
  };

  const changeMode = (nextMode) => {
    setMode(nextMode);
    setPage(1);
    pagination.goToPage(1);
    syncUrl({ view: nextMode, page: 1 });
  };

  const changeBranch = (nextId) => {
    const next = !nextId ? 'all' : String(nextId);
    setBranchId(next);
    setHighlightBranchId(next === 'all' ? null : next);
    setHighlightRowId(null);
    setPage(1);
    pagination.goToPage(1);
    setFitRevision((n) => n + 1);
    syncUrl({ branch: next, page: 1 });
  };

  if (loading && !payload) {
    return <LoadingState variant="map" message="Loading network map..." />;
  }

  const filtersActive = branchId !== 'all' || Boolean(search.trim());

  return (
    <div className="page org-leaflet-page org-network-map-page">
      <section className="panel content-panel map-page-header-card relative overflow-visible">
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

      <section className="panel content-panel map-toolbar-card--filters">
        {loadError ? (
          <div className="map-inline-error" role="alert">
            <span>{loadError}</span>
            <button type="button" className="button secondary" onClick={() => setReloadKey((n) => n + 1)}>
              Retry
            </button>
          </div>
        ) : null}

        <div className="map-toolbar-row" style={{ marginBottom: 12 }}>
          <MapFilterSearch
            id="om-network-map-search"
            value={searchInput}
            onChange={(next) => {
              setSearchInput(next);
              setPage(1);
              pagination.goToPage(1);
            }}
            placeholder="Search branch or territory"
            ariaLabel="Search branch or territory"
            groups={(() => {
              const q = searchInput.trim().toLowerCase();
              const branchItems = (payload?.branches || [])
                .filter((branch) => !q || String(branch.name || '').toLowerCase().includes(q))
                .slice(0, 8)
                .map((branch) => ({
                  id: String(branch.id),
                  label: branch.name,
                  meta: 'Branch',
                  onSelect: () => {
                    setSearchInput('');
                    setSearch('');
                    focusBranchOnMap(branch, null, { scroll: true });
                    syncUrl({ branch: String(branch.id), q: '', page: 1 });
                  },
                }));
              const territoryItems = (view.tableRows || [])
                .filter((row) => {
                  if (!q) return false;
                  return [row.territoryName, row.branchName]
                    .some((value) => String(value || '').toLowerCase().includes(q));
                })
                .slice(0, 8)
                .map((row) => ({
                  id: String(row.id),
                  label: row.territoryName,
                  meta: row.branchName,
                  onSelect: () => {
                    setSearchInput(row.territoryName || '');
                    setSearch(row.territoryName || '');
                    focusBranchOnMap(
                      { id: row.branchId, name: row.branchName },
                      row.id,
                      { scroll: true }
                    );
                    syncUrl({
                      branch: String(row.branchId),
                      q: row.territoryName || '',
                      page: 1,
                    });
                  },
                }));
              const groups = [];
              if (branchItems.length) groups.push({ key: 'branches', label: 'Branches', items: branchItems });
              if (territoryItems.length) groups.push({ key: 'territories', label: 'Territories', items: territoryItems });
              if (branchId !== 'all') {
                groups.unshift({
                  key: 'branch-all',
                  label: 'Branch filter',
                  items: [{
                    id: 'all',
                    label: 'All branches',
                    meta: 'Clear branch filter',
                    onSelect: () => {
                      setBranchId('all');
                      setHighlightBranchId(null);
                      setSearchInput('');
                      setSearch('');
                      syncUrl({ branch: 'all', q: '', page: 1 });
                    },
                  }],
                });
              }
              return groups;
            })()}
            emptyMessage="No branches or territories match"
          />
          {filtersActive ? (
            <button
              type="button"
              className="map-toolbar-clear"
              onClick={() => {
                setBranchId('all');
                setHighlightBranchId(null);
                setHighlightRowId(null);
                setSearchInput('');
                setSearch('');
                setPage(1);
                pagination.goToPage(1);
                syncUrl({ branch: 'all', q: '', page: 1 });
              }}
            >
              Clear
            </button>
          ) : null}
        </div>

        <div
          ref={mapSectionRef}
          className="org-leaflet-map-shell org-network-map-shell"
          id="om-network-map-panel"
        >
          <LeafletMap
            center={mapCenter}
            zoom={branchId === 'all' ? 10 : 12}
            height={520}
            fitBounds={view.bounds.length ? view.bounds : null}
            fitBoundsPadding={[40, 40]}
            fitRevision={fitRevision}
            showFullscreen
            showResetView
            onResetView={resetView}
            markers={view.markers}
            polylines={view.polylines}
            circles={view.circles}
            polygons={view.polygons}
            emptyMessage={view.emptyMessage}
            ariaLabel="Network map"
          />
        </div>
        <NetworkMapFooterLegend mode={mode} legend={view.legend} parScale={view.parScale} />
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
          <>
            <div className="corvex-table-wrapper map-table-scroll">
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
                      align="right"
                    />
                    <SortHeader
                      label="Portfolio balance"
                      sortKey="portfolioBalance"
                      activeKey={sortKey}
                      direction={sortDir}
                      onSort={handleSort}
                      tip={BREAKDOWN_TIPS.portfolioBalance}
                      tipLabel="About Portfolio balance"
                      align="right"
                    />
                    <SortHeader
                      label="Overdue amount"
                      sortKey="overdueExposure"
                      activeKey={sortKey}
                      direction={sortDir}
                      onSort={handleSort}
                      tip={overdueTip}
                      tipLabel="About Overdue amount"
                      align="right"
                    />
                    <SortHeader
                      label="PAR %"
                      sortKey="parPct"
                      activeKey={sortKey}
                      direction={sortDir}
                      onSort={handleSort}
                      tip={BREAKDOWN_TIPS.parPct}
                      tipLabel="About PAR %"
                      align="right"
                    />
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pagination.paginatedData.map((row) => (
                    <tr
                      key={row.id}
                      className={
                        (highlightBranchId && String(row.branchId) === String(highlightBranchId))
                          || (highlightRowId && String(row.id) === String(highlightRowId))
                          ? 'is-highlighted'
                          : undefined
                      }
                      onClick={() => focusBranchOnMap({ id: row.branchId, name: row.branchName }, row.id, { scroll: true })}
                      style={{ cursor: 'pointer' }}
                    >
                      <td>
                        <div className="map-table-branch-cell">
                          <strong>{row.branchName}</strong>
                          <span className="map-table-branch-manager">{managerLabel(row.managerName)}</span>
                        </div>
                      </td>
                      <td>{row.territoryName}</td>
                      <td className="is-numeric">{row.activeAccounts}</td>
                      <td className="is-numeric">{formatCurrency(row.portfolioBalance)}</td>
                      <td className="is-numeric">{formatCurrency(row.overdueExposure)}</td>
                      <td className="is-numeric">
                        {row.parLabel || formatParLabel(row.parPct, row.portfolioBalance)}
                      </td>
                      <td onClick={(event) => event.stopPropagation()}>
                        <RowActionMenu
                          label={`Actions for ${row.branchName} ${row.territoryName}`}
                          items={[
                            {
                              key: 'view-on-map',
                              label: 'View on map',
                            onSelect: () => focusBranchOnMap(
                              { id: row.branchId, name: row.branchName },
                              row.id,
                              { scroll: true }
                            ),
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
                <tfoot>
                  <tr className="map-table-total-row">
                    <td colSpan={2}>
                      {`Total (all ${sortedRows.length} rows)`}
                    </td>
                    <td className="is-numeric">{totals.activeAccounts}</td>
                    <td className="is-numeric">{formatCurrency(totals.portfolioBalance)}</td>
                    <td className="is-numeric">{formatCurrency(totals.overdueExposure)}</td>
                    <td className="is-numeric">
                      {formatParLabel(
                        totals.portfolioBalance > 0
                          ? (totals.overdueExposure / totals.portfolioBalance) * 100
                          : 0,
                        totals.portfolioBalance
                      )}
                    </td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
            <Pagination
              {...pagination}
              goToPage={(nextPage) => {
                pagination.goToPage(nextPage);
                setPage(nextPage);
                syncUrl({ page: nextPage });
              }}
              nextPage={() => {
                const nextPage = Math.min(pagination.totalPages, pagination.currentPage + 1);
                pagination.goToPage(nextPage);
                setPage(nextPage);
                syncUrl({ page: nextPage });
              }}
              prevPage={() => {
                const nextPage = Math.max(1, pagination.currentPage - 1);
                pagination.goToPage(nextPage);
                setPage(nextPage);
                syncUrl({ page: nextPage });
              }}
            />
          </>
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
