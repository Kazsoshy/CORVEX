/**
 * Small presentational pieces shared by the Reports & Analytics views
 * (Branch report page and the OM "All branches" views). Moved out of BranchReportsPage unchanged.
 */

import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { formatCurrency } from '../../utils/formatters.js';
import { EmptyState } from '../shared/EmptyState';

export const CHART_COLORS = ['#153450', '#0B2133', '#5F7385', '#f59e0b', '#94A3B8'];

/**
 * Sub-line of the Branch Manager Collections KPI: "cash received · 61.2% of ₱117,871.26 expected".
 * The hover text holds the expected-collection breakdown. Above 100% is possible when overdue is collected too.
 */
export function CollectionsExpectedSub({ data }) {
  const expected = data?.expectedCollection || {};
  const y = Number(expected.branchExpected) || 0;
  const tip = [
    `Current due: ${formatCurrency(expected.branchCurrentDue || 0)}`,
    `Overdue carried in: ${formatCurrency(expected.branchOverdueCarriedIn || 0)}`,
    expected.excludedNoScheduleAccounts
      ? `Expected unavailable for ${expected.excludedNoScheduleAccounts} accounts`
      : null,
    expected.footnote,
  ].filter(Boolean).join('\n');
  if (y <= 0) {
    return <span className="muted" style={{ fontSize: '0.8rem' }} title={tip || undefined}>cash received</span>;
  }
  const pct = data?.summary?.cashReceivedPct;
  return (
    <span className="muted" style={{ fontSize: '0.8rem' }} title={tip}>
      cash received
      {pct != null ? ` · ${pct}% of ${formatCurrency(y)} expected` : ` · ${formatCurrency(y)} expected`}
      {pct != null && pct > 100 ? ' (can exceed 100%)' : ''}
    </span>
  );
}

const GOOD = '#047857';
const BAD = '#b91c1c';

/** `invert`: a rise is bad news (overdue), so up is red and down is green. */
function trendColor(direction, invert) {
  if (direction === 'up') return invert ? BAD : GOOD;
  if (direction === 'down') return invert ? GOOD : BAD;
  return 'var(--text-secondary)';
}

export function TrendText({ trend, invert = false }) {
  if (!trend?.label) return null;
  if (trend.direction == null || trend.label === 'No prior data') {
    return <span className="muted" style={{ fontSize: '0.85rem' }}>No prior data</span>;
  }
  return <span style={{ fontSize: '0.85rem', color: trendColor(trend.direction, invert), fontWeight: 600 }}>{trend.label}</span>;
}

/**
 * Growth cell of every by-branch table (Collections, Sales, Delinquency): each branch against its OWN previous
 * period. The wording is identical in every row and in the Total row: "No prior data" when the previous period
 * is empty, never a percentage computed from nothing.
 */
export function GrowthCell({ trend, invert = false, total = false }) {
  const has = trend && trend.direction != null && trend.pct != null;
  let content;
  if (!has) {
    content = total ? 'No prior data' : <span className="muted">No prior data</span>;
  } else if (trend.direction === 'flat') {
    content = '0%';
  } else {
    content = `${trend.pct > 0 ? '+' : ''}${trend.pct}%`;
  }
  const style = { textAlign: 'right' };
  if (has && trend.direction !== 'flat') {
    style.color = trendColor(trend.direction, invert);
    style.fontWeight = 600;
  }
  return <td style={style}>{total ? <strong>{content}</strong> : content}</td>;
}

/**
 * "Usual ₱X" under a figure: the average of the last 3 completed weeks / months. Rendered only when all 3 had data
 * (same rule as Staff Performance); otherwise nothing, so a missing history is never shown as a number.
 */
export function UsualNote({ usual, format }) {
  if (!usual || !usual.enoughHistory || usual.value == null) return null;
  return (
    <div className="muted" style={{ fontSize: '0.75rem' }} title={`Average of the last 3 completed ${usual.kind}s`}>
      Usual {format(usual.value)}
    </div>
  );
}

/**
 * Read-only branch goal line of the OM "All branches" views. It is a SUM of the branches' own goals (each set by that
 * branch's manager), shown next to what those same branches produced. No edit control exists here.
 * @param {{ goal: object|undefined, noun: string }} props  noun: 'cash' | 'sales'
 */
