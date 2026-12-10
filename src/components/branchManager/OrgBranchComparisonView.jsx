import { useMemo } from 'react';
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
import { formatCurrency } from '../../utils/formatters.js';
import { EmptyState } from '../shared/EmptyState';
import {
  ChartEmpty,
  DescriptiveCallout,
  ReportCard,
  formatAxisShort,
} from './ReportsShared.jsx';
import './OrgSalesView.css';

const NAVY = '#153450';
const LIGHT_BAR = '#cbd5e1';
const AMBER = '#f59e0b';
const RED = '#dc2626';

function pctText(value, digits = 1) {
  return `${Number(value).toFixed(digits)}%`;
}

function buildCollectedNarrative(collectedChart, totals) {
  if (!collectedChart.length) return 'No collection activity recorded across branches in this period.';
  const totalCollected = Number(totals?.collected) || collectedChart.reduce((s, r) => s + r.collected, 0);
  const totalExpected = Number(totals?.expected) || collectedChart.reduce((s, r) => s + r.expected, 0);
  const netPct = totals?.cashReceivedPct != null
    ? `${totals.cashReceivedPct}%`
    : (totalExpected > 0 ? pctText((totalCollected / totalExpected) * 100) : null);

  const byCollected = [...collectedChart].sort((a, b) => b.collected - a.collected);
  const top = byCollected[0];
  const low = byCollected[byCollected.length - 1];
  const parts = [
    totalExpected > 0
      ? `Network collected ${formatCurrency(totalCollected)} of ${formatCurrency(totalExpected)} expected (${netPct}).`
      : `Network collected ${formatCurrency(totalCollected)} across ${collectedChart.length} ${collectedChart.length === 1 ? 'branch' : 'branches'}.`,
  ];
  if (top && low && top.name !== low.name) {
    const gap = top.collected - low.collected;
    if (gap > 0.005) {
      parts.push(
        `${top.name} led at ${formatCurrency(top.collected)}, ${formatCurrency(gap)} ahead of ${low.name} (${formatCurrency(low.collected)}).`,
      );
    } else {
      parts.push(`All ${collectedChart.length} branches collected the same amount (${formatCurrency(top.collected)}).`);
    }
  }
  return parts.join(' ');
}

function buildParNarrative(parChart, totals) {
  if (!parChart.length) return 'No active installment portfolio across branches in this period.';
  const sorted = [...parChart].sort((a, b) => b.parPct - a.parPct);
  const high = sorted[0];
  const low = sorted[sorted.length - 1];
  const netPar = totals?.parPct != null ? Number(totals.parPct) : null;
  const aboveNet = netPar != null ? parChart.filter((r) => r.parPct > netPar).length : 0;

  const parts = [];
  if (netPar != null) {
    parts.push(`Network PAR is ${netPar}% (${aboveNet} of ${parChart.length} ${parChart.length === 1 ? 'branch sits' : 'branches sit'} above the network rate).`);
  }
  if (high && low && high.name !== low.name) {
    const spread = (high.parPct - low.parPct).toFixed(1);
    parts.push(`${high.name} is highest at ${high.parPct}% vs ${low.name} at ${low.parPct}% (${spread} percentage-point spread).`);
  } else if (high) {
    parts.push(`${high.name} has ${high.parPct}% portfolio at risk.`);
  }
  return parts.join(' ');
}

function buildStopsNarrative(stopsChart, totals) {
  if (!stopsChart.length) return 'No assigned collection stops recorded across branches in this period.';
  const sorted = [...stopsChart].sort((a, b) => b.stopsClosedPct - a.stopsClosedPct);
  const high = sorted[0];
  const low = sorted[sorted.length - 1];
  const netRate = totals?.stopsClosedPct != null ? Number(totals.stopsClosedPct) : null;

  const parts = [];
  if (netRate != null) {
    const counts = totals?.stopsAssigned > 0 ? ` (${totals.stopsClosed} of ${totals.stopsAssigned} stops)` : '';
    parts.push(`Network stops closed is ${netRate}%${counts}.`);
  }
  if (high && low && high.name !== low.name) {
    const spread = (high.stopsClosedPct - low.stopsClosedPct).toFixed(1);
    parts.push(`${high.name} led at ${high.stopsClosedPct}% while ${low.name} was lowest at ${low.stopsClosedPct}% (${spread} percentage-point gap).`);
  } else if (high) {
    parts.push(`${high.name} closed ${high.stopsClosedPct}% of assigned stops.`);
  }
  return parts.join(' ');
}

