import express from 'express';
import { requireAuth, requireRole, requireAssignedBranch, isUnscoped, ROLE_SETS } from '../middleware/auth.js';
import {
  logWarehouseAudit,
  upsertBranchInventoryStock,
} from '../lib/branchInventoryStock.js';
import {
  notifyRestockSubmitted,
  notifyStockCountSubmitted,
  notifyTransferCompleted,
  notifyTransferDecision,
  notifyTransferScheduleChange,
  notifyTransferShipped,
  notifyTransferSubmitted,
} from '../lib/inventoryTransferNotifications.js';
import {
  computeDeliveryStatus,
  deliverySelectColumns,
  findVehicleDeliveryConflicts,
  listBranchVehiclesWithAvailability,
  loadDeliveryHistory,
  loadVehicleForBranch,
  parseIsoDateOnly,
  recordDeliveryHistory,
  toIsoDateOnly,
  withIsoTransferDates,
} from '../lib/inventoryTransferDelivery.js';
import {
  getAvailableToTransfer,
  loadRestockLines,
  loadTransferLines,
  manilaToday,
  nextDeliveryRef,
  nextRestockRef,
  nextStockCountRef,
  nextTransferRef,
  openTransferFlowJoinSql,
  parseDocumentLines,
  receiveTransferStock,
  shipTransferStock,
  summarizeLines,
} from '../lib/inventoryDocuments.js';
import { publishStockAlerts } from '../lib/operationalNotifications.js';
import { normalizeProductName, productNameConflict, productNameTaken } from '../lib/productName.js';
import {
  parseMovementDocument,
  selectMatchingGroups,
} from '../lib/stockMovementGroups.js';
import { AUDIT_STATUS, writeAuditFromReq } from '../lib/auditLog.js';
import { getSystemSettingMeta } from '../lib/systemSettingMeta.js';
import {
  CATALOG_POLICY_KEY,
  findCatalogInactivityCandidates,
  loadCatalogPolicies,
  normalizeCatalogPolicies,
  saveCatalogPolicies,
  validateCatalogPolicies,
} from '../lib/catalogPolicies.js';

const TRANSFER_APPROVER_ROLES = new Set(['branch_manager', 'operating_manager', 'super_admin']);
/** Stock mutations (restock / count / transfer create / product create) — warehouse only.
 *  OM/BM approve designated documents; they do not create routine warehouse receipts. */
const INVENTORY_WRITER_ROLES = ['inventory_staff', 'super_admin'];
const INVENTORY_APPROVER_ROLES = ['branch_manager', 'operating_manager', 'super_admin'];
/** FR-25 Option B: Warehouse may read cross-branch availability; writes stay on assigned branch. */
const BRANCH_AVAILABILITY_ROLES = ['inventory_staff', 'branch_manager'];

const router = express.Router();
router.use(requireRole(ROLE_SETS.inventory), requireAssignedBranch);

/**
 * Reject stock writes that name a foreign branch.
 * requireBranchScope already blocks mismatched body.branch_id; this keeps the rule local to writers.
 */
function rejectForeignInventoryWrite(req, res) {
  const user = req.currentUser;
  if (!user || isUnscoped(user)) return false;
  const raw = req.body?.branch_id;
  if (raw == null || raw === '') return false;
  const requested = Number(raw);
  if (!Number.isFinite(requested)) {
    res.status(400).json({ success: false, message: 'Invalid branch_id.' });
    return true;
  }
  if (requested !== Number(user.branchId)) {
    res.status(403).json({
      success: false,
      message: 'Access denied: you can only update inventory for your assigned branch.',
    });
    return true;
  }
  return false;
}

router.get('/catalog-policies', requireAuth, requireRole(ROLE_SETS.org), async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const policies = await loadCatalogPolicies(pool);
    const meta = await getSystemSettingMeta(pool, CATALOG_POLICY_KEY);
    return res.status(200).json({ success: true, data: policies, meta });
  } catch (err) {
    console.error('[Inventory] GET /catalog-policies error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load catalog policies.' });
  }
});

router.put('/catalog-policies', requireAuth, requireRole(ROLE_SETS.org), async (req, res) => {
  try {
    const validated = validateCatalogPolicies(req.body);
    if (validated.error) {
      return res.status(400).json({ success: false, message: validated.error });
    }
    const pool = req.app.locals.pool;
    const policies = await saveCatalogPolicies(pool, validated.policies);
    await writeAuditFromReq(pool, req, {
      module: 'Org Policies',
      activity: 'Update Catalog Policies',
      action: 'Update Catalog Policies',
      description: `Updated catalog inactivity policy (mode=${policies.inactivity.mode}, days=${policies.inactivity.inactivityDays ?? 'n/a'}).`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: 'system_settings:catalog_policies',
    });
    const meta = await getSystemSettingMeta(pool, CATALOG_POLICY_KEY);
    return res.status(200).json({ success: true, message: 'Catalog policies saved.', data: policies, meta });
  } catch (err) {
    console.error('[Inventory] PUT /catalog-policies error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to save catalog policies.' });
  }
});

router.get('/catalog-policies/inactivity-preview', requireAuth, requireRole(ROLE_SETS.org), async (req, res) => {
  try {
    const days = Number(req.query.days);
    if (!Number.isInteger(days) || days < 1) {
      return res.status(400).json({ success: false, message: 'Provide a valid days threshold.' });
    }
    const policies = normalizeCatalogPolicies({
      inactivity: { mode: 'notify', inactivityDays: days, preserveHistory: true },
    });
    const candidates = await findCatalogInactivityCandidates(req.app.locals.pool, policies);
    return res.status(200).json({
      success: true,
      data: {
        products: candidates.products.map((row) => ({
          id: row.product_id,
          name: row.product_name,
          sku: row.sku,
          lastActivityAt: row.last_activity_at,
          totalStock: row.total_stock,
        })),
        suppliers: candidates.suppliers.map((row) => ({
          id: row.suppliers_id,
          name: row.supplier_name,
          lastActivityAt: row.last_activity_at,
          linkedStock: row.linked_stock,
        })),
        categories: candidates.categories.map((row) => ({
          id: row.category_id,
          name: row.category_name,
          lastActivityAt: row.last_activity_at,
          linkedStock: row.linked_stock,
        })),
      },
    });
  } catch (err) {
    console.error('[Inventory] GET /catalog-policies/inactivity-preview error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to preview inactive catalog items.' });
  }
});

router.get('/central', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const scopedBranchId = isUnscoped(req.currentUser) ? null : req.currentUser.branchId;
    const branchParams = scopedBranchId != null ? [scopedBranchId] : [];
    const branchOnlySql = scopedBranchId != null ? 'AND b.id = $1' : '';
    const movementBranchSql = scopedBranchId != null ? 'AND sm.branch_id = $1' : '';
    const alertBranchSql = scopedBranchId != null ? 'AND bi.branch_id = $1' : '';

    const [productsResult, metricsResult, byBranchResult, alertsResult, movementsResult] = await Promise.all([
      pool.query(
        `SELECT p.id AS product_id,
                p.name AS product_name,
                p.sku,
                p.category_id,
                pc.category_name,
                p.supplier_id,
                s.supplier_name,
                COALESCE(p.reorder_point, 0)::int AS reorder_point,
                COALESCE(ci.total_quantity, 0)::int AS central_quantity,
                COALESCE(ci.branch_count, 0)::int AS branch_count,
                ci.updated_at AS centralized_at,
                COALESCE(SUM(bi.available_stock), 0)::int AS branch_total,
                COUNT(bi.inventory_id)::int AS inventory_rows,
                COUNT(*) FILTER (
                  WHERE bi.available_stock <= 0
                     OR bi.stock_status IN ('Out of Stock', 'Critical Stock', 'Low Stock')
                     OR (bi.reorder_level > 0 AND bi.available_stock <= bi.reorder_level)
                )::int AS alert_rows,
                (
                  SELECT COALESCE(json_agg(
                    json_build_object(
                      'branch_id', b.id,
                      'branch_name', b.name,
                      'available_stock', stock.available_stock,
                      'reorder_level', stock.reorder_level,
                      'stock_status', stock.stock_status
                    )
                    ORDER BY b.name
                  ), '[]'::json)
                  FROM branches b
                  LEFT JOIN branch_inventory stock
                    ON stock.branch_id = b.id AND stock.product_id = p.id
                  WHERE b.status = 'Active'
                    ${scopedBranchId != null ? 'AND b.id = $1' : ''}
                ) AS branches
         FROM products p
         LEFT JOIN product_categories pc ON pc.category_id = p.category_id
         LEFT JOIN suppliers s ON s.suppliers_id = p.supplier_id
         LEFT JOIN central_inventory ci ON ci.product_id = p.id
         LEFT JOIN branch_inventory bi ON bi.product_id = p.id
           ${scopedBranchId != null ? 'AND bi.branch_id = $1' : ''}
         WHERE COALESCE(p.status, 'Active') = 'Active'
         GROUP BY p.id, p.name, p.sku, p.category_id, pc.category_name, p.supplier_id, s.supplier_name,
                  p.reorder_point, ci.total_quantity, ci.branch_count, ci.updated_at
         ORDER BY p.name`,
        branchParams
      ),
      pool.query(
        scopedBranchId != null
          ? `SELECT
               COALESCE((SELECT SUM(available_stock)::int FROM branch_inventory WHERE branch_id = $1), 0) AS total_stock,
               COALESCE((SELECT SUM(available_stock)::int FROM branch_inventory WHERE branch_id = $1), 0) AS central_total,
               (SELECT COUNT(*)::int FROM branch_inventory WHERE branch_id = $1) AS products_tracked,
               (
                 SELECT COUNT(*)::int FROM branch_inventory
                 WHERE branch_id = $1
                   AND available_stock > 0
                   AND (
                     stock_status IN ('Low Stock', 'Critical Stock')
                     OR (reorder_level > 0 AND available_stock <= reorder_level)
                   )
               ) AS low_stock,
               (
                 SELECT COUNT(*)::int FROM branch_inventory
                 WHERE branch_id = $1
                   AND (available_stock <= 0 OR stock_status = 'Out of Stock')
               ) AS out_of_stock,
               1 AS branches_with_stock,
               1 AS active_branches,
               (
                 SELECT COUNT(*)::int FROM branch_inventory WHERE branch_id = $1
               ) AS aligned_products`
          : `SELECT
           COALESCE((SELECT SUM(available_stock)::int FROM branch_inventory), 0) AS total_stock,
           COALESCE((SELECT SUM(total_quantity)::int FROM central_inventory), 0) AS central_total,
           (SELECT COUNT(*)::int FROM products WHERE COALESCE(status, 'Active') = 'Active') AS products_tracked,
           (
             SELECT COUNT(*)::int FROM branch_inventory
             WHERE available_stock > 0
               AND (
                 stock_status IN ('Low Stock', 'Critical Stock')
                 OR (reorder_level > 0 AND available_stock <= reorder_level)
               )
           ) AS low_stock,
           (
             SELECT COUNT(*)::int FROM branch_inventory
             WHERE available_stock <= 0 OR stock_status = 'Out of Stock'
           ) AS out_of_stock,
           (SELECT COUNT(DISTINCT branch_id)::int FROM branch_inventory) AS branches_with_stock,
           (SELECT COUNT(*)::int FROM branches WHERE status = 'Active') AS active_branches,
           (
             SELECT COUNT(*)::int
             FROM products p
             LEFT JOIN central_inventory ci ON ci.product_id = p.id
             LEFT JOIN (
               SELECT product_id, SUM(available_stock)::int AS branch_total
               FROM branch_inventory
               GROUP BY product_id
             ) bt ON bt.product_id = p.id
             WHERE COALESCE(p.status, 'Active') = 'Active'
               AND COALESCE(ci.total_quantity, 0) = COALESCE(bt.branch_total, 0)
           ) AS aligned_products`,
        branchParams
      ),
      pool.query(
        `SELECT
           b.id AS branch_id,
           b.name AS branch_name,
           b.address,
           b.address_street,
           b.address_city,
           b.region,
           COALESCE(SUM(bi.available_stock), 0)::int AS total_units,
           COUNT(bi.inventory_id)::int AS products_stocked,
           COUNT(*) FILTER (
             WHERE bi.available_stock > 0
               AND (
                 bi.stock_status IN ('Low Stock', 'Critical Stock')
                 OR (bi.reorder_level > 0 AND bi.available_stock <= bi.reorder_level)
               )
           )::int AS low_stock,
           COUNT(*) FILTER (
             WHERE bi.available_stock <= 0 OR bi.stock_status = 'Out of Stock'
           )::int AS out_of_stock,
           (
             SELECT COUNT(*)::int
             FROM territories t
             WHERE t.branch_id = b.id
               AND COALESCE(t.status, 'Active') = 'Active'
           )::int AS territory_count,
           COALESCE(NULLIF(TRIM(b.address), ''), NULLIF(TRIM(b.region), ''), 'Address pending') AS areas_covered
         FROM branches b
         LEFT JOIN branch_inventory bi ON bi.branch_id = b.id
         WHERE b.status = 'Active'
           ${branchOnlySql}
         GROUP BY b.id, b.name, b.address, b.address_street, b.address_city, b.region
         ORDER BY total_units DESC, b.name`,
        branchParams
      ),
      pool.query(
        `SELECT
           bi.inventory_id,
           bi.branch_id,
           b.name AS branch_name,
           bi.product_id,
           p.name AS product_name,
           p.sku,
           bi.available_stock,
           bi.reorder_level,
           COALESCE(
             NULLIF(bi.stock_status, ''),
             CASE
               WHEN bi.available_stock <= 0 THEN 'Out of Stock'
               WHEN bi.reorder_level > 0 AND bi.available_stock <= bi.reorder_level THEN 'Low Stock'
               ELSE 'Sufficient'
             END
           ) AS stock_status,
           bi.updated_at
         FROM branch_inventory bi
         JOIN products p ON p.id = bi.product_id
         JOIN branches b ON b.id = bi.branch_id
         WHERE (
              bi.available_stock <= 0
              OR bi.stock_status IN ('Out of Stock', 'Critical Stock', 'Low Stock')
              OR (bi.reorder_level > 0 AND bi.available_stock <= bi.reorder_level)
           )
           ${alertBranchSql}
         ORDER BY
           CASE
             WHEN bi.available_stock <= 0 OR bi.stock_status = 'Out of Stock' THEN 0
             WHEN bi.stock_status = 'Critical Stock' THEN 1
             ELSE 2
           END,
           bi.available_stock ASC
         LIMIT 25`,
        branchParams
      ),
      pool.query(
        `SELECT
           sm.id AS movement_id,
           sm.movement_ref,
           sm.type,
           sm.quantity,
           sm.movement_date,
           sm.created_at,
           p.name AS product_name,
           b.name AS branch_name
         FROM stock_movements sm
         JOIN products p ON p.id = sm.product_id
         LEFT JOIN branches b ON b.id = sm.branch_id
         WHERE 1=1
           ${movementBranchSql}
         ORDER BY sm.created_at DESC NULLS LAST, sm.id DESC
         LIMIT 12`,
        branchParams
      ),
    ]);

    const data = productsResult.rows.map((row) => {
      const branchTotal = Number(row.branch_total) || 0;
      const centralQuantity = scopedBranchId != null
        ? branchTotal
        : Number(row.central_quantity) || 0;
      return {
        ...row,
        central_quantity: centralQuantity,
        branch_count: scopedBranchId != null ? (branchTotal > 0 || Number(row.inventory_rows) > 0 ? 1 : 0) : Number(row.branch_count) || 0,
        branch_total: branchTotal,
        aligned: centralQuantity === branchTotal,
      };
    });

    const metrics = metricsResult.rows[0] || {};
    const totalStock = Number(metrics.total_stock) || 0;
    const byBranch = byBranchResult.rows.map((row) => {
      const units = Number(row.total_units) || 0;
      return {
        ...row,
        total_units: units,
        share_pct: totalStock > 0 ? Math.round((units / totalStock) * 1000) / 10 : 0,
      };
    });

    return res.json({
      success: true,
      data,
      byBranch,
      alerts: alertsResult.rows,
      recentMovements: movementsResult.rows,
      summary: {
        products: data.length,
        aligned: data.filter((row) => row.aligned).length,
        totalStock,
        centralTotal: Number(metrics.central_total) || 0,
        productsTracked: Number(metrics.products_tracked) || data.length,
        lowStock: Number(metrics.low_stock) || 0,
        outOfStock: Number(metrics.out_of_stock) || 0,
        branchesWithStock: Number(metrics.branches_with_stock) || 0,
        activeBranches: Number(metrics.active_branches) || byBranch.length,
        alignedProducts: Number(metrics.aligned_products) || data.filter((row) => row.aligned).length,
        lastSyncedAt: new Date().toISOString(),
      },
    });
  } catch (err) {
    console.error('[Inventory] GET /central error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load central inventory.' });
  }
});

