import { useEffect, useMemo, useState } from 'react';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
} from 'recharts';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime } from '../../utils/formatters.js';
import { getPresetDateRange } from '../../utils/analyticsDateRange.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { DateRangePopover, REPORTS_RANGE_PRESETS } from '../shared/DateRangePopover.jsx';
import { getCurrentUser } from '../../api/authService.js';
import { getBranchAnalytics } from '../../api/branchManagerService.js';
import { SetBranchGoalModal } from './SetBranchGoalModal.jsx';

const MAX_RANGE_DAYS = 366;

function money(value) {
  return formatCurrency(Number(value) || 0);
}

function inclusiveDays(from, to) {
  if (!from || !to || from > to) return 0;
  const a = new Date(`${from}T12:00:00+08:00`).getTime();
  const b = new Date(`${to}T12:00:00+08:00`).getTime();
  return Math.floor((b - a) / 86400000) + 1;
}

function parseDashboardQuery() {
  try {
    const q = new URLSearchParams(window.location.search);
    let preset = String(q.get('preset') || '').toLowerCase();
    let from = String(q.get('from') || '').slice(0, 10);
    let to = String(q.get('to') || '').slice(0, 10);
    if (!preset && !from && !to) preset = 'this_month';
    if (preset && preset !== 'custom' && (!from || !to)) {
      const r = getPresetDateRange(preset);
      from = r.startDate;
      to = r.endDate;
    }
    if (!preset) preset = from && to ? 'custom' : 'this_month';
    if ((!from || !to) && preset !== 'custom') {
      const r = getPresetDateRange(preset === 'custom' ? 'this_month' : preset);
      from = r.startDate;
      to = r.endDate;
      if (preset === 'custom') preset = 'this_month';
    }
    return { preset, from, to };
  } catch {
    const r = getPresetDateRange('this_month');
    return { preset: 'this_month', from: r.startDate, to: r.endDate };
  }
}

function validateRange(from, to) {
  if (!from || !to) return 'Choose a start and end date.';
  if (from > to) return 'From must be on or before To.';
  if (inclusiveDays(from, to) > MAX_RANGE_DAYS) {
    return `Date range cannot exceed ${MAX_RANGE_DAYS} days.`;
  }
  return null;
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
  const arrow = trend.direction === 'up' ? '↑' : trend.direction === 'down' ? '↓' : '→';
  return (
    <span style={{ fontSize: '0.85rem', color, fontWeight: 600 }}>
      {arrow}
      {' '}
      {Math.abs(Number(trend.pct) || 0)}
      % vs prior period
    </span>
  );
}

function StatusPill({ label, tone = 'neutral' }) {
  return <span className={`bm-pill bm-pill--${tone}`}>{label}</span>;
}

function SectionError({ message, onRetry }) {
  return (
    <EmptyState
      title="Unable to load"
      description={message || 'This section is unavailable.'}
      actionLabel="Retry"
      onAction={onRetry}
    />
  );
}

function SectionSkeleton() {
  return (
    <div className="bm-dashboard-skeleton" aria-busy="true">
      <div className="bm-dashboard-skeleton__bar" />
      <div className="bm-dashboard-skeleton__bar bm-dashboard-skeleton__bar--short" />
    </div>
  );
}

function stopCardNav(e) {
  e.stopPropagation();
}

function BranchGoalProgressLine({ actual, goal, label }) {
  if (goal == null || !(Number(goal) > 0)) return null;
  const pct = Math.round(((Number(actual) || 0) / Number(goal)) * 1000) / 10;
  return (
    <span className="bm-kpi-card__goal-line">
      {money(actual)} of {money(goal)} {label || 'goal'} · {pct}%
    </span>
  );
}

