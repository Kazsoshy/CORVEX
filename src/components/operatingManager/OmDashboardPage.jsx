import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { fetchApprovalCenterSummary, fetchCreditInvestigations } from '../../api/approvalsService.js';
import { fetchCreditSuggestionPolicies } from '../../api/creditPoliciesService.js';
import { fetchOperationalAlerts } from '../../api/operationalAlertsService.js';
import { getOperatingManagerAnalytics } from '../../api/reportsService.js';
import { getPresetDateRange } from '../../utils/analyticsDateRange.js';
import {
  DASHBOARD_KPI_TIPS,
  formatCompactGoalMoney,
  goalProgressPct,
} from '../../utils/dashboardKpiTips.js';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime, isMonetaryKpiValue } from '../../utils/formatters.js';
import {
  bmCiApprovalCeiling,
  filterEscalatedCreditInvestigations,
} from '../../utils/omApprovalCenter.js';
import { stopsClosedDisplay, STOPS_CLOSED_TOOLTIP } from '../../utils/stopsClosed.js';
import { ChartDrilldownModal } from '../shared/ChartDrilldownModal.jsx';
import { DateRangePopover, REPORTS_RANGE_PRESETS } from '../shared/DateRangePopover.jsx';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { useChartDrilldown } from '../../hooks/useChartDrilldown.js';
import { NavIcon } from '../../navIcons';

const SCORE_WATCH = 50;
const CURRENT_STROKE = '#0B2133';
const PREVIOUS_STROKE = '#94a3b8';
const SALES_BAR = '#2A6F97';

function money(value) {
  return formatCurrency(Number(value) || 0);
}

function manilaToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function buildAnalyticsParams(filters) {
  const params = {
    preset: filters.preset,
    start_date: filters.from,
    end_date: filters.to,
  };
  if (filters.branchId && filters.branchId !== 'all') params.branch_id = filters.branchId;
  return params;
}

function KpiInfoTip({ text }) {
  return (
    <span
      className="bm-info-tip"
      title={text}
      tabIndex={0}
      role="img"
      aria-label={text}
    >
      ⓘ
    </span>
  );
}

function KpiLabel({ children, tip }) {
  return (
    <span className="bm-kpi-card__label-row">
      {children}
      <KpiInfoTip text={tip} />
    </span>
  );
}

function TrendText({ rate }) {
  if (rate === null || rate === undefined || Number.isNaN(Number(rate))) {
    return <span className="muted" style={{ fontSize: '0.85rem' }}>No prior data</span>;
  }
  const n = Number(rate);
  const color = n > 0 ? '#047857' : n < 0 ? '#b91c1c' : 'var(--text-secondary)';
  const arrow = n > 0 ? '↑' : n < 0 ? '↓' : '→';
  return (
    <span style={{ fontSize: '0.85rem', color, fontWeight: 600 }}>
      {arrow} {Math.abs(n)}% vs prior period
    </span>
  );
}

function StatusPill({ label, tone = 'neutral' }) {
  return <span className={`bm-pill bm-pill--${tone}`}>{label}</span>;
}

function CompactGoalLine({ actual, goal, prefix = 'Goal' }) {
  const pct = goalProgressPct(actual, goal);
  if (pct == null) {
    return <span className="bm-kpi-card__goal-line">Target: Not set</span>;
  }
  const fill = Math.min(100, Math.max(0, pct));
  return (
    <span className="bm-kpi-card__goal-line bm-kpi-card__goal-line--with-bar">
      {prefix}: {formatCompactGoalMoney(goal)} ({pct}%)
      <span className="bm-kpi-goal-bar" aria-hidden="true">
        <span className="bm-kpi-goal-bar__fill" style={{ width: `${fill}%` }} />
      </span>
    </span>
  );
}

function KpiScorecard({ label, value, delta, meta, footer, band, title, onClick }) {
  return (
    <article
      className={`bm-kpi-card${band ? ` bm-kpi-card--${band}` : ''}${onClick ? ' is-clickable' : ''}`}
      title={title}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={onClick ? (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      } : undefined}
    >
      <span className="bm-kpi-card__label">{label}</span>
      <strong className={`bm-kpi-card__value${isMonetaryKpiValue(value) ? ' kpi-money' : ''}`}>{value}</strong>
      {delta ? <div className="bm-kpi-card__delta">{delta}</div> : null}
      {meta ? <div className="bm-kpi-card__meta">{meta}</div> : null}
      {footer ? <div className="bm-kpi-card__footer">{footer}</div> : null}
    </article>
  );
}