// Rebuild central_inventory from live branch_inventory (single source of truth).
router.post('/central/realign', requireAuth, requireRole(['operating_manager', 'super_admin', 'inventory_staff']), async (req, res) => {
  const pool = req.app.locals.pool;
  try {
    const check = await pool.query(
      `SELECT COUNT(*)::int AS products
       FROM central_inventory`
    );
    const products = Number(check.rows[0]?.products) || 0;
    await logWarehouseAudit(
      pool,
      req.currentUser.id,
      'Central Inventory Realign',
      `Confirmed central view for ${products} products`
    );
    return res.json({
      success: true,
      message: 'Central inventory is the live sum of branch stock.',
      summary: {
        products,
        aligned: products,
      },
    });
  } catch (err) {
    console.error('[Inventory] POST /central/realign error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to read central inventory.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/inventory-transfers
// ──────────────────────────────────────────────────────────────────────────────
router.get('/transfers', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { status } = req.query;

    const conditions = [];
    const params = [];
    let pIdx = 1;

    if (!isUnscoped(user)) {
      conditions.push(`(it.source_branch_id = $${pIdx} OR it.destination_branch_id = $${pIdx})`);
      params.push(user.branchId);
      pIdx++;
    }
    if (status && status !== 'All') {
      if (String(status).toLowerCase() === 'pending') {
        conditions.push(`it.status IN ('Pending Approval', 'Submitted')`);
      } else {
        conditions.push(`it.status = $${pIdx++}`);
        params.push(status);
      }
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const result = await pool.query(
      `SELECT
         it.transfer_id, it.transfer_ref, it.status, it.notes,
         COALESCE(it.initiation_kind, 'outbound') AS initiation_kind,
         it.source_branch_id, it.destination_branch_id, it.submitted_by,
         it.submitted_date, it.completed_date, it.approval_info,
         it.created_at, it.updated_at,
         ${deliverySelectColumns('it')},
         sb.name AS source_branch,
         db.name AS destination_branch,
         sub.full_name AS submitted_by_name,
         apv.full_name AS approved_by_name,
         bv.label AS vehicle_label,
         bv.plate_number AS vehicle_plate,
         bv.vehicle_type AS vehicle_type,
         COALESCE(agg.line_count, 0)::int AS line_count,
         COALESCE(agg.total_quantity, 0)::int AS quantity,
         COALESCE(agg.total_quantity, 0)::int AS total_quantity,
         CASE
           WHEN COALESCE(agg.line_count, 0) > 1 THEN agg.first_product_name || ' +' || (agg.line_count - 1)::text || ' more'
           WHEN COALESCE(agg.line_count, 0) = 1 THEN agg.first_product_name
           ELSE NULL
         END AS product_name,
         CASE
           WHEN COALESCE(agg.line_count, 0) = 1 THEN agg.first_sku
           ELSE NULL
         END AS sku
       FROM inventory_transfers it
       JOIN branches sb ON sb.id = it.source_branch_id
       JOIN branches db ON db.id = it.destination_branch_id
       LEFT JOIN users sub ON sub.id = it.submitted_by
       LEFT JOIN users apv ON apv.id = it.approved_by
       LEFT JOIN branch_vehicles bv ON bv.vehicle_id = it.vehicle_id
       LEFT JOIN LATERAL (
         SELECT
           COUNT(*)::int AS line_count,
           COALESCE(SUM(l.quantity), 0)::int AS total_quantity,
           (ARRAY_AGG(p.name ORDER BY p.name))[1] AS first_product_name,
           (ARRAY_AGG(p.sku ORDER BY p.name))[1] AS first_sku
         FROM inventory_transfer_lines l
         JOIN products p ON p.id = l.product_id
         WHERE l.transfer_id = it.transfer_id
       ) agg ON TRUE
       ${where}
       ORDER BY it.created_at DESC`,
      params
    );

    return res.status(200).json({ success: true, data: result.rows.map(withIsoTransferDates) });
  } catch (err) {
    console.error('[Inventory] GET /transfers error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch transfers.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/inventory-transfers/:id
// ──────────────────────────────────────────────────────────────────────────────
router.get('/transfers/:id', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;

    const result = await pool.query(
      `SELECT
         it.transfer_id, it.transfer_ref, it.status, it.notes,
         COALESCE(it.initiation_kind, 'outbound') AS initiation_kind,
         it.source_branch_id, it.destination_branch_id, it.submitted_by,
         it.submitted_date, it.completed_date, it.approval_info, it.created_at, it.updated_at,
         ${deliverySelectColumns('it')},
         sb.name AS source_branch,
         db.name AS destination_branch,
         sub.full_name AS submitted_by_name,
         apv.full_name AS approved_by_name,
         src_conf.full_name AS source_schedule_confirmed_by_name,
         dest_conf.full_name AS destination_schedule_confirmed_by_name,
         bv.label AS vehicle_label,
         bv.plate_number AS vehicle_plate,
         bv.vehicle_type AS vehicle_type,
         bv.is_active AS vehicle_is_active
       FROM inventory_transfers it
       JOIN branches sb ON sb.id = it.source_branch_id
       JOIN branches db ON db.id = it.destination_branch_id
       LEFT JOIN users sub ON sub.id = it.submitted_by
       LEFT JOIN users apv ON apv.id = it.approved_by
       LEFT JOIN users src_conf ON src_conf.id = it.source_schedule_confirmed_by
       LEFT JOIN users dest_conf ON dest_conf.id = it.destination_schedule_confirmed_by
       LEFT JOIN branch_vehicles bv ON bv.vehicle_id = it.vehicle_id
       WHERE it.transfer_id = $1
         AND ($2::int IS NULL OR it.source_branch_id = $2 OR it.destination_branch_id = $2)`,
      [req.params.id, isUnscoped(req.currentUser) ? null : req.currentUser.branchId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Transfer not found.' });
    }

    const lines = await loadTransferLines(pool, result.rows[0].transfer_id);
    const summary = summarizeLines(lines);
    const deliveryHistory = await loadDeliveryHistory(pool, result.rows[0].transfer_id);
    // Prefer live lines; if still empty, surface header qty honestly (do not invent products).
    const payload = {
      ...withIsoTransferDates(result.rows[0]),
      ...summary,
      lines,
      delivery_history: deliveryHistory.map(withIsoTransferDates),
    };
    return res.status(200).json({
      success: true,
      data: payload,
    });
  } catch (err) {
    console.error('[Inventory] GET /transfers/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch transfer.' });
  }
});

const TRANSFER_STATUSES = new Set([
  'Pending Approval',
  'Submitted',
  'Approved',
  'Shipped',
  'Received',
  'Completed', // legacy alias of Received
  'Rejected',
  'Cancelled',
]);

function assertTransferStatusChange(user, currentStatus, nextStatus, transferRow) {
  const role = user.roleSlug;
  const pending = ['Pending Approval', 'Submitted'];
  const finalizeStatuses = new Set(['Received', 'Completed']);

  if (nextStatus === 'Approved' || nextStatus === 'Rejected') {
    if (!TRANSFER_APPROVER_ROLES.has(role)) {
      return {
        ok: false,
        status: 403,
        message: 'Only branch or operating managers can approve or reject transfers. Warehouse staff submit requests only.',
      };
    }
    if (!pending.includes(currentStatus)) {
      return {
        ok: false,
        status: 400,
        message: `Cannot set ${nextStatus} when transfer is already ${currentStatus}.`,
      };
    }
    if (role === 'branch_manager'
      && Number(user.branchId) !== Number(transferRow.source_branch_id)) {
      return {
        ok: false,
        status: 403,
        message: 'Only the supplying branch manager or Operating Manager can approve or reject this transfer.',
      };
    }
    return { ok: true };
  }

  if (nextStatus === 'Cancelled') {
    if (['Shipped', 'Received', 'Completed', 'Rejected', 'Cancelled'].includes(currentStatus)) {
      return {
        ok: false,
        status: 400,
        message: `Cannot cancel a transfer that is already ${currentStatus}.`,
      };
    }
    const unscoped = role === 'super_admin' || role === 'operating_manager';
    const party = Number(user.branchId) === Number(transferRow.source_branch_id)
      || Number(user.branchId) === Number(transferRow.destination_branch_id);
    const canCancel = unscoped
      || ((role === 'inventory_staff' || role === 'branch_manager') && party);
    if (!canCancel) {
      return {
        ok: false,
        status: 403,
        message: 'Only warehouse staff or managers at the requesting or supplying branch can cancel this request.',
      };
    }
    return { ok: true };
  }

  if (nextStatus === 'Shipped') {
    if (currentStatus !== 'Approved') {
      return {
        ok: false,
        status: 400,
        message: 'Transfer must be approved before source warehouse can ship.',
      };
    }
    if (role !== 'inventory_staff' && role !== 'super_admin') {
      return {
        ok: false,
        status: 403,
        message: 'Only warehouse staff at the source branch can ship transfers. Managers approve only.',
      };
    }
    if (role === 'inventory_staff'
      && Number(user.branchId) !== Number(transferRow.source_branch_id)) {
      return {
        ok: false,
        status: 403,
        message: 'Only warehouse staff at the source branch can confirm shipment.',
      };
    }
    return { ok: true };
  }

  if (finalizeStatuses.has(nextStatus)) {
    // Legacy clients sending Completed after Approved: treat as ship+receive is blocked;
    // they must use Shipped then Received. Allow Completed only as alias of Received.
    const fromShipped = currentStatus === 'Shipped';
    if (!fromShipped) {
      return {
        ok: false,
        status: 400,
        message: 'Transfer must be Shipped before destination warehouse can receive. Source ships first.',
      };
    }
    if (role !== 'inventory_staff' && role !== 'super_admin') {
      return {
        ok: false,
        status: 403,
        message: 'Only warehouse staff at the destination branch can receive transfers. Managers approve only.',
      };
    }
    if (role === 'inventory_staff'
      && Number(user.branchId) !== Number(transferRow.destination_branch_id)) {
      return {
        ok: false,
        status: 403,
        message: 'Only warehouse staff at the destination branch can confirm receipt.',
      };
    }
    return { ok: true };
  }

  return { ok: false, status: 400, message: 'Invalid or unsupported status change.' };
}

async function applyTransferScheduleUpdate(client, {
  user,
  transferRow,
  body,
}) {
  const transferStatus = transferRow.status;
  if (['Rejected', 'Received', 'Completed'].includes(transferStatus)) {
    return {
      ok: false,
      status: 400,
      message: 'Delivery schedule cannot change after receipt or rejection.',
    };
  }
  if (transferStatus === 'Shipped' && !body.mark_delayed) {
    return {
      ok: false,
      status: 400,
      message: 'Only a delay mark is allowed after the transfer has shipped.',
    };
  }

  const isSource = Number(user.branchId) === Number(transferRow.source_branch_id)
    || user.roleSlug === 'super_admin'
    || user.roleSlug === 'operating_manager';
  const isDestination = Number(user.branchId) === Number(transferRow.destination_branch_id)
    || user.roleSlug === 'super_admin'
    || user.roleSlug === 'operating_manager';
  const canWriteWarehouse = user.roleSlug === 'inventory_staff'
    || user.roleSlug === 'super_admin'
    || TRANSFER_APPROVER_ROLES.has(user.roleSlug);

  if (!canWriteWarehouse || (!isSource && !isDestination)) {
    return {
      ok: false,
      status: 403,
      message: 'Only warehouse staff at the source or destination branch can update the delivery schedule.',
    };
  }

  const confirmAs = String(body.confirm_as || '').trim().toLowerCase();
  const clearVehicle = body.vehicle_id === null || body.vehicle_id === '';
  const vehicleIdRaw = body.vehicle_id;
  const hasVehicleField = Object.prototype.hasOwnProperty.call(body, 'vehicle_id');
  const hasTransportField = Object.prototype.hasOwnProperty.call(body, 'transport_available');
  const requestedDate = Object.prototype.hasOwnProperty.call(body, 'requested_delivery_date')
    ? parseIsoDateOnly(body.requested_delivery_date)
    : undefined;
  const confirmedDate = Object.prototype.hasOwnProperty.call(body, 'confirmed_delivery_date')
    ? parseIsoDateOnly(body.confirmed_delivery_date)
    : undefined;
  const notes = Object.prototype.hasOwnProperty.call(body, 'delivery_schedule_notes')
    ? String(body.delivery_schedule_notes || '').trim() || null
    : undefined;
  const markDelayed = Boolean(body.mark_delayed);
  const cancelDelivery = Boolean(body.cancel_delivery);

  if (requestedDate === null && Object.prototype.hasOwnProperty.call(body, 'requested_delivery_date')) {
    return { ok: false, status: 400, message: 'Invalid requested delivery date.' };
  }
  if (confirmedDate === null && Object.prototype.hasOwnProperty.call(body, 'confirmed_delivery_date')) {
    return { ok: false, status: 400, message: 'Invalid confirmed delivery date.' };
  }

  let next = {
    requested_delivery_date: transferRow.requested_delivery_date,
    confirmed_delivery_date: transferRow.confirmed_delivery_date,
    vehicle_id: transferRow.vehicle_id,
    transport_available: transferRow.transport_available !== false,
    source_schedule_confirmed_at: transferRow.source_schedule_confirmed_at,
    source_schedule_confirmed_by: transferRow.source_schedule_confirmed_by,
    destination_schedule_confirmed_at: transferRow.destination_schedule_confirmed_at,
    destination_schedule_confirmed_by: transferRow.destination_schedule_confirmed_by,
    delivery_schedule_notes: transferRow.delivery_schedule_notes,
    delivery_status: transferRow.delivery_status,
  };

  const reschedule = Boolean(body.reschedule);
  let scheduleKind = 'updated';
  let eventType = 'updated';

  if (markDelayed) {
    if (!['Approved', 'Scheduled', 'In Transit', 'Delayed'].includes(String(transferRow.delivery_status || ''))
      && transferStatus !== 'Shipped'
      && transferStatus !== 'Approved') {
      return {
        ok: false,
        status: 400,
        message: 'Only approved, scheduled, or in-transit deliveries can be marked Delayed.',
      };
    }
    const delayReason = String(body.delay_reason || notes || '').trim();
    if (delayReason.length < 4) {
      return {
        ok: false,
        status: 400,
        message: 'Add a delay reason (at least 4 characters).',
      };
    }
    next.delivery_status = 'Delayed';
    next.delivery_schedule_notes = delayReason;
    scheduleKind = 'delayed';
    eventType = 'delayed';
  } else if (cancelDelivery) {
    if (!isSource && !TRANSFER_APPROVER_ROLES.has(user.roleSlug)) {
      return {
        ok: false,
        status: 403,
        message: 'Only the supplying branch or a manager can cancel the delivery schedule.',
      };
    }
    if (['Shipped', 'Received', 'Completed'].includes(transferStatus)) {
      return {
        ok: false,
        status: 400,
        message: 'Cannot cancel delivery after stock has shipped.',
      };
    }
    next.delivery_status = 'Cancelled';
    next.source_schedule_confirmed_at = null;
    next.source_schedule_confirmed_by = null;
    next.destination_schedule_confirmed_at = null;
    next.destination_schedule_confirmed_by = null;
    if (notes !== undefined) next.delivery_schedule_notes = notes;
    scheduleKind = 'cancelled';
    eventType = 'cancelled';
  } else if (isSource) {
    if (requestedDate !== undefined) next.requested_delivery_date = requestedDate;
    if (confirmedDate !== undefined) next.confirmed_delivery_date = confirmedDate;
    else if (requestedDate !== undefined && !next.confirmed_delivery_date) {
      next.confirmed_delivery_date = requestedDate;
    }
    if (hasTransportField) {
      next.transport_available = !(
        body.transport_available === false
        || body.transport_available === 'false'
        || body.transport_available === 0
        || body.transport_available === '0'
      );
      if (!next.transport_available) {
        next.vehicle_id = null;
        next.source_schedule_confirmed_at = null;
        next.source_schedule_confirmed_by = null;
        next.destination_schedule_confirmed_at = null;
        next.destination_schedule_confirmed_by = null;
        scheduleKind = 'transport_unavailable';
        eventType = 'transport_unavailable';
      }
    }
    if (hasVehicleField) {
      if (clearVehicle) {
        next.vehicle_id = null;
      } else {
        const vehicleId = Number(vehicleIdRaw);
        if (!Number.isFinite(vehicleId)) {
          return { ok: false, status: 400, message: 'Invalid vehicle.' };
        }
        const vehicle = await loadVehicleForBranch(client, vehicleId, transferRow.source_branch_id);
        if (!vehicle || !vehicle.is_active) {
          return {
            ok: false,
            status: 400,
            message: 'Select an active vehicle from the supplying branch.',
          };
        }
        next.vehicle_id = vehicleId;
        next.transport_available = true;
      }
    }
    if (notes !== undefined) next.delivery_schedule_notes = notes;

    if (reschedule
      || (confirmedDate !== undefined && String(confirmedDate) !== String(toIsoDateOnly(transferRow.confirmed_delivery_date) || ''))
      || (requestedDate !== undefined && String(requestedDate) !== String(toIsoDateOnly(transferRow.requested_delivery_date) || ''))
      || (hasVehicleField && Number(next.vehicle_id || 0) !== Number(transferRow.vehicle_id || 0))) {
      next.destination_schedule_confirmed_at = null;
      next.destination_schedule_confirmed_by = null;
      if (scheduleKind !== 'transport_unavailable') {
        scheduleKind = 'rescheduled';
        eventType = 'rescheduled';
      }
    }

    if (confirmAs === 'source' || body.confirm_source === true) {
      if (!next.transport_available) {
        return {
          ok: false,
          status: 400,
          message: 'Transportation is unavailable. Assign a truck or keep coordinating alternatives before confirming.',
        };
      }
      if (!next.confirmed_delivery_date && !next.requested_delivery_date) {
        return { ok: false, status: 400, message: 'Set a delivery date before confirming the schedule.' };
      }
      if (next.vehicle_id == null) {
        return {
          ok: false,
          status: 400,
          message: 'Assign an available delivery vehicle before confirming the schedule.',
        };
      }
      if (!next.confirmed_delivery_date) next.confirmed_delivery_date = next.requested_delivery_date;
      next.source_schedule_confirmed_at = new Date();
      next.source_schedule_confirmed_by = user.id;
      if (scheduleKind !== 'rescheduled') {
        scheduleKind = 'approved';
        eventType = 'source_confirmed';
      }
    }
  } else if (isDestination) {
    if (confirmAs === 'destination' || body.confirm_destination === true) {
      if (!transferRow.source_schedule_confirmed_at) {
        return {
          ok: false,
          status: 400,
          message: 'Wait for the supplying branch to confirm the delivery date and vehicle first.',
        };
      }
      next.destination_schedule_confirmed_at = new Date();
      next.destination_schedule_confirmed_by = user.id;
      scheduleKind = 'scheduled';
      eventType = 'destination_confirmed';
    } else if (notes !== undefined) {
      next.delivery_schedule_notes = notes;
      eventType = 'notes_updated';
    } else {
      return {
        ok: false,
        status: 400,
        message: 'Destination branch can confirm the proposed schedule or add coordination notes.',
      };
    }
  }

  if (!markDelayed && !cancelDelivery) {
    const conflictDate = next.confirmed_delivery_date || next.requested_delivery_date;
    if (next.vehicle_id != null && conflictDate) {
      const conflicts = await findVehicleDeliveryConflicts(client, {
        vehicleId: next.vehicle_id,
        deliveryDate: toIsoDateOnly(conflictDate),
        excludeTransferId: transferRow.transfer_id,
      });
      if (conflicts.length) {
        const hit = conflicts[0];
        return {
          ok: false,
          status: 409,
          message: `Vehicle already assigned to ${hit.transfer_ref} on ${toIsoDateOnly(hit.delivery_date)}. Reschedule or pick another vehicle.`,
          conflicts,
        };
      }
    }

    // Reschedule / confirm clears Delayed|Cancelled so status can advance again.
    const deliveryStatus = computeDeliveryStatus({
      ...transferRow,
      ...next,
      status: transferStatus,
      delivery_status: ['Delayed', 'Cancelled'].includes(String(next.delivery_status || ''))
        ? 'Pending'
        : next.delivery_status,
    });
    next.delivery_status = deliveryStatus;
    if (deliveryStatus === 'Scheduled') {
      scheduleKind = 'scheduled';
      eventType = eventType === 'destination_confirmed' ? 'destination_confirmed' : 'scheduled';
    } else if (deliveryStatus === 'Approved' && scheduleKind === 'updated') {
      scheduleKind = 'approved';
    }
  }

  const updated = await client.query(
    `UPDATE inventory_transfers
     SET requested_delivery_date = $1,
         confirmed_delivery_date = $2,
         vehicle_id = $3,
         transport_available = $4,
         source_schedule_confirmed_at = $5,
         source_schedule_confirmed_by = $6,
         destination_schedule_confirmed_at = $7,
         destination_schedule_confirmed_by = $8,
         delivery_schedule_notes = $9,
         delivery_status = $10,
         schedule_updated_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
     WHERE transfer_id = $11
     RETURNING *`,
    [
      next.requested_delivery_date,
      next.confirmed_delivery_date,
      next.vehicle_id,
      next.transport_available,
      next.source_schedule_confirmed_at,
      next.source_schedule_confirmed_by,
      next.destination_schedule_confirmed_at,
      next.destination_schedule_confirmed_by,
      next.delivery_schedule_notes,
      next.delivery_status,
      transferRow.transfer_id,
    ]
  );

  await recordDeliveryHistory(client, {
    transferId: transferRow.transfer_id,
    eventType,
    deliveryStatus: next.delivery_status,
    requestedDeliveryDate: toIsoDateOnly(next.requested_delivery_date),
    confirmedDeliveryDate: toIsoDateOnly(next.confirmed_delivery_date),
    vehicleId: next.vehicle_id,
    transportAvailable: next.transport_available,
    remarks: next.delivery_schedule_notes,
    changedBy: user.id,
  });

  let vehicleLabel = null;
  if (next.vehicle_id != null) {
    const vehicle = await loadVehicleForBranch(client, next.vehicle_id, null);
    vehicleLabel = vehicle?.label || null;
  }

  return {
    ok: true,
    row: updated.rows[0],
    scheduleKind,
    vehicleLabel,
  };
}

// PATCH /api/inventory/transfers/:id — approve/reject/ship/receive or update delivery schedule
router.patch('/transfers/:id', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const transferId = Number(req.params.id);
    const { status, approval_info: approvalInfo } = req.body;
    const scheduleOnly = !status && (
      Object.prototype.hasOwnProperty.call(req.body, 'requested_delivery_date')
      || Object.prototype.hasOwnProperty.call(req.body, 'confirmed_delivery_date')
      || Object.prototype.hasOwnProperty.call(req.body, 'vehicle_id')
      || Object.prototype.hasOwnProperty.call(req.body, 'transport_available')
      || Object.prototype.hasOwnProperty.call(req.body, 'confirm_as')
      || Object.prototype.hasOwnProperty.call(req.body, 'confirm_source')
      || Object.prototype.hasOwnProperty.call(req.body, 'confirm_destination')
      || Object.prototype.hasOwnProperty.call(req.body, 'delivery_schedule_notes')
      || req.body.reschedule === true
      || req.body.mark_delayed === true
      || req.body.cancel_delivery === true
    );

    if (!Number.isFinite(transferId)) {
      return res.status(400).json({ success: false, message: 'Invalid transfer ID.' });
    }
    if (!scheduleOnly && !TRANSFER_STATUSES.has(status)) {
      return res.status(400).json({ success: false, message: 'Invalid transfer status.' });
    }

    const existing = await pool.query(
      `SELECT transfer_id, source_branch_id, destination_branch_id, status AS current_status
       FROM inventory_transfers WHERE transfer_id = $1`,
      [transferId]
    );
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: 'Transfer not found.' });
    }
    const row = existing.rows[0];
    if (!isUnscoped(user)
      && row.source_branch_id !== user.branchId
      && row.destination_branch_id !== user.branchId) {
      return res.status(403).json({ success: false, message: 'Transfer is outside your branch scope.' });
    }

    const isReceive = status === 'Received' || status === 'Completed';
    const persistedStatus = status === 'Completed' ? 'Received' : status;
    const receiveNotes = String(req.body.receive_notes || approvalInfo || '').trim() || null;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const fullRow = await client.query(
        `SELECT * FROM inventory_transfers WHERE transfer_id = $1 FOR UPDATE`,
        [transferId]
      );
      if (!fullRow.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Transfer not found.' });
      }
      const transferRow = fullRow.rows[0];
      if (!isUnscoped(user)
        && transferRow.source_branch_id !== user.branchId
        && transferRow.destination_branch_id !== user.branchId
        && !TRANSFER_APPROVER_ROLES.has(user.roleSlug)) {
        await client.query('ROLLBACK');
        return res.status(403).json({ success: false, message: 'Transfer is outside your branch scope.' });
      }

      if (scheduleOnly) {
        const scheduleResult = await applyTransferScheduleUpdate(client, {
          user,
          transferRow,
          body: req.body,
        });
        if (!scheduleResult.ok) {
          await client.query('ROLLBACK');
          return res.status(scheduleResult.status).json({
            success: false,
            message: scheduleResult.message,
            conflicts: scheduleResult.conflicts || undefined,
          });
        }
        await client.query('COMMIT');
        const branchNames = await pool.query(
          `SELECT
             (SELECT name FROM branches WHERE id = $1) AS source_branch,
             (SELECT name FROM branches WHERE id = $2) AS destination_branch`,
          [transferRow.source_branch_id, transferRow.destination_branch_id]
        );
        await notifyTransferScheduleChange(pool, {
          transferId,
          transferRef: transferRow.transfer_ref,
          sourceBranchId: transferRow.source_branch_id,
          destinationBranchId: transferRow.destination_branch_id,
          kind: scheduleResult.scheduleKind,
          deliveryDate: toIsoDateOnly(
            scheduleResult.row.confirmed_delivery_date
            || scheduleResult.row.requested_delivery_date
          ),
          vehicleLabel: scheduleResult.vehicleLabel,
          sourceBranchName: branchNames.rows[0]?.source_branch || null,
          destinationBranchName: branchNames.rows[0]?.destination_branch || null,
          deliveryStatus: scheduleResult.row.delivery_status,
          remarks: scheduleResult.row.delivery_schedule_notes,
          transportAvailable: scheduleResult.row.transport_available !== false,
        });
        await logWarehouseAudit(
          pool,
          user.id,
          'Transfer schedule updated',
          `${transferRow.transfer_ref} → ${scheduleResult.row.delivery_status}`,
          req.ip
        );
        const scheduleMessage = scheduleResult.row.delivery_status === 'Scheduled'
          ? 'Delivery schedule confirmed by both branches.'
          : scheduleResult.scheduleKind === 'rescheduled'
            ? 'Delivery schedule updated. Destination must re-confirm.'
            : scheduleResult.scheduleKind === 'delayed'
              ? 'Delivery marked Delayed. Branches and managers were notified.'
              : scheduleResult.scheduleKind === 'cancelled'
                ? 'Delivery schedule cancelled.'
                : scheduleResult.scheduleKind === 'transport_unavailable'
                  ? 'Transportation marked unavailable. Coordinate an alternative or reschedule.'
                  : 'Delivery schedule saved.';
        return res.status(200).json({
          success: true,
          message: scheduleMessage,
          data: withIsoTransferDates(scheduleResult.row),
        });
      }

      const gate = assertTransferStatusChange(user, transferRow.status, status, transferRow);
      if (!gate.ok) {
        await client.query('ROLLBACK');
        return res.status(gate.status).json({ success: false, message: gate.message });
      }

      if (status === 'Rejected' && !String(approvalInfo || '').trim()) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'Rejection reason is required.' });
      }

      if (status === 'Cancelled' && !String(approvalInfo || req.body.cancel_reason || '').trim()) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'Cancellation reason is required.' });
      }

      if (status === 'Shipped' && transferRow.delivery_status !== 'Scheduled') {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: transferRow.delivery_status === 'Delayed'
            ? 'Delivery is Delayed. Reschedule and reconfirm with both branches before shipping.'
            : transferRow.delivery_status === 'Cancelled'
              ? 'Delivery schedule was cancelled. Reconfirm date and vehicle before shipping.'
              : 'Confirm delivery date and transportation with both branches before shipping.',
        });
      }

      const setApprover = status === 'Approved' || status === 'Rejected' ? user.id : transferRow.approved_by;
      let lines = [];
      let stockSnapshot = null;

      if (status === 'Shipped' && transferRow.status !== 'Shipped') {
        lines = await loadTransferLines(client, transferId);
        if (!lines.length) {
          await client.query('ROLLBACK');
          return res.status(400).json({ success: false, message: 'Transfer has no product lines to ship.' });
        }
        stockSnapshot = await shipTransferStock(client, transferRow, lines, user.id);
      }

      if (isReceive && transferRow.status !== 'Received' && transferRow.status !== 'Completed') {
        lines = await loadTransferLines(client, transferId);
        if (!lines.length) {
          await client.query('ROLLBACK');
          return res.status(400).json({ success: false, message: 'Transfer has no product lines to receive.' });
        }
        stockSnapshot = await receiveTransferStock(client, transferRow, lines, user.id);
      }

      const nextDeliveryStatus = persistedStatus === 'Rejected'
        ? 'Rejected'
        : persistedStatus === 'Cancelled'
          ? 'Cancelled'
          : persistedStatus === 'Shipped'
            ? 'In Transit'
            : persistedStatus === 'Received'
              ? 'Delivered'
              : transferRow.delivery_status;

      const result = await client.query(
        `UPDATE inventory_transfers
         SET status = $1,
             approved_by = COALESCE($2, approved_by),
             approval_info = COALESCE($3, approval_info),
             shipped_by = CASE WHEN $1::varchar = 'Shipped' THEN $6 ELSE shipped_by END,
             shipped_at = CASE WHEN $1::varchar = 'Shipped' THEN CURRENT_TIMESTAMP ELSE shipped_at END,
             received_by = CASE WHEN $1::varchar = 'Received' THEN $6 ELSE received_by END,
             received_at = CASE WHEN $1::varchar = 'Received' THEN CURRENT_TIMESTAMP ELSE received_at END,
             receive_notes = CASE WHEN $1::varchar = 'Received' THEN COALESCE($7, receive_notes) ELSE receive_notes END,
             completed_date = CASE WHEN $1::varchar = 'Received' THEN $4::date ELSE completed_date END,
             delivery_status = $8,
             updated_at = CURRENT_TIMESTAMP
         WHERE transfer_id = $5
         RETURNING transfer_id, transfer_ref, status, approval_info, completed_date,
                   shipped_at, received_at, delivery_status, requested_delivery_date,
                   confirmed_delivery_date, vehicle_id, updated_at`,
        [
          persistedStatus,
          setApprover,
          (approvalInfo || req.body.cancel_reason)
            ? String(approvalInfo || req.body.cancel_reason).trim()
            : null,
          isReceive ? manilaToday() : null,
          transferId,
          user.id,
          receiveNotes,
          nextDeliveryStatus,
        ]
      );

      await recordDeliveryHistory(client, {
        transferId,
        eventType: persistedStatus === 'Rejected'
          ? 'rejected'
          : persistedStatus === 'Cancelled'
            ? 'cancelled'
            : persistedStatus === 'Shipped'
              ? 'in_transit'
              : persistedStatus === 'Received'
                ? 'delivered'
                : persistedStatus === 'Approved'
                  ? 'transfer_approved'
                  : 'status_changed',
        deliveryStatus: nextDeliveryStatus,
        requestedDeliveryDate: toIsoDateOnly(transferRow.requested_delivery_date),
        confirmedDeliveryDate: toIsoDateOnly(transferRow.confirmed_delivery_date),
        vehicleId: transferRow.vehicle_id,
        transportAvailable: transferRow.transport_available !== false,
        remarks: approvalInfo ? String(approvalInfo).trim() : receiveNotes,
        changedBy: user.id,
      });

      await client.query('COMMIT');
      if (stockSnapshot) await publishStockAlerts(pool, [stockSnapshot]);

      const branchNames = await pool.query(
        `SELECT
           (SELECT name FROM branches WHERE id = $1) AS source_branch,
           (SELECT name FROM branches WHERE id = $2) AS destination_branch`,
        [transferRow.source_branch_id, transferRow.destination_branch_id]
      );
      const deliveryDateLabel = toIsoDateOnly(
        transferRow.confirmed_delivery_date || transferRow.requested_delivery_date
      );

      if (status === 'Approved' || status === 'Rejected') {
        await notifyTransferDecision(pool, {
          submitterId: transferRow.submitted_by,
          transferId,
          transferRef: transferRow.transfer_ref,
          status,
          rejectionReason: approvalInfo,
          sourceBranchName: branchNames.rows[0]?.source_branch || null,
          destinationBranchName: branchNames.rows[0]?.destination_branch || null,
          deliveryDate: deliveryDateLabel,
          deliveryStatus: nextDeliveryStatus,
        });
      }
      if (status === 'Shipped') {
        if (!lines.length) lines = await loadTransferLines(pool, transferId);
        const summary = summarizeLines(lines);
        let vehicleLabel = null;
        if (transferRow.vehicle_id != null) {
          const vehicle = await loadVehicleForBranch(pool, transferRow.vehicle_id, null);
          vehicleLabel = vehicle?.label || null;
        }
        await notifyTransferShipped(pool, {
          transferId,
          transferRef: transferRow.transfer_ref,
          productName: summary.product_name,
          lineCount: summary.line_count,
          totalQuantity: summary.total_quantity,
          destinationBranchId: transferRow.destination_branch_id,
          sourceBranchName: branchNames.rows[0]?.source_branch || null,
          destinationBranchName: branchNames.rows[0]?.destination_branch || null,
          deliveryDate: deliveryDateLabel,
          vehicleLabel,
        });
      }
      if (isReceive) {
        if (!lines.length) lines = await loadTransferLines(pool, transferId);
        const summary = summarizeLines(lines);
        await notifyTransferCompleted(pool, {
          transferId,
          transferRef: transferRow.transfer_ref,
          productName: summary.product_name,
          lineCount: summary.line_count,
          totalQuantity: summary.total_quantity,
          destinationBranchId: transferRow.destination_branch_id,
          sourceBranchName: branchNames.rows[0]?.source_branch || null,
          destinationBranchName: branchNames.rows[0]?.destination_branch || null,
          deliveryDate: deliveryDateLabel,
        });
      }

      await logWarehouseAudit(
        pool,
        user.id,
        `Transfer ${persistedStatus}`,
        transferRow.transfer_ref,
        req.ip
      );

      const userMessage =
        persistedStatus === 'Received'
          ? 'Transfer received. Destination stock updated.'
          : status === 'Shipped'
            ? 'Transfer shipped. Source stock deducted. Destination warehouse can confirm receipt.'
            : status === 'Approved'
              ? 'Transfer approved. Confirm delivery schedule and vehicle before shipping.'
              : persistedStatus === 'Cancelled'
                ? 'Transfer cancelled. Inventory quantities were not changed.'
                : `Transfer ${String(persistedStatus).toLowerCase()}.`;

      return res.status(200).json({
        success: true,
        message: userMessage,
        data: withIsoTransferDates(result.rows[0]),
      });
    } catch (err) {
      await client.query('ROLLBACK');
      if (err.code === 'INSUFFICIENT_STOCK' || err.message === 'INSUFFICIENT_STOCK' || /Insufficient stock/i.test(err.message || '')) {
        return res.status(400).json({
          success: false,
          message: err.message && err.message !== 'INSUFFICIENT_STOCK'
            ? err.message
            : 'Insufficient stock to ship transfer. No stock was moved.',
        });
      }
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('[Inventory] PATCH /transfers/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update transfer.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/inventory/restocks
// ──────────────────────────────────────────────────────────────────────────────
router.get('/restocks', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const { search, product_id, supplier_id, date_from, date_to, status } = req.query;

    const conditions = [];
    const params = [];
    let pIdx = 1;

    if (!isUnscoped(user)) {
      if (user.branchId == null) {
        return res.status(403).json({ success: false, message: 'No branch assigned.' });
      }
      conditions.push(`h.branch_id = $${pIdx++}`);
      params.push(user.branchId);
    }

    if (supplier_id && Number.isFinite(Number(supplier_id))) {
      conditions.push(`h.supplier_id = $${pIdx++}`);
      params.push(Number(supplier_id));
    }

    if (status) {
      const statuses = String(status).split(',').map((s) => s.trim()).filter(Boolean);
      if (statuses.length === 1) {
        conditions.push(`h.status = $${pIdx++}`);
        params.push(statuses[0]);
      } else if (statuses.length > 1) {
        conditions.push(`h.status = ANY($${pIdx++}::text[])`);
        params.push(statuses);
      }
    }

    if (date_from) {
      conditions.push(`h.received_date >= $${pIdx++}`);
      params.push(date_from);
    }
    if (date_to) {
      conditions.push(`h.received_date <= $${pIdx++}`);
      params.push(date_to);
    }

    const q = String(search || '').trim();
    if (q) {
      conditions.push(`(
        h.delivery_ref ILIKE $${pIdx}
        OR h.restock_ref ILIKE $${pIdx}
        OR s.supplier_name ILIKE $${pIdx}
      )`);
      params.push(`%${q}%`);
      pIdx++;
    }

    if (product_id && Number.isFinite(Number(product_id))) {
      conditions.push(`EXISTS (
        SELECT 1 FROM restock_lines rl
        WHERE rl.restock_id = h.restock_id AND rl.product_id = $${pIdx}
      )`);
      params.push(Number(product_id));
      pIdx++;
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const result = await pool.query(
      `SELECT
         h.restock_id, h.restock_ref, h.delivery_ref, h.received_date, h.notes, h.created_at,
         h.branch_id, h.supplier_id, h.recorded_by, h.status,
         h.submitted_at, h.approved_at, h.posted_at, h.decision_remarks,
         b.name AS branch_name,
         s.supplier_name,
         rec.full_name AS recorded_by_name,
         COALESCE(agg.line_count, 0)::int AS line_count,
         COALESCE(agg.total_quantity, 0)::int AS quantity,
         COALESCE(agg.total_quantity, 0)::int AS total_quantity,
         CASE
           WHEN COALESCE(agg.line_count, 0) <= 1 THEN agg.first_product_name
           ELSE agg.first_product_name || ' +' || (agg.line_count - 1)::text || ' more'
         END AS product_name,
         CASE WHEN COALESCE(agg.line_count, 0) = 1 THEN agg.first_sku ELSE NULL END AS sku
       FROM restock_headers h
       JOIN branches b ON b.id = h.branch_id
       JOIN suppliers s ON s.suppliers_id = h.supplier_id
       LEFT JOIN users rec ON rec.id = h.recorded_by
       LEFT JOIN LATERAL (
         SELECT
           COUNT(*)::int AS line_count,
           COALESCE(SUM(l.quantity), 0)::int AS total_quantity,
           (ARRAY_AGG(p.name ORDER BY p.name))[1] AS first_product_name,
           (ARRAY_AGG(p.sku ORDER BY p.name))[1] AS first_sku
         FROM restock_lines l
         JOIN products p ON p.id = l.product_id
         WHERE l.restock_id = h.restock_id
       ) agg ON TRUE
       ${where}
       ORDER BY h.received_date DESC, h.restock_id DESC`,
      params
    );

    return res.status(200).json({ success: true, data: result.rows, count: result.rows.length });
  } catch (err) {
    console.error('[Inventory] GET /restocks error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch restocks.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/inventory/branch-inventory
// Returns the full branch_inventory table with all schema columns,
// joined with product name and branch name. Branch-scoped for non-OM roles.
// ──────────────────────────────────────────────────────────────────────────────
// GET /api/inventory/branch-availability — Warehouse read-only cross-branch stock (FR-25 Option B).
// Uses for_branch_id (not branch_id) because requireBranchScope injects/blocks branch_id for scoped roles.
router.get('/branch-availability', requireAuth, requireRole(BRANCH_AVAILABILITY_ROLES), async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const ownBranchId = user.branchId != null ? Number(user.branchId) : null;

    const conditions = [
      `COALESCE(p.status, 'Active') = 'Active'`,
      `b.status = 'Active'`,
    ];
    const params = [];
    let pIdx = 1;

    const forBranchId = req.query.for_branch_id != null && req.query.for_branch_id !== ''
      ? Number(req.query.for_branch_id)
      : null;
    if (forBranchId != null) {
      if (!Number.isFinite(forBranchId)) {
        return res.status(400).json({ success: false, message: 'Invalid for_branch_id.' });
      }
      conditions.push(`bi.branch_id = $${pIdx++}`);
      params.push(forBranchId);
    }

    const search = String(req.query.search || req.query.q || '').trim();
    if (search) {
      conditions.push(`(p.name ILIKE $${pIdx} OR p.sku ILIKE $${pIdx})`);
      params.push(`%${search}%`);
      pIdx += 1;
    }

    const status = String(req.query.status || '').trim();
    if (status && status !== 'All') {
      conditions.push(`bi.stock_status = $${pIdx++}`);
      params.push(status);
    }

    const result = await pool.query(
      `SELECT
         bi.branch_id,
         b.name AS branch_name,
         bi.product_id,
         p.name AS product_name,
         p.sku,
         bi.available_stock,
         bi.stock_status,
         COALESCE(pending.reserved, 0)::int AS pending_outbound,
         GREATEST(0, bi.available_stock - COALESCE(pending.reserved, 0))::int AS available_to_transfer,
         COALESCE(flow.pending_inbound, 0)::int AS pending_inbound,
         flow.next_delivery_date
       FROM branch_inventory bi
       JOIN branches b ON b.id = bi.branch_id
       JOIN products p ON p.id = bi.product_id
       LEFT JOIN LATERAL (
         SELECT COALESCE(SUM(l.quantity), 0)::int AS reserved
         FROM inventory_transfer_lines l
         JOIN inventory_transfers t ON t.transfer_id = l.transfer_id
         WHERE t.source_branch_id = bi.branch_id
           AND l.product_id = bi.product_id
           AND t.status IN ('Pending Approval', 'Submitted', 'Approved')
       ) pending ON TRUE
       ${openTransferFlowJoinSql({ branchColumn: 'bi.branch_id', productColumn: 'bi.product_id' })}
       WHERE ${conditions.join(' AND ')}
       ORDER BY p.name, b.name`,
      params
    );

    const data = result.rows.map((row) => ({
      branch_id: row.branch_id,
      branch_name: row.branch_name,
      product_id: row.product_id,
      product_name: row.product_name,
      sku: row.sku,
      available_stock: Number(row.available_stock) || 0,
      available_to_transfer: Number(row.available_to_transfer) || 0,
      pending_outbound: Number(row.pending_outbound) || 0,
      stock_status: row.stock_status,
      pending_inbound: Number(row.pending_inbound) || 0,
      next_delivery_date: toIsoDateOnly(row.next_delivery_date),
      is_own_branch: ownBranchId != null && Number(row.branch_id) === ownBranchId,
    }));

    return res.status(200).json({
      success: true,
      data,
      count: data.length,
      read_only: true,
      own_branch_id: ownBranchId,
    });
  } catch (err) {
    console.error('[Inventory] GET /branch-availability error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load branch availability.' });
  }
});

router.get('/branch-inventory', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;

    const conditions = [];
    const params = [];
    let pIdx = 1;

    // Branch-scope: only OM / super_admin may see all branches.
    // Branch managers / warehouse staff always see their assigned branch only.
    if (!isUnscoped(user)) {
      if (user.branchId == null) {
        return res.status(403).json({
          success: false,
          message: 'No branch assigned. Cannot view branch inventory.',
        });
      }
      conditions.push(`bi.branch_id = $${pIdx++}`);
      params.push(Number(user.branchId));
    } else if (req.query.branch_id) {
      const branchId = Number(req.query.branch_id);
      if (Number.isFinite(branchId)) {
        conditions.push(`bi.branch_id = $${pIdx++}`);
        params.push(branchId);
      }
    }

    if (req.query.status && req.query.status !== 'All') {
      conditions.push(`bi.stock_status = $${pIdx++}`);
      params.push(req.query.status);
    }

    // Hide archived catalog products from operational inventory lists.
    // OM manages archived SKUs under Inventory → Products, not here.
    conditions.push(`COALESCE(p.status, 'Active') = 'Active'`);

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const result = await pool.query(
      `SELECT
         bi.inventory_id AS branch_inventory_id,
         bi.branch_id,
         b.name   AS branch_name,
         bi.product_id,
         p.name   AS product_name,
         p.sku,
         pc.category_name,
         p.supplier_id,
         s.supplier_name,
         bi.available_stock,
         COALESCE(pending.reserved, 0)::int AS pending_outbound,
         GREATEST(0, bi.available_stock - COALESCE(pending.reserved, 0))::int AS available_to_transfer,
         COALESCE(flow.pending_inbound, 0)::int AS pending_inbound,
         flow.next_delivery_date,
         bi.reorder_level,
         bi.stock_status,
         bi.created_at,
         bi.updated_at
       FROM branch_inventory bi
       JOIN branches b          ON b.id               = bi.branch_id
       JOIN products p          ON p.id               = bi.product_id
       LEFT JOIN product_categories pc ON pc.category_id = p.category_id
       LEFT JOIN suppliers s ON s.suppliers_id = p.supplier_id
       LEFT JOIN LATERAL (
         SELECT COALESCE(SUM(qty), 0)::int AS reserved
         FROM (
           SELECT l.quantity AS qty
           FROM inventory_transfer_lines l
           JOIN inventory_transfers t ON t.transfer_id = l.transfer_id
           WHERE t.source_branch_id = bi.branch_id
             AND l.product_id = bi.product_id
             AND t.status IN ('Pending Approval', 'Submitted', 'Approved')
         ) reserved_rows
       ) pending ON TRUE
       ${openTransferFlowJoinSql({ branchColumn: 'bi.branch_id', productColumn: 'bi.product_id' })}
       ${where}
       ORDER BY b.name, p.name`,
      params
    );

    return res.status(200).json({
      success: true,
      data: result.rows.map(withIsoTransferDates),
      count: result.rows.length,
    });
  } catch (err) {
    console.error('[Inventory] GET /branch-inventory error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch branch inventory.' });
  }
});