function CollectionsExpectedFooter({ collections, onSetGoal }) {
  if (!collections) return null;
  const y = Number(collections.branchExpected) || 0;
  const tip = [
    `Current due: ${formatCurrency(collections.branchCurrentDue || 0)}`,
    `Overdue carried in: ${formatCurrency(collections.branchOverdueCarriedIn || 0)}`,
    collections.excludedNoScheduleAccounts
      ? `Expected unavailable for ${collections.excludedNoScheduleAccounts} accounts`
      : null,
    collections.expectedFootnote,
  ].filter(Boolean).join('\n');
  const goal = collections.branchGoal;
  const hasGoal = goal != null && Number(goal) > 0;
  const targetsApplicable = collections.targetsApplicable !== false;

  return (
    <div className="bm-kpi-card__footer-stack" title={tip || undefined}>
      {hasGoal ? (
        <BranchGoalProgressLine
          actual={collections.totalCollected}
          goal={goal}
          label={collections.branchGoalLabel || 'goal'}
        />
      ) : targetsApplicable ? (
        <span className="bm-kpi-card__goal-line">
          No branch cash goal
          {' · '}
          <button
            type="button"
            className="bm-kpi-card__goal-link"
            onClick={(e) => { stopCardNav(e); onSetGoal?.(); }}
          >
            Set branch goal →
          </button>
        </span>
      ) : null}
      <span className="bm-kpi-card__goal-line muted">
        {y > 0 ? 'cash received · Z% may exceed 100%' : 'cash received'}
      </span>
    </div>
  );
}

function SalesGoalFooter({ sales, onSetGoal }) {
  if (!sales?.targetsApplicable) {
    return <span className="bm-kpi-card__goal-line">Branch goals apply to week and month views</span>;
  }
  if (sales.branchGoal == null || !(Number(sales.branchGoal) > 0)) {
    return (
      <span className="bm-kpi-card__goal-line">
        No branch sales goal
        {' · '}
        <button
          type="button"
          className="bm-kpi-card__goal-link"
          onClick={(e) => { stopCardNav(e); onSetGoal?.(); }}
        >
          Set branch goal →
        </button>
      </span>
    );
  }
  return (
    <BranchGoalProgressLine
      actual={sales.totalActual}
      goal={sales.branchGoal}
      label={sales.branchGoalLabel || 'goal'}
    />
  );
}

function KpiScorecard({
  label,
  value,
  delta,
  meta,
  footer,
  band,
  title,
  onClick,
}) {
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
      <strong className="bm-kpi-card__value">{value}</strong>
      {delta ? <div className="bm-kpi-card__delta">{delta}</div> : null}
      {meta ? <div className="bm-kpi-card__meta">{meta}</div> : null}
      {footer ? <div className="bm-kpi-card__footer">{footer}</div> : null}
    </article>
  );
}