export function OrgGoalLine({ goal, noun }) {
  if (!goal) return null;
  const style = { margin: '8px 0 0', fontSize: '0.85rem' };
  if (!goal.applicable) {
    return <p className="muted" style={style}>{goal.note || 'Targets apply to week and month views'}</p>;
  }
  if (goal.amount == null) {
    return (
      <p className="muted" style={style}>
        No branch {noun} goal is set for {goal.branchesTotal === 1 ? 'this branch' : 'any branch'} in this period.
        Goals are set by each Branch Manager.
      </p>
    );
  }
  const where = `${goal.branchesWithGoal} of ${goal.branchesTotal} branch${goal.branchesTotal === 1 ? '' : 'es'}`;
  return (
    <p className="muted" style={style}>
      Sum of branch {goal.label} {noun} goals: {formatCurrency(goal.amount)} ({where} have a goal)
      {' · '}
      {formatCurrency(goal.actual)} {noun === 'cash' ? 'collected' : 'sold'} by those branches
      {goal.progressPct != null ? ` · ${goal.progressPct}%` : ''}
      {goal.fallbackBranches > 0
        ? ` · ${goal.fallbackBranches} with only a monthly goal not counted`
        : ''}
      . Read-only; goals are set by each Branch Manager.
    </p>
  );
}

/** Footnote explaining "Usual"; shown only when at least one row carries it. */
export function usualFootnote(rows) {
  const kind = (rows || []).map((r) => r.usual?.kind).find(Boolean);
  if (!kind) return null;
  return `Usual is the average of the last 3 completed ${kind}s, shown only when all 3 had data.`;
}

export function ChartEmpty() {
  return <EmptyState compact icon="chart" title="No data recorded for the selected period." />;
}

/** Shaded “what happened?” narrative under KPI strips / charts. */
export function DescriptiveCallout({ text, empty = false }) {
  if (!text) return null;
  return (
    <div
      className={`analysis-box bm-reports-callout ${empty ? 'analysis-box-amber' : 'analysis-box-blue'}`}
      role="note"
    >
      <p style={{ margin: 0 }}>{text}</p>
    </div>
  );
}

export function ReportCard({ children, className = '', title, headerRight, style }) {
  return (
    <section className={`bm-reports-card ${className}`.trim()} style={style}>
      {(title || headerRight) ? (
        <div className={`bm-reports-card__head${title ? ' has-title' : ''}`}>
          {title ? <h4 className="bm-reports-card__title">{title}</h4> : <span />}
          {headerRight || null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/**
 * Loading placeholder for one report card. The card keeps its title so the page does not jump;
 * the body is a skeleton shaped like what will appear (`shape`: 'kpi' | 'chart' | 'table').
 */
export function ReportCardSkeleton({ title, shape = 'chart' }) {
  const label = `Loading ${title || 'summary'}…`;
  return (
    <ReportCard title={title}>
      <div role="status" aria-live="polite" aria-busy="true" className="bm-reports-skeleton">
        <span className="loading-skeleton-label">{label}</span>
        {shape === 'kpi' ? (
          <div className="bm-reports-skeleton__kpis" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <div key={i} className="bm-reports-skeleton__kpi">
                <div className="skeleton-block skeleton-line" style={{ width: '45%' }} />
                <div className="skeleton-block" style={{ width: '70%', height: 22 }} />
              </div>
            ))}
          </div>
        ) : shape === 'table' ? (
          <div aria-hidden="true" className="bm-reports-skeleton__rows">
            {[0, 1, 2, 3].map((i) => <div key={i} className="skeleton-block" style={{ height: 18 }} />)}
          </div>
        ) : (
          <div aria-hidden="true" className="skeleton-block" style={{ height: 200 }} />
        )}
      </div>
    </ReportCard>
  );
}

/** Inline error for one report card, with its own Retry. Announced to screen readers. */
export function ReportCardError({ title, message, onRetry }) {
  return (
    <ReportCard title={title}>
      <div role="alert" className="bm-reports-card-error">
        <p style={{ margin: 0 }}>{message || `${title || 'This card'} could not be loaded.`}</p>
        {onRetry ? (
          <button type="button" className="button secondary" onClick={onRetry}>Retry</button>
        ) : null}
      </div>
    </ReportCard>
  );
}

/**
 * What a tab shows while its data is loading or failed: the same card layout as the loaded tab, each card in
 * its own loading / error state. `layout` is a list of rows; a row is one card `{ title, shape }` or two cards
 * (the chart row).
 */
export function ReportTabPlaceholder({ state, layout, onRetry, what }) {
  const renderCard = (card, key) => (
    state === 'error'
      ? (
        <ReportCardError
          key={key}
          title={card.title}
          message={`${card.title || 'Summary'} could not be loaded${what ? ` (${what})` : ''}.`}
          onRetry={onRetry}
        />
      )
      : <ReportCardSkeleton key={key} title={card.title} shape={card.shape} />
  );
  return (
    <>
      {layout.map((row, i) => (Array.isArray(row)
        ? <div key={i} className="bm-reports-chart-row">{row.map((card, j) => renderCard(card, `${i}-${j}`))}</div>
        : renderCard(row, i)))}
    </>
  );
}

export function sortRows(rows, key, dir, getters) {
  const mult = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = getters[key](a);
    const bv = getters[key](b);
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    if (typeof av === 'string') return av.localeCompare(bv) * mult;
    return (av - bv) * mult || String(getters.name?.(a) || '').localeCompare(String(getters.name?.(b) || ''));
  });
}

