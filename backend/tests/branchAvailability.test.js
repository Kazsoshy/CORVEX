/**
 * FR-25 Option B: Warehouse read-only cross-branch availability + write branch lock.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { requireBranchScope } from '../middleware/auth.js';
import { OPEN_TRANSFER_STATUSES, openTransferFlowJoinSql } from '../lib/inventoryDocuments.js';

const { default: inventoryRouter } = await import('../routes/inventory.js');

const USERS = {
  warehouse: { id: 21, roleSlug: 'inventory_staff', branchId: 1 },
  warehouseB: { id: 22, roleSlug: 'inventory_staff', branchId: 2 },
  bm: { id: 31, roleSlug: 'branch_manager', branchId: 1 },
  om: { id: 41, roleSlug: 'operating_manager', branchId: null },
  collector: { id: 51, roleSlug: 'collector', branchId: 1 },
};

const AVAIL_ROWS = [
  {
    branch_id: 1,
    branch_name: 'Davao',
    product_id: 10,
    product_name: 'Widget A',
    sku: 'W-A',
    available_stock: 40,
    stock_status: 'Sufficient',
  },
  {
    branch_id: 2,
    branch_name: 'Gensan',
    product_id: 10,
    product_name: 'Widget A',
    sku: 'W-A',
    available_stock: 3,
    stock_status: 'Low Stock',
    pending_inbound: 12,
    next_delivery_date: '2026-12-28',
  },
  {
    branch_id: 2,
    branch_name: 'Gensan',
    product_id: 11,
    product_name: 'Widget B',
    sku: 'W-B',
    available_stock: 0,
    stock_status: 'Out of Stock',
  },
];

const BRANCH_INV_ROWS = [
  {
    branch_inventory_id: 1,
    branch_id: 1,
    branch_name: 'Davao',
    product_id: 10,
    product_name: 'Widget A',
    sku: 'W-A',
    category_name: 'General',
    supplier_id: null,
    supplier_name: null,
    available_stock: 40,
    pending_outbound: 0,
    available_to_transfer: 40,
    reorder_level: 5,
    stock_status: 'Sufficient',
    created_at: null,
    updated_at: null,
  },
];

function makePool({ availabilityRows = AVAIL_ROWS, branchInventoryRows = BRANCH_INV_ROWS, log = [] } = {}) {
  const run = async (sql, params = []) => {
    const text = String(sql);
    log.push({ sql: text, params });

    // Availability query: lean SELECT + ORDER BY product then branch.
    if (/FROM branch_inventory bi/i.test(text) && /ORDER BY p\.name, b\.name/i.test(text)) {
      let rows = [...availabilityRows];
      if (/bi\.branch_id = \$/i.test(text)) {
        const branchParam = params.find((p) => Number.isFinite(Number(p)) && typeof p !== 'string');
        if (branchParam != null) {
          rows = rows.filter((r) => Number(r.branch_id) === Number(branchParam));
        }
      }
      const searchParam = params.find((p) => typeof p === 'string' && p.includes('%'));
      if (searchParam) {
        const term = searchParam.replace(/%/g, '').toLowerCase();
        rows = rows.filter((r) => (
          r.product_name.toLowerCase().includes(term) || r.sku.toLowerCase().includes(term)
        ));
      }
      const statusParam = params.find((p) => (
        typeof p === 'string' && ['Sufficient', 'Low Stock', 'Critical Stock', 'Out of Stock'].includes(p)
      ));
      if (statusParam) {
        rows = rows.filter((r) => r.stock_status === statusParam);
      }
      return { rows, rowCount: rows.length };
    }

    if (/FROM branch_inventory bi[\s\S]*available_to_transfer|pending_outbound/i.test(text)
      || (/FROM branch_inventory bi/.test(text) && /ORDER BY b\.name, p\.name/.test(text))) {
      const branchId = params[0];
      const rows = branchId != null
        ? branchInventoryRows.filter((r) => Number(r.branch_id) === Number(branchId))
        : branchInventoryRows;
      return { rows, rowCount: rows.length };
    }

    if (/FROM suppliers/.test(text)) {
      return { rows: [{ suppliers_id: 9 }], rowCount: 1 };
    }
    if (/FROM products WHERE id/.test(text)) {
      return { rows: [{ id: 10, supplier_id: 9, name: 'Widget A' }], rowCount: 1 };
    }
    if (/nextRestockRef|SELECT.*restock_ref|RST-/i.test(text) || /FROM restock_headers/.test(text)) {
      return { rows: [], rowCount: 0 };
    }
    if (/INSERT INTO restock_headers/.test(text)) {
      return { rows: [{ restock_id: 100, restock_ref: 'RST-1', delivery_ref: 'DEL-1', status: 'Draft' }], rowCount: 1 };
    }
    if (/INSERT INTO restock_lines/.test(text)) {
      return { rows: [], rowCount: 1 };
    }
    if (/INSERT INTO stock_count_headers/.test(text)) {
      return {
        rows: [{
          count_id: 200,
          count_ref: 'CNT-1',
          branch_id: params[1],
          counted_by: params[2],
          notes: params[3],
          status: params[4],
        }],
        rowCount: 1,
      };
    }
    if (/INSERT INTO stock_count_lines/.test(text)) {
      return { rows: [], rowCount: 1 };
    }
    if (/FROM branch_inventory[\s\S]*FOR UPDATE/.test(text) || /SELECT available_stock, reorder_level/.test(text)) {
      return { rows: [{ available_stock: 40, reorder_level: 5 }], rowCount: 1 };
    }
    if (/BEGIN|COMMIT|ROLLBACK|pg_advisory|SELECT COALESCE\(NULLIF\(TRIM\(full_name\)/.test(text)) {
      return { rows: [{ display_name: 'Warehouse' }], rowCount: 1 };
    }
    if (/warehouse_audit|INSERT INTO audit|stock_movements|notify/i.test(text)) {
      return { rows: [], rowCount: 0 };
    }
    if (/SELECT.*nextval|COUNT\(\*\)/.test(text)) {
      return { rows: [{ count: 1 }], rowCount: 1 };
    }

    return { rows: [], rowCount: 0 };
  };

  return {
    log,
    query: run,
    connect: async () => {
      log.push({ sql: 'CONNECT', params: [] });
      return {
        query: run,
        release() {},
      };
    },
  };
}

async function withServer(pool, fn, { applyBranchScope = true } = {}) {
  const app = express();
  app.use(express.json());
  app.locals.pool = pool;
  app.use((req, _res, next) => {
    const key = req.get('x-user');
    if (key) req.currentUser = USERS[key];
    next();
  });
  if (applyBranchScope) {
    app.use('/api/inventory', requireBranchScope, inventoryRouter);
  } else {
    app.use('/api/inventory', inventoryRouter);
  }
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(async (path, { user, method = 'GET', body } = {}) => {
      const headers = { 'content-type': 'application/json' };
      if (user) headers['x-user'] = user;
      const res = await fetch(`${base}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, json: await res.json().catch(() => ({})) };
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('warehouse can read availability for other branches', async () => {
  const pool = makePool();
  await withServer(pool, async (call) => {
    const res = await call('/api/inventory/branch-availability', { user: 'warehouse' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.success, true);
    assert.equal(res.json.read_only, true);
    assert.ok(res.json.data.some((r) => Number(r.branch_id) === 2), 'includes foreign branch rows');
    assert.ok(res.json.data.some((r) => Number(r.branch_id) === 1), 'includes own branch rows');
    assert.equal(res.json.data.find((r) => Number(r.branch_id) === 2).stock_status, 'Low Stock');
  });
});

test('branch availability response excludes payment, credit, and price fields', async () => {
  const pool = makePool();
  await withServer(pool, async (call) => {
    const res = await call('/api/inventory/branch-availability', { user: 'warehouse' });
    assert.equal(res.status, 200);
    assert.ok(res.json.data.length > 0, 'expected availability rows for field checks');
    const banned = [
      'price', 'unit_price', 'cost', 'credit', 'balance', 'payment',
      'outstanding', 'amount', 'selling_price', 'unit_cost',
    ];
    for (const row of res.json.data) {
      const keys = Object.keys(row).map((k) => k.toLowerCase());
      for (const term of banned) {
        assert.equal(keys.some((k) => k.includes(term)), false, `unexpected field matching ${term}`);
      }
      assert.deepEqual(
        Object.keys(row).sort(),
        [
          'available_stock', 'available_to_transfer', 'branch_id', 'branch_name', 'in_transit', 'is_own_branch',
          'next_delivery_date', 'pending_inbound', 'pending_outbound', 'product_id', 'product_name',
          'sku', 'stock_status',
        ].sort()
      );
    }
  });
});

test('branch availability exposes incoming quantity and next delivery date', async () => {
  const pool = makePool();
  await withServer(pool, async (call) => {
    const res = await call('/api/inventory/branch-availability', { user: 'warehouse' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const incoming = res.json.data.find((r) => Number(r.branch_id) === 2 && Number(r.product_id) === 10);
    assert.equal(incoming.pending_inbound, 12);
    assert.equal(incoming.next_delivery_date, '2026-12-28');
    const none = res.json.data.find((r) => Number(r.branch_id) === 1);
    assert.equal(none.pending_inbound, 0, 'rows without open transfers default to zero');
    assert.equal(none.next_delivery_date, null);
  });
});

test('openTransferFlowJoinSql counts open inbound transfers and skips cancelled dates', () => {
  const sql = openTransferFlowJoinSql({ branchColumn: 'x.branch_id', productColumn: 'x.product_id', alias: 'f' });
  for (const status of OPEN_TRANSFER_STATUSES) {
    assert.ok(sql.includes(`'${status}'`), `includes ${status}`);
  }
  assert.equal(sql.includes("'Received'"), false, 'received transfers are no longer incoming');
  assert.equal(sql.includes("'Rejected'"), false);
  assert.match(sql, /t\.destination_branch_id = x\.branch_id/);
  assert.match(sql, /COALESCE\(t\.delivery_status, ''\) <> 'Cancelled'/);
  assert.match(sql, /\) f ON TRUE/);
});

test('warehouse cannot restock another branch (rejected server-side)', async () => {
  const pool = makePool();
  await withServer(pool, async (call) => {
    const res = await call('/api/inventory/restocks', {
      user: 'warehouse',
      method: 'POST',
      body: {
        branch_id: 2,
        supplier_id: 9,
        received_date: '2026-03-01',
        lines: [{ product_id: 10, quantity: 5 }],
      },
    });
    assert.equal(res.status, 403);
    assert.equal(res.json.success, false);
  });
  assert.equal(
    pool.log.some((q) => /INSERT INTO restock_headers/.test(q.sql)),
    false,
    'foreign-branch restock must not insert'
  );
});

test('warehouse cannot stock-count / adjust another branch (rejected server-side)', async () => {
  const pool = makePool();
  await withServer(pool, async (call) => {
    const res = await call('/api/inventory/stock-counts', {
      user: 'warehouse',
      method: 'POST',
      body: {
        branch_id: 2,
        notes: 'count',
        lines: [{ product_id: 10, physical_quantity: 41 }],
      },
    });
    assert.equal(res.status, 403);
    assert.equal(res.json.success, false);
  });
  assert.equal(
    pool.log.some((q) => /INSERT INTO stock_count_headers/.test(q.sql)),
    false,
    'foreign-branch stock count must not insert'
  );
});

test('warehouse can restock and stock-count on own branch', async () => {
  const pool = makePool();
  await withServer(pool, async (call) => {
    const restock = await call('/api/inventory/restocks', {
      user: 'warehouse',
      method: 'POST',
      body: {
        branch_id: 1,
        supplier_id: 9,
        received_date: '2026-03-01',
        lines: [{ product_id: 10, quantity: 5 }],
      },
    });
    assert.notEqual(restock.status, 403, `own-branch restock: ${JSON.stringify(restock.json)}`);
    assert.ok([200, 201].includes(restock.status), `own-branch restock status ${restock.status}: ${JSON.stringify(restock.json)}`);

    const count = await call('/api/inventory/stock-counts', {
      user: 'warehouse',
      method: 'POST',
      body: {
        branch_id: 1,
        notes: 'matched',
        lines: [{ product_id: 10, physical_quantity: 40 }],
      },
    });
    assert.notEqual(count.status, 403, `own-branch count: ${JSON.stringify(count.json)}`);
    assert.ok([200, 201].includes(count.status), `own-branch count status ${count.status}: ${JSON.stringify(count.json)}`);
  });
});

test('BM and OM branch-inventory behavior is unchanged', async () => {
  const pool = makePool();
  await withServer(pool, async (call) => {
    const bm = await call('/api/inventory/branch-inventory', { user: 'bm' });
    assert.equal(bm.status, 200, JSON.stringify(bm.json));
    assert.ok(bm.json.data.every((r) => Number(r.branch_id) === 1), 'BM stays on assigned branch');

    const om = await call('/api/inventory/branch-inventory', { user: 'om' });
    assert.equal(om.status, 200, JSON.stringify(om.json));
  });
});

test('BM can read cross-branch availability (read-only)', async () => {
  const pool = makePool();
  await withServer(pool, async (call) => {
    const res = await call('/api/inventory/branch-availability', { user: 'bm' });
    assert.equal(res.status, 200);
    assert.equal(res.json.success, true);
  });
});

test('OM cannot use the warehouse-only availability endpoint', async () => {
  const pool = makePool();
  await withServer(pool, async (call) => {
    const res = await call('/api/inventory/branch-availability', { user: 'om' });
    assert.equal(res.status, 403);
  });
});

test('unauthenticated and unauthorized roles cannot access branch availability', async () => {
  const pool = makePool();
  await withServer(pool, async (call) => {
    const anon = await call('/api/inventory/branch-availability');
    assert.ok([401, 403].includes(anon.status), `anon status ${anon.status}`);

    const collector = await call('/api/inventory/branch-availability', { user: 'collector' });
    assert.equal(collector.status, 403);
  });
});

test('warehouse may filter availability with for_branch_id without requireBranchScope blocking', async () => {
  const pool = makePool();
  await withServer(pool, async (call) => {
    const blocked = await call('/api/inventory/branch-availability?branch_id=2', { user: 'warehouse' });
    assert.equal(blocked.status, 403, 'legacy branch_id query remains scoped');

    const allowed = await call('/api/inventory/branch-availability?for_branch_id=2', { user: 'warehouse' });
    assert.equal(allowed.status, 200, JSON.stringify(allowed.json));
    assert.ok(allowed.json.data.length > 0, 'filtered availability should return rows');
    assert.ok(allowed.json.data.every((r) => Number(r.branch_id) === 2));
  });
});
