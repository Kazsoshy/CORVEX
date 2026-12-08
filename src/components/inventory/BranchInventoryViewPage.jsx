import { useCallback, useEffect, useMemo, useState } from 'react';
import apiClient from '../../api/apiClient.js';
import { fetchBranchInventory } from '../../api/inventoryService.js';
import { getCurrentUser } from '../../api/authService.js';
import { formatSupplierCode } from '../../utils/catalogCodes.js';
import { usePagination } from '../../hooks/usePagination';
import { Pagination } from '../shared/Pagination';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import { NavIcon } from '../../navIcons';

const URGENCY_RANK = {
  'Out of Stock': 0,
  'Critical Stock': 1,
  'Low Stock': 2,
  Sufficient: 3,
  'Never Stocked': 4,
};

function statusOf(row) {
  if (row.never_stocked) return 'Never Stocked';
  return String(row.stock_status || '');
}

function isAttention(status) {
  return status === 'Low Stock' || status === 'Critical Stock' || status === 'Out of Stock';
}

/**
 * Branch-scoped inventory list.
 * - Branch Manager: full branch stock desk (supplier, triage chips) — view only
 * - Warehouse: same desk + Restock / Transfer / Stock Count launchers
 */
export function BranchInventoryViewPage({
  showToast,
  branchName,
  navigate,
  opsBase,
  mode = 'readonly',
  initialStockFilter = 'All',
}) {
  const isWarehouse = mode === 'warehouse';
  const user = getCurrentUser();
  const [records, setRecords] = useState([]);
  const [catalogExtras, setCatalogExtras] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState(initialStockFilter || 'All');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [supplierFilter, setSupplierFilter] = useState('All');
  const [includeNeverStocked, setIncludeNeverStocked] = useState(
    initialStockFilter === 'Never Stocked',
  );

  useEffect(() => {
    if (!initialStockFilter) return;
    setStatusFilter(initialStockFilter);
    if (initialStockFilter === 'Never Stocked') setIncludeNeverStocked(true);
  }, [initialStockFilter]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const branchId = user?.branch?.id ?? user?.branchId;
    try {
      const [invRes, prodRes] = await Promise.all([
        fetchBranchInventory(),
        apiClient.get('/products', {
          params: {
            product_status: 'Active',
            limit: 500,
            ...(branchId != null ? { branch_id: branchId } : {}),
          },
        }).catch(() => null),
      ]);

      if (!invRes.success) {
        setRecords([]);
        setCatalogExtras([]);
        setError(invRes.message || 'Failed to load branch inventory.');
        showToast?.(invRes.message || 'Failed to load branch inventory.', 'error');
        setLoading(false);
        return;
      }

      const stockRows = invRes.data || [];
      setRecords(stockRows);

      if (prodRes?.data?.success) {
        const stockIds = new Set(stockRows.map((r) => Number(r.product_id)));
        const extras = (prodRes.data.data || [])
          .filter((p) => !stockIds.has(Number(p.product_id)))
          .map((p) => ({
            branch_inventory_id: `never-${p.product_id}`,
            product_id: p.product_id,
            product_name: p.product_name || p.name,
            sku: p.sku,
            category_name: p.category_name,
            supplier_id: p.supplier_id ?? null,
            supplier_name: p.supplier_name || null,
            available_stock: 0,
            reorder_level: p.reorder_point ?? null,
            pending_outbound: 0,
            stock_status: null,
            never_stocked: true,
          }));
        setCatalogExtras(extras);
      } else {
        setCatalogExtras([]);
      }
    } catch (err) {
      setRecords([]);
      setCatalogExtras([]);
      setError(err.message || 'Failed to load branch inventory.');
      showToast?.(err.message || 'Failed to load branch inventory.', 'error');
    }
    setLoading(false);
  }, [showToast, user?.branch?.id, user?.branchId]);

  useEffect(() => {
    load();
  }, [load]);

  const sourceRows = useMemo(() => {
    if (!includeNeverStocked) return records;
    return [...records, ...catalogExtras];
  }, [records, catalogExtras, includeNeverStocked]);

  const categories = useMemo(() => {
    const names = [...new Set(sourceRows.map((r) => r.category_name).filter(Boolean))];
    names.sort((a, b) => a.localeCompare(b));
    return names;
  }, [sourceRows]);

  const suppliers = useMemo(() => {
    const names = [...new Set(sourceRows.map((r) => r.supplier_name).filter(Boolean))];
    names.sort((a, b) => a.localeCompare(b));
    return names;
  }, [sourceRows]);

  const triageCounts = useMemo(() => {
    const counts = {
      attention: 0,
      out: 0,
      low: 0,
      pending: 0,
      never: catalogExtras.length,
    };
    for (const row of records) {
      const status = statusOf(row);
      if (isAttention(status)) counts.attention += 1;
      if (status === 'Out of Stock') counts.out += 1;
      if (status === 'Low Stock' || status === 'Critical Stock') counts.low += 1;
      if (Number(row.pending_outbound) > 0) counts.pending += 1;
    }
    return counts;
  }, [records, catalogExtras.length]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = sourceRows.filter((row) => {
      const matchSearch = !q
        || (row.product_name || '').toLowerCase().includes(q)
        || (row.sku || '').toLowerCase().includes(q)
        || (row.category_name || '').toLowerCase().includes(q)
        || (row.supplier_name || '').toLowerCase().includes(q);
      if (!matchSearch) return false;

      if (categoryFilter !== 'All' && String(row.category_name || '') !== categoryFilter) {
        return false;
      }
      if (supplierFilter !== 'All' && String(row.supplier_name || '') !== supplierFilter) {
        return false;
      }

      const status = statusOf(row);
      if (statusFilter === 'All') return true;
      if (statusFilter === 'Attention') return isAttention(status);
      if (statusFilter === 'LowOrCritical') {
        return status === 'Low Stock' || status === 'Critical Stock';
      }
      if (statusFilter === 'Pending') return Number(row.pending_outbound) > 0;
      if (statusFilter === 'Never Stocked') return Boolean(row.never_stocked);
      return status === statusFilter;
    });

    rows.sort((a, b) => {
      const rankA = URGENCY_RANK[statusOf(a)] ?? 9;
      const rankB = URGENCY_RANK[statusOf(b)] ?? 9;
      if (rankA !== rankB) return rankA - rankB;
      return String(a.product_name || '').localeCompare(String(b.product_name || ''));
    });
    return rows;
  }, [sourceRows, search, statusFilter, categoryFilter, supplierFilter]);

  const pagination = usePagination(filtered, {
    resetKey: `${search}|${statusFilter}|${categoryFilter}|${supplierFilter}|${includeNeverStocked}`,
  });
  const rows = pagination.paginatedData;

  const resolvedBranch = branchName
    || user?.branch?.name
    || records.find((r) => r.branch_name)?.branch_name
    || 'Your branch';

  const alertBadge = (row) => {
    const s = statusOf(row);
    if (s === 'Out of Stock' || s === 'Critical Stock' || s === 'Low Stock' || s === 'Never Stocked') {
      return <StatusBadge status={s} />;
    }
    return <span className="text-ink/50">—</span>;
  };

  const clearFilters = () => {
    setSearch('');
    setStatusFilter('All');
    setCategoryFilter('All');
    setSupplierFilter('All');
  };

  const applyTriage = (nextStatus) => {
    if (nextStatus === 'Never Stocked') setIncludeNeverStocked(true);
    setStatusFilter((prev) => (prev === nextStatus ? 'All' : nextStatus));
  };

  const filtersActive = search
    || statusFilter !== 'All'
    || categoryFilter !== 'All'
    || supplierFilter !== 'All';

  const reportPath = opsBase
    ? `${opsBase}/reports/inventory`
    : (isWarehouse ? '/warehouse/reports' : '/branch-manager/reports/inventory');

  if (loading) return <LoadingState message="Loading branch stock…" />;
  if (error && !records.length) {
    return (
      <EmptyState
        title="Unable to load branch stock"
        description={error}
        actionLabel="Retry"
        onAction={() => load()}
      />
    );
  }

  return (
    <div className="page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header" style={{ marginBottom: 12 }}>
          <div>
            <h3 style={{ margin: 0 }}>Branch stock</h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
              {resolvedBranch}
              {' · '}
              {records.length}
              {' '}
              on hand
              {catalogExtras.length ? ` · ${catalogExtras.length} never stocked in catalog` : ''}
            </p>
          </div>
          {navigate ? (
            <button
              type="button"
              className="button secondary"
              onClick={() => navigate(reportPath)}
            >
              Inventory report
            </button>
          ) : null}
        </div>

        <div className="map-standing-chips" role="group" aria-label="Stock triage" style={{ marginBottom: 12 }}>
          <button
            type="button"
            className={`map-standing-chip${statusFilter === 'Attention' ? ' is-active' : ''}`}
            onClick={() => applyTriage('Attention')}
          >
            Needs attention
            <em>{triageCounts.attention}</em>
          </button>
          <button
            type="button"
            className={`map-standing-chip${statusFilter === 'Out of Stock' ? ' is-active' : ''}`}
            onClick={() => applyTriage('Out of Stock')}
          >
            Out of stock
            <em>{triageCounts.out}</em>
          </button>
          <button
            type="button"
            className={`map-standing-chip${statusFilter === 'LowOrCritical' ? ' is-active' : ''}`}
            onClick={() => applyTriage('LowOrCritical')}
          >
            Low / critical
            <em>{triageCounts.low}</em>
          </button>
          <button
            type="button"
            className={`map-standing-chip${statusFilter === 'Pending' ? ' is-active' : ''}`}
            onClick={() => applyTriage('Pending')}
          >
            Pending out
            <em>{triageCounts.pending}</em>
          </button>
          <button
            type="button"
            className={`map-standing-chip${statusFilter === 'Never Stocked' ? ' is-active' : ''}`}
            onClick={() => applyTriage('Never Stocked')}
          >
            Never stocked
            <em>{triageCounts.never}</em>
          </button>
        </div>

        <div className="list-section-toolbar branch-stock-toolbar">
          <div className="list-section-controls branch-stock-filter-controls">
            <div className="search-bar">
              <NavIcon name="search" />
              <input
                className="search-input"
                type="search"
                placeholder="Search product, SKU, category, or supplier…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search branch stock"
              />
            </div>
            <select
              className="filter-select"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Filter by category"
            >
              <option value="All">All categories</option>
              {categories.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
            <select
              className="filter-select"
              value={supplierFilter}
              onChange={(e) => setSupplierFilter(e.target.value)}
              aria-label="Filter by supplier"
            >
              <option value="All">All suppliers</option>
              {suppliers.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
            <select
              className="filter-select"
              value={statusFilter}
              onChange={(e) => {
                const next = e.target.value;
                if (next === 'Never Stocked') setIncludeNeverStocked(true);
                setStatusFilter(next);
              }}
              aria-label="Filter by stock status"
            >
              <option value="All">All statuses</option>
              <option value="Attention">Needs attention</option>
              <option value="Low Stock">Low Stock</option>
              <option value="Critical Stock">Critical Stock</option>
              <option value="Out of Stock">Out of Stock</option>
              <option value="Pending">Pending outbound</option>
              <option value="Sufficient">Sufficient</option>
              <option value="Never Stocked">Never Stocked</option>
            </select>
            {filtersActive ? (
              <button className="button ghost" type="button" onClick={clearFilters}>
                Clear filters
              </button>
            ) : null}
          </div>
          {isWarehouse && navigate ? (
            <div className="list-section-actions branch-stock-toolbar-actions">
              <button
                className="button secondary"
                type="button"
                onClick={() => navigate('/warehouse/restock-history/new')}
              >
                Restock
              </button>
              <button
                className="button secondary"
                type="button"
                onClick={() => navigate('/warehouse/transfers/new')}
              >
                Transfer
              </button>
              <button
                className="button"
                type="button"
                onClick={() => navigate('/warehouse/stock-counts/new')}
              >
                Stock Count
              </button>
            </div>
          ) : null}
        </div>

        {filtered.length ? (
          <>
            <div className="corvex-table-wrapper" role="region" aria-label="Branch stock table" tabIndex={0}>
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>SKU</th>
                    <th>Category</th>
                    <th>Supplier</th>
                    <th style={{ textAlign: 'right' }}>On hand</th>
                    <th style={{ textAlign: 'right' }}>Reorder</th>
                    <th style={{ textAlign: 'right' }}>Pending out</th>
                    <th>Alert</th>
                    <th className="cell-actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.branch_inventory_id}
                      className={isWarehouse && navigate ? 'clickable-row' : undefined}
                      onClick={isWarehouse && navigate
                        ? () => navigate(`/warehouse/product/${row.product_id}`)
                        : undefined}
                    >
                      <td><strong>{row.product_name || '—'}</strong></td>
                      <td><span className="mono-cell">{row.sku || '—'}</span></td>
                      <td>{row.category_name || '—'}</td>
                      <td>
                        {row.supplier_name || '—'}
                        {row.supplier_id ? (
                          <div className="muted" style={{ fontSize: '0.75rem' }}>
                            {formatSupplierCode(row.supplier_id)}
                          </div>
                        ) : null}
                      </td>
                      <td style={{ fontWeight: 600, textAlign: 'right' }}>
                        {row.never_stocked ? '—' : (row.available_stock ?? 0)}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {row.reorder_level != null ? row.reorder_level : '—'}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {row.never_stocked ? '—' : (Number(row.pending_outbound) || 0)}
                      </td>
                      <td>{alertBadge(row)}</td>
                      <td className="table-actions cell-actions" onClick={(e) => e.stopPropagation()}>
                        <RowActionMenu
                          label={`Actions for ${row.product_name || 'product'}`}
                          items={[
                            isWarehouse && navigate
                              ? {
                                key: 'view',
                                label: 'View product',
                                onSelect: () => navigate(`/warehouse/product/${row.product_id}`),
                              }
                              : null,
                            navigate
                              ? {
                                key: 'report',
                                label: 'Open inventory report',
                                onSelect: () => navigate(reportPath),
                              }
                              : null,
                          ].filter(Boolean)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination {...pagination} />
          </>
        ) : (
          <EmptyState
            title="No stock rows"
            description="No products match your filters for this branch."
            actionLabel={filtersActive ? 'Clear filters' : undefined}
            onAction={filtersActive ? clearFilters : undefined}
          />
        )}
      </section>
    </div>
  );
}
