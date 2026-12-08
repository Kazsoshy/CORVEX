import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import {
  buildBranchShareChartNarrative,
  buildCollectedByBranchChartNarrative,
  buildCollectionsNarrative,
  buildDailyCollectionsChartNarrative,
  buildPaymentMethodChartNarrative,
} from '../../utils/descriptiveReportStats.js';
import { InfoTip } from '../shared/InfoTip.jsx';
import { KpiStrip } from '../shared/KpiStrip.jsx';
import {
  ChartEmpty,
  DescriptiveCallout,
  DonutWithLegend,
  GrowthCell,
  OrgGoalLine,
  ReportCard,
  SortTh,
  TrendText,
  UsualNote,
  formatAxisShort,
  sortRows,
  usualFootnote,
} from './ReportsShared.jsx';

const NO_DATA = 'No data';

const GETTERS = {
  name: (r) => r.branchName,
  collected: (r) => r.collected,
  expected: (r) => r.expected,
  received: (r) => r.cashReceivedPct,
  accounts: (r) => r.activeAccounts,
  growth: (r) => r.trend?.pct ?? null,
  stops: (r) => r.stopsClosedPct,
};

/**
 * Operating Manager, "All branches": one row per branch, rows add up to the org total.
 * Per-branch numbers use the same definitions as the Branch Manager's own Collections report.
 */
