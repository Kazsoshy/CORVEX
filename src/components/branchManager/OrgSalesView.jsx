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
  buildSalesNarrative,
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
  usualFootnote,
} from './ReportsShared.jsx';
import './OrgSalesView.css';

const NO_DATA = 'No data';
const NAVY = '#153450';
const AMBER = '#f59e0b';
const SLATE = '#6C8AA6';
const UNASSIGNED = '#cbd5e1';
const BRANCH_COLORS = [NAVY, AMBER, SLATE, '#94a3b8', '#0f766e', '#b45309'];
/** A single period above this share of the total is called out as dominating the range. */
const DOMINANT_SHARE = 0.35;

const GETTERS = {
  name: (r) => r.branchName,
  revenue: (r) => r.revenue,
  invoices: (r) => r.invoices,
  avg: (r) => r.avgInvoice,
  growth: (r) => r.trend?.pct ?? null,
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

/** Small callout with a lead-in line, using the shared analysis-box colors. */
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
    <div
      className="osv-stack"
      role="img"
      aria-label={label}
    >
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
 * Operating Manager, "All branches" Sales: Confirmed sales only, one row per branch, rows add up to the org total.
 * Per-branch numbers use the same definition and branch key as the Branch Manager's Sales report.
 */
export function OrgSalesView({ data, onViewBranch, onViewInvoices }) {
  const [sortKey, setSortKey] = useState('revenue');
  const [sortDir, setSortDir] = useState('desc');
  const byBranchRows = data?.byBranch?.rows;
  const rows = useMemo(() => byBranchRows || [], [byBranchRows]);
  const totals = data?.byBranch?.totals || {};
  const goal = data?.byBranch?.goal;
  const summary = data?.summary || {};
  const series = data?.series || data?.daily || [];
  const weekly = data?.chartGroupBy === 'week';
  const unit = weekly ? 'week' : 'day';
  const xKey = weekly ? 'weekStart' : 'day';
  const seriesAllZero = series.length > 0 && series.every((r) => !r.amount);

  const salesTotal = Number(totals.revenue || summary.totalActual) || 0;
  const invoiceCount = Number(totals.invoices || summary.totalInvoices) || 0;
  const avgInvoice = totals.avgInvoice ?? summary.avgInvoice;

  const toggleSort = (key) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(key); setSortDir(key === 'name' ? 'asc' : 'desc'); }
  };

  const sortedRows = useMemo(() => {
    const named = rows.filter((r) => !r.isUnassigned);
    return [...sortRows(named, sortKey, sortDir, GETTERS), ...rows.filter((r) => r.isUnassigned)];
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

  const leaderRevenue = rows
    .filter((r) => !r.isUnassigned)
    .reduce((m, r) => Math.max(m, Number(r.revenue) || 0), 0);

  const dist = seriesDistribution(series, { unitKey: xKey });
  const peak = peakConcentration(series);
  const stretch = endingStretch(series);
  const concentration = branchConcentration(rows);
  const outlook = monthEndRunRate({ avgDaily: summary.avgDaily, dateFrom: data?.dateFrom, dateTo: data?.dateTo });
  const peakRow = peak ? series.find((r) => Number(r.amount) === peak.peak) : null;

  const peakAmount = Number(summary.peakDayAmount) || null;
  const lowAmount = Number(summary.lowestDayAmount) || null;
  const hasSpread = Boolean(summary.peakDay && summary.lowestDay && summary.lowestDay !== summary.peakDay);

  const goalApplicable = Boolean(goal && goal.applicable);
  const goalHasAmount = goalApplicable && goal.amount != null;
  const goalPct = goalHasAmount
    ? Number(goal.progressPct ?? ((Number(goal.actual) || 0) / Number(goal.amount)) * 100)
    : null;

  const reportTotal = Number(summary.totalActual) || 0;
  const reportInvoices = Number(summary.totalInvoices) || 0;
  const mismatch = Math.abs(Number(totals.revenue || 0) - reportTotal) > 0.005
    || (Number(totals.invoices) || 0) !== reportInvoices;

  const narrative = buildSalesNarrative({
    summary: {
      ...summary,
      totalActual: salesTotal,
      totalInvoices: invoiceCount,
      avgInvoice,
    },
    series,
    byBranchRows: rows.map((r) => ({ ...r, confirmedSales: r.revenue })),
    isOrg: true,
  });

  const zeroCount = dist.zeroPeriods.length;
  const periodWord = plural(dist.periods, unit, `${unit}s`);

  return (
    <div className="osv-root">
      <ReportCard>
        {mismatch ? (
          <div className="osv-banner analysis-box analysis-box-amber" role="status">
            <p>
              Branch rows add up to {formatCurrency(salesTotal)} and {invoiceCount} {plural(invoiceCount, 'invoice', 'invoices')},
              but the report total is {formatCurrency(reportTotal)} and {reportInvoices} {plural(reportInvoices, 'invoice', 'invoices')}.
              Check the branch rows before you use these figures.
            </p>
          </div>
        ) : null}

        <div className="osv-kpis">
          <div className="osv-kpi">
            <span className="osv-kpi__label">Confirmed sales</span>
            <strong className="osv-kpi__value">{formatCurrency(salesTotal)}</strong>
            {goalHasAmount ? (
              <>
                <div
                  className="osv-bar"
                  role="progressbar"
                  aria-label="Branch sales goals reached"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(Math.min(100, Math.max(0, goalPct)))}
                >
                  <div className="osv-bar__fill" style={{ width: `${Math.min(100, Math.max(0, goalPct))}%` }} />
                </div>
                <span className="osv-kpi__sub">{pctText(goalPct)} of {formatCurrency(goal.amount)} goal</span>
              </>
            ) : null}
            <span className="osv-kpi__sub">{`${invoiceCount} ${plural(invoiceCount, 'invoice', 'invoices')}`}</span>
            <span className="osv-kpi__sub">
              <span>Avg invoice</span>{' '}
              <strong className="osv-kpi__inline">{avgInvoice != null ? formatCurrency(avgInvoice) : NO_DATA}</strong>
            </span>
          </div>

          <div className="osv-kpi">
            <span className="osv-kpi__label">
              Avg daily
              <InfoTip
                label="About average daily sales"
                text="Total confirmed sales divided by all calendar days in the selected range, including ₱0 days."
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
                text={`Confirmed sales divided by the ${unit}s with at least one confirmed invoice. ${unit === 'day' ? 'Days' : 'Weeks'} with no sales are left out.`}
              />
            </span>
            <strong className="osv-kpi__value">{dist.meanActive != null ? formatCurrency(dist.meanActive) : NO_DATA}</strong>
            <span className="osv-kpi__sub">
              {dist.activePeriods === dist.periods && dist.periods > 0
                ? `Every ${unit} had sales`
                : `Only ${dist.activePeriods} of ${dist.periods} ${periodWord} had sales`}
            </span>
          </div>

          <div className="osv-kpi">
            <span className="osv-kpi__label">
              Peak vs low day
              <InfoTip
                placement="end"
                label="About peak vs low day"
                text="Highest and lowest active sales days in the selected range (days with at least one confirmed invoice)."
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

        <OrgGoalLine goal={goal} noun="sales" />
        <DescriptiveCallout text={narrative} />
      </ReportCard>

      <div className="osv-callouts">
        {!goal ? null : !goal.applicable ? (
          <OsvCallout title="Sales goal" text={goal.note || 'Targets apply to week and month views.'} />
        ) : goal.amount == null ? (
          <OsvCallout
            title="No sales goal set"
            text="No branch sales goal is set for any branch in this period. Goals are set by each Branch Manager."
            tone="amber"
          />
        ) : (
          <OsvCallout
            title={goalPct >= 100 ? 'Ahead of target' : 'Behind target'}
            text={`Branches with a goal sold ${formatCurrency(goal.actual)} against a combined goal of ${formatCurrency(goal.amount)}${goalPct != null ? `, ${pctText(goalPct)}` : ''}. ${goal.branchesWithGoal} of ${goal.branchesTotal} branches have a goal, so the others are not counted.`}
            tone={goalPct >= 100 ? 'blue' : 'amber'}
          />
        )}
        {outlook ? (
          <OsvCallout
            title="Month-end outlook"
            text={`If the current daily average of ${formatCurrency(summary.avgDaily)} holds, ${outlook.monthName} would close near ${formatCurrency(outlook.projected)}. This is a simple run-rate, not a forecast.`}
          />
        ) : null}
      </div>

      <div className="osv-row">
        <ReportCard
          title={weekly ? 'Confirmed sales per week' : 'Confirmed sales per day'}
          headerRight={onViewInvoices ? (
            <button type="button" className="button ghost" style={{ textDecoration: 'underline' }} onClick={onViewInvoices}>
              View invoices
            </button>
          ) : null}
        >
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
                      formatter={(v) => [formatCurrency(v), 'Confirmed sales']}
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
                    <Bar dataKey="amount" name="Confirmed sales" maxBarSize={44} radius={[4, 4, 0, 0]}>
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
                Amber marks the peak {unit}. A dash marks a {unit} with no confirmed sales.
                {' '}Average daily is the dashed line.
              </p>
              <div className="osv-callout-stack">
                {peak && dist.activePeriods >= 2 ? (
                  peak.share >= DOMINANT_SHARE && peakRow ? (
                    <OsvCallout
                      title={`One ${unit} carries the period`}
                      text={`${shortDay(peakRow[xKey])} alone brought in ${pctText(peak.share * 100)} of confirmed sales. Without it, the average ${unit} falls from ${formatCurrency(peak.averageAll)} to ${formatCurrency(peak.averageWithoutPeak)}.`}
                    />
                  ) : (
                    <OsvCallout
                      title="Sales spread across periods"
                      text={`${dist.activePeriods} active ${plural(dist.activePeriods, unit, `${unit}s`)}, and the largest held ${pctText(peak.share * 100)} of the total. An even split would give each active ${unit} ${pctText(100 / dist.activePeriods)}.`}
                    />
                  )
                ) : null}
                {stretch ? (
                  <OsvCallout
                    title={`Last ${stretch.k} ${plural(stretch.k, unit, `${unit}s`)}`}
                    text={`They produced ${pctText(stretch.share * 100)} of confirmed sales (${formatCurrency(stretch.tail)}). An even spread would give them ${pctText(stretch.evenShare * 100)}.`}
                    tone={stretch.share <= stretch.evenShare * 0.75 ? 'amber' : 'blue'}
                  />
                ) : null}
              </div>
            </>
          )}
        </ReportCard>

        <ReportCard title={weekly ? 'Weekly distribution' : 'Daily distribution'}>
          <dl className="osv-dl">
            <dt>Total confirmed sales</dt>
            <dd>{formatCurrency(dist.total)}</dd>
            <dt>Active {unit}s</dt>
            <dd>{dist.activePeriods} of {dist.periods}</dd>
            <dt>Median active {unit}</dt>
            <dd>{dist.median != null ? formatCurrency(dist.median) : NO_DATA}</dd>
            <dt>
              Mean active {unit}
            </dt>
            <dd>{dist.meanActive != null ? formatCurrency(dist.meanActive) : NO_DATA}</dd>
            <dt>
              Standard deviation (all {unit}s)
              <InfoTip
                label="About standard deviation"
                text={`How far a typical ${unit} sits from the average, counting ${unit}s with no sales as zero.`}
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
              ? `${zeroCount} of ${dist.periods} ${plural(dist.periods, unit, `${unit}s`)} had no confirmed sales: ${listDays(dist.zeroPeriods)}.`
              : `Every ${unit} in this range had confirmed sales.`}
            empty={zeroCount * 2 >= dist.periods && dist.periods > 0}
          />
        </ReportCard>
      </div>

      <ReportCard title="Branch performance">
        {rows.length ? (
          <ShareBar
            label={`Share of confirmed sales by branch: ${sortedRows
              .filter((r) => r.hasData)
              .map((r) => `${r.branchName} ${pctText(salesTotal > 0 ? ((Number(r.revenue) || 0) / salesTotal) * 100 : 0)}`)
              .join(', ')}`}
            segments={sortedRows.map((r) => ({
              key: r.isUnassigned ? 'unassigned' : String(r.branchId),
              name: r.branchName,
              value: Number(r.revenue) || 0,
              color: r.isUnassigned ? UNASSIGNED : colorByBranch.get(String(r.branchId)) || SLATE,
            }))}
          />
        ) : null}
        <div className="corvex-table-wrapper osv-table-wrap">
          <table className="corvex-table">
            <thead>
              <tr>
                <SortTh label="Branch" active={sortKey === 'name'} dir={sortDir} onClick={() => toggleSort('name')} />
                <SortTh label="Confirmed sales" align="right" active={sortKey === 'revenue'} dir={sortDir} onClick={() => toggleSort('revenue')} />
                <SortTh label="Invoices" align="right" active={sortKey === 'invoices'} dir={sortDir} onClick={() => toggleSort('invoices')} />
                <SortTh label="Avg invoice" align="right" active={sortKey === 'avg'} dir={sortDir} onClick={() => toggleSort('avg')} />
                <SortTh
                  label="Growth"
                  align="right"
                  active={sortKey === 'growth'}
                  dir={sortDir}
                  onClick={() => toggleSort('growth')}
                  info={<InfoTip placement="end" label="About growth" text="Compares each branch with its own previous period of equal length." />}
                />
                <th style={{ textAlign: 'right' }}>
                  Share
                  <InfoTip placement="end" label="About branch share" text="Each branch's percentage of total confirmed sales." />
                </th>
                <th>
                  Relative to leader
                  <InfoTip placement="end" label="About relative to leader" text="Compares each branch's confirmed sales against the top-selling branch." />
                </th>
              </tr>
            </thead>
            <tbody>
              {sortedRows.map((r) => {
                const rev = Number(r.revenue) || 0;
                const share = salesTotal > 0 && r.hasData ? (rev / salesTotal) * 100 : null;
                const relative = leaderRevenue > 0 && r.hasData && !r.isUnassigned ? (rev / leaderRevenue) * 100 : null;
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
                          {formatCurrency(r.revenue)}
                          <UsualNote usual={r.usual} format={formatCurrency} />
                        </td>
                        <td style={{ textAlign: 'right' }}>{r.invoices}</td>
                        <td style={{ textAlign: 'right' }}>{formatCurrency(r.avgInvoice)}</td>
                        <GrowthCell trend={r.trend} />
                        <td style={{ textAlign: 'right' }}>{share != null ? pctText(share) : '—'}</td>
                        <td><RelativeBar pct={relative} /></td>
                      </>
                    ) : (
                      <>
                        <td colSpan={4} className="muted" style={{ textAlign: 'right' }}>{NO_DATA}</td>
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
                <td style={{ textAlign: 'right' }}><strong>{formatCurrency(salesTotal)}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{invoiceCount}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{avgInvoice != null ? formatCurrency(avgInvoice) : NO_DATA}</strong></td>
                <GrowthCell trend={summary.trend} total />
                <td style={{ textAlign: 'right' }}><strong>{salesTotal > 0 ? '100.0%' : NO_DATA}</strong></td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="muted osv-footnote">
          Branch rows add up to the total. Share is of the total confirmed sales. Relative to leader compares each branch with
          the top branch. The sales agent table is available after you pick a branch. Growth compares each branch with its own
          previous period.
        </p>
        {usualFootnote(rows) ? (
          <p className="muted osv-footnote">{usualFootnote(rows)}</p>
        ) : null}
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
                    text="Sum of each branch's squared share of sales. It is 1 when one branch makes every sale and falls toward 1 divided by the number of branches when sales are even."
                  />
                </dt>
                <dd>{concentration.hhi.toFixed(2)}</dd>
                <dt>Even-split index</dt>
                <dd>{concentration.evenHhi.toFixed(2)}</dd>
              </dl>
              <DescriptiveCallout
                text={concentration.count === 1
                  ? `All confirmed sales came from one branch, ${concentration.top.branchName}.`
                  : `${concentration.top.branchName} leads with ${pctText(concentration.topShare * 100)} of confirmed sales, ${formatCurrency(concentration.gap)} ahead of ${concentration.second.branchName}. Concentration index ${concentration.hhi.toFixed(2)} (${concentration.evenHhi.toFixed(2)} would be perfectly even for ${concentration.count} branches).`}
              />
            </>
          ) : (
            <p className="muted osv-footnote">No branch sales in this period.</p>
          )}
        </ReportCard>

        <ReportCard title="Cash vs Credit">
          <CashCreditBlock data={data?.cashVsCredit || []} />
        </ReportCard>
      </div>
    </div>
  );
}