const STOCK_MOVEMENT_SELECT = `
  SELECT
    sm.id AS movement_id,
    sm.movement_ref,
    sm.product_id,
    p.name AS product_name,
    p.sku,
    p.unit_type,
    sm.quantity,
    sm.type,
    sm.movement_date,
    sm.created_at,
    sm.branch_id,
    b.name AS branch_name,
    sm.performed_by,
    u.full_name AS performed_by_name
  FROM stock_movements sm
  JOIN products p ON p.id = sm.product_id
  LEFT JOIN branches b ON b.id = sm.branch_id
  LEFT JOIN users u ON u.id = sm.performed_by
`;

function buildMovementFilter({ user, query }) {
  const { type, branch_id, date_from, date_to, product_id } = query;
  const conditions = [];
  const params = [];
  let pIdx = 1;

  const scopeBranchId = !isUnscoped(user)
    ? user.branchId
    : (branch_id ? Number(branch_id) : null);

  if (scopeBranchId !== null && Number.isFinite(Number(scopeBranchId))) {
    conditions.push(`sm.branch_id = $${pIdx++}`);
    params.push(Number(scopeBranchId));
  }

  if (type && type !== 'All') {
    conditions.push(`sm.type = $${pIdx++}`);
    params.push(type);
  }

  const productId = product_id != null && product_id !== '' ? Number(product_id) : null;
  if (Number.isFinite(productId) && productId > 0) {
    conditions.push(`sm.product_id = $${pIdx++}`);
    params.push(productId);
  }

  if (date_from) {
    conditions.push(`sm.movement_date >= $${pIdx++}`);
    params.push(date_from);
  }

  if (date_to) {
    conditions.push(`sm.movement_date <= $${pIdx++}`);
    params.push(date_to);
  }

  return {
    scopeBranchId,
    where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    params,
  };
}

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/inventory/movements
// Query: type, product_id, branch_id, date_from, date_to, search, flat=1
// Default: grouped by source transaction (restock / transfer / stock count / sale).
// ──────────────────────────────────────────────────────────────────────────────
router.get('/movements', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const flat = String(req.query.flat || '') === '1';
    const { scopeBranchId, where, params } = buildMovementFilter({ user, query: req.query });

    const result = await pool.query(
      `${STOCK_MOVEMENT_SELECT}
       ${where}
       ORDER BY sm.movement_date DESC, sm.created_at DESC, sm.id DESC`,
      params
    );

    if (flat) {
      // Optional product/search filter for flat mode (product detail timelines).
      let rows = result.rows;
      const productId = req.query.product_id ? Number(req.query.product_id) : null;
      const q = String(req.query.search || '').trim().toLowerCase();
      if (Number.isFinite(productId)) {
        rows = rows.filter((r) => Number(r.product_id) === productId);
      }
      if (q) {
        rows = rows.filter((r) => (
          String(r.product_name || '').toLowerCase().includes(q)
          || String(r.sku || '').toLowerCase().includes(q)
          || String(r.movement_ref || '').toLowerCase().includes(q)
        ));
      }
      return res.status(200).json({
        success: true,
        data: rows,
        count: rows.length,
        grouped: false,
        scoped_branch_id: scopeBranchId,
      });
    }

    const groups = selectMatchingGroups(result.rows, {
      search: req.query.search,
      productId: req.query.product_id,
    });

    return res.status(200).json({
      success: true,
      data: groups,
      count: groups.length,
      grouped: true,
      scoped_branch_id: scopeBranchId,
    });
  } catch (err) {
    console.error('[Inventory] GET /movements error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch stock movements.' });
  }
});

