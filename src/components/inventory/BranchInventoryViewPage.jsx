import { useCallback, useEffect, useMemo, useState } from 'react';
import apiClient from '../../api/apiClient.js';
import {
  fetchBranchAvailability,
  fetchBranchInventory,
  fetchStockMovements,
} from '../../api/inventoryService.js';
import { getCurrentUser } from '../../api/authService.js';
import { formatSupplierCode } from '../../utils/catalogCodes.js';
import { formatDisplayDate } from '../../utils/formatters.js';
import { usePagination } from '../../hooks/usePagination';
import { Pagination } from '../shared/Pagination';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { RowActionMenu } from '../shared/RowActionMenu';
import { Modal } from '../shared/Modal.jsx';
import { StatusBadge } from '../StatusBadge';
import { NavIcon } from '../../navIcons';
import { BranchAvailabilityPanel } from './BranchAvailabilityPanel.jsx';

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
  const [desk, setDesk] = useState('own'); // 'own' | 'availability'
  const [availabilitySearch, setAvailabilitySearch] = useState('');
  const [detailProduct, setDetailProduct] = useState(null);
  const [detailBranches, setDetailBranches] = useState([]);
  const [detailMovements, setDetailMovements] = useState([]);
  const [detailLoading, setDetailLoading] = useState(false);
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
            pending_inbound: 0,
            next_delivery_date: null,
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
      incoming: 0,
      never: catalogExtras.length,
    };
    for (const row of records) {
      const status = statusOf(row);
      if (isAttention(status)) counts.attention += 1;
      if (status === 'Out of Stock') counts.out += 1;
      if (status === 'Low Stock' || status === 'Critical Stock') counts.low += 1;
      if (Number(row.pending_outbound) > 0) counts.pending += 1;
      if (Number(row.pending_inbound) > 0) counts.incoming += 1;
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
      if (statusFilter === 'Incoming') return Number(row.pending_inbound) > 0;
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

  const openProductDetail = useCallback(async (row) => {
    setDetailProduct(row);
    setDetailBranches([]);
    setDetailMovements([]);
    setDetailLoading(true);
    try {
      const [availRes, moveRes] = await Promise.all([
        fetchBranchAvailability({ search: row.sku || row.product_name || '' }),
        fetchStockMovements({
          product_id: row.product_id,
          flat: 1,
          date_from: (() => {
            const d = new Date();
            d.setDate(d.getDate() - 90);
            return d.toISOString().slice(0, 10);
          })(),
        }),
      ]);
      if (availRes?.success) {
        const matches = (availRes.data || []).filter(
          (r) => Number(r.product_id) === Number(row.product_id)
        );
        setDetailBranches(matches);
      }
      if (moveRes?.success) {
        setDetailMovements((moveRes.data || []).slice(0, 20));
      }
    } catch {
      setDetailBranches([]);
      setDetailMovements([]);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const deskTabs = (
    <div className="segmented-control" role="tablist" aria-label="Stock desk" style={{ marginBottom: 12 }}>
      <button
        type="button"
        role="tab"
        aria-selected={desk === 'own'}
        className={desk === 'own' ? 'segment active' : 'segment'}
        onClick={() => setDesk('own')}
      >
        My branch
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={desk === 'availability'}
        className={desk === 'availability' ? 'segment active' : 'segment'}
        onClick={() => {
          setAvailabilitySearch('');
          setDesk('availability');
        }}
      >
        Branch availability
      </button>
    </div>
  );

  if (desk === 'availability') {
    return (
      <div className="page">
        {deskTabs}
        <BranchAvailabilityPanel
          showToast={showToast}
          navigate={isWarehouse ? navigate : undefined}
          ownBranchId={user?.branch?.id ?? user?.branchId}
          initialSearch={availabilitySearch}
        />
      </div>
    );
  }

  if (loading) {
    return (
      <div className="page">
        {deskTabs}
        <LoadingState message="Loading branch stock…" />
      </div>
    );
  }
  if (error && !records.length) {
    return (
      <div className="page">
        {deskTabs}
        <EmptyState
          title="Unable to load branch stock"
          description={error}
          actionLabel="Retry"
          onAction={() => load()}
        />
      </div>
    );
  }

  return (
    <div className="page">
      {deskTabs}
      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header" style={{ marginBottom: 12 }}>
          <div>
            <h3 style={{ margin: 0 }}>Branch stock</h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
              {resolvedBranch}
              {' · '}
              {records.length}
              {' '}
              {records.length === 1 ? 'product' : 'products'}
              {' tracked'}
              {triageCounts.out ? ` · ${triageCounts.out} out of stock` : ''}
              {triageCounts.low ? ` · ${triageCounts.low} low or critical` : ''}
              {triageCounts.attention ? ` · ${triageCounts.attention} need attention` : ''}
              {triageCounts.incoming ? ` · ${triageCounts.incoming} with incoming transfers` : ''}
              {catalogExtras.length ? ` · ${catalogExtras.length} never stocked in catalog` : ''}
              . Stock is limited to your assigned branch.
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
            className={`map-standing-chip${statusFilter === 'Incoming' ? ' is-active' : ''}`}
            onClick={() => applyTriage('Incoming')}
          >
            Incoming
            <em>{triageCounts.incoming}</em>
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
                    <th style={{ textAlign: 'right' }}>Incoming</th>
                    <th>Next delivery</th>
                    <th>Alert</th>
                    <th className="cell-actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.branch_inventory_id}
                      className="clickable-row"
                      onClick={isWarehouse && navigate
                        ? () => navigate(`/warehouse/product/${row.product_id}`)
                        : () => openProductDetail(row)}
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
                      <td style={{ textAlign: 'right' }}>
                        {row.never_stocked ? '—' : (Number(row.pending_inbound) || 0)}
                      </td>
                      <td>{row.next_delivery_date ? formatDisplayDate(row.next_delivery_date) : '—'}</td>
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
                              : {
                                key: 'details',
                                label: 'View product details',
                                onSelect: () => openProductDetail(row),
                              },
                            {
                              key: 'other-branches',
                              label: 'Check other branches',
                              onSelect: () => {
                                setAvailabilitySearch(row.sku || row.product_name || '');
                                setDesk('availability');
                              },
                            },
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

      {detailProduct ? (
        <Modal
          isOpen
          onClose={() => setDetailProduct(null)}
          title={detailProduct.product_name || 'Product details'}
          size="lg"
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '10px 16px', fontSize: '0.88rem' }}>
              <div>
                <div className="muted" style={{ fontSize: '0.74rem', textTransform: 'uppercase' }}>SKU</div>
                <div className="mono-cell" style={{ fontWeight: 600 }}>{detailProduct.sku || '—'}</div>
              </div>
              <div>
                <div className="muted" style={{ fontSize: '0.74rem', textTransform: 'uppercase' }}>Category</div>
                <div>{detailProduct.category_name || '—'}</div>
              </div>
              <div>
                <div className="muted" style={{ fontSize: '0.74rem', textTransform: 'uppercase' }}>Supplier</div>
                <div>
                  {detailProduct.supplier_name || '—'}
                  {detailProduct.supplier_id ? ` (${formatSupplierCode(detailProduct.supplier_id)})` : ''}
                </div>
              </div>
              <div>
                <div className="muted" style={{ fontSize: '0.74rem', textTransform: 'uppercase' }}>Status</div>
                <div>{alertBadge(detailProduct)}</div>
              </div>
              <div>
                <div className="muted" style={{ fontSize: '0.74rem', textTransform: 'uppercase' }}>On hand ({resolvedBranch})</div>
                <div style={{ fontWeight: 700, fontSize: '1.05rem' }}>
                  {detailProduct.never_stocked ? 'Never stocked' : (detailProduct.available_stock ?? 0)}
                </div>
              </div>
              <div>
                <div className="muted" style={{ fontSize: '0.74rem', textTransform: 'uppercase' }}>Reorder / Pending out</div>
                <div>
                  {detailProduct.reorder_level != null ? detailProduct.reorder_level : '—'}
                  {' / '}
                  {detailProduct.never_stocked ? '—' : (Number(detailProduct.pending_outbound) || 0)}
                </div>
              </div>
              <div>
                <div className="muted" style={{ fontSize: '0.74rem', textTransform: 'uppercase' }}>Incoming / Next delivery</div>
                <div>
                  {detailProduct.never_stocked ? '—' : (Number(detailProduct.pending_inbound) || 0)}
                  {' / '}
                  {detailProduct.next_delivery_date ? formatDisplayDate(detailProduct.next_delivery_date) : '—'}
                </div>
              </div>
            </div>

            <div>
              <h4 style={{ margin: '0 0 8px', fontSize: '0.9rem' }}>
                Recent stock movements
              </h4>
              <p className="muted" style={{ margin: '0 0 8px', fontSize: '0.8rem' }}>
                Own-branch ledger for the last 90 days (restock, transfer in/out, sale deduction, adjustments).
              </p>
              {detailLoading ? (
                <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>Loading movements…</p>
              ) : detailMovements.length ? (
                <div style={{ maxHeight: 220, overflow: 'auto' }}>
                  <table className="corvex-table" style={{ fontSize: '0.85rem' }}>
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Type</th>
                        <th style={{ textAlign: 'right' }}>Qty</th>
                        <th>Ref</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detailMovements.map((m) => {
                        const qty = Number(m.quantity ?? 0);
                        const signed = qty > 0 ? `+${qty}` : String(qty);
                        return (
                          <tr key={m.movement_id || `${m.movement_ref}-${m.movement_date}-${qty}`}>
                            <td>{m.movement_date ? String(m.movement_date).slice(0, 10) : '—'}</td>
                            <td>{m.type || '—'}</td>
                            <td style={{
                              textAlign: 'right',
                              fontWeight: 600,
                              color: qty < 0 ? '#b91c1c' : qty > 0 ? '#166534' : undefined,
                            }}
                            >
                              {signed}
                            </td>
                            <td className="mono-cell">{m.movement_ref || '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>
                  No stock movements recorded for this product at your branch in the last 90 days.
                </p>
              )}
            </div>

            <div>
              <h4 style={{ margin: '0 0 8px', fontSize: '0.9rem' }}>Availability across branches</h4>
              {detailLoading ? (
                <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>Loading cross-branch stock…</p>
              ) : detailBranches.length ? (
                <table className="corvex-table" style={{ fontSize: '0.85rem' }}>
                  <thead>
                    <tr>
                      <th>Branch</th>
                      <th style={{ textAlign: 'right' }}>Available</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detailBranches.map((b) => (
                      <tr key={b.branch_id}>
                        <td><strong>{b.branch_name}</strong></td>
                        <td style={{ textAlign: 'right', fontWeight: 600 }}>{b.available_stock ?? 0}</td>
                        <td><StatusBadge status={b.stock_status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>No cross-branch stock records found.</p>
              )}
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
