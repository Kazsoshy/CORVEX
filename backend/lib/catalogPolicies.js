import { insertUserNotification } from './creditInvestigationNotifications.js';

export const CATALOG_POLICY_KEY = 'catalog_policies';
export const INACTIVITY_MODES = ['off', 'notify'];
export const INACTIVITY_DAYS_MIN = 14;
export const INACTIVITY_DAYS_MAX = 730;

export const DEFAULT_CATALOG_POLICIES = {
  inactivity: {
    mode: 'off',
    inactivityDays: null,
    notifyOperatingManagers: true,
    preserveHistory: true,
  },
};

export function normalizeCatalogPolicies(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const inactivity = src.inactivity && typeof src.inactivity === 'object' ? src.inactivity : {};
  const mode = INACTIVITY_MODES.includes(inactivity.mode) ? inactivity.mode : 'off';
  const days = Number(inactivity.inactivityDays);
  return {
    inactivity: {
      mode,
      inactivityDays: Number.isInteger(days) && days > 0 ? days : null,
      notifyOperatingManagers: inactivity.notifyOperatingManagers !== false,
      preserveHistory: inactivity.preserveHistory !== false,
    },
  };
}

export function validateCatalogPolicies(input) {
  const policies = normalizeCatalogPolicies(input);
  const { mode, inactivityDays } = policies.inactivity;
  if (mode !== 'off') {
    if (!Number.isInteger(inactivityDays)) {
      return { error: 'Set the number of days without catalog activity before this policy applies.' };
    }
    if (inactivityDays < INACTIVITY_DAYS_MIN || inactivityDays > INACTIVITY_DAYS_MAX) {
      return {
        error: `Inactivity threshold must be between ${INACTIVITY_DAYS_MIN} and ${INACTIVITY_DAYS_MAX} days.`,
      };
    }
  }
  return { policies };
}

export async function loadCatalogPolicies(db) {
  try {
    const result = await db.query(
      `SELECT setting_value FROM system_settings WHERE setting_key = $1`,
      [CATALOG_POLICY_KEY]
    );
    if (!result.rows.length) return DEFAULT_CATALOG_POLICIES;
    const raw = result.rows[0].setting_value;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return normalizeCatalogPolicies(parsed);
  } catch {
    return DEFAULT_CATALOG_POLICIES;
  }
}

export async function saveCatalogPolicies(db, policies) {
  await db.query(
    `INSERT INTO system_settings (setting_key, setting_value, updated_at)
     VALUES ($1, $2, CURRENT_TIMESTAMP)
     ON CONFLICT (setting_key) DO UPDATE
       SET setting_value = EXCLUDED.setting_value, updated_at = CURRENT_TIMESTAMP`,
    [CATALOG_POLICY_KEY, JSON.stringify(policies)]
  );
  return policies;
}

async function claimDailyRun(pool, key) {
  try {
    const result = await pool.query(
      `INSERT INTO system_settings (setting_key, setting_value, updated_at)
       VALUES ($1, $2, CURRENT_TIMESTAMP)
       ON CONFLICT (setting_key) DO NOTHING
       RETURNING setting_key`,
      [key, JSON.stringify({ ran_at: new Date().toISOString() })]
    );
    return result.rows.length > 0;
  } catch {
    return false;
  }
}

/**
 * Products with 0 stock and no recent sales/restock/transfer/update activity.
 */