function BreakdownCard({ title, sub, action, children }) {
  return (
    <section className="panel content-panel bm-dashboard-card bm-dashboard-card--scroll">
      <div className="bm-dashboard-card__head flex flex-col sm:flex-row justify-between gap-2 items-start">
        <div>
          <h3 style={{ margin: 0 }}>{title}</h3>
          {sub ? <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.82rem' }}>{sub}</p> : null}
        </div>
        {action || null}
      </div>
      <div className="bm-dashboard-card__body">
        {children}
      </div>
    </section>
  );
}

/**
 * BM Descriptive Analytics dashboard:
 * Header → Headline KPIs → Trends → Breakdowns & Action Queue
 */
export function BranchManagerDashboardPage({
  navigate,
  branchName,
  opsBase,
  showToast,
}) {
  const currentUser = getCurrentUser();
  const userName = currentUser?.fullName || 'User';
  const userBranch = currentUser?.branch?.name || branchName || 'Branch';

  const initial = useMemo(() => parseDashboardQuery(), []);
  const [preset, setPreset] = useState(initial.preset);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [rangeError, setRangeError] = useState(() => validateRange(initial.from, initial.to));

  const [loading, setLoading] = useState(true);
  const [payload, setPayload] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [goalsOpen, setGoalsOpen] = useState(false);

  const syncUrl = ({ nextPreset = preset, nextFrom = from, nextTo = to, replace = false } = {}) => {
    const params = new URLSearchParams();
    params.set('preset', nextPreset);
    if (nextFrom) params.set('from', nextFrom);
    if (nextTo) params.set('to', nextTo);
    navigate(`${opsBase}/dashboard?${params.toString()}`, { replace });
  };

  const applyRange = ({ preset: nextPreset, from: nextFrom, to: nextTo }) => {
    setRangeError(validateRange(nextFrom, nextTo));
    setPreset(nextPreset);
    setFrom(nextFrom);
    setTo(nextTo);
    syncUrl({ nextPreset, nextFrom, nextTo });
  };

  async function refresh(range = { from, to, preset }) {
    const err = validateRange(range.from, range.to);
    if (err) {
      setRangeError(err);
      setLoading(false);
      return;
    }
    setRangeError(null);
    setLoading(true);
    setLoadError(null);

    const res = await getBranchAnalytics({
      from: range.from,
      to: range.to,
      preset: range.preset,
    });

    if (res.success) {
      setPayload(res.data);
      setLastUpdated(res.data?.generatedAt || new Date().toISOString());
    } else {
      setPayload(null);
      setLoadError(res.message || 'Analytics unavailable.');
      showToast?.(res.message || 'Analytics unavailable.', 'error');
    }
    setLoading(false);
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.get('from') || !params.get('to') || !params.get('preset')) {
      syncUrl({ nextPreset: preset, nextFrom: from, nextTo: to, replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-time URL hydrate
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- range-driven fetch
    void refresh({ from, to, preset });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetch when range changes
  }, [from, to, preset]);

  useEffect(() => {
    const onPop = () => {
      const q = parseDashboardQuery();
      setPreset(q.preset);
      setFrom(q.from);
      setTo(q.to);
      setRangeError(validateRange(q.from, q.to));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const go = (suffix) => navigate(`${opsBase}/${String(suffix || '').replace(/^\//, '')}`);
  const openScorecard = (role, id) => {
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (preset) params.set('preset', preset);
    navigate(`${opsBase}/staff-performance/${role}/${id}?${params.toString()}`);
  };

  const retry = () => refresh({ from, to, preset });

  if (loading && !payload) {
    return <LoadingState variant="dashboard" message="Loading dashboard..." />;
  }

  const sections = payload?.sections || {};
  const period = payload?.period;
  const health = sections.health?.status === 'ok' ? sections.health.data : null;
  const collections = sections.collections?.status === 'ok' ? sections.collections.data : null;
  const sales = sections.sales?.status === 'ok' ? sections.sales.data : null;
  const trends = sections.trends?.status === 'ok' ? sections.trends.data : null;
  const team = sections.team?.status === 'ok' ? sections.team.data : null;
  const overdueFocus = sections.overdueFocus?.status === 'ok' ? sections.overdueFocus.data : null;
  const actionQueue = sections.actionQueue?.status === 'ok' ? sections.actionQueue.data : null;
  const branchHealth = payload?.branchHealth;
  const queueCounts = actionQueue?.counts || {};

  const buttonLabel = period?.displayRange
    || (from && to ? `${formatDisplayDate(from)} – ${formatDisplayDate(to)}` : 'Date range');

  const stopsValue = health
    ? ((Number(health.stopsAssigned) || 0) === 0
      ? 'No stops in this period'
      : `${health.stopsClosed} of ${health.stopsAssigned} stops closed`)
    : '—';

  return (
    <div className="page bm-dashboard">
      {/* 1. Header */}
      <section className="panel bm-dashboard-header">
        <div className="bm-dashboard-header__main">
          <p className="bm-dashboard-eyebrow">Branch overview</p>
          <h2 style={{ margin: '2px 0' }}>{userBranch}</h2>
          <p className="muted" style={{ margin: 0 }}>
            {userName}
            {period?.label ? ` · ${period.label}` : null}
          </p>
          {lastUpdated ? (
            <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.78rem' }}>
              Last updated {formatDisplayDateTime(lastUpdated)}
            </p>
          ) : null}
          {payload?.executiveSummary ? (
            <p className="bm-dashboard-pulse">{payload.executiveSummary}</p>
          ) : null}
        </div>
        <div className="bm-dashboard-header__actions">
          <DateRangePopover
            buttonLabel={buttonLabel}
            preset={preset}
            from={from}
            to={to}
            presets={REPORTS_RANGE_PRESETS}
            onApply={applyRange}
            align="right"
          />
          <button className="button ghost" type="button" onClick={() => refresh({ from, to, preset })}>
            Refresh
          </button>
        </div>

        <div className="bm-quick-actions" aria-label="Quick actions">
          <button type="button" className="bm-quick-action" onClick={() => go('field-operations/collectors')}>
            Review BM Decisions
            {(queueCounts.bmDecisions || 0) > 0 ? (
              <span className="bm-count-pill">{queueCounts.bmDecisions}</span>
            ) : null}
          </button>
          <button type="button" className="bm-quick-action" onClick={() => go('field-activity-reports')}>
            Acknowledge Outcomes
            {(queueCounts.unacknowledged || 0) > 0 ? (
              <span className="bm-count-pill">{queueCounts.unacknowledged}</span>
            ) : null}
          </button>
          <button type="button" className="bm-quick-action" onClick={() => go('field-operations/performance')}>
            Dispatch Routes
          </button>
          <button type="button" className="bm-quick-action" onClick={() => setGoalsOpen(true)}>
            Set branch goal
          </button>
        </div>
      </section>

      {rangeError ? (
        <EmptyState title="Invalid date range" description={rangeError} />
      ) : null}

      {loadError && !payload ? (
        <EmptyState
          title="Branch overview unavailable"
          description={loadError}
          actionLabel="Retry"
          onAction={retry}
        />
      ) : null}

      {!rangeError && payload ? (
        <>
          {/* 2. Headline KPI scorecards */}
          <section className="bm-kpi-row" aria-label="Headline KPIs">
            {sections.collections?.status === 'error' ? (
              <div className="bm-kpi-card"><SectionError message={sections.collections.error} onRetry={retry} /></div>
            ) : collections ? (
              <KpiScorecard
                label="Collections"
                value={money(collections.totalCollected)}
                delta={<TrendText trend={collections.trend} />}
                meta={`${collections.activeCollectors} active collector${collections.activeCollectors === 1 ? '' : 's'}`}
                footer={<CollectionsExpectedFooter collections={collections} onSetGoal={() => setGoalsOpen(true)} />}
                onClick={() => go('reports/collection')}
                title="Confirmed collections vs installment expected for the selected range"
              />
            ) : (
              <div className="bm-kpi-card"><SectionSkeleton /></div>
            )}

            {sections.sales?.status === 'error' ? (
              <div className="bm-kpi-card"><SectionError message={sections.sales.error} onRetry={retry} /></div>
            ) : sales ? (
              <KpiScorecard
                label="Sales & pipeline"
                value={money(sales.totalActual)}
                delta={<TrendText trend={sales.trend} />}
                meta={`${sales.invoiceCount} invoice${sales.invoiceCount === 1 ? '' : 's'} · ${sales.openCreditReviews} open credit review${sales.openCreditReviews === 1 ? '' : 's'}`}
                footer={<SalesGoalFooter sales={sales} onSetGoal={() => setGoalsOpen(true)} />}
                onClick={() => go('reports/sales')}
                title="Confirmed sales for the selected range"
              />
            ) : (
              <div className="bm-kpi-card"><SectionSkeleton /></div>
            )}

            {sections.health?.status === 'error' ? (
              <div className="bm-kpi-card"><SectionError message={sections.health.error} onRetry={retry} /></div>
            ) : health ? (
              <KpiScorecard
                label="Overdue exposure"
                value={money(health.overdueAmount)}
                meta={`${health.overdueAccounts} overdue account${health.overdueAccounts === 1 ? '' : 's'} · PAR ${health.parPct ?? 0}%`}
                footer={(
                  <span className="muted" style={{ fontSize: '0.78rem' }}>
                    Outstanding {money(health.outstanding)}
                    {' · '}
                    as of today
                  </span>
                )}
                band={Number(health.overdueAccounts) > 0 ? 'amber' : 'green'}
                onClick={() => go('reports/delinquency')}
                title="Point-in-time overdue installment exposure"
              />
            ) : (
              <div className="bm-kpi-card"><SectionSkeleton /></div>
            )}

            {health ? (
              <KpiScorecard
                label="Field execution"
                value={stopsValue}
                meta={(Number(health.stopsAssigned) || 0) > 0
                  ? (
                    <span>
                      <span className={`bm-status-dot bm-status-dot--${(health.stopsPastDueOpen || 0) > 0 ? 'amber' : 'green'}`} />
                      {health.stopsPastDueOpen} past-due open
                    </span>
                  )
                  : health.stopsFootnote}
                footer={(
                  <span className="muted" style={{ fontSize: '0.72rem' }}>
                    {health.stopsFootnote}
                  </span>
                )}
                band={(health.stopsPastDueOpen || 0) > 0 ? 'amber' : 'green'}
                onClick={() => go('staff-performance')}
                title="Completed visits vs assigned (leave excluded)"
              />
            ) : null}

            {branchHealth ? (
              <KpiScorecard
                label={(
                  <span className="bm-kpi-card__label-row">
                    Branch health
                    <span
                      className="bm-info-tip"
                      title={branchHealth.tooltip}
                      aria-label={branchHealth.tooltip}
                    >
                      ?
                    </span>
                  </span>
                )}
                value={branchHealth.score}
                meta={<StatusPill label={branchHealth.status} tone={branchHealth.band === 'green' ? 'green' : branchHealth.band === 'amber' ? 'amber' : 'red'} />}
                footer={(
                  <span className="muted" style={{ fontSize: '0.72rem' }}>
                    0–100 composite · hover ? for weights
                  </span>
                )}
                band={branchHealth.band}
                title={branchHealth.tooltip}
              />
            ) : (
              <div className="bm-kpi-card"><SectionSkeleton /></div>
            )}
          </section>

          {/* 3. Trends */}
          <div className="bm-dashboard-row bm-dashboard-row--2">
            <section className="panel content-panel bm-dashboard-card">
              <h3 style={{ margin: '0 0 4px' }}>Collections trend</h3>
              <p className="muted" style={{ margin: '0 0 12px', fontSize: '0.82rem' }}>Current vs previous period</p>
              {sections.trends?.status === 'error' ? (
                <SectionError message={sections.trends.error} onRetry={retry} />
              ) : trends?.collections ? (
                <>
                  <ResponsiveContainer width="100%" height={240}>
                    <LineChart data={trends.collections.series || []} margin={{ left: 8, right: 8, top: 8, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis dataKey="day" tick={{ fontSize: 11 }} tickFormatter={(v) => formatDisplayDate(v)} />
                      <YAxis
                        width={72}
                        tick={{ fontSize: 11 }}
                        tickFormatter={(v) => `${(v / 1000).toFixed(0)}k`}
                        domain={[0, 'auto']}
                      />
                      <Tooltip formatter={(v) => formatCurrency(v)} labelFormatter={(l) => formatDisplayDate(l)} />
                      <Legend />
                      <Line type="linear" dataKey="amount" name="Current" stroke="#153450" strokeWidth={2} dot={false} />
                      <Line type="linear" dataKey="previous" name="Previous" stroke="#94a3b8" strokeWidth={2} strokeDasharray="5 5" dot={false} />
                    </LineChart>
                  </ResponsiveContainer>
                  {!trends.collections.callout?.empty ? (
                    <div className="analysis-box analysis-box-blue" style={{ marginTop: 12 }}>
                      <p style={{ margin: 0 }}>{trends.collections.callout?.text}</p>
                    </div>
                  ) : (
                    <p className="muted" style={{ marginTop: 12 }}>No collections in this period.</p>
                  )}
                </>
              ) : (
                <SectionSkeleton />
              )}
            </section>

            <section className="panel content-panel bm-dashboard-card">
              <h3 style={{ margin: '0 0 4px' }}>Sales trend</h3>
              <p className="muted" style={{ margin: '0 0 12px', fontSize: '0.82rem' }}>Current vs previous period</p>
              {sections.trends?.status === 'error' ? (
                <SectionError message={sections.trends.error} onRetry={retry} />
              ) : trends?.sales ? (
                <>
                  <ResponsiveContainer width="100%" height={240}>
                    <LineChart data={trends.sales.series || []} margin={{ left: 8, right: 8, top: 8, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis dataKey="day" tick={{ fontSize: 11 }} tickFormatter={(v) => formatDisplayDate(v)} />
                      <YAxis
                        width={72}
                        tick={{ fontSize: 11 }}
                        tickFormatter={(v) => `${(v / 1000).toFixed(0)}k`}
                        domain={[0, 'auto']}
                      />
                      <Tooltip formatter={(v) => formatCurrency(v)} labelFormatter={(l) => formatDisplayDate(l)} />
                      <Legend />
                      <Line type="linear" dataKey="amount" name="Current" stroke="#153450" strokeWidth={2} dot={false} />
                      <Line type="linear" dataKey="previous" name="Previous" stroke="#94a3b8" strokeWidth={2} strokeDasharray="5 5" dot={false} />
                    </LineChart>
                  </ResponsiveContainer>
                  {!trends.sales.callout?.empty ? (
                    <div className="analysis-box analysis-box-blue" style={{ marginTop: 12 }}>
                      <p style={{ margin: 0 }}>{trends.sales.callout?.text}</p>
                    </div>
                  ) : (
                    <p className="muted" style={{ marginTop: 12 }}>No sales in this period.</p>
                  )}
                </>
              ) : (
                <SectionSkeleton />
              )}
            </section>
          </div>

          {/* 4. Breakdowns & Action Queue */}
          <div className="bm-dashboard-row bm-dashboard-row--3">
            <BreakdownCard
              title="Team"
              sub="Collectors and sales agents"
              action={(
                <button className="button ghost" type="button" onClick={() => go('staff-performance')}>
                  Staff Performance →
                </button>
              )}
            >
              {sections.team?.status === 'error' ? (
                <SectionError message={sections.team.error} onRetry={retry} />
              ) : team ? (
                <div className="bm-breakdown">
                  <div className="bm-breakdown__section">
                    <p className="bm-breakdown__heading">Top performers</p>
                    {(team.topPerformers || []).length ? (
                      (team.topPerformers || []).map((row) => (
                        <button
                          key={`${row.role}-${row.id}`}
                          type="button"
                          className="bm-breakdown__row"
                          onClick={() => openScorecard(row.role, row.id)}
                        >
                          <span className="bm-breakdown__left">
                            <strong>{row.name}</strong>
                            <StatusPill label={row.roleLabel} tone="neutral" />
                          </span>
                          <span className="bm-breakdown__right">{money(row.amount)}</span>
                        </button>
                      ))
                    ) : (
                      <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>No assigned performers in this period.</p>
                    )}
                  </div>
                  <div className="bm-breakdown__section">
                    <p className="bm-breakdown__heading">Coaching & attendance</p>
                    {(team.coaching || []).length ? (
                      (team.coaching || []).map((row) => (
                        <button
                          key={`${row.id}-${row.badge}`}
                          type="button"
                          className="bm-breakdown__row"
                          onClick={() => openScorecard(row.role, row.id)}
                        >
                          <span className="bm-breakdown__left">
                            <strong>{row.name}</strong>
                          </span>
                          <StatusPill label={row.badge} tone={row.tone || 'amber'} />
                        </button>
                      ))
                    ) : (
                      <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>No coaching flags in this period.</p>
                    )}
                  </div>
                </div>
              ) : (
                <SectionSkeleton />
              )}
            </BreakdownCard>

            <BreakdownCard
              title="Overdue focus"
              sub="Highest days overdue · as of today"
              action={(
                <button className="button ghost" type="button" onClick={() => go('reports/delinquency')}>
                  Delinquency →
                </button>
              )}
            >
              {sections.overdueFocus?.status === 'error' ? (
                <SectionError message={sections.overdueFocus.error} onRetry={retry} />
              ) : overdueFocus ? (
                (overdueFocus.accounts || []).length ? (
                  <div className="bm-breakdown">
                    {overdueFocus.accounts.map((c) => (
                      <button
                        key={c.customerId}
                        type="button"
                        className="bm-breakdown__row"
                        onClick={() => go(`customers/${c.customerId}`)}
                      >
                        <span className="bm-breakdown__left">
                          <strong>{c.customerName}</strong>
                        </span>
                        <span className="bm-breakdown__right">
                          {money(c.outstanding)}
                          <StatusPill label={`${c.daysOverdue}d overdue`} tone="red" />
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="bm-empty-success">
                    <span className="bm-empty-success__icon" aria-hidden="true">✓</span>
                    <strong>All accounts current</strong>
                    <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
                      No past-due balances as of today
                    </p>
                  </div>
                )
              ) : (
                <SectionSkeleton />
              )}
            </BreakdownCard>

            <BreakdownCard
              title="Action queue"
              sub="Branch-scoped items needing attention"
            >
              {sections.actionQueue?.status === 'error' ? (
                <SectionError message={sections.actionQueue.error} onRetry={retry} />
              ) : actionQueue ? (
                actionQueue.empty ? (
                  <div className="bm-empty-success">
                    <span className="bm-empty-success__icon" aria-hidden="true">✓</span>
                    <strong>Nothing needs your attention</strong>
                  </div>
                ) : (
                  <div className="bm-action-queue">
                    {(actionQueue.groups || []).map((group) => (
                      <div key={group.key} className="bm-action-queue__group">
                        <div className="bm-action-queue__header">
                          <span className="bm-action-queue__title">
                            {group.label}
                            <span className="bm-count-pill">{group.count}</span>
                          </span>
                          <button
                            type="button"
                            className="button ghost"
                            style={{ padding: 0, height: 'auto', fontSize: '0.78rem' }}
                            onClick={() => go(group.href)}
                          >
                            View all →
                          </button>
                        </div>
                        {(group.items || []).map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            className="bm-action-queue__row"
                            onClick={() => go(item.href || group.href)}
                          >
                            <span className="bm-action-queue__label">{item.title}</span>
                            <span className="bm-action-queue__trail">
                              {item.statusLabel ? <StatusPill label={item.statusLabel} tone={item.statusTone || 'neutral'} /> : null}
                              <span className="bm-chevron" aria-hidden="true">›</span>
                            </span>
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                )
              ) : (
                <SectionSkeleton />
              )}
            </BreakdownCard>
          </div>
        </>
      ) : null}

      <SetBranchGoalModal
        open={goalsOpen}
        onClose={() => setGoalsOpen(false)}
        showToast={showToast}
        initialPeriod={preset === 'this_month' || preset === 'last_month' || preset === 'month' ? 'month' : 'week'}
        onSaved={() => { void refresh({ from, to, preset }); }}
      />
    </div>
  );
}
