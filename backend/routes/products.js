import express from 'express';
import { allow, isUnscoped, requireRole, ROLE_SETS } from '../middleware/auth.js';

const CATALOG_OWNER_ROLES = ['operating_manager', 'super_admin'];
import { normalizeProductName, productNameConflict, productNameTaken } from '../lib/productName.js';
import {
  deleteProductImage,
  detectProductImage,
  productImageUrl,
  saveProductImage,
} from '../lib/productImages.js';
import { AUDIT_STATUS, writeAuditFromReq } from '../lib/auditLog.js';
import { notifyCatalogStakeholders } from '../lib/catalogNotifications.js';

const router = express.Router();
router.use(allow(ROLE_SETS.catalogRead, ROLE_SETS.catalogWrite));

const PRODUCT_DELETE_ROLES = ['operating_manager', 'super_admin'];
/** Only OM / super_admin may list or open archived (Inactive) products. */
const PRODUCT_ARCHIVE_VIEW_ROLES = new Set(['operating_manager', 'super_admin']);

function canViewArchivedProducts(user) {
  return PRODUCT_ARCHIVE_VIEW_ROLES.has(user?.roleSlug);
}

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/products
// Query params: branch_id, category, status, search, page, limit
// ──────────────────────────────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { branch_id, category, status, product_status, search, page = 1, limit = 50 } = req.query;

    // Branch staff always see their branch stock only.
    const scopedBranchId = !isUnscoped(user) && user.branchId != null
      ? Number(user.branchId)
      : (branch_id ? Number(branch_id) : null);

    const conditions = [];
    const params = [];
    let pIdx = 1;

    // Archived products are hidden from warehouse/sales/BM/etc.
    // Only operating managers (and super_admin) may request Inactive or All.
    const productStatus = String(product_status || '').trim();
    const allowArchived = canViewArchivedProducts(user);
    if (allowArchived && ['Active', 'Inactive'].includes(productStatus)) {
      conditions.push(`p.status = $${pIdx++}`);
      params.push(productStatus);
    } else if (allowArchived && productStatus.toLowerCase() === 'all') {
      // no status filter — include Active + archived
    } else {
      conditions.push("p.status = 'Active'");
    }

    let branchJoinParam = null;
    if (scopedBranchId != null && Number.isFinite(scopedBranchId)) {
      branchJoinParam = pIdx++;
      params.push(scopedBranchId);
    }
    if (category) {
      conditions.push(`p.category_id = $${pIdx++}`);
      params.push(Number(category));
    }
    if (status && scopedBranchId != null) {
      conditions.push(`i.stock_status = $${pIdx++}`);
      params.push(status);
    }
    if (search) {
      conditions.push(`(p.name ILIKE $${pIdx} OR p.sku ILIKE $${pIdx})`);
      params.push(`%${search}%`);
      pIdx++;
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (Number(page) - 1) * Number(limit);
    const limitIdx = pIdx++;
    const offsetIdx = pIdx++;
    params.push(Number(limit), offset);

    let query;
    if (branchJoinParam != null) {
      query = `
        SELECT
          p.id AS product_id,
          p.name AS product_name,
          p.sku,
          p.category_id,
          pc.category_name,
          p.unit_price,
          p.status,
          p.image_url,
          p.supplier_id,
          s.supplier_name,
          COALESCE(p.catalog_review_needed, FALSE) AS catalog_review_needed,
          (i.inventory_id IS NOT NULL) AS has_stock_record,
          COALESCE(i.available_stock, i.quantity, 0)::int AS quantity,
          COALESCE(i.available_stock, i.quantity, 0)::int AS available_stock,
          i.reorder_level,
          CASE
            WHEN i.inventory_id IS NULL THEN NULL
            WHEN COALESCE(i.available_stock, i.quantity, 0) <= 0 THEN 'Out of Stock'
            WHEN COALESCE(i.reorder_level, 0) > 0
              AND COALESCE(i.available_stock, i.quantity, 0) <= (COALESCE(i.reorder_level, 0) * 0.3)
              THEN 'Critical Stock'
            WHEN COALESCE(i.reorder_level, 0) > 0
              AND COALESCE(i.available_stock, i.quantity, 0) <= COALESCE(i.reorder_level, 0)
              THEN 'Low Stock'
            ELSE 'Sufficient'
          END AS stock_status,
          i.last_updated,
          b.name AS branch_name
        FROM products p
        LEFT JOIN product_categories pc ON pc.category_id = p.category_id
        LEFT JOIN suppliers s ON s.suppliers_id = p.supplier_id
        LEFT JOIN branch_inventory i ON i.product_id = p.id AND i.branch_id = $${branchJoinParam}
        LEFT JOIN branches b ON b.id = i.branch_id
        ${where}
        ORDER BY p.name
        LIMIT $${limitIdx} OFFSET $${offsetIdx}
      `;
    } else {
      query = `
        SELECT
          p.id AS product_id,
          p.name AS product_name,
          p.sku,
          p.category_id,
          pc.category_name,
          p.unit_price,
          p.status,
          p.image_url,
          p.supplier_id,
          s.supplier_name,
          COALESCE(p.catalog_review_needed, FALSE) AS catalog_review_needed,
          FALSE AS has_stock_record,
          COALESCE(SUM(COALESCE(i.available_stock, i.quantity, 0)), 0)::int AS quantity,
          COALESCE(SUM(COALESCE(i.available_stock, i.quantity, 0)), 0)::int AS available_stock,
          COALESCE(SUM(COALESCE(i.available_stock, i.quantity, 0)), 0)::int AS total_quantity,
          NULL::int AS reorder_level,
          CASE
            WHEN COALESCE(SUM(COALESCE(i.available_stock, i.quantity, 0)), 0) <= 0 THEN 'Out of Stock'
            WHEN COALESCE(SUM(COALESCE(i.available_stock, i.quantity, 0)), 0) <= 10 THEN 'Low Stock'
            ELSE 'Sufficient'
          END AS stock_status
        FROM products p
        LEFT JOIN product_categories pc ON pc.category_id = p.category_id
        LEFT JOIN suppliers s ON s.suppliers_id = p.supplier_id
        LEFT JOIN branch_inventory i ON i.product_id = p.id
        ${where}
        GROUP BY p.id, p.sku, p.category_id, pc.category_name, p.unit_price, p.status, p.image_url, p.supplier_id, s.supplier_name, p.catalog_review_needed
        ORDER BY p.name
        LIMIT $${limitIdx} OFFSET $${offsetIdx}
      `;
    }

    const result = await pool.query(query, params);

    const cats = await pool.query(
      `SELECT category_id, category_name FROM product_categories WHERE status='Active' ORDER BY category_name`
    );

    return res.status(200).json({
      success: true,
      data: result.rows,
      categories: cats.rows.map((r) => ({ category_id: r.category_id, category_name: r.category_name })),
    });
  } catch (err) {
    console.error('[Products] GET / error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch products.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/products/:id  — Product detail; branch roles only see own-branch stock
// ──────────────────────────────────────────────────────────────────────────────
router.get('/:id', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const scopedBranchId = !isUnscoped(user) && user.branchId != null
      ? Number(user.branchId)
      : null;

    const productResult = await pool.query(
      `SELECT p.id AS product_id,
              p.name AS product_name,
              p.sku,
              p.category_id,
              pc.category_name,
              p.unit_price,
              p.status,
              p.image_url,
              p.description,
              p.unit_type,
              p.reorder_point,
              p.supplier_id,
              s.supplier_name
       FROM products p
       LEFT JOIN product_categories pc ON pc.category_id = p.category_id
       LEFT JOIN suppliers s ON s.suppliers_id = p.supplier_id
       WHERE p.id = $1`,
      [req.params.id]
    );
    if (productResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Product not found.' });
    }
    if (
      String(productResult.rows[0].status) === 'Inactive'
      && !canViewArchivedProducts(user)
    ) {
      return res.status(404).json({
        success: false,
        message: 'Product not found or has been archived.',
      });
    }

    const inventoryParams = scopedBranchId != null
      ? [req.params.id, scopedBranchId]
      : [req.params.id];
    const inventoryResult = await pool.query(
      `SELECT
         i.inventory_id AS branch_inventory_id,
         i.branch_id,
         b.name    AS branch_name,
         i.product_id,
         i.available_stock,
         i.reorder_level,
         i.stock_status,
         i.last_updated,
         i.created_at,
         i.updated_at,
         COALESCE(pending.reserved, 0)::int AS pending_outbound,
         GREATEST(0, i.available_stock - COALESCE(pending.reserved, 0))::int AS available_to_transfer
       FROM branch_inventory i
       JOIN branches b ON b.id = i.branch_id
       LEFT JOIN LATERAL (
         SELECT COALESCE(SUM(qty), 0)::int AS reserved
         FROM (
           SELECT l.quantity AS qty
           FROM inventory_transfer_lines l
           JOIN inventory_transfers t ON t.transfer_id = l.transfer_id
           WHERE t.source_branch_id = i.branch_id
             AND l.product_id = i.product_id
             AND t.status IN ('Pending Approval', 'Submitted', 'Approved')
           UNION ALL
           SELECT t.quantity AS qty
           FROM inventory_transfers t
           WHERE t.source_branch_id = i.branch_id
             AND t.product_id = i.product_id
             AND t.status IN ('Pending Approval', 'Submitted', 'Approved')
             AND t.quantity IS NOT NULL AND t.quantity > 0
             AND NOT EXISTS (
               SELECT 1 FROM inventory_transfer_lines l2 WHERE l2.transfer_id = t.transfer_id
             )
         ) reserved_rows
       ) pending ON TRUE
       WHERE i.product_id = $1
         ${scopedBranchId != null ? 'AND i.branch_id = $2' : ''}
       ORDER BY b.name`,
      inventoryParams
    );

    const movementsResult = await pool.query(
      `SELECT sm.*, u.full_name AS performed_by_name, b.name AS branch_name
       FROM stock_movements sm
       LEFT JOIN users u ON u.id = sm.performed_by
       JOIN branches b ON b.id = sm.branch_id
       WHERE sm.product_id = $1
         ${scopedBranchId != null ? 'AND sm.branch_id = $2' : ''}
       ORDER BY sm.movement_date DESC
       LIMIT 20`,
      inventoryParams
    );

    return res.status(200).json({
      success: true,
      data: {
        ...productResult.rows[0],
        inventory: inventoryResult.rows,
        movements: movementsResult.rows,
      },
    });
  } catch (err) {
    console.error('[Products] GET /:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch product.' });
  }
});

