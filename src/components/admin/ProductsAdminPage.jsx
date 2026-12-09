import { useCallback, useEffect, useState } from 'react';
import './ProductForm.css';
import apiClient from '../../api/apiClient';
import { deleteProductImage, uploadProductImage } from '../../api/inventoryService';
import { formatCategoryCode, formatSupplierCode } from '../../utils/catalogCodes.js';
import { formatCurrency } from '../../utils/formatters.js';
import { usePagination } from '../../hooks/usePagination';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { Pagination } from '../shared/Pagination';
import { ProductImagePicker } from '../shared/ProductImagePicker';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';

const emptyForm = {
  name: '',
  sku: '',
  category_id: '',
  supplier_id: '',
  unit_price: '',
  status: 'Active',
};

export function ProductsAdminPage({ showToast }) {
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [productStatusFilter, setProductStatusFilter] = useState('All');
  const [showProductForm, setShowProductForm] = useState(false);
  const [editingProductId, setEditingProductId] = useState(null);
  const [productForm, setProductForm] = useState(emptyForm);
  const [imageUrl, setImageUrl] = useState('');
  const [imageFile, setImageFile] = useState(null);
  const [imageRemoved, setImageRemoved] = useState(false);
  const [catSearch, setCatSearch] = useState('');
  const [showAllCats, setShowAllCats] = useState(false);
  const [supSearch, setSupSearch] = useState('');
  const [showAllSups, setShowAllSups] = useState(false);
  const [confirmProductAction, setConfirmProductAction] = useState(null);
  const [archiveBlocked, setArchiveBlocked] = useState(null);

  const loadProducts = useCallback(async () => {
    setLoading(true);
    try {
      const [productsRes, suppliersRes] = await Promise.all([
        apiClient.get('/products', { params: { limit: 200, product_status: productStatusFilter } }),
        apiClient.get('/suppliers', { params: { status: 'Active', limit: 200 } }),
      ]);
      if (productsRes.data.success) {
        setProducts(productsRes.data.data || []);
        setCategories(productsRes.data.categories || []);
      }
      if (suppliersRes.data.success) {
        setSuppliers(suppliersRes.data.data || []);
      }
    } catch {
      showToast?.('Failed to load products.', 'error');
    }
    setLoading(false);
  }, [showToast, productStatusFilter]);

  useEffect(() => {
    loadProducts();
  }, [loadProducts]);

  const openCreateProduct = () => {
    setEditingProductId(null);
    setProductForm(emptyForm);
    setImageUrl('');
    setImageFile(null);
    setImageRemoved(false);
    setShowProductForm(true);
  };

  const openEditProduct = (product) => {
    setEditingProductId(product.product_id);
    setProductForm({
      name: product.product_name || product.name || '',
      sku: product.sku || '',
      category_id: product.category_id ? String(product.category_id) : '',
      supplier_id: product.supplier_id ? String(product.supplier_id) : '',
      unit_price: product.unit_price != null ? String(product.unit_price) : '',
      status: product.status || 'Active',
    });
    setImageUrl(product.image_url || '');
    setImageFile(null);
    setImageRemoved(false);
    setShowProductForm(true);
  };

  const saveProductImage = async (productId) => {
    if (imageFile) {
      const uploaded = await uploadProductImage(productId, imageFile);
      if (!uploaded.success) {
        showToast?.(uploaded.message || 'Product saved, but the image could not be updated.', 'error');
        return false;
      }
    } else if (imageRemoved) {
      const removed = await deleteProductImage(productId);
      if (!removed.success) {
        showToast?.(removed.message || 'Product saved, but the image could not be removed.', 'error');
        return false;
      }
    }
    return true;
  };

  const handleProductSubmit = async (event) => {
    event.preventDefault();
    if (!productForm.name.trim() || !productForm.sku.trim()) {
      return showToast?.('Name and SKU are required.', 'error');
    }
    if (!productForm.supplier_id) {
      return showToast?.('Select a primary supplier.', 'error');
    }
    try {
      const payload = {
        name: productForm.name.trim(),
        sku: productForm.sku.trim(),
        category_id: productForm.category_id ? Number(productForm.category_id) : null,
        supplier_id: Number(productForm.supplier_id),
        unit_price: productForm.unit_price ? Number(productForm.unit_price) : 0,
        status: productForm.status,
      };
      if (editingProductId) {
        await apiClient.put(`/products/${editingProductId}`, payload);
        const imageSaved = await saveProductImage(editingProductId);
        if (!imageSaved) return;
        showToast?.('Product updated.', 'success');
      } else {
        const created = await apiClient.post('/products', payload);
        const createdId = created.data?.data?.product_id;
        if (imageFile && createdId) {
          const imageSaved = await saveProductImage(createdId);
          if (!imageSaved) {
            setEditingProductId(createdId);
            setImageUrl('');
            loadProducts();
            return;
          }
        }
        showToast?.('Product created.', 'success');
      }
      setShowProductForm(false);
      loadProducts();
    } catch (err) {
      showToast?.(err.response?.data?.message || 'Failed to save product.', 'error');
    }
  };

  const handleArchiveProduct = async (product) => {
    try {
      await apiClient.delete(`/products/${product.product_id}`, { params: { mode: 'archive' } });
      showToast?.('Product archived.', 'success');
      setConfirmProductAction(null);
      loadProducts();
    } catch (err) {
      const message = err.response?.data?.message || 'Failed to archive product.';
      if (err.response?.status === 409) {
        setConfirmProductAction(null);
        setArchiveBlocked({ name: product.product_name, message });
        return;
      }
      showToast?.(message, 'error');
    }
  };

  const handleRestoreProduct = async (product) => {
    try {
      await apiClient.put(`/products/${product.product_id}`, { status: 'Active' });
      showToast?.('Product restored.', 'success');
      loadProducts();
    } catch (err) {
      showToast?.(err.response?.data?.message || 'Failed to restore product.', 'error');
    }
  };

  const pagination = usePagination(products, { resetKey: productStatusFilter });
  const rows = pagination.paginatedData;

  const supplierOptions = (() => {
    const list = [...suppliers];
    if (editingProductId && productForm.supplier_id) {
      const exists = list.some((s) => String(s.suppliers_id) === String(productForm.supplier_id));
      if (!exists) {
        const fromProduct = products.find((p) => String(p.product_id) === String(editingProductId));
        if (fromProduct?.supplier_id) {
          list.unshift({
            suppliers_id: fromProduct.supplier_id,
            supplier_name: fromProduct.supplier_name || `Supplier ${fromProduct.supplier_id}`,
          });
        }
      }
    }
    return list;
  })();

  return (
    <div className="page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header inventory-products-header">
          <h3>Products</h3>
          <div className="list-section-actions inventory-products-actions">
            <select
              className="filter-select"
              value={productStatusFilter}
              onChange={(e) => setProductStatusFilter(e.target.value)}
              aria-label="Product status"
            >
              <option value="All">All Statuses</option>
              <option value="Active">Active</option>
              <option value="Inactive">Archived</option>
            </select>
            <button className="button" type="button" onClick={openCreateProduct}>+ Add Product</button>
          </div>
        </div>

        {loading ? (
          <LoadingState message="Loading products…" />
        ) : (
          <>
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>SKU</th>
                    <th>Category</th>
                    <th>Supplier</th>
                    <th>Unit Price</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {!rows.length ? (
                    <tr>
                      <td colSpan={7}>
                        <EmptyState title="No products" description="Add a product with one primary supplier." />
                      </td>
                    </tr>
                  ) : (
                    rows.map((product) => (
                      <tr key={product.product_id}>
                        <td>
                          <div className="product-name-with-image">
                            {product.image_url ? <img src={product.image_url} alt="" width={40} height={40} /> : null}
                            <strong>{product.product_name}</strong>
                          </div>
                          {product.catalog_review_needed ? (
                            <div className="muted" style={{ fontSize: '0.75rem', marginTop: 4 }}>Review Needed</div>
                          ) : null}
                        </td>
                        <td>{product.sku}</td>
                        <td>
                          {product.category_name || '—'}
                          {product.category_id ? (
                            <div className="muted" style={{ fontSize: '0.75rem' }}>{formatCategoryCode(product.category_id)}</div>
                          ) : null}
                        </td>
                        <td>
                          {product.supplier_name || '—'}
                          {product.supplier_id ? (
                            <div className="muted" style={{ fontSize: '0.75rem' }}>{formatSupplierCode(product.supplier_id)}</div>
                          ) : null}
                        </td>
                        <td>{product.unit_price != null ? formatCurrency(Number(product.unit_price)) : '—'}</td>
                        <td><StatusBadge status={product.status || product.stock_status} /></td>
                        <td className="table-actions">
                          <RowActionMenu
                            items={[
                              { key: 'edit', label: 'Edit', onSelect: () => openEditProduct(product) },
                              String(product.status) === 'Inactive'
                                ? { key: 'restore', label: 'Restore', onSelect: () => handleRestoreProduct(product) }
                                : (Number(product.total_quantity ?? product.quantity ?? 0) === 0 && product.can_archive !== false
                                  ? {
                                    key: 'archive',
                                    label: 'Archive',
                                    danger: true,
                                    onSelect: () => setConfirmProductAction({ type: 'archive', product }),
                                  }
                                  : null),
                            ].filter(Boolean)}
                          />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <Pagination {...pagination} />
          </>
        )}
      </section>

      {confirmProductAction ? (
        <div className="modal-overlay" onClick={() => setConfirmProductAction(null)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
            <h3>Archive Product</h3>
            <p className="text-ink/70">
              Archive “{confirmProductAction.product.product_name}”? It stays in history and can be restored later.
              Archive is blocked while stock remains or open transfers, restocks, or installments exist.
            </p>
            <div className="modal-actions">
              <button type="button" className="button secondary" onClick={() => setConfirmProductAction(null)}>Cancel</button>
              <button
                type="button"
                className="button"
                onClick={() => handleArchiveProduct(confirmProductAction.product)}
              >
                Confirm Archive
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {archiveBlocked ? (
        <div className="modal-overlay" onClick={() => setArchiveBlocked(null)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 460 }}>
            <h3>Cannot archive product</h3>
            <p className="text-ink/70">{archiveBlocked.message}</p>
            <div className="modal-actions">
              <button type="button" className="button" onClick={() => setArchiveBlocked(null)}>Understood</button>
            </div>
          </div>
        </div>
      ) : null}

      {showProductForm ? (() => {
        const filteredCats = categories.filter((c) => {
          const q = catSearch.trim().toLowerCase();
          return !q || `${formatCategoryCode(c.category_id)} ${c.category_name}`.toLowerCase().includes(q);
        });
        const visibleCats = showAllCats || catSearch.trim() ? filteredCats : filteredCats.slice(0, 5);
        const hiddenCatCount = Math.max(0, filteredCats.length - visibleCats.length);

        const filteredSups = supplierOptions.filter((s) => {
          const q = supSearch.trim().toLowerCase();
          return !q || `${formatSupplierCode(s.suppliers_id)} ${s.supplier_name} ${s.suppliers_id}`.toLowerCase().includes(q);
        });
        const visibleSups = showAllSups || supSearch.trim() ? filteredSups : filteredSups.slice(0, 4);
        const hiddenSupCount = Math.max(0, filteredSups.length - visibleSups.length);

        return (
          <div className="modal-overlay" onClick={() => setShowProductForm(false)}>
            <div className="modal-content pf-modal-content" role="dialog" aria-modal="true" aria-labelledby="pf-modal-title" onClick={(e) => e.stopPropagation()}>
              <div className="pf-header">
                <h3 id="pf-modal-title" className="pf-title">{editingProductId ? 'Edit Product' : 'Add Product'}</h3>
                <button type="button" className="pf-close" aria-label="Close" onClick={() => setShowProductForm(false)}>×</button>
              </div>
              <form onSubmit={handleProductSubmit}>
                <div className="pf-body">
                  <ProductImagePicker
                    currentUrl={imageUrl}
                    file={imageFile}
                    removed={imageRemoved}
                    showToast={showToast}
                    onFile={(next) => {
                      setImageFile(next);
                      setImageRemoved(false);
                    }}
                    onRemove={() => {
                      setImageFile(null);
                      setImageRemoved(true);
                    }}
                  />

                  <div className="pf-grid-2">
                    <div className="pf-field">
                      <label htmlFor="pf-name">Product Name <span className="required">*</span></label>
                      <input
                        id="pf-name"
                        type="text"
                        value={productForm.name}
                        onChange={(e) => setProductForm((prev) => ({ ...prev, name: e.target.value }))}
                        placeholder="e.g. Sofa"
                      />
                    </div>
                    <div className="pf-field">
                      <label htmlFor="pf-sku">SKU <span className="required">*</span></label>
                      <input
                        id="pf-sku"
                        type="text"
                        value={productForm.sku}
                        onChange={(e) => setProductForm((prev) => ({ ...prev, sku: e.target.value }))}
                        placeholder="SOFA-123"
                        disabled={Boolean(editingProductId)}
                      />
                    </div>
                  </div>

                  <div className="pf-grid-2">
                    <div className="pf-field">
                      <label htmlFor="pf-price">Unit Price</label>
                      <div className="pf-currency-wrap">
                        <span className="pf-currency-prefix" aria-hidden="true">₱</span>
                        <input
                          id="pf-price"
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder="0.00"
                          value={productForm.unit_price}
                          onChange={(e) => setProductForm((prev) => ({ ...prev, unit_price: e.target.value }))}
                        />
                      </div>
                    </div>
                    {editingProductId ? (
                      <div className="pf-field">
                        <label htmlFor="pf-status">Status</label>
                        <select
                          id="pf-status"
                          value={productForm.status}
                          onChange={(e) => setProductForm((prev) => ({ ...prev, status: e.target.value }))}
                        >
                          <option value="Active">Active</option>
                          <option value="Inactive">Inactive</option>
                        </select>
                      </div>
                    ) : null}
                  </div>

                  <fieldset className="pf-section">
                    <legend>Classification &amp; Sourcing</legend>

                    <div className="pf-field">
                      <label htmlFor="pf-cat-search">Category</label>
                      <div className="pf-search-row">
                        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ color: '#667085', flexShrink: 0 }}>
                          <circle cx="7" cy="7" r="5" stroke="currentColor" strokeWidth="1.5" />
                          <path d="M11 11l3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                        </svg>
                        <input
                          id="pf-cat-search"
                          type="search"
                          placeholder="Search or type category..."
                          value={catSearch}
                          onChange={(e) => setCatSearch(e.target.value)}
                        />
                        <button type="button" className="pf-browse-btn" onClick={() => setShowAllCats((v) => !v)}>
                          {showAllCats ? 'Show Less' : 'Browse All'}
                        </button>
                      </div>
                      <div className="pf-chips" role="group" aria-label="Categories">
                        {visibleCats.map((category) => {
                          const selected = String(productForm.category_id) === String(category.category_id);
                          return (
                            <button
                              key={category.category_id}
                              type="button"
                              className={`pf-chip${selected ? ' is-selected' : ''}`}
                              onClick={() => setProductForm((prev) => ({
                                ...prev,
                                category_id: selected ? '' : String(category.category_id),
                              }))}
                            >
                              {category.category_name}
                            </button>
                          );
                        })}
                        {hiddenCatCount > 0 ? (
                          <button type="button" className="pf-chip pf-chip--more" onClick={() => setShowAllCats(true)}>
                            + Browse {hiddenCatCount} Categories
                          </button>
                        ) : null}
                      </div>
                    </div>

                    <div className="pf-field">
                      <label htmlFor="pf-sup-search">Primary Supplier <span className="required">*</span></label>
                      <div className="pf-search-row">
                        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ color: '#667085', flexShrink: 0 }}>
                          <circle cx="7" cy="7" r="5" stroke="currentColor" strokeWidth="1.5" />
                          <path d="M11 11l3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                        </svg>
                        <input
                          id="pf-sup-search"
                          type="search"
                          placeholder="Search suppliers by name, code, or ID..."
                          value={supSearch}
                          onChange={(e) => setSupSearch(e.target.value)}
                        />
                        <button type="button" className="pf-browse-btn" onClick={() => setShowAllSups((v) => !v)}>
                          {showAllSups ? 'Show Less' : 'Browse All'}
                        </button>
                      </div>
                      <div className="pf-chips" role="group" aria-label="Suppliers">
                        {visibleSups.map((supplier) => {
                          const selected = String(productForm.supplier_id) === String(supplier.suppliers_id);
                          return (
                            <button
                              key={supplier.suppliers_id}
                              type="button"
                              className={`pf-chip${selected ? ' is-selected' : ''}`}
                              onClick={() => setProductForm((prev) => ({
                                ...prev,
                                supplier_id: String(supplier.suppliers_id),
                              }))}
                            >
                              {supplier.supplier_name}
                            </button>
                          );
                        })}
                        {hiddenSupCount > 0 ? (
                          <button type="button" className="pf-chip pf-chip--more" onClick={() => setShowAllSups(true)}>
                            + Browse {hiddenSupCount} Suppliers
                          </button>
                        ) : null}
                      </div>
                      <p className="pf-hint">One supplier per product. Warehouse restocks use this assignment.</p>
                    </div>
                  </fieldset>
                </div>

                <div className="pf-footer">
                  <button type="button" className="pf-btn-cancel" onClick={() => setShowProductForm(false)}>Cancel</button>
                  <button type="submit" className="pf-btn-submit">{editingProductId ? 'Save Changes' : 'Create Product'}</button>
                </div>
              </form>
            </div>
          </div>
        );
      })() : null}
    </div>
  );
}