function CashCreditBlock({ data }) {
  const rows = data.filter((r) => (Number(r.amount) || 0) > 0);
  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  if (!rows.length || total <= 0) {
    return <ChartEmpty />;
  }
  const percents = legendPercents(rows.map((r) => r.amount));
  const colors = [NAVY, SLATE];
  const text = rows.length === 1
    ? `All confirmed sales in this range were ${rows[0].name}.`
    : rows.map((r, i) => `${r.name} is ${percents[i]}% of confirmed sales (${formatCurrency(r.amount)})`).join('. ')
      + '. Credit sales are collected in installments after the sale.';
  return (
    <>
      <ShareBar
        label={`Share of confirmed sales by payment type: ${rows.map((r, i) => `${r.name} ${percents[i]}%`).join(', ')}`}
        segments={rows.map((r, i) => ({ key: r.name, name: r.name, value: Number(r.amount) || 0, color: colors[i % colors.length] }))}
      />
      <table className="corvex-table osv-mix">
        <thead>
          <tr className="osv-mix__head">
            <th>Type</th>
            <th style={{ textAlign: 'right' }}>Confirmed sales</th>
            <th style={{ textAlign: 'right' }}>Share</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.name} className="osv-mix__row">
              <td>
                <span className="osv-swatch" style={{ background: colors[i % colors.length] }} aria-hidden="true" />
                {r.name}
              </td>
              <td style={{ textAlign: 'right' }}>{formatCurrency(r.amount)}</td>
              <td style={{ textAlign: 'right' }}>{percents[i]}%</td>
            </tr>
          ))}
        </tbody>
      </table>
      <DescriptiveCallout text={text} />
    </>
  );
}
