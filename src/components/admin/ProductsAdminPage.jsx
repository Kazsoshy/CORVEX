import { useCallback, useEffect, useState } from 'react';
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
                    <th>Stock</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {!rows.length ? (
                    <tr>
                      <td colSpan={8}>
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
                        <td>{product.total_quantity ?? product.quantity ?? '—'}</td>
                        <td><StatusBadge status={product.status || product.stock_status} /></td>
                        <td className="table-actions">
                          <RowActionMenu
                            items={[
                              { key: 'edit', label: 'Edit', onSelect: () => openEditProduct(product) },
                              String(product.status) === 'Inactive'
                                ? { key: 'restore', label: 'Restore', onSelect: () => handleRestoreProduct(product) }
                                : {
                                  key: 'archive',
                                  label: 'Archive',
                                  danger: true,
                                  onSelect: () => setConfirmProductAction({ type: 'archive', product }),
                                },
                            ]}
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

      {showProductForm ? (
        <div className="modal-overlay" onClick={() => setShowProductForm(false)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
            <h3>{editingProductId ? 'Edit Product' : 'Add Product'}</h3>
            <form onSubmit={handleProductSubmit}>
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
              <div className="form-group">
                <label>Product Name <span className="required">*</span></label>
                <input
                  type="text"
                  value={productForm.name}
                  onChange={(e) => setProductForm((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder="e.g. Sofa"
                />
              </div>
              <div className="form-group">
                <label>SKU <span className="required">*</span></label>
                <input
                  type="text"
                  value={productForm.sku}
                  onChange={(e) => setProductForm((prev) => ({ ...prev, sku: e.target.value }))}
                  placeholder="SOFA-123"
                  disabled={Boolean(editingProductId)}
                />
              </div>
              <div className="form-group">
                <label>Category</label>
                <select
                  className="filter-select"
                  value={productForm.category_id}
                  onChange={(e) => setProductForm((prev) => ({ ...prev, category_id: e.target.value }))}
                >
                  <option value="">No category</option>
                  {categories.map((category) => (
                    <option key={category.category_id} value={category.category_id}>
                      {formatCategoryCode(category.category_id)} · {category.category_name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-group">
                <label>Primary Supplier <span className="required">*</span></label>
                <select
                  className="filter-select"
                  value={productForm.supplier_id}
                  onChange={(e) => setProductForm((prev) => ({ ...prev, supplier_id: e.target.value }))}
                  required
                >
                  <option value="">Select supplier</option>
                  {supplierOptions.map((supplier) => (
                    <option key={supplier.suppliers_id} value={supplier.suppliers_id}>
                      {formatSupplierCode(supplier.suppliers_id)} · {supplier.supplier_name}
                    </option>
                  ))}
                </select>
                <p className="muted" style={{ margin: '6px 0 0', fontSize: '0.8rem' }}>
                  One supplier per product. Warehouse restocks use this assignment.
                </p>
              </div>
              <div className="form-group">
                <label>Unit Price</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={productForm.unit_price}
                  onChange={(e) => setProductForm((prev) => ({ ...prev, unit_price: e.target.value }))}
                />
              </div>
              {editingProductId ? (
                <div className="form-group">
                  <label>Status</label>
                  <select
                    className="filter-select"
                    value={productForm.status}
                    onChange={(e) => setProductForm((prev) => ({ ...prev, status: e.target.value }))}
                  >
                    <option value="Active">Active</option>
                    <option value="Inactive">Inactive</option>
                  </select>
                </div>
              ) : null}
              <div className="modal-actions">
                <button type="button" className="button secondary" onClick={() => setShowProductForm(false)}>Cancel</button>
                <button type="submit" className="button">{editingProductId ? 'Save Changes' : 'Create Product'}</button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