export function SortTh({ label, active, dir, onClick, align = 'left', info = null }) {
  return (
    <th
      className={`bm-reports-sort-th${align === 'right' ? ' is-right' : ''}`}
      aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <span className="bm-reports-sort-th__inner">
        <button
          type="button"
          className="button ghost bm-reports-sort-th__button"
          onClick={onClick}
        >
          {label}
          {active ? (dir === 'asc' ? ' ↑' : ' ↓') : ''}
        </button>
        {info}
      </span>
    </th>
  );
}

/** Short peso axis labels: ₱80k, ₱1.2M. Zero renders as nothing so the axis stays quiet. */
export function formatAxisShort(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return '';
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}₱${Math.round((abs / 1_000_000) * 10) / 10}M`;
  if (abs >= 1_000) return `${sign}₱${Math.round((abs / 1_000) * 10) / 10}k`;
  return `${sign}₱${Math.round(abs)}`;
}

export function legendPercents(values) {
  const nums = (values || []).map((v) => Math.max(0, Number(v) || 0));
  const total = nums.reduce((s, n) => s + n, 0);
  if (total <= 0) return nums.map(() => 0);
  const raw = nums.map((n) => (n / total) * 100);
  const floored = raw.map((n) => Math.floor(n));
  let remain = 100 - floored.reduce((s, n) => s + n, 0);
  const order = raw
    .map((n, i) => ({ i, frac: n - floored[i] }))
    .sort((a, b) => b.frac - a.frac);
  const out = [...floored];
  for (let k = 0; k < order.length && remain > 0; k += 1) {
    out[order[k].i] += 1;
    remain -= 1;
  }
  return out;
}

export function DonutWithLegend({
  data,
  valueKey = 'amount',
  nameKey = 'name',
  valueFormatter = formatCurrency,
  centerLabel = 'Total',
  centerValue = null,
  legendNameLabel = 'Label',
  legendValueLabel = 'Value',
}) {
  const rows = (data || [])
    .map((r) => ({ name: r[nameKey], value: Number(r[valueKey]) || 0 }))
    .filter((r) => r.value > 0);
  if (!rows.length) return <ChartEmpty />;
  const total = rows.reduce((s, r) => s + r.value, 0);
  const percents = legendPercents(rows.map((r) => r.value));
  return (
    <div className="bm-donut-legend flex flex-wrap gap-4" style={{ alignItems: 'center' }}>
      <div className="bm-donut-legend__chart" style={{ position: 'relative', width: 160, height: 160, flex: '0 0 160px' }}>
        <ResponsiveContainer>
          <PieChart>
            <Pie data={rows} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={50} outerRadius={72} paddingAngle={rows.length > 1 ? 2 : 0}>
              {rows.map((r, i) => <Cell key={r.name} fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
            </Pie>
            <Tooltip formatter={(v) => valueFormatter(v)} />
          </PieChart>
        </ResponsiveContainer>
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
            textAlign: 'center',
          }}
        >
          <span className="muted" style={{ fontSize: '0.7rem' }}>{centerLabel}</span>
          <strong style={{ fontSize: '0.8rem', maxWidth: 88, lineHeight: 1.2 }}>
            {centerValue != null ? centerValue : valueFormatter(total)}
          </strong>
        </div>
      </div>
      <table style={{ flex: '1 1 200px', minWidth: 0, borderCollapse: 'collapse', fontSize: '0.85rem' }}>
        <thead>
          <tr className="muted" style={{ textAlign: 'left' }}>
            <th style={{ padding: '4px 8px', fontWeight: 600 }}>{legendNameLabel}</th>
            <th style={{ padding: '4px 8px', fontWeight: 600, textAlign: 'right' }}>{legendValueLabel}</th>
            <th style={{ padding: '4px 8px', fontWeight: 600, textAlign: 'right' }}>%</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.name} style={{ borderTop: '1px solid rgba(21, 52, 80, 0.08)' }}>
              <td style={{ padding: '6px 8px' }}>
                <span
                  aria-hidden="true"
                  style={{
                    display: 'inline-block',
                    width: 10,
                    height: 10,
                    borderRadius: 2,
                    marginRight: 8,
                    background: CHART_COLORS[i % CHART_COLORS.length],
                  }}
                />
                {r.name}
              </td>
              <td style={{ padding: '6px 8px', textAlign: 'right' }}>{valueFormatter(r.value)}</td>
              <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                {percents[i]}
                %
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
