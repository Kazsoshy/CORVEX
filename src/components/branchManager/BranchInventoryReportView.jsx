import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatCurrency } from '../../utils/formatters.js';
import { usePagination } from '../../hooks/usePagination.js';
import { EmptyState } from '../shared/EmptyState.jsx';
import { InfoTip } from '../shared/InfoTip.jsx';
import { Pagination } from '../shared/Pagination.jsx';
import { StatusBadge } from '../StatusBadge.jsx';
import './BranchCollectionReportView.css';

const MOVEMENT_FILTERS = [
  { key: 'all', label: 'All SKUs' },
  { key: 'attention', label: 'Needs attention' },
  { key: 'sold', label: 'Sold in period' },
  { key: 'zero-sale', label: 'On hand, no sales' },
];

function isAttentionStatus(status) {
  const s = String(status || '').toLowerCase();
  return s.includes('out') || s.includes('low') || s.includes('critical');
}

function isZeroSaleWithStock(item) {
  return (Number(item.available_stock) || 0) > 0 && (Number(item.unitsSold) || 0) <= 0;
}

const STATUS_COLORS = {
  Sufficient: '#153450',
  Low: '#d97706',
  'Out of stock': '#b91c1c',
};

function compactPeso(value) {
  const n = Number(value) || 0;
  if (n === 0) return '0';
  if (Math.abs(n) >= 1_000_000) return `₱${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (Math.abs(n) >= 1_000) return `₱${Math.round(n / 1_000)}k`;
  return `₱${Math.round(n)}`;
}

function compactWholePeso(value) {
  const n = Number(value) || 0;
  return `₱${Math.round(n).toLocaleString('en-PH')}`;
}

function formatPct(num, den, decimals = 1) {
  if (!den || den <= 0) return 0;
  return Number(((num / den) * 100).toFixed(decimals));
}

function buildInventoryWhatHappened({
  stockValue,
  avgStockValuePerSku,
  unitsSold,
  sellThroughPct,
  sufficient,
  low,
  outOfStock,
  totalSkus,
  byCategory,
  items,
}) {
  const list = [];

  if (totalSkus > 0) {
    list.push(
      `${formatCurrency(stockValue)} in stock value across ${totalSkus} monitored ${totalSkus === 1 ? 'SKU' : 'SKUs'}, averaging ${formatCurrency(avgStockValuePerSku)} per SKU.`
    );
  } else {
    list.push('No monitored stock products were found for this branch.');
  }

  if (unitsSold > 0) {
    const stText = sellThroughPct != null ? ` (${sellThroughPct}% sell-through rate)` : '';
    list.push(`${unitsSold} ${unitsSold === 1 ? 'unit' : 'units'} sold in this period${stText}.`);
  } else {
    list.push('No product units were sold in this period.');
  }

  if (totalSkus > 0) {
    list.push(
      `Stock health: ${sufficient} sufficient, ${low} low or critical, and ${outOfStock} out of stock.`
    );
  }

  const activeCats = byCategory.filter((c) => (Number(c.amount) || 0) > 0);
  if (activeCats.length > 0 && stockValue > 0) {
    const topCat = [...activeCats].sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0))[0];
    const share = formatPct(Number(topCat.amount) || 0, stockValue, 1);
    list.push(
      `${topCat.name} holds the largest share of stock value at ${formatCurrency(topCat.amount)} (${share}%).`
    );
  }

  const moving = [...items]
    .filter((i) => (Number(i.unitsSold) || 0) > 0)
    .sort((a, b) => (Number(b.revenue) || 0) - (Number(a.revenue) || 0));
  if (moving.length > 0) {
    const top = moving[0];
    list.push(
      `Top mover: ${top.product_name} with ${top.unitsSold} ${top.unitsSold === 1 ? 'unit' : 'units'} sold (${formatCurrency(top.revenue || 0)}).`
    );
  }

  return list;
}

function buildInventoryWhatToDo({
  stockValue,
  unitsSold,
  sellThroughPct,
  low,
  outOfStock,
  byCategory,
  items,
}) {
  const actions = [];

  if (outOfStock > 0) {
    const oosNames = items
      .filter((i) => String(i.status || '').toLowerCase().includes('out') || Number(i.available_stock) <= 0)
      .slice(0, 3)
      .map((i) => i.product_name);
    const sample = oosNames.length ? ` (${oosNames.join(', ')}${outOfStock > oosNames.length ? ', …' : ''})` : '';
    actions.push({
      id: 'restock-oos',
      level: 'priority',
      badge: 'Priority',
      title: `Restock ${outOfStock} out-of-stock ${outOfStock === 1 ? 'SKU' : 'SKUs'}`,
      desc: `Zero units available${sample}. Submit a restock request or check other branches for a transfer.`,
    });
  }

  if (low > 0) {
    const lowNames = items
      .filter((i) => {
        const s = String(i.status || '').toLowerCase();
        return s.includes('low') || s.includes('critical');
      })
      .slice(0, 3)
      .map((i) => i.product_name);
    const sample = lowNames.length ? ` (${lowNames.join(', ')}${low > lowNames.length ? ', …' : ''})` : '';
    actions.push({
      id: 'replenish-low',
      level: 'priority',
      badge: 'Priority',
      title: `Replenish ${low} low-stock ${low === 1 ? 'SKU' : 'SKUs'}`,
      desc: `Running close to reorder levels${sample}. Plan replenishment before they stock out.`,
    });
  }

  const activeCats = byCategory.filter((c) => (Number(c.amount) || 0) > 0);
  if (activeCats.length >= 2 && stockValue > 0) {
    const topCat = [...activeCats].sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0))[0];
    const share = formatPct(Number(topCat.amount) || 0, stockValue, 1);
    if (share >= 50) {
      actions.push({
        id: 'category-concentration',
        level: 'review',
        badge: 'Review',
        title: `Review stock concentration in ${topCat.name}`,
        desc: `${share}% of branch stock value sits in one category. Verify turnover matches inventory investment.`,
      });
    }
  }

  const slowMovers = items.filter((i) => (Number(i.available_stock) || 0) > 0 && (Number(i.unitsSold) || 0) <= 0);
  if (slowMovers.length > 0 && unitsSold > 0) {
    actions.push({
      id: 'slow-movers',
      level: 'review',
      badge: 'Review',
      title: `Check ${slowMovers.length} slow-moving ${slowMovers.length === 1 ? 'SKU' : 'SKUs'}`,
      desc: 'These items have stock on hand but zero units sold in this period. Highlight them to sales agents.',
    });
  }

  if (sellThroughPct != null && sellThroughPct < 10 && unitsSold > 0) {
    actions.push({
      id: 'low-sell-through',
      level: 'later',
      badge: 'Later',
      title: `Monitor low sell-through (${sellThroughPct}%)`,
      desc: 'On-hand stock is high relative to units sold in this window. Avoid over-ordering until turnover improves.',
    });
  }

  if (!actions.length) {
    actions.push({
      id: 'healthy-stock',
      level: 'later',
      badge: 'Later',
      title: 'Inventory levels are healthy',
      desc: 'All monitored SKUs are sufficiently stocked with no stockouts or low-stock alerts.',
    });
  }

  return actions;
}

export default function BranchInventoryReportView({
  data,
  canPickBranch = false,
  onOpenInventory,
}) {
  const [movementFilter, setMovementFilter] = useState('all');
  const stockValue = Number(data?.stockValue) || 0;
  const unitsSold = Number(data?.unitsSold) || 0;
  const avgStockValuePerSku = Number(data?.avgStockValuePerSku) || 0;
  const sellThroughPct = data?.sellThroughPct ?? null;
  const sufficient = Number(data?.statusDonut?.sufficient) || 0;
  const low = Number(data?.statusDonut?.low) || 0;
  const outOfStock = Number(data?.outOfStock ?? data?.statusDonut?.outOfStock ?? data?.summary?.outOfStock) || 0;
  const totalSkus = sufficient + low + outOfStock;
  const healthyPct = totalSkus > 0 ? formatPct(sufficient, totalSkus, 1) : 0;

  const byCategory = useMemo(() => data?.stockValueByCategory || [], [data?.stockValueByCategory]);
  const items = useMemo(() => data?.items || data?.lowStockItems || [], [data?.items, data?.lowStockItems]);

  const analysisCounts = useMemo(() => {
    let attention = 0;
    let sold = 0;
    let zeroSale = 0;
    for (const item of items) {
      if (isAttentionStatus(item.status) || Number(item.available_stock) <= 0) attention += 1;
      if ((Number(item.unitsSold) || 0) > 0) sold += 1;
      if (isZeroSaleWithStock(item)) zeroSale += 1;
    }
    return { attention, sold, zeroSale };
  }, [items]);

  const topByUnitsSold = useMemo(() => {
    return [...items]
      .filter((i) => (Number(i.unitsSold) || 0) > 0)
      .sort((a, b) => (Number(b.unitsSold) || 0) - (Number(a.unitsSold) || 0)
        || (Number(b.revenue) || 0) - (Number(a.revenue) || 0))
      .slice(0, 5);
  }, [items]);

  const statusRows = useMemo(
    () => [
      { name: 'Sufficient', value: sufficient },
      { name: 'Low', value: low },
      { name: 'Out of stock', value: outOfStock },
    ],
    [sufficient, low, outOfStock]
  );

  const nonZeroStatus = useMemo(
    () => statusRows.filter((r) => r.value > 0),
    [statusRows]
  );

  const whatHappened = useMemo(
    () => buildInventoryWhatHappened({
      stockValue,
      avgStockValuePerSku,
      unitsSold,
      sellThroughPct,
      sufficient,
      low,
      outOfStock,
      totalSkus,
      byCategory,
      items,
    }),
    [stockValue, avgStockValuePerSku, unitsSold, sellThroughPct, sufficient, low, outOfStock, totalSkus, byCategory, items]
  );

  const whatToDo = useMemo(
    () => buildInventoryWhatToDo({
      stockValue,
      unitsSold,
      sellThroughPct,
      low,
      outOfStock,
      byCategory,
      items,
    }),
    [stockValue, unitsSold, sellThroughPct, low, outOfStock, byCategory, items]
  );

  const categoryChartData = useMemo(() => {
    const sorted = [...byCategory].sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0));
    const maxAmt = sorted.length ? Number(sorted[0].amount) || 0 : 0;
    return sorted.map((c) => ({
      ...c,
      _isPeak: maxAmt > 0 && Number(c.amount) === maxAmt,
      _label: (Number(c.amount) || 0) > 0 ? compactWholePeso(c.amount) : '',
    }));
  }, [byCategory]);

  const sortedItems = useMemo(() => {
    const filtered = items.filter((item) => {
      if (movementFilter === 'attention') {
        return isAttentionStatus(item.status) || Number(item.available_stock) <= 0;
      }
      if (movementFilter === 'sold') return (Number(item.unitsSold) || 0) > 0;
      if (movementFilter === 'zero-sale') return isZeroSaleWithStock(item);
      return true;
    });
    return filtered.sort((a, b) => (Number(b.revenue) || 0) - (Number(a.revenue) || 0)
      || (Number(b.unitsSold) || 0) - (Number(a.unitsSold) || 0));
  }, [items, movementFilter]);

  const maxItemRev = useMemo(
    () => sortedItems.reduce((m, i) => Math.max(m, Number(i.revenue) || 0), 0),
    [sortedItems]
  );

  const pageInventory = usePagination(sortedItems, {
    pageSize: 10,
    resetKey: movementFilter,
  });

  return (
    <div className="bcr-root">
      {/* Top KPI Strip */}
      <section className="bcr-card" aria-label="Inventory summary">
        <div className="bcr-kpi-grid">
          <div className="bcr-kpi-cell">
            <span className="bcr-kpi-label">
              Total stock value
              <InfoTip
                label="About total stock value"
                text="Sum of (available stock × unit price) across all monitored SKUs currently in this branch."
              />
            </span>
            <span className="bcr-kpi-value">{formatCurrency(stockValue)}</span>
            <span className="bcr-kpi-meta">avg {formatCurrency(avgStockValuePerSku)} / SKU</span>
          </div>

          <div className="bcr-kpi-cell">
            <span className="bcr-kpi-label">
              Units sold
              <InfoTip
                label="About units sold and sell-through"
                text="Total units sold from Confirmed invoices in the selected range. Sell-through = units sold ÷ (units sold + units on hand)."
              />
            </span>
            <span className="bcr-kpi-value">{unitsSold}</span>
            <span className="bcr-kpi-meta">
              {sellThroughPct != null ? `${sellThroughPct}% sell-through rate` : 'no sales in range'}
            </span>
          </div>

          <div className="bcr-kpi-cell">
            <span className="bcr-kpi-label">
              Healthy stock
              <InfoTip
                label="About healthy stock"
                text="Count and percentage of monitored branch SKUs currently above their reorder level (Sufficient status)."
              />
            </span>
            <span className="bcr-kpi-value">
              {sufficient} / {totalSkus}
            </span>
            {totalSkus > 0 ? (
              <div className="bcr-kpi-bar" title={`${healthyPct}% of SKUs are sufficiently stocked`}>
                <div className="bcr-kpi-bar-fill" style={{ width: `${healthyPct}%` }} />
              </div>
            ) : null}
            <span className="bcr-kpi-meta">{healthyPct}% sufficient SKUs</span>
          </div>

          <div className="bcr-kpi-cell">
            <span className="bcr-kpi-label">
              Stock alerts
              <InfoTip
                placement="end"
                label="About stock alerts"
                text="SKUs currently at 0 units (Out of stock) or at/below reorder level (Low, including Critical)."
              />
            </span>
            <span
              className="bcr-kpi-value"
              style={{ color: outOfStock > 0 ? '#b91c1c' : low > 0 ? '#b45309' : '#047857' }}
            >
              {outOfStock} out · {low} low
            </span>
            <span className="bcr-kpi-meta">
              {outOfStock === 0 && low === 0 ? 'All SKUs above reorder' : 'Low includes critical'}
            </span>
          </div>
        </div>
        {data?.rangeNote ? (
          <p className="bcr-chart-footnote" style={{ marginTop: '0.75rem' }}>{data.rangeNote}</p>
        ) : null}
      </section>

      {/* What happened / What to do */}
      <div className="bcr-two-col">
        <section className="bcr-card" aria-label="What happened">
          <div className="bcr-card-head">
            <h3 className="bcr-card-title">What happened</h3>
          </div>
          <ul className="bcr-bullets">
            {whatHappened.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </section>

        <section className="bcr-card" aria-label="What to do">
          <div className="bcr-card-head">
            <h3 className="bcr-card-title">What to do</h3>
          </div>
          <ul className="bcr-actions">
            {whatToDo.map((act) => (
              <li key={act.id} className="bcr-action-item">
                <span className={`bcr-action-dot bcr-action-dot--${act.level}`} aria-hidden="true" />
                <div className="bcr-action-body">
                  <div className="bcr-action-head">
                    <span className="bcr-action-title">{act.title}</span>
                    <span className={`bcr-pill bcr-pill--${act.level}`}>{act.badge}</span>
                  </div>
                  <p className="bcr-action-desc">{act.desc}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>

      {/* Charts row */}
      <div className="bcr-charts-row">
        <section className="bcr-card" aria-label="Stock value by category">
          <div className="bcr-card-head">
            <h3 className="bcr-card-title">
              Stock value by category
              <InfoTip
                label="About stock value by category"
                text="Current on-hand stock valuation (available stock × unit price) grouped by product category."
              />
            </h3>
          </div>
          {!categoryChartData.length || categoryChartData.every((c) => (Number(c.amount) || 0) <= 0) ? (
            <EmptyState title="No category value" description="No stock valuation data for this branch." />
          ) : (
            <div className="bcr-chart-wrap">
              <ResponsiveContainer>
                <BarChart data={categoryChartData} margin={{ top: 20, right: 10, left: 0, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                  <XAxis
                    dataKey="name"
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    tickLine={false}
                    axisLine={{ stroke: '#e2e8f0' }}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={compactPeso}
                    domain={[0, 'auto']}
                    allowDecimals={false}
                    width={52}
                  />
                  <Tooltip
                    formatter={(v) => [formatCurrency(v), 'Stock value']}
                    cursor={{ fill: 'rgba(21, 52, 80, 0.05)' }}
                  />
                  <Bar dataKey="amount" name="Stock value" maxBarSize={48} radius={[4, 4, 0, 0]}>
                    {categoryChartData.map((entry, idx) => (
                      <Cell key={entry.name || idx} fill={entry._isPeak ? '#153450' : '#6C8AA6'} />
                    ))}
                    <LabelList
                      dataKey="_label"
                      position="top"
                      offset={6}
                      style={{ fontSize: 11, fontWeight: 600, fill: '#153450' }}
                    />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        <section className="bcr-card" aria-label="Stock status">
          <div className="bcr-card-head">
            <h3 className="bcr-card-title">
              Stock status
              <InfoTip
                placement="end"
                label="About stock status"
                text="Distribution of monitored branch SKUs by current stock health: Sufficient, Low (includes Critical), and Out of stock."
              />
            </h3>
          </div>
          {totalSkus <= 0 ? (
            <EmptyState title="No products" description="No monitored stock products for this branch." />
          ) : (
            <>
              <div className="bcr-donut-wrap">
                <ResponsiveContainer width="100%" height={175}>
                  <PieChart>
                    <Pie
                      data={nonZeroStatus}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={52}
                      outerRadius={72}
                      paddingAngle={nonZeroStatus.length > 1 ? 2 : 0}
                      stroke="none"
                    >
                      {nonZeroStatus.map((entry) => (
                        <Cell key={entry.name} fill={STATUS_COLORS[entry.name] || '#153450'} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(v) => [`${v} SKUs`, 'Count']} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="bcr-donut-center">
                  <span className="bcr-donut-center-label">Products</span>
                  <span className="bcr-donut-center-val">{totalSkus}</span>
                </div>
              </div>
              <ul className="bcr-method-list">
                {statusRows.map((row) => {
                  const pct = totalSkus > 0 ? Math.round((row.value / totalSkus) * 100) : 0;
                  return (
                    <li key={row.name} className="bcr-method-row">
                      <span
                        className="bcr-method-swatch"
                        style={{ backgroundColor: STATUS_COLORS[row.name] || '#153450' }}
                      />
                      <span className="bcr-method-name">{row.name}</span>
                      <span className="bcr-method-amt">{row.value}</span>
                      <span className="bcr-method-pct">{pct}%</span>
                    </li>
                  );
                })}
              </ul>
              <p className="bcr-chart-footnote">Low includes Critical.</p>
            </>
          )}
        </section>
      </div>

      {/* Inventory analysis from existing status / sell-through / movement figures */}
      {canPickBranch ? null : (
        <section className="bcr-card" aria-label="Inventory analysis">
          <div className="bcr-card-head">
            <h3 className="bcr-card-title">
              Inventory analysis
              <InfoTip
                label="About inventory analysis"
                text="Uses existing stock status bands (Sufficient / Low / Critical / Out), sell-through, and Confirmed invoice units sold in this period. No separate fast-mover or excess-stock company thresholds."
              />
            </h3>
            <span className="bcr-card-sub">
              {sellThroughPct != null ? `${sellThroughPct}% sell-through` : 'No sell-through in range'}
            </span>
          </div>
          <div className="map-standing-chips" role="group" aria-label="Analysis summary" style={{ marginBottom: 12 }}>
            <button
              type="button"
              className="map-standing-chip"
              onClick={() => setMovementFilter('attention')}
            >
              Needs replenishment
              <em>{analysisCounts.attention}</em>
            </button>
            <button
              type="button"
              className="map-standing-chip"
              onClick={() => setMovementFilter('sold')}
            >
              Sold in period
              <em>{analysisCounts.sold}</em>
            </button>
            <button
              type="button"
              className="map-standing-chip"
              onClick={() => setMovementFilter('zero-sale')}
            >
              On hand, no sales
              <em>{analysisCounts.zeroSale}</em>
            </button>
          </div>
          {topByUnitsSold.length ? (
            <>
              <h4 className="bcr-card-title" style={{ fontSize: '0.9rem', margin: '0 0 8px' }}>
                Highest units sold (period)
              </h4>
              <ul className="bcr-method-list" style={{ marginBottom: 4 }}>
                {topByUnitsSold.map((item) => (
                  <li key={`top-${item.sku || item.product_name}`} className="bcr-method-row">
                    <span className="bcr-method-name">{item.product_name}</span>
                    <span className="bcr-method-amt">{item.unitsSold} units</span>
                    <span className="bcr-method-pct">{formatCurrency(item.revenue || 0)}</span>
                  </li>
                ))}
              </ul>
              <p className="bcr-chart-footnote">
                Ranked by units sold from Confirmed invoices in this period. Not a separate product class.
              </p>
            </>
          ) : (
            <EmptyState
              title="No sales movement"
              description="No Confirmed invoice units were sold in this period for monitored SKUs."
            />
          )}
        </section>
      )}

      {/* Product movement */}
      {canPickBranch ? null : (
        <section className="bcr-card" aria-label="Product movement">
          <div className="bcr-card-head">
            <h3 className="bcr-card-title">
              Units sold (period)
              <InfoTip
                label="About units sold"
                text="Confirmed invoice line quantities in the selected period — not the warehouse stock_movements ledger (restock / transfer / adjustment)."
              />
            </h3>
          </div>
          <div
            className="segmented-control"
            role="group"
            aria-label="Product movement filter"
            style={{ marginBottom: 12, flexWrap: 'wrap' }}
          >
            {MOVEMENT_FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                className={movementFilter === f.key ? 'segment active' : 'segment'}
                onClick={() => setMovementFilter(f.key)}
              >
                {f.label}
                {f.key === 'attention' ? ` (${analysisCounts.attention})` : ''}
                {f.key === 'sold' ? ` (${analysisCounts.sold})` : ''}
                {f.key === 'zero-sale' ? ` (${analysisCounts.zeroSale})` : ''}
              </button>
            ))}
          </div>
          {!sortedItems.length ? (
            <EmptyState
              title={movementFilter === 'all' ? 'No inventory' : 'No matching SKUs'}
              description={movementFilter === 'all'
                ? 'No monitored stock products for this branch.'
                : 'No products match this movement filter for the selected period.'}
            />
          ) : (
            <>
              <div className="bcr-table-scroll" role="region" aria-label="Product movement table" tabIndex={0}>
                <table className="bcr-agents-table">
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th>Category</th>
                      <th>Units sold</th>
                      <th>Revenue</th>
                      <th>On hand</th>
                      <th>Status</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {pageInventory.paginatedData.map((item) => {
                      const rev = Number(item.revenue) || 0;
                      const barWidth = maxItemRev > 0 ? (rev / maxItemRev) * 100 : 0;
                      return (
                        <tr key={`${item.sku}-${item.productId || item.product_name}`}>
                          <td>
                            <strong>{item.product_name}</strong>
                            {item.sku ? <div className="bcr-agent-rev-share">{item.sku}</div> : null}
                          </td>
                          <td>{item.category || '—'}</td>
                          <td style={{ fontVariantNumeric: 'tabular-nums' }}>{item.unitsSold || 0}</td>
                          <td>
                            <div className="bcr-agent-rev-cell" style={{ minWidth: 130 }}>
                              <span className="bcr-agent-rev-amt">{formatCurrency(rev)}</span>
                              <div className="bcr-collector-track">
                                <div className="bcr-collector-fill" style={{ width: `${barWidth}%` }} />
                              </div>
                            </div>
                          </td>
                          <td style={{ fontVariantNumeric: 'tabular-nums' }}>{item.available_stock}</td>
                          <td><StatusBadge status={item.status} /></td>
                          <td>
                            <button
                              type="button"
                              className="bcr-link-btn"
                              onClick={() => onOpenInventory && onOpenInventory()}
                            >
                              Open inventory
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <Pagination {...pageInventory} />
            </>
          )}
        </section>
      )}
    </div>
  );
}
