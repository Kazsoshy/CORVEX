import { useEffect, useMemo, useState } from 'react';
import { getCurrentUser } from '../../api/authService.js';
import { getReportStaffOversight } from '../../api/reportsService.js';
import apiClient from '../../api/apiClient.js';
import { getPresetDateRange } from '../../utils/analyticsDateRange.js';
import { formatCurrency } from '../../utils/formatters.js';
import { stopsClosedDisplay } from '../../utils/stopsClosed.js';
import { DateRangePopover, REPORTS_RANGE_PRESETS } from '../shared/DateRangePopover.jsx';
import { EmptyState } from '../shared/EmptyState';
import { InfoTip } from '../shared/InfoTip.jsx';
import { LoadingState } from '../shared/LoadingState';
import { Pagination } from '../shared/Pagination';
import { RowActionMenu } from '../shared/RowActionMenu';
import { ReportBranchSelect } from '../branchManager/ReportBranchSelect.jsx';
import { ReportCard, SortTh, sortRows } from '../branchManager/ReportsShared.jsx';

const TABS = [
  { key: 'teams', label: 'Branch Teams and Managers' },
  { key: 'exceptions', label: 'Exceptions' },
  { key: 'directory', label: 'Staff Directory' },
];

function parseQuery() {
  try {
    const q = new URLSearchParams(window.location.search);
    const tabRaw = String(q.get('tab') || '').toLowerCase();
    const tab = ['teams', 'exceptions', 'directory', 'collectors', 'sales'].includes(tabRaw)
      ? (tabRaw === 'collectors' || tabRaw === 'sales' ? 'directory' : tabRaw)
      : 'teams';
    const directoryRole = tabRaw === 'sales' ? 'sales' : 'collectors';
    let preset = String(q.get('preset') || '').toLowerCase() || 'this_week';
    let from = String(q.get('from') || '').slice(0, 10);
    let to = String(q.get('to') || '').slice(0, 10);
    const branch = String(q.get('branch') || '').trim();
    if (preset && preset !== 'custom' && (!from || !to)) {
      const r = getPresetDateRange(preset === 'this_week' ? 'this_week' : preset);
      from = r.startDate;
      to = r.endDate;
    }
    if (!from || !to) {
      const r = getPresetDateRange('this_week');
      from = r.startDate;
      to = r.endDate;
      preset = 'this_week';
    }
    return { tab, directoryRole, preset, from, to, branch: /^[1-9]\d{0,9}$/.test(branch) ? branch : '' };
  } catch {
    const r = getPresetDateRange('this_week');
    return { tab: 'teams', directoryRole: 'collectors', preset: 'this_week', from: r.startDate, to: r.endDate, branch: '' };
  }
}

/**
 * OM / Super Admin read-only Staff Performance oversight.
 * Does not mount BM StaffPerformanceListPage (read-only oversight).
 */