function buildSalesChartNarrative(salesChart, totals) {
  const active = salesChart.filter((r) => r.sales > 0);
  if (!active.length) return 'No confirmed sales recorded across branches in this period.';
  const totalSales = Number(totals?.confirmedSales) || active.reduce((s, r) => s + r.sales, 0);
  const sorted = [...active].sort((a, b) => b.sales - a.sales);
  const top = sorted[0];
  const low = sorted[sorted.length - 1];
  const avg = totalSales / active.length;

  const parts = [
    `Confirmed sales totaled ${formatCurrency(totalSales)} across ${active.length} ${active.length === 1 ? 'branch' : 'branches'} (avg ${formatCurrency(avg)} per branch).`,
  ];
  if (top && low && top.name !== low.name) {
    const gap = top.sales - low.sales;
    if (gap <= 0.005) {
      parts.push(`Branches are tied at ${formatCurrency(top.sales)} each.`);
    } else {
      const share = totalSales > 0 ? pctText((top.sales / totalSales) * 100) : null;
      parts.push(
        `${top.name} led at ${formatCurrency(top.sales)}${share ? ` (${share})` : ''}, ${formatCurrency(gap)} ahead of ${low.name} (${formatCurrency(low.sales)}).`,
      );
    }
  }
  return parts.join(' ');
}

/**
 * OM / Super Admin Branch Comparison: 4 side-by-side comparison charts with descriptive analytics
 * from the shared loaders. Branch table hidden per OM layout preference.
 */
