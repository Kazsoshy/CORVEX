import { useCallback, useEffect, useMemo, useState } from 'react';
import LeafletMap from '../common/LeafletMap';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { InfoTip } from '../shared/InfoTip.jsx';
import { RowActionMenu } from '../shared/RowActionMenu';
import { RouteMapLegend } from '../shared/RouteMapLegend';
import { StatusBadge } from '../StatusBadge';
import { getBranchMap, getSawMapRoads } from '../../api/branchManagerService.js';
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

const BREAKDOWN_TIPS = {
  activeAccounts: 'Total customers with active credit or installment balances in this territory.',
  portfolioBalance: 'Total unpaid principal/receivables across active accounts in this territory.',
  overdueExposure: 'Total past-due amount from accounts with missed scheduled payments as of today.',
  parPct: 'Portfolio at Risk — Overdue Exposure divided by total Portfolio Balance.',
  status: 'Risk tier based on PAR % (Healthy: 0%, Low: 0.1–9.9%, Medium: 10–19.9%, High: 20%+).',
};

function managerLabel(name) {
  const trimmed = String(name || '').trim();
  return trimmed || 'Unassigned';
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
          Numbered circles = Account count · Color = Territory PAR %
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
  const [branchId, setBranchId] = useState('all');
  const [search, setSearch] = useState('');
  const [mode, setMode] = useState(() => defaultNetworkModeForPage(pageType));
  const [payload, setPayload] = useState(null);
  const [loading, setLoading] = useState(true);
  const [fitRevision, setFitRevision] = useState(0);
  const [detailBranch, setDetailBranch] = useState(null);
  const [sortKey, setSortKey] = useState('branchName');
  const [sortDir, setSortDir] = useState('asc');

  useEffect(() => {
    setMode(defaultNetworkModeForPage(pageType));
  }, [pageType]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      // Month window keeps portfolio metrics stable for executive oversight.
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

  const openBranchDetail = useCallback((branch) => {
    if (!branch) return;
    setDetailBranch(branch);
    setBranchId(String(branch.id));
  }, []);

  const view = useMemo(
    () => buildOrgNetworkMapView({
      payload,
      mode,
      branchId,
      search,
      onBranchSelect: openBranchDetail,
      zoomedOut: branchId === 'all',
    }),
    [payload, mode, branchId, search, openBranchDetail]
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

  if (loading && !payload) {
    return <LoadingState variant="map" message="Loading network map..." />;
  }

  const branchCards = view.branchSummary || [];

  return (
    <div className="page org-leaflet-page org-network-map-page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="org-leaflet-filter-bar">
          <div>
            <h3 style={{ margin: 0 }}>Network Map</h3>
            <p className="text-ink/70" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
              Multi-branch territory coverage and delinquency risk
            </p>
          </div>
        </div>

        {branchCards.length ? (
          <section className="org-leaflet-branch-grid org-network-branch-grid" aria-label="Branch summary">
            {branchCards.map((branch) => (
              <button
                key={branch.id}
                type="button"
                className={`org-leaflet-branch-card${String(branchId) === String(branch.id) ? ' is-active' : ''}`}
                onClick={() => openBranchDetail(branch)}
              >
                <div className="org-leaflet-branch-card-top">
                  <span className="org-leaflet-chip-dot" style={{ background: branch.color }} aria-hidden="true" />
                  <strong>{branch.name}</strong>
                </div>
                <p className="org-network-branch-manager">
                  {managerLabel(branch.managerName)}
                </p>
                <div className="org-leaflet-branch-metrics">
                  <div className="org-leaflet-branch-metric">
                    <em>{branch.accounts}</em>
                    <span>accounts</span>
                  </div>
                  <div className="org-leaflet-branch-metric">
                    <em>{formatCurrency(branch.overdueExposure)}</em>
                    <span>overdue</span>
                  </div>
                  <div className="org-leaflet-branch-metric">
                    <em>{branch.territoryCount}</em>
                    <span>territories</span>
                  </div>
                </div>
              </button>
            ))}
          </section>
        ) : null}

        <div className="org-network-toolbar">
          <div className="org-leaflet-branch-chips" role="group" aria-label="Branch filter">
            <button
              type="button"
              className={`org-leaflet-chip${branchId === 'all' ? ' active' : ''}`}
              onClick={() => {
                setBranchId('all');
                setDetailBranch(null);
              }}
            >
              All Branches
              <em>{(payload?.accounts || []).length}</em>
            </button>
            {branchCards.map((branch) => (
              <button
                key={branch.id}
                type="button"
                className={`org-leaflet-chip${String(branchId) === String(branch.id) ? ' active' : ''}`}
                style={{ '--chip-accent': branch.color }}
                onClick={() => setBranchId(String(branch.id))}
              >
                <span className="org-leaflet-chip-dot" style={{ background: branch.color }} />
                {branch.name.replace(/\s*Branch\s*/i, '')}
                <em>{branch.accounts}</em>
              </button>
            ))}
          </div>

          <div className="org-network-toolbar-right">
            <label className="org-network-search">
              <span className="sr-only">Search branches or territories</span>
              <input
                className="filter-input"
                type="search"
                value={search}
                placeholder="Search branches or territories"
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search branches or territories"
              />
            </label>

            <div className="segmented-control org-leaflet-layers" role="group" aria-label="Map layer">
              {NETWORK_MAP_MODES.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={mode === item.key ? 'segment active' : 'segment'}
                  onClick={() => setMode(item.key)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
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

          {detailBranch ? (
            <aside className="org-network-drawer" aria-label={`${detailBranch.name} details`}>
              <div className="org-network-drawer-head">
                <div>
                  <p className="org-network-drawer-kicker">Branch</p>
                  <strong>{detailBranch.name}</strong>
                </div>
                <button
                  type="button"
                  className="button ghost"
                  onClick={() => setDetailBranch(null)}
                  aria-label="Close branch details"
                >
                  Close
                </button>
              </div>
              <dl className="org-network-drawer-metrics">
                <div>
                  <dt>Branch Manager</dt>
                  <dd>{managerLabel(detailBranch.managerName)}</dd>
                </div>
                <div>
                  <dt>Territories</dt>
                  <dd>{detailBranch.territoryCount ?? 0}</dd>
                </div>
                <div>
                  <dt>Overdue Exposure</dt>
                  <dd>{formatCurrency(detailBranch.overdueExposure || 0)}</dd>
                </div>
              </dl>
              <button
                type="button"
                className="button secondary org-network-drawer-link"
                onClick={() => navigate(`/operating-manager/branch-performance/branch/${detailBranch.id}`)}
              >
                View Branch Report →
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
            <h3>Branch &amp; Territory Breakdown</h3>
            <p className="text-ink/70" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
              {branchId === 'all' ? 'All branches' : (branchCards.find((b) => String(b.id) === String(branchId))?.name || 'Selected branch')}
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
                    label="Active Accounts"
                    sortKey="activeAccounts"
                    activeKey={sortKey}
                    direction={sortDir}
                    onSort={handleSort}
                    tip={BREAKDOWN_TIPS.activeAccounts}
                    tipLabel="About Active Accounts"
                  />
                  <SortHeader
                    label="Portfolio Balance (₱)"
                    sortKey="portfolioBalance"
                    activeKey={sortKey}
                    direction={sortDir}
                    onSort={handleSort}
                    tip={BREAKDOWN_TIPS.portfolioBalance}
                    tipLabel="About Portfolio Balance"
                  />
                  <SortHeader
                    label="Overdue Exposure (₱)"
                    sortKey="overdueExposure"
                    activeKey={sortKey}
                    direction={sortDir}
                    onSort={handleSort}
                    tip={BREAKDOWN_TIPS.overdueExposure}
                    tipLabel="About Overdue Exposure"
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
                    tipLabel="About Status / Risk"
                  />
                </tr>
              </thead>
              <tbody>
                {sortedRows.map((row) => (
                  <tr key={row.id}>
                    <td>{row.branchName}</td>
                    <td>{row.territoryName}</td>
                    <td>{row.activeAccounts}</td>
                    <td>{formatCurrency(row.portfolioBalance)}</td>
                    <td>{formatCurrency(row.overdueExposure)}</td>
                    <td>{`${Number(row.parPct || 0).toFixed(1)}%`}</td>
                    <td><StatusBadge status={row.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            title="No territories in this view"
            description="Try All Branches or clear the search to see branch and territory coverage."
          />
        )}
      </section>
    </div>
  );
}
