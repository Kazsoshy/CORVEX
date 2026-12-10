import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatCurrency } from '../../utils/formatters.js';
import {
  branchConcentration,
  buildInventoryCategoryChartNarrative,
  buildInventoryNarrative,
  buildStockByBranchChartNarrative,
  sharePercents,
} from '../../utils/descriptiveReportStats.js';
import { EmptyState } from '../shared/EmptyState';
import { InfoTip } from '../shared/InfoTip.jsx';
import { Pagination } from '../shared/Pagination';
import { StatusBadge } from '../StatusBadge';
import {
  ChartEmpty,
  DescriptiveCallout,
  ReportCard,
  SortTh,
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

function formatShare(value, digits = 1) {
  return `${Number(value).toFixed(digits)}%`;
}

function showBranchMetrics(row) {
  return Boolean(row?.hasData) || row?.status === 'Active' || row?.isUnassigned;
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
          title={`${seg.name}: ${formatShare((seg.value / total) * 100)}`}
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
 * Operating Manager, "All branches" Inventory: stock value, units sold, sell-through, out of stock, one row per branch.
 * Stock figures are as of today (selling price); units sold follow the date range, Confirmed only.
 */
export function OrgInventoryView({ data, onViewBranch }) {
  const [sortKey, setSortKey] = useState('value');
  const [sortDir, setSortDir] = useState('desc');
  const byBranchRows = data?.byBranch?.rows;
  const rows = useMemo(() => byBranchRows || [], [byBranchRows]);
  const totals = data?.byBranch?.totals || {};
  const categories = useMemo(() => data?.stockValueByCategory || [], [data?.stockValueByCategory]);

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

  const valueChart = useMemo(() => {
    const chartRows = rows.filter((r) => !r.isUnassigned);
    const shares = sharePercents(chartRows.map((r) => r.stockValue));
    return chartRows.map((r, i) => ({
      name: r.branchName,
      value: Number(r.stockValue) || 0,
      share: shares[i],
    }));
  }, [rows]);

  const totalStockValue = Number(totals.stockValue) || 0;
  const leaderStockValue = rows
    .filter((r) => !r.isUnassigned)
    .reduce((m, r) => Math.max(m, Number(r.stockValue) || 0), 0);
  const topChartValue = valueChart.reduce((m, r) => Math.max(m, Number(r.value) || 0), 0);

  const unitsSold = Number(totals.unitsSold) || 0;
  const unitsOnHand = Number(totals.unitsOnHand) || 0;
  const outOfStock = Number(totals.outOfStock) || 0;
  const lowStock = Number(totals.lowStock) || 0;
  const avgSku = totals.avgStockValuePerSku ?? data?.avgStockValuePerSku ?? 0;

  const concentration = branchConcentration(rows, { valueKey: 'stockValue' });

  const narrative = buildInventoryNarrative({
    stockValue: totals.stockValue || data?.stockValue || 0,
    unitsSold: totals.unitsSold || data?.unitsSold || 0,
    sellThroughPct: totals.sellThroughPct ?? data?.sellThroughPct,
    outOfStock: totals.outOfStock ?? data?.outOfStock,
    avgStockValuePerSku: totals.avgStockValuePerSku ?? data?.avgStockValuePerSku,
    byBranchRows: rows,
    byCategory: categories,
    isOrg: true,
  });

  return (
    <div className="osv-root">
      <ReportCard>
        <div className="osv-kpis">
          <div className="osv-kpi">
            <span className="osv-kpi__label">Total stock value</span>
            <strong className="osv-kpi__value">{formatCurrency(totalStockValue)}</strong>
            <span className="osv-kpi__sub">At selling price, as of today</span>
            <span className="osv-kpi__sub">
              <span>Avg stock / SKU</span>{' '}
              <strong className="osv-kpi__inline">{formatCurrency(avgSku)}</strong>
            </span>
          </div>

          <div className="osv-kpi">
            <span className="osv-kpi__label">Units sold</span>
            <strong className="osv-kpi__value">{String(unitsSold)}</strong>
            <span className="osv-kpi__sub">{unitsOnHand} units on hand</span>
          </div>

          <div className="osv-kpi">
            <span className="osv-kpi__label">
              <span>Sell-through rate</span>
              <InfoTip label="Sell-through formula" text="units sold ÷ (units sold + units on hand)" />
            </span>
            <strong className="osv-kpi__value">{pctText(totals.sellThroughPct)}</strong>
            {totals.sellThroughPct != null ? (
              <div
                className="osv-bar"
                role="progressbar"
                aria-label="Sell-through rate"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(Math.min(100, Math.max(0, Number(totals.sellThroughPct) || 0)))}
              >
                <div className="osv-bar__fill" style={{ width: `${Math.min(100, Math.max(0, Number(totals.sellThroughPct) || 0))}%` }} />
              </div>
            ) : null}
            <span className="osv-kpi__sub">
              {totals.sellThroughPct != null
                ? `${unitsSold} sold of ${unitsSold + unitsOnHand} available`
                : 'No stock movement'}
            </span>
          </div>

          <div className="osv-kpi">
            <span className="osv-kpi__label">Out of stock</span>
            <strong className="osv-kpi__value">{String(outOfStock)}</strong>
            <span className="osv-kpi__sub">items across branches</span>
            <span className="osv-kpi__sub">{lowStock} low stock (includes critical)</span>
          </div>
        </div>

        {data?.rangeNote ? (
          <p className="muted osv-footnote">{data.rangeNote}</p>
        ) : null}
        <DescriptiveCallout text={narrative} />
      </ReportCard>

      <div className="osv-callouts">
        <OsvCallout
          title={outOfStock > 0 || lowStock > 0 ? 'Restock attention needed' : 'Stock levels healthy'}
          text={outOfStock > 0 || lowStock > 0
            ? `${outOfStock} ${outOfStock === 1 ? 'item is' : 'items are'} out of stock and ${lowStock} ${lowStock === 1 ? 'item is' : 'items are'} low across branches.`
            : 'No out-of-stock or low-stock items are flagged across branches.'}
          tone={outOfStock > 0 || lowStock > 0 ? 'amber' : 'blue'}
        />
        {totals.sellThroughPct != null ? (
          <OsvCallout
            title="Sell-through pace"
            text={`${totals.sellThroughPct}% of available inventory sold in this period (${unitsSold} sold, ${unitsOnHand} remaining on hand).`}
          />
        ) : null}
      </div>

      <div className="osv-row">
        <ReportCard title="Stock value by branch">
          {!valueChart.length ? (
            <ChartEmpty />
          ) : (
            <div style={{ width: '100%', height: Math.max(200, valueChart.length * 48 + 40) }}>
              <ResponsiveContainer>
                <BarChart data={valueChart} layout="vertical" margin={{ left: 8, right: 48 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="rgba(21, 52, 80, 0.12)" />
                  <XAxis type="number" tick={{ fontSize: 11 }} tickFormatter={formatAxisShort} domain={[0, 'auto']} />
                  <YAxis type="category" dataKey="name" tick={{ fontSize: 11 }} width={120} />
                  <Tooltip
                    formatter={(v, _n, props) => {
                      const share = props?.payload?.share;
                      return [
                        `${formatCurrency(v)}${share != null ? ` (${share}%)` : ''}`,
                        'Stock value',
                      ];
                    }}
                  />
                  <Bar dataKey="value" name="Stock value" maxBarSize={28} radius={[0, 4, 4, 0]}>
                    {valueChart.map((entry, i) => (
                      <Cell
                        key={entry.name || i}
                        fill={topChartValue > 0 && entry.value === topChartValue ? AMBER : NAVY}
                      />
                    ))}
                    <LabelList
                      dataKey="share"
                      position="right"
                      formatter={(v) => (v == null ? '' : `${v}%`)}
                      style={{ fontSize: 11, fill: '#5F7385' }}
                    />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <DescriptiveCallout
            text={buildStockByBranchChartNarrative({ branchRows: valueChart })}
            empty={!valueChart.length}
          />
        </ReportCard>

        <ReportCard title="Inventory summary">
          <dl className="osv-dl">
            <dt>Total stock value</dt>
            <dd>{formatCurrency(totalStockValue)}</dd>
            <dt>Products (SKUs)</dt>
            <dd>{totals.products || 0}</dd>
            <dt>Units on hand</dt>
            <dd>{unitsOnHand}</dd>
            <dt>Units sold</dt>
            <dd>{unitsSold}</dd>
            <dt>Average stock / SKU</dt>
            <dd>{formatCurrency(avgSku)}</dd>
            <dt>Low stock items</dt>
            <dd>{lowStock}</dd>
            <dt>Out of stock items</dt>
            <dd>{outOfStock}</dd>
          </dl>
        </ReportCard>
      </div>

      <ReportCard title="By branch">
        {rows.length ? (
          <ShareBar
            label={`Share of stock value by branch: ${sortedRows
              .filter((r) => Number(r.stockValue) > 0)
              .map((r) => `${r.branchName} ${formatShare(totalStockValue > 0 ? ((Number(r.stockValue) || 0) / totalStockValue) * 100 : 0)}`)
              .join(', ')}`}
            segments={sortedRows.map((r) => ({
              key: r.isUnassigned ? 'unassigned' : String(r.branchId),
              name: r.branchName,
              value: Number(r.stockValue) || 0,
              color: r.isUnassigned ? UNASSIGNED : colorByBranch.get(String(r.branchId)) || SLATE,
            }))}
          />
        ) : null}
        <div className="corvex-table-wrapper osv-table-wrap">
          <table className="corvex-table">
            <thead>
              <tr>
                <SortTh label="Branch" active={sortKey === 'name'} dir={sortDir} onClick={() => toggleSort('name')} />
                <SortTh label="Stock value" align="right" active={sortKey === 'value'} dir={sortDir} onClick={() => toggleSort('value')} />
                <th style={{ textAlign: 'right' }}>
                  % share
                  <InfoTip placement="end" label="About stock share" text="Each branch's percentage of total stock value at selling price." />
                </th>
                <SortTh label="Units sold" align="right" active={sortKey === 'sold'} dir={sortDir} onClick={() => toggleSort('sold')} />
                <SortTh
                  label="Sell-through"
                  align="right"
                  active={sortKey === 'sellThrough'}
                  dir={sortDir}
                  onClick={() => toggleSort('sellThrough')}
                  info={<InfoTip placement="end" label="About sell-through" text="Units sold divided by (units sold + units on hand)." />}
                />
                <SortTh label="Products" align="right" active={sortKey === 'products'} dir={sortDir} onClick={() => toggleSort('products')} />
                <SortTh
                  label="Low stock"
                  align="right"
                  active={sortKey === 'low'}
                  dir={sortDir}
                  onClick={() => toggleSort('low')}
                  info={<InfoTip placement="end" label="About low stock" text="Includes items flagged Low or Critical." />}
                />
                <SortTh label="Out of stock" align="right" active={sortKey === 'out'} dir={sortDir} onClick={() => toggleSort('out')} />
                <th>
                  Relative to leader
                  <InfoTip placement="end" label="About relative to leader" text="Compares each branch's stock value against the branch with the largest stock value." />
                </th>
              </tr>
            </thead>
            <tbody>
              {sortedRows.map((r) => {
                const val = Number(r.stockValue) || 0;
                const share = totalStockValue > 0
                  ? Math.round((val / totalStockValue) * 1000) / 10
                  : null;
                const relative = leaderStockValue > 0 && showBranchMetrics(r) && !r.isUnassigned ? (val / leaderStockValue) * 100 : null;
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
                    {showBranchMetrics(r) ? (
                      <>
                        <td style={{ textAlign: 'right' }}>{formatCurrency(r.stockValue || 0)}</td>
                        <td style={{ textAlign: 'right' }}>{share != null ? `${share}%` : '—'}</td>
                        <td style={{ textAlign: 'right' }}>{r.unitsSold || 0}</td>
                        <td style={{ textAlign: 'right' }}>
                          {r.sellThroughPct != null ? `${r.sellThroughPct}%` : <span className="muted">{NO_DATA}</span>}
                        </td>
                        <td style={{ textAlign: 'right' }}>{r.products || 0}</td>
                        <td style={{ textAlign: 'right' }}>{r.lowStock || 0}</td>
                        <td style={{ textAlign: 'right' }}>{r.outOfStock || 0}</td>
                        <td><RelativeBar pct={relative} /></td>
                      </>
                    ) : (
                      <>
                        <td colSpan={7} className="muted" style={{ textAlign: 'right' }}>{NO_DATA}</td>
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
                <td style={{ textAlign: 'right' }}><strong>{formatCurrency(totalStockValue)}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>100%</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{unitsSold}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{pctText(totals.sellThroughPct)}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{totals.products || 0}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{lowStock}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{outOfStock}</strong></td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="muted osv-footnote">
          Active branches with no stock show ₱0.00 / 0. Low stock includes Critical.
        </p>
      </ReportCard>

      <div className="osv-row osv-row--even">
        <ReportCard title="Branch concentration">
          {concentration ? (
            <>
              <dl className="osv-dl">
                <dt>Largest stock branch</dt>
                <dd>{concentration.top.branchName} · {formatShare(concentration.topShare * 100)}</dd>
                <dt>Gap to second branch</dt>
                <dd>{concentration.gap != null ? formatCurrency(concentration.gap) : 'No second branch'}</dd>
                <dt>
                  Concentration index
                  <InfoTip
                    label="About the concentration index"
                    text="Sum of each branch's squared share of stock value. It is 1 when one branch holds all stock and falls toward 1 divided by the number of branches when stock is even."
                  />
                </dt>
                <dd>{concentration.hhi.toFixed(2)}</dd>
                <dt>Even-split index</dt>
                <dd>{concentration.evenHhi.toFixed(2)}</dd>
              </dl>
              <DescriptiveCallout
                text={concentration.count === 1
                  ? `All stock value sits in one branch, ${concentration.top.branchName}.`
                  : `${concentration.top.branchName} holds ${formatShare(concentration.topShare * 100)} of stock value, ${formatCurrency(concentration.gap)} ahead of ${concentration.second.branchName}. Concentration index ${concentration.hhi.toFixed(2)} (${concentration.evenHhi.toFixed(2)} would be perfectly even for ${concentration.count} branches).`}
              />
            </>
          ) : (
            <p className="muted osv-footnote">No stock value recorded across branches.</p>
          )}
        </ReportCard>

        <ReportCard title="Stock value by category">
          <CategoryMixBlock data={categories} />
        </ReportCard>
      </div>
    </div>
  );
}

function CategoryMixBlock({ data }) {
  const rows = (data || []).filter((r) => (Number(r.amount) || 0) > 0);
  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  if (!rows.length || total <= 0) {
    return (
      <>
        <ChartEmpty />
        <DescriptiveCallout
          text={buildInventoryCategoryChartNarrative({ byCategory: data || [] })}
          empty
        />
      </>
    );
  }
  const percents = legendPercents(rows.map((r) => r.amount));
  const colors = [NAVY, AMBER, SLATE, '#94a3b8', '#0f766e', '#b45309'];
  return (
    <>
      <ShareBar
        label={`Share of stock value by category: ${rows.map((r, i) => `${r.name} ${percents[i]}%`).join(', ')}`}
        segments={rows.map((r, i) => ({
          key: r.name || String(i),
          name: r.name || 'Other',
          value: Number(r.amount) || 0,
          color: colors[i % colors.length],
        }))}
      />
      <table className="corvex-table osv-mix">
        <thead>
          <tr className="osv-mix__head">
            <th>Category</th>
            <th style={{ textAlign: 'right' }}>Stock value</th>
            <th style={{ textAlign: 'right' }}>Share</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.name || i} className="osv-mix__row">
              <td>
                <span className="osv-swatch" style={{ background: colors[i % colors.length] }} aria-hidden="true" />
                {r.name || 'Other'}
              </td>
              <td style={{ textAlign: 'right' }}>{formatCurrency(r.amount)}</td>
              <td style={{ textAlign: 'right' }}>{percents[i]}%</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="osv-mix__row">
            <td><strong>Total</strong></td>
            <td style={{ textAlign: 'right' }}><strong>{formatCurrency(total)}</strong></td>
            <td style={{ textAlign: 'right' }}><strong>100%</strong></td>
          </tr>
        </tfoot>
      </table>
      <DescriptiveCallout
        text={buildInventoryCategoryChartNarrative({ byCategory: data || [] })}
      />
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