function describePeriodChange({ metricLabel, currentTotal, previousTotal, comparisonEnabled }) {
  const current = Number(currentTotal) || 0;
  const previous = Number(previousTotal) || 0;
  if (!comparisonEnabled) {
    return `Recorded ${metricLabel} totaled ${money(current)} in the selected period. No prior period is available for comparison.`;
  }
  if (previous <= 0 && current <= 0) {
    return `No ${metricLabel} were recorded in this period or the prior period.`;
  }
  if (previous <= 0) {
    return `Recorded ${metricLabel} totaled ${money(current)}. No prior-period amount is available for a percentage change.`;
  }
  const change = ((current - previous) / previous) * 100;
  if (!Number.isFinite(change)) {
    return `Recorded ${metricLabel} totaled ${money(current)}.`;
  }
  if (Math.abs(change) <= 0.05) {
    return `Recorded ${metricLabel} was unchanged vs the prior period at ${money(current)}.`;
  }
  const direction = change > 0 ? 'increased' : 'decreased';
  const abs = Math.abs(change);
  const pct = abs > 999 ? '>999' : abs.toFixed(1);
  return `Recorded ${metricLabel} ${direction} by ${pct}% vs the prior period, from ${money(previous)} to ${money(current)}.`;
}

function describeBranchComparison(branches) {
  const list = (branches || []).filter(Boolean);
  if (!list.length) return 'No branch collections or sales are available for the selected period.';
  const byCollections = [...list].sort((a, b) => Number(b.totalCollections || 0) - Number(a.totalCollections || 0));
  const top = byCollections[0];
  const bottom = byCollections[byCollections.length - 1];
  const parts = ['Period collections and sales are compared side by side by branch.'];
  if (list.length === 1) {
    parts.push(`${top.branchName} recorded ${money(top.totalCollections)} in collections and ${money(top.totalSales)} in sales.`);
  } else {
    parts.push(`${top.branchName} led collections at ${money(top.totalCollections)}.`);
    if (Number(bottom.totalCollections || 0) !== Number(top.totalCollections || 0)) {
      parts.push(`${bottom.branchName} recorded the lowest collections at ${money(bottom.totalCollections)}.`);
    }
  }
  return parts.join(' ');
}

function buildExecutivePulse(summary, branches) {
  if (!summary) return '';
  const stops = stopsClosedDisplay(summary);
  const weak = [...(branches || [])]
    .filter((b) => Number(b.performanceScore) < SCORE_WATCH)
    .sort((a, b) => Number(a.performanceScore) - Number(b.performanceScore))[0];
  const overdueAccounts = Number(summary.overdueAccounts ?? summary.overdueCount) || 0;
  const parts = [
    `Collections ${money(summary.totalCollections)}`,
    `${overdueAccounts} overdue account${overdueAccounts === 1 ? '' : 's'} · ${money(summary.overdueAmount)} exposure`,
    `stops closed ${stops.value}`,
  ];
  if (weak) {
    parts.push(`${weak.branchName} needs attention (${weak.performanceScore}/100)`);
  } else if ((branches || []).length) {
    parts.push('no branch below the performance target');
  }
  return `${parts.join('; ')}.`;
}

function scoreTone(score) {
  if (score >= 80) return 'green';
  if (score >= SCORE_WATCH) return 'amber';
  return 'red';
}

function scoreLabel(score) {
  if (score >= 80) return 'Healthy';
  if (score >= SCORE_WATCH) return 'Watch';
  return 'Needs Attention';
}

function yAxisMoneyTick(v) {
  const n = Number(v) || 0;
  if (Math.abs(n) >= 1000) return `₱${(n / 1000).toFixed(0)}k`;
  return `₱${n}`;
}

/**
 * OM Descriptive Analytics dashboard — BM 3-layer hierarchy, org oversight focus.
 */
