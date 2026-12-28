import { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { getStaffPerformance } from '../../api/branchManagerService.js';
import { usePagination } from '../../hooks/usePagination';
import { getPresetDateRange } from '../../utils/analyticsDateRange.js';
import { downloadCsv, downloadPdf } from '../../utils/dataExport.js';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import {
  accountUnavailableLabel,
  buildCollectionsPerDayChartSentences,
  buildCollectorSummarySentences,
  buildRevenueByAgentChartSentences,
  buildRevenuePerDayChartSentences,
  buildSalesSummarySentences,
  buildStopOutcomesChartSentences,
} from '../../utils/staffPerformanceSummary.js';
import { ConfirmModal } from '../shared/ConfirmModal';
import { DateRangePopover, STAFF_PERF_RANGE_PRESETS } from '../shared/DateRangePopover.jsx';
import { EmptyState } from '../shared/EmptyState';
import { InfoTip } from '../shared/InfoTip';
import { KpiStrip } from '../shared/KpiStrip.jsx';
import { LoadingState } from '../shared/LoadingState';
import { Pagination } from '../shared/Pagination';
import { RowActionMenu } from '../shared/RowActionMenu';
import {
  ChartEmpty,
  DescriptiveCallout,
  DonutWithLegend,
  ReportCard,
  ReportCardSkeleton,
  TrendText,
  formatAxisShort,
} from './ReportsShared.jsx';
import { SetBranchGoalModal } from './SetBranchGoalModal.jsx';

const DEFAULT_PRESET = 'this_month';

function parseStaffPerformanceQuery() {
  try {
    const q = new URLSearchParams(window.location.search);
    const tab = String(q.get('tab') || '').toLowerCase() === 'sales' ? 'sales' : 'collectors';
    const statusRaw = String(q.get('status') || 'active').toLowerCase();
    const status = ['active', 'inactive', 'all'].includes(statusRaw) ? statusRaw : 'active';
    let preset = String(q.get('preset') || '').toLowerCase();
    let from = String(q.get('from') || '').slice(0, 10);
    let to = String(q.get('to') || '').slice(0, 10);
    const legacyPeriod = String(q.get('period') || '').toLowerCase();
    if (!preset && !from && !to) {
      if (legacyPeriod === 'week') preset = 'this_week';
      else if (legacyPeriod === 'month') preset = 'this_month';
      else preset = DEFAULT_PRESET;
    }
    if (preset && preset !== 'custom' && (!from || !to)) {
      const r = getPresetDateRange(preset);
      from = r.startDate;
      to = r.endDate;
    }
    if (!preset) preset = from && to ? 'custom' : DEFAULT_PRESET;
    if ((!from || !to) && preset !== 'custom') {
      const r = getPresetDateRange(preset === 'custom' ? DEFAULT_PRESET : preset);
      from = r.startDate;
      to = r.endDate;
      if (preset === 'custom') preset = DEFAULT_PRESET;
    }
    return { tab, status, preset, from, to };
  } catch {
    const r = getPresetDateRange(DEFAULT_PRESET);
    return {
      tab: 'collectors',
      status: 'active',
      preset: DEFAULT_PRESET,
      from: r.startDate,
      to: r.endDate,
    };
  }
}

function formatPromisesLabel(row) {
  const kept = Number(row?.promisesKept) || 0;
  const due = Number(row?.promisesDue) || 0;
  const waiting = Number(row?.promisesWaiting) || 0;
  const total = due + waiting;
  if (total <= 0) return 'None due';
  return `${kept} of ${total} kept`;
}

function formatStopsLabel(row) {
  const done = Number(row.productiveVisits) || 0;
  const assigned = Number(row.visitsAssigned) || 0;
  return `${done} of ${assigned} closed`;
}

/** All-time last activity as a calendar date. */
function formatLastActivity(iso) {
  if (!iso) return 'No activity yet';
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return 'No activity yet';
  return `Last activity: ${formatDisplayDate(iso)}`;
}

function TipHeader({ label, tip, align = 'left', sortable = false, sortDir = null, onSort }) {
  return (
    <th style={{ textAlign: align }}>
      <span style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        justifyContent: align === 'right' ? 'flex-end' : 'flex-start',
        width: '100%',
        whiteSpace: 'nowrap',
      }}
      >
        {sortable ? (
          <button
            type="button"
            className="button ghost"
            onClick={onSort}
            style={{ padding: 0, height: 'auto', fontWeight: 600 }}
          >
            {label}
            {sortDir === 'asc' ? ' ↑' : sortDir === 'desc' ? ' ↓' : ''}
          </button>
        ) : (
          <span>{label}</span>
        )}
        {tip ? <InfoTip label={`${label} meaning`} text={tip} /> : null}
      </span>
    </th>
  );
}

function ThinMoneyBar({ amount, baseline, sub }) {
  const value = Number(amount) || 0;
  const max = Number(baseline) > 0 ? Number(baseline) : 0;
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div style={{ textAlign: 'right' }}>
      <div style={{ fontWeight: 600 }}>{formatCurrency(value)}</div>
      {max > 0 ? (
        <div
          className="progress-bar"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          style={{ height: 4, marginTop: 4, maxWidth: 120, marginLeft: 'auto' }}
        >
          <div className="progress-fill" style={{ width: `${pct}%` }} />
        </div>
      ) : null}
      {sub ? <div className="muted" style={{ fontSize: '0.72rem', marginTop: 4 }}>{sub}</div> : null}
    </div>
  );
}

function VisitStackBar({ row }) {
  if (!row?.hasAssignments) {
    return <span className="muted">—</span>;
  }
  const productive = Number(row.productiveVisits) || 0;
  const noPay = Number(row.workedNoCash) || 0;
  const missed = Number(row.missedVisits) || 0;
  const total = Math.max(productive + noPay + missed, 1);
  const seg = (n, color) => ({
    width: `${Math.max(0, (n / total) * 100)}%`,
    background: color,
    height: '100%',
  });
  return (
    <div>
      <div style={{ fontWeight: 600 }}>{formatStopsLabel(row)}</div>
      <div
        style={{
          display: 'flex',
          height: 6,
          maxWidth: 140,
          marginTop: 4,
          borderRadius: 999,
          overflow: 'hidden',
          background: 'var(--sky-08, #e2e8f0)',
        }}
        title={`Collected ${productive} · Visited, no payment ${noPay} · Past due open ${missed}`}
      >
        <div style={seg(productive, '#0f766e')} />
        <div style={seg(noPay, '#ca8a04')} />
        <div style={seg(missed, '#dc2626')} />
      </div>
    </div>
  );
}

