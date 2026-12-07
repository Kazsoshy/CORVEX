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
import { formatCurrency } from '../../utils/formatters.js';
import { EmptyState } from '../shared/EmptyState';
import { InfoTip } from '../shared/InfoTip.jsx';
import { KpiStrip } from '../shared/KpiStrip.jsx';
import { Pagination } from '../shared/Pagination';
import { StatusBadge } from '../StatusBadge';
import { ChartEmpty, ReportCard, SortTh, formatAxisShort, sortRows } from './ReportsShared.jsx';

const NO_DATA = 'No data';

const GETTERS = {
  name: (r) => r.branchName,
  value: (r) => r.stockValue,
  sold: (r) => r.unitsSold,
  sellThrough: (r) => r.sellThroughPct,
  products: (r) => r.products,
  low: (r) => r.lowStock,
  out: (r) => r.outOfStock,
};

const pctText = (v) => (v == null ? NO_DATA : `${v}%`);

/**
 * Operating Manager, "All branches" Inventory: stock value, units sold, sell-through, out of stock, one row per branch.
 * Stock figures are as of today (selling price); units sold follow the date range, Confirmed only.
 */
export function OrgInventoryView({ data, onViewBranch }) {
  const [sortKey, setSortKey] = useState('value');
  const [sortDir, setSortDir] = useState('desc');
  const rows = data?.byBranch?.rows || [];
  const totals = data?.byBranch?.totals || {};

  const toggleSort = (key) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(key); setSortDir(key === 'name' ? 'asc' : 'desc'); }
  };

  const sortedRows = useMemo(() => {
    const named = rows.filter((r) => !r.isUnassigned);
    return [...sortRows(named, sortKey, sortDir, GETTERS), ...rows.filter((r) => r.isUnassigned)];
  }, [rows, sortKey, sortDir]);

  const valueChart = useMemo(
    () => rows.filter((r) => r.stockValue > 0).map((r) => ({ name: r.branchName, value: r.stockValue })),
    [rows],
  );
  const outChart = useMemo(
    () => rows.filter((r) => r.outOfStock > 0).map((r) => ({ name: r.branchName, out: r.outOfStock })),
    [rows],
  );
  const hasAnyStock = rows.some((r) => r.products > 0);

  return (
    <>
      <ReportCard>
        <KpiStrip items={[
          {
            label: 'Total stock value',
            value: formatCurrency(totals.stockValue || 0),
            sub: <span className="muted" style={{ fontSize: '0.8rem' }}>At selling price, as of today</span>,
          },
          { label: 'Units sold', value: String(totals.unitsSold || 0) },
          {
            label: 'Sell-through rate',
            info: <InfoTip label="Sell-through formula" text="units sold ÷ (units sold + units on hand)" />,
            value: pctText(totals.sellThroughPct),
          },
          {
            label: 'Out of stock',
            value: String(totals.outOfStock || 0),
            sub: <span className="muted" style={{ fontSize: '0.8rem' }}>items across branches</span>,
          },
        ]}
        />
        {data?.rangeNote ? (
          <p className="muted" style={{ margin: '8px 0 0', fontSize: '0.85rem' }}>{data.rangeNote}</p>
        ) : null}
      </ReportCard>

      <div className="bm-reports-chart-row">
        <ReportCard title="Stock value by branch">
          {!valueChart.length ? (
            <ChartEmpty />
          ) : (
            <div style={{ width: '100%', height: Math.max(200, valueChart.length * 48 + 40) }}>
              <ResponsiveContainer>
                <BarChart data={valueChart} layout="vertical" margin={{ left: 8, right: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 11 }} tickFormatter={formatAxisShort} domain={[0, 'auto']} />
                  <YAxis type="category" dataKey="name" tick={{ fontSize: 11 }} width={120} />
                  <Tooltip formatter={(v) => formatCurrency(v)} />
                  <Bar dataKey="value" name="Stock value" fill="#153450" maxBarSize={28} radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </ReportCard>
        <ReportCard title="Out of stock by branch">
          {!hasAnyStock ? (
            <ChartEmpty />
          ) : !outChart.length ? (
            <p className="muted" style={{ margin: '24px 0', textAlign: 'center' }}>No items are out of stock.</p>
          ) : (
            <div style={{ width: '100%', height: Math.max(200, outChart.length * 48 + 40) }}>
              <ResponsiveContainer>
                <BarChart data={outChart} layout="vertical" margin={{ left: 8, right: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 11 }} allowDecimals={false} domain={[0, 'auto']} />
                  <YAxis type="category" dataKey="name" tick={{ fontSize: 11 }} width={120} />
                  <Tooltip />
                  <Bar dataKey="out" name="Out of stock items" fill="#ef4444" maxBarSize={28} radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </ReportCard>
      </div>

      <ReportCard title="By branch">
        <div className="corvex-table-wrapper">
          <table className="corvex-table">
            <thead>
              <tr>
                <SortTh label="Branch" active={sortKey === 'name'} dir={sortDir} onClick={() => toggleSort('name')} />
                <SortTh label="Stock value" align="right" active={sortKey === 'value'} dir={sortDir} onClick={() => toggleSort('value')} />
                <SortTh label="Units sold" align="right" active={sortKey === 'sold'} dir={sortDir} onClick={() => toggleSort('sold')} />
                <SortTh label="Sell-through" align="right" active={sortKey === 'sellThrough'} dir={sortDir} onClick={() => toggleSort('sellThrough')} />
                <SortTh label="Products" align="right" active={sortKey === 'products'} dir={sortDir} onClick={() => toggleSort('products')} />
                <SortTh label="Low stock" align="right" active={sortKey === 'low'} dir={sortDir} onClick={() => toggleSort('low')} />
                <SortTh label="Out of stock" align="right" active={sortKey === 'out'} dir={sortDir} onClick={() => toggleSort('out')} />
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
                      <td style={{ textAlign: 'right' }}>{formatCurrency(r.stockValue)}</td>
                      <td style={{ textAlign: 'right' }}>{r.unitsSold}</td>
                      <td style={{ textAlign: 'right' }}>{r.sellThroughPct != null ? `${r.sellThroughPct}%` : <span className="muted">{NO_DATA}</span>}</td>
                      <td style={{ textAlign: 'right' }}>{r.products}</td>
                      <td style={{ textAlign: 'right' }}>{r.lowStock}</td>
                      <td style={{ textAlign: 'right' }}>{r.outOfStock}</td>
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
                <td style={{ textAlign: 'right' }}><strong>{formatCurrency(totals.stockValue || 0)}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{totals.unitsSold || 0}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{pctText(totals.sellThroughPct)}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{totals.products || 0}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{totals.lowStock || 0}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{totals.outOfStock || 0}</strong></td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="muted" style={{ margin: '8px 0 0', fontSize: '0.8rem' }}>
          Branch rows add up to the total. Low stock includes Critical.
        </p>
      </ReportCard>
    </>
  );
}

/**
 * Product movement for the OM: one row per product and branch, server-paged (fixed page size).
 * `branchOptions` + `onFilter` show the Branch filter (All branches view); omit them for a single branch.
 */
export function OrgInventoryMovement({
  movement,
  loading,
  error,
  onRetry,
  onPage,
  branchOptions,
  filterValue = '',
  onFilter,
  onOpenInventory,
}) {
  const items = movement?.items || [];
  const p = movement?.pagination || { page: 1, pageSize: 20, total: items.length, totalPages: 1 };
  const startRecord = p.total === 0 ? 0 : (p.page - 1) * p.pageSize + 1;
  const endRecord = Math.min(p.page * p.pageSize, p.total);

  return (
    <ReportCard
      title="Product movement"
      headerRight={onFilter ? (
        <select
          className="filter-select"
          aria-label="Filter by branch"
          value={filterValue}
          onChange={(e) => onFilter(e.target.value)}
        >
          <option value="">All branches</option>
          {(branchOptions || []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      ) : null}
    >
      <p className="muted" style={{ margin: '0 0 8px', fontSize: '0.85rem' }}>
        Sorted by units sold. Units sold follow the date range; on hand and status are as of today.
      </p>
      {error ? (
        <EmptyState title="Product movement unavailable" description="The product movement list could not be loaded." actionLabel="Retry" onAction={onRetry} />
      ) : !movement && loading ? (
        <p className="muted" style={{ margin: '24px 0', textAlign: 'center' }}>Loading…</p>
      ) : !items.length ? (
        <EmptyState title="No inventory" description="No stock lines or sales for this selection." />
      ) : (
        <>
          <div className="corvex-table-wrapper" style={loading ? { opacity: 0.6 } : undefined} aria-busy={loading ? 'true' : undefined}>
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Category</th>
                  <th>Branch</th>
                  <th style={{ textAlign: 'right' }}>Units sold</th>
                  <th style={{ textAlign: 'right' }}>Revenue</th>
                  <th style={{ textAlign: 'right' }}>On hand</th>
                  <th>Status</th>
                  <th style={{ textAlign: 'right' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={`${item.productId}-${item.branchId ?? 'none'}`}>
                    <td>
                      <strong>{item.product_name}</strong>
                      <div className="muted" style={{ fontSize: '0.75rem' }}>{item.sku}</div>
                    </td>
                    <td>{item.category || '—'}</td>
                    <td>{item.branchName}</td>
                    <td style={{ textAlign: 'right' }}>{item.unitsSold}</td>
                    <td style={{ textAlign: 'right' }}>{formatCurrency(item.revenue || 0)}</td>
                    <td style={{ textAlign: 'right' }}>{item.available_stock}</td>
                    <td><StatusBadge status={item.status} /></td>
                    <td className="table-actions" style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        className="button ghost"
                        style={{ padding: 0, height: 'auto', fontSize: '0.85rem' }}
                        onClick={() => onOpenInventory?.()}
                      >
                        Open inventory →
                      </button>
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
