import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchBranchAvailability, fetchInventoryBranches } from '../../api/inventoryService.js';
import { usePagination } from '../../hooks/usePagination';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { Pagination } from '../shared/Pagination';
import { StatusBadge } from '../StatusBadge';
import { NavIcon } from '../../navIcons';
import { RowActionMenu } from '../shared/RowActionMenu';
import { formatDisplayDate } from '../../utils/formatters.js';

function shortBranchName(name) {
  return String(name || '').replace(/\s*Branch\s*$/i, '').trim() || name || '—';
}

function urgencyRank(status) {
  if (status === 'Out of Stock') return 0;
  if (status === 'Critical Stock') return 1;
  if (status === 'Low Stock') return 2;
  if (status === 'Sufficient') return 3;
  return 9;
}

/**
 * Read-only cross-branch stock desk (FR-25 Option B) for Warehouse and Branch Manager.
 * One row per product; branch stock sits in columns for easy comparison.
 * Without `navigate` (Branch Manager) the per-product action column is not shown.
 */
export function BranchAvailabilityPanel({ showToast, navigate, ownBranchId, initialSearch = '' }) {
  const canAct = Boolean(navigate);
  const [rows, setRows] = useState([]);
  const [branches, setBranches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState(initialSearch);
  const [statusFilter, setStatusFilter] = useState('All');

  useEffect(() => {
    if (initialSearch) setSearch(initialSearch);
  }, [initialSearch]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [availRes, branchRes] = await Promise.all([
        fetchBranchAvailability({}),
        fetchInventoryBranches().catch(() => ({ success: false, data: [] })),
      ]);

      if (!availRes.success) {
        setRows([]);
        setError(availRes.message || 'Failed to load branch availability.');
        showToast?.(availRes.message || 'Failed to load branch availability.', 'error');
      } else {
        setRows(availRes.data || []);
      }

      if (branchRes?.success) {
        setBranches(branchRes.data || []);
      }
    } catch (err) {
      setRows([]);
      setError(err.message || 'Failed to load branch availability.');
      showToast?.(err.message || 'Failed to load branch availability.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    load();
  }, [load]);

  const resolvedOwn = ownBranchId != null ? Number(ownBranchId) : null;

  const branchColumns = useMemo(() => {
    const fromApi = (branches || []).map((b) => ({
      branch_id: Number(b.branch_id),
      branch_name: b.branch_name,
    }));
    if (fromApi.length) {
      return [...fromApi].sort((a, b) => {
        const aOwn = resolvedOwn != null && a.branch_id === resolvedOwn;
        const bOwn = resolvedOwn != null && b.branch_id === resolvedOwn;
        if (aOwn !== bOwn) return aOwn ? -1 : 1;
        return String(a.branch_name || '').localeCompare(String(b.branch_name || ''));
      });
    }
    const seen = new Map();
    for (const row of rows) {
      const id = Number(row.branch_id);
      if (!seen.has(id)) {
        seen.set(id, { branch_id: id, branch_name: row.branch_name });
      }
    }
    return [...seen.values()].sort((a, b) => {
      const aOwn = resolvedOwn != null && a.branch_id === resolvedOwn;
      const bOwn = resolvedOwn != null && b.branch_id === resolvedOwn;
      if (aOwn !== bOwn) return aOwn ? -1 : 1;
      return String(a.branch_name || '').localeCompare(String(b.branch_name || ''));
    });
  }, [branches, rows, resolvedOwn]);

  const products = useMemo(() => {
    const byProduct = new Map();
    for (const row of rows) {
      const productId = Number(row.product_id);
      let entry = byProduct.get(productId);
      if (!entry) {
        entry = {
          product_id: productId,
          product_name: row.product_name,
          sku: row.sku,
          byBranch: new Map(),
        };
        byProduct.set(productId, entry);
      }
      entry.byBranch.set(Number(row.branch_id), row);
    }

    const q = search.trim().toLowerCase();
    const list = [...byProduct.values()].filter((product) => {
      if (q) {
        const hay = `${product.product_name || ''} ${product.sku || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (statusFilter !== 'All') {
        const hasStatus = [...product.byBranch.values()].some(
          (cell) => String(cell.stock_status || '') === statusFilter,
        );
        if (!hasStatus) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      const ownA = a.byBranch.get(resolvedOwn);
      const ownB = b.byBranch.get(resolvedOwn);
      const rankA = urgencyRank(ownA?.stock_status);
      const rankB = urgencyRank(ownB?.stock_status);
      if (rankA !== rankB) return rankA - rankB;
      return String(a.product_name || '').localeCompare(String(b.product_name || ''));
    });
    return list;
  }, [rows, search, statusFilter, resolvedOwn]);

  const pagination = usePagination(products, {
    resetKey: `${search}|${statusFilter}`,
  });

  const filtersActive = search.trim() || statusFilter !== 'All';

  const clearFilters = () => {
    setSearch('');
    setStatusFilter('All');
  };

  const statusOptions = ['All', 'Sufficient', 'Low Stock', 'Critical Stock', 'Out of Stock'];

  if (loading) return <LoadingState message="Loading branch availability…" />;

  if (error && !rows.length) {
    return (
      <EmptyState
        title="Unable to load branch availability"
        description={error}
        actionLabel="Retry"
        onAction={() => load()}
      />
    );
  }

  return (
    <section className="panel content-panel relative overflow-hidden" aria-label="Branch availability">
      <div className="list-section-header" style={{ marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0 }}>Branch availability</h3>
          <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
            {canAct
              ? 'One row per product. Compare available stock after reservations and incoming transfers across branches before requesting a transfer. Stock changes stay on your branch only.'
              : 'One row per product. Compare available stock after reservations across branches. Your branch is shown first and highlighted.'}
          </p>
        </div>
        <span className="muted" style={{ fontSize: '0.8rem', fontWeight: 600 }}>
          Read-only
        </span>
      </div>

      <div className="list-section-toolbar branch-stock-toolbar">
        <div className="list-section-controls branch-stock-filter-controls">
          <div className="search-bar">
            <NavIcon name="search" />
            <input
              className="search-input"
              type="search"
              placeholder="Search product or SKU…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search product or SKU"
            />
          </div>
          <select
            className="filter-select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by stock status"
          >
            {statusOptions.map((status) => (
              <option key={status} value={status}>
                {status === 'All' ? 'Any status at a branch' : `Has ${status}`}
              </option>
            ))}
          </select>
          {filtersActive ? (
            <button className="button ghost" type="button" onClick={clearFilters}>
              Clear filters
            </button>
          ) : null}
        </div>
      </div>

      {products.length ? (
        <>
          <div className="corvex-table-wrapper" role="region" aria-label="Branch availability by product" tabIndex={0}>
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Product</th>
                  {branchColumns.map((branch) => {
                    const isOwn = resolvedOwn != null && branch.branch_id === resolvedOwn;
                    return (
                      <th key={branch.branch_id} style={{ textAlign: 'right', minWidth: 110 }}>
                        {shortBranchName(branch.branch_name)}
                        {isOwn ? (
                          <div className="muted" style={{ fontSize: '0.72rem', fontWeight: 500 }}>Your branch</div>
                        ) : null}
                      </th>
                    );
                  })}
                  {canAct ? <th className="cell-actions">At your branch</th> : null}
                </tr>
              </thead>
              <tbody>
                {pagination.paginatedData.map((product) => {
                  const ownCell = resolvedOwn != null ? product.byBranch.get(resolvedOwn) : null;
                  return (
                    <tr key={product.product_id}>
                      <td>
                        <strong>{product.product_name || '—'}</strong>
                        <div className="muted mono-cell" style={{ fontSize: '0.78rem' }}>
                          {product.sku || '—'}
                        </div>
                      </td>
                      {branchColumns.map((branch) => {
                        const cell = product.byBranch.get(branch.branch_id);
                        const isOwn = resolvedOwn != null && branch.branch_id === resolvedOwn;
                        if (!cell) {
                          return (
                            <td key={branch.branch_id} style={{ textAlign: 'right' }}>
                              <span className="muted">—</span>
                            </td>
                          );
                        }
                        return (
                          <td
                            key={branch.branch_id}
                            style={{
                              textAlign: 'right',
                              background: isOwn ? 'rgba(15, 23, 42, 0.03)' : undefined,
                            }}
                          >
                            <div style={{ fontWeight: isOwn ? 700 : 600 }}>
                              {cell.available_to_transfer ?? cell.available_stock ?? 0}
                            </div>
                            {Number(cell.pending_outbound) > 0 ? (
                              <div className="muted" style={{ fontSize: '0.75rem' }}>
                                {Number(cell.pending_outbound)} reserved
                              </div>
                            ) : null}
                            <div style={{ marginTop: 4, display: 'flex', justifyContent: 'flex-end' }}>
                              <StatusBadge status={cell.stock_status || '—'} />
                            </div>
                            {Number(cell.pending_inbound) > 0 || cell.next_delivery_date ? (
                              <div className="muted" style={{ marginTop: 4, fontSize: '0.75rem' }}>
                                {Number(cell.pending_inbound) > 0 ? `${Number(cell.pending_inbound)} incoming` : null}
                                {Number(cell.in_transit) > 0 ? ` (${Number(cell.in_transit)} in transit)` : null}
                                {Number(cell.pending_inbound) > 0 && cell.next_delivery_date ? ' · ' : null}
                                {cell.next_delivery_date ? `Delivery ${formatDisplayDate(cell.next_delivery_date)}` : null}
                              </div>
                            ) : null}
                          </td>
                        );
                      })}
                      {canAct ? (
                      <td className="table-actions cell-actions">
                        {ownCell ? (
                          <RowActionMenu
                            label={`Actions for ${product.product_name || 'product'} at your branch`}
                            items={[
                              {
                                key: 'view',
                                label: 'View product',
                                onSelect: () => navigate(`/warehouse/product/${product.product_id}`),
                              },
                              {
                                key: 'transfer',
                                label: 'Request Inventory',
                                onSelect: () => navigate(`/warehouse/transfers/new?intent=request&product=${product.product_id}`),
                              },
                              {
                                key: 'restock',
                                label: 'Restock',
                                onSelect: () => navigate(`/warehouse/product/${product.product_id}/restock`),
                              },
                              {
                                key: 'count',
                                label: 'Stock count',
                                onSelect: () => navigate(`/warehouse/product/${product.product_id}/stock-count`),
                              },
                            ]}
                          />
                        ) : (
                          <span className="muted" style={{ fontSize: '0.8rem' }}>Not stocked here</span>
                        )}
                      </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pagination {...pagination} />
        </>
      ) : (
        <EmptyState
          title="No products match"
          description="Try another search or status filter."
          actionLabel={filtersActive ? 'Clear filters' : undefined}
          onAction={filtersActive ? clearFilters : undefined}
        />
      )}
    </section>
  );
}
