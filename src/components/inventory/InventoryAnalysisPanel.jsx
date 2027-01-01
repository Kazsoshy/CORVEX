import { useCallback, useEffect, useMemo, useState } from 'react';
import { getReportInventoryAnalysis } from '../../api/reportsService.js';
import { fetchInventoryBranches } from '../../api/inventoryService.js';
import { getPresetDateRange } from '../../utils/analyticsDateRange.js';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import { DateRangePopover, REPORTS_RANGE_PRESETS } from '../shared/DateRangePopover.jsx';
import { EmptyState } from '../shared/EmptyState.jsx';
import { InfoTip } from '../shared/InfoTip.jsx';
import { LoadingState } from '../shared/LoadingState.jsx';
import { StatusBadge } from '../StatusBadge.jsx';
import { NavIcon } from '../../navIcons';

function AnalysisTable({ columns, rows, emptyTitle, emptyDescription }) {
  if (!rows.length) {
    return <EmptyState compact title={emptyTitle} description={emptyDescription} />;
  }
  return (
    <div className="corvex-table-wrapper" role="region" tabIndex={0}>
      <table className="corvex-table">
        <thead>
          <tr>
            {columns.map((col) => (
              <th key={col.key} style={col.align === 'right' ? { textAlign: 'right' } : undefined}>
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              {columns.map((col) => (
                <td key={col.key} style={col.align === 'right' ? { textAlign: 'right' } : undefined}>
                  {col.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function InventoryAnalysisPanel({
  showToast,
  canPickBranch = false,
  ownBranchName = '',
  initialBranchId = '',
}) {
  const initialRange = getPresetDateRange('this_month');
  const [preset, setPreset] = useState('this_month');
  const [from, setFrom] = useState(initialRange.startDate);
  const [to, setTo] = useState(initialRange.endDate);
  const [branchId, setBranchId] = useState(initialBranchId ? String(initialBranchId) : '');
  const [category, setCategory] = useState('All');
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [branches, setBranches] = useState([]);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [questionId, setQuestionId] = useState('lowest');

  useEffect(() => {
    if (!canPickBranch) return undefined;
    let cancelled = false;
    fetchInventoryBranches().then((res) => {
      if (!cancelled && res?.success) setBranches(res.data || []);
    });
    return () => { cancelled = true; };
  }, [canPickBranch]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    const res = await getReportInventoryAnalysis({
      from,
      to,
      preset,
      ...(canPickBranch && branchId ? { branch_id: branchId } : {}),
      ...(category !== 'All' ? { category } : {}),
      ...(appliedSearch ? { search: appliedSearch } : {}),
    });
    if (!res.success) {
      setData(null);
      setError(res.message || 'Failed to load inventory analysis.');
      showToast?.(res.message || 'Failed to load inventory analysis.', 'error');
    } else {
      setData(res.data);
    }
    setLoading(false);
  }, [from, to, preset, canPickBranch, branchId, category, appliedSearch, showToast]);

  useEffect(() => {
    load();
  }, [load]);

  const availability = data?.availability || {};
  const selectedQuestion = useMemo(
    () => (data?.questions || []).find((item) => item.id === questionId) || data?.questions?.[0],
    [data?.questions, questionId],
  );
  const scopeLabel = canPickBranch
    ? (branches.find((b) => String(b.branch_id) === String(branchId))?.branch_name || 'All authorized branches')
    : (ownBranchName || 'Your branch');

  const productColumns = [
    { key: 'product', label: 'Product', render: (row) => (
      <>
        <strong>{row.product_name}</strong>
        <div className="muted" style={{ fontSize: '0.75rem' }}>{row.sku || ''}</div>
      </>
    ) },
    { key: 'branch', label: 'Branch', render: (row) => row.branchName },
    { key: 'onHand', label: 'On hand', align: 'right', render: (row) => row.available_stock },
    { key: 'available', label: 'Available', align: 'right', render: (row) => row.available ?? row.available_stock },
    { key: 'sold', label: 'Sold', align: 'right', render: (row) => row.unitsSold },
    { key: 'status', label: 'Status', render: (row) => <StatusBadge status={row.status} /> },
  ];

  if (loading && !data) {
    return <LoadingState message="Loading inventory analysis…" />;
  }
  if (error && !data) {
    return (
      <EmptyState
        title="Inventory analysis unavailable"
        description={error}
        actionLabel="Retry"
        onAction={() => load()}
      />
    );
  }

  return (
    <div className="inventory-analysis">
      <section className="panel content-panel">
        <div className="list-section-header" style={{ marginBottom: 12 }}>
          <div>
            <h3 style={{ margin: 0 }}>Inventory analysis</h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
              {scopeLabel}. Stock is current. Sales and movements follow the selected dates.
            </p>
          </div>
        </div>

        <div className="list-section-toolbar inventory-analysis-toolbar">
          <div className="list-section-controls inventory-analysis-filters">
            <div className="search-bar">
              <NavIcon name="search" />
              <input
                className="search-input"
                type="search"
                placeholder="Search product, SKU, or branch"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') setAppliedSearch(search.trim());
                }}
                aria-label="Search inventory analysis"
              />
            </div>
            {canPickBranch ? (
              <select
                className="filter-select"
                value={branchId}
                onChange={(e) => setBranchId(e.target.value)}
                aria-label="Filter by branch"
              >
                <option value="">All branches</option>
                {branches.map((branch) => (
                  <option key={branch.branch_id} value={branch.branch_id}>{branch.branch_name}</option>
                ))}
              </select>
            ) : null}
            <select
              className="filter-select"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              aria-label="Filter by category"
            >
              <option value="All">All categories</option>
              {(data?.categories || []).map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
            <DateRangePopover
              buttonLabel={`${formatDisplayDate(from)} to ${formatDisplayDate(to)}`}
              preset={preset}
              from={from}
              to={to}
              presets={REPORTS_RANGE_PRESETS}
              onApply={({ preset: nextPreset, from: nextFrom, to: nextTo }) => {
                setPreset(nextPreset);
                setFrom(nextFrom);
                setTo(nextTo);
              }}
            />
            <button
              className="button secondary"
              type="button"
              onClick={() => setAppliedSearch(search.trim())}
            >
              Apply search
            </button>
          </div>
        </div>

        <dl className="inventory-analysis-metrics">
          <div>
            <dt>Units on hand</dt>
            <dd>{availability.unitsOnHand ?? 0}</dd>
          </div>
          <div>
            <dt>Available</dt>
            <dd>{availability.available ?? 0}</dd>
          </div>
          <div>
            <dt>Reserved</dt>
            <dd>{availability.reserved ?? 0}</dd>
          </div>
          <div>
            <dt>In transit</dt>
            <dd>{availability.inTransit ?? 0}</dd>
          </div>
          <div>
            <dt>Out of stock</dt>
            <dd>{availability.outOfStock ?? 0}</dd>
          </div>
          <div>
            <dt>Critical</dt>
            <dd>{availability.critical ?? 0}</dd>
          </div>
          <div>
            <dt>Low stock</dt>
            <dd>{availability.low ?? 0}</dd>
          </div>
          <div>
            <dt>No sales, still on hand</dt>
            <dd>{availability.possibleExcess ?? 0}</dd>
          </div>
          <div>
            <dt>
              Units sold
              <InfoTip
                label="About units sold"
                text="Confirmed invoice quantities in the selected period. This is demand, not remaining stock."
              />
            </dt>
            <dd>{availability.unitsSold ?? 0}</dd>
          </div>
          <div>
            <dt>
              Unit turnover
              <InfoTip label="About unit turnover" text={data?.notes?.turnover || ''} />
            </dt>
            <dd>{availability.unitSalesToOnHand == null ? '—' : `${availability.unitSalesToOnHand}x`}</dd>
          </div>
          <div>
            <dt>
              Out-of-stock share
              <InfoTip label="About out-of-stock share" text={data?.notes?.outOfStockShare || ''} />
            </dt>
            <dd>{availability.outOfStockSharePct == null ? '—' : `${availability.outOfStockSharePct}%`}</dd>
          </div>
          <div>
            <dt>
              Stock count accuracy
              <InfoTip label="About stock count accuracy" text={data?.notes?.countAccuracy || ''} />
            </dt>
            <dd>
              {availability.stockCountAccuracy?.accuracyPct == null
                ? 'No counts'
                : `${availability.stockCountAccuracy.accuracyPct}%`}
            </dd>
          </div>
        </dl>
        <p className="muted" style={{ margin: '8px 0 0', fontSize: '0.8rem' }}>
          {availability.sufficient ?? 0} sufficient.
          {' '}
          {availability.sellThroughPct == null
            ? 'Sell-through is not available for this filter.'
            : `Sell-through ${availability.sellThroughPct}% uses units sold divided by units sold plus units on hand.`}
        </p>
      </section>

      <section className="panel content-panel">
        <h3 style={{ marginTop: 0 }}>Lowest remaining stock</h3>
        <p className="muted" style={{ fontSize: '0.85rem' }}>
          Sorted by on-hand quantity. Immediate replenishment is Out of stock or Critical.
        </p>
        <AnalysisTable
          columns={productColumns}
          rows={(data?.lowestStock || []).map((row) => ({ ...row, key: `${row.branchId}-${row.productId}` }))}
          emptyTitle="No stock rows"
          emptyDescription="No products match these filters."
        />
      </section>

      <section className="panel content-panel">
        <h3 style={{ marginTop: 0 }}>Highest-selling products</h3>
        <p className="muted" style={{ fontSize: '0.85rem' }}>
          Ranked by Confirmed units sold in this period.{data?.buyers ? ' Buyer volume is listed separately below.' : ''}
        </p>
        <AnalysisTable
          columns={[
            ...productColumns,
            { key: 'turnover', label: 'Unit turnover', align: 'right', render: (row) => (row.unitSalesToOnHand == null ? '—' : `${row.unitSalesToOnHand}x`) },
            { key: 'cover', label: 'Days of cover', align: 'right', render: (row) => (row.daysOfCover == null ? 'No sales' : row.daysOfCover) },
          ]}
          rows={(data?.highestSelling || []).map((row) => ({ ...row, key: `sold-${row.branchId}-${row.productId}` }))}
          emptyTitle="No sales in this period"
          emptyDescription="No Confirmed invoice units were sold for the current filters."
        />
        {(data?.movement?.weeklySales || []).length ? (
          <AnalysisTable
            columns={[
              { key: 'week', label: 'Week starting', render: (row) => formatDisplayDate(row.weekStart) },
              { key: 'units', label: 'Units sold', align: 'right', render: (row) => row.unitsSold },
            ]}
            rows={data.movement.weeklySales.map((row) => ({ ...row, key: row.weekStart }))}
            emptyTitle="No weekly sales"
            emptyDescription="No Confirmed sales fell in this period."
          />
        ) : null}
      </section>

      <section className="panel content-panel">
        <h3 style={{ marginTop: 0 }}>Slow-moving and non-moving stock</h3>
        <p className="muted" style={{ fontSize: '0.85rem' }}>
          {data?.notes?.slowMoving}
        </p>
        <h4>Non-moving</h4>
        <AnalysisTable
          columns={productColumns}
          rows={(data?.nonMoving || []).map((row) => ({ ...row, key: `idle-${row.branchId}-${row.productId}` }))}
          emptyTitle="No non-moving stock"
          emptyDescription="Every stocked product in this filter had at least one Confirmed sale, or no stock is on hand."
        />
        <h4>Slow-moving</h4>
        <AnalysisTable
          columns={[
            ...productColumns,
            { key: 'cover', label: 'Days of cover', align: 'right', render: (row) => row.daysOfCover },
          ]}
          rows={(data?.slowMoving || []).map((row) => ({ ...row, key: `slow-${row.branchId}-${row.productId}` }))}
          emptyTitle="No slow-moving stock"
          emptyDescription="No stocked product has days of cover longer than this reporting period."
        />
      </section>

      <section className="panel content-panel">
        <h3 style={{ marginTop: 0 }}>Inventory movement</h3>
        <p className="muted" style={{ fontSize: '0.85rem' }}>
          {data?.notes?.movementPeriod} Sales demand is not taken from this ledger.
        </p>
        <AnalysisTable
          columns={[
            { key: 'type', label: 'Movement type', render: (row) => row.type },
            { key: 'rows', label: 'Rows', align: 'right', render: (row) => row.rows },
            { key: 'qty', label: 'Quantity', align: 'right', render: (row) => row.quantity },
          ]}
          rows={(data?.movement?.byType || []).map((row) => ({ ...row, key: row.type }))}
          emptyTitle="No stock movements"
          emptyDescription="No restock, transfer, sale deduction, or adjustment rows fall in this period."
        />
      </section>

      {data?.buyers ? (
      <section className="panel content-panel">
        <h3 style={{ marginTop: 0 }}>Buyer volume</h3>
        <p className="muted" style={{ fontSize: '0.85rem' }}>
          Customers ranked by Confirmed units purchased. This is not warehouse stock.
        </p>
        <div className="inventory-analysis-split">
          <div>
            <h4>Highest-volume buyers</h4>
            <AnalysisTable
              columns={[
                { key: 'name', label: 'Customer', render: (row) => row.customerName },
                { key: 'branch', label: 'Branch', render: (row) => row.branchName },
                { key: 'units', label: 'Units', align: 'right', render: (row) => row.unitsBought },
                { key: 'rev', label: 'Revenue', align: 'right', render: (row) => formatCurrency(row.revenue) },
              ]}
              rows={(data?.buyers?.highest || []).map((row) => ({ ...row, key: `hi-${row.customerId}` }))}
              emptyTitle="No buyers"
              emptyDescription="No Confirmed customer purchases match this period."
            />
          </div>
          <div>
            <h4>Lowest-volume buyers</h4>
            <AnalysisTable
              columns={[
                { key: 'name', label: 'Customer', render: (row) => row.customerName },
                { key: 'branch', label: 'Branch', render: (row) => row.branchName },
                { key: 'units', label: 'Units', align: 'right', render: (row) => row.unitsBought },
                { key: 'inv', label: 'Invoices', align: 'right', render: (row) => row.invoices },
              ]}
              rows={(data?.buyers?.lowest || []).map((row) => ({ ...row, key: `lo-${row.customerId}` }))}
              emptyTitle="No buyers"
              emptyDescription="No Confirmed customer purchases match this period."
            />
          </div>
        </div>
      </section>
      ) : null}

      <section className="panel content-panel">
        <h3 style={{ marginTop: 0 }}>Demand and remaining stock</h3>
        <p className="muted" style={{ fontSize: '0.85rem' }}>
          Products whose Confirmed units sold in this period are higher than units still on hand.
        </p>
        <AnalysisTable
          columns={productColumns}
          rows={(data?.demandGaps || []).map((row) => ({ ...row, key: `gap-${row.branchId}-${row.productId}` }))}
          emptyTitle="No demand gap"
          emptyDescription="No product sold more units in this period than it currently has on hand."
        />
      </section>

      {data?.orgWide ? (
        <section className="panel content-panel">
          <h3 style={{ marginTop: 0 }}>Branch comparison</h3>
          <AnalysisTable
            columns={[
              { key: 'branch', label: 'Branch', render: (row) => row.branchName },
              { key: 'onHand', label: 'On hand', align: 'right', render: (row) => row.unitsOnHand },
              { key: 'sold', label: 'Sold', align: 'right', render: (row) => row.unitsSold },
              { key: 'out', label: 'Out', align: 'right', render: (row) => row.outOfStock },
              { key: 'crit', label: 'Critical', align: 'right', render: (row) => row.critical },
              { key: 'idle', label: 'No sales', align: 'right', render: (row) => row.nonMoving },
              ...(canPickBranch ? [{ key: 'inspect', label: '', render: (row) => (row.branchId ? (
                <button type="button" className="button secondary" onClick={() => setBranchId(String(row.branchId))}>
                  Inspect
                </button>
              ) : null) }] : []),
            ]}
            rows={(data?.byBranch || []).map((row) => ({ ...row, key: row.branchId || row.branchName }))}
            emptyTitle="No branch rows"
            emptyDescription="No branch stock matches these filters."
          />
        </section>
      ) : null}

      <section className="panel content-panel">
        <h3 style={{ marginTop: 0 }}>Sales concentration</h3>
        <p className="muted" style={{ fontSize: '0.85rem' }}>{data?.notes?.abc}</p>
        <AnalysisTable
          columns={[
            { key: 'class', label: 'Class', render: (row) => row.abcClass },
            { key: 'product', label: 'Product', render: (row) => row.product_name },
            { key: 'branch', label: 'Branch', render: (row) => row.branchName },
            { key: 'rev', label: 'Revenue', align: 'right', render: (row) => formatCurrency(row.revenue) },
            { key: 'share', label: 'Cumulative', align: 'right', render: (row) => `${row.cumulativeSharePct}%` },
          ]}
          rows={(data?.abc || []).map((row) => ({ ...row, key: `abc-${row.branchId}-${row.productId}` }))}
          emptyTitle="No sales revenue"
          emptyDescription="ABC classes need Confirmed sales revenue in this period."
        />
      </section>

      <section className="panel content-panel">
        <h3 style={{ marginTop: 0 }}>Recommended next checks</h3>
        <ul className="inventory-analysis-recs">
          {(data?.recommendations || []).map((item) => (
            <li key={item.id}>
              <strong>{item.title}</strong>
              <p className="muted">{item.detail}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel content-panel">
        <h3 style={{ marginTop: 0 }}>Stock questions</h3>
        <p className="muted" style={{ fontSize: '0.85rem' }}>{data?.notes?.questions}</p>
        <label className="inventory-analysis-question">
          Question
          <select
            className="filter-select"
            value={selectedQuestion?.id || 'lowest'}
            onChange={(e) => setQuestionId(e.target.value)}
          >
            {(data?.questions || []).map((item) => (
              <option key={item.id} value={item.id}>{item.question}</option>
            ))}
          </select>
        </label>
        {selectedQuestion ? <p>{selectedQuestion.answer}</p> : null}
      </section>
    </div>
  );
}