export function OmStaffPerformancePage({ navigate, showToast, opsBase = '/operating-manager/operations' }) {
  const initial = parseQuery();
  const [tab, setTab] = useState(initial.tab);
  const [directoryRole, setDirectoryRole] = useState(initial.directoryRole);
  const [preset, setPreset] = useState(initial.preset);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [branchId, setBranchId] = useState(initial.branch);
  const [branchOptions, setBranchOptions] = useState([]);
  const [rangeOpen, setRangeOpen] = useState(false);
  const [directoryPage, setDirectoryPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [sortKey, setSortKey] = useState('name');
  const [sortDir, setSortDir] = useState('asc');

  const syncUrl = (next) => {
    const params = new URLSearchParams();
    params.set('tab', next.tab === 'directory' ? next.directoryRole : next.tab);
    params.set('preset', next.preset);
    params.set('from', next.from);
    params.set('to', next.to);
    if (next.branch) params.set('branch', next.branch);
    navigate(`${opsBase}/staff-performance?${params.toString()}`);
  };

  useEffect(() => {
    let cancelled = false;
    apiClient.get('/branches')
      .then((res) => {
        if (cancelled) return;
        const active = (res.data?.data || [])
          .filter((b) => String(b.status) === 'Active')
          .map((b) => ({
            id: String(b.branch_id ?? b.id),
            name: b.branch_name || b.name || `Branch ${b.branch_id ?? b.id}`,
          }))
          .filter((b) => b.id && b.id !== 'undefined' && b.id !== 'null')
          .sort((a, b) => String(a.name).localeCompare(String(b.name)));
        setBranchOptions(active);
      })
      .catch(() => { if (!cancelled) setBranchOptions([]); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      const result = await getReportStaffOversight({
        from,
        to,
        preset,
        ...(branchId ? { branch_id: branchId } : {}),
        directory_role: directoryRole,
        directory_page: directoryPage,
      });
      if (cancelled) return;
      if (result.success && result.data) setData(result.data);
      else {
        setData(null);
        setError(result.message || 'Failed to load staff performance.');
        showToast?.(result.message || 'Failed to load staff performance.', 'error');
      }
      setLoading(false);
    }
    load();
    return () => { cancelled = true; };
  }, [from, to, preset, branchId, directoryRole, directoryPage, showToast]);

  const teamsSorted = useMemo(() => {
    const rows = data?.teams || [];
    const getters = {
      name: (r) => r.branchName,
      collected: (r) => r.collected,
      expected: (r) => r.expected,
      stops: (r) => r.stopsAssigned ? (r.stopsClosed / r.stopsAssigned) : null,
      exceptions: (r) => r.exceptionCount,
    };
    return sortRows(rows, sortKey, sortDir, getters);
  }, [data, sortKey, sortDir]);

  const openScorecard = (role, id, rowBranchId) => {
    const params = new URLSearchParams();
    params.set('from', from);
    params.set('to', to);
    params.set('preset', preset);
    params.set('tab', role === 'sales' ? 'sales' : 'collectors');
    if (rowBranchId) params.set('branch_id', rowBranchId);
    navigate(`${opsBase}/staff-performance/${role}/${id}?${params.toString()}`);
  };

  const rangeLabel = data?.range?.label || `${from} – ${to}`;

  return (
    <div className="page bm-reports-page">
      <ReportCard className="bm-reports-card--header">
        <div className="flex flex-col md:flex-row justify-between gap-3 items-start md:items-center">
          <div>
            <h3 className="bm-reports-card__title" style={{ fontSize: '1.05rem', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              Staff Performance
              <InfoTip
                label="About Staff Performance"
                text="Read-only oversight of branch teams, factual exceptions, and a staff directory. There are no dispatch or assignment actions here."
              />
            </h3>
            <p className="bm-reports-card__subtitle">Read-only oversight · {rangeLabel}</p>
          </div>
          <div className="flex flex-wrap gap-2" style={{ alignItems: 'center' }}>
            <ReportBranchSelect
              currentUser={getCurrentUser()}
              value={branchId}
              options={branchOptions}
              onChange={(next) => {
                setBranchId(next);
                setDirectoryPage(1);
                syncUrl({ tab, directoryRole, preset, from, to, branch: next });
              }}
            />
            <DateRangePopover
              buttonLabel={rangeLabel}
              preset={preset}
              from={from}
              to={to}
              presets={REPORTS_RANGE_PRESETS}
              open={rangeOpen}
              onOpenChange={setRangeOpen}
              onApply={({ preset: p, from: f, to: t }) => {
                setPreset(p); setFrom(f); setTo(t); setDirectoryPage(1);
                syncUrl({ tab, directoryRole, preset: p, from: f, to: t, branch: branchId });
              }}
            />
          </div>
        </div>
        <div className="bm-reports-header-tabs" style={{ marginTop: 12 }}>
          <div className="segmented-control" role="tablist" aria-label="Staff performance sections">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                className={tab === t.key ? 'segment active' : 'segment'}
                onClick={() => {
                  setTab(t.key);
                  syncUrl({ tab: t.key, directoryRole, preset, from, to, branch: branchId });
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
      </ReportCard>

      {loading ? <LoadingState message="Loading staff performance…" /> : null}
      {!loading && error ? (
        <EmptyState title="Staff performance unavailable" description={error} />
      ) : null}

      {!loading && !error && tab === 'teams' ? (
        <ReportCard title="Branch Teams and Managers">
          {!teamsSorted.length ? (
            <EmptyState title="No branches" description="No active branches for this scope." />
          ) : (
            <div className="corvex-table-wrapper" role="region" aria-label="Branch teams" tabIndex={0}>
              <table className="corvex-table">
                <thead>
                  <tr>
                    <SortTh label="Branch" active={sortKey === 'name'} dir={sortDir} onClick={() => { setSortKey('name'); setSortDir(sortKey === 'name' && sortDir === 'asc' ? 'desc' : 'asc'); }} />
                    <th>Branch manager</th>
                    <th style={{ textAlign: 'right' }}>Team</th>
                    <SortTh label="Collected / expected" align="right" active={sortKey === 'collected'} dir={sortDir} onClick={() => { setSortKey('collected'); setSortDir(sortKey === 'collected' && sortDir === 'asc' ? 'desc' : 'asc'); }} />
                    <th style={{ textAlign: 'right' }}>Avg collected / collector</th>
                    <th style={{ textAlign: 'right' }}>Confirmed revenue / agent</th>
                    <SortTh label="Stops closed" align="right" active={sortKey === 'stops'} dir={sortDir} onClick={() => { setSortKey('stops'); setSortDir(sortKey === 'stops' && sortDir === 'asc' ? 'desc' : 'asc'); }} />
                    <SortTh label="Exceptions" align="right" active={sortKey === 'exceptions'} dir={sortDir} onClick={() => { setSortKey('exceptions'); setSortDir(sortKey === 'exceptions' && sortDir === 'asc' ? 'desc' : 'asc'); }} />
                  </tr>
                </thead>
                <tbody>
                  {teamsSorted.map((r) => {
                    const stops = stopsClosedDisplay({ stopsClosed: r.stopsClosed, stopsAssigned: r.stopsAssigned });
                    return (
                      <tr key={r.branchId}>
                        <td><strong>{r.branchName}</strong></td>
                        <td>{r.managerName}</td>
                        <td style={{ textAlign: 'right' }}>{r.collectors} / {r.salesAgents}</td>
                        <td style={{ textAlign: 'right' }}>
                          <div>{formatCurrency(r.collected)}</div>
                          <div className="muted" style={{ fontSize: '0.75rem' }}>of {formatCurrency(r.expected)} expected</div>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          {r.avgCollectedPerCollector == null
                            ? '—'
                            : (
                              <>
                                <div>{formatCurrency(r.avgCollectedPerCollector)}</div>
                                <div className="muted" style={{ fontSize: '0.75rem' }}>
                                  across {r.avgCollectorCount} collector{r.avgCollectorCount === 1 ? '' : 's'}
                                </div>
                              </>
                            )}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          {r.confirmedRevenuePerAgent == null
                            ? '—'
                            : (
                              <>
                                <div>{formatCurrency(r.confirmedRevenuePerAgent)}</div>
                                <div className="muted" style={{ fontSize: '0.75rem' }}>
                                  across {r.agentCount} agent{r.agentCount === 1 ? '' : 's'}
                                </div>
                              </>
                            )}
                        </td>
                        <td style={{ textAlign: 'right' }} title={r.stopsAssigned > 0 ? stops.sub : undefined}>
                          <div>{stops.value}</div>
                          <div className="muted" style={{ fontSize: '0.75rem' }}>{stops.sub}</div>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          {r.exceptionCount > 0 ? (
                            <button
                              type="button"
                              className="button ghost"
                              style={{ padding: 0, height: 'auto' }}
                              onClick={() => {
                                setTab('exceptions');
                                setBranchId(r.branchId);
                                syncUrl({
                                  tab: 'exceptions', directoryRole, preset, from, to, branch: r.branchId,
                                });
                              }}
                            >
                              {r.exceptionCount}
                            </button>
                          ) : '0'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </ReportCard>
      ) : null}

      {!loading && !error && tab === 'exceptions' ? (
        <ReportCard title="Exceptions">
          <p className="muted" style={{ marginTop: 0 }}>
            Facts only for {rangeLabel}. Leave days and staff with no assignments are excluded.
          </p>
          {!(data?.exceptions || []).length ? (
            <EmptyState title="No exceptions" description="No exception rows for this range and branch scope." />
          ) : (
            <div className="corvex-table-wrapper" role="region" aria-label="Exceptions" tabIndex={0}>
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Staff</th>
                    <th>Branch</th>
                    <th>Exception</th>
                    <th style={{ textAlign: 'right' }}>Count</th>
                    <th>Range</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.exceptions || []).map((e) => (
                    <tr key={`${e.kind}-${e.staffId}`}>
                      <td><strong>{e.staffName}</strong></td>
                      <td>{e.branchName}</td>
                      <td>{e.detail}</td>
                      <td style={{ textAlign: 'right' }}>{e.count}</td>
                      <td>{e.rangeLabel}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </ReportCard>
      ) : null}

      {!loading && !error && tab === 'directory' ? (
        <ReportCard title="Staff Directory">
          <div className="segmented-control" role="tablist" aria-label="Directory role" style={{ marginBottom: 12 }}>
            {['collectors', 'sales'].map((role) => (
              <button
                key={role}
                type="button"
                className={directoryRole === role ? 'segment active' : 'segment'}
                onClick={() => {
                  setDirectoryRole(role);
                  setDirectoryPage(1);
                  syncUrl({ tab: 'directory', directoryRole: role, preset, from, to, branch: branchId });
                }}
              >
                {role === 'sales' ? 'Sales Agents' : 'Collectors'}
              </button>
            ))}
          </div>
          {!(data?.directory?.items || []).length ? (
            <EmptyState title="No staff" description="No staff rows for this filter." />
          ) : (
            <>
              <div className="corvex-table-wrapper" role="region" aria-label="Staff directory" tabIndex={0}>
                <table className="corvex-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Branch</th>
                      {directoryRole === 'sales' ? (
                        <>
                          <th style={{ textAlign: 'right' }}>Confirmed revenue</th>
                          <th style={{ textAlign: 'right' }}>Invoices</th>
                        </>
                      ) : (
                        <>
                          <th style={{ textAlign: 'right' }}>Collected</th>
                          <th style={{ textAlign: 'right' }}>Stops closed</th>
                          <th style={{ textAlign: 'right' }}>Missed</th>
                        </>
                      )}
                      <th style={{ textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data.directory.items || []).map((row) => (
                      <tr key={row.id}>
                        <td><strong>{row.name}</strong></td>
                        <td>{row.branchName}</td>
                        {directoryRole === 'sales' ? (
                          <>
                            <td style={{ textAlign: 'right' }}>{formatCurrency(row.revenue)}</td>
                            <td style={{ textAlign: 'right' }}>{row.invoices}</td>
                          </>
                        ) : (
                          <>
                            <td style={{ textAlign: 'right' }}>{formatCurrency(row.collected)}</td>
                            <td style={{ textAlign: 'right' }}>
                              {stopsClosedDisplay({
                                stopsClosed: row.stopsClosed,
                                stopsAssigned: row.stopsAssigned,
                              }).sub}
                            </td>
                            <td style={{ textAlign: 'right' }}>{row.missed}</td>
                          </>
                        )}
                        <td className="table-actions" style={{ textAlign: 'right' }}>
                          <RowActionMenu
                            label={`Actions for ${row.name}`}
                            items={[
                              {
                                key: 'scorecard',
                                label: 'View scorecard',
                                onSelect: () => openScorecard(
                                  directoryRole === 'sales' ? 'sales' : 'collector',
                                  row.id,
                                  row.branchId,
                                ),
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
                currentPage={data.directory.pagination.page}
                totalPages={data.directory.pagination.totalPages}
                totalRecords={data.directory.pagination.total}
                pageSize={data.directory.pagination.pageSize}
                goToPage={setDirectoryPage}
                nextPage={() => setDirectoryPage((p) => Math.min(data.directory.pagination.totalPages, p + 1))}
                prevPage={() => setDirectoryPage((p) => Math.max(1, p - 1))}
              />
            </>
          )}
        </ReportCard>
      ) : null}
    </div>
  );
}