async function loadMovementGroupSiblings(pool, seedRow, scopeBranchId) {
  const parsed = parseMovementDocument(seedRow);
  const conditions = ['sm.branch_id = $1'];
  const params = [scopeBranchId != null ? scopeBranchId : seedRow.branch_id];
  let pIdx = 2;

  if (parsed.kind === 'restock') {
    // MOV-RST-…-productId, exact RST-…, or MOV-{document_ref}-%
    conditions.push(`(
      sm.movement_ref = $${pIdx}
      OR sm.movement_ref ILIKE $${pIdx + 1}
      OR sm.movement_ref ILIKE $${pIdx + 2}
    )`);
    params.push(
      parsed.document_ref,
      `MOV-${parsed.document_ref}-%`,
      `${parsed.document_ref}-%`
    );
    pIdx += 3;
  } else if (parsed.kind === 'transfer') {
    conditions.push(`(
      sm.movement_ref ILIKE $${pIdx}
      OR sm.movement_ref ILIKE $${pIdx + 1}
    )`);
    params.push(
      `MOV-${parsed.document_ref}-${parsed.direction}-%`,
      `MOV-${parsed.document_ref}-${parsed.direction}`
    );
    pIdx += 2;
  } else if (parsed.kind === 'stock_count') {
    conditions.push(`(sm.movement_ref = $${pIdx} OR sm.movement_ref ILIKE $${pIdx + 1})`);
    params.push(parsed.document_ref, `MOV-${parsed.document_ref}-%`);
    pIdx += 2;
  } else if (parsed.kind === 'sale' || parsed.kind === 'sale_reversal') {
    conditions.push(`sm.movement_ref ILIKE $${pIdx++}`);
    params.push(`${parsed.document_ref}-%`);
  } else {
    conditions.push(`sm.id = $${pIdx++}`);
    params.push(seedRow.movement_id);
  }

  const result = await pool.query(
    `${STOCK_MOVEMENT_SELECT}
     WHERE ${conditions.join(' AND ')}
     ORDER BY p.name, sm.id`,
    params
  );
  return { parsed, lines: result.rows };
}

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/inventory/movements/:id
// Returns the transaction group for the movement (siblings + related document).
// ──────────────────────────────────────────────────────────────────────────────
router.get('/movements/:id', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const movementId = Number(req.params.id);

    if (!Number.isFinite(movementId)) {
      return res.status(400).json({ success: false, message: 'Invalid movement id.' });
    }

    const params = [movementId];
    let branchClause = '';
    let scopeBranchId = null;

    if (!isUnscoped(user)) {
      branchClause = ' AND sm.branch_id = $2';
      params.push(user.branchId);
      scopeBranchId = user.branchId;
    }

    const result = await pool.query(
      `${STOCK_MOVEMENT_SELECT}
       WHERE sm.id = $1${branchClause}`,
      params
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Movement not found.' });
    }

    const row = result.rows[0];
    if (scopeBranchId == null) scopeBranchId = row.branch_id;

    const { parsed, lines } = await loadMovementGroupSiblings(pool, row, scopeBranchId);
    const unitTypes = [...new Set(lines.map((l) => String(l.unit_type || 'Unit').trim() || 'Unit'))];
    const totalQuantity = lines.reduce((sum, l) => sum + (Number(l.quantity) || 0), 0);
    const mixedUnits = unitTypes.length > 1;
    const related = await resolveMovementRelatedDocument(pool, row, { includeDetails: true });

    return res.status(200).json({
      success: true,
      data: {
        group_key: parsed.group_key,
        kind: parsed.kind,
        document_ref: parsed.document_ref,
        direction: parsed.direction || null,
        type: parsed.display_type || row.type,
        movement_date: row.movement_date,
        created_at: row.created_at,
        branch_id: row.branch_id,
        branch_name: row.branch_name,
        performed_by: row.performed_by,
        performed_by_name: row.performed_by_name,
        representative_movement_id: row.movement_id,
        product_count: lines.length,
        total_quantity: totalQuantity,
        mixed_units: mixedUnits,
        unit_type: mixedUnits ? null : unitTypes[0],
        unit_types: unitTypes,
        lines,
        related_document: related,
        // Backward-compatible single-line fields (first / seed row)
        movement_id: row.movement_id,
        movement_ref: row.movement_ref,
        product_id: row.product_id,
        product_name: row.product_name,
        sku: row.sku,
        quantity: row.quantity,
      },
    });
  } catch (err) {
    console.error('[Inventory] GET /movements/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch stock movement.' });
  }
});

