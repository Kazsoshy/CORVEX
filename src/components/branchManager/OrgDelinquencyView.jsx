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
  buildAgingChartNarrative,
  buildDelinquencyNarrative,
  buildOverdueByBranchChartNarrative,
} from '../../utils/descriptiveReportStats.js';
import { KpiStrip } from '../shared/KpiStrip.jsx';
import { RowActionMenu } from '../shared/RowActionMenu.jsx';
import { Pagination } from '../shared/Pagination.jsx';
import { EmptyState } from '../shared/EmptyState';
import {
  ChartEmpty,
  DescriptiveCallout,
  GrowthCell,
  ReportCard,
  SortTh,
  TrendText,
  formatAxisShort,
  sortRows,
} from './ReportsShared.jsx';

const NO_DATA = 'No data';

const GETTERS = {
  name: (r) => r.branchName,
  overdue: (r) => r.overdueAmount,
  accounts: (r) => r.overdueAccounts,
  portfolio: (r) => r.portfolio,
  par: (r) => r.parPct,
  growth: (r) => r.trend?.pct ?? null,
};

/** PAR is shown only when there is a portfolio; otherwise "No data", never 0%. */
export function parText(parPct, portfolio) {
  return parPct != null && Number(portfolio) > 0 ? `${parPct}%` : NO_DATA;
}

/**
 * Operating Manager, "All branches" Delinquency: org KPIs, aging and by-branch charts, and one row per branch.
 * Installment invoices only, as of the range end. Branch rows add up to the org total.
 */