function readProductImageBody(req, res, next) {
  express.raw({ type: () => true, limit: '2mb' })(req, res, (error) => {
    if (!error) return next();
    if (error.status === 413 || error.type === 'entity.too.large') {
      return res.status(413).json({ success: false, message: 'Image must be 2 MB or smaller.' });
    }
    return next(error);
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// POST /api/products/:id/image  — Replace the product photo
// DELETE /api/products/:id/image — Remove the product photo
// ──────────────────────────────────────────────────────────────────────────────
router.post('/:id/image', requireRole(CATALOG_OWNER_ROLES), readProductImageBody, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const productId = Number(req.params.id);
    if (!Number.isInteger(productId) || productId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid product id.' });
    }
    const detected = detectProductImage(req.body);
    if (!detected) {
      return res.status(400).json({
        success: false,
        message: 'Choose a JPG, PNG, or WebP image up to 2 MB.',
      });
    }
    const existing = await pool.query(`SELECT id FROM products WHERE id = $1`, [productId]);
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: 'Product not found.' });
    }
    await saveProductImage(productId, req.body, detected.ext);
    const imageUrl = productImageUrl(productId);
    await pool.query(
      `UPDATE products SET image_url = $1, updated_at = NOW() WHERE id = $2`,
      [imageUrl, productId]
    );
    return res.status(200).json({
      success: true,
      message: 'Product image saved.',
      data: { product_id: productId, image_url: imageUrl },
    });
  } catch (err) {
    console.error('[Products] POST /:id/image error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to save product image.' });
  }
});