/** Link movement_ref patterns back to restock/transfer/stock-count documents when possible. */
async function resolveMovementRelatedDocument(pool, movement, { includeDetails = false } = {}) {
  const parsed = parseMovementDocument(movement);
  const ref = String(movement?.movement_ref || '');
  const type = String(movement?.type || '');

  if (parsed.kind === 'restock' || type === 'Restock') {
    const restockRef = parsed.document_ref;
    if (restockRef) {
      const found = await pool.query(
        `SELECT
           h.restock_id, h.restock_ref, h.delivery_ref, h.received_date, h.notes, h.created_at,
           h.supplier_id, s.supplier_name,
           h.recorded_by, u.full_name AS recorded_by_name,
           h.branch_id, b.name AS branch_name
         FROM restock_headers h
         LEFT JOIN suppliers s ON s.suppliers_id = h.supplier_id
         LEFT JOIN users u ON u.id = h.recorded_by
         LEFT JOIN branches b ON b.id = h.branch_id
         WHERE h.restock_ref = $1
         LIMIT 1`,
        [restockRef]
      );
      if (found.rows[0]) {
        const header = found.rows[0];
        let lines = [];
        if (includeDetails) {
          const lineRes = await pool.query(
            `SELECT
               l.line_id, l.product_id, l.quantity,
               p.name AS product_name, p.sku, p.unit_type
             FROM restock_lines l
             JOIN products p ON p.id = l.product_id
             WHERE l.restock_id = $1
             ORDER BY p.name`,
            [header.restock_id]
          );
          lines = lineRes.rows;
        }
        return {
          kind: 'restock',
          id: header.restock_id,
          ref: header.restock_ref,
          status: 'Completed',
          supplier_name: header.supplier_name,
          delivery_ref: header.delivery_ref,
          received_date: header.received_date,
          notes: header.notes,
          recorded_by_name: header.recorded_by_name,
          branch_name: header.branch_name,
          lines,
        };
      }
    }
  }

  if (parsed.kind === 'transfer' || type === 'Transfer In' || type === 'Transfer Out') {
    const transferRef = parsed.document_ref;
    if (transferRef) {
      const found = await pool.query(
        `SELECT
           t.transfer_id, t.transfer_ref, t.status, t.notes, t.submitted_date, t.completed_date,
           t.source_branch_id, sb.name AS source_branch,
           t.destination_branch_id, db.name AS destination_branch,
           t.submitted_by, su.full_name AS submitted_by_name,
           t.approved_by, au.full_name AS approved_by_name
         FROM inventory_transfers t
         JOIN branches sb ON sb.id = t.source_branch_id
         JOIN branches db ON db.id = t.destination_branch_id
         LEFT JOIN users su ON su.id = t.submitted_by
         LEFT JOIN users au ON au.id = t.approved_by
         WHERE t.transfer_ref = $1
         LIMIT 1`,
        [transferRef]
      );
      if (found.rows[0]) {
        const header = found.rows[0];
        let lines = [];
        if (includeDetails) {
          lines = await loadTransferLines(pool, header.transfer_id);
        }
        return {
          kind: 'transfer',
          id: header.transfer_id,
          ref: header.transfer_ref,
          status: header.status,
          notes: header.notes,
          submitted_date: header.submitted_date,
          completed_date: header.completed_date,
          source_branch: header.source_branch,
          destination_branch: header.destination_branch,
          source_branch_id: header.source_branch_id,
          destination_branch_id: header.destination_branch_id,
          submitted_by_name: header.submitted_by_name,
          approved_by_name: header.approved_by_name,
          direction: parsed.direction || null,
          lines,
        };
      }
    }
  }

  if (parsed.kind === 'stock_count' || type === 'Stock Count Adjustment') {
    const countRef = parsed.document_ref;
    if (countRef) {
      const found = await pool.query(
        `SELECT
           h.count_id, h.count_ref, h.status, h.notes, h.created_at,
           h.branch_id, b.name AS branch_name,
           h.counted_by, u.full_name AS counted_by_name
         FROM stock_count_headers h
         JOIN branches b ON b.id = h.branch_id
         LEFT JOIN users u ON u.id = h.counted_by
         WHERE h.count_ref = $1
         LIMIT 1`,
        [countRef]
      );
      if (found.rows[0]) {
        const header = found.rows[0];
        let lines = [];
        if (includeDetails) {
          const lineRes = await pool.query(
            `SELECT
               l.line_id, l.product_id, l.system_quantity, l.physical_quantity, l.variance, l.notes,
               p.name AS product_name, p.sku, p.unit_type
             FROM stock_count_lines l
             JOIN products p ON p.id = l.product_id
             WHERE l.count_id = $1
             ORDER BY p.name`,
            [header.count_id]
          );
          lines = lineRes.rows;
        }
        return {
          kind: 'stock_count',
          id: header.count_id,
          ref: header.count_ref,
          status: header.status,
          notes: header.notes,
          created_at: header.created_at,
          branch_name: header.branch_name,
          counted_by_name: header.counted_by_name,
          lines,
        };
      }
    }
  }

  if ((type === 'Sale Deduction' || type === 'Sale Reversal') && ref) {
    return {
      kind: parsed.kind === 'sale_reversal' ? 'sale_reversal' : 'sale_ref',
      id: null,
      ref: parsed.document_ref || ref,
      status: null,
    };
  }

  return null;
}