export async function findCatalogInactivityCandidates(db, policies) {
  const days = Number(policies?.inactivity?.inactivityDays);
  if (!Number.isInteger(days) || days < 1) return { products: [], suppliers: [], categories: [] };

  const products = await db.query(
    `SELECT
       p.id AS product_id,
       p.name AS product_name,
       p.sku,
       COALESCE((
         SELECT SUM(COALESCE(bi.available_stock, bi.quantity, 0))::int
         FROM branch_inventory bi WHERE bi.product_id = p.id
       ), 0) AS total_stock,
       GREATEST(
         p.updated_at,
         p.created_at,
         (SELECT MAX(rh.created_at) FROM restock_headers rh
            JOIN restock_lines rl ON rl.restock_id = rh.restock_id
           WHERE rl.product_id = p.id),
         (SELECT MAX(it.created_at) FROM inventory_transfers it
            JOIN inventory_transfer_lines tl ON tl.transfer_id = it.transfer_id
           WHERE tl.product_id = p.id),
         (SELECT MAX(si.invoices_date::timestamptz) FROM sales_invoice_items sii
            JOIN sales_invoices si ON si.sales_invoices_id = sii.invoices_id
           WHERE sii.product_id = p.id)
       ) AS last_activity_at
     FROM products p
     WHERE COALESCE(p.status, 'Active') = 'Active'
       AND COALESCE((
         SELECT SUM(COALESCE(bi.available_stock, bi.quantity, 0))
         FROM branch_inventory bi WHERE bi.product_id = p.id
       ), 0) <= 0
       AND GREATEST(
         p.updated_at,
         p.created_at,
         (SELECT MAX(rh.created_at) FROM restock_headers rh
            JOIN restock_lines rl ON rl.restock_id = rh.restock_id
           WHERE rl.product_id = p.id),
         (SELECT MAX(it.created_at) FROM inventory_transfers it
            JOIN inventory_transfer_lines tl ON tl.transfer_id = it.transfer_id
           WHERE tl.product_id = p.id),
         (SELECT MAX(si.invoices_date::timestamptz) FROM sales_invoice_items sii
            JOIN sales_invoices si ON si.sales_invoices_id = sii.invoices_id
           WHERE sii.product_id = p.id)
       ) < NOW() - ($1::int * INTERVAL '1 day')
     ORDER BY last_activity_at ASC NULLS FIRST
     LIMIT 100`,
    [days]
  );

  const suppliers = await db.query(
    `SELECT
       s.suppliers_id,
       s.supplier_name,
       COALESCE((
         SELECT COUNT(*)::int FROM products p
         WHERE p.supplier_id = s.suppliers_id AND COALESCE(p.status, 'Active') = 'Active'
       ), 0) AS active_products,
       COALESCE((
         SELECT SUM(COALESCE(bi.available_stock, bi.quantity, 0))::int
         FROM products p
         LEFT JOIN branch_inventory bi ON bi.product_id = p.id
         WHERE p.supplier_id = s.suppliers_id
       ), 0) AS linked_stock,
       GREATEST(
         s.updated_at,
         s.created_at,
         (SELECT MAX(rh.created_at) FROM restock_headers rh WHERE rh.supplier_id = s.suppliers_id)
       ) AS last_activity_at
     FROM suppliers s
     WHERE COALESCE(s.status, 'Active') = 'Active'
       AND COALESCE((
         SELECT SUM(COALESCE(bi.available_stock, bi.quantity, 0))
         FROM products p
         LEFT JOIN branch_inventory bi ON bi.product_id = p.id
         WHERE p.supplier_id = s.suppliers_id
       ), 0) <= 0
       AND GREATEST(
         s.updated_at,
         s.created_at,
         (SELECT MAX(rh.created_at) FROM restock_headers rh WHERE rh.supplier_id = s.suppliers_id)
       ) < NOW() - ($1::int * INTERVAL '1 day')
     ORDER BY last_activity_at ASC NULLS FIRST
     LIMIT 100`,
    [days]
  );

  const categories = await db.query(
    `SELECT
       pc.category_id,
       pc.category_name,
       COALESCE((
         SELECT COUNT(*)::int FROM products p
         WHERE p.category_id = pc.category_id AND COALESCE(p.status, 'Active') = 'Active'
       ), 0) AS active_products,
       COALESCE((
         SELECT SUM(COALESCE(bi.available_stock, bi.quantity, 0))::int
         FROM products p
         LEFT JOIN branch_inventory bi ON bi.product_id = p.id
         WHERE p.category_id = pc.category_id
       ), 0) AS linked_stock,
       GREATEST(
         pc.updated_at,
         pc.created_at,
         (SELECT MAX(p.updated_at) FROM products p WHERE p.category_id = pc.category_id)
       ) AS last_activity_at
     FROM product_categories pc
     WHERE COALESCE(pc.status, 'Active') = 'Active'
       AND COALESCE((
         SELECT SUM(COALESCE(bi.available_stock, bi.quantity, 0))
         FROM products p
         LEFT JOIN branch_inventory bi ON bi.product_id = p.id
         WHERE p.category_id = pc.category_id
       ), 0) <= 0
       AND GREATEST(
         pc.updated_at,
         pc.created_at,
         (SELECT MAX(p.updated_at) FROM products p WHERE p.category_id = pc.category_id)
       ) < NOW() - ($1::int * INTERVAL '1 day')
     ORDER BY last_activity_at ASC NULLS FIRST
     LIMIT 100`,
    [days]
  );

  return {
    products: products.rows,
    suppliers: suppliers.rows,
    categories: categories.rows,
  };
}

