/**
 * Small presentational pieces shared by the Reports & Analytics views
 * (Branch report page and the OM "All branches" views). Moved out of BranchReportsPage unchanged.
 */

import { formatCurrency } from '../../utils/formatters.js';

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

export function TrendText({ trend }) {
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

export function ChartEmpty() {
  return <p className="muted" style={{ margin: '24px 0', textAlign: 'center' }}>No data recorded for the selected period.</p>;
}

export function ReportCard({ children, className = '', title, headerRight, style }) {
  return (
    <section className={`bm-reports-card ${className}`.trim()} style={style}>
      {(title || headerRight) ? (
        <div className="flex justify-between gap-2 items-start" style={{ marginBottom: title ? 12 : 0 }}>
          {title ? <h4 className="bm-reports-card__title" style={{ fontSize: '0.95rem' }}>{title}</h4> : <span />}
          {headerRight || null}
        </div>
      ) : null}
      {children}
    </section>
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

export function SortTh({ label, active, dir, onClick, align = 'left' }) {
  return (
    <th style={{ textAlign: align }}>
      <button
        type="button"
        className="button ghost"
        onClick={onClick}
        style={{ padding: 0, height: 'auto', fontWeight: 600 }}
      >
        {label}
        {active ? (dir === 'asc' ? ' ↑' : ' ↓') : ''}
      </button>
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