// GET /api/inventory/branches — active branch names for transfer destinations.
// Names only (no stock/customers). Branch staff need other branches as destinations.
router.get('/branches', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const result = await pool.query(
      `SELECT id AS branch_id, name AS branch_name FROM branches WHERE status = 'Active' ORDER BY name`
    );
    return res.status(200).json({ success: true, data: result.rows });
  } catch (err) {
    console.error('[Inventory] GET /branches error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load branches.' });
  }
});

// GET /api/inventory/dashboard — warehouse staff action queues + recent docs
router.get('/dashboard', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const branchId = user.branchId;
    if (branchId == null) {
      return res.status(403).json({ success: false, message: 'No branch assigned.' });
    }

    const needsRestockStatuses = ['Out of Stock', 'Critical Stock', 'Low Stock'];

    const [transferCounts, needsRestock, lowStockSignal, recentTransfers, recentRestocks] =
      await Promise.all([
        pool.query(
          `SELECT
             COUNT(*) FILTER (
               WHERE status = 'Approved' AND source_branch_id = $1
             )::int AS ready_to_ship,
             COUNT(*) FILTER (
               WHERE status IN ('Pending Approval', 'Submitted') AND source_branch_id = $1
             )::int AS awaiting_approval,
             COUNT(*) FILTER (
               WHERE status = 'Shipped'
                 AND destination_branch_id = $1
                 AND source_branch_id IS DISTINCT FROM $1
             )::int AS incoming
           FROM inventory_transfers
           WHERE source_branch_id = $1 OR destination_branch_id = $1`,
          [branchId]
        ),
        pool.query(
          `SELECT COUNT(*)::int AS count
           FROM branch_inventory
           WHERE branch_id = $1
             AND stock_status = ANY($2::text[])`,
          [branchId, needsRestockStatuses]
        ),
        pool.query(
          `SELECT
             p.id AS product_id,
             p.name AS product_name,
             p.sku,
             bi.available_stock,
             bi.reorder_level,
             bi.stock_status
           FROM branch_inventory bi
           JOIN products p ON p.id = bi.product_id
           WHERE bi.branch_id = $1
             AND bi.stock_status = ANY($2::text[])
           ORDER BY
             CASE bi.stock_status
               WHEN 'Out of Stock' THEN 0
               WHEN 'Critical Stock' THEN 1
               WHEN 'Low Stock' THEN 2
               ELSE 3
             END,
             bi.available_stock ASC,
             p.name ASC
           LIMIT 10`,
          [branchId, needsRestockStatuses]
        ),
        pool.query(
          `SELECT
             it.transfer_id,
             it.transfer_ref,
             it.status,
             sb.name AS source_branch,
             db.name AS destination_branch,
             COALESCE(agg.total_quantity, 0)::int AS total_quantity,
             COALESCE(agg.line_count, 0)::int AS line_count,
             CASE
               WHEN COALESCE(agg.line_count, 0) <= 1 THEN agg.first_product_name
               ELSE agg.first_product_name || ' +' || (agg.line_count - 1)::text || ' more'
             END AS product_name
           FROM inventory_transfers it
           JOIN branches sb ON sb.id = it.source_branch_id
           JOIN branches db ON db.id = it.destination_branch_id
           LEFT JOIN LATERAL (
             SELECT
               COUNT(*)::int AS line_count,
               COALESCE(SUM(l.quantity), 0)::int AS total_quantity,
               (ARRAY_AGG(p.name ORDER BY p.name))[1] AS first_product_name
             FROM inventory_transfer_lines l
             JOIN products p ON p.id = l.product_id
             WHERE l.transfer_id = it.transfer_id
           ) agg ON TRUE
           WHERE it.source_branch_id = $1 OR it.destination_branch_id = $1
           ORDER BY it.created_at DESC
           LIMIT 5`,
          [branchId]
        ),
        pool.query(
          `SELECT
             h.restock_id,
             h.restock_ref,
             h.delivery_ref,
             s.supplier_name,
             COALESCE(agg.total_quantity, 0)::int AS quantity,
             h.received_date,
             CASE
               WHEN COALESCE(agg.line_count, 0) <= 1 THEN agg.first_product_name
               ELSE agg.first_product_name || ' +' || (agg.line_count - 1)::text || ' more'
             END AS product_name
           FROM restock_headers h
           JOIN suppliers s ON s.suppliers_id = h.supplier_id
           LEFT JOIN LATERAL (
             SELECT
               COUNT(*)::int AS line_count,
               COALESCE(SUM(l.quantity), 0)::int AS total_quantity,
               (ARRAY_AGG(p.name ORDER BY p.name))[1] AS first_product_name
             FROM restock_lines l
             JOIN products p ON p.id = l.product_id
             WHERE l.restock_id = h.restock_id
           ) agg ON TRUE
           WHERE h.branch_id = $1
           ORDER BY h.received_date DESC, h.restock_id DESC
           LIMIT 5`,
          [branchId]
        ),
      ]);

    const counts = transferCounts.rows[0] || {};
    return res.status(200).json({
      success: true,
      data: {
        summary: {
          readyToShip: counts.ready_to_ship || 0,
          awaitingApproval: counts.awaiting_approval || 0,
          incoming: counts.incoming || 0,
          needsRestock: needsRestock.rows[0]?.count || 0,
        },
        lowStockSignal: lowStockSignal.rows,
        recentTransfers: recentTransfers.rows,
        recentRestocks: recentRestocks.rows,
      },
    });
  } catch (err) {
    console.error('[Inventory] GET /dashboard error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load warehouse dashboard.' });
  }
});

// GET /api/inventory/restocks/:id
router.get('/restocks/:id', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const restockId = Number(req.params.id);
    const params = [restockId];
    let branchSql = '';
    if (!isUnscoped(user)) {
      branchSql = ' AND h.branch_id = $2';
      params.push(user.branchId);
    }
    const result = await pool.query(
      `SELECT h.restock_id, h.restock_ref, h.delivery_ref, h.received_date, h.notes, h.created_at,
              h.branch_id, h.supplier_id, h.recorded_by, h.status,
              h.submitted_by, h.submitted_at, h.approved_by, h.approved_at,
              h.decision_remarks, h.posted_by, h.posted_at,
              h.completed_by, h.completed_at,
              b.name AS branch_name, s.supplier_name, s.suppliers_id,
              rec.full_name AS recorded_by_name,
              sub.full_name AS submitted_by_name,
              appr.full_name AS approved_by_name,
              comp.full_name AS completed_by_name
       FROM restock_headers h
       JOIN branches b ON b.id = h.branch_id
       JOIN suppliers s ON s.suppliers_id = h.supplier_id
       LEFT JOIN users rec ON rec.id = h.recorded_by
       LEFT JOIN users sub ON sub.id = h.submitted_by
       LEFT JOIN users appr ON appr.id = h.approved_by
       LEFT JOIN users comp ON comp.id = h.completed_by
       WHERE h.restock_id = $1${branchSql}`,
      params
    );
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Restock not found.' });
    }
    const lines = await loadRestockLines(pool, restockId);
    const summary = summarizeLines(lines);
    return res.status(200).json({
      success: true,
      data: {
        ...result.rows[0],
        ...summary,
        lines,
        product_id: lines[0]?.product_id || null,
      },
    });
  } catch (err) {
    console.error('[Inventory] GET /restocks/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch restock.' });
  }
});

// POST /api/inventory/restocks — create Draft (or submit immediately). Does NOT post stock.
router.post('/restocks', requireAuth, requireRole(INVENTORY_WRITER_ROLES), async (req, res) => {
  if (rejectForeignInventoryWrite(req, res)) return;

  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const branchId = user.branchId;
  const supplierId = Number(req.body.supplier_id);
  const receivedDate = req.body.received_date || manilaToday();
  const notes = String(req.body.notes || '').trim();
  const submitNow = Boolean(req.body.submit);
  const supplierPaper = String(
    req.body.supplier_delivery_note
    ?? req.body.supplier_paper_ref
    ?? ''
  ).trim();
  const lines = parseDocumentLines(req.body);

  if (branchId == null) {
    return res.status(403).json({ success: false, message: 'No branch assigned.' });
  }
  if (!Number.isFinite(supplierId)) {
    return res.status(400).json({ success: false, message: 'Supplier is required.' });
  }
  if (!lines.length) {
    return res.status(400).json({ success: false, message: 'Add at least one product line.' });
  }
  if (!receivedDate) {
    return res.status(400).json({ success: false, message: 'Date received is required.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const supplier = await client.query(
      `SELECT suppliers_id FROM suppliers
       WHERE suppliers_id = $1 AND COALESCE(status, 'Active') = 'Active'`,
      [supplierId]
    );
    if (!supplier.rows.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'Supplier not found or inactive.' });
    }

    for (const line of lines) {
      if (!Number.isFinite(line.quantity) || line.quantity <= 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'Each line quantity must be a positive number.' });
      }
      const product = await client.query(
        `SELECT id, supplier_id FROM products WHERE id = $1 AND COALESCE(status, 'Active') = 'Active'`,
        [line.product_id]
      );
      if (!product.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: `Product ${line.product_id} not found or inactive.` });
      }
      if (Number(product.rows[0].supplier_id) !== supplierId) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: `Product ${line.product_id} does not belong to the selected supplier.`,
        });
      }
    }

    const restockRef = await nextRestockRef(client);
    const deliveryRef = await nextDeliveryRef(client);
    const combinedNotes = supplierPaper
      ? (notes ? `Supplier delivery: ${supplierPaper}\n${notes}` : `Supplier delivery: ${supplierPaper}`)
      : (notes || null);
    const status = submitNow ? 'Pending Approval' : 'Draft';

    const header = await client.query(
      `INSERT INTO restock_headers (
         restock_ref, branch_id, supplier_id, delivery_ref, received_date, recorded_by, notes,
         status, submitted_by, submitted_at
       ) VALUES (
         $1, $2, $3, $4, $5::date, $6, $7,
         $8::varchar, $9, $10
       )
       RETURNING restock_id, restock_ref, delivery_ref, status`,
      [
        restockRef,
        branchId,
        supplierId,
        deliveryRef,
        receivedDate,
        user.id,
        combinedNotes,
        status,
        submitNow ? user.id : null,
        submitNow ? new Date() : null,
      ]
    );
    const restockId = header.rows[0].restock_id;

    for (const line of lines) {
      await client.query(
        `INSERT INTO restock_lines (restock_id, product_id, quantity) VALUES ($1, $2, $3)`,
        [restockId, line.product_id, line.quantity]
      );
    }

    await client.query('COMMIT');
    const loadedLines = await loadRestockLines(pool, restockId);
    const summary = summarizeLines(loadedLines);

    if (submitNow) {
      const submitterMeta = await pool.query(
        `SELECT COALESCE(NULLIF(TRIM(full_name), ''), email) AS display_name FROM users WHERE id = $1`,
        [user.id]
      );
      await notifyRestockSubmitted(pool, {
        branchId,
        restockId,
        restockRef,
        deliveryRef,
        lineCount: summary.line_count,
        totalQuantity: summary.total_quantity,
        submitterName: submitterMeta.rows[0]?.display_name || 'Warehouse staff',
      });
    }

    await logWarehouseAudit(
      pool,
      user.id,
      submitNow ? 'Restock submitted' : 'Restock draft saved',
      `${restockRef} / ${deliveryRef}: ${summary.line_count} product(s), +${summary.total_quantity} units (${status})`,
      req.ip
    );

    return res.status(201).json({
      success: true,
      message: submitNow
        ? 'Restock submitted for branch manager approval. Stock will post after approval.'
        : 'Restock draft saved. Submit for approval when ready — stock is unchanged until approved.',
      data: {
        ...header.rows[0],
        ...summary,
        lines: loadedLines,
      },
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* transaction may already be closed */ }
    console.error('[Inventory] POST /restocks error:', err.message, err.code, err.detail || '');
    return res.status(500).json({
      success: false,
      message: 'Failed to save restock.',
      error: process.env.NODE_ENV === 'production' ? undefined : err.message,
    });
  } finally {
    client.release();
  }
});

