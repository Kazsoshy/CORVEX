import { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatCurrency } from '../../utils/formatters.js';
import { CHART_COLORS, TrendText } from './ReportsShared.jsx';
import { EmptyState } from '../shared/EmptyState.jsx';
import { Pagination } from '../shared/Pagination.jsx';
import { usePagination } from '../../hooks/usePagination.js';
import { InfoTip } from '../shared/InfoTip.jsx';
import './BranchCollectionReportView.css';

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_FULL = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function parseIsoDay(iso) {
  if (!iso || typeof iso !== 'string') return null;
  const m = iso.slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

function shortMonthDay(iso) {
  const p = parseIsoDay(iso);
  if (!p) return iso || '—';
  return `${MONTHS_SHORT[p.month - 1]} ${p.day}`;
}

function dayNumber(iso) {
  const p = parseIsoDay(iso);
  return p ? String(p.day) : iso || '';
}

function chartPeriodSubtitle(dateFrom, dateTo) {
  const a = parseIsoDay(dateFrom);
  const b = parseIsoDay(dateTo);
  if (a && b && a.year === b.year && a.month === b.month) {
    return `${MONTHS_FULL[a.month - 1]} ${a.year}`;
  }
  if (a && b) {
    return `${shortMonthDay(dateFrom)} – ${shortMonthDay(dateTo)}, ${b.year}`;
  }
  return '';
}

function compactPeso(value) {
  const n = Number(value) || 0;
  if (n === 0) return '₱0';
  if (Math.abs(n) >= 1_000_000) return `₱${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (Math.abs(n) >= 1_000) return `₱${Math.round(n / 1_000)}k`;
  return `₱${Math.round(n)}`;
}

function compactWholePeso(value) {
  const n = Number(value) || 0;
  return `₱${Math.round(n).toLocaleString('en-PH')}`;
}

function formatPct(num, den, decimals = 1) {
  if (!den || den <= 0) return 0;
  return Number(((num / den) * 100).toFixed(decimals));
}

function buildWhatHappened({ summary, expected, daily, collectors }) {
  const items = [];
  const total = Number(summary?.totalCollected) || 0;
  const count = Number(summary?.paymentCount) || 0;
  const avgPayment = Number(summary?.avgPayment) || 0;
  const branchExpected = Number(expected?.branchExpected ?? summary?.branchExpected) || 0;

  if (count > 0) {
    items.push(
      `${formatCurrency(total)} collected from ${count} ${count === 1 ? 'payment' : 'payments'}, averaging ${formatCurrency(avgPayment)} each.`
    );
  } else {
    items.push('No collection payments were recorded in this period.');
  }

  const trend = summary?.trend;
  if (trend && trend.direction && trend.label && trend.label !== 'No prior data') {
    const prevVal = trend.previous ?? trend.prevValue ?? trend.prior;
    const prevText = prevVal != null ? ` (${formatCurrency(prevVal)})` : '';
    items.push(`${trend.label.replace(/ vs previous.*$/i, '')} from the previous period${prevText}.`);
  }

  if (branchExpected > 0) {
    const pct = summary?.cashReceivedPct != null
      ? summary.cashReceivedPct
      : formatPct(total, branchExpected, 1);
    items.push(`${pct}% of the ${formatCurrency(branchExpected)} expected cash has been received.`);
  }

  const activeDays = daily.filter((d) => (Number(d.amount) || 0) > 0);
  if (summary?.peakDay && summary?.peakDayAmount != null) {
    const peakShare = total > 0 ? formatPct(summary.peakDayAmount, total, 1) : 0;
    if (summary?.lowestDay && summary.lowestDay !== summary.peakDay && summary.lowestDayAmount != null) {
      items.push(
        `Best day: ${shortMonthDay(summary.peakDay)} at ${formatCurrency(summary.peakDayAmount)} (${peakShare}% of the total). Slowest active day: ${shortMonthDay(summary.lowestDay)} at ${formatCurrency(summary.lowestDayAmount)}.`
      );
    } else if (activeDays.length === 1) {
      items.push(
        `All collections landed on ${shortMonthDay(summary.peakDay)} at ${formatCurrency(summary.peakDayAmount)}.`
      );
    }
  }

  if (daily.length > 0) {
    const zeroDays = daily.filter((d) => (Number(d.amount) || 0) <= 0);
    if (zeroDays.length > 0) {
      const listed = zeroDays.slice(0, 5).map((d) => shortMonthDay(d.day)).join(', ');
      const suffix = zeroDays.length > 5 ? `, +${zeroDays.length - 5} more` : '';
      items.push(
        `${zeroDays.length} of ${daily.length} ${daily.length === 1 ? 'day' : 'days'} had no collections (${listed}${suffix}).`
      );
    } else if (total > 0) {
      items.push(`Collections were recorded on all ${daily.length} days in this period.`);
    }
  }

  const activeCollectors = [...collectors]
    .filter((c) => (Number(c.collected) || 0) > 0)
    .sort((a, b) => (Number(b.collected) || 0) - (Number(a.collected) || 0));

  if (activeCollectors.length >= 2 && total > 0) {
    const top = activeCollectors[0];
    const low = activeCollectors[activeCollectors.length - 1];
    const topShare = formatPct(Number(top.collected) || 0, total, 1);
    items.push(
      `${top.name} led collectors with ${formatCurrency(top.collected)} (${topShare}%); ${low.name} was lowest with ${formatCurrency(low.collected)}.`
    );
  } else if (activeCollectors.length === 1 && total > 0) {
    const only = activeCollectors[0];
    items.push(`${only.name} recorded 100% of branch collections (${formatCurrency(only.collected)}).`);
  }

  return items;
}

function buildWhatToDo({ summary, expected, daily, collectors, methodSeries, canPickBranch, targetsApplicable }) {
  const actions = [];
  const total = Number(summary?.totalCollected) || 0;
  const branchExpected = Number(expected?.branchExpected ?? summary?.branchExpected) || 0;
  const remaining = Math.max(0, branchExpected - total);

  if (remaining > 0) {
    actions.push({
      id: 'chase-outstanding',
      level: 'priority',
      badge: 'Priority',
      title: `Chase the ${formatCurrency(remaining)} still outstanding`,
      desc: 'Rank overdue accounts by balance and assign the largest first.',
    });
  }

  const zeroDays = daily.filter((d) => (Number(d.amount) || 0) <= 0);
  if (zeroDays.length > 0) {
    actions.push({
      id: 'zero-days',
      level: 'priority',
      badge: 'Priority',
      title: zeroDays.length === 1 ? 'Check the day with no collections' : 'Check the days with no collections',
      desc: "Confirm whether collectors were out or receipts weren't encoded yet, then schedule visits for those days.",
    });
  }

  const activeDays = daily.filter((d) => (Number(d.amount) || 0) > 0);
  if (summary?.peakDay && summary?.peakDayAmount != null && activeDays.length >= 2) {
    const otherDays = activeDays.filter((d) => d.day !== summary.peakDay);
    const otherAvg = otherDays.length
      ? otherDays.reduce((s, d) => s + (Number(d.amount) || 0), 0) / otherDays.length
      : 0;
    if (otherAvg > 0 && Number(summary.peakDayAmount) >= otherAvg * 1.5) {
      actions.push({
        id: 'peak-day',
        level: 'review',
        badge: 'Review',
        title: `Find out why ${shortMonthDay(summary.peakDay)} was so strong`,
        desc: `Other active days averaged ${formatCurrency(otherAvg)}. If it was a big payer or a payday, plan visits around it.`,
      });
    }
  }

  const activeCollectors = [...collectors]
    .filter((c) => (Number(c.collected) || 0) > 0)
    .sort((a, b) => (Number(b.collected) || 0) - (Number(a.collected) || 0));

  if (activeCollectors.length >= 2 && total > 0) {
    const top = activeCollectors[0];
    const low = activeCollectors[activeCollectors.length - 1];
    const topShare = (Number(top.collected) || 0) / total;
    if (topShare >= 0.45) {
      actions.push({
        id: 'balance-workload',
        level: 'review',
        badge: 'Review',
        title: 'Balance collector workload',
        desc: `${top.name} handles ${topShare >= 0.5 ? 'over half' : `${Math.round(topShare * 100)}%`} of the total. Review routes and coach ${low.name}.`,
      });
    }
  }

  if (!summary?.targetSet && targetsApplicable && !canPickBranch) {
    actions.push({
      id: 'set-goal',
      level: 'later',
      badge: 'Later',
      title: 'Set a branch collection goal',
      desc: "Without a target, there's no way to tell if this period was good.",
      isGoalAction: true,
    });
  }

  const positiveMethods = methodSeries.filter((m) => (Number(m.amount) || 0) > 0);
  if (positiveMethods.length === 1 && String(positiveMethods[0].method || '').toLowerCase().includes('cash')) {
    actions.push({
      id: 'all-cash',
      level: 'later',
      badge: 'Later',
      title: 'All payments are cash',
      desc: 'Reconcile receipts against deposits daily to keep cash traceable.',
    });
  }

  if (!actions.length) {
    actions.push({
      id: 'on-track',
      level: 'later',
      badge: 'Later',
      title: 'Keep current collection cadence',
      desc: 'Collections are steady across active days and collectors with no immediate gaps flagged.',
    });
  }

  return actions;
}

function BarWithZeroDot(props) {
  const { x, y, width, height, fill, payload } = props;
  const amount = Number(payload?.amount) || 0;
  if (amount <= 0) {
    const cx = x + width / 2;
    const cy = y - 4;
    return (
      <circle
        cx={cx}
        cy={cy}
        r={3.5}
        fill="#ffffff"
        stroke="#b45309"
        strokeWidth={1.6}
      />
    );
  }
  const r = Math.min(4, width / 2, height);
  return (
    <path
      d={`M${x},${y + height} L${x},${y + r} Q${x},${y} ${x + r},${y} L${x + width - r},${y} Q${x + width},${y} ${x + width},${y + r} L${x + width},${y + height} Z`}
      fill={fill}
    />
  );
}

export default function BranchCollectionReportView({
  data,
  canPickBranch = false,
  onSetGoal,
  onOpenScorecard,
}) {
  const summary = data?.summary || {};
  const expected = data?.expectedCollection || {};
  const daily = data?.daily || [];
  const series = data?.series || daily;
  const methodSeries = data?.byMethod || [];
  const collectors = data?.collectors || [];
  const isWeekly = data?.chartGroupBy === 'week';

  const totalCollected = Number(summary.totalCollected) || 0;
  const branchExpected = Number(expected.branchExpected ?? summary.branchExpected) || 0;
  const cashReceivedPct = summary.cashReceivedPct != null
    ? summary.cashReceivedPct
    : (branchExpected > 0 ? formatPct(totalCollected, branchExpected, 1) : null);

  const expectedTip = [
    `Current due: ${formatCurrency(expected.branchCurrentDue || 0)}`,
    `Overdue carried in: ${formatCurrency(expected.branchOverdueCarriedIn || 0)}`,
    expected.excludedNoScheduleAccounts
      ? `Expected unavailable for ${expected.excludedNoScheduleAccounts} accounts`
      : null,
  ].filter(Boolean).join('\n');

  const whatHappened = useMemo(
    () => buildWhatHappened({ summary, expected, daily, collectors }),
    [summary, expected, daily, collectors]
  );

  const whatToDo = useMemo(
    () => buildWhatToDo({
      summary,
      expected,
      daily,
      collectors,
      methodSeries,
      canPickBranch,
      targetsApplicable: Boolean(data?.targetsApplicable),
    }),
    [summary, expected, daily, collectors, methodSeries, canPickBranch, data?.targetsApplicable]
  );

  const chartData = useMemo(() => {
    const key = isWeekly ? 'weekStart' : 'day';
    const active = series.filter((r) => (Number(r.amount) || 0) > 0);
    let maxRow = null;
    let minRow = null;
    for (const r of active) {
      if (!maxRow || Number(r.amount) > Number(maxRow.amount)) maxRow = r;
      if (!minRow || Number(r.amount) < Number(minRow.amount)) minRow = r;
    }
    return series.map((r) => {
      const k = r[key];
      const isPeak = maxRow && k === maxRow[key];
      const isLow = minRow && k === minRow[key] && (!maxRow || minRow[key] !== maxRow[key]);
      return {
        ...r,
        _xKey: k,
        _isPeak: Boolean(isPeak),
        _isLow: Boolean(isLow),
        _label: isPeak || isLow ? compactWholePeso(r.amount) : '',
      };
    });
  }, [series, isWeekly]);

  const hasZeroDays = useMemo(
    () => !isWeekly && chartData.some((r) => (Number(r.amount) || 0) <= 0),
    [chartData, isWeekly]
  );

  const sortedCollectors = useMemo(() => {
    return [...collectors].sort((a, b) => (Number(b.collected) || 0) - (Number(a.collected) || 0));
  }, [collectors]);

  const maxCollectorAmt = useMemo(
    () => sortedCollectors.reduce((m, c) => Math.max(m, Number(c.collected) || 0), 0),
    [sortedCollectors]
  );
  const pageCollectors = usePagination(sortedCollectors, 10);

  const methodTotal = useMemo(
    () => methodSeries.reduce((s, m) => s + (Number(m.amount) || 0), 0),
    [methodSeries]
  );

  const goalPct = summary.targetSet && Number(summary.totalTarget) > 0
    ? formatPct(totalCollected, Number(summary.totalTarget), 1)
    : null;

  return (
    <div className="bcr-root">
      {/* Top KPI Strip */}
      <section className="bcr-card" aria-label="Collection summary">
        <div className="bcr-kpi-grid">
          <div className="bcr-kpi-cell">
            <span className="bcr-kpi-label">
              Collections
              <InfoTip
                label="About collections and expected cash"
                text="Sum of posted collection payments in the selected date range. Expected cash equals installments due in this range plus overdue carried in (can exceed 100% when overdue is recovered)."
              />
            </span>
            <span className="bcr-kpi-value">{formatCurrency(totalCollected)}</span>
            {branchExpected > 0 ? (
              <>
                <div className="bcr-kpi-bar" title={expectedTip}>
                  <div
                    className="bcr-kpi-bar-fill"
                    style={{ width: `${Math.min(100, Math.max(0, Number(cashReceivedPct) || 0))}%` }}
                  />
                </div>
                <span className="bcr-kpi-meta" title={expectedTip}>
                  {cashReceivedPct}% of {formatCurrency(branchExpected)} expected
                </span>
              </>
            ) : (
              <span className="bcr-kpi-meta">cash received</span>
            )}
            <span className="bcr-kpi-meta">
              {summary.targetSet ? (
                <>
                  Goal {formatCurrency(summary.totalTarget)} ({goalPct}%)
                  {!canPickBranch && onSetGoal ? (
                    <>
                      {' · '}
                      <button type="button" className="bcr-link-btn" onClick={onSetGoal}>Edit goal</button>
                    </>
                  ) : null}
                </>
              ) : data?.targetsApplicable ? (
                <>
                  No branch goal
                  {!canPickBranch && onSetGoal ? (
                    <>
                      {' · '}
                      <button type="button" className="bcr-link-btn" onClick={onSetGoal}>Set branch goal</button>
                    </>
                  ) : null}
                </>
              ) : null}
            </span>
          </div>

          <div className="bcr-kpi-cell">
            <span className="bcr-kpi-label">
              Avg payment
              <InfoTip
                label="About average payment"
                text="Total collected divided by the number of posted collection receipts in this period."
              />
            </span>
            <span className="bcr-kpi-value">{formatCurrency(summary.avgPayment || 0)}</span>
            <span className="bcr-kpi-meta">
              {summary.paymentCount || 0} {(summary.paymentCount || 0) === 1 ? 'receipt' : 'receipts'}
            </span>
          </div>

          <div className="bcr-kpi-cell">
            <span className="bcr-kpi-label">
              Avg daily
              <InfoTip
                label="About average daily collections"
                text="Total collected divided by all calendar days in the selected range (including ₱0 days). Trend compares against the immediately preceding period of equal length."
              />
            </span>
            <span className="bcr-kpi-value">{formatCurrency(summary.avgDaily || 0)}</span>
            <div className="bcr-kpi-meta">
              <TrendText trend={summary.trend} />
            </div>
          </div>

          <div className="bcr-kpi-cell">
            <span className="bcr-kpi-label">
              Peak vs low day
              <InfoTip
                placement="end"
                label="About peak vs low day"
                text="Highest and lowest active collection days in the selected range (days with at least one posted payment)."
              />
            </span>
            <span className="bcr-kpi-value">
              {summary.peakDayAmount != null
                ? `${formatCurrency(summary.peakDayAmount)} / ${formatCurrency(summary.lowestDayAmount || 0)}`
                : '—'}
            </span>
            <span className="bcr-kpi-meta">
              {summary.peakDay
                ? summary.lowestDay && summary.lowestDay !== summary.peakDay
                  ? `${shortMonthDay(summary.peakDay)} · ${shortMonthDay(summary.lowestDay)}`
                  : shortMonthDay(summary.peakDay)
                : 'No active days'}
            </span>
          </div>
        </div>
      </section>

      {/* What happened / What to do */}
      <div className="bcr-two-col">
        <section className="bcr-card" aria-label="What happened">
          <div className="bcr-card-head">
            <h3 className="bcr-card-title">What happened</h3>
          </div>
          <ul className="bcr-bullets">
            {whatHappened.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </section>

        <section className="bcr-card" aria-label="What to do">
          <div className="bcr-card-head">
            <h3 className="bcr-card-title">What to do</h3>
          </div>
          <ul className="bcr-actions">
            {whatToDo.map((act) => (
              <li key={act.id} className="bcr-action-item">
                <span className={`bcr-action-dot bcr-action-dot--${act.level}`} aria-hidden="true" />
                <div className="bcr-action-body">
                  <div className="bcr-action-head">
                    {act.isGoalAction && onSetGoal ? (
                      <button type="button" className="bcr-link-btn bcr-action-title" onClick={onSetGoal}>
                        {act.title}
                      </button>
                    ) : (
                      <span className="bcr-action-title">{act.title}</span>
                    )}
                    <span className={`bcr-pill bcr-pill--${act.level}`}>{act.badge}</span>
                  </div>
                  <p className="bcr-action-desc">{act.desc}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>

      {/* Charts row */}
      <div className="bcr-charts-row">
        <section className="bcr-card" aria-label={isWeekly ? 'Collections per week' : 'Collections per day'}>
          <div className="bcr-card-head">
            <h3 className="bcr-card-title">
              {isWeekly ? 'Collections per week' : 'Collections per day'}
              {chartPeriodSubtitle(data?.dateFrom, data?.dateTo) ? (
                <span className="bcr-card-sub"> · {chartPeriodSubtitle(data?.dateFrom, data?.dateTo)}</span>
              ) : null}
              <InfoTip
                label="About collections chart"
                text="Posted collection payments grouped by payment date (or week for ranges over 31 days). Dark navy marks the peak day; hollow dots mark days with ₱0 collected."
              />
            </h3>
          </div>
          {!chartData.length || chartData.every((r) => (Number(r.amount) || 0) <= 0) ? (
            <EmptyState title="No collections" description="No collection payments were recorded in this range." />
          ) : (
            <>
              <div className="bcr-chart-wrap">
                <ResponsiveContainer>
                  <BarChart data={chartData} margin={{ top: 20, right: 10, left: 0, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                    <XAxis
                      dataKey="_xKey"
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      tickLine={false}
                      axisLine={{ stroke: '#e2e8f0' }}
                      tickFormatter={(v) => (isWeekly ? shortMonthDay(v) : dayNumber(v))}
                    />
                    <YAxis
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={compactPeso}
                      domain={[0, 'auto']}
                      allowDecimals={false}
                      width={52}
                    />
                    <Tooltip
                      formatter={(v) => [formatCurrency(v), 'Collected']}
                      labelFormatter={(l) => shortMonthDay(l)}
                      cursor={{ fill: 'rgba(21, 52, 80, 0.05)' }}
                    />
                    {summary.targetSet && Number(summary.totalTarget) > 0 && isWeekly ? (
                      <ReferenceLine y={summary.totalTarget} stroke="#94a3b8" strokeDasharray="5 5" />
                    ) : null}
                    <Bar
                      dataKey="amount"
                      name="Collected"
                      maxBarSize={36}
                      shape={<BarWithZeroDot />}
                    >
                      {chartData.map((entry, idx) => (
                        <Cell
                          key={entry._xKey || idx}
                          fill={entry._isPeak ? '#153450' : '#6C8AA6'}
                        />
                      ))}
                      <LabelList
                        dataKey="_label"
                        position="top"
                        offset={6}
                        style={{ fontSize: 11, fontWeight: 600, fill: '#153450' }}
                      />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              {hasZeroDays ? (
                <p className="bcr-chart-footnote">Hollow dots mark days with no collections.</p>
              ) : null}
            </>
          )}
        </section>

        <section className="bcr-card" aria-label="By payment method">
          <div className="bcr-card-head">
            <h3 className="bcr-card-title">
              By payment method
              <InfoTip
                placement="end"
                label="About payment method breakdown"
                text="Share of posted collections by payment method (e.g., Cash, GCash) during the selected date range."
              />
            </h3>
          </div>
          {!methodSeries.length || methodTotal <= 0 ? (
            <EmptyState title="No payments" description="No payment method breakdown for this range." />
          ) : (
            <>
              <div className="bcr-donut-wrap">
                <ResponsiveContainer width="100%" height={175}>
                  <PieChart>
                    <Pie
                      data={methodSeries}
                      dataKey="amount"
                      nameKey="method"
                      cx="50%"
                      cy="50%"
                      innerRadius={52}
                      outerRadius={72}
                      paddingAngle={methodSeries.length > 1 ? 2 : 0}
                      stroke="none"
                    >
                      {methodSeries.map((entry, i) => (
                        <Cell key={entry.method || i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(v) => formatCurrency(v)} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="bcr-donut-center">
                  <span className="bcr-donut-center-label">Total</span>
                  <span className="bcr-donut-center-val">{formatCurrency(methodTotal)}</span>
                </div>
              </div>
              <ul className="bcr-method-list">
                {methodSeries.map((m, i) => {
                  const amt = Number(m.amount) || 0;
                  const pct = methodTotal > 0 ? Math.round((amt / methodTotal) * 100) : 0;
                  return (
                    <li key={m.method || i} className="bcr-method-row">
                      <span
                        className="bcr-method-swatch"
                        style={{ backgroundColor: CHART_COLORS[i % CHART_COLORS.length] }}
                      />
                      <span className="bcr-method-name">{m.method}</span>
                      <span className="bcr-method-amt">{formatCurrency(amt)}</span>
                      <span className="bcr-method-pct">{pct}%</span>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </section>
      </div>

      {/* By collector */}
      <section className="bcr-card" aria-label="By collector">
        <div className="bcr-card-head">
          <h3 className="bcr-card-title">
            By collector
            <InfoTip
              label="About collector breakdown"
              text="Each collector's share of total branch collections in this period. Hover a row for expected amount and payment count; click a name to open their scorecard."
            />
          </h3>
        </div>
        {!sortedCollectors.length ? (
          <EmptyState title="No collectors" description="No active collectors for this branch." />
        ) : (
          <div className="bcr-collector-list">
            {pageCollectors.paginatedData.map((c) => {
              const amt = Number(c.collected) || 0;
              const share = totalCollected > 0 ? formatPct(amt, totalCollected, 1) : 0;
              const barWidth = maxCollectorAmt > 0 ? (amt / maxCollectorAmt) * 100 : 0;
              const tip = [
                `Expected: ${formatCurrency(c.expected || 0)}`,
                `Payments: ${c.paymentCount || 0}`,
                c.lastPaymentDate ? `Last payment: ${shortMonthDay(c.lastPaymentDate)}` : null,
              ].filter(Boolean).join(' · ');
              return (
                <div key={c.id} className="bcr-collector-row" title={tip}>
                  <button
                    type="button"
                    className="bcr-collector-name"
                    onClick={() => onOpenScorecard && onOpenScorecard('collector', c.id)}
                  >
                    {c.name}
                  </button>
                  <div className="bcr-collector-track">
                    <div className="bcr-collector-fill" style={{ width: `${barWidth}%` }} />
                  </div>
                  <span className="bcr-collector-amt">{formatCurrency(amt)}</span>
                  <span className="bcr-collector-pct">{share}%</span>
                </div>
              );
            })}
          </div>
        )}
        {sortedCollectors.length ? <Pagination {...pageCollectors} /> : null}
      </section>
    </div>
  );
}
