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
import { ConfirmModal } from '../shared/ConfirmModal';
import { DateRangePopover, STAFF_PERF_RANGE_PRESETS } from '../shared/DateRangePopover.jsx';
import { EmptyState } from '../shared/EmptyState';
import { InfoTip } from '../shared/InfoTip';
import { LoadingState } from '../shared/LoadingState';
import { Pagination } from '../shared/Pagination';
import { RowActionMenu } from '../shared/RowActionMenu';
import { SetBranchGoalModal } from './SetBranchGoalModal.jsx';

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
      if (legacyPeriod === 'month') preset = 'this_month';
      else preset = 'this_week';
    }
    if (preset && preset !== 'custom' && (!from || !to)) {
      const r = getPresetDateRange(preset);
      from = r.startDate;
      to = r.endDate;
    }
    if (!preset) preset = from && to ? 'custom' : 'this_week';
    if ((!from || !to) && preset !== 'custom') {
      const r = getPresetDateRange(preset === 'custom' ? 'this_week' : preset);
      from = r.startDate;
      to = r.endDate;
      if (preset === 'custom') preset = 'this_week';
    }
    return { tab, status, preset, from, to };
  } catch {
    const r = getPresetDateRange('this_week');
    return {
      tab: 'collectors',
      status: 'active',
      preset: 'this_week',
      from: r.startDate,
      to: r.endDate,
    };
  }
}

function cashReceivedPctLocal(collected, expected) {
  const exp = Number(expected) || 0;
  if (exp <= 0) return null;
  return Math.round(((Number(collected) || 0) / exp) * 1000) / 10;
}

function formatExpectedCash(row) {
  const collected = Number(row?.collectedAmount) || 0;
  const expected = Number(row?.expectedCollection) || 0;
  if (expected <= 0) {
    return { primary: formatCurrency(collected), sub: null, title: null };
  }
  const pct = row?.cashReceivedPct != null ? row.cashReceivedPct : cashReceivedPctLocal(collected, expected);
  const title = [
    `Current due: ${formatCurrency(row.expectedCurrentDue || 0)}`,
    `Overdue carried in: ${formatCurrency(row.expectedOverdueCarriedIn || 0)}`,
    'Z% is cash received and may exceed 100%.',
  ].join('\n');
  return {
    primary: `Collected ${formatCurrency(collected)} of ${formatCurrency(expected)} expected (${pct}%)`,
    sub: 'cash received',
    title,
  };
}

function formatRateComparison(label, previousPct, usual) {
  const lines = [];
  if (previousPct != null && Number.isFinite(Number(previousPct))) {
    lines.push(`Previous period: ${previousPct}%`);
  } else {
    lines.push('Previous period: —');
  }
  if (usual == null) {
    // custom / non week-month presets
  } else if (!usual.enough) {
    lines.push('Usual (last 3 periods): Not enough history');
  } else if (usual.value != null) {
    lines.push(`Usual (last 3 periods): ${usual.value}%`);
  }
  return lines.length ? (
    <div className="muted" style={{ fontSize: '0.72rem', marginTop: 2 }} title={label}>
      {lines.map((l) => <div key={l}>{l}</div>)}
    </div>
  ) : null;
}

function formatPromisesLabel(row) {
  const due = Number(row?.promisesDue) || 0;
  if (due <= 0) return 'None due';
  const kept = Number(row?.promisesKept) || 0;
  return `${kept} of ${due} kept`;
}

function formatVisitsLabel(row) {
  if (!row?.hasAssignments) return 'No assignments';
  const done = Number(row.productiveVisits) || 0;
  const assigned = Number(row.visitsAssigned) || 0;
  return `${done} of ${assigned} done`;
}