export function OrgBranchComparisonView({ data, loading, error, onRetry }) {
  const dataRows = data?.rows;
  const rows = useMemo(() => dataRows || [], [dataRows]);
  const totals = data?.totals || {};
  const dataIssues = data?.issues;
  const issues = useMemo(() => dataIssues || [], [dataIssues]);

  const activeBranches = useMemo(
    () => rows.filter((r) => !r.isUnassigned && r.hasData),
    [rows],
  );

  const noDataBranches = useMemo(
    () => issues.filter((i) => i.kind === 'no_data').map((i) => i.branchName).filter(Boolean),
    [issues],
  );

  if (error) {
    return (
      <EmptyState
        title="Branch comparison unavailable"
        description="The comparison charts could not be loaded."
        actionLabel="Retry"
        onAction={onRetry}
      />
    );
  }

  if (loading && !data) {
    return <ReportCard title="Branch Comparison"><p className="muted">Loading branch comparison…</p></ReportCard>;
  }

  const collectedChart = activeBranches.map((r) => ({
    name: r.branchName,
    collected: Number(r.collected) || 0,
    expected: Number(r.expected) || 0,
  }));

  const parChart = activeBranches
    .filter((r) => Number(r.portfolio) > 0 && r.parPct != null)
    .map((r) => ({ name: r.branchName, parPct: Number(r.parPct) || 0 }));

  const stopsChart = activeBranches
    .filter((r) => Number(r.stopsAssigned) > 0 && r.stopsClosedPct != null)
    .map((r) => ({ name: r.branchName, stopsClosedPct: Number(r.stopsClosedPct) || 0 }));

  const salesChart = activeBranches.map((r) => ({
    name: r.branchName,
    sales: Number(r.confirmedSales) || 0,
  }));
  const topSales = salesChart.reduce((m, r) => Math.max(m, r.sales), 0);
  const topSalesCount = salesChart.filter((r) => r.sales > 0 && Math.abs(r.sales - topSales) <= 0.005).length;
  const hasUniqueSalesLeader = topSales > 0 && topSalesCount === 1;

  const collectedNarrative = buildCollectedNarrative(collectedChart, totals);
  const parNarrative = buildParNarrative(parChart, totals);
  const stopsNarrative = buildStopsNarrative(stopsChart, totals);
  const salesNarrative = buildSalesChartNarrative(salesChart, totals);

  return (
    <div className="osv-root">
      {noDataBranches.length > 0 ? (
        <div className="osv-banner analysis-box analysis-box-amber" role="status" style={{ marginBottom: 0 }}>
          <p>
            <strong>Branches with no data:</strong> {noDataBranches.join(', ')} had no portfolio or activity in this range.
          </p>
        </div>
      ) : null}

      <div className="osv-row osv-row--even">
        <ReportCard title="Collected vs expected">
          <p className="muted" style={{ margin: '0 0 12px', fontSize: '0.82rem' }}>
            Collected (dark) against expected (light), in pesos.
          </p>
          {!collectedChart.length ? (
            <ChartEmpty />
          ) : (
            <div style={{ width: '100%', height: 230 }}>
              <ResponsiveContainer>
                <BarChart data={collectedChart} margin={{ top: 18, left: 4, right: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(21, 52, 80, 0.12)" />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} tickLine={false} />
                  <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} tickFormatter={formatAxisShort} domain={[0, 'auto']} width={56} />
                  <Tooltip formatter={(v, name) => [formatCurrency(v), name]} />
                  <Bar dataKey="expected" name="Expected" fill={LIGHT_BAR} maxBarSize={32} radius={[4, 4, 0, 0]} />
                  <Bar dataKey="collected" name="Collected" fill={NAVY} maxBarSize={32} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <DescriptiveCallout text={collectedNarrative} empty={!collectedChart.length} />
        </ReportCard>

        <ReportCard title="Portfolio at risk (PAR)">
          <p className="muted" style={{ margin: '0 0 12px', fontSize: '0.82rem' }}>
            Overdue balance as a share of each branch&apos;s portfolio. Dashed line is the network PAR.
          </p>
          {!parChart.length ? (
            <ChartEmpty />
          ) : (
            <div style={{ width: '100%', height: 230 }}>
              <ResponsiveContainer>
                <BarChart data={parChart} margin={{ top: 20, left: 4, right: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(21, 52, 80, 0.12)" />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} tickLine={false} />
                  <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} tickFormatter={(v) => `${v}%`} domain={[0, 'auto']} width={44} />
                  <Tooltip formatter={(v) => [`${v}%`, 'PAR']} />
                  {totals.parPct != null ? (
                    <ReferenceLine
                      y={Number(totals.parPct)}
                      stroke="#64748b"
                      strokeDasharray="4 4"
                      label={{ value: `Network ${totals.parPct}%`, position: 'insideTopLeft', fontSize: 11, fill: '#475569' }}
                    />
                  ) : null}
                  <Bar dataKey="parPct" name="PAR %" fill={RED} maxBarSize={42} radius={[4, 4, 0, 0]}>
                    <LabelList dataKey="parPct" position="top" offset={6} formatter={(v) => `${v}%`} style={{ fontSize: 11, fill: '#334155' }} />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <DescriptiveCallout text={parNarrative} empty={!parChart.length} />
        </ReportCard>
      </div>

      <div className="osv-row osv-row--even">
        <ReportCard title="Stops closed">
          <p className="muted" style={{ margin: '0 0 12px', fontSize: '0.82rem' }}>
            Share of assigned stops completed. Dashed line is the network rate.
          </p>
          {!stopsChart.length ? (
            <ChartEmpty />
          ) : (
            <div style={{ width: '100%', height: 230 }}>
              <ResponsiveContainer>
                <BarChart data={stopsChart} margin={{ top: 20, left: 4, right: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(21, 52, 80, 0.12)" />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} tickLine={false} />
                  <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} tickFormatter={(v) => `${v}%`} domain={[0, 100]} width={44} />
                  <Tooltip formatter={(v) => [`${v}%`, 'Stops closed']} />
                  {totals.stopsClosedPct != null ? (
                    <ReferenceLine
                      y={Number(totals.stopsClosedPct)}
                      stroke="#64748b"
                      strokeDasharray="4 4"
                      label={{ value: `Network ${totals.stopsClosedPct}%`, position: 'insideTopLeft', fontSize: 11, fill: '#475569' }}
                    />
                  ) : null}
                  <Bar dataKey="stopsClosedPct" name="Stops closed" fill={NAVY} maxBarSize={42} radius={[4, 4, 0, 0]}>
                    <LabelList dataKey="stopsClosedPct" position="top" offset={6} formatter={(v) => `${v}%`} style={{ fontSize: 11, fill: '#334155' }} />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <DescriptiveCallout text={stopsNarrative} empty={!stopsChart.length} />
        </ReportCard>

        <ReportCard title="Confirmed sales by branch">
          <p className="muted" style={{ margin: '0 0 12px', fontSize: '0.82rem' }}>
            Confirmed invoice revenue per branch in this period.{hasUniqueSalesLeader ? ' Amber marks the highest branch.' : ''}
          </p>
          {!salesChart.length || salesChart.every((r) => r.sales <= 0) ? (
            <ChartEmpty />
          ) : (
            <div style={{ width: '100%', height: 230 }}>
              <ResponsiveContainer>
                <BarChart data={salesChart} margin={{ top: 20, left: 4, right: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(21, 52, 80, 0.12)" />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} tickLine={false} />
                  <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} tickFormatter={formatAxisShort} domain={[0, 'auto']} width={56} />
                  <Tooltip formatter={(v) => [formatCurrency(v), 'Confirmed sales']} />
                  <Bar dataKey="sales" name="Confirmed sales" maxBarSize={42} radius={[4, 4, 0, 0]}>
                    {salesChart.map((r, i) => (
                      <Cell key={r.name || i} fill={hasUniqueSalesLeader && r.sales === topSales ? AMBER : NAVY} />
                    ))}
                    <LabelList dataKey="sales" position="top" offset={6} formatter={(v) => (v > 0 ? formatAxisShort(v) : '–')} style={{ fontSize: 11, fill: '#334155' }} />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <DescriptiveCallout text={salesNarrative} empty={!salesChart.length || salesChart.every((r) => r.sales <= 0)} />
        </ReportCard>
      </div>
    </div>
  );
}
