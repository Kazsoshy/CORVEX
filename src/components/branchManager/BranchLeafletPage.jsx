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
  STAFF_TYPE_OPTIONS,
  STANDING_OPTIONS,
  buildBranchLeafletView,
  defaultModeForPage,
  hasCoords,
  manilaMapDate,
} from '../../utils/branchLeafletLayers.js';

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

  return (
    <div className="org-network-map-legend" aria-label="Map legend">
      <p className="org-network-map-legend-note">
        {mode === 'customers'
          ? 'Pin color shows payment standing'
          : 'Territory boundaries and account clusters'}
      </p>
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

export function BranchLeafletPage({
  pageType,
  navigate,
  showToast,
  opsBase,
  branchName,
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const staffFromQuery = searchParams.get('staff') || 'all';
  const periodFromQuery = searchParams.get('period') || 'today';
  const customerFromQuery = searchParams.get('customer')
    || searchParams.get('customerId')
    || searchParams.get('customer_id')
    || '';
  const currentUser = getCurrentUser();
  const scopedBranchLabel = branchName
    || currentUser?.branch?.name
    || 'Your Branch';

  const [mode, setMode] = useState(() => (
    customerFromQuery ? 'customers' : (staffFromQuery !== 'all' ? 'routes' : defaultModeForPage(pageType))
  ));
  const [period, setPeriod] = useState(periodFromQuery === 'week' || periodFromQuery === 'month' ? periodFromQuery : 'today');
  const [staffType, setStaffType] = useState('all');
  const [staffId, setStaffId] = useState(staffFromQuery);
  const [standing, setStanding] = useState('all');
  const [search, setSearch] = useState('');
  const [focusCustomerId, setFocusCustomerId] = useState(customerFromQuery || null);
  const [payload, setPayload] = useState(null);
  const [loading, setLoading] = useState(true);
  const [plannedRoads, setPlannedRoads] = useState([]);
  const [fitRevision, setFitRevision] = useState(0);

  useEffect(() => {
    setStaffId(staffFromQuery);
    if (customerFromQuery) {
      setMode('customers');
      setFocusCustomerId(customerFromQuery);
    } else if (staffFromQuery !== 'all') {
      setMode('routes');
    }
  }, [staffFromQuery, customerFromQuery]);

  useEffect(() => {
    if (periodFromQuery === 'week' || periodFromQuery === 'month' || periodFromQuery === 'today') {
      setPeriod(periodFromQuery);
    }
  }, [periodFromQuery]);

  useEffect(() => {
    if (customerFromQuery) {
      setMode('customers');
      setFocusCustomerId(customerFromQuery);
      return;
    }
    if (staffFromQuery === 'all') setMode(defaultModeForPage(pageType));
  }, [pageType, staffFromQuery, customerFromQuery]);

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
      paymentStatus: standing,
      search,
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
    const visits = (payload?.visits || []).filter((visit) => hasCoords(visit.lat, visit.lng));
    return {
      accounts: accounts.length,
      overdue: accounts.filter((account) => paymentStanding(account) === 'Overdue').length,
      visits: visits.length,
      missingLocation: Number(payload?.summary?.customersMissingLocation || 0),
    };
  }, [payload]);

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

  const summaryCards = [
    {
      key: 'customers',
      label: 'Customers on map',
      value: branchTotals.accounts,
      valueLabel: 'accounts',
      hint: 'With saved locations',
      active: mode === 'customers' && standing === 'all',
      onClick: () => {
        setMode('customers');
        setStanding('all');
        setFocusCustomerId(null);
      },
    },
    {
      key: 'overdue',
      label: 'Overdue',
      value: branchTotals.overdue,
      valueLabel: 'accounts',
      hint: 'Overdue',
      active: mode === 'customers' && standing === 'Overdue',
      onClick: () => {
        setMode('customers');
        setStanding('Overdue');
        setFocusCustomerId(null);
      },
    },
    {
      key: 'routes',
      label: 'Planned stops',
      value: branchTotals.visits,
      valueLabel: 'stops',
      hint: period === 'today' ? 'Today' : period === 'week' ? 'This week' : 'This month',
      active: mode === 'routes',
      onClick: () => {
        setMode('routes');
        setFocusCustomerId(null);
      },
    },
  ];

  const resetView = () => {
    setFocusCustomerId(null);
    setFitRevision((n) => n + 1);
  };

  const updateStaffId = (next) => {
    setStaffId(next);
    const nextParams = new URLSearchParams(searchParams);
    if (next === 'all') nextParams.delete('staff');
    else nextParams.set('staff', next);
    setSearchParams(nextParams, { replace: true });
  };

  if (loading && !payload) {
    return <LoadingState variant="map" message="Loading field map..." />;
  }

  const showCustomerSearch = mode === 'customers';
  const showStanding = mode === 'customers';
  const showPeriod = mode === 'routes';

  return (
    <div className="page org-leaflet-page org-network-map-page branch-field-map-page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="org-leaflet-filter-bar">
          <div>
            <p className="text-ink/70" style={{ margin: 0, fontSize: '0.85rem' }}>
              {scopedBranchLabel}
              {' · '}
              customers and stops on the map
            </p>
          </div>
        </div>

        <section className="org-leaflet-branch-grid org-network-branch-grid" aria-label="Branch map summary">
          {summaryCards.map((card) => (
            <button
              key={card.key}
              type="button"
              className={`org-leaflet-branch-card${card.active ? ' is-active' : ''}`}
              onClick={card.onClick}
            >
              <div className="org-leaflet-branch-card-top">
                <strong>{card.label}</strong>
              </div>
              <p className="org-network-branch-manager">{card.hint}</p>
              <div className="org-leaflet-branch-metrics">
                <div className="org-leaflet-branch-metric">
                  <em>{card.value}</em>
                  <span>{card.valueLabel}</span>
                </div>
              </div>
            </button>
          ))}
        </section>

        <div className="org-network-toolbar">
          <div className="org-leaflet-branch-chips" role="group" aria-label="Staff role filter">
            {STAFF_TYPE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`org-leaflet-chip${staffType === option.value ? ' active' : ''}`}
                onClick={() => {
                  setStaffType(option.value);
                  updateStaffId('all');
                }}
              >
                {option.label}
                {option.value === 'all' ? (
                  <em>{(staffPool.collectors?.length || 0) + (staffPool.salesAgents?.length || 0)}</em>
                ) : null}
                {option.value === 'collectors' ? <em>{staffPool.collectors?.length || 0}</em> : null}
                {option.value === 'sales' ? <em>{staffPool.salesAgents?.length || 0}</em> : null}
              </button>
            ))}
          </div>

          <div className="org-network-toolbar-right">
            {showCustomerSearch ? (
              <label className="org-network-search">
                <span className="sr-only">Search customer</span>
                <input
                  className="filter-input"
                  type="search"
                  value={search}
                  placeholder="Search customer"
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setFocusCustomerId(null);
                  }}
                  aria-label="Search customer"
                />
              </label>
            ) : null}

            <div className="segmented-control org-leaflet-layers" role="group" aria-label="Map layer">
              {MAP_MODES.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={mode === item.key ? 'segment active' : 'segment'}
                  onClick={() => {
                    setMode(item.key);
                    setFocusCustomerId(null);
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="org-leaflet-filter-grid branch-field-map-filters">
          {showPeriod ? (
            <label className="org-leaflet-field">
              <span>Period</span>
              <select
                className="filter-select"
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

          <label className="org-leaflet-field">
            <span>Staff member</span>
            <select
              className="filter-select"
              aria-label="Staff member"
              value={staffId}
              onChange={(e) => updateStaffId(e.target.value)}
            >
              <option value="all">All Staff</option>
              {staffType !== 'sales' && staffPool.collectors.map((collector) => (
                <option key={`collector-${collector.id}`} value={collector.id}>
                  Collector · {collector.name}
                </option>
              ))}
              {staffType !== 'collectors' && staffPool.salesAgents.map((agent) => (
                <option key={`sales-${agent.id}`} value={agent.id}>
                  Sales · {agent.name}
                </option>
              ))}
            </select>
          </label>

          {showStanding ? (
            <label className="org-leaflet-field">
              <span>Overdue</span>
              <select
                className="filter-select"
                aria-label="Overdue"
                value={standing}
                onChange={(e) => {
                  setStanding(e.target.value);
                  setFocusCustomerId(null);
                }}
              >
                {STANDING_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
          ) : null}

          {mode === 'customers' && branchTotals.missingLocation > 0 ? (
            <div className="org-leaflet-field branch-field-map-missing">
              <span>Missing location</span>
              <button
                type="button"
                className="button secondary"
                onClick={() => navigate(`${opsBase}/customers`)}
              >
                Review {branchTotals.missingLocation} customers
              </button>
            </div>
          ) : null}
        </div>

        {showCustomerSearch && searchMatches.length > 0 && search.trim() ? (
          <div className="org-leaflet-branch-chips branch-field-map-search-hits" role="list" aria-label="Matching customers">
            {searchMatches.map((account) => (
              <button
                key={`search-${account.id}`}
                type="button"
                role="listitem"
                className={`org-leaflet-chip${String(focusCustomerId) === String(account.id) ? ' active' : ''}`}
                onClick={() => setFocusCustomerId(account.id)}
              >
                {account.customerName}
              </button>
            ))}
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
                  onClick={() => setFocusCustomerId(null)}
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
                  <dt>Sales Agent</dt>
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
              {mode === 'customers' && 'Customers on Map'}
              {mode === 'routes' && 'Staff with Planned Stops'}
              {mode === 'coverage' && 'Territory Coverage'}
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
                    <th>Sales Agent</th>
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
                          onClick={() => setFocusCustomerId(row.id)}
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
                            setMode('routes');
                            updateStaffId(row.id);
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