export function OrgDelinquencyView({ data, onViewBranch }) {
  const [sortKey, setSortKey] = useState('overdue');
  const [sortDir, setSortDir] = useState('desc');
  const rows = data?.byBranch?.rows || [];
  const totals = data?.byBranch?.totals || {};
  const summary = data?.summary || {};
  // KPI strip: current overdue exposure (as of today); falls back to the org totals of the range end
  const exposure = data?.pointInTime || { ...totals, asOf: data?.asOf };
  const aging = data?.aging || [];
  const agingAllZero = aging.every((a) => !a.amount);

  const toggleSort = (key) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(key); setSortDir(key === 'name' ? 'asc' : 'desc'); }
  };

  const sortedRows = useMemo(() => {
    const named = rows.filter((r) => !r.isUnassigned);
    return [...sortRows(named, sortKey, sortDir, GETTERS), ...rows.filter((r) => r.isUnassigned)];
  }, [rows, sortKey, sortDir]);

  const branchChart = useMemo(
    () => rows.filter((r) => r.overdueAmount > 0).map((r) => ({ name: r.branchName, overdue: r.overdueAmount })),
    [rows],
  );
  const narrative = buildDelinquencyNarrative({
    summary,
    pointInTime: exposure,
    byBranchRows: rows,
    aging,
    isOrg: true,
  });

  return (
    <>
      <ReportCard>
        <KpiStrip items={[
          { label: 'Overdue exposure', value: formatCurrency(exposure.overdueAmount || 0), sub: <span className="muted" style={{ fontSize: '0.8rem' }}>as of today</span> },
          { label: 'Overdue accounts', value: String(exposure.overdueAccounts || 0) },
          {
            label: 'PAR %',
            value: parText(exposure.parPct, exposure.portfolio),
            sub: <span className="muted" style={{ fontSize: '0.8rem' }}>overdue ÷ portfolio of {formatCurrency(exposure.portfolio || 0)}</span>,
          },
          {
            label: 'Avg / max DPD',
            value: summary.avgDpd != null
              ? `${summary.avgDpd} / ${summary.maxDpd ?? '—'} days`
              : NO_DATA,
            sub: <TrendText trend={summary.trend} invert />,
          },
        ]}
        />
        <p className="muted" style={{ margin: '8px 0 0', fontSize: '0.85rem' }}>
          Exposure, accounts and PAR are as of today ({formatDisplayDate(exposure.asOf || data?.asOf)}).
          Trend, aging and the by-branch table are as of {formatDisplayDate(data?.asOf)} · installment invoices only · Spot Cash and cancelled excluded
        </p>
        <DescriptiveCallout text={narrative} />
      </ReportCard>

      <div className="bm-reports-chart-row">
        <ReportCard title="Overdue aging">
          {agingAllZero ? (
            <ChartEmpty />
          ) : (
            <div style={{ width: '100%', height: 240 }}>
              <ResponsiveContainer>
                <BarChart data={aging} margin={{ left: 8, right: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="bucket" tick={{ fontSize: 12 }} />
                  <YAxis tick={{ fontSize: 11 }} tickFormatter={formatAxisShort} domain={[0, 'auto']} allowDecimals={false} width={56} />
                  <Tooltip
                    formatter={(v, _n, props) => {
                      const share = props?.payload?.sharePct;
                      const count = props?.payload?.accountCount;
                      return [
                        `${formatCurrency(v)}${share != null ? ` (${share}%)` : ''}${count != null ? ` · ${count} acct` : ''}`,
                        'Overdue',
                      ];
                    }}
                  />
                  <Bar dataKey="amount" name="Overdue amount" fill="#ef4444" maxBarSize={56} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <DescriptiveCallout
            text={buildAgingChartNarrative({ aging })}
            empty={agingAllZero}
          />
        </ReportCard>
        <ReportCard title="Overdue by branch">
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
                  <Bar dataKey="overdue" name="Overdue amount" fill="#ef4444" maxBarSize={28} radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <DescriptiveCallout
            text={buildOverdueByBranchChartNarrative({ branchRows: branchChart })}
            empty={!branchChart.length}
          />
        </ReportCard>
      </div>

      <ReportCard title="By branch">
        <div className="corvex-table-wrapper">
          <table className="corvex-table">
            <thead>
              <tr>
                <SortTh label="Branch" active={sortKey === 'name'} dir={sortDir} onClick={() => toggleSort('name')} />
                <SortTh label="Overdue amount" align="right" active={sortKey === 'overdue'} dir={sortDir} onClick={() => toggleSort('overdue')} />
                <SortTh label="Accounts" align="right" active={sortKey === 'accounts'} dir={sortDir} onClick={() => toggleSort('accounts')} />
                <SortTh label="Portfolio" align="right" active={sortKey === 'portfolio'} dir={sortDir} onClick={() => toggleSort('portfolio')} />
                <SortTh label="PAR %" align="right" active={sortKey === 'par'} dir={sortDir} onClick={() => toggleSort('par')} />
                <SortTh label="Overdue vs previous" align="right" active={sortKey === 'growth'} dir={sortDir} onClick={() => toggleSort('growth')} />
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
                  {r.portfolio > 0 ? (
                    <>
                      <td style={{ textAlign: 'right' }}>{formatCurrency(r.overdueAmount)}</td>
                      <td style={{ textAlign: 'right' }}>{r.overdueAccounts}</td>
                      <td style={{ textAlign: 'right' }}>{formatCurrency(r.portfolio)}</td>
                      <td style={{ textAlign: 'right' }}>{parText(r.parPct, r.portfolio)}</td>
                      <GrowthCell trend={r.trend} invert />
                    </>
                  ) : (
                    <td colSpan={5} className="muted" style={{ textAlign: 'right' }}>{NO_DATA}</td>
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
                <td style={{ textAlign: 'right' }}><strong>{formatCurrency(totals.overdueAmount || 0)}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{totals.overdueAccounts || 0}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{formatCurrency(totals.portfolio || 0)}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{parText(totals.parPct, totals.portfolio)}</strong></td>
                <GrowthCell trend={totals.trend} invert total />
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="muted" style={{ margin: '8px 0 0', fontSize: '0.8rem' }}>
          Branch rows add up to the total. PAR is shown next to the portfolio it is measured against. Overdue vs
          previous compares each branch with its own previous period; a rise is shown in red. The overdue accounts
          list is available after you pick a branch.
        </p>
      </ReportCard>
    </>
  );
}

/**
 * Overdue accounts (customers) for the OM: server-paged (fixed page size) and server-sorted so every page
 * follows the same order, Branch column, one three-dot menu per row. Works for one branch or all branches;
 * the page-level Export downloads this same list in the same order.
 */
export function OrgDelinquencyAccounts({
  accounts,
  pagination,
  branchName,
  loading,
  sort = { key: 'days', dir: 'desc' },
  onSort,
  onPage,
  onViewCustomer,
  onOpenDispatch,
}) {
  const p = pagination || { page: 1, pageSize: 20, total: accounts?.length || 0, totalPages: 1 };
  const startRecord = p.total === 0 ? 0 : (p.page - 1) * p.pageSize + 1;
  const endRecord = Math.min(p.page * p.pageSize, p.total);
  return (
    <ReportCard title="Overdue accounts">
      <p className="muted" style={{ margin: '0 0 8px', fontSize: '0.85rem' }}>
        Collector, territory and status are current values. Click a column heading to sort the whole list.
      </p>
      {!accounts?.length ? (
        <EmptyState title="No overdue accounts" description="No installment accounts are overdue as of the range end." />
      ) : (
        <>
          <div
            className="corvex-table-wrapper"
            role="region"
            aria-label="Overdue accounts table"
            tabIndex={0}
            style={loading ? { opacity: 0.6 } : undefined}
            aria-busy={loading ? 'true' : undefined}
          >
            <table className="corvex-table">
              <thead>
                <tr>
                  {[
                    ['name', 'Customer'],
                    ['branch', 'Branch'],
                    ['collector', 'Collector'],
                    ['territory', 'Territory'],
                    ['outstanding', 'Outstanding', 'right'],
                    ['days', 'Days overdue', 'right'],
                  ].map(([key, label, align]) => (
                    <SortTh key={key} label={label} align={align} active={sort.key === key} dir={sort.dir} onClick={() => onSort?.(key)} />
                  ))}
                  <th>Bucket</th>
                  <SortTh label="Last payment" active={sort.key === 'last_payment'} dir={sort.dir} onClick={() => onSort?.('last_payment')} />
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((r) => (
                  <tr key={r.customerId}>
                    <td><strong>{r.customerName}</strong></td>
                    <td>{r.branchName || branchName || '—'}</td>
                    <td>{r.collectorName}</td>
                    <td>{r.territory}</td>
                    <td style={{ textAlign: 'right' }}>{formatCurrency(r.outstanding)}</td>
                    <td style={{ textAlign: 'right' }}>{r.daysOverdue}</td>
                    <td>{r.bucket}</td>
                    <td>{r.lastPaymentDate ? formatDisplayDate(r.lastPaymentDate) : '—'}</td>
                    <td className="table-actions" style={{ textAlign: 'right' }}>
                      <RowActionMenu
                        label={`Actions for ${r.customerName}`}
                        items={[
                          { key: 'customer', label: 'View customer', onSelect: () => onViewCustomer?.(r.customerId) },
                          {
                            key: 'dispatch',
                            label: 'Open dispatch',
                            disabled: !r.collectorId,
                            title: r.collectorId ? undefined : 'No collector assigned',
                            onSelect: () => onOpenDispatch?.(r.collectorId),
                          },
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination
            currentPage={p.page}
            totalPages={p.totalPages}
            totalRecords={p.total}
            pageSize={p.pageSize}
            startRecord={startRecord}
            endRecord={endRecord}
            nextPage={() => onPage?.(Math.min(p.page + 1, p.totalPages))}
            prevPage={() => onPage?.(Math.max(p.page - 1, 1))}
            goToPage={(n) => onPage?.(Math.min(Math.max(1, Number(n) || 1), p.totalPages))}
          />
        </>
      )}
    </ReportCard>
  );
}