function formatLastActivity(iso) {
  if (!iso) return 'No activity yet';
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return 'No activity yet';
  const diffMs = Date.now() - ts;
  if (diffMs < 0) return 'No activity yet';
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'Last activity: just now';
  if (mins < 60) return `Last activity: ${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `Last activity: ${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `Last activity: ${days}d ago`;
  return `Last activity: ${formatDisplayDate(iso)}`;
}

function collectorStatusChip(row) {
  if (!row?.hasAssignments) return { label: 'No assignments', tone: 'muted' };
  if ((Number(row.missedVisits) || 0) > 0) return { label: 'Has missed visits', tone: 'warn' };
  if ((Number(row.leaveDaysExcluded) || 0) > 0) return { label: 'On approved leave', tone: 'info' };
  return null;
}

function salesStatusChip(row) {
  if (!row?.hasAssignments) return { label: 'No assignments', tone: 'muted' };
  return null;
}

function StatusChip({ chip }) {
  if (!chip) return null;
  const colors = {
    muted: { bg: '#f1f5f9', fg: '#475569' },
    warn: { bg: '#fff7ed', fg: '#c2410c' },
    info: { bg: '#eff6ff', fg: '#1d4ed8' },
    ok: { bg: '#ecfdf5', fg: '#047857' },
  };
  const c = colors[chip.tone] || colors.muted;
  return (
    <span
      style={{
        display: 'inline-block',
        marginTop: 4,
        padding: '2px 8px',
        borderRadius: 999,
        fontSize: '0.72rem',
        fontWeight: 600,
        background: c.bg,
        color: c.fg,
      }}
    >
      {chip.label}
    </span>
  );
}

function TipHeader({ label, tip, align = 'left', sortable = false, sortDir = null, onSort }) {
  return (
    <th style={{ textAlign: align }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, justifyContent: align === 'right' ? 'flex-end' : 'flex-start', width: '100%' }}>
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

function ThinMoneyBar({ amount, baseline }) {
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
    </div>
  );
}

function VisitStackBar({ row }) {
  if (!row?.hasAssignments) {
    return <span className="muted">No assignments</span>;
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
      <div style={{ fontWeight: 600 }}>{formatVisitsLabel(row)}</div>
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
        title={`Collected ${productive} · Visited, no payment ${noPay} · Missed ${missed}`}
      >
        <div style={seg(productive, '#0f766e')} />
        <div style={seg(noPay, '#ca8a04')} />
        <div style={seg(missed, '#dc2626')} />
      </div>
    </div>
  );
}

function TrendText({ trend }) {
  if (!trend?.label) return null;
  if (trend.direction == null || trend.label === 'No prior data') {
    return <span className="muted" style={{ fontSize: '0.85rem' }}>No prior data</span>;
  }
  const color = trend.direction === 'up'
    ? '#047857'
    : trend.direction === 'down'
      ? '#b91c1c'
      : 'var(--text-secondary)';
  return <span style={{ fontSize: '0.85rem', color, fontWeight: 600 }}>{trend.label}</span>;
}

const STAFF_PERF_CALC_COPY = (
  <div style={{ display: 'grid', gap: 8, fontSize: '0.9rem' }}>
    <p style={{ margin: 0 }}>
      <strong>Cash collected</strong>
      {' '}
      — sum of Completed collection payments posted by the collector.
    </p>
    <p style={{ margin: 0 }}>
      <strong>Visits done</strong>
      {' '}
      — Collected, Partial, or Early Settlement closes. Leave days are excluded from the assigned count.
    </p>
    <p style={{ margin: 0 }}>
      <strong>Visited, no payment</strong>
      {' '}
      — Promise to Pay, Customer Unavailable, or Customer Refused (from field reports).
    </p>
    <p style={{ margin: 0 }}>
      <strong>Missed visits</strong>
      {' '}
      — Pending Collection stops before today, excluding Confirmed leave days.
    </p>
    <p style={{ margin: 0 }}>
      <strong>Promises kept</strong>
      {' '}
      — kept out of kept+broken promises due in the period (by promise date).
    </p>
    <p style={{ margin: 0 }}>
      There is no single score. Each measure is shown on its own.
    </p>
  </div>
);

function buildNeedsAttention(collectors) {
  const lines = [];
  for (const c of collectors) {
    if (!c.hasAssignments) continue;
    const missed = Number(c.missedVisits) || 0;
    const collected = Number(c.collectedAmount) || 0;
    if (missed <= 0 && collected > 0) continue;
    const parts = [];
    if (missed > 0) parts.push(`${missed} missed visit${missed === 1 ? '' : 's'}`);
    if (collected <= 0) parts.push(`${formatCurrency(0)} collected`);
    if (parts.length) lines.push(`${c.name} has ${parts.join(' and ')}.`);
  }
  return lines;
}

function periodTargetsRelevant(periodTargets, tab) {
  if (!periodTargets) return false;
  if (tab === 'collectors') {
    return periodTargets.cashCollected != null && periodTargets.cashCollected !== '';
  }
  return periodTargets.salesRevenue != null && periodTargets.salesRevenue !== '';
}

function sortRows(rows, { tab, sortKey, sortDir }) {
  const list = [...rows];
  const dir = sortDir === 'asc' ? 1 : -1;
  list.sort((a, b) => {
    if (Boolean(a.hasAssignments) !== Boolean(b.hasAssignments)) {
      return a.hasAssignments ? -1 : 1;
    }
    let cmp = 0;
    if (tab === 'collectors') {
      if (sortKey === 'name') cmp = String(a.name).localeCompare(String(b.name));
      else if (sortKey === 'visits') cmp = (Number(a.productiveVisits) || 0) - (Number(b.productiveVisits) || 0);
      else if (sortKey === 'promises') cmp = (Number(a.promisesKeptRate) || -1) - (Number(b.promisesKeptRate) || -1);
      else cmp = (Number(a.collectedAmount) || 0) - (Number(b.collectedAmount) || 0);
    } else if (sortKey === 'name') {
      cmp = String(a.name).localeCompare(String(b.name));
    } else if (sortKey === 'customers') {
      cmp = (Number(a.newCustomers) || 0) - (Number(b.newCustomers) || 0);
    } else if (sortKey === 'invoices') {
      cmp = (Number(a.invoiceCount) || 0) - (Number(b.invoiceCount) || 0);
    } else {
      cmp = (Number(a.confirmedRevenue) || 0) - (Number(b.confirmedRevenue) || 0);
    }
    if (cmp !== 0) return cmp * dir;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
  return list;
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

  const syncUrl = (next) => {
    const params = new URLSearchParams();
    params.set('tab', next.tab);
    params.set('preset', next.preset);
    params.set('from', next.from);
    params.set('to', next.to);
    params.set('status', next.status);
    navigate(`${opsBase}/staff-performance?${params.toString()}`);
  };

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
    if (result.success && result.data) setPayload(result.data);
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
  const showSalesVisitCol = salesAgents.some((a) => a.hasSalesVisits);

  const sortedCollectors = useMemo(
    () => sortRows(collectors, { tab: 'collectors', sortKey, sortDir }),
    [collectors, sortKey, sortDir],
  );
  const sortedSales = useMemo(
    () => sortRows(salesAgents, { tab: 'sales', sortKey, sortDir }),
    [salesAgents, sortKey, sortDir],
  );

  const paginationCollectors = usePagination(sortedCollectors, { resetKey: `${from}-${to}-collectors-${sortKey}-${sortDir}` });
  const paginationSales = usePagination(sortedSales, { resetKey: `${from}-${to}-sales-${sortKey}-${sortDir}` });

  const rangeLabel = payload?.displayRange
    || `${formatDisplayDate(from)} – ${formatDisplayDate(to)}`;
  const periodLabel = payload?.periodLabel || rangeLabel;

  const needsAttention = useMemo(
    () => (tab === 'collectors' ? buildNeedsAttention(collectors) : []),
    [tab, collectors],
  );

  const branchCashGoal = periodTargets?.cashCollected != null ? Number(periodTargets.cashCollected) : null;
  const branchSalesGoal = periodTargets?.salesRevenue != null ? Number(periodTargets.salesRevenue) : null;
  const cashGoalLabel = periodTargets?.cashGoalMeta?.label || 'cash';
  const salesGoalLabel = periodTargets?.salesGoalMeta?.label || 'sales';
  const topCollectorCash = collectors.reduce((max, c) => Math.max(max, Number(c.collectedAmount) || 0), 0);
  const topSalesRevenue = salesAgents.reduce((max, a) => Math.max(max, Number(a.confirmedRevenue) || 0), 0);
  // Never apply branch goals per person — bars always compare to top performer.
  const collectorBarBaseline = topCollectorCash;
  const salesBarBaseline = topSalesRevenue;
  const barLegend = 'Bars compare to the branch\'s top performer';
  const expectedMeta = payload?.expectedCollection || null;

  const chartGroupBy = payload?.chartGroupBy || 'day';
  const chartRows = useMemo(() => {
    if (tab === 'sales') {
      const series = chartGroupBy === 'week'
        ? (payload?.revenueSeriesWeekly || [])
        : (payload?.revenueSeries || []);
      return series.map((p) => ({
        key: p.weekStart || p.day,
        label: formatDisplayDate(p.weekStart || p.day),
        amount: Number(p.amount) || 0,
      }));
    }
    const series = chartGroupBy === 'week'
      ? (payload?.cashSeriesWeekly || [])
      : (payload?.cashSeries || []);
    return series.map((p) => ({
      key: p.weekStart || p.day,
      label: formatDisplayDate(p.weekStart || p.day),
      amount: Number(p.amount) || 0,
    }));
  }, [tab, chartGroupBy, payload]);

  const chartAllZero = chartRows.length > 0 && chartRows.every((r) => !r.amount);
  const chartTitle = tab === 'sales'
    ? (chartGroupBy === 'week' ? 'Confirmed revenue per week' : 'Confirmed revenue per day')
    : (chartGroupBy === 'week' ? 'Collected per week' : 'Collected per day');
  const chartEmpty = tab === 'sales'
    ? 'No confirmed revenue in this period'
    : 'No collections in this period';

  const hasTargetsForTab = targetsApplicable && periodTargetsRelevant(periodTargets, tab);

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
            visits: formatVisitsLabel(c),
            promises: formatPromisesLabel(c),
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

  if (loading && !payload) {
    return <LoadingState message="Loading staff performance…" />;
  }

  return (
    <div className="page">
      <section className="panel content-panel" style={{ marginBottom: 12 }}>
        <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center">
          <div>
            <h3 style={{ margin: 0 }}>Staff Performance</h3>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Review collection and sales work for {branchName || 'your branch'}.
            </p>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
              {periodLabel}
              {showBranchCol ? ' · Organization-wide view' : ''}
            </p>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <button className="button secondary" type="button" onClick={openTargets}>
              Set branch goal
            </button>
            <button className="button" type="button" onClick={() => setExportOpen(true)}>
              Export File
            </button>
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
          </div>
        </div>
      </section>

      {error && !payload ? (
        <EmptyState title="Could not load performance" description={error} />
      ) : (
        <section className="panel content-panel" style={{ marginBottom: 12 }}>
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
                Collectors ({collectors.length})
              </button>
              <button
                className={tab === 'sales' ? 'segment active' : 'segment'}
                type="button"
                onClick={() => changeTab('sales')}
              >
                Sales Agents ({salesAgents.length})
              </button>
            </div>
            <div
              style={{
                display: 'flex',
                flexWrap: 'nowrap',
                gap: 10,
                alignItems: 'center',
                marginLeft: 'auto',
              }}
            >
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
              <button
                className="button ghost"
                type="button"
                onClick={() => setHowOpen(true)}
                style={{ fontSize: '0.85rem', whiteSpace: 'nowrap', paddingInline: 8 }}
              >
                How is this calculated?
              </button>
            </div>
          </div>

          <div
            style={{
              marginTop: 14,
              paddingTop: 14,
              borderTop: '1px solid rgba(21, 52, 80, 0.08)',
              display: 'flex',
              flexWrap: 'wrap',
              gap: 16,
              alignItems: 'flex-end',
              justifyContent: 'space-between',
            }}
          >
            <div
              className="ci-summary-strip"
              style={{
                marginTop: 0,
                paddingTop: 0,
                borderTop: 'none',
                flex: '1 1 280px',
                minWidth: 0,
              }}
            >
              {tab === 'collectors' ? (
                <>
                  <div className="ci-summary-item">
                    <span className="muted">Collected</span>
                    <strong>{formatCurrency(summary.totalCollected || 0)}</strong>
                  </div>
                  <div className="ci-summary-item">
                    <span className="muted">Visits done</span>
                    <strong>
                      {summary.visitsDone ?? 0}
                      {' '}
                      of
                      {' '}
                      {summary.visitsAssigned ?? 0}
                    </strong>
                  </div>
                  <div className="ci-summary-item">
                    <span className="muted">Promises kept</span>
                    <strong>
                      {summary.promisesKept ?? 0}
                      {' '}
                      of
                      {' '}
                      {summary.promisesDue ?? 0}
                    </strong>
                  </div>
                </>
              ) : (
                <>
                  <div className="ci-summary-item">
                    <span className="muted">Confirmed revenue</span>
                    <strong>{formatCurrency(summary.totalConfirmedRevenue || 0)}</strong>
                  </div>
                  <div className="ci-summary-item">
                    <span className="muted">New customers</span>
                    <strong>{summary.newCustomers ?? 0}</strong>
                  </div>
                  <div className="ci-summary-item">
                    <span className="muted">Invoices</span>
                    <strong>{summary.invoices ?? 0}</strong>
                  </div>
                </>
              )}
            </div>
            <div style={{ flex: '0 0 auto', paddingBottom: 2 }}>
              <TrendText trend={summaryTrend} />
            </div>
          </div>

          {tab === 'collectors' && expectedMeta ? (
            <>
              <p style={{ margin: '12px 0 0', fontSize: '0.9rem' }} title={[
                `Current due: ${formatCurrency(expectedMeta.branchCurrentDue || 0)}`,
                `Overdue carried in: ${formatCurrency(expectedMeta.branchOverdueCarriedIn || 0)}`,
                expectedMeta.excludedNoScheduleAccounts
                  ? `Expected unavailable for ${expectedMeta.excludedNoScheduleAccounts} accounts`
                  : null,
              ].filter(Boolean).join('\n')}
              >
                {(Number(expectedMeta.branchExpected) || 0) > 0 ? (
                  <>
                    Collected {formatCurrency(summary.totalCollected || 0)} of {formatCurrency(expectedMeta.branchExpected)} expected
                    {expectedMeta.cashReceivedPct != null ? ` (${expectedMeta.cashReceivedPct}%)` : ''}
                    <span className="muted"> · cash received</span>
                  </>
                ) : (
                  <>Collected {formatCurrency(summary.totalCollected || 0)}</>
                )}
              </p>
              {expectedMeta.excludedNoScheduleAccounts ? (
                <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.8rem' }}>
                  Expected unavailable for {expectedMeta.excludedNoScheduleAccounts} accounts
                </p>
              ) : null}
              {expectedMeta.footnote ? (
                <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.78rem' }}>
                  {expectedMeta.footnote}
                </p>
              ) : null}
            </>
          ) : null}
          {tab === 'sales' ? (
            <div className="muted" style={{ margin: '12px 0 0', fontSize: '0.85rem' }}>
              {payload?.salesComparisons?.previousPeriod?.salesRevenue != null ? (
                <div>
                  Previous period:
                  {' '}
                  {formatCurrency(payload.salesComparisons.previousPeriod.salesRevenue)}
                </div>
              ) : (
                <div>Previous period: —</div>
              )}
              {payload?.salesComparisons?.usual == null ? null : !payload.salesComparisons.usual.enoughHistory ? (
                <div>Usual (last 3 periods): Not enough history</div>
              ) : (
                <div>
                  Usual (last 3 periods):
                  {' '}
                  {formatCurrency(payload.salesComparisons.usual.salesRevenue)}
                </div>
              )}
            </div>
          ) : null}
          {targetsApplicable && hasTargetsForTab ? (
            <p className="muted" style={{ margin: '8px 0 0', fontSize: '0.85rem' }}>
              {tab === 'collectors' && branchCashGoal != null
                ? `${formatCurrency(summary.totalCollected || 0)} of ${formatCurrency(branchCashGoal)} ${cashGoalLabel}`
                : null}
              {tab === 'sales' && branchSalesGoal != null
                ? `${formatCurrency(summary.totalConfirmedRevenue || 0)} of ${formatCurrency(branchSalesGoal)} ${salesGoalLabel}`
                : null}
              {' '}
              (not applied per person)
            </p>
          ) : targetsApplicable ? (
            <p className="muted" style={{ margin: '8px 0 0', fontSize: '0.85rem' }}>
              No branch goal set.
              {' '}
              <button type="button" className="button ghost" style={{ padding: 0, height: 'auto', textDecoration: 'underline' }} onClick={openTargets}>
                Set branch goal
              </button>
            </p>
          ) : (
            <p className="muted" style={{ margin: '8px 0 0', fontSize: '0.85rem' }}>
              {payload?.targetsNote || 'Branch goals apply to week and month views'}
            </p>
          )}

          {needsAttention.length ? (
            <div
              style={{
                marginTop: 14,
                padding: '10px 12px',
                borderRadius: 8,
                background: 'rgba(217, 119, 6, 0.08)',
                border: '1px solid rgba(217, 119, 6, 0.25)',
              }}
            >
              <h4 style={{ margin: '0 0 6px', fontSize: '0.9rem' }}>Needs attention</h4>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {needsAttention.map((line) => (
                  <li key={line} style={{ marginBottom: 2 }}>{line}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      )}

      <section className="panel content-panel" style={{ marginBottom: 12 }}>
        <div className="list-section-header">
          <h3 style={{ margin: 0 }}>{chartTitle}</h3>
          <p className="list-section-subtitle">{rangeLabel}</p>
        </div>
        {!chartRows.length || chartAllZero ? (
          <p className="muted" style={{ margin: 0 }}>{chartEmpty}</p>
        ) : (
          <div style={{ width: '100%', height: 220 }}>
            <ResponsiveContainer>
              <BarChart data={chartRows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" />
                <YAxis
                  tick={{ fontSize: 11 }}
                  tickFormatter={(v) => `₱${Number(v || 0).toLocaleString('en-PH', { maximumFractionDigits: 0 })}`}
                  width={72}
                />
                <Tooltip
                  formatter={(v) => [formatCurrency(v), tab === 'sales' ? 'Revenue' : 'Collected']}
                  labelFormatter={(label) => label}
                />
                <Bar dataKey="amount" name={tab === 'sales' ? 'Revenue' : 'Collected'} fill="#0B2133" radius={[4, 4, 0, 0]} maxBarSize={48} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      {tab === 'collectors' ? (
        <section className="panel content-panel relative overflow-hidden">
          <div className="list-section-header">
            <h3 style={{ margin: 0 }}>Collectors</h3>
            <p className="list-section-subtitle">{barLegend}</p>
          </div>
          {!collectors.length ? (
            <EmptyState title="No collectors" description="No staff match this status filter." />
          ) : (
            <>
              <div className="corvex-table-wrapper">
                <table className="corvex-table">
                  <thead>
                    <tr>
                      <TipHeader
                        label="Collector"
                        tip="Active or filtered staff assigned to this branch."
                        sortable
                        sortDir={sortKey === 'name' ? sortDir : null}
                        onSort={() => toggleSort('name')}
                      />
                      {showBranchCol ? <TipHeader label="Branch" tip="Home branch." /> : null}
                      <TipHeader
                        label="Collected"
                        tip="Completed payments in the selected range."
                        align="right"
                        sortable
                        sortDir={sortKey === 'collected' ? sortDir : null}
                        onSort={() => toggleSort('collected')}
                      />
                      <TipHeader
                        label="Visits"
                        tip="Collected closes, visited with no payment, and missed stops."
                        sortable
                        sortDir={sortKey === 'visits' ? sortDir : null}
                        onSort={() => toggleSort('visits')}
                      />
                      <TipHeader
                        label="Promises"
                        tip="Kept out of kept+broken promises due in the range."
                        align="right"
                        sortable
                        sortDir={sortKey === 'promises' ? sortDir : null}
                        onSort={() => toggleSort('promises')}
                      />
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginationCollectors.paginatedData.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <strong>{c.name}</strong>
                          <div><StatusChip chip={collectorStatusChip(c)} /></div>
                          <div className="muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
                            {formatLastActivity(c.lastActivityAt)}
                          </div>
                        </td>
                        {showBranchCol ? <td>{c.branchName || '—'}</td> : null}
                        <td>
                          {(() => {
                            const exp = formatExpectedCash(c);
                            return (
                              <div title={exp.title || undefined}>
                                <ThinMoneyBar amount={c.collectedAmount} baseline={collectorBarBaseline} />
                                <div style={{ fontSize: '0.72rem', marginTop: 4 }}>{exp.primary}</div>
                                {exp.sub ? <div className="muted" style={{ fontSize: '0.68rem' }}>{exp.sub}</div> : null}
                              </div>
                            );
                          })()}
                        </td>
                        <td>
                          <VisitStackBar row={c} />
                          {formatRateComparison('Productive visits', c.rateComparisons?.previousPeriod?.productiveVisitPct, c.rateComparisons?.usual
                            ? {
                              value: c.rateComparisons.usual.productiveVisitPct,
                              enough: c.rateComparisons.usual.productiveVisitEnoughHistory,
                            }
                            : null)}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          {formatPromisesLabel(c)}
                          {formatRateComparison('Promises kept', c.rateComparisons?.previousPeriod?.promisesKeptPct, c.rateComparisons?.usual
                            ? {
                              value: c.rateComparisons.usual.promisesKeptPct,
                              enough: c.rateComparisons.usual.promisesKeptEnoughHistory,
                            }
                            : null)}
                        </td>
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
                    ))}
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
                          {(() => {
                            const exp = formatExpectedCash({
                              collectedAmount: 0,
                              expectedCollection: expectedMeta.unassigned.expected,
                              expectedCurrentDue: expectedMeta.unassigned.currentDue,
                              expectedOverdueCarriedIn: expectedMeta.unassigned.overdueCarriedIn,
                              cashReceivedPct: cashReceivedPctLocal(0, expectedMeta.unassigned.expected),
                            });
                            return (
                              <div title={exp.title || undefined}>
                                <div style={{ fontSize: '0.72rem' }}>{exp.primary}</div>
                                {exp.sub ? <div className="muted" style={{ fontSize: '0.68rem' }}>{exp.sub}</div> : null}
                              </div>
                            );
                          })()}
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
        <section className="panel content-panel relative overflow-hidden">
          <div className="list-section-header">
            <h3 style={{ margin: 0 }}>Sales Agents</h3>
            <p className="list-section-subtitle">{barLegend}</p>
          </div>
          {!salesAgents.length ? (
            <EmptyState title="No sales agents" description="No staff match this status filter." />
          ) : (
            <>
              <div className="corvex-table-wrapper">
                <table className="corvex-table">
                  <thead>
                    <tr>
                      <TipHeader
                        label="Sales agent"
                        tip="Sales staff assigned to this branch."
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
                      {showSalesVisitCol ? (
                        <TipHeader label="Productive visits" tip="Completed out of assigned Sales visits." align="right" />
                      ) : null}
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginationSales.paginatedData.map((a) => (
                      <tr key={a.id}>
                        <td>
                          <strong>{a.name}</strong>
                          <div><StatusChip chip={salesStatusChip(a)} /></div>
                          <div className="muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
                            {formatLastActivity(a.lastActivityAt)}
                          </div>
                        </td>
                        {showBranchCol ? <td>{a.branchName || '—'}</td> : null}
                        <td>
                          <ThinMoneyBar amount={a.confirmedRevenue} baseline={salesBarBaseline} />
                        </td>
                        <td style={{ textAlign: 'right' }}>{a.newCustomers ?? 0}</td>
                        <td style={{ textAlign: 'right' }}>{a.invoiceCount ?? 0}</td>
                        {showSalesVisitCol ? (
                          <td style={{ textAlign: 'right' }}>
                            {a.hasSalesVisits
                              ? `${a.visitsCompleted ?? 0} of ${a.visitsAssigned ?? 0} done`
                              : '—'}
                          </td>
                        ) : null}
                        <td className="table-actions">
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