const STAFF_PERF_CALC_COPY = (
  <div style={{ display: 'grid', gap: 8, fontSize: '0.9rem' }}>
    <p style={{ margin: 0 }}>
      <strong>Collected</strong>
      {' '}
      — sum of Completed collection payments posted by the collector in the selected range.
    </p>
    <p style={{ margin: 0 }}>
      <strong>Expected</strong>
      {' '}
      — installment remainder as of the range start, split into current due and overdue carried in. Spot Cash is excluded. Accounts without a schedule are listed separately.
    </p>
    <p style={{ margin: 0 }}>
      <strong>Stops closed</strong>
      {' '}
      — Collected, Partial, or Early Settlement closes. Confirmed leave days are excluded from assigned stops.
    </p>
    <p style={{ margin: 0 }}>
      <strong>Visited without payment</strong>
      {' '}
      — Promise to Pay, Customer Unavailable, or Customer Refused (from field reports).
    </p>
    <p style={{ margin: 0 }}>
      <strong>Past due still open</strong>
      {' '}
      — Pending Collection stops scheduled before today, excluding Confirmed leave.
    </p>
    <p style={{ margin: 0 }}>
      <strong>Promises kept</strong>
      {' '}
      — kept out of kept + broken promises due in the period (by promise date). Waiting promises are shown separately.
    </p>
    <p style={{ margin: 0 }}>
      <strong>Confirmed revenue</strong>
      {' '}
      — sum of Confirmed invoices in the range for the sales agent.
    </p>
    <p style={{ margin: 0 }}>
      There is no single score. Each measure is shown on its own. Branch goals are never applied per person.
    </p>
  </div>
);

function isRankedCollector(row) {
  return Boolean(row.hasAssignments) || Number(row.collectedAmount) > 0;
}