export async function runCatalogInactivitySweep(pool, { force = false } = {}) {
  const policies = await loadCatalogPolicies(pool);
  const { mode, inactivityDays, notifyOperatingManagers: shouldNotify } = policies.inactivity;
  if (mode === 'off' || !Number.isInteger(inactivityDays)) return { skipped: 'off' };

  const today = new Date().toISOString().slice(0, 10);
  if (!force && !(await claimDailyRun(pool, `catalog-inactivity-sweep:${today}`))) {
    return { skipped: 'already_ran' };
  }

  const candidates = await findCatalogInactivityCandidates(pool, policies);
  const productIds = candidates.products.map((row) => row.product_id);
  const supplierIds = candidates.suppliers.map((row) => row.suppliers_id);
  const categoryIds = candidates.categories.map((row) => row.category_id);

  await pool.query(`UPDATE products SET catalog_review_needed = FALSE WHERE COALESCE(catalog_review_needed, FALSE) = TRUE`);
  await pool.query(`UPDATE suppliers SET catalog_review_needed = FALSE WHERE COALESCE(catalog_review_needed, FALSE) = TRUE`);
  await pool.query(`UPDATE product_categories SET catalog_review_needed = FALSE WHERE COALESCE(catalog_review_needed, FALSE) = TRUE`);

  if (productIds.length) {
    await pool.query(
      `UPDATE products SET catalog_review_needed = TRUE WHERE id = ANY($1::int[])`,
      [productIds]
    );
  }
  if (supplierIds.length) {
    await pool.query(
      `UPDATE suppliers SET catalog_review_needed = TRUE WHERE suppliers_id = ANY($1::int[])`,
      [supplierIds]
    );
  }
  if (categoryIds.length) {
    await pool.query(
      `UPDATE product_categories SET catalog_review_needed = TRUE WHERE category_id = ANY($1::int[])`,
      [categoryIds]
    );
  }

  const flagged = productIds.length + supplierIds.length + categoryIds.length;
  if (shouldNotify && flagged > 0) {
    const oms = await pool.query(
      `SELECT u.id FROM users u
       JOIN roles r ON r.role_id = u.role_id
       WHERE u.status = 'Active' AND r.slug IN ('operating_manager', 'super_admin')`
    );
    const message = [
      `${productIds.length} product(s)`,
      `${supplierIds.length} supplier(s)`,
      `${categoryIds.length} categor${categoryIds.length === 1 ? 'y' : 'ies'}`,
    ].join(', ');
    await Promise.all(oms.rows.map((row) => insertUserNotification(pool, {
      userId: row.id,
      title: 'Catalog inactivity review needed',
      message: `Flagged for review (0 stock, ${inactivityDays}+ days idle): ${message}. Historical records were not deleted.`,
      category: 'Inventory',
      relatedEntity: 'catalog_policy',
      relatedId: null,
    })));
  }

  return {
    flagged,
    products: productIds.length,
    suppliers: supplierIds.length,
    categories: categoryIds.length,
  };
}

export function startCatalogInactivitySweep(pool) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await runCatalogInactivitySweep(pool);
    } catch (err) {
      console.error('[CatalogInactivity] sweep failed:', err.message);
    } finally {
      running = false;
    }
  };
  const first = setTimeout(run, 4 * 60 * 1000);
  const timer = setInterval(run, 6 * 60 * 60 * 1000);
  if (typeof first.unref === 'function') first.unref();
  if (typeof timer.unref === 'function') timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