router.delete('/:id/image', requireRole(CATALOG_OWNER_ROLES), async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const productId = Number(req.params.id);
    if (!Number.isInteger(productId) || productId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid product id.' });
    }
    const existing = await pool.query(`SELECT id FROM products WHERE id = $1`, [productId]);
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: 'Product not found.' });
    }
    await deleteProductImage(productId);
    await pool.query(
      `UPDATE products SET image_url = NULL, updated_at = NOW() WHERE id = $1`,
      [productId]
    );
    return res.status(200).json({
      success: true,
      message: 'Product image removed.',
      data: { product_id: productId, image_url: null },
    });
  } catch (err) {
    console.error('[Products] DELETE /:id/image error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to remove product image.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// POST /api/products  — Create product
// ──────────────────────────────────────────────────────────────────────────────
router.post('/', requireRole(CATALOG_OWNER_ROLES), async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const { name, sku, category_id, description, unit_price, unit_type, barcode, supplier_id, reorder_point, image_url } = req.body;
    const productName = normalizeProductName(name);
    const normalizedImage = typeof image_url === 'string' && image_url.trim() ? image_url.trim() : null;

    if (!productName || !sku) {
      return res.status(400).json({ success: false, message: 'name and sku are required.' });
    }
    const supplierId = Number(supplier_id);
    if (!Number.isFinite(supplierId) || supplierId <= 0) {
      return res.status(400).json({ success: false, message: 'A primary supplier is required.' });
    }
    const supplierCheck = await pool.query(
      `SELECT suppliers_id FROM suppliers
       WHERE suppliers_id = $1 AND COALESCE(status, 'Active') = 'Active'`,
      [supplierId]
    );
    if (!supplierCheck.rows.length) {
      return res.status(400).json({ success: false, message: 'Selected supplier is missing or inactive.' });
    }
    if (normalizedImage && !(normalizedImage.startsWith('data:image/') || /^https?:\/\//i.test(normalizedImage))) {
      return res.status(400).json({ success: false, message: 'image_url must be an image upload or URL.' });
    }
    if (await productNameTaken(pool, productName)) {
      return res.status(409).json({ success: false, message: 'A product with this name already exists.' });
    }

    const skuCheck = await pool.query(`SELECT id FROM products WHERE sku = $1`, [sku.toUpperCase().trim()]);
    if (skuCheck.rows.length > 0) {
      return res.status(409).json({ success: false, message: 'SKU already exists.' });
    }

    const result = await pool.query(
      `INSERT INTO products (name, sku, category_id, description, unit_price, unit_type, barcode, supplier_id, reorder_point, image_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING id AS product_id`,
      [
        productName,
        sku.toUpperCase().trim(),
        category_id ? Number(category_id) : null,
        description || null,
        Number(unit_price) || 0,
        unit_type || 'Unit',
        barcode || null,
        supplierId,
        Number(reorder_point) || 5,
        normalizedImage,
      ]
    );

    await writeAuditFromReq(pool, req, {
      module: 'Products',
      activity: 'Create Product',
      action: 'Create Product',
      description: `Created product ${productName} (SKU ${sku.toUpperCase().trim()}).`,
      status: AUDIT_STATUS.CREATED,
      affectedRecord: `product:${result.rows[0].product_id}`,
    });
    await notifyCatalogStakeholders(pool, {
      title: 'Product catalog updated',
      message: `New product ${productName} (${sku.toUpperCase().trim()}) was added to the catalog.`,
      relatedEntity: 'product',
      relatedId: result.rows[0].product_id,
    });

    return res.status(201).json({ success: true, message: 'Product created.', data: result.rows[0] });
  } catch (err) {
    const nameConflict = productNameConflict(err);
    if (nameConflict) return res.status(409).json({ success: false, message: nameConflict });
    console.error('[Products] POST / error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to create product.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// PUT /api/products/:id  — Update product
// ──────────────────────────────────────────────────────────────────────────────
router.put('/:id', requireRole(CATALOG_OWNER_ROLES), async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const { name, category_id, description, unit_price, unit_type, barcode, supplier_id, reorder_point, status, image_url } = req.body;
    const productId = Number(req.params.id);
    const productName = name !== undefined ? normalizeProductName(name) : undefined;

    const existing = await pool.query(`SELECT id FROM products WHERE id = $1`, [productId]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Product not found.' });
    }
    if (name !== undefined && !productName) {
      return res.status(400).json({ success: false, message: 'A product name is required.' });
    }
    if (productName && await productNameTaken(pool, productName, productId)) {
      return res.status(409).json({ success: false, message: 'A product with this name already exists.' });
    }
    if (image_url !== undefined && image_url !== null && String(image_url).trim()) {
      const normalizedImage = String(image_url).trim();
      if (!(normalizedImage.startsWith('data:image/') || /^https?:\/\//i.test(normalizedImage))) {
        return res.status(400).json({ success: false, message: 'image_url must be an image upload or URL.' });
      }
    }

    const updates = [];
    const params = [];
    let pIdx = 1;

    if (productName) { updates.push(`name = $${pIdx++}`); params.push(productName); }
    if (category_id !== undefined) { updates.push(`category_id = $${pIdx++}`); params.push(category_id ? Number(category_id) : null); }
    if (description !== undefined) { updates.push(`description = $${pIdx++}`); params.push(description || null); }
    if (unit_price !== undefined) { updates.push(`unit_price = $${pIdx++}`); params.push(Number(unit_price)); }
    if (unit_type) { updates.push(`unit_type = $${pIdx++}`); params.push(unit_type); }
    if (barcode !== undefined) { updates.push(`barcode = $${pIdx++}`); params.push(barcode || null); }
    if (supplier_id !== undefined) {
      const nextSupplierId = Number(supplier_id);
      if (!Number.isFinite(nextSupplierId) || nextSupplierId <= 0) {
        return res.status(400).json({ success: false, message: 'A primary supplier is required.' });
      }
      const supplierCheck = await pool.query(
        `SELECT suppliers_id FROM suppliers
         WHERE suppliers_id = $1 AND COALESCE(status, 'Active') = 'Active'`,
        [nextSupplierId]
      );
      if (!supplierCheck.rows.length) {
        return res.status(400).json({ success: false, message: 'Selected supplier is missing or inactive.' });
      }
      updates.push(`supplier_id = $${pIdx++}`);
      params.push(nextSupplierId);
    }
    if (reorder_point !== undefined) { updates.push(`reorder_point = $${pIdx++}`); params.push(Number(reorder_point)); }
    if (status) { updates.push(`status = $${pIdx++}`); params.push(status); }
    if (image_url !== undefined) {
      updates.push(`image_url = $${pIdx++}`);
      params.push(image_url && String(image_url).trim() ? String(image_url).trim() : null);
    }

    if (!updates.length) return res.status(400).json({ success: false, message: 'No fields to update.' });

    params.push(productId);
    const result = await pool.query(
      `UPDATE products SET ${updates.join(', ')}, updated_at = NOW() WHERE id = $${pIdx} RETURNING id AS product_id`,
      params
    );

    if (result.rows.length === 0) return res.status(404).json({ success: false, message: 'Product not found.' });

    await writeAuditFromReq(pool, req, {
      module: 'Products',
      activity: 'Edit Product',
      action: 'Edit Product',
      description: `Edited product #${productId}${productName ? ` (${productName})` : ''}.`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `product:${productId}`,
    });
    await notifyCatalogStakeholders(pool, {
      title: 'Product catalog updated',
      message: `Product #${productId}${productName ? ` (${productName})` : ''} was edited by Operating Manager.`,
      relatedEntity: 'product',
      relatedId: productId,
    });

    return res.status(200).json({ success: true, message: 'Product updated.', data: result.rows[0] });
  } catch (err) {
    const nameConflict = productNameConflict(err);
    if (nameConflict) return res.status(409).json({ success: false, message: nameConflict });
    console.error('[Products] PUT /:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update product.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// DELETE /api/products/:id
// Query: mode=archive (default) | mode=hard
// Archive sets status=Inactive. Hard delete only when no operational refs remain.
// Hard delete: operating_manager / super_admin only.
// ──────────────────────────────────────────────────────────────────────────────
router.delete('/:id', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const productId = Number(req.params.id);
    const mode = String(req.query.mode || 'archive').toLowerCase();

    if (!Number.isFinite(productId)) {
      return res.status(400).json({ success: false, message: 'Invalid product id.' });
    }

    const existing = await pool.query(
      `SELECT id, name, sku, status FROM products WHERE id = $1`,
      [productId]
    );
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: 'Product not found.' });
    }

    if (mode === 'hard') {
      if (!PRODUCT_DELETE_ROLES.includes(req.currentUser?.roleSlug)) {
        return res.status(403).json({
          success: false,
          message: 'Only operating managers can permanently delete products.',
        });
      }

      const refs = await pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM branch_inventory WHERE product_id = $1) AS inventory_rows,
           (SELECT COUNT(*)::int FROM sales_invoice_items WHERE product_id = $1) AS sale_rows,
           (SELECT COUNT(*)::int FROM stock_movements WHERE product_id = $1) AS movement_rows,
           (SELECT COUNT(*)::int FROM restocks WHERE product_id = $1) AS restock_rows,
           (SELECT COUNT(*)::int FROM inventory_transfers WHERE product_id = $1) AS transfer_rows,
           (SELECT COUNT(*)::int FROM central_inventory WHERE product_id = $1) AS central_rows`,
        [productId]
      );
      const usage = refs.rows[0] || {};
      const blocking = Object.entries(usage)
        .filter(([, count]) => Number(count) > 0)
        .map(([key, count]) => `${key.replace(/_rows$/, '')}: ${count}`);

      if (blocking.length) {
        return res.status(409).json({
          success: false,
          message: `Cannot permanently delete this product because it is still referenced (${blocking.join(', ')}). Archive it instead.`,
          data: usage,
        });
      }

      await deleteProductImage(productId);
      await pool.query(`DELETE FROM products WHERE id = $1`, [productId]);
      await writeAuditFromReq(pool, req, {
        module: 'Products',
        activity: 'Delete Product',
        action: 'Delete Product',
        description: `Permanently deleted product ${existing.rows[0].name} (${existing.rows[0].sku}).`,
        status: AUDIT_STATUS.DELETED,
        affectedRecord: `product:${productId}`,
      });
      return res.status(200).json({
        success: true,
        message: 'Product permanently deleted.',
        data: { product_id: productId, mode: 'hard' },
      });
    }

    // Soft archive
    if (existing.rows[0].status === 'Inactive') {
      return res.status(200).json({
        success: true,
        message: 'Product is already archived.',
        data: { product_id: productId, status: 'Inactive', mode: 'archive' },
      });
    }

    const blockers = await pool.query(
      `SELECT
         COALESCE((SELECT SUM(available_stock)::int FROM branch_inventory WHERE product_id = $1), 0) AS total_stock,
         (
           SELECT COUNT(DISTINCT t.transfer_id)::int
           FROM inventory_transfers t
           LEFT JOIN inventory_transfer_lines l ON l.transfer_id = t.transfer_id
           WHERE t.status IN ('Pending Approval', 'Submitted', 'Approved', 'In Transit')
             AND (t.product_id = $1 OR l.product_id = $1)
         ) AS open_transfers,
         (
           SELECT COUNT(DISTINCT rh.restock_id)::int
           FROM restock_headers rh
           JOIN restock_lines rl ON rl.restock_id = rh.restock_id
           WHERE rl.product_id = $1
             AND rh.status IN ('Pending', 'Submitted', 'Pending Approval')
         ) AS open_restocks,
         (
           SELECT COUNT(*)::int
           FROM sales_invoice_items sii
           JOIN sales_invoices si ON si.sales_invoices_id = sii.sales_invoices_id
           WHERE sii.product_id = $1
             AND (
               COALESCE(si.payment_status, '') ILIKE '%installment%'
               OR COALESCE(si.payment_type, '') ILIKE '%installment%'
             )
             AND COALESCE(si.status, '') NOT IN ('Cancelled', 'Void', 'Fully Paid')
         ) AS open_installments`,
      [productId]
    );
    const block = blockers.rows[0] || {};
    const reasons = [];
    if (Number(block.total_stock) > 0) reasons.push(`total stock is ${Number(block.total_stock)}`);
    if (Number(block.open_transfers) > 0) reasons.push(`${Number(block.open_transfers)} open transfer(s)`);
    if (Number(block.open_restocks) > 0) reasons.push(`${Number(block.open_restocks)} open restock(s)`);
    if (Number(block.open_installments) > 0) reasons.push(`${Number(block.open_installments)} open installment sale(s)`);
    if (reasons.length) {
      return res.status(409).json({
        success: false,
        message: `Cannot archive this product because ${reasons.join(', ')}. Clear stock and open documents first.`,
        data: block,
      });
    }

    await pool.query(
      `UPDATE products SET status = 'Inactive', updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
      [productId]
    );

    await writeAuditFromReq(pool, req, {
      module: 'Products',
      activity: 'Archive Product',
      action: 'Archive Product',
      description: `Archived product ${existing.rows[0].name} (${existing.rows[0].sku}).`,
      status: AUDIT_STATUS.ARCHIVED,
      affectedRecord: `product:${productId}`,
    });
    await notifyCatalogStakeholders(pool, {
      title: 'Product archived',
      message: `Product ${existing.rows[0].name} (${existing.rows[0].sku}) was archived and removed from active catalogs.`,
      relatedEntity: 'product',
      relatedId: productId,
    });

    return res.status(200).json({
      success: true,
      message: 'Product archived.',
      data: { product_id: productId, status: 'Inactive', mode: 'archive' },
    });
  } catch (err) {
    console.error('[Products] DELETE /:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to delete product.' });
  }
});

export default router;
