import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchCentralInventory } from '../../api/inventoryService.js';
import { cleanBranchAddress, formatSupplierCode, productStockUrgency } from '../../utils/catalogCodes.js';
import { usePagination } from '../../hooks/usePagination';
import { NavIcon } from '../../navIcons';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { Pagination } from '../shared/Pagination';
import { StatusBadge } from '../StatusBadge';

const METRIC_DEFS = [
  { key: 'totalStock', label: 'Total Stock', icon: 'package', filter: null },
  { key: 'productsTracked', label: 'Products Tracked', icon: 'box', filter: null },
  { key: 'lowStock', label: 'Low Stock', icon: 'alert-triangle', filter: 'low' },
  { key: 'outOfStock', label: 'Out of Stock', icon: 'package-x', filter: 'out' },
];

export function CentralInventoryPanel({
  title = 'Inventory Overview',
  onToast: _onToast,
}) {
  const [rows, setRows] = useState([]);
  const [byBranch, setByBranch] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchCentralInventory();
      if (!res.success) {
        setError(res.message || 'Failed to load inventory overview.');
        return;
      }
      setRows(res.data || []);
      setByBranch(res.byBranch || []);
      setSummary(res.summary || null);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load inventory overview.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const branches = useMemo(() => {
    if (byBranch.length) {
      return byBranch.map((branch) => ({
        branch_id: branch.branch_id,
        branch_name: branch.branch_name,
      }));
    }
    const first = rows.find((row) => Array.isArray(row.branches) && row.branches.length);
    return first?.branches || [];
  }, [byBranch, rows]);

  const enrichedRows = useMemo(() => (
    (rows || []).map((row) => {
      const urgency = productStockUrgency(row);
      return { ...row, urgency };
    }).sort((a, b) => {
      if (a.urgency.rank !== b.urgency.rank) return a.urgency.rank - b.urgency.rank;
      return String(a.product_name || '').localeCompare(String(b.product_name || ''));
    })
  ), [rows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return enrichedRows.filter((row) => {
      if (statusFilter === 'low' && row.urgency.key !== 'low') return false;
      if (statusFilter === 'out' && row.urgency.key !== 'out') return false;
      if (!q) return true;
      return (
        String(row.product_name || '').toLowerCase().includes(q)
        || String(row.sku || '').toLowerCase().includes(q)
        || String(row.category_name || '').toLowerCase().includes(q)
        || String(row.supplier_name || '').toLowerCase().includes(q)
      );
    });
  }, [enrichedRows, search, statusFilter]);

  const matrixPagination = usePagination(filteredRows, {
    resetKey: `${search}|${statusFilter}`,
  });
  const paginatedMatrixRows = matrixPagination.paginatedData;

  const metrics = useMemo(() => ({
    totalStock: summary?.totalStock ?? 0,
    productsTracked: summary?.productsTracked ?? summary?.products ?? 0,
    lowStock: summary?.lowStock ?? 0,
    outOfStock: summary?.outOfStock ?? 0,
  }), [summary]);

  if (loading) return <LoadingState variant="dashboard" message="Loading inventory overview…" />;
  if (error && !summary) return <EmptyState title="Inventory overview unavailable" description={error} />;

  return (
    <div className="inv-central page">
      <section className="inv-metric-strip" aria-label="Inventory KPIs">
        {METRIC_DEFS.map((metric) => {
          const value = Number(metrics[metric.key] || 0);
          let tone = 'neutral';
          if (metric.key === 'lowStock') tone = value > 0 ? 'warn' : 'neutral';
          if (metric.key === 'outOfStock') tone = value > 0 ? 'danger' : 'neutral';
          const clickable = Boolean(metric.filter);
          const active = clickable && statusFilter === metric.filter;
          const Tag = clickable ? 'button' : 'article';
          return (
            <Tag
              key={metric.key}
              type={clickable ? 'button' : undefined}
              className={`inv-metric-card tone-${tone}${active ? ' is-active' : ''}${clickable ? ' is-clickable' : ''}`}
              onClick={clickable ? () => setStatusFilter((prev) => (prev === metric.filter ? 'all' : metric.filter)) : undefined}
              aria-pressed={clickable ? active : undefined}
            >
              <div className="inv-metric-icon" aria-hidden="true">
                <NavIcon name={metric.icon} />
              </div>
              <strong className="inv-metric-value">{value.toLocaleString()}</strong>
              <span className="inv-metric-label">{metric.label}</span>
            </Tag>
          );
        })}
      </section>

      <section className="panel content-panel relative overflow-hidden inv-branch-panel">
        <div className="list-section-header">
          <div>
            <h3>Inventory by Branch</h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
              Share of company stock held at each active branch
            </p>
          </div>
          <span className="inv-branch-count">
            {byBranch.length || summary?.activeBranches || 0} branches
          </span>
        </div>

        {!byBranch.length ? (
          <EmptyState title="No branch stock yet" description="Branch inventory appears after products are stocked." />
        ) : (
          <ul className="inv-branch-list">
            {byBranch.map((branch) => {
              const pct = Math.max(0, Math.min(100, Number(branch.share_pct) || 0));
              const address = cleanBranchAddress(branch);
              const territories = Number(branch.territory_count || 0);
              return (
                <li key={branch.branch_id} className="inv-branch-row">
                  <div className="inv-branch-meta">
                    <div>
                      <strong>{branch.branch_name}</strong>
                      <p>{address}</p>
                    </div>
                    <div className="inv-branch-stats">
                      <span className="inv-branch-units">{Number(branch.total_units || 0).toLocaleString()} units</span>
                      <span className="inv-branch-share">{pct}%</span>
                    </div>
                  </div>
                  <div
                    className="inv-branch-bar"
                    role="progressbar"
                    aria-valuenow={pct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`${branch.branch_name} stock share`}
                  >
                    <span style={{ width: `${pct}%` }} />
                  </div>
                  <div className="inv-branch-foot">
                    <span>
                      {branch.products_stocked || 0} SKUs
                      {territories > 0 ? ` · ${territories} territor${territories === 1 ? 'y' : 'ies'}` : ''}
                    </span>
                    <span className={branch.low_stock ? 'text-warn' : ''}>{branch.low_stock || 0} low</span>
                    <span className={branch.out_of_stock ? 'text-danger' : ''}>{branch.out_of_stock || 0} out</span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header">
          <div>
            <h3>Central Product Matrix</h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
              {title}: company stock by product across active branches
            </p>
          </div>
        </div>

        <div className="list-section-controls inv-matrix-controls" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div className="search-bar" style={{ flex: '1 1 220px', minWidth: 180 }}>
            <NavIcon name="search" />
            <input
              className="search-input"
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search product, SKU, supplier…"
              aria-label="Search products"
            />
          </div>
          <div className="segmented-control" role="group" aria-label="Stock status">
            {[
              { key: 'all', label: 'All' },
              { key: 'low', label: 'Low Stock' },
              { key: 'out', label: 'Out of Stock' },
            ].map((item) => (
              <button
                key={item.key}
                type="button"
                className={statusFilter === item.key ? 'segment active' : 'segment'}
                onClick={() => setStatusFilter(item.key)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {!filteredRows.length ? (
          <EmptyState title="No products" description="Adjust filters or add products to the catalog." />
        ) : (
          <>
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Category</th>
                    <th>Supplier</th>
                    <th>Total Stock</th>
                    {branches.map((branch) => (
                      <th key={branch.branch_id}>{String(branch.branch_name || '').replace(/\s*Branch\s*$/i, '') || branch.branch_name}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {paginatedMatrixRows.map((row) => {
                    const byBranchMap = new Map((row.branches || []).map((branch) => [branch.branch_id, branch]));
                    return (
                      <tr key={row.product_id}>
                        <td>
                          <strong>{row.product_name}</strong>
                          <div className="muted" style={{ fontSize: '0.78rem' }}>{row.sku || '—'}</div>
                        </td>
                        <td>{row.category_name || '—'}</td>
                        <td>
                          {row.supplier_name || '—'}
                          {row.supplier_id ? (
                            <div className="muted" style={{ fontSize: '0.75rem' }}>{formatSupplierCode(row.supplier_id)}</div>
                          ) : null}
                        </td>
                        <td>
                          <strong>{row.central_quantity ?? 0}</strong>
                          <div style={{ marginTop: 4 }}>
                            <StatusBadge status={row.urgency.label} />
                          </div>
                        </td>
                        {branches.map((branch) => {
                          const stock = byBranchMap.get(branch.branch_id);
                          const quantity = stock?.available_stock;
                          return (
                            <td key={branch.branch_id}>
                              {quantity == null ? '—' : quantity}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination {...matrixPagination} />
          </>
        )}
      </section>
    </div>
  );
}
