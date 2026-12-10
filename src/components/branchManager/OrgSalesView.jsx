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
  buildCashCreditChartNarrative,
  buildDailySalesChartNarrative,
  buildSalesNarrative,
} from '../../utils/descriptiveReportStats.js';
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
  revenue: (r) => r.revenue,
  invoices: (r) => r.invoices,
  avg: (r) => r.avgInvoice,
  growth: (r) => r.trend?.pct ?? null,
};

/**
 * Operating Manager, "All branches" Sales: Confirmed sales only, one row per branch, rows add up to the org total.
 * Per-branch numbers use the same definition and branch key as the Branch Manager's Sales report.
 */
export function OrgSalesView({ data, onViewBranch, onViewInvoices }) {
  const [sortKey, setSortKey] = useState('revenue');
  const [sortDir, setSortDir] = useState('desc');
  const rows = data?.byBranch?.rows || [];
  const totals = data?.byBranch?.totals || {};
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
    return [...sortRows(named, sortKey, sortDir, GETTERS), ...rows.filter((r) => r.isUnassigned)];
  }, [rows, sortKey, sortDir]);

  const narrative = buildSalesNarrative({
    summary: {
      ...summary,
      totalActual: totals.revenue || summary.totalActual || 0,
      totalInvoices: totals.invoices || summary.totalInvoices || 0,
      avgInvoice: totals.avgInvoice ?? summary.avgInvoice,
    },
    series,
    byBranchRows: rows.map((r) => ({ ...r, confirmedSales: r.revenue })),
    isOrg: true,
  });

  return (
    <>
      <ReportCard>
        <KpiStrip items={[
          {
            label: 'Confirmed sales',
            value: formatCurrency(totals.revenue || 0),
            sub: (
              <span className="muted" style={{ fontSize: '0.8rem' }}>
                {totals.invoices || 0} {(Number(totals.invoices) || 0) === 1 ? 'invoice' : 'invoices'}
              </span>
            ),
          },
          {
            label: 'Avg invoice',
            value: totals.avgInvoice != null ? formatCurrency(totals.avgInvoice) : NO_DATA,
          },
          {
            label: 'Avg daily',
            value: formatCurrency(summary.avgDaily || 0),
            sub: <TrendText trend={summary.trend} />,
          },
          {
            label: 'Peak vs low day',
            value: summary.peakDayAmount != null
              ? `${formatCurrency(summary.peakDayAmount)} / ${formatCurrency(summary.lowestDayAmount || 0)}`
              : NO_DATA,
          },
        ]}
        />
        <OrgGoalLine goal={data?.byBranch?.goal} noun="sales" />
        <DescriptiveCallout text={narrative} />
      </ReportCard>

      <div className="bm-reports-chart-row">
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
            <div style={{ width: '100%', height: 240 }}>
              <ResponsiveContainer>
                <BarChart data={series} margin={{ left: 8, right: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey={weekly ? 'weekStart' : 'day'} tick={{ fontSize: 11 }} tickFormatter={(v) => formatDisplayDate(v)} />
                  <YAxis tick={{ fontSize: 11 }} tickFormatter={formatAxisShort} domain={[0, 'auto']} allowDecimals={false} width={56} />
                  <Tooltip formatter={(v) => formatCurrency(v)} labelFormatter={(l) => formatDisplayDate(l)} />
                  <Bar dataKey="amount" name="Sales" fill="#153450" maxBarSize={48} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <DescriptiveCallout
            text={buildDailySalesChartNarrative({
              series,
              chartGroupBy: weekly ? 'week' : 'day',
              total: data?.summary?.totalActual,
            })}
            empty={!series.length || seriesAllZero}
          />
        </ReportCard>
        <ReportCard title="Cash vs Credit">
          <DonutWithLegend data={data?.cashVsCredit || []} valueKey="amount" nameKey="name" valueFormatter={formatCurrency} />
          <DescriptiveCallout
            text={buildCashCreditChartNarrative({ cashCredit: data?.cashVsCredit || [] })}
            empty={!(data?.cashVsCredit || []).some((r) => (Number(r.amount) || 0) > 0)}
          />
        </ReportCard>
      </div>

      <ReportCard title="By branch">
        <div className="corvex-table-wrapper">
          <table className="corvex-table">
            <thead>
              <tr>
                <SortTh label="Branch" active={sortKey === 'name'} dir={sortDir} onClick={() => toggleSort('name')} />
                <SortTh label="Confirmed sales" align="right" active={sortKey === 'revenue'} dir={sortDir} onClick={() => toggleSort('revenue')} />
                <SortTh label="Invoices" align="right" active={sortKey === 'invoices'} dir={sortDir} onClick={() => toggleSort('invoices')} />
                <SortTh label="Avg invoice" align="right" active={sortKey === 'avg'} dir={sortDir} onClick={() => toggleSort('avg')} />
                <SortTh label="Growth" align="right" active={sortKey === 'growth'} dir={sortDir} onClick={() => toggleSort('growth')} />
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
                        {formatCurrency(r.revenue)}
                        <UsualNote usual={r.usual} format={formatCurrency} />
                      </td>
                      <td style={{ textAlign: 'right' }}>{r.invoices}</td>
                      <td style={{ textAlign: 'right' }}>{formatCurrency(r.avgInvoice)}</td>
                      <GrowthCell trend={r.trend} />
                    </>
                  ) : (
                    <td colSpan={4} className="muted" style={{ textAlign: 'right' }}>{NO_DATA}</td>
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
                <td style={{ textAlign: 'right' }}><strong>{formatCurrency(totals.revenue || 0)}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{totals.invoices || 0}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{totals.avgInvoice != null ? formatCurrency(totals.avgInvoice) : NO_DATA}</strong></td>
                <GrowthCell trend={summary.trend} total />
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="muted" style={{ margin: '8px 0 0', fontSize: '0.8rem' }}>
          Branch rows add up to the total. The sales agent table is available after you pick a branch. Growth
          compares each branch with its own previous period.
        </p>
        {usualFootnote(rows) ? (
          <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.8rem' }}>{usualFootnote(rows)}</p>
        ) : null}
      </ReportCard>
    </>
  );
}