export function OrgCollectionsView({ data, onViewBranch }) {
  const [sortKey, setSortKey] = useState('collected');
  const [sortDir, setSortDir] = useState('desc');
  const byBranch = data?.byBranch;
  const rows = byBranch?.rows || [];
  const totals = byBranch?.totals || {};
  const summary = data?.summary || {};
  const series = data?.series || data?.daily || [];
  const weekly = data?.chartGroupBy === 'week';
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

  const branchChart = useMemo(
    () => rows.filter((r) => r.collected > 0).map((r) => ({ name: r.branchName, collected: r.collected })),
    [rows],
  );

  const expected = Number(totals.expected) || 0;
  const collected = Number(totals.collected) || 0;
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

  const stopsText = totals.stopsClosedPct == null
    ? NO_DATA
    : `${totals.stopsClosed} of ${totals.stopsAssigned} (${totals.stopsClosedPct}%)`;
  const avgPayment = summary.avgPayment != null
    ? summary.avgPayment
    : ((Number(summary.paymentCount) || Number(totals.paymentCount) || 0) > 0
      ? collected / (Number(summary.paymentCount) || Number(totals.paymentCount))
      : 0);
  const narrative = buildCollectionsNarrative({
    summary: { ...summary, totalCollected: collected, avgPayment },
    series,
    byBranchRows: rows,
    isOrg: true,
  });

  return (
    <>
      <ReportCard>
        <KpiStrip items={[
          { label: 'Collected vs expected', value: formatCurrency(collected), sub: kpiSub },
          { label: 'Avg payment', value: formatCurrency(avgPayment || 0) },
          { label: 'Avg daily', value: formatCurrency(summary.avgDaily || 0), sub: <TrendText trend={summary.trend} /> },
          {
            label: 'Peak vs low day',
            value: summary.peakDayAmount != null
              ? `${formatCurrency(summary.peakDayAmount)} / ${formatCurrency(summary.lowestDayAmount || 0)}`
              : NO_DATA,
          },
          { label: 'Stops closed', value: stopsText },
        ]}
        />
        <OrgGoalLine goal={byBranch?.goal} noun="cash" />
        <DescriptiveCallout text={narrative} />
      </ReportCard>

      <div className="bm-reports-chart-row">
        <ReportCard title={weekly ? 'Collections per week' : 'Collections per day'}>
          {!series.length || seriesAllZero ? (
            <ChartEmpty />
          ) : (
            <div style={{ width: '100%', height: 240 }}>
              <ResponsiveContainer>
                <BarChart data={series} margin={{ left: 8, right: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey={weekly ? 'weekStart' : 'day'} tick={{ fontSize: 11 }} tickFormatter={(v) => formatDisplayDate(v)} />
                  <YAxis tick={{ fontSize: 11 }} tickFormatter={formatAxisShort} domain={[0, 'auto']} allowDecimals={false} width={56} />
                  <Tooltip formatter={(v) => formatCurrency(v)} labelFormatter={(l) => formatDisplayDate(l)} />
                  <Bar dataKey="amount" name="Collected" fill="#153450" maxBarSize={48} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <DescriptiveCallout
            text={buildDailyCollectionsChartNarrative({
              series,
              chartGroupBy: weekly ? 'week' : 'day',
              total: collected,
            })}
            empty={!series.length || seriesAllZero}
          />
        </ReportCard>
        <ReportCard title="By payment method">
          <DonutWithLegend data={data?.byMethod || []} valueKey="amount" nameKey="method" valueFormatter={formatCurrency} />
          <DescriptiveCallout
            text={buildPaymentMethodChartNarrative({ methodSeries: data?.byMethod || [] })}
            empty={!(data?.byMethod || []).some((r) => (Number(r.amount) || 0) > 0)}
          />
        </ReportCard>
      </div>
      <div className="bm-reports-chart-row">
        <ReportCard title="Collected by branch">
          {!branchChart.length ? (
            <ChartEmpty />
          ) : (
            <div style={{ width: '100%', height: Math.max(180, branchChart.length * 48 + 40) }}>
              <ResponsiveContainer>
                <BarChart data={branchChart} layout="vertical" margin={{ left: 8, right: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 11 }} tickFormatter={formatAxisShort} domain={[0, 'auto']} />
                  <YAxis type="category" dataKey="name" tick={{ fontSize: 11 }} width={120} />
                  <Tooltip formatter={(v) => formatCurrency(v)} />
                  <Bar dataKey="collected" name="Collected" fill="#153450" maxBarSize={28} radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <DescriptiveCallout
            text={buildCollectedByBranchChartNarrative({ branchRows: branchChart })}
            empty={!branchChart.length}
          />
        </ReportCard>
        <ReportCard title="Branch share of collections">
          <DonutWithLegend
            data={branchChart.map((r) => ({ name: r.name, amount: r.collected }))}
            valueKey="amount"
            nameKey="name"
            valueFormatter={formatCurrency}
          />
          <DescriptiveCallout
            text={buildBranchShareChartNarrative({ branchRows: branchChart })}
            empty={!branchChart.some((r) => (Number(r.collected) || 0) > 0)}
          />
        </ReportCard>
      </div>

      <ReportCard title="By branch">
        <div className="corvex-table-wrapper">
          <table className="corvex-table">
            <thead>
              <tr>
                <SortTh label="Branch" active={sortKey === 'name'} dir={sortDir} onClick={() => toggleSort('name')} />
                <SortTh label="Collected" align="right" active={sortKey === 'collected'} dir={sortDir} onClick={() => toggleSort('collected')} />
                <SortTh label="Expected" align="right" active={sortKey === 'expected'} dir={sortDir} onClick={() => toggleSort('expected')} />
                <SortTh label="Collected vs expected (%)" align="right" active={sortKey === 'received'} dir={sortDir} onClick={() => toggleSort('received')} />
                <SortTh label="Active accounts" align="right" active={sortKey === 'accounts'} dir={sortDir} onClick={() => toggleSort('accounts')} />
                <SortTh label="Growth" align="right" active={sortKey === 'growth'} dir={sortDir} onClick={() => toggleSort('growth')} />
                <SortTh label="Stops closed" align="right" active={sortKey === 'stops'} dir={sortDir} onClick={() => toggleSort('stops')} />
                <th style={{ textAlign: 'right' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {sortedRows.map((r) => (
                <tr key={r.isUnassigned ? 'unassigned' : r.branchId}>
                  <td>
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
                    </>
                  ) : (
                    <td colSpan={6} className="muted" style={{ textAlign: 'right' }}>{NO_DATA}</td>
                  )}
                  <td className="table-actions" style={{ textAlign: 'right' }}>
                    {r.isUnassigned ? null : (
                      <button
                        type="button"
                        className="button ghost"
                        style={{ padding: 0, height: 'auto', fontSize: '0.85rem', textDecoration: 'underline' }}
                        aria-label={`View branch ${r.branchName}`}
                        onClick={() => onViewBranch?.(String(r.branchId))}
                        disabled={r.status !== 'Active'}
                        title={r.status !== 'Active' ? 'Deactivated branches cannot be selected' : undefined}
                      >
                        View branch →
                      </button>
                    )}
                  </td>
                </tr>
              ))}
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
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="muted" style={{ margin: '8px 0 0', fontSize: '0.8rem' }}>
          Branch rows add up to the total. Collector detail is available after you pick a branch.
        </p>
        <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.8rem' }}>
          Active accounts are customers with an open installment balance at the end of the range. Growth compares each
          branch with its own previous period. Stops closed = (productive + worked, no cash) ÷ assigned collection
          stops of active collectors, leave excluded; it is not a score and branches are not ranked.
        </p>
        {usualFootnote(rows) ? (
          <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.8rem' }}>{usualFootnote(rows)}</p>
        ) : null}
      </ReportCard>
    </>
  );
}