function sortRows(rows, { tab, sortKey, sortDir }) {
  const list = [...rows];
  const dir = sortDir === 'asc' ? 1 : -1;
  list.sort((a, b) => {
    if (tab === 'collectors' && isRankedCollector(a) !== isRankedCollector(b)) {
      return isRankedCollector(a) ? -1 : 1;
    }
    let cmp = 0;
    if (tab === 'collectors') {
      if (sortKey === 'name') cmp = String(a.name).localeCompare(String(b.name));
      else if (sortKey === 'visits') cmp = (Number(a.productiveVisits) || 0) - (Number(b.productiveVisits) || 0);
      else if (sortKey === 'promises') cmp = (Number(a.promisesKeptRate) || -1) - (Number(b.promisesKeptRate) || -1);
      else if (sortKey === 'activities') {
        cmp = (Number(a.fieldActivitiesCompleted) || 0) - (Number(b.fieldActivitiesCompleted) || 0);
      } else cmp = (Number(a.collectedAmount) || 0) - (Number(b.collectedAmount) || 0);
    } else if (sortKey === 'name') {
      cmp = String(a.name).localeCompare(String(b.name));
    } else if (sortKey === 'customers') {
      cmp = (Number(a.newCustomers) || 0) - (Number(b.newCustomers) || 0);
    } else if (sortKey === 'invoices') {
      cmp = (Number(a.invoiceCount) || 0) - (Number(b.invoiceCount) || 0);
    } else if (sortKey === 'visits') {
      cmp = (Number(a.visitsCompleted) || 0) - (Number(b.visitsCompleted) || 0);
    } else if (sortKey === 'prospects') {
      cmp = (Number(a.prospectVisits) || 0) - (Number(b.prospectVisits) || 0);
    } else if (sortKey === 'activities') {
      cmp = (Number(a.fieldActivitiesCompleted) || 0) - (Number(b.fieldActivitiesCompleted) || 0);
    } else {
      cmp = (Number(a.confirmedRevenue) || 0) - (Number(b.confirmedRevenue) || 0);
    }
    if (cmp !== 0) return cmp * dir;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
  return list;
}

/** Highest value among rows; ties break alphabetically. Returns null when no positive value. */
function pickLeader(rows, getValue) {
  let best = null;
  let bestVal = -Infinity;
  for (const row of rows) {
    const val = Number(getValue(row)) || 0;
    if (val <= 0) continue;
    if (
      val > bestVal
      || (val === bestVal && String(row.name || '').localeCompare(String(best?.name || '')) < 0)
    ) {
      best = row;
      bestVal = val;
    }
  }
  return best ? { row: best, value: bestVal } : null;
}

function PeriodLeaders({ items }) {
  const visible = (items || []).filter(Boolean);
  if (!visible.length) return null;
  return (
    <div
      className="map-standing-chips"
      role="list"
      aria-label="Period leaders"
      style={{ marginTop: 12 }}
    >
      {visible.map((item) => (
        <div
          key={item.key}
          role="listitem"
          className="map-standing-chip"
          style={{ cursor: 'default' }}
          title={item.tip || undefined}
        >
          <span>
            <span className="muted" style={{ display: 'block', fontSize: '0.72rem', fontWeight: 600 }}>
              {item.label}
            </span>
            <strong style={{ fontWeight: 700 }}>{item.name}</strong>
          </span>
          <em>{item.valueLabel}</em>
        </div>
      ))}
    </div>
  );
}

function RankMark({ rank }) {
  if (rank == null || Number(rank) <= 0) return null;
  return (
    <span
      style={{
        fontWeight: 700,
        fontVariantNumeric: 'tabular-nums',
      }}
      title={`Rank ${rank} in this period`}
    >
      #{rank}
    </span>
  );
}

/** Rank every listed staff member. Collectors use collected amount; sales agents use confirmed revenue. Ties break by name. */
function rankByMetric(rows, getValue) {
  const ordered = [...rows].sort((a, b) => {
    const diff = (Number(getValue(b)) || 0) - (Number(getValue(a)) || 0);
    if (diff !== 0) return diff;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
  const ranks = new Map();
  ordered.forEach((row, index) => {
    if ((Number(getValue(row)) || 0) > 0) ranks.set(String(row.id), index + 1);
  });
  return ranks;
}

function DayBarChart({ series, groupBy, valueLabel }) {
  const rows = (series || []).map((p) => ({
    key: groupBy === 'week' ? p.weekStart : p.day,
    amount: Number(p.amount) || 0,
  }));
  const hasData = rows.some((r) => r.amount > 0);
  if (!hasData) return <ChartEmpty />;
  return (
    <div style={{ width: '100%', height: 240 }}>
      <ResponsiveContainer>
        <BarChart data={rows} margin={{ top: 8, right: 8, left: 12, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="key"
            tick={{ fontSize: 11 }}
            tickFormatter={(v) => formatDisplayDate(v)}
            interval="preserveStartEnd"
          />
          <YAxis
            tick={{ fontSize: 11 }}
            tickFormatter={formatAxisShort}
            width={56}
            allowDecimals={false}
          />
          <Tooltip
            formatter={(v) => [formatCurrency(v), valueLabel]}
            labelFormatter={(l) => formatDisplayDate(l)}
          />
          <Bar dataKey="amount" name={valueLabel} fill="#153450" maxBarSize={48} radius={[4, 4, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function GoalProgress({ actual, goal, label }) {
  if (goal == null || !(Number(goal) > 0)) return null;
  const pct = Math.min(100, Math.round(((Number(actual) || 0) / Number(goal)) * 100));
  return (
    <div style={{ marginTop: 8 }}>
      <div className="muted" style={{ fontSize: '0.72rem', marginBottom: 4 }}>
        {formatCurrency(actual || 0)}
        {' of '}
        {formatCurrency(goal)}
        {label ? ` ${label}` : ''}
      </div>
      <div
        className="progress-bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        style={{ height: 6, maxWidth: '100%' }}
      >
        <div className="progress-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function StaffPerformanceListPage({
  navigate,
  pageType,
  opsBase,
  branchName,
  showToast,
}) {
  const pathTab = pageType === 'staffSales' ? 'sales' : 'collectors';
  const initialQuery = parseStaffPerformanceQuery();
  const [tab, setTab] = useState(pageType === 'staffPerformance' ? initialQuery.tab : pathTab);
  const [preset, setPreset] = useState(initialQuery.preset);
  const [from, setFrom] = useState(initialQuery.from);
  const [to, setTo] = useState(initialQuery.to);
  const [statusFilter, setStatusFilter] = useState(initialQuery.status);
  const [payload, setPayload] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [targetsOpen, setTargetsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState('csv');
  const [exportBusy, setExportBusy] = useState(false);
  const [howOpen, setHowOpen] = useState(false);
  const [rangeOpen, setRangeOpen] = useState(false);
  const [sortKey, setSortKey] = useState(tab === 'sales' ? 'revenue' : 'collected');
  const [sortDir, setSortDir] = useState('desc');

  useEffect(() => {
    if (pageType === 'staffSales') setTab('sales');
    else if (pageType === 'staffCollectors' || pageType === 'staffScorecards') setTab('collectors');
  }, [pageType]);

  useEffect(() => {
    setSortKey(tab === 'sales' ? 'revenue' : 'collected');
    setSortDir('desc');
  }, [tab]);

  const syncUrl = (next, { replace = false } = {}) => {
    const params = new URLSearchParams();
    params.set('tab', next.tab);
    params.set('preset', next.preset);
    params.set('from', next.from);
    params.set('to', next.to);
    params.set('status', next.status);
    const url = `${opsBase}/staff-performance?${params.toString()}`;
    if (replace && typeof window !== 'undefined' && window.history?.replaceState) {
      window.history.replaceState(null, '', url);
      return;
    }
    navigate(url);
  };

  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search);
      if (!q.get('from') || !q.get('to') || !q.get('preset')) {
        syncUrl({
          tab,
          preset,
          from,
          to,
          status: statusFilter,
        }, { replace: true });
      }
    } catch {
      // ignore
    }
    // Mount-only URL seed (Reports / dashboard pattern).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      const result = await getStaffPerformance({
        from,
        to,
        preset,
        status: statusFilter,
        sort: sortKey,
      });
      if (cancelled) return;
      if (result.success && result.data) {
        setPayload(result.data);
      } else {
        setPayload(null);
        setError(result.message || 'Failed to load staff performance.');
        showToast?.(result.message || 'Failed to load staff performance.', 'error');
      }
      setLoading(false);
    }
    load();
    return () => { cancelled = true; };
  }, [from, to, preset, statusFilter, sortKey, showToast]);

  const reloadStaffPerf = async () => {
    const result = await getStaffPerformance({
      from,
      to,
      preset,
      status: statusFilter,
      sort: sortKey,
    });
    if (result.success && result.data) {
      setPayload(result.data);
      setError(null);
    } else {
      setError(result.message || 'Failed to load staff performance.');
    }
  };

  const openTargets = () => setTargetsOpen(true);

  const applyRange = ({ preset: nextPreset, from: nextFrom, to: nextTo }) => {
    if (!nextFrom || !nextTo || nextFrom > nextTo) {
      showToast?.('Choose a valid From and To date.', 'error');
      return;
    }
    setPreset(nextPreset);
    setFrom(nextFrom);
    setTo(nextTo);
    setRangeOpen(false);
    syncUrl({
      tab,
      preset: nextPreset,
      from: nextFrom,
      to: nextTo,
      status: statusFilter,
    });
  };

  const changeTab = (next) => {
    setTab(next);
    syncUrl({ tab: next, preset, from, to, status: statusFilter });
  };

  const changeStatus = (next) => {
    setStatusFilter(next);
    syncUrl({ tab, preset, from, to, status: next });
  };

  const toggleSort = (key) => {
    if (sortKey === key) setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    else {
      setSortKey(key);
      setSortDir('desc');
    }
  };

  const collectors = payload?.collectors || [];
  const salesAgents = payload?.salesAgents || [];
  const summary = payload?.summary || {};
  const targetsApplicable = Boolean(payload?.targetsApplicable);
  const periodTargets = targetsApplicable ? (payload?.periodTargets || null) : null;
  const showBranchCol = Boolean(payload && payload.branchScoped === false);
  const expectedMeta = payload?.expectedCollection || null;

  const sortedCollectors = useMemo(
    () => sortRows(collectors, { tab: 'collectors', sortKey, sortDir }),
    [collectors, sortKey, sortDir],
  );
  const sortedSales = useMemo(
    () => sortRows(salesAgents, { tab: 'sales', sortKey, sortDir }),
    [salesAgents, sortKey, sortDir],
  );

  const paginationCollectors = usePagination(sortedCollectors, {
    resetKey: `${from}-${to}-collectors-${sortKey}-${sortDir}-${statusFilter}`,
  });
  const paginationSales = usePagination(sortedSales, {
    resetKey: `${from}-${to}-sales-${sortKey}-${sortDir}-${statusFilter}`,
  });
  const collectorRanks = useMemo(
    () => rankByMetric(collectors, (row) => row.collectedAmount),
    [collectors],
  );
  const salesRanks = useMemo(
    () => rankByMetric(salesAgents, sortKey === 'prospects'
      ? (row) => row.prospectVisits
      : (row) => row.confirmedRevenue),
    [salesAgents, sortKey],
  );

  const rangeLabel = payload?.displayRange
    || `${formatDisplayDate(from)} – ${formatDisplayDate(to)}`;

  const branchCashGoal = periodTargets?.cashCollected != null ? Number(periodTargets.cashCollected) : null;
  const branchSalesGoal = periodTargets?.salesRevenue != null ? Number(periodTargets.salesRevenue) : null;
  const cashGoalLabel = periodTargets?.cashGoalMeta?.label || null;
  const salesGoalLabel = periodTargets?.salesGoalMeta?.label || null;
  const showGoalBar = targetsApplicable && (
    (tab === 'collectors' && branchCashGoal != null && branchCashGoal > 0)
    || (tab === 'sales' && branchSalesGoal != null && branchSalesGoal > 0)
  );

  const openCollectorDispatch = (id) => navigate(`${opsBase}/field-operations/collectors/${id}`);
  const openSalesDispatch = (id) => navigate(`${opsBase}/field-operations/sales/${id}`);
  const openScorecard = (role, id) => {
    const params = new URLSearchParams();
    params.set('from', from);
    params.set('to', to);
    params.set('preset', preset);
    params.set('tab', role === 'sales' ? 'sales' : 'collectors');
    navigate(`${opsBase}/staff-performance/${role}/${id}?${params.toString()}`);
  };

  const runExport = () => {
    setExportBusy(true);
    try {
      const stamp = `${from}-${to}`;
      if (tab === 'collectors') {
        const rows = sortedCollectors.map((c) => {
          const row = {
            collector: c.name,
            status: c.status || '',
            cash_collected: formatCurrency(c.collectedAmount || 0),
            stops: c.hasAssignments ? formatStopsLabel(c) : '—',
            promises: c.hasAssignments ? formatPromisesLabel(c) : '—',
            last_activity: formatLastActivity(c.lastActivityAt),
          };
          if (showBranchCol) row.branch = c.branchName || '';
          return row;
        });
        if (!rows.length) {
          showToast?.('Nothing to export.', 'error');
          return;
        }
        if (exportFormat === 'pdf') {
          downloadPdf(rows, {
            filename: `staff-performance-collectors-${stamp}`,
            title: 'Staff Performance · Collectors',
            subtitle: `${branchName || 'Branch'} · ${rangeLabel}`,
            dateRange: rangeLabel,
          });
          showToast?.('Collector performance exported as PDF.', 'success');
        } else {
          downloadCsv(rows, `staff-performance-collectors-${stamp}.csv`);
          showToast?.(`Exported ${rows.length} collector row(s) as CSV.`, 'success');
        }
      } else {
        const rows = sortedSales.map((a) => {
          const row = {
            sales_agent: a.name,
            status: a.status || '',
            confirmed_revenue: formatCurrency(a.confirmedRevenue || 0),
            visits_completed: a.visitsCompleted ?? 0,
            visits_assigned: a.visitsAssigned ?? 0,
            new_customers: a.newCustomers ?? 0,
            invoices: a.invoiceCount ?? 0,
            last_activity: formatLastActivity(a.lastActivityAt),
          };
          if (showBranchCol) row.branch = a.branchName || '';
          return row;
        });
        if (!rows.length) {
          showToast?.('Nothing to export.', 'error');
          return;
        }
        if (exportFormat === 'pdf') {
          downloadPdf(rows, {
            filename: `staff-performance-sales-${stamp}`,
            title: 'Staff Performance · Sales Agents',
            subtitle: `${branchName || 'Branch'} · ${rangeLabel}`,
            dateRange: rangeLabel,
          });
          showToast?.('Sales performance exported as PDF.', 'success');
        } else {
          downloadCsv(rows, `staff-performance-sales-${stamp}.csv`);
          showToast?.(`Exported ${rows.length} sales agent row(s) as CSV.`, 'success');
        }
      }
      setExportOpen(false);
    } finally {
      setExportBusy(false);
    }
  };

  const summaryTrend = tab === 'collectors' ? summary.collectedTrend : summary.revenueTrend;
  const noCollectorStops = tab === 'collectors'
    && collectors.length > 0
    && collectors.every((c) => !c.hasAssignments);

  const excludedLabel = accountUnavailableLabel(expectedMeta?.excludedNoScheduleAccounts);
  const excludedTip = (expectedMeta?.excludedNoScheduleAccountList || [])
    .map((a) => a.customerName)
    .filter(Boolean)
    .join(', ');

  const expectedTip = [
    `Current due: ${formatCurrency(expectedMeta?.branchCurrentDue || 0)}`,
    `Overdue carried in: ${formatCurrency(expectedMeta?.branchOverdueCarriedIn || 0)}`,
    excludedLabel && excludedTip ? `${excludedLabel}: ${excludedTip}` : excludedLabel,
  ].filter(Boolean).join('\n');

  const promisesKept = Number(summary.promisesKept) || 0;
  const promisesDue = Number(summary.promisesDue) || 0;
  const promisesWaiting = Number(summary.promisesWaiting) || 0;
  const promisesTotal = promisesDue + promisesWaiting;

  const collectorKpis = [
    {
      label: 'Collected',
      info: <InfoTip label="Collected meaning" text="Completed collection payments in the selected range. Hover the sub-line for expected breakdown." />,
      value: formatCurrency(summary.totalCollected || 0),
      sub: (
        <div>
          <div className="muted" style={{ fontSize: '0.8rem' }} title={expectedTip || undefined}>
            {(Number(expectedMeta?.branchExpected) || 0) > 0 ? (
              <>
                {summary.cashReceivedPct != null ? `${summary.cashReceivedPct}%` : '—'}
                {' of '}
                {formatCurrency(expectedMeta.branchExpected)}
                {' expected · cash received'}
              </>
            ) : (
              <>cash received</>
            )}
          </div>
          <div style={{ marginTop: 4 }}>
            <TrendText trend={summaryTrend} />
          </div>
          {showGoalBar && tab === 'collectors' ? (
            <GoalProgress actual={summary.totalCollected || 0} goal={branchCashGoal} label={cashGoalLabel} />
          ) : null}
        </div>
      ),
    },
    {
      label: 'Stops closed',
      info: <InfoTip label="Stops closed meaning" text="Collected / Partial / Early Settlement closes out of assigned Collection stops (leave excluded)." />,
      value: `${summary.visitsDone ?? 0} of ${summary.visitsAssigned ?? 0}`,
      sub: (
        <div className="muted" style={{ fontSize: '0.8rem' }}>
          {Number(summary.pastDueOpen) > 0
            ? `${summary.pastDueOpen} past due still open`
            : 'No past-due stops open'}
        </div>
      ),
    },
    {
      label: 'Promises kept',
      info: <InfoTip label="Promises kept meaning" text="Kept out of kept + broken for promise dates in range. Waiting promises are listed under the figure." />,
      value: promisesTotal <= 0 ? 'None due' : `${promisesKept} of ${promisesTotal}`,
      sub: (
        <div className="muted" style={{ fontSize: '0.8rem' }}>
          {promisesTotal <= 0
            ? 'None due'
            : promisesWaiting > 0
              ? `${promisesWaiting} waiting for ${promisesWaiting === 1 ? 'its' : 'their'} date`
              : 'No promises waiting'}
        </div>
      ),
    },
  ];

  const salesKpis = [
    {
      label: 'Confirmed revenue',
      info: <InfoTip label="Confirmed revenue meaning" text="Sum of Confirmed invoices in the selected range." />,
      value: formatCurrency(summary.totalConfirmedRevenue || 0),
      sub: (
        <div>
          <div style={{ marginTop: 4 }}>
            <TrendText trend={summaryTrend} />
          </div>
          {showGoalBar && tab === 'sales' ? (
            <GoalProgress actual={summary.totalConfirmedRevenue || 0} goal={branchSalesGoal} label={salesGoalLabel} />
          ) : null}
        </div>
      ),
    },
    {
      label: 'Prospects visited',
      info: (
        <InfoTip
          label="Prospects visited meaning"
          text="Distinct customers visited by each agent who had no Confirmed invoice before the visit date."
        />
      ),
      value: String(summary.prospectVisits ?? 0),
    },
    {
      label: 'Field activities',
      info: <InfoTip label="Field activities meaning" text="Sales field activity reports submitted in the range." />,
      value: String(summary.salesFieldActivities ?? 0),
    },
    {
      label: 'New customers',
      info: <InfoTip label="New customers meaning" text="Customers created and assigned to the agent in the range." />,
      value: String(summary.newCustomers ?? 0),
    },
    {
      label: 'Invoices',
      info: <InfoTip label="Invoices meaning" text="Count of Confirmed invoices in the range." />,
      value: String(summary.invoices ?? 0),
      sub: summary.avgInvoice != null ? (
        <div className="muted" style={{ fontSize: '0.8rem' }}>
          Average
          {' '}
          {formatCurrency(summary.avgInvoice)}
        </div>
      ) : null,
    },
  ];

  const collectorSummaryText = useMemo(() => {
    const parts = buildCollectorSummarySentences({
      summary,
      expected: expectedMeta,
      collectors,
    });
    return parts.join(' ');
  }, [summary, expectedMeta, collectors]);

  const salesSummaryText = useMemo(
    () => buildSalesSummarySentences({ summary }).join(' '),
    [summary],
  );

  const collectorLeaders = useMemo(() => {
    const assigned = collectors.filter((c) => c.hasAssignments);
    const topCash = pickLeader(collectors, (c) => c.collectedAmount);
    const topStops = pickLeader(assigned, (c) => c.productiveVisits);
    const topFar = pickLeader(collectors, (c) => c.fieldActivitiesCompleted);
    return [
      topCash ? {
        key: 'collections',
        label: 'Highest collections',
        name: topCash.row.name,
        valueLabel: formatCurrency(topCash.value),
        tip: 'Highest completed collections in this period.',
      } : null,
      topStops ? {
        key: 'stops',
        label: 'Most stops closed',
        name: topStops.row.name,
        valueLabel: `${topStops.value} closed`,
        tip: 'Most Collected / Partial / Early Settlement stops among collectors with assignments.',
      } : null,
      topFar ? {
        key: 'fars',
        label: 'Most field activities',
        name: topFar.row.name,
        valueLabel: `${topFar.value} FARs`,
        tip: 'Most field activity reports submitted in this period (not a weighted overall score).',
      } : null,
    ];
  }, [collectors]);

  const salesLeaders = useMemo(() => {
    const topRevenue = pickLeader(salesAgents, (a) => a.confirmedRevenue);
    const topVisits = pickLeader(salesAgents, (a) => a.visitsCompleted);
    const topProspects = pickLeader(salesAgents, (a) => a.prospectVisits);
    const topFar = pickLeader(salesAgents, (a) => a.fieldActivitiesCompleted);
    return [
      topRevenue ? {
        key: 'sales',
        label: 'Highest sales',
        name: topRevenue.row.name,
        valueLabel: formatCurrency(topRevenue.value),
        tip: 'Highest confirmed invoice revenue in this period.',
      } : null,
      topVisits ? {
        key: 'visits',
        label: 'Most visits completed',
        name: topVisits.row.name,
        valueLabel: `${topVisits.value} visits`,
        tip: 'Most completed Sales field visits in this period.',
      } : null,
      topProspects ? {
        key: 'prospects',
        label: 'Most prospects visited',
        name: topProspects.row.name,
        valueLabel: `${topProspects.value} ${topProspects.value === 1 ? 'prospect' : 'prospects'}`,
        tip: 'Most distinct customers visited who had no prior Confirmed invoice.',
      } : null,
      topFar ? {
        key: 'fars',
        label: 'Most field activities',
        name: topFar.row.name,
        valueLabel: `${topFar.value} FARs`,
        tip: 'Most field activity reports submitted in this period (not a weighted overall score).',
      } : null,
    ];
  }, [salesAgents]);

  const stopDonutData = useMemo(() => {
    const o = payload?.stopOutcomes || {};
    return [
      { name: 'Collected', count: Number(o.collected) || 0 },
      { name: 'Visited without payment', count: Number(o.visitedWithoutPayment) || 0 },
      { name: 'Past due and still open', count: Number(o.pastDueOpen) || 0 },
      { name: 'Not yet due', count: Number(o.notYetDue) || 0 },
    ];
  }, [payload?.stopOutcomes]);

  const cashSeries = useMemo(
    () => (payload?.chartGroupBy === 'week'
      ? (payload?.cashSeriesWeekly || [])
      : (payload?.cashSeries || [])),
    [payload?.chartGroupBy, payload?.cashSeriesWeekly, payload?.cashSeries],
  );
  const revenueSeries = useMemo(
    () => (payload?.chartGroupBy === 'week'
      ? (payload?.revenueSeriesWeekly || [])
      : (payload?.revenueSeries || [])),
    [payload?.chartGroupBy, payload?.revenueSeriesWeekly, payload?.revenueSeries],
  );

  const collectionsChartText = useMemo(() => buildCollectionsPerDayChartSentences({
    cashSeries,
    chartGroupBy: payload?.chartGroupBy,
    totalCollected: summary.totalCollected,
  }).join(' '), [cashSeries, payload?.chartGroupBy, summary.totalCollected]);

  const stopOutcomesChartText = useMemo(
    () => buildStopOutcomesChartSentences({ stopOutcomes: payload?.stopOutcomes }).join(' '),
    [payload?.stopOutcomes],
  );

  const revenueChartText = useMemo(() => buildRevenuePerDayChartSentences({
    revenueSeries,
    chartGroupBy: payload?.chartGroupBy,
    totalRevenue: summary.totalConfirmedRevenue,
  }).join(' '), [revenueSeries, payload?.chartGroupBy, summary.totalConfirmedRevenue]);

  const revenueByAgentChartText = useMemo(
    () => buildRevenueByAgentChartSentences({ revenueByAgent: payload?.revenueByAgent }).join(' '),
    [payload?.revenueByAgent],
  );

  const statusControl = (
    <label
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        margin: 0,
        fontSize: '0.85rem',
        whiteSpace: 'nowrap',
      }}
    >
      <span className="muted">Status</span>
      <select
        className="filter-select"
        value={statusFilter}
        onChange={(e) => changeStatus(e.target.value)}
        aria-label="Staff status filter"
      >
        <option value="active">Active</option>
        <option value="inactive">Inactive</option>
        <option value="all">All</option>
      </select>
    </label>
  );

  const toolbarRow = (
    <div
      className="list-section-toolbar"
      style={{
        marginBottom: 0,
        gap: 12,
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
      }}
    >
      <div className="segmented-control" role="group" aria-label="Staff role">
        <button
          className={tab === 'collectors' ? 'segment active' : 'segment'}
          type="button"
          onClick={() => changeTab('collectors')}
        >
          Collectors (
          {collectors.length}
          )
        </button>
        <button
          className={tab === 'sales' ? 'segment active' : 'segment'}
          type="button"
          onClick={() => changeTab('sales')}
        >
          Sales Agents (
          {salesAgents.length}
          )
        </button>
      </div>
      <div className="staff-perf-toolbar-right" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <DateRangePopover
          buttonLabel={rangeLabel}
          preset={preset}
          from={from}
          to={to}
          presets={STAFF_PERF_RANGE_PRESETS}
          open={rangeOpen}
          onOpenChange={setRangeOpen}
          onApply={applyRange}
        />
        <button className="button secondary" type="button" onClick={() => setExportOpen(true)}>
          Export File
        </button>
        <button className="button secondary" type="button" onClick={openTargets}>
          Set branch goal
        </button>
        <button
          className="button secondary"
          type="button"
          onClick={() => setHowOpen(true)}
        >
          How is this calculated?
        </button>
      </div>
    </div>
  );

  if (loading && !payload) {
    return <LoadingState message="Loading staff performance…" />;
  }

  return (
    <div className="page">
      {error && !payload ? (
        <>
          <section className="panel content-panel" style={{ marginBottom: 12 }}>
            {toolbarRow}
          </section>
          <EmptyState title="Could not load performance" description={error} />
        </>
      ) : (
        <>
          <section className="panel content-panel" style={{ marginBottom: 12 }}>
            {toolbarRow}
          </section>

          <ReportCard style={{ marginBottom: 12 }}>
            <div style={{
              border: '1px solid rgba(21, 52, 80, 0.12)',
              borderRadius: 8,
              overflow: 'hidden',
            }}
            >
              <KpiStrip items={tab === 'collectors' ? collectorKpis : salesKpis} />
            </div>
            {tab === 'collectors' && excludedLabel ? (
              <p className="muted" style={{ margin: '10px 0 0', fontSize: '0.8rem' }} title={excludedTip || undefined}>
                {excludedLabel}
              </p>
            ) : null}
            <DescriptiveCallout
              text={tab === 'collectors' ? collectorSummaryText : salesSummaryText}
              empty={tab === 'collectors'
                ? noCollectorStops
                : ((Number(summary.totalConfirmedRevenue) || 0) <= 0 && (Number(summary.invoices) || 0) <= 0)}
            />
            <PeriodLeaders items={tab === 'collectors' ? collectorLeaders : salesLeaders} />
            <p className="muted" style={{ margin: '8px 0 0', fontSize: '0.75rem' }}>
              Leaders use the same figures as the ranking table below. There is no composite performance score.
            </p>
          </ReportCard>

          {loading ? (
            <div className="bm-reports-chart-row" style={{ marginBottom: 12 }}>
              <ReportCardSkeleton title={tab === 'collectors' ? 'Collections per day' : 'Confirmed revenue per day'} shape="chart" />
              <ReportCardSkeleton title={tab === 'collectors' ? 'How stops ended' : 'Revenue by agent'} shape="chart" />
            </div>
          ) : tab === 'collectors' ? (
            <div className="bm-reports-chart-row" style={{ marginBottom: 12 }}>
              <ReportCard title={payload?.chartGroupBy === 'week' ? 'Collections per week' : 'Collections per day'}>
                <DayBarChart
                  series={cashSeries}
                  groupBy={payload?.chartGroupBy}
                  valueLabel="Collected"
                />
                <DescriptiveCallout
                  text={collectionsChartText}
                  empty={!cashSeries.some((r) => (Number(r.amount) || 0) > 0)}
                />
              </ReportCard>
              <ReportCard title="How stops ended">
                <DonutWithLegend
                  data={stopDonutData}
                  valueKey="count"
                  nameKey="name"
                  valueFormatter={(v) => String(v)}
                  centerLabel="Stops"
                  centerValue={String(payload?.stopOutcomes?.total || 0)}
                  legendNameLabel="Label"
                  legendValueLabel="Count"
                />
                <DescriptiveCallout
                  text={stopOutcomesChartText}
                  empty={(Number(payload?.stopOutcomes?.total) || 0) <= 0}
                />
              </ReportCard>
            </div>
          ) : (
            <div className="bm-reports-chart-row" style={{ marginBottom: 12 }}>
              <ReportCard title={payload?.chartGroupBy === 'week' ? 'Confirmed revenue per week' : 'Confirmed revenue per day'}>
                <DayBarChart
                  series={revenueSeries}
                  groupBy={payload?.chartGroupBy}
                  valueLabel="Revenue"
                />
                <DescriptiveCallout
                  text={revenueChartText}
                  empty={!revenueSeries.some((r) => (Number(r.amount) || 0) > 0)}
                />
              </ReportCard>
              <ReportCard title="Revenue by agent">
                <DonutWithLegend
                  data={payload?.revenueByAgent || []}
                  valueKey="amount"
                  nameKey="name"
                  valueFormatter={formatCurrency}
                  centerLabel="Total"
                  legendNameLabel="Agent"
                  legendValueLabel="PHP"
                />
                <DescriptiveCallout
                  text={revenueByAgentChartText}
                  empty={!(payload?.revenueByAgent || []).some((r) => (Number(r.amount) || 0) > 0)}
                />
              </ReportCard>
            </div>
          )}

          {tab === 'collectors' ? (
            <section className="panel content-panel relative overflow-hidden" style={{ marginTop: 12 }}>
              <div className="list-section-header" style={{ justifyContent: 'flex-end' }}>
                {statusControl}
              </div>
              {noCollectorStops ? (
                <div
                  className="analysis-box analysis-box-amber"
                  style={{ marginBottom: 12, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between' }}
                  role="status"
                >
                  <p style={{ margin: 0, fontSize: '0.85rem' }}>
                    No stops were assigned in this period.
                    {summary.lastCollectionAt
                      ? ` Last collection recorded ${formatDisplayDate(summary.lastCollectionAt)}.`
                      : ''}
                  </p>
                </div>
              ) : null}
              {!collectors.length ? (
                <EmptyState title="No collectors" description="No staff match this status filter." />
              ) : (
                <>
                  <div className="corvex-table-wrapper" role="region" aria-label="Collectors table" tabIndex={0}>
                    <table className="corvex-table" style={{ tableLayout: 'fixed', width: '100%' }}>
                      <colgroup>
                        <col style={{ width: '88px' }} />
                        <col />
                        {showBranchCol ? <col style={{ width: '14%' }} /> : null}
                        <col style={{ width: '18%' }} />
                        <col style={{ width: '16%' }} />
                        <col style={{ width: '14%' }} />
                        <col style={{ width: '88px' }} />
                        <col style={{ width: '88px' }} />
                      </colgroup>
                      <thead>
                        <tr>
                          <TipHeader
                            label="Rank"
                            tip="Position by collected amount in the selected period. Highest collection is #1."
                          />
                          <TipHeader
                            label="Collector"
                            tip="Staff on this branch. Last activity is the latest payment or completed collection stop (all time)."
                            sortable
                            sortDir={sortKey === 'name' ? sortDir : null}
                            onSort={() => toggleSort('name')}
                          />
                          {showBranchCol ? <TipHeader label="Branch" tip="Home branch." /> : null}
                          <TipHeader
                            label="Collected"
                            tip="Completed payments in the selected range versus that collector’s expected amount."
                            align="right"
                            sortable
                            sortDir={sortKey === 'collected' ? sortDir : null}
                            onSort={() => toggleSort('collected')}
                          />
                          <TipHeader
                            label="Stops"
                            tip="Closed stops out of assigned Collection stops in the range."
                            sortable
                            sortDir={sortKey === 'visits' ? sortDir : null}
                            onSort={() => toggleSort('visits')}
                          />
                          <TipHeader
                            label="Promises"
                            tip="Kept out of kept + broken + waiting for promise dates in the range."
                            align="right"
                            sortable
                            sortDir={sortKey === 'promises' ? sortDir : null}
                            onSort={() => toggleSort('promises')}
                          />
                          <TipHeader
                            label="FARs"
                            tip="Field activity reports submitted in the range (not superseded)."
                            align="right"
                            sortable
                            sortDir={sortKey === 'activities' ? sortDir : null}
                            onSort={() => toggleSort('activities')}
                          />
                          <th className="table-actions" style={{ textAlign: 'right' }}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {paginationCollectors.paginatedData.map((c) => {
                          const expectedAmt = Number(c.expectedCollection) || 0;
                          const expectedTitle = expectedAmt > 0
                            ? [
                              `Current due: ${formatCurrency(c.expectedCurrentDue || 0)}`,
                              `Overdue carried in: ${formatCurrency(c.expectedOverdueCarriedIn || 0)}`,
                            ].join('\n')
                            : undefined;
                          return (
                            <tr key={c.id}>
                              <td style={{ whiteSpace: 'nowrap' }}>
                                <RankMark rank={collectorRanks.get(String(c.id))} />
                              </td>
                              <td>
                                <strong>
                                  {c.name}
                                </strong>
                                <div className="muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
                                  {formatLastActivity(c.lastActivityAt)}
                                </div>
                              </td>
                              {showBranchCol ? <td>{c.branchName || '—'}</td> : null}
                              <td title={expectedTitle}>
                                <ThinMoneyBar
                                  amount={c.collectedAmount}
                                  baseline={expectedAmt > 0 ? expectedAmt : 0}
                                  sub={expectedAmt > 0 ? `of ${formatCurrency(expectedAmt)} expected` : null}
                                />
                              </td>
                              <td>
                                <VisitStackBar row={c} />
                              </td>
                              <td style={{ textAlign: 'right' }}>
                                {c.hasAssignments ? formatPromisesLabel(c) : <span className="muted">—</span>}
                              </td>
                              <td style={{ textAlign: 'right' }}>{c.fieldActivitiesCompleted ?? 0}</td>
                              <td className="table-actions">
                                <RowActionMenu
                                  label={`Actions for ${c.name}`}
                                  items={[
                                    {
                                      key: 'scorecard',
                                      label: 'View scorecard',
                                      onSelect: () => openScorecard('collector', c.id),
                                    },
                                    {
                                      key: 'dispatch',
                                      label: 'Open dispatch',
                                      onSelect: () => openCollectorDispatch(c.id),
                                    },
                                  ]}
                                />
                              </td>
                            </tr>
                          );
                        })}
                        {(Number(expectedMeta?.unassigned?.expected) || 0) > 0 ? (
                          <tr>
                            <td>
                              <strong>Unassigned</strong>
                              <div className="muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
                                No account manager
                              </div>
                            </td>
                            {showBranchCol ? <td>—</td> : null}
                            <td>
                              <ThinMoneyBar
                                amount={0}
                                baseline={Number(expectedMeta.unassigned.expected) || 0}
                                sub={`of ${formatCurrency(expectedMeta.unassigned.expected)} expected`}
                              />
                            </td>
                            <td className="muted">—</td>
                            <td className="muted" style={{ textAlign: 'right' }}>—</td>
                            <td />
                          </tr>
                        ) : null}
                      </tbody>
                    </table>
                  </div>
                  <Pagination {...paginationCollectors} />
                </>
              )}
            </section>
          ) : null}

          {tab === 'sales' ? (
            <section className="panel content-panel relative overflow-hidden" style={{ marginTop: 12 }}>
              <div className="list-section-header" style={{ justifyContent: 'flex-end' }}>
                {statusControl}
              </div>
              {!salesAgents.length ? (
                <EmptyState title="No sales agents" description="No staff match this status filter." />
              ) : (
                <>
                  <div className="corvex-table-wrapper" role="region" aria-label="Sales agents table" tabIndex={0}>
                    <table className="corvex-table" style={{ tableLayout: 'fixed', width: '100%' }}>
                      <colgroup>
                        <col style={{ width: '88px' }} />
                        <col />
                        {showBranchCol ? <col style={{ width: '12%' }} /> : null}
                        <col style={{ width: '16%' }} />
                        <col style={{ width: '10%' }} />
                        <col style={{ width: '13%' }} />
                        <col style={{ width: '9%' }} />
                        <col style={{ width: '13%' }} />
                        <col style={{ width: '10%' }} />
                        <col style={{ width: '88px' }} />
                      </colgroup>
                      <thead>
                        <tr>
                          <TipHeader
                            label="Rank"
                            tip="Position by confirmed revenue in the selected period. Highest sales is #1."
                          />
                          <TipHeader
                            label="Sales agent"
                            tip="Sales staff on this branch. Last activity is the latest confirmed invoice or completed sales stop (all time)."
                            sortable
                            sortDir={sortKey === 'name' ? sortDir : null}
                            onSort={() => toggleSort('name')}
                          />
                          {showBranchCol ? <TipHeader label="Branch" tip="Home branch." /> : null}
                          <TipHeader
                            label="Confirmed revenue"
                            tip="Sum of Confirmed invoices in the range."
                            align="right"
                            sortable
                            sortDir={sortKey === 'revenue' ? sortDir : null}
                            onSort={() => toggleSort('revenue')}
                          />
                          <TipHeader
                            label="Visits"
                            tip="Completed Sales field visits out of assigned visits in the range."
                            align="right"
                            sortable
                            sortDir={sortKey === 'visits' ? sortDir : null}
                            onSort={() => toggleSort('visits')}
                          />
                          <TipHeader
                            label="Prospects visited"
                            tip="Distinct customers visited who had no Confirmed invoice before the visit date."
                            align="right"
                            sortable
                            sortDir={sortKey === 'prospects' ? sortDir : null}
                            onSort={() => toggleSort('prospects')}
                          />
                          <TipHeader
                            label="FARs"
                            tip="Field activity reports submitted in the range (not superseded)."
                            align="right"
                            sortable
                            sortDir={sortKey === 'activities' ? sortDir : null}
                            onSort={() => toggleSort('activities')}
                          />
                          <TipHeader
                            label="New customers"
                            tip="Customers created and assigned in the range."
                            align="right"
                            sortable
                            sortDir={sortKey === 'customers' ? sortDir : null}
                            onSort={() => toggleSort('customers')}
                          />
                          <TipHeader
                            label="Invoices"
                            tip="Count of Confirmed invoices in the range."
                            align="right"
                            sortable
                            sortDir={sortKey === 'invoices' ? sortDir : null}
                            onSort={() => toggleSort('invoices')}
                          />
                          <th className="table-actions" style={{ textAlign: 'right' }}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {paginationSales.paginatedData.map((a) => (
                          <tr key={a.id}>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              <RankMark rank={salesRanks.get(String(a.id))} />
                            </td>
                            <td>
                              <strong>
                                {a.name}
                              </strong>
                              <div className="muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
                                {formatLastActivity(a.lastActivityAt)}
                              </div>
                            </td>
                            {showBranchCol ? <td>{a.branchName || '—'}</td> : null}
                            <td>
                              <ThinMoneyBar
                                amount={a.confirmedRevenue}
                                baseline={0}
                              />
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              {a.visitsAssigned > 0
                                ? `${a.visitsCompleted ?? 0} of ${a.visitsAssigned}`
                                : (a.visitsCompleted > 0 ? String(a.visitsCompleted) : <span className="muted">—</span>)}
                            </td>
                            <td style={{ textAlign: 'right' }}>{a.prospectVisits ?? 0}</td>
                            <td style={{ textAlign: 'right' }}>{a.fieldActivitiesCompleted ?? 0}</td>
                            <td style={{ textAlign: 'right' }}>{a.newCustomers ?? 0}</td>
                            <td style={{ textAlign: 'right' }}>{a.invoiceCount ?? 0}</td>
                            <td className="table-actions" style={{ textAlign: 'right' }}>
                              <RowActionMenu
                                label={`Actions for ${a.name}`}
                                items={[
                                  {
                                    key: 'scorecard',
                                    label: 'View scorecard',
                                    onSelect: () => openScorecard('sales', a.id),
                                  },
                                  {
                                    key: 'dispatch',
                                    label: 'Open dispatch',
                                    onSelect: () => openSalesDispatch(a.id),
                                  },
                                ]}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <Pagination {...paginationSales} />
                </>
              )}
            </section>
          ) : null}

          <p className="muted" style={{ marginTop: 12, fontSize: '0.8rem', lineHeight: 1.4 }}>
            Figures cover the selected range. Confirmed leave days are excluded from missed visits and assigned stops. Early settlements count at cash received. There is no single score.
          </p>
        </>
      )}

      <ConfirmModal
        open={howOpen}
        title="How is this calculated?"
        description="Plain-language formulas for the measures on this page."
        confirmLabel="Got it"
        cancelLabel="Back"
        onCancel={() => setHowOpen(false)}
        onConfirm={() => setHowOpen(false)}
      >
        {STAFF_PERF_CALC_COPY}
      </ConfirmModal>

      <SetBranchGoalModal
        open={targetsOpen}
        onClose={() => setTargetsOpen(false)}
        showToast={showToast}
        initialPeriod={payload?.targetsBucket === 'month' ? 'month' : 'week'}
        onSaved={() => { void reloadStaffPerf(); }}
      />

      <ConfirmModal
        open={exportOpen}
        title="Export File"
        description={`Export visible rows for ${rangeLabel}.`}
        confirmLabel="Export"
        cancelLabel="Cancel"
        busy={exportBusy}
        busyLabel="Exporting…"
        onCancel={() => { if (!exportBusy) setExportOpen(false); }}
        onConfirm={runExport}
      >
        <div className="form-group" style={{ marginTop: 8 }}>
          <label className="muted" htmlFor="staff-perf-export-format">Format</label>
          <select
            id="staff-perf-export-format"
            className="filter-select"
            value={exportFormat}
            disabled={exportBusy}
            onChange={(e) => setExportFormat(e.target.value)}
          >
            <option value="csv">CSV</option>
            <option value="pdf">PDF</option>
          </select>
        </div>
      </ConfirmModal>
    </div>
  );
}
