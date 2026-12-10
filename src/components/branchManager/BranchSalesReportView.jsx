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
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import { EmptyState } from '../shared/EmptyState.jsx';
import { Pagination } from '../shared/Pagination.jsx';
import { usePagination } from '../../hooks/usePagination.js';
import { InfoTip } from '../shared/InfoTip.jsx';
import { TrendText } from './ReportsShared.jsx';
import './BranchCollectionReportView.css';

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_FULL = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const SPLIT_COLORS = ['#153450', '#6C8AA6'];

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
  if (n === 0) return '0';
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

function formatDayList(days) {
  const labels = days.slice(0, 3).map((d) => shortMonthDay(d.day));
  if (days.length === 1) return labels[0];
  if (days.length === 2) return `${labels[0]} and ${labels[1]}`;
  if (days.length === 3) return `${labels[0]}, ${labels[1]}, and ${labels[2]}`;
  return `${labels[0]}, ${labels[1]}, and ${days.length - 2} other days`;
}

function buildSalesWhatHappened({ summary, daily, agents }) {
  const items = [];
  const total = Number(summary?.totalActual) || 0;
  const count = Number(summary?.totalInvoices) || 0;
  const avg = Number(summary?.avgInvoice) || 0;

  if (count > 0) {
    items.push(
      `${formatCurrency(total)} in confirmed sales from ${count} ${count === 1 ? 'invoice' : 'invoices'}, averaging ${formatCurrency(avg)} each.`
    );
  } else {
    items.push('No confirmed sales invoices were recorded in this period.');
  }

  const trend = summary?.trend;
  if (trend && trend.direction && trend.label && trend.label !== 'No prior data') {
    const prevVal = trend.previous ?? trend.prevValue ?? trend.prior;
    const prevText = prevVal != null ? ` (${formatCurrency(prevVal)})` : '';
    items.push(`${trend.label.replace(/ vs previous.*$/i, '')} from the previous period${prevText}.`);
  }

  if (count >= 2 && summary?.smallestInvoice != null && summary?.largestInvoice != null) {
    items.push(
      `Invoices ranged from ${formatCurrency(summary.smallestInvoice)} to ${formatCurrency(summary.largestInvoice)}.`
    );
  }

  const activeDays = daily.filter((d) => (Number(d.amount ?? d.actual) || 0) > 0);
  if (summary?.peakDay && summary?.peakDayAmount != null) {
    const peakShare = total > 0 ? formatPct(summary.peakDayAmount, total, 1) : 0;
    if (summary?.lowestDay && summary.lowestDay !== summary.peakDay && summary.lowestDayAmount != null) {
      items.push(
        `Best day: ${shortMonthDay(summary.peakDay)} at ${formatCurrency(summary.peakDayAmount)} (${peakShare}% of the total). Slowest active day: ${shortMonthDay(summary.lowestDay)} at ${formatCurrency(summary.lowestDayAmount)}.`
      );
    } else if (activeDays.length === 1) {
      items.push(
        `All confirmed sales landed on ${shortMonthDay(summary.peakDay)} at ${formatCurrency(summary.peakDayAmount)}.`
      );
    }
  }

  if (daily.length > 0) {
    const zeroDays = daily.filter((d) => (Number(d.amount ?? d.actual) || 0) <= 0);
    if (zeroDays.length > 0) {
      items.push(`No confirmed sales on ${formatDayList(zeroDays)}.`);
    } else if (total > 0) {
      items.push(`Confirmed sales were recorded on all ${daily.length} days in this period.`);
    }
  }

  const sorted = [...agents].sort((a, b) => (Number(b.revenue) || 0) - (Number(a.revenue) || 0));
  const activeAgents = sorted.filter((a) => (Number(a.revenue) || 0) > 0);
  const zeroAgents = sorted.filter((a) => (Number(a.revenue) || 0) <= 0);

  if (activeAgents.length > 0 && total > 0) {
    const top = activeAgents[0];
    const topShare = formatPct(Number(top.revenue) || 0, total, 1);
    if (zeroAgents.length === 1) {
      items.push(
        `${top.name} led agents with ${formatCurrency(top.revenue)} (${topShare}%). ${zeroAgents[0].name} had no confirmed sales.`
      );
    } else if (zeroAgents.length > 1) {
      items.push(
        `${top.name} led agents with ${formatCurrency(top.revenue)} (${topShare}%). ${zeroAgents.length} agents had no confirmed sales.`
      );
    } else if (activeAgents.length >= 2) {
      const low = activeAgents[activeAgents.length - 1];
      items.push(
        `${top.name} led agents with ${formatCurrency(top.revenue)} (${topShare}%); ${low.name} was lowest with ${formatCurrency(low.revenue)}.`
      );
    } else {
      items.push(`${top.name} accounted for 100% of confirmed sales (${formatCurrency(top.revenue)}).`);
    }
  }

  if (summary?.cashSharePct != null || summary?.creditSharePct != null) {
    items.push(`Mix: Cash ${summary.cashSharePct ?? 0}%, Credit ${summary.creditSharePct ?? 0}%.`);
  }

  return items;
}