export function OmDashboardPage({ navigate, showToast }) {
  const { drilldown, closeDrilldown, openApiDrilldown } = useChartDrilldown({ showToast });
  const [filters, setFilters] = useState(() => {
    const range = getPresetDateRange('this_month');
    return {
      preset: 'this_month',
      from: range.startDate,
      to: range.endDate,
      branchId: 'all',
    };
  });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [queue, setQueue] = useState({
    escalatedCi: 0,
    inventoryPending: 0,
    branchTransfersPendingOm: 0,
    openAlerts: 0,
    lowScoreBranches: 0,
  });

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    const result = await getOperatingManagerAnalytics(buildAnalyticsParams(filters));
    if (result.success) {
      setData(result.data);
      setError(null);
    } else {
      setData(null);
      setError(result.message || 'Failed to load operating manager analytics.');
    }
    setLoading(false);
  }, [filters]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- range-driven fetch
    void loadAnalytics();
  }, [loadAnalytics]);

  useEffect(() => {
    let cancelled = false;
    async function loadQueue() {
      const [summaryRes, ciRes, policiesRes, alertsRes] = await Promise.all([
        fetchApprovalCenterSummary(),
        fetchCreditInvestigations({ status: 'Pending' }),
        fetchCreditSuggestionPolicies(),
        fetchOperationalAlerts({ status: 'open', limit: 100 }),
      ]);
      if (cancelled) return;
      const ceiling = bmCiApprovalCeiling(policiesRes?.success ? policiesRes.data : null);
      const ciRows = ciRes?.success ? (ciRes.data || []) : [];
      const escalatedCi = filterEscalatedCreditInvestigations(ciRows, ceiling).length;
      const summary = summaryRes?.success ? summaryRes.data : null;
      const inventoryPending = Number(summary?.transfers_pending || 0) + Number(summary?.restocks_pending || 0);
      const branchTransfersPendingOm = Number(summary?.branch_transfers_pending_om || 0);
      const alerts = alertsRes?.success ? (alertsRes.data || alertsRes.alerts || []) : [];
      const openAlerts = alerts.filter((row) => {
        const sev = String(row.severity || row.priority || '').toLowerCase();
        return sev === 'high' || sev === 'critical' || sev === 'red';
      }).length;
      setQueue((prev) => ({
        ...prev,
        escalatedCi,
        inventoryPending,
        branchTransfersPendingOm,
        openAlerts,
      }));
    }
    void loadQueue();
    return () => { cancelled = true; };
  }, [filters.branchId]);

  const branchOptions = useMemo(() => data?.branchSummary || [], [data]);
  const lowScoreBranches = useMemo(
    () => branchOptions.filter((b) => Number(b.performanceScore) < SCORE_WATCH).length,
    [branchOptions]
  );

  const trendCollections = useMemo(() => (
    (data?.trends?.collections || []).map((point, index) => ({
      ...point,
      previous: data?.trends?.collectionsPrevious?.[index]?.amount ?? 0,
    }))
  ), [data]);

  const trendSales = useMemo(() => (
    (data?.trends?.sales || []).map((point, index) => ({
      ...point,
      previous: data?.trends?.salesPrevious?.[index]?.amount ?? 0,
    }))
  ), [data]);

  const pulse = useMemo(
    () => buildExecutivePulse(data?.summary, branchOptions),
    [data, branchOptions]
  );

  const queueCounts = {
    ...queue,
    lowScoreBranches,
  };

  function applyRange({ preset: nextPreset, from: nextFrom, to: nextTo }) {
    setFilters((current) => ({
      ...current,
      preset: nextPreset,
      from: nextFrom,
      to: nextTo,
    }));
  }

  if (loading && !data) {
    return <LoadingState variant="dashboard" message="Loading operating manager analytics…" />;
  }
  if (error || !data) {
    return (
      <EmptyState
        title="Analytics unavailable"
        description={error || 'No analytics data available.'}
        actionLabel="Retry"
        onAction={loadAnalytics}
      />
    );
  }

  const summary = data.summary;
  const stops = stopsClosedDisplay(summary);
  const score = Number(summary.performanceScore) || 0;
  const scoreBand = scoreTone(score);
  const alertsBadge = queueCounts.escalatedCi
    + queueCounts.inventoryPending
    + (queueCounts.branchTransfersPendingOm || 0)
    + queueCounts.openAlerts
    + queueCounts.lowScoreBranches;
  const periodLabel = data.filters?.label
    || (filters.preset !== 'custom'
      ? (REPORTS_RANGE_PRESETS.find((p) => p.key === filters.preset)?.label || 'Selected period')
      : 'Custom Range');
  const buttonLabel = data.filters?.displayRange
    || `${formatDisplayDate(filters.from)} – ${formatDisplayDate(filters.to)}${filters.to === manilaToday() ? ' (to date)' : ''}`;
  const invoiceCount = Number(summary.invoiceCount) || 0;
  const overdueAccounts = Number(summary.overdueAccounts ?? summary.overdueCount) || 0;
  const parPct = summary.parPct != null ? Number(summary.parPct) : 0;
  const pastDueOpen = Number(summary.stopsPastDueOpen) || 0;

  return (
    <div className="page bm-dashboard om-dashboard">
      <section className="panel bm-dashboard-header">
        <div className="bm-quick-actions" aria-label="Dashboard toolbar">
          <div className="bm-quick-actions__list">
            <button
              type="button"
              className="bm-quick-action"
              onClick={() => navigate('/operating-manager/operations/approval-center?tab=ci')}
            >
              Review Escalations
              {queueCounts.escalatedCi > 0 ? <span className="bm-count-pill">{queueCounts.escalatedCi}</span> : null}
            </button>
            <button
              type="button"
              className="bm-quick-action"
              onClick={() => navigate('/operating-manager/operations/alerts')}
            >
              Open Alerts
              {queueCounts.openAlerts > 0 ? <span className="bm-count-pill">{queueCounts.openAlerts}</span> : null}
            </button>
            <button
              type="button"
              className="bm-quick-action"
              onClick={() => navigate('/operating-manager/leaflet')}
            >
              Network Map
            </button>
            <button
              type="button"
              className="bm-quick-action"
              onClick={() => navigate('/operating-manager/reports')}
            >
              Reports & Analytics
              {alertsBadge > 0 ? <span className="bm-count-pill">{alertsBadge}</span> : null}
            </button>
          </div>
          <div className="bm-dashboard-header__actions om-dashboard-filters">
            <label className="table-filter-field om-dashboard-branch-filter">
              <select
                className="filter-select"
                value={filters.branchId}
                onChange={(e) => setFilters((current) => ({ ...current, branchId: e.target.value }))}
                aria-label="Branch filter"
              >
                <option value="all">All Branches</option>
                {branchOptions.map((branch) => (
                  <option key={branch.branchId} value={String(branch.branchId)}>{branch.branchName}</option>
                ))}
              </select>
            </label>
            <DateRangePopover
              buttonLabel={buttonLabel}
              preset={filters.preset}
              from={filters.from}
              to={filters.to}
              presets={REPORTS_RANGE_PRESETS}
              onApply={applyRange}
              align="right"
            />
          </div>
        </div>
      </section>

      <section className="bm-kpi-row" aria-label="Executive KPIs">
        <KpiScorecard
          label={<KpiLabel tip={DASHBOARD_KPI_TIPS.collections}>Collections</KpiLabel>}
          value={money(summary.totalCollections)}
          delta={<TrendText rate={summary.collectionGrowthRate} />}
          meta={<CompactGoalLine actual={summary.totalCollections} goal={null} />}
          title={DASHBOARD_KPI_TIPS.collections}
        />
        <KpiScorecard
          label={<KpiLabel tip={DASHBOARD_KPI_TIPS.sales}>Sales</KpiLabel>}
          value={money(summary.totalSales)}
          delta={<TrendText rate={summary.salesGrowthRate} />}
          meta={(
            <span className="bm-kpi-card__goal-line">
              {invoiceCount} invoice{invoiceCount === 1 ? '' : 's'}
              {' · '}
              Target: Not set
            </span>
          )}
          title={DASHBOARD_KPI_TIPS.sales}
        />
        <KpiScorecard
          label={<KpiLabel tip={DASHBOARD_KPI_TIPS.overdue}>Overdue exposure</KpiLabel>}
          value={money(summary.overdueAmount)}
          delta={(
            <span className="bm-kpi-card__goal-line">
              {overdueAccounts} account{overdueAccounts === 1 ? '' : 's'} · PAR {parPct}%
            </span>
          )}
          meta={(
            <span className="bm-kpi-card__goal-line">
              Outstanding {money(summary.totalOutstandingBalance)}
            </span>
          )}
          band={overdueAccounts > 0 ? 'amber' : 'green'}
          title={DASHBOARD_KPI_TIPS.overdue}
          onClick={() => navigate('/operating-manager/reports?tab=delinquency')}
        />
        <KpiScorecard
          label={<KpiLabel tip={DASHBOARD_KPI_TIPS.stopsClosed}>Stops closed</KpiLabel>}
          value={stops.value}
          delta={<span className="bm-kpi-card__goal-line">{stops.sub}</span>}
          meta={(
            <span className="bm-kpi-card__goal-line">
              {pastDueOpen} past-due open
            </span>
          )}
          band={pastDueOpen > 0 ? 'amber' : Number(summary.stopsClosedPct) >= 70 ? 'green' : 'amber'}
          title={STOPS_CLOSED_TOOLTIP}
        />
        <KpiScorecard
          label={(
            <KpiLabel tip={summary.performanceScoreTooltip || DASHBOARD_KPI_TIPS.orgPerformance}>
              Org performance score
            </KpiLabel>
          )}
          value={`${score}/100`}
          delta={(
            <StatusPill
              label={scoreLabel(score)}
              tone={scoreBand === 'green' ? 'green' : scoreBand === 'amber' ? 'amber' : 'red'}
            />
          )}
          meta={<span className="bm-kpi-card__goal-line">Composite score (0–100)</span>}
          band={scoreBand}
          title={summary.performanceScoreTooltip || DASHBOARD_KPI_TIPS.orgPerformance}
        />
      </section>

      <div className="bm-dashboard-row bm-dashboard-row--2">
        <section className="panel content-panel bm-dashboard-card">
          <h3 style={{ margin: '0 0 4px' }}>Collections trend</h3>
          <p className="muted" style={{ margin: '0 0 12px', fontSize: '0.82rem' }}>
            {data.filters?.label || 'Selected period'} vs previous equivalent period
          </p>
          <ResponsiveContainer width="100%" height={240}>
            <LineChart
              data={trendCollections}
              margin={{ left: 12, right: 8, top: 8, bottom: 0 }}
              style={{ cursor: 'pointer' }}
              onClick={(state) => {
                const point = state?.activePayload?.[0]?.payload;
                if (!point?.day) return;
                openApiDrilldown(
                  {
                    type: 'om_collections',
                    date: point.day,
                    start_date: data.filters.startDate,
                    end_date: data.filters.endDate,
                    branch_id: filters.branchId === 'all' ? undefined : filters.branchId,
                  },
                  {
                    title: 'Collection records',
                    category: point.label || point.day,
                    dateRange: point.day,
                    columnSet: 'collection',
                    legend: [{ label: 'Current', value: money(point.amount || 0) }],
                    filenameBase: `om-collections-${point.day}`,
                  }
                );
              }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis dataKey="label" tick={{ fill: '#5F7385', fontSize: 11 }} tickLine={false} minTickGap={28} />
              <YAxis
                width={72}
                tick={{ fill: '#5F7385', fontSize: 11 }}
                tickFormatter={yAxisMoneyTick}
                axisLine={false}
                tickLine={false}
                domain={[0, 'auto']}
              />
              <Tooltip formatter={(v) => money(v)} />
              <Legend />
              <Line type="monotone" dataKey="amount" name="Current" stroke={CURRENT_STROKE} strokeWidth={2} dot={false} />
              <Line type="monotone" dataKey="previous" name="Previous" stroke={PREVIOUS_STROKE} strokeWidth={2} strokeDasharray="5 5" dot={false} />
            </LineChart>
          </ResponsiveContainer>
          <div className="analysis-box analysis-box-blue" style={{ marginTop: 12 }}>
            <p style={{ margin: 0 }}>
              {describePeriodChange({
                metricLabel: 'collections',
                currentTotal: summary.totalCollections,
                previousTotal: summary.totalCollectionsPrevious,
                comparisonEnabled: data.filters?.comparisonEnabled,
              })}
            </p>
          </div>
        </section>

        <section className="panel content-panel bm-dashboard-card">
          <h3 style={{ margin: '0 0 4px' }}>Sales trend</h3>
          <p className="muted" style={{ margin: '0 0 12px', fontSize: '0.82rem' }}>
            {data.filters?.label || 'Selected period'} vs previous equivalent period
          </p>
          <ResponsiveContainer width="100%" height={240}>
            <LineChart
              data={trendSales}
              margin={{ left: 12, right: 8, top: 8, bottom: 0 }}
              style={{ cursor: 'pointer' }}
              onClick={(state) => {
                const point = state?.activePayload?.[0]?.payload;
                if (!point?.day) return;
                openApiDrilldown(
                  {
                    type: 'om_sales',
                    date: point.day,
                    start_date: data.filters.startDate,
                    end_date: data.filters.endDate,
                    branch_id: filters.branchId === 'all' ? undefined : filters.branchId,
                  },
                  {
                    title: 'Sales invoices',
                    category: point.label || point.day,
                    dateRange: point.day,
                    columnSet: 'sales',
                    legend: [{ label: 'Current', value: money(point.amount || 0) }],
                    filenameBase: `om-sales-${point.day}`,
                  }
                );
              }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis dataKey="label" tick={{ fill: '#5F7385', fontSize: 11 }} tickLine={false} minTickGap={28} />
              <YAxis
                width={72}
                tick={{ fill: '#5F7385', fontSize: 11 }}
                tickFormatter={yAxisMoneyTick}
                axisLine={false}
                tickLine={false}
                domain={[0, 'auto']}
              />
              <Tooltip formatter={(v) => money(v)} />
              <Legend />
              <Line type="monotone" dataKey="amount" name="Current" stroke={CURRENT_STROKE} strokeWidth={2} dot={false} />
              <Line type="monotone" dataKey="previous" name="Previous" stroke={PREVIOUS_STROKE} strokeWidth={2} strokeDasharray="5 5" dot={false} />
            </LineChart>
          </ResponsiveContainer>
          <div className="analysis-box analysis-box-blue" style={{ marginTop: 12 }}>
            <p style={{ margin: 0 }}>
              {describePeriodChange({
                metricLabel: 'sales',
                currentTotal: summary.totalSales,
                previousTotal: summary.totalSalesPrevious,
                comparisonEnabled: data.filters?.comparisonEnabled,
              })}
            </p>
          </div>
        </section>
      </div>

      <section className="panel content-panel bm-dashboard-card">
        <h3 style={{ margin: '0 0 4px' }}>Branch comparison</h3>
        <p className="muted" style={{ margin: '0 0 12px', fontSize: '0.82rem' }}>
          Period collections vs period sales by branch
        </p>
        {branchOptions.length ? (
          <>
            <ResponsiveContainer width="100%" height={280}>
              <BarChart
                data={branchOptions.map((branch) => ({
                  name: String(branch.branchName || '').replace(/\s*Branch\s*$/i, '') || branch.branchName,
                  Collections: Number(branch.totalCollections) || 0,
                  Sales: Number(branch.totalSales) || 0,
                }))}
                margin={{ left: 12, right: 8, top: 8, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis dataKey="name" tick={{ fill: '#5F7385', fontSize: 11 }} tickLine={false} />
                <YAxis
                  width={72}
                  tick={{ fill: '#5F7385', fontSize: 11 }}
                  tickFormatter={yAxisMoneyTick}
                  axisLine={false}
                  tickLine={false}
                  domain={[0, 'auto']}
                />
                <Tooltip formatter={(v) => money(v)} />
                <Legend />
                <Bar dataKey="Collections" fill={CURRENT_STROKE} radius={[2, 2, 0, 0]} />
                <Bar dataKey="Sales" fill={SALES_BAR} radius={[2, 2, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
            <div className="analysis-box analysis-box-blue" style={{ marginTop: 12 }}>
              <p style={{ margin: 0 }}>{describeBranchComparison(branchOptions)}</p>
            </div>
          </>
        ) : (
          <EmptyState title="No branch activity" description="No branch collections or sales for the selected period." />
        )}
      </section>

      <div className="om-dashboard-bottom">
        <section className="panel content-panel bm-dashboard-card om-dashboard-scorecard">
          <div className="list-section-header" style={{ marginBottom: 8 }}>
            <div>
              <h3 style={{ margin: 0 }}>Branch Performance Scorecard</h3>
              <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.82rem' }}>
                One row per active branch for the selected period
              </p>
            </div>
          </div>
          {branchOptions.length ? (
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Branch</th>
                    <th>Collections</th>
                    <th>Sales</th>
                    <th>Outstanding</th>
                    <th>Overdue</th>
                    <th>Stops</th>
                    <th>Stock health</th>
                    <th>Score</th>
                  </tr>
                </thead>
                <tbody>
                  {branchOptions.map((branch) => {
                    const branchScore = Number(branch.performanceScore) || 0;
                    const branchStops = stopsClosedDisplay(branch);
                    const branchPath = `/operating-manager/branch-performance/branch/${branch.branchId}`;
                    return (
                      <tr
                        key={branch.branchId}
                        className="clickable-row"
                        tabIndex={0}
                        role="link"
                        aria-label={`Open ${branch.branchName} details`}
                        onClick={() => navigate(branchPath)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            navigate(branchPath);
                          }
                        }}
                      >
                        <td>
                          <strong>{branch.branchName}</strong>
                          <div className="muted" style={{ fontSize: '0.75rem' }}>
                            {branch.branchManagerName || 'No branch manager assigned'}
                          </div>
                        </td>
                        <td>{money(branch.totalCollections)}</td>
                        <td>{money(branch.totalSales)}</td>
                        <td>{money(branch.totalOutstanding)}</td>
                        <td>
                          {money(branch.overdueAmount)}
                          <div className="muted" style={{ fontSize: '0.75rem' }}>
                            PAR {branch.parPct == null ? '—' : `${branch.parPct}%`}
                          </div>
                        </td>
                        <td title={branchStops.sub}>{branchStops.value}</td>
                        <td>{branch.inventoryHealth}%</td>
                        <td>
                          <StatusPill
                            label={`${branchScore}/100`}
                            tone={scoreTone(branchScore) === 'green' ? 'green' : scoreTone(branchScore) === 'amber' ? 'amber' : 'red'}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState title="No branches" description="No active branches are available for the scorecard." />
          )}
        </section>

        <aside className="panel content-panel bm-dashboard-card om-dashboard-queue" aria-label="OM escalation queue">
          <h3 style={{ margin: '0 0 4px' }}>OM Escalation & Attention Queue</h3>
          <p className="muted" style={{ margin: '0 0 12px', fontSize: '0.82rem' }}>
            Items in Operating Manager authority
          </p>
          <div className="om-queue-list">
            {[
              {
                key: 'ci',
                label: 'Escalated Credit (CI) awaiting OM approval',
                count: queueCounts.escalatedCi,
                to: '/operating-manager/operations/approval-center?tab=ci',
              },
              {
                key: 'inventory',
                label: 'Pending inventory transfers / central restocks',
                count: queueCounts.inventoryPending,
                to: '/operating-manager/operations/approval-center?tab=transfers',
              },
              {
                key: 'branch-transfers',
                label: 'Branch transfers awaiting OM decision',
                count: queueCounts.branchTransfersPendingOm || 0,
                to: '/operating-manager/operations/approval-center?tab=branch-transfers',
              },
              {
                key: 'alerts',
                label: 'Open high / critical org alerts',
                count: queueCounts.openAlerts,
                to: '/operating-manager/operations/alerts',
              },
              {
                key: 'score',
                label: `Branches scoring below ${SCORE_WATCH}`,
                count: queueCounts.lowScoreBranches,
                to: '/operating-manager/reports?tab=comparison',
              },
            ].map((item) => (
              <button
                key={item.key}
                type="button"
                className="om-queue-row"
                onClick={() => navigate(item.to)}
              >
                <span className="om-queue-row__label">{item.label}</span>
                <span className="om-queue-row__meta">
                  {item.count > 0 ? <span className="bm-count-pill">{item.count}</span> : <span className="muted">0</span>}
                  <NavIcon name="chevronRight" />
                </span>
              </button>
            ))}
          </div>
        </aside>
      </div>

      <ChartDrilldownModal {...drilldown} onClose={closeDrilldown} showToast={showToast} />
    </div>
  );
}