// POST /api/inventory/restocks/:id/submit — Draft → Pending Approval
router.post('/restocks/:id/submit', requireAuth, requireRole(INVENTORY_WRITER_ROLES), async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const restockId = Number(req.params.id);
  if (!Number.isFinite(restockId)) {
    return res.status(400).json({ success: false, message: 'Invalid restock ID.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      `SELECT * FROM restock_headers WHERE restock_id = $1 FOR UPDATE`,
      [restockId]
    );
    if (!existing.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Restock not found.' });
    }
    const row = existing.rows[0];
    if (!isUnscoped(user) && Number(row.branch_id) !== Number(user.branchId)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ success: false, message: 'Restock is outside your branch.' });
    }
    if (row.status !== 'Draft') {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: `Cannot submit restock in status ${row.status}.`,
      });
    }

    const updated = await client.query(
      `UPDATE restock_headers
       SET status = 'Pending Approval',
           submitted_by = $1,
           submitted_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE restock_id = $2
       RETURNING *`,
      [user.id, restockId]
    );
    await client.query('COMMIT');

    const loadedLines = await loadRestockLines(pool, restockId);
    const summary = summarizeLines(loadedLines);
    const submitterMeta = await pool.query(
      `SELECT COALESCE(NULLIF(TRIM(full_name), ''), email) AS display_name FROM users WHERE id = $1`,
      [user.id]
    );
    await notifyRestockSubmitted(pool, {
      branchId: row.branch_id,
      restockId,
      restockRef: row.restock_ref,
      deliveryRef: row.delivery_ref,
      lineCount: summary.line_count,
      totalQuantity: summary.total_quantity,
      submitterName: submitterMeta.rows[0]?.display_name || 'Warehouse staff',
    });
    await logWarehouseAudit(pool, user.id, 'Restock submitted', row.restock_ref, req.ip);

    return res.status(200).json({
      success: true,
      message: 'Restock submitted for approval.',
      data: { ...updated.rows[0], ...summary, lines: loadedLines },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Inventory] POST /restocks/:id/submit error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to submit restock.' });
  } finally {
    client.release();
  }
});

// POST /api/inventory/restocks/:id/complete — Posted → Completed (warehouse verification)
router.post('/restocks/:id/complete', requireAuth, requireRole(INVENTORY_WRITER_ROLES), async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const restockId = Number(req.params.id);
  if (!Number.isFinite(restockId)) {
    return res.status(400).json({ success: false, message: 'Invalid restock ID.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      `SELECT * FROM restock_headers WHERE restock_id = $1 FOR UPDATE`,
      [restockId]
    );
    if (!existing.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Restock not found.' });
    }
    const row = existing.rows[0];
    if (!isUnscoped(user) && Number(row.branch_id) !== Number(user.branchId)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ success: false, message: 'Restock is outside your branch.' });
    }
    if (row.status !== 'Posted') {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: `Only Posted restocks can be marked as completed. Current status: ${row.status}.`,
      });
    }
    if (row.completed_by) {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, message: 'Restock is already completed.' });
    }

    const updated = await client.query(
      `UPDATE restock_headers
       SET status = 'Completed',
           completed_by = $1,
           completed_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE restock_id = $2
       RETURNING *`,
      [user.id, restockId]
    );
    await client.query('COMMIT');

    await logWarehouseAudit(pool, user.id, 'Restock completed', row.restock_ref, req.ip, {
      branchId: row.branch_id,
      affectedRecord: `restock:${restockId}`,
    });

    return res.status(200).json({
      success: true,
      message: `Restock ${row.restock_ref} marked as completed. Receipt verified.`,
      data: updated.rows[0],
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    console.error('[Inventory] POST /restocks/:id/complete error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to complete restock.' });
  } finally {
    client.release();
  }
});

function parseStockCountLines(body) {
  const raw = Array.isArray(body?.lines) ? body.lines : null;
  if (raw?.length) {
    const map = new Map();
    for (const row of raw) {
      const productId = Number(row.product_id ?? row.productId);
      const physical = Number(row.physical_count ?? row.physical_quantity ?? row.quantity);
      const expectedSystem = row.expected_system_quantity != null
        ? Number(row.expected_system_quantity)
        : (row.system_quantity != null ? Number(row.system_quantity) : null);
      const lineNotes = String(row.notes || '').trim();
      if (!Number.isFinite(productId) || productId <= 0) continue;
      if (!Number.isFinite(physical) || physical < 0) continue;
      map.set(productId, {
        product_id: productId,
        physical_quantity: physical,
        expected_system_quantity: Number.isFinite(expectedSystem) ? expectedSystem : null,
        notes: lineNotes,
      });
    }
    return [...map.values()];
  }
  // Legacy single-product body
  const productId = Number(body?.product_id);
  const physical = Number(body?.physical_count);
  if (Number.isFinite(productId) && productId > 0 && Number.isFinite(physical) && physical >= 0) {
    return [{
      product_id: productId,
      physical_quantity: physical,
      expected_system_quantity: body.expected_system_quantity != null
        ? Number(body.expected_system_quantity)
        : null,
      notes: String(body.notes || '').trim(),
    }];
  }
  return [];
}

// GET /api/inventory/stock-counts
router.get('/stock-counts', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const params = [];
    const conditions = [];
    if (!isUnscoped(user)) {
      if (user.branchId == null) {
        return res.status(403).json({ success: false, message: 'No branch assigned.' });
      }
      params.push(user.branchId);
      conditions.push(`h.branch_id = $${params.length}`);
    }
    if (req.query.status) {
      const statuses = String(req.query.status).split(',').map((s) => s.trim()).filter(Boolean);
      if (statuses.length === 1) {
        params.push(statuses[0]);
        conditions.push(`h.status = $${params.length}`);
      } else if (statuses.length > 1) {
        params.push(statuses);
        conditions.push(`h.status = ANY($${params.length}::text[])`);
      }
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const result = await pool.query(
      `SELECT
         h.count_id,
         h.count_ref,
         h.branch_id,
         b.name AS branch_name,
         h.counted_by,
         u.full_name AS counted_by_name,
         h.notes,
         h.status,
         h.decision_remarks,
         h.approved_at,
         h.created_at,
         COALESCE(agg.line_count, 0)::int AS line_count,
         COALESCE(agg.discrepancy_count, 0)::int AS discrepancy_count
       FROM stock_count_headers h
       JOIN branches b ON b.id = h.branch_id
       LEFT JOIN users u ON u.id = h.counted_by
       LEFT JOIN LATERAL (
         SELECT
           COUNT(*)::int AS line_count,
           COUNT(*) FILTER (WHERE l.variance <> 0)::int AS discrepancy_count
         FROM stock_count_lines l
         WHERE l.count_id = h.count_id
       ) agg ON TRUE
       ${where}
       ORDER BY h.created_at DESC, h.count_id DESC
       LIMIT 200`,
      params
    );
    return res.status(200).json({ success: true, data: result.rows });
  } catch (err) {
    console.error('[Inventory] GET /stock-counts error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load stock counts.' });
  }
});

// GET /api/inventory/stock-counts/:id
router.get('/stock-counts/:id', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const countId = Number(req.params.id);
    const params = [countId];
    let branchSql = '';
    if (!isUnscoped(user)) {
      branchSql = ' AND h.branch_id = $2';
      params.push(user.branchId);
    }
    const header = await pool.query(
      `SELECT
         h.count_id, h.count_ref, h.branch_id, h.counted_by, h.notes, h.status, h.created_at,
         h.approved_by, h.approved_at, h.decision_remarks,
         b.name AS branch_name, u.full_name AS counted_by_name,
         appr.full_name AS approved_by_name
       FROM stock_count_headers h
       JOIN branches b ON b.id = h.branch_id
       LEFT JOIN users u ON u.id = h.counted_by
       LEFT JOIN users appr ON appr.id = h.approved_by
       WHERE h.count_id = $1${branchSql}`,
      params
    );
    if (!header.rows.length) {
      return res.status(404).json({ success: false, message: 'Stock count not found.' });
    }
    const lines = await pool.query(
      `SELECT
         l.line_id, l.product_id, l.system_quantity, l.physical_quantity, l.variance, l.notes,
         p.name AS product_name, p.sku
       FROM stock_count_lines l
       JOIN products p ON p.id = l.product_id
       WHERE l.count_id = $1
       ORDER BY p.name`,
      [countId]
    );
    const discrepancyCount = lines.rows.filter((l) => Number(l.variance) !== 0).length;
    return res.status(200).json({
      success: true,
      data: {
        ...header.rows[0],
        line_count: lines.rows.length,
        discrepancy_count: discrepancyCount,
        lines: lines.rows,
      },
    });
  } catch (err) {
    console.error('[Inventory] GET /stock-counts/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load stock count.' });
  }
});

// POST /api/inventory/stock-counts — multi-product session (legacy single SKU still accepted)
router.post('/stock-counts', requireAuth, requireRole(INVENTORY_WRITER_ROLES), async (req, res) => {
  if (rejectForeignInventoryWrite(req, res)) return;

  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const branchId = user.branchId;
  const sessionNotes = String(req.body.notes || '').trim();
  const lines = parseStockCountLines(req.body);

  if (branchId == null) {
    return res.status(403).json({ success: false, message: 'No branch assigned.' });
  }
  if (!lines.length) {
    return res.status(400).json({ success: false, message: 'Add at least one product to count.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const prepared = [];
    for (const line of lines) {
      const row = await client.query(
        `SELECT available_stock, reorder_level
         FROM branch_inventory
         WHERE branch_id = $1 AND product_id = $2
         FOR UPDATE`,
        [branchId, line.product_id]
      );
      const liveSystem = row.rows[0] ? Number(row.rows[0].available_stock) : 0;
      if (
        line.expected_system_quantity != null
        && Number(line.expected_system_quantity) !== liveSystem
      ) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          success: false,
          message: `Stock for product ${line.product_id} changed during counting (was ${line.expected_system_quantity}, now ${liveSystem}). Refresh quantities and try again.`,
          data: {
            product_id: line.product_id,
            expected_system_quantity: line.expected_system_quantity,
            live_system_quantity: liveSystem,
          },
        });
      }
      const variance = line.physical_quantity - liveSystem;
      if (variance !== 0 && !line.notes && !sessionNotes) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'Notes are required when any counted product has a variance.',
        });
      }
      prepared.push({
        ...line,
        system_quantity: liveSystem,
        variance,
        reorder_level: row.rows[0]?.reorder_level,
        line_notes: line.notes || sessionNotes || null,
      });
    }

    const discrepancyCount = prepared.filter((l) => l.variance !== 0).length;
    const needsApproval = discrepancyCount > 0;
    const status = needsApproval ? 'Pending Approval' : 'Completed';
    const countRef = await nextStockCountRef(client);
    const header = await client.query(
      `INSERT INTO stock_count_headers (count_ref, branch_id, counted_by, notes, status)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [countRef, branchId, user.id, sessionNotes || null, status]
    );
    const countId = header.rows[0].count_id;

    for (const line of prepared) {
      await client.query(
        `INSERT INTO stock_count_lines (
           count_id, product_id, system_quantity, physical_quantity, variance, notes
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [countId, line.product_id, line.system_quantity, line.physical_quantity, line.variance, line.line_notes]
      );
    }

    await client.query('COMMIT');

    if (needsApproval) {
      const submitterMeta = await pool.query(
        `SELECT COALESCE(NULLIF(TRIM(full_name), ''), email) AS display_name FROM users WHERE id = $1`,
        [user.id]
      );
      const submitterName = submitterMeta.rows[0]?.display_name || 'Warehouse staff';
      await notifyStockCountSubmitted(pool, {
        branchId,
        countId,
        countRef,
        discrepancyCount,
        submitterName,
      });
      // Stock-count variance is decided in Approval Center — no operational_alerts row.
    }

    await logWarehouseAudit(
      pool,
      user.id,
      needsApproval ? 'Stock count submitted' : 'Stock count completed',
      `${countRef}: ${prepared.length} product(s), ${discrepancyCount} discrepancy(ies) (${status})`,
      req.ip
    );

    const detailLines = await pool.query(
      `SELECT
         l.line_id, l.product_id, l.system_quantity, l.physical_quantity, l.variance, l.notes,
         p.name AS product_name, p.sku
       FROM stock_count_lines l
       JOIN products p ON p.id = l.product_id
       WHERE l.count_id = $1
       ORDER BY p.name`,
      [countId]
    );

    return res.status(201).json({
      success: true,
      message: needsApproval
        ? `Stock count ${countRef} submitted for approval. ${discrepancyCount} variance(s) will post after BM approval.`
        : `Stock count ${countRef} saved. No inventory adjustments needed.`,
      data: {
        ...header.rows[0],
        line_count: prepared.length,
        discrepancy_count: discrepancyCount,
        lines: detailLines.rows,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Inventory] POST /stock-counts error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to submit stock count.' });
  } finally {
    client.release();
  }
});

// GET /api/inventory/vehicles — branch vehicles + optional date availability
router.get('/vehicles', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const requestedBranchId = req.query.branch_id != null ? Number(req.query.branch_id) : null;
    const forBranchId = req.query.for_branch_id != null && req.query.for_branch_id !== ''
      ? Number(req.query.for_branch_id)
      : null;
    let branchId = isUnscoped(user)
      ? (Number.isFinite(requestedBranchId) ? requestedBranchId : user.branchId)
      : user.branchId;
    if (forBranchId != null) {
      if (!Number.isFinite(forBranchId)) {
        return res.status(400).json({ success: false, message: 'Invalid for_branch_id.' });
      }
      const canReadOther = isUnscoped(user)
        || user.roleSlug === 'inventory_staff'
        || user.roleSlug === 'branch_manager';
      if (!canReadOther && Number(forBranchId) !== Number(user.branchId)) {
        return res.status(403).json({ success: false, message: 'Vehicles are scoped to your branch.' });
      }
      branchId = forBranchId;
    }
    if (branchId == null) {
      return res.status(400).json({ success: false, message: 'Branch is required to list vehicles.' });
    }
    if (!isUnscoped(user)
      && forBranchId == null
      && Number.isFinite(requestedBranchId)
      && requestedBranchId !== Number(user.branchId)) {
      return res.status(403).json({ success: false, message: 'Vehicles are scoped to your branch.' });
    }
    const deliveryDate = parseIsoDateOnly(req.query.date);
    if (req.query.date && !deliveryDate) {
      return res.status(400).json({ success: false, message: 'Invalid delivery date.' });
    }
    const excludeTransferId = req.query.exclude_transfer_id != null
      ? Number(req.query.exclude_transfer_id)
      : null;
    const vehicles = await listBranchVehiclesWithAvailability(pool, {
      branchId,
      deliveryDate,
      excludeTransferId: Number.isFinite(excludeTransferId) ? excludeTransferId : null,
    });
    return res.status(200).json({
      success: true,
      data: vehicles.map((vehicle) => ({
        ...vehicle,
        conflict: vehicle.conflict ? withIsoTransferDates(vehicle.conflict) : null,
      })),
    });
  } catch (err) {
    console.error('[Inventory] GET /vehicles error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load vehicles.' });
  }
});