function buildSalesWhatToDo({ summary, daily, agents, canPickBranch, targetsApplicable }) {
  const actions = [];
  const total = Number(summary?.totalActual) || 0;
  const count = Number(summary?.totalInvoices) || 0;
  const trend = summary?.trend;

  if (trend && trend.direction === 'down' && trend.pct != null) {
    const prevVal = trend.previous ?? trend.prevValue ?? trend.prior;
    actions.push({
      id: 'sales-fell',
      level: 'priority',
      badge: 'Priority',
      title: `Find out why sales fell ${Math.abs(trend.pct)}%`,
      desc: prevVal != null
        ? `The previous period had ${formatCurrency(prevVal)}. Compare invoice counts and average size to see whether you sold less often or smaller.`
        : 'Compare invoice counts and average size against the previous period to see whether you sold less often or smaller.',
    });
  }

  const zeroDays = daily.filter((d) => (Number(d.amount ?? d.actual) || 0) <= 0);
  if (zeroDays.length > 0) {
    actions.push({
      id: 'pending-confirm',
      level: 'priority',
      badge: 'Priority',
      title: 'Look for sales waiting to be confirmed',
      desc: `Only confirmed invoices are counted, and ${formatDayList(zeroDays)} show none. Check the Approval Center for pending invoices.`,
    });
  }

  const sorted = [...agents].sort((a, b) => (Number(b.revenue) || 0) - (Number(a.revenue) || 0));
  const activeAgents = sorted.filter((a) => (Number(a.revenue) || 0) > 0);
  const zeroAgents = sorted.filter((a) => (Number(a.revenue) || 0) <= 0);

  if (zeroAgents.length > 0) {
    const who = zeroAgents.length === 1
      ? zeroAgents[0].name
      : `${zeroAgents[0].name} and ${zeroAgents.length - 1} other ${zeroAgents.length - 1 === 1 ? 'agent' : 'agents'}`;
    actions.push({
      id: 'follow-up-agent',
      level: 'review',
      badge: 'Review',
      title: `Follow up with ${who}`,
      desc: 'No invoices this period. Check their leads and assignments, and pair them with a top seller.',
    });
  }

  if (activeAgents.length > 0 && agents.length >= 2 && total > 0) {
    const top = activeAgents[0];
    const topShare = (Number(top.revenue) || 0) / total;
    if (topShare >= 0.5) {
      actions.push({
        id: 'few-agents',
        level: 'review',
        badge: 'Review',
        title: 'Sales depend on very few agents',
        desc: `${top.name} produced over half the revenue and only ${activeAgents.length} of ${agents.length} agents sold anything.`,
      });
    }
  }

  const creditAmount = Number(summary?.creditAmount) || 0;
  if (creditAmount > 0) {
    actions.push({
      id: 'track-credit',
      level: 'later',
      badge: 'Later',
      title: `Track the ${formatCurrency(creditAmount)} sold on credit`,
      desc: "Credit sales become collections later. Make sure they're on a collector's route.",
    });
  }

  if (!summary?.targetSet && targetsApplicable && !canPickBranch) {
    actions.push({
      id: 'set-sales-goal',
      level: 'later',
      badge: 'Later',
      title: 'Set a branch sales goal',
      desc: "Without a target, you can't tell if this period was good.",
      isGoalAction: true,
    });
  }

  if (count > 0 && count <= 3) {
    actions.push({
      id: 'small-sample',
      level: 'later',
      badge: 'Later',
      title: 'Read these numbers carefully',
      desc: `With only ${count} ${count === 1 ? 'invoice' : 'invoices'}, one sale moves the average a lot. Widen the date range for a fairer picture.`,
    });
  }

  if (!actions.length) {
    actions.push({
      id: 'steady-sales',
      level: 'later',
      badge: 'Later',
      title: 'Maintain current sales momentum',
      desc: 'Confirmed sales are distributed across days and agents with no immediate gaps flagged.',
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

export default function BranchSalesReportView({
  data,
  canPickBranch = false,
  onSetGoal,
  onOpenScorecard,
  onOpenInvoiceDrawer,
}) {
  const summary = data?.summary || {};
  const daily = data?.daily || data?.weekly || [];
  const series = data?.series || daily;
  const cashCredit = data?.cashVsCredit || [];
  const agents = data?.agents || [];
  const isWeekly = data?.chartGroupBy === 'week';

  const totalActual = Number(summary.totalActual) || 0;
  const totalInvoices = Number(summary.totalInvoices) || 0;
  const goalPct = summary.targetSet && Number(summary.totalTarget) > 0
    ? formatPct(totalActual, Number(summary.totalTarget), 1)
    : null;

  const whatHappened = useMemo(
    () => buildSalesWhatHappened({ summary, daily, agents }),
    [summary, daily, agents]
  );

  const whatToDo = useMemo(
    () => buildSalesWhatToDo({
      summary,
      daily,
      agents,
      canPickBranch,
      targetsApplicable: Boolean(data?.targetsApplicable),
    }),
    [summary, daily, agents, canPickBranch, data?.targetsApplicable]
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

  const sortedAgents = useMemo(
    () => [...agents].sort((a, b) => (Number(b.revenue) || 0) - (Number(a.revenue) || 0)),
    [agents]
  );

  const maxAgentRev = useMemo(
    () => sortedAgents.reduce((m, a) => Math.max(m, Number(a.revenue) || 0), 0),
    [sortedAgents]
  );
  const pageAgents = usePagination(sortedAgents, 10);

  const splitTotal = useMemo(
    () => cashCredit.reduce((s, x) => s + (Number(x.amount) || 0), 0),
    [cashCredit]
  );

  const handleBarClick = (state) => {
    if (!onOpenInvoiceDrawer) return;
    const label = state?.activeLabel;
    if (!label) return;
    if (isWeekly) {
      const weekStart = String(label).slice(0, 10);
      const end = new Date(`${weekStart}T00:00:00Z`);
      end.setUTCDate(end.getUTCDate() + 6);
      const weekEnd = end.toISOString().slice(0, 10);
      const clippedEnd = data?.dateTo && weekEnd > data.dateTo ? data.dateTo : weekEnd;
      onOpenInvoiceDrawer({
        from: weekStart,
        to: clippedEnd,
        title: `Invoices · week of ${formatDisplayDate(weekStart)}`,
      });
      return;
    }
    const day = String(label).slice(0, 10);
    onOpenInvoiceDrawer({
      day,
      title: `Invoices · ${formatDisplayDate(day)}`,
    });
  };

  return (
    <div className="bcr-root">
      {/* Top KPI Strip */}
      <section className="bcr-card" aria-label="Sales summary">
        <div className="bcr-kpi-grid">
          <div className="bcr-kpi-cell">
            <span className="bcr-kpi-label">
              Confirmed sales
              <InfoTip
                label="About confirmed sales"
                text="Sum of Confirmed sales invoices dated within the selected range. Draft or pending invoices are not included."
              />
            </span>
            <span className="bcr-kpi-value">{formatCurrency(totalActual)}</span>
            {summary.targetSet && Number(summary.totalTarget) > 0 ? (
              <>
                <div className="bcr-kpi-bar" title={`Goal ${formatCurrency(summary.totalTarget)}`}>
                  <div
                    className="bcr-kpi-bar-fill"
                    style={{ width: `${Math.min(100, Math.max(0, Number(summary.salesEfficiency ?? goalPct) || 0))}%` }}
                  />
                </div>
                <span className="bcr-kpi-meta">
                  {summary.salesEfficiency ?? goalPct}% of {formatCurrency(summary.totalTarget)} goal
                </span>
              </>
            ) : data?.targetsApplicable ? (
              <span className="bcr-kpi-meta">
                No branch sales goal
                {!canPickBranch && onSetGoal ? (
                  <>
                    {' · '}
                    <button type="button" className="bcr-link-btn" onClick={onSetGoal}>Set branch goal</button>
                  </>
                ) : null}
              </span>
            ) : (
              <span className="bcr-kpi-meta">
                {totalInvoices} {totalInvoices === 1 ? 'invoice' : 'invoices'}
              </span>
            )}
            {summary.targetSet && !canPickBranch && onSetGoal ? (
              <span className="bcr-kpi-meta">
                <button type="button" className="bcr-link-btn" onClick={onSetGoal}>Edit goal</button>
              </span>
            ) : null}
          </div>

          <div className="bcr-kpi-cell">
            <span className="bcr-kpi-label">
              Avg invoice
              <InfoTip
                label="About average invoice"
                text="Confirmed sales divided by the number of Confirmed invoices in this period."
              />
            </span>
            <span className="bcr-kpi-value">{formatCurrency(summary.avgInvoice || 0)}</span>
            <span className="bcr-kpi-meta">
              {totalInvoices} {totalInvoices === 1 ? 'invoice' : 'invoices'}
            </span>
          </div>

          <div className="bcr-kpi-cell">
            <span className="bcr-kpi-label">
              Avg daily
              <InfoTip
                label="About average daily sales"
                text="Total confirmed sales divided by all calendar days in the selected range (including ₱0 days). Trend compares against the immediately preceding period of equal length."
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
                text="Highest and lowest active sales days in the selected range (days with at least one Confirmed invoice)."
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
        <section className="bcr-card" aria-label={isWeekly ? 'Confirmed sales per week' : 'Confirmed sales per day'}>
          <div className="bcr-card-head">
            <h3 className="bcr-card-title">
              {isWeekly ? 'Confirmed sales per week' : 'Confirmed sales per day'}
              {chartPeriodSubtitle(data?.dateFrom, data?.dateTo) ? (
                <span className="bcr-card-sub"> · {chartPeriodSubtitle(data?.dateFrom, data?.dateTo)}</span>
              ) : null}
              <InfoTip
                label="About confirmed sales chart"
                text="Confirmed sales grouped by invoice date (or week for ranges over 31 days). Dark navy marks the peak day; hollow dots mark days with ₱0. Click a bar to inspect invoices."
              />
            </h3>
          </div>
          {!chartData.length || chartData.every((r) => (Number(r.amount) || 0) <= 0) ? (
            <EmptyState title="No confirmed sales" description="No confirmed sales invoices in this range." />
          ) : (
            <>
              <div className="bcr-chart-wrap">
                <ResponsiveContainer>
                  <BarChart
                    data={chartData}
                    margin={{ top: 20, right: 10, left: 0, bottom: 4 }}
                    onClick={handleBarClick}
                    style={{ cursor: onOpenInvoiceDrawer ? 'pointer' : 'default' }}
                  >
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
                      formatter={(v) => [formatCurrency(v), 'Confirmed sales']}
                      labelFormatter={(l) => shortMonthDay(l)}
                      cursor={{ fill: 'rgba(21, 52, 80, 0.05)' }}
                    />
                    {summary.targetSet && Number(summary.totalTarget) > 0 && isWeekly ? (
                      <ReferenceLine y={summary.totalTarget} stroke="#94a3b8" strokeDasharray="5 5" />
                    ) : null}
                    <Bar
                      dataKey="amount"
                      name="Confirmed sales"
                      maxBarSize={44}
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
                <p className="bcr-chart-footnote">
                  Hollow dots mark days with no confirmed sales.{onOpenInvoiceDrawer ? ' Click a bar to inspect invoices.' : ''}
                </p>
              ) : onOpenInvoiceDrawer ? (
                <p className="bcr-chart-footnote">Click a bar to inspect invoices for that period.</p>
              ) : null}
            </>
          )}
        </section>

        <section className="bcr-card" aria-label="Cash vs credit">
          <div className="bcr-card-head">
            <h3 className="bcr-card-title">
              Cash vs credit
              <InfoTip
                placement="end"
                label="About cash vs credit split"
                text="Breakdown of Confirmed sales between Cash (full/spot cash) and Credit (installment/term) payment arrangements."
              />
            </h3>
          </div>
          {!cashCredit.length || splitTotal <= 0 ? (
            <EmptyState title="No sales mix" description="No cash or credit sales recorded in this range." />
          ) : (
            <>
              <div className="bcr-donut-wrap">
                <ResponsiveContainer width="100%" height={175}>
                  <PieChart>
                    <Pie
                      data={cashCredit}
                      dataKey="amount"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={52}
                      outerRadius={72}
                      paddingAngle={cashCredit.length > 1 ? 2 : 0}
                      stroke="none"
                    >
                      {cashCredit.map((entry, i) => (
                        <Cell key={entry.name || i} fill={SPLIT_COLORS[i % SPLIT_COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(v) => formatCurrency(v)} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="bcr-donut-center">
                  <span className="bcr-donut-center-label">Total</span>
                  <span className="bcr-donut-center-val">{formatCurrency(splitTotal)}</span>
                </div>
              </div>
              <ul className="bcr-method-list">
                {cashCredit.map((item, i) => {
                  const amt = Number(item.amount) || 0;
                  const pct = splitTotal > 0 ? Math.round((amt / splitTotal) * 100) : 0;
                  return (
                    <li key={item.name || i} className="bcr-method-row">
                      <span
                        className="bcr-method-swatch"
                        style={{ backgroundColor: SPLIT_COLORS[i % SPLIT_COLORS.length] }}
                      />
                      <span className="bcr-method-name">{item.name}</span>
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

      {/* Sales agents */}
      <section className="bcr-card" aria-label="Sales agents">
        <div className="bcr-card-head">
          <h3 className="bcr-card-title">
            Sales agents
            <InfoTip
              label="About sales agents table"
              text="Confirmed revenue and invoice count per sales agent in the selected range. Bar width is scaled to the top agent."
            />
          </h3>
        </div>
        {!sortedAgents.length ? (
          <EmptyState title="No sales agents" description="No active sales agents for this branch." />
        ) : (
          <>
            <div className="bcr-table-scroll" role="region" aria-label="Sales agents table" tabIndex={0}>
              <table className="bcr-agents-table">
                <thead>
                  <tr>
                    <th>Agent</th>
                    <th>Confirmed revenue</th>
                    <th>Invoices</th>
                    <th>Last invoice</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {pageAgents.paginatedData.map((a) => {
                    const rev = Number(a.revenue) || 0;
                    const share = totalActual > 0 ? formatPct(rev, totalActual, 1) : 0;
                    const barWidth = maxAgentRev > 0 ? (rev / maxAgentRev) * 100 : 0;
                    return (
                      <tr key={a.id}>
                        <td><strong>{a.name}</strong></td>
                        <td>
                          <div className="bcr-agent-rev-cell">
                            <span className="bcr-agent-rev-amt">{formatCurrency(rev)}</span>
                            <div className="bcr-collector-track">
                              <div className="bcr-collector-fill" style={{ width: `${barWidth}%` }} />
                            </div>
                            <span className="bcr-agent-rev-share">{share}% of sales</span>
                          </div>
                        </td>
                        <td style={{ fontVariantNumeric: 'tabular-nums' }}>{a.invoiceCount || 0}</td>
                        <td style={{ color: a.lastInvoiceDate ? 'inherit' : 'var(--text-secondary, #64748b)' }}>
                          {a.lastInvoiceDate ? formatDisplayDate(a.lastInvoiceDate) : 'No invoices'}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="bcr-link-btn"
                            onClick={() => onOpenScorecard && onOpenScorecard('sales', a.id)}
                          >
                            Scorecard →
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination {...pageAgents} />
            <p className="bcr-agents-foot">
              {sortedAgents.length} {sortedAgents.length === 1 ? 'agent' : 'agents'}
            </p>
          </>
        )}
      </section>
    </div>
  );
}
