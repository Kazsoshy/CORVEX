import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import {
  branchConcentration,
  buildCollectionsNarrative,
  endingStretch,
  monthEndRunRate,
  peakConcentration,
  seriesDistribution,
} from '../../utils/descriptiveReportStats.js';
import { InfoTip } from '../shared/InfoTip.jsx';
import {
  ChartEmpty,
  DescriptiveCallout,
  GrowthCell,
  OrgGoalLine,
  ReportCard,
  SortTh,
  TrendText,
  UsualNote,
  formatAxisShort,
  legendPercents,
  sortRows,
} from './ReportsShared.jsx';
import './OrgSalesView.css';

const NO_DATA = 'No data';
const NAVY = '#153450';
const AMBER = '#f59e0b';
const SLATE = '#6C8AA6';
const UNASSIGNED = '#cbd5e1';
const BRANCH_COLORS = [NAVY, AMBER, SLATE, '#94a3b8', '#0f766e', '#b45309'];
const DOMINANT_SHARE = 0.35;

const GETTERS = {
  name: (r) => r.branchName,
  collected: (r) => r.collected,
  expected: (r) => r.expected,
  received: (r) => r.cashReceivedPct,
  accounts: (r) => r.activeAccounts,
  growth: (r) => r.trend?.pct ?? null,
  stops: (r) => r.stopsClosedPct,
};

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function shortDay(iso) {
  const m = String(iso || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso || '—';
  return `${MONTHS_SHORT[Number(m[2]) - 1]} ${Number(m[3])}`;
}

function plural(n, one, many) {
  return Number(n) === 1 ? one : many;
}

function pctText(value, digits = 1) {
  return `${Number(value).toFixed(digits)}%`;
}

function joinList(items) {
  if (items.length <= 1) return items.join('');
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

function listDays(isos) {
  const shown = isos.slice(0, 5).map(shortDay);
  const more = isos.length - shown.length;
  return more > 0 ? `${joinList(shown)}, and ${more} more` : joinList(shown);
}

function OsvCallout({ title, text, tone = 'blue' }) {
  return (
    <div className={`osv-callout analysis-box analysis-box-${tone}`} role="note">
      <strong>{title}</strong>
      <p>{text}</p>
    </div>
  );
}

function ShareBar({ segments, label }) {
  const total = segments.reduce((s, seg) => s + seg.value, 0);
  if (total <= 0) return null;
  return (
    <div className="osv-stack" role="img" aria-label={label}>
      {segments.filter((seg) => seg.value > 0).map((seg) => (
        <div
          key={seg.key}
          className="osv-stack__seg"
          title={`${seg.name}: ${pctText((seg.value / total) * 100)}`}
          style={{ width: `${(seg.value / total) * 100}%`, background: seg.color }}
        />
      ))}
    </div>
  );
}

function RelativeBar({ pct }) {
  if (pct == null) return <span className="muted">—</span>;
  return (
    <div className="osv-relbar">
      <div className="osv-relbar__track">
        <div className="osv-relbar__fill" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
      </div>
      <span className="osv-relbar__value">{Math.round(pct)}%</span>
    </div>
  );
}

/**
 * Operating Manager, "All branches": one row per branch, rows add up to the org total.
 * Per-branch numbers use the same definitions as the Branch Manager's own Collections report.
 */
export function OrgCollectionsView({ data, onViewBranch }) {
  const [sortKey, setSortKey] = useState('collected');
  const [sortDir, setSortDir] = useState('desc');
  const byBranch = data?.byBranch;
  const byBranchRows = byBranch?.rows;
  const rows = useMemo(() => byBranchRows || [], [byBranchRows]);
  const totals = byBranch?.totals || {};
  const goal = byBranch?.goal;
  const summary = data?.summary || {};
  const series = data?.series || data?.daily || [];
  const weekly = data?.chartGroupBy === 'week';
  const unit = weekly ? 'week' : 'day';
  const xKey = weekly ? 'weekStart' : 'day';
  const seriesAllZero = series.length > 0 && series.every((r) => !r.amount);

  const toggleSort = (key) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(key); setSortDir(key === 'name' ? 'asc' : 'desc'); }
  };

  const sortedRows = useMemo(() => {
    const named = rows.filter((r) => !r.isUnassigned);
    const unassigned = rows.filter((r) => r.isUnassigned);
    return [...sortRows(named, sortKey, sortDir, GETTERS), ...unassigned];
  }, [rows, sortKey, sortDir]);

  const colorByBranch = useMemo(() => {
    const map = new Map();
    let i = 0;
    for (const r of rows) {
      if (r.isUnassigned) continue;
      map.set(String(r.branchId), BRANCH_COLORS[i % BRANCH_COLORS.length]);
      i += 1;
    }
    return map;
  }, [rows]);

  const leaderCollected = rows
    .filter((r) => !r.isUnassigned)
    .reduce((m, r) => Math.max(m, Number(r.collected) || 0), 0);

  const expected = Number(totals.expected) || 0;
  const collected = Number(totals.collected) || 0;
  const expectedPct = expected > 0
    ? Number(summary.cashReceivedPct ?? (collected / expected) * 100)
    : null;

  const paymentCount = Number(summary.paymentCount) || Number(totals.paymentCount) || 0;
  const missingPaymentCount = collected > 0 && paymentCount === 0;
  const avgPayment = summary.avgPayment != null
    ? summary.avgPayment
    : (paymentCount > 0 ? collected / paymentCount : 0);

  const stopsText = totals.stopsClosedPct == null
    ? NO_DATA
    : `${totals.stopsClosed} of ${totals.stopsAssigned} (${totals.stopsClosedPct}%)`;

  const dist = seriesDistribution(series, { unitKey: xKey });
  const peak = peakConcentration(series);
  const stretch = endingStretch(series);
  const concentration = branchConcentration(rows, { valueKey: 'collected' });
  const outlook = monthEndRunRate({ avgDaily: summary.avgDaily, dateFrom: data?.dateFrom, dateTo: data?.dateTo });
  const peakRow = peak ? series.find((r) => Number(r.amount) === peak.peak) : null;

  const peakAmount = Number(summary.peakDayAmount) || null;
  const lowAmount = Number(summary.lowestDayAmount) || null;
  const hasSpread = Boolean(summary.peakDay && summary.lowestDay && summary.lowestDay !== summary.peakDay);

  const kpiSub = expected > 0 ? (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '0 0.35rem', alignItems: 'baseline' }}>
      <span className="muted" style={{ fontSize: '0.8rem' }}>
        Collected {formatCurrency(collected)} of {formatCurrency(expected)} expected
        {' '}({summary.cashReceivedPct != null ? `${summary.cashReceivedPct}%` : NO_DATA}) · cash received
      </span>
      <InfoTip label="About collected vs expected">
        After a customer is transferred to another branch, cash already received stays with the
        branch that recorded it, while expected collection follows the customer&apos;s current branch.
      </InfoTip>
    </span>
  ) : (
    <span className="muted" style={{ fontSize: '0.8rem' }}>No expected collection in this period · cash received</span>
  );

  const narrative = buildCollectionsNarrative({
    summary: { ...summary, totalCollected: collected, avgPayment },
    series,
    byBranchRows: rows,
    isOrg: true,
  });

  const zeroCount = dist.zeroPeriods.length;
  const periodWord = plural(dist.periods, unit, `${unit}s`);

  return (
    <div className="osv-root">
      <ReportCard>
        {missingPaymentCount ? (
          <div className="osv-banner analysis-box analysis-box-amber" role="status">
            <p>
              <strong>Data check:</strong> {formatCurrency(collected)} was collected across {dist.activePeriods}{' '}
              {plural(dist.activePeriods, unit, `${unit}s`)}, but the payment count is 0. Average payment can&apos;t be
              calculated, so it is hidden below. Check that collections are linked to payment records.
            </p>
          </div>
        ) : null}

        <div className="osv-kpis">
          <div className="osv-kpi">
            <span className="osv-kpi__label">Collected vs expected</span>
            <strong className="osv-kpi__value">{formatCurrency(collected)}</strong>
            {expected > 0 ? (
              <div
                className="osv-bar"
                role="progressbar"
                aria-label="Collected vs expected"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(Math.min(100, Math.max(0, expectedPct || 0)))}
              >
                <div className="osv-bar__fill" style={{ width: `${Math.min(100, Math.max(0, expectedPct || 0))}%` }} />
              </div>
            ) : null}
            <div className="osv-kpi__sub">{kpiSub}</div>
            {!missingPaymentCount ? (
              <span className="osv-kpi__sub">
                Avg payment <strong className="osv-kpi__inline">{formatCurrency(avgPayment || 0)}</strong>
              </span>
            ) : null}
            <span className="osv-kpi__sub">
              Stops closed <strong className="osv-kpi__inline">{stopsText}</strong>
            </span>
          </div>

          <div className="osv-kpi">
            <span className="osv-kpi__label">
              Avg daily
              <InfoTip
                label="About average daily collections"
                text="Total collected divided by all calendar days in the selected range, including ₱0 days."
              />
            </span>
            <strong className="osv-kpi__value">{formatCurrency(summary.avgDaily || 0)}</strong>
            <span className="osv-kpi__sub"><TrendText trend={summary.trend} /></span>
          </div>

          <div className="osv-kpi">
            <span className="osv-kpi__label">
              Avg per active {unit}
              <InfoTip
                label={`About average per active ${unit}`}
                text={`Total collected divided by the ${unit}s with at least one collection. ${unit === 'day' ? 'Days' : 'Weeks'} with no collections are left out.`}
              />
            </span>
            <strong className="osv-kpi__value">{dist.meanActive != null ? formatCurrency(dist.meanActive) : NO_DATA}</strong>
            <span className="osv-kpi__sub">
              {dist.activePeriods === dist.periods && dist.periods > 0
                ? `Every ${unit} had collections`
                : `Only ${dist.activePeriods} of ${dist.periods} ${periodWord} had collections`}
            </span>
          </div>

          <div className="osv-kpi">
            <span className="osv-kpi__label">
              Peak vs low day
              <InfoTip
                placement="end"
                label="About peak vs low day"
                text="Highest and lowest active collection days in the selected range (days with at least one payment)."
              />
            </span>
            <strong className="osv-kpi__value">
              {peakAmount != null ? `${formatCurrency(peakAmount)} / ${formatCurrency(lowAmount || 0)}` : NO_DATA}
            </strong>
            <span className="osv-kpi__sub">
              {summary.peakDay
                ? `Peak ${shortDay(summary.peakDay)}${hasSpread ? ` · low ${shortDay(summary.lowestDay)}` : ''}`
                : 'No active days'}
            </span>
            {hasSpread && lowAmount ? (
              <span className="osv-kpi__sub">{(peakAmount / lowAmount).toFixed(1)}× gap</span>
            ) : null}
          </div>
        </div>

        <OrgGoalLine goal={goal} noun="cash" />
        <DescriptiveCallout text={narrative} />
      </ReportCard>

      <div className="osv-callouts">
        {expected > 0 ? (
          <OsvCallout
            title={collected >= expected ? 'Ahead of target' : 'Behind target'}
            text={collected >= expected
              ? `Collections are ${pctText(expectedPct)} of what was expected, ${formatCurrency(collected - expected)} ahead of plan.${goal?.applicable && goal?.amount == null ? ' No branch has a cash goal set, so this can\'t yet be judged per branch.' : ''}`
              : `Collections are ${pctText(expectedPct)} of what was expected, ${formatCurrency(expected - collected)} short of plan.${goal?.applicable && goal?.amount == null ? ' No branch has a cash goal set, so this can\'t yet be judged per branch.' : ''}`}
            tone={collected >= expected ? 'blue' : 'amber'}
          />
        ) : null}
        {outlook ? (
          <OsvCallout
            title="Month-end outlook"
            text={`If the current daily average of ${formatCurrency(summary.avgDaily)} holds, ${outlook.monthName} would close near ${formatCurrency(outlook.projected)}. This is a simple run-rate, not a forecast.`}
          />
        ) : null}
      </div>

      <div className="osv-row">
        <ReportCard title={weekly ? 'Collections per week' : 'Collections per day'}>
          {!series.length || seriesAllZero ? (
            <ChartEmpty />
          ) : (
            <>
              <div style={{ width: '100%', height: 260 }}>
                <ResponsiveContainer>
                  <BarChart data={series} margin={{ top: 22, left: 4, right: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(21, 52, 80, 0.12)" />
                    <XAxis dataKey={xKey} tick={{ fontSize: 11 }} tickLine={false} tickFormatter={shortDay} />
                    <YAxis
                      tick={{ fontSize: 11 }}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={formatAxisShort}
                      domain={[0, 'auto']}
                      allowDecimals={false}
                      width={56}
                    />
                    <Tooltip
                      formatter={(v) => [formatCurrency(v), 'Collected']}
                      labelFormatter={(l) => formatDisplayDate(l)}
                    />
                    {!weekly && Number(summary.avgDaily) > 0 ? (
                      <ReferenceLine
                        y={summary.avgDaily}
                        stroke="#64748b"
                        strokeDasharray="4 4"
                        label={{ value: `Avg ${formatAxisShort(summary.avgDaily)}`, position: 'insideTopLeft', fontSize: 11, fill: '#475569' }}
                      />
                    ) : null}
                    <Bar dataKey="amount" name="Collected" maxBarSize={44} radius={[4, 4, 0, 0]}>
                      {series.map((r, i) => (
                        <Cell
                          key={r[xKey] || i}
                          fill={peak && Number(r.amount) > 0 && Number(r.amount) === peak.peak ? AMBER : NAVY}
                        />
                      ))}
                      <LabelList
                        dataKey="amount"
                        position="top"
                        offset={6}
                        formatter={(v) => (Number(v) > 0 ? formatAxisShort(v) : '–')}
                        style={{ fontSize: 11, fill: '#334155' }}
                      />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <p className="muted osv-footnote">
                Amber marks the peak {unit}. A dash marks a {unit} with no collections.
                {' '}Average daily is the dashed line.
              </p>
              <div className="osv-callout-stack">
                {peak && dist.activePeriods >= 2 ? (
                  peak.share >= DOMINANT_SHARE && peakRow ? (
                    <OsvCallout
                      title={`One ${unit} carries the period`}
                      text={`${shortDay(peakRow[xKey])} alone brought in ${pctText(peak.share * 100)} of the total. Without it, the average ${unit} falls from ${formatCurrency(peak.averageAll)} to ${formatCurrency(peak.averageWithoutPeak)}.`}
                    />
                  ) : (
                    <OsvCallout
                      title="Collections spread across periods"
                      text={`${dist.activePeriods} active ${plural(dist.activePeriods, unit, `${unit}s`)}, and the largest held ${pctText(peak.share * 100)} of the total. An even split would give each active ${unit} ${pctText(100 / dist.activePeriods)}.`}
                    />
                  )
                ) : null}
                {stretch ? (
                  <OsvCallout
                    title={`Last ${stretch.k} ${plural(stretch.k, unit, `${unit}s`)}`}
                    text={`They produced ${pctText(stretch.share * 100)} of all collections (${formatCurrency(stretch.tail)}). An even spread would give them ${pctText(stretch.evenShare * 100)}.`}
                    tone={stretch.share <= stretch.evenShare * 0.75 ? 'amber' : 'blue'}
                  />
                ) : null}
              </div>
            </>
          )}
        </ReportCard>

        <ReportCard title={weekly ? 'Weekly distribution' : 'Daily distribution'}>
          <dl className="osv-dl">
            <dt>Total collected</dt>
            <dd>{formatCurrency(dist.total)}</dd>
            <dt>Active {unit}s</dt>
            <dd>{dist.activePeriods} of {dist.periods}</dd>
            <dt>Median active {unit}</dt>
            <dd>{dist.median != null ? formatCurrency(dist.median) : NO_DATA}</dd>
            <dt>Mean active {unit}</dt>
            <dd>{dist.meanActive != null ? formatCurrency(dist.meanActive) : NO_DATA}</dd>
            <dt>
              Standard deviation (all {unit}s)
              <InfoTip
                label="About standard deviation"
                text={`How far a typical ${unit} sits from the average, counting ${unit}s with no collections as zero.`}
              />
            </dt>
            <dd>{formatCurrency(dist.std)}</dd>
            <dt>
              Variability (CV)
              <InfoTip
                label="About variability"
                text="Standard deviation divided by the average over all periods. Below 0.5 is low, 0.5 to 1 is moderate, above 1 is high."
              />
            </dt>
            <dd>
              {dist.cv != null
                ? `${dist.cv.toFixed(2)} · ${dist.cv >= 1 ? 'high' : dist.cv >= 0.5 ? 'moderate' : 'low'}`
                : NO_DATA}
            </dd>
            <dt>Longest gap</dt>
            <dd>
              {dist.longestGap > 0
                ? `${dist.longestGap} ${plural(dist.longestGap, unit, `${unit}s`)}, ending ${shortDay(dist.longestGapEnd)}`
                : 'None'}
            </dd>
          </dl>
          <DescriptiveCallout
            text={zeroCount > 0
              ? `${zeroCount} of ${dist.periods} ${plural(dist.periods, unit, `${unit}s`)} recorded no collections: ${listDays(dist.zeroPeriods)}.`
              : `Every ${unit} in this range had collections.`}
            empty={zeroCount * 2 >= dist.periods && dist.periods > 0}
          />
        </ReportCard>
      </div>

      <ReportCard title="Branch performance">
        {rows.length ? (
          <ShareBar
            label={`Share of collections by branch: ${sortedRows
              .filter((r) => r.hasData && Number(r.collected) > 0)
              .map((r) => `${r.branchName} ${pctText(collected > 0 ? ((Number(r.collected) || 0) / collected) * 100 : 0)}`)
              .join(', ')}`}
            segments={sortedRows.map((r) => ({
              key: r.isUnassigned ? 'unassigned' : String(r.branchId),
              name: r.branchName,
              value: Number(r.collected) || 0,
              color: r.isUnassigned ? UNASSIGNED : colorByBranch.get(String(r.branchId)) || SLATE,
            }))}
          />
        ) : null}
        <div className="corvex-table-wrapper osv-table-wrap">
          <table className="corvex-table">
            <thead>
              <tr>
                <SortTh label="Branch" active={sortKey === 'name'} dir={sortDir} onClick={() => toggleSort('name')} />
                <SortTh label="Collected" align="right" active={sortKey === 'collected'} dir={sortDir} onClick={() => toggleSort('collected')} />
                <SortTh label="Expected" align="right" active={sortKey === 'expected'} dir={sortDir} onClick={() => toggleSort('expected')} />
                <SortTh label="Collected vs expected (%)" align="right" active={sortKey === 'received'} dir={sortDir} onClick={() => toggleSort('received')} />
                <SortTh
                  label="Active accounts"
                  align="right"
                  active={sortKey === 'accounts'}
                  dir={sortDir}
                  onClick={() => toggleSort('accounts')}
                  info={<InfoTip placement="end" label="About active accounts" text="Customers with an open installment balance at the end of the range." />}
                />
                <SortTh
                  label="Growth"
                  align="right"
                  active={sortKey === 'growth'}
                  dir={sortDir}
                  onClick={() => toggleSort('growth')}
                  info={<InfoTip placement="end" label="About growth" text="Compares each branch with its own previous period of equal length." />}
                />
                <SortTh
                  label="Stops closed"
                  align="right"
                  active={sortKey === 'stops'}
                  dir={sortDir}
                  onClick={() => toggleSort('stops')}
                  info={<InfoTip placement="end" label="About stops closed" text="Stops closed = (productive + worked, no cash) ÷ assigned collection stops of active collectors, leave excluded." />}
                />
                <th style={{ textAlign: 'right' }}>
                  Share
                  <InfoTip placement="end" label="About branch share" text="Each branch's percentage of total collected across all branches." />
                </th>
                <th>
                  Relative to leader
                  <InfoTip placement="end" label="About relative to leader" text="Compares each branch's collected total against the highest-collecting branch." />
                </th>
              </tr>
            </thead>
            <tbody>
              {sortedRows.map((r) => {
                const amt = Number(r.collected) || 0;
                const share = collected > 0 && r.hasData ? (amt / collected) * 100 : null;
                const relative = leaderCollected > 0 && r.hasData && !r.isUnassigned ? (amt / leaderCollected) * 100 : null;
                const swatch = r.isUnassigned ? UNASSIGNED : colorByBranch.get(String(r.branchId)) || SLATE;
                const canOpen = !r.isUnassigned && r.status === 'Active';
                const openBranch = () => { if (canOpen) onViewBranch?.(String(r.branchId)); };
                return (
                  <tr
                    key={r.isUnassigned ? 'unassigned' : r.branchId}
                    className={canOpen ? 'osv-row-link' : undefined}
                    tabIndex={canOpen ? 0 : undefined}
                    aria-label={canOpen ? `View branch ${r.branchName}` : undefined}
                    title={canOpen ? `Click to open ${r.branchName}` : (r.status && r.status !== 'Active' ? 'Deactivated branches cannot be selected' : undefined)}
                    onClick={canOpen ? openBranch : undefined}
                    onKeyDown={canOpen ? (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openBranch();
                      }
                    } : undefined}
                  >
                    <td>
                      <span className="osv-swatch" style={{ background: swatch }} aria-hidden="true" />
                      <strong>{r.branchName}</strong>
                      {r.status && r.status !== 'Active' ? <span className="muted"> (deactivated)</span> : null}
                    </td>
                    {r.hasData ? (
                      <>
                        <td style={{ textAlign: 'right' }}>
                          {formatCurrency(r.collected)}
                          <UsualNote usual={r.usual} format={formatCurrency} />
                        </td>
                        <td style={{ textAlign: 'right' }}>{r.expected > 0 ? formatCurrency(r.expected) : <span className="muted">{NO_DATA}</span>}</td>
                        <td style={{ textAlign: 'right' }}>{r.cashReceivedPct != null ? `${r.cashReceivedPct}%` : <span className="muted">{NO_DATA}</span>}</td>
                        <td style={{ textAlign: 'right' }}>{r.activeAccounts}</td>
                        <GrowthCell trend={r.trend} />
                        <td style={{ textAlign: 'right' }}>
                          {r.stopsClosedPct != null
                            ? <span title={`${r.stopsClosed} of ${r.stopsAssigned} assigned stops`}>{r.stopsClosedPct}%</span>
                            : <span className="muted">{NO_DATA}</span>}
                        </td>
                        <td style={{ textAlign: 'right' }}>{share != null ? pctText(share) : '—'}</td>
                        <td><RelativeBar pct={relative} /></td>
                      </>
                    ) : (
                      <>
                        <td colSpan={6} className="muted" style={{ textAlign: 'right' }}>{NO_DATA}</td>
                        <td className="muted" style={{ textAlign: 'right' }}>—</td>
                        <td className="muted">—</td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td><strong>Total</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{formatCurrency(collected)}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{expected > 0 ? formatCurrency(expected) : NO_DATA}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{summary.cashReceivedPct != null ? `${summary.cashReceivedPct}%` : NO_DATA}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{totals.activeAccounts || 0}</strong></td>
                <GrowthCell trend={summary.trend} total />
                <td style={{ textAlign: 'right' }}><strong>{totals.stopsClosedPct != null ? `${totals.stopsClosedPct}%` : NO_DATA}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{collected > 0 ? '100.0%' : NO_DATA}</strong></td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      </ReportCard>

      <div className="osv-row osv-row--even">
        <ReportCard title="Branch concentration">
          {concentration ? (
            <>
              <dl className="osv-dl">
                <dt>Top branch</dt>
                <dd>{concentration.top.branchName} · {pctText(concentration.topShare * 100)}</dd>
                <dt>Gap to second branch</dt>
                <dd>{concentration.gap != null ? formatCurrency(concentration.gap) : 'No second branch'}</dd>
                <dt>
                  Concentration index
                  <InfoTip
                    label="About the concentration index"
                    text="Sum of each branch's squared share of collections. It is 1 when one branch collects everything and falls toward 1 divided by the number of branches when collections are even."
                  />
                </dt>
                <dd>{concentration.hhi.toFixed(2)}</dd>
                <dt>Even-split index</dt>
                <dd>{concentration.evenHhi.toFixed(2)}</dd>
              </dl>
              <DescriptiveCallout
                text={concentration.count === 1
                  ? `All collections came from one branch, ${concentration.top.branchName}.`
                  : `${concentration.top.branchName} leads with ${pctText(concentration.topShare * 100)} of collections, ${formatCurrency(concentration.gap)} ahead of ${concentration.second.branchName}. Concentration index ${concentration.hhi.toFixed(2)} (${concentration.evenHhi.toFixed(2)} would be perfectly even for ${concentration.count} branches).`}
              />
            </>
          ) : (
            <p className="muted osv-footnote">No branch collections in this period.</p>
          )}
        </ReportCard>

        <ReportCard title="Payment method mix">
          <PaymentMethodBlock data={data?.byMethod || []} />
        </ReportCard>
      </div>
    </div>
  );
}

function PaymentMethodBlock({ data }) {
  const rows = data.filter((r) => (Number(r.amount) || 0) > 0);
  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  if (!rows.length || total <= 0) {
    return <ChartEmpty />;
  }
  const percents = legendPercents(rows.map((r) => r.amount));
  const colors = [NAVY, AMBER, SLATE, '#94a3b8'];
  const onlyCash = rows.length === 1 && String(rows[0].method || rows[0].name || '').toLowerCase() === 'cash';
  const text = onlyCash
    ? '100% of collections are cash. This raises handling and reconciliation risk, so it is worth offering a digital payment option.'
    : rows.length === 1
      ? `All collections in this range were recorded as ${rows[0].method || rows[0].name}.`
      : rows.map((r, i) => `${r.method || r.name} is ${percents[i]}% of collections (${formatCurrency(r.amount)})`).join('. ') + '.';
  return (
    <>
      <ShareBar
        label={`Share of collections by payment method: ${rows.map((r, i) => `${r.method || r.name} ${percents[i]}%`).join(', ')}`}
        segments={rows.map((r, i) => ({
          key: r.method || r.name || String(i),
          name: r.method || r.name || 'Other',
          value: Number(r.amount) || 0,
          color: colors[i % colors.length],
        }))}
      />
      <table className="corvex-table osv-mix">
        <thead>
          <tr className="osv-mix__head">
            <th>Method</th>
            <th style={{ textAlign: 'right' }}>Collected</th>
            <th style={{ textAlign: 'right' }}>Share</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const label = r.method || r.name || 'Other';
            return (
              <tr key={label} className="osv-mix__row">
                <td>
                  <span className="osv-swatch" style={{ background: colors[i % colors.length] }} aria-hidden="true" />
                  {label}
                </td>
                <td style={{ textAlign: 'right' }}>{formatCurrency(r.amount)}</td>
                <td style={{ textAlign: 'right' }}>{percents[i]}%</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <DescriptiveCallout text={text} empty={onlyCash} />
    </>
  );
}
