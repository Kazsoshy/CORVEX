/**
 * OM "All branches" Inventory: one row per branch + Unassigned, and the server-paged product movement list.
 * Fixtures live in one rolled-back transaction; skipped when the database is unreachable.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { connectOrNull, fixtureKit, startReportsServer } from './helpers/reportsHarness.js';
import { INVENTORY_PAGE_SIZE, loadInventoryByBranch } from '../lib/reportByBranch.js';
import { loadInventoryReport } from '../lib/branchReports.js';
import { resolveReportsRange } from '../lib/reportsDateRange.js';

const OM = { id: 2, roleSlug: 'operating_manager', branchId: null };
const BM = (branchId) => ({ id: 3, roleSlug: 'branch_manager', branchId });
const round2 = (n) => Math.round(n * 100) / 100;

describe('loadInventoryByBranch Unassigned row (fake pool)', () => {
  it('stock or sales with no known branch land on one Unassigned row', async () => {
    const pool = {
      query: async (sql) => {
        if (/FROM branches/.test(sql)) return { rows: [{ id: 1, name: 'Alpha', status: 'Active' }, { id: 2, name: 'Beta', status: 'Active' }] };
        if (/FROM branch_inventory/.test(sql)) {
          return {
            rows: [
              { branch_id: 1, products: 2, stock_value: 1000, units_on_hand: 10, low_stock: 1, out_of_stock: 0 },
              { branch_id: 99, products: 1, stock_value: 50, units_on_hand: 1, low_stock: 0, out_of_stock: 0 }, // unknown branch
            ],
          };
        }
        if (/FROM sales_invoice_items/.test(sql)) return { rows: [{ branch_id: 1, units_sold: 5 }, { branch_id: null, units_sold: 2 }] };
        return { rows: [] };
      },
    };
    const resolved = { start: '2020-03-01', end: '2020-03-31' };
    const out = await loadInventoryByBranch(pool, { resolved });
    const by = Object.fromEntries(out.rows.map((r) => [r.branchName, r]));
    assert.equal(by.Alpha.sellThroughPct, 33.3); // 5 / (5 + 10)
    assert.equal(by.Beta.hasData, false);
    assert.equal(by.Beta.sellThroughPct, null);
    assert.equal(by.Unassigned.stockValue, 50);
    assert.equal(by.Unassigned.unitsSold, 2);
    assert.equal(out.totals.stockValue, 1050);
    assert.equal(out.totals.unitsSold, 7);
    assert.equal(out.totals.unitsOnHand, 11);
  });
});

const conn = await connectOrNull();

describe('All branches Inventory over real routes', { skip: conn ? false : 'database unavailable' }, () => {
  let harness;
  const ids = {};
  const RANGE = 'from=2020-03-01&to=2020-03-31&preset=custom';

  before(async () => {
    await conn.client.query('BEGIN');
    harness = await startReportsServer(conn.client);
    const kit = fixtureKit(conn.client, `iv${Date.now()}`);
    const pm = await kit.paymentMethod();
    ids.a = await kit.branch('A');
    ids.b = await kit.branch('B'); // active, no stock, no sales
    ids.c = await kit.branch('C', 'Inactive'); // deactivated, still holds stock
    ids.d = await kit.branch('D'); // many products, for paging
    ids.e = await kit.branch('E'); // sells a product it holds no stock line for
    ids.p1 = await kit.product('P1', 100);
    ids.p2 = await kit.product('P2', 50);

    await kit.stock(ids.a, ids.p1, 10, 20); // Low Stock, value 1000
    await kit.stock(ids.a, ids.p2, 0, 5); // Out of Stock
    await kit.stock(ids.c, ids.p1, 5, 2); // Sufficient, value 500
    await kit.stock(ids.e, ids.p1, 5, 2);

    const sale = async (branchId, label, lines, status = 'Confirmed') => {
      const customerId = await kit.customer(branchId, label);
      const invoiceId = await kit.invoice({ branchId, customerId, total: 1, payType: 'full', status, date: '2020-03-10', pm });
      for (const [productId, qty, price] of lines) await kit.item(invoiceId, productId, qty, price);
    };
    await sale(ids.a, 'a1', [[ids.p1, 3, 100], [ids.p2, 2, 50]]);
    await sale(ids.a, 'a-pending', [[ids.p1, 100, 100]], 'Pending Review'); // not Confirmed
    await sale(ids.e, 'e1', [[ids.p1, 2, 100], [ids.p2, 1, 50]]); // P2 sold at E with no stock line there

    for (let i = 1; i <= 22; i += 1) {
      const pid = await kit.product(`bulk${i}`, 10);
      await kit.stock(ids.d, pid, 100, 10);
    }
  });

  after(async () => {
    if (harness) await harness.close();
    await conn.client.query('ROLLBACK').catch(() => {});
    conn.client.release();
    await conn.pool.end();
  });

  const rowFor = (body, id) => body.data.byBranch.rows.find((r) => r.branchId === id);

  it('branch rows plus Unassigned equal the org totals', async () => {
    const { status, body } = await harness.call(OM, `inventory?${RANGE}`);
    assert.equal(status, 200);
    const { byBranch } = body.data;
    assert.equal(byBranch.totals.stockValue, body.data.stockValue);
    assert.equal(byBranch.totals.unitsSold, body.data.unitsSold);
    assert.equal(byBranch.totals.unitsOnHand, body.data.unitsOnHand);
    assert.equal(byBranch.totals.outOfStock, body.data.outOfStock);
    assert.equal(byBranch.totals.lowStock, body.data.summary.low + body.data.summary.critical);
    assert.equal(byBranch.totals.products, body.data.totalProducts);
    assert.equal(round2(byBranch.rows.reduce((s, r) => s + r.stockValue, 0)), body.data.stockValue);
    assert.equal(byBranch.totals.sellThroughPct, body.data.sellThroughPct);
  });

  it('branch A: stock at selling price, Confirmed units sold only, sell-through, low and out of stock', async () => {
    const { body } = await harness.call(OM, `inventory?${RANGE}`);
    const a = rowFor(body, ids.a);
    assert.equal(a.stockValue, 1000);
    assert.equal(a.unitsOnHand, 10);
    assert.equal(a.products, 2);
    assert.equal(a.lowStock, 1);
    assert.equal(a.outOfStock, 1);
    assert.equal(a.unitsSold, 5); // the Pending Review sale of 100 is not counted
    assert.equal(a.sellThroughPct, 33.3); // 5 / (5 + 10)
  });

  it('a branch with no stock and no sales shows no data, never 0%', async () => {
    const { body } = await harness.call(OM, `inventory?${RANGE}`);
    const b = rowFor(body, ids.b);
    assert.ok(b);
    assert.equal(b.hasData, false);
    assert.equal(b.sellThroughPct, null);
  });

  it('a deactivated branch that still holds stock appears, marked inactive', async () => {
    const { body } = await harness.call(OM, `inventory?${RANGE}`);
    const c = rowFor(body, ids.c);
    assert.equal(c.status, 'Inactive');
    assert.equal(c.stockValue, 500);
    assert.equal(c.unitsSold, 0);
  });

  it('each branch row equals what that branch manager sees', async () => {
    const pool = { query: (...a) => conn.client.query(...a) };
    for (const [qs, resolved] of [
      [RANGE, resolveReportsRange({ from: '2020-03-01', to: '2020-03-31', preset: 'custom' })],
      ['preset=this_month', resolveReportsRange({ preset: 'this_month' })],
    ]) {
      const { body } = await harness.call(OM, `inventory?${qs}`);
      for (const row of body.data.byBranch.rows.filter((r) => !r.isUnassigned)) {
        const bm = await loadInventoryReport(pool, { resolved, branchScoped: true, bid: row.branchId });
        assert.equal(row.stockValue, bm.stockValue, `${row.branchName} stock value`);
        assert.equal(row.unitsSold, bm.unitsSold, `${row.branchName} units sold`);
        assert.equal(row.unitsOnHand, bm.unitsOnHand, `${row.branchName} on hand`);
        assert.equal(row.outOfStock, bm.outOfStock, `${row.branchName} out of stock`);
        assert.equal(row.sellThroughPct, bm.sellThroughPct, `${row.branchName} sell-through`);
        assert.equal(row.lowStock, bm.summary.low + bm.summary.critical, `${row.branchName} low`);
      }
    }
  });

  it('units sold follow the date range; stock does not', async () => {
    const quiet = await harness.call(OM, 'inventory?from=2019-01-01&to=2019-01-31&preset=custom');
    const a = rowFor(quiet.body, ids.a);
    assert.equal(a.unitsSold, 0);
    assert.equal(a.stockValue, 1000);
    const seen = new Set();
    const spy = await startReportsServer(conn.client, {
      onQuery: (_sql, params) => {
        for (const p of params || []) if (typeof p === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p)) seen.add(p);
      },
    });
    try {
      await spy.call(OM, `inventory?${RANGE}`);
      assert.deepEqual([...seen].filter((d) => d !== '2020-03-01' && d !== '2020-03-31'), []);
    } finally {
      await spy.close();
    }
  });

  it('the table exists only for All branches', async () => {
    const one = await harness.call(OM, `inventory?${RANGE}&branch_id=${ids.a}`);
    assert.equal(one.body.data.byBranch, undefined);
    const bm = await harness.call(BM(ids.a), `inventory?${RANGE}&branch_id=${ids.b}`);
    assert.equal(bm.body.data.byBranch, undefined);
    assert.equal(bm.body.data.stockValue, 1000); // pinned to A
  });

  describe('product movement list', () => {
    it('one row per product and branch; units sold are never credited to another branch', async () => {
      const { status, body } = await harness.call(OM, `inventory/movement?${RANGE}&movement_branch_id=${ids.a}`);
      assert.equal(status, 200);
      const p1 = body.data.items.find((i) => i.productId === String(ids.p1));
      assert.equal(p1.branchName.endsWith(' A'), true);
      assert.equal(p1.unitsSold, 3);
      assert.equal(p1.available_stock, 10);
      assert.equal(p1.status, 'Low Stock');
      const c = await harness.call(OM, `inventory/movement?${RANGE}&branch_id=${ids.e}`);
      const cp1 = c.body.data.items.find((i) => i.productId === String(ids.p1));
      assert.equal(cp1.unitsSold, 2);
      assert.equal(cp1.available_stock, 5);
      // P2 was sold at E but has no stock line there: Out of Stock, 0 on hand (as on the Branch Manager page)
      const cp2 = c.body.data.items.find((i) => i.productId === String(ids.p2));
      assert.equal(cp2.unitsSold, 1);
      assert.equal(cp2.available_stock, 0);
      assert.equal(cp2.status, 'Out of Stock');
    });

    it('All branches mixes branches, with a Branch on every row, and the filter narrows it', async () => {
      const all = await harness.call(OM, `inventory/movement?${RANGE}`);
      const branchesSeen = new Set(all.body.data.items.map((i) => i.branchName));
      assert.ok(branchesSeen.size >= 1);
      assert.ok(all.body.data.items.every((i) => i.branchName));
      assert.equal(all.body.data.filterBranchId, null);
      const only = await harness.call(OM, `inventory/movement?${RANGE}&movement_branch_id=${ids.d}`);
      assert.ok(only.body.data.items.every((i) => i.branchId === String(ids.d)));
      assert.equal(only.body.data.filterBranchId, ids.d);
    });

    it('server-side pagination: fixed page size, no overlap, clamped, invalid is 400', async () => {
      assert.equal(INVENTORY_PAGE_SIZE, 20);
      const base = `inventory/movement?${RANGE}&movement_branch_id=${ids.d}`;
      const p1 = await harness.call(OM, `${base}&page=1`);
      assert.equal(p1.body.data.items.length, 20);
      assert.deepEqual(p1.body.data.pagination, { page: 1, pageSize: 20, total: 22, totalPages: 2 });
      const p2 = await harness.call(OM, `${base}&page=2`);
      assert.equal(p2.body.data.items.length, 2);
      const keys = new Set([...p1.body.data.items, ...p2.body.data.items].map((i) => i.productId));
      assert.equal(keys.size, 22);
      const far = await harness.call(OM, `${base}&page=99`);
      assert.equal(far.body.data.pagination.page, 2);
      for (const bad of ['0', '-1', 'abc', '1.5']) {
        const r = await harness.call(OM, `${base}&page=${bad}`);
        assert.equal(r.status, 400, `page=${bad}`);
      }
    });

    it('an invalid or inactive filter branch is 400', async () => {
      for (const bad of ['abc', '0', '999999999', String(ids.c)]) {
        const r = await harness.call(OM, `inventory/movement?${RANGE}&movement_branch_id=${bad}`);
        assert.equal(r.status, 400, `movement_branch_id=${bad}`);
      }
    });

    it('a Branch Manager is pinned to their own branch; the filter and branch_id are ignored', async () => {
      const bm = await harness.call(BM(ids.a), `inventory/movement?${RANGE}&branch_id=${ids.b}&movement_branch_id=${ids.d}`);
      assert.equal(bm.status, 200);
      assert.ok(bm.body.data.items.every((i) => i.branchId === String(ids.a)));
      assert.equal(bm.body.data.scope.mode, 'branch');
      assert.equal(bm.body.data.filterBranchId, null);
    });
  });
});