// POST /api/inventory/vehicles — register an authorized branch vehicle
router.post('/vehicles', requireAuth, requireRole(INVENTORY_WRITER_ROLES), async (req, res) => {
  if (rejectForeignInventoryWrite(req, res)) return;
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const branchId = user.branchId;
    if (branchId == null) {
      return res.status(403).json({ success: false, message: 'No branch assigned.' });
    }
    const label = String(req.body.label || '').trim();
    const plateNumber = String(req.body.plate_number || '').trim() || null;
    const vehicleType = String(req.body.vehicle_type || 'Delivery Truck').trim() || 'Delivery Truck';
    if (!label) {
      return res.status(400).json({ success: false, message: 'Vehicle label is required.' });
    }
    const result = await pool.query(
      `INSERT INTO branch_vehicles (branch_id, label, plate_number, vehicle_type, is_active)
       VALUES ($1, $2, $3, $4, TRUE)
       RETURNING vehicle_id, branch_id, label, plate_number, vehicle_type, is_active`,
      [branchId, label, plateNumber, vehicleType]
    );
    await logWarehouseAudit(
      pool,
      user.id,
      'Vehicle registered',
      `${result.rows[0].label}${plateNumber ? ` (${plateNumber})` : ''}`,
      req.ip
    );
    return res.status(201).json({ success: true, data: result.rows[0], message: 'Vehicle added.' });
  } catch (err) {
    console.error('[Inventory] POST /vehicles error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to add vehicle.' });
  }
});

// POST /api/inventory/transfers — multi-line document (also accepts legacy single SKU)
router.post('/transfers', requireAuth, requireRole(INVENTORY_WRITER_ROLES), async (req, res) => {
  if (rejectForeignInventoryWrite(req, res)) return;

  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const branchId = user.branchId;
  const initiationKind = String(req.body.initiation_kind || '').trim().toLowerCase() === 'request'
    ? 'request'
    : 'outbound';
  const isRequest = initiationKind === 'request';
  const sourceBranchId = isRequest ? Number(req.body.source_branch_id) : Number(branchId);
  const destinationBranchId = isRequest ? Number(branchId) : Number(req.body.destination_branch_id);
  const notes = String(req.body.notes || '').trim();
  const lines = parseDocumentLines(req.body);
  const requestedDeliveryDate = parseIsoDateOnly(req.body.requested_delivery_date);
  const vehicleIdRaw = req.body.vehicle_id;
  let vehicleId = vehicleIdRaw == null || vehicleIdRaw === ''
    ? null
    : Number(vehicleIdRaw);
  let transportAvailable = req.body.transport_available === false
    || req.body.transport_available === 'false'
    || req.body.transport_available === 0
    || req.body.transport_available === '0'
    ? false
    : true;

  if (branchId == null) {
    return res.status(403).json({ success: false, message: 'No branch assigned.' });
  }
  if (isRequest) {
    if (!Number.isFinite(sourceBranchId) || sourceBranchId === Number(branchId)) {
      return res.status(400).json({ success: false, message: 'Select a supplying branch other than your own.' });
    }
    if (!notes || notes.length < 8) {
      return res.status(400).json({
        success: false,
        message: 'Enter a reason or purpose for this inventory request (at least 8 characters).',
      });
    }
    vehicleId = null;
  } else if (!Number.isFinite(destinationBranchId) || destinationBranchId === Number(branchId)) {
    return res.status(400).json({ success: false, message: 'Valid destination branch is required.' });
  }
  if (!lines.length) {
    return res.status(400).json({ success: false, message: 'Add at least one product line.' });
  }
  if (!requestedDeliveryDate) {
    return res.status(400).json({ success: false, message: 'Expected delivery date is required.' });
  }
  if (requestedDeliveryDate < manilaToday()) {
    return res.status(400).json({ success: false, message: 'Expected delivery date cannot be in the past.' });
  }
  if (!isRequest && transportAvailable && (vehicleId == null || !Number.isFinite(vehicleId))) {
    return res.status(400).json({
      success: false,
      message: 'Select an available delivery truck for the expected delivery date.',
    });
  }
  if (!isRequest && !transportAvailable) {
    if (vehicleId != null && Number.isFinite(vehicleId)) {
      return res.status(400).json({
        success: false,
        message: 'Clear the vehicle selection when marking transportation unavailable.',
      });
    }
    if (!notes || notes.length < 8) {
      return res.status(400).json({
        success: false,
        message: 'Add remarks describing alternative delivery arrangements (at least 8 characters).',
      });
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (isRequest) {
      const sourceBranch = await client.query(
        `SELECT id, status FROM branches WHERE id = $1`,
        [sourceBranchId]
      );
      if (!sourceBranch.rows.length || sourceBranch.rows[0].status !== 'Active') {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'Supplying branch is not available.' });
      }
      const vehicles = await listBranchVehiclesWithAvailability(client, {
        branchId: sourceBranchId,
        deliveryDate: requestedDeliveryDate,
      });
      transportAvailable = vehicles.some((vehicle) => vehicle.available !== false);
    }

    for (const line of lines) {
      const available = await getAvailableToTransfer(client, sourceBranchId, line.product_id);
      if (line.quantity > available) {
        const product = await client.query(`SELECT name FROM products WHERE id = $1`, [line.product_id]);
        const name = product.rows[0]?.name || `Product ${line.product_id}`;
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: `Cannot transfer ${line.quantity} of ${name}. Available to transfer: ${available}.`,
        });
      }
    }

    if (!isRequest && transportAvailable) {
      const vehicle = await loadVehicleForBranch(client, vehicleId, sourceBranchId);
      if (!vehicle || !vehicle.is_active) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'Select an active vehicle from your branch.',
        });
      }
      const conflicts = await findVehicleDeliveryConflicts(client, {
        vehicleId,
        deliveryDate: requestedDeliveryDate,
      });
      if (conflicts.length) {
        await client.query('ROLLBACK');
        const hit = conflicts[0];
        return res.status(409).json({
          success: false,
          message: `Vehicle already assigned to ${hit.transfer_ref} on ${requestedDeliveryDate}. Pick another vehicle or date.`,
          conflicts,
        });
      }
    }

    const transferRef = await nextTransferRef(client);
    const confirmedOnCreate = isRequest ? null : requestedDeliveryDate;
    const header = await client.query(
      `INSERT INTO inventory_transfers (
         transfer_ref, source_branch_id, destination_branch_id,
         status, submitted_by, notes, submitted_date,
         requested_delivery_date, confirmed_delivery_date, vehicle_id,
         transport_available, delivery_status, initiation_kind
       ) VALUES ($1, $2, $3, 'Pending Approval', $4, $5, $6::date, $7::date, $8::date, $9, $10, 'Pending', $11)
       RETURNING transfer_id, transfer_ref, status, requested_delivery_date,
                 confirmed_delivery_date, vehicle_id, transport_available, delivery_status, initiation_kind`,
      [
        transferRef,
        sourceBranchId,
        destinationBranchId,
        user.id,
        notes || null,
        manilaToday(),
        requestedDeliveryDate,
        confirmedOnCreate,
        isRequest ? null : (transportAvailable ? vehicleId : null),
        transportAvailable,
        initiationKind,
      ]
    );
    const transferId = header.rows[0].transfer_id;

    for (const line of lines) {
      await client.query(
        `INSERT INTO inventory_transfer_lines (transfer_id, product_id, quantity)
         VALUES ($1, $2, $3)`,
        [transferId, line.product_id, line.quantity]
      );
    }

    await recordDeliveryHistory(client, {
      transferId,
      eventType: transportAvailable ? 'requested' : 'transport_unavailable',
      deliveryStatus: 'Pending',
      requestedDeliveryDate: requestedDeliveryDate,
      confirmedDeliveryDate: isRequest ? null : requestedDeliveryDate,
      vehicleId: !isRequest && transportAvailable ? vehicleId : null,
      transportAvailable,
      remarks: notes || null,
      changedBy: user.id,
    });

    await client.query('COMMIT');

    const loadedLines = await loadTransferLines(pool, transferId);
    const summary = summarizeLines(loadedLines);
    const submitterMeta = await pool.query(
      `SELECT COALESCE(NULLIF(TRIM(full_name), ''), email) AS display_name FROM users WHERE id = $1`,
      [user.id]
    );
    const branchNames = await pool.query(
      `SELECT
         (SELECT name FROM branches WHERE id = $1) AS source_branch,
         (SELECT name FROM branches WHERE id = $2) AS destination_branch`,
      [sourceBranchId, destinationBranchId]
    );
    let vehicleLabel = null;
    if (!isRequest && transportAvailable && vehicleId != null) {
      const vehicle = await loadVehicleForBranch(pool, vehicleId, sourceBranchId);
      vehicleLabel = vehicle?.label || null;
    }

    await notifyTransferSubmitted(pool, {
      sourceBranchId,
      transferId,
      transferRef,
      productName: summary.product_name,
      quantity: summary.total_quantity,
      lineCount: summary.line_count,
      submitterName: submitterMeta.rows[0]?.display_name || 'Warehouse staff',
      sourceBranchName: branchNames.rows[0]?.source_branch || null,
      destinationBranchName: branchNames.rows[0]?.destination_branch || null,
      deliveryDate: requestedDeliveryDate,
      transportAvailable,
      vehicleLabel,
      remarks: notes || null,
    });
    if (!transportAvailable) {
      await notifyTransferScheduleChange(pool, {
        transferId,
        transferRef,
        sourceBranchId,
        destinationBranchId,
        kind: 'transport_unavailable',
        deliveryDate: requestedDeliveryDate,
        vehicleLabel: null,
        sourceBranchName: branchNames.rows[0]?.source_branch || null,
        destinationBranchName: branchNames.rows[0]?.destination_branch || null,
        deliveryStatus: 'Pending',
        remarks: notes || null,
        transportAvailable: false,
      });
    }

    await logWarehouseAudit(
      pool,
      user.id,
      isRequest ? 'Inventory request submitted' : 'Transfer submitted',
      `${transferRef} ${summary.line_count} product(s), ${summary.total_quantity} units`,
      req.ip
    );

    return res.status(201).json({
      success: true,
      message: isRequest
        ? 'Inventory request submitted for supplying branch approval.'
        : 'Transfer submitted for branch manager approval.',
      data: {
        ...withIsoTransferDates(header.rows[0]),
        ...summary,
        lines: loadedLines,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Inventory] POST /transfers error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to create transfer.' });
  } finally {
    client.release();
  }
});

// GET /api/inventory/audit-logs
router.get('/audit-logs', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const result = await pool.query(
      `SELECT log_id, action, status_details AS detail, created_at AS timestamp
       FROM audit_logs
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 100`,
      [user.id]
    );
    return res.status(200).json({ success: true, data: result.rows });
  } catch (err) {
    console.error('[Inventory] GET /audit-logs error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load audit logs.' });
  }
});

// POST /api/inventory/products — create product + optional branch stock
router.post('/products', requireAuth, requireRole(INVENTORY_WRITER_ROLES), async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const branchId = user.branchId;
  const {
    name,
    sku,
    category_id: categoryId,
    description,
    unit_price: unitPrice,
    unit_type: unitType,
    reorder_point: reorderPoint,
    supplier_id: supplierId,
    initial_quantity: initialQuantity,
    image_url: imageUrl,
  } = req.body;

  if (!normalizeProductName(name) || !sku) {
    return res.status(400).json({ success: false, message: 'Name and SKU are required.' });
  }
  if (branchId == null) {
    return res.status(403).json({ success: false, message: 'No branch assigned.' });
  }
  const normalizedImage = typeof imageUrl === 'string' && imageUrl.trim() ? imageUrl.trim() : null;
  if (normalizedImage && !(normalizedImage.startsWith('data:image/') || /^https?:\/\//i.test(normalizedImage))) {
    return res.status(400).json({ success: false, message: 'image_url must be an image upload or URL.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const productName = normalizeProductName(name);
    if (await productNameTaken(client, productName)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, message: 'A product with this name already exists.' });
    }
    const dup = await client.query(`SELECT id FROM products WHERE sku = $1`, [sku.toUpperCase().trim()]);
    if (dup.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, message: 'SKU already exists.' });
    }

    const created = await client.query(
      `INSERT INTO products (name, sku, category_id, description, unit_price, unit_type, supplier_id, reorder_point, status, image_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'Active', $9)
       RETURNING id AS product_id`,
      [
        productName,
        String(sku).toUpperCase().trim(),
        categoryId ? Number(categoryId) : null,
        description || null,
        Number(unitPrice) || 0,
        unitType || 'Unit',
        supplierId ? Number(supplierId) : null,
        Number(reorderPoint) || 5,
        normalizedImage,
      ]
    );
    const productId = created.rows[0].product_id;
    const qty = Number(initialQuantity) || 0;
    let stockSnapshot = null;
    if (qty > 0) {
      stockSnapshot = await upsertBranchInventoryStock(client, {
        branchId,
        productId,
        delta: qty,
        reorderLevel: Number(reorderPoint) || 5,
      });
    }

    await client.query('COMMIT');
    if (stockSnapshot) await publishStockAlerts(pool, [stockSnapshot]);
    await logWarehouseAudit(pool, user.id, 'Product created', `${name} (${sku})`, req.ip);

    return res.status(201).json({ success: true, message: 'Product created.', data: { product_id: productId } });
  } catch (err) {
    await client.query('ROLLBACK');
    const nameConflict = productNameConflict(err);
    if (nameConflict) return res.status(409).json({ success: false, message: nameConflict });
    console.error('[Inventory] POST /products error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to create product.' });
  } finally {
    client.release();
  }
});

export default router;
