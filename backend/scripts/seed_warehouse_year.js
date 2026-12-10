/**
 * One year of warehouse history for the products already in the database.
 * Run on the server that owns the target database:
 *   node backend/scripts/seed_warehouse_year.js
 *
 * Each branch's restocks, counts, and shipments are recorded by that
 * branch's warehouse staff (inventory_staff). Sale deductions are recorded
 * by that branch's sales staff. Stock on hand is the running result of
 * those movements, so it is not an invented leftover.
 *
 * Refs are prefixed WHY-. A second run stops unless WAREHOUSE_YEAR_REPLACE=1.
 */
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const START = new Date('2025-12-10T09:00:00Z');
const END = new Date('2026-12-09T09:00:00Z');
const REPLACE = process.env.WAREHOUSE_YEAR_REPLACE === '1';

function hash(n) {
  let x = (Number(n) ^ 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
}

function ymd(date) {
  return date.toISOString().slice(0, 10);
}

function addDays(date, days) {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function pickStaff(people, when, salt) {
  const eligible = people.filter((p) => !p.created_at || new Date(p.created_at) <= when);
  const pool = eligible.length ? eligible : people;
  return pool[hash(salt) % pool.length];
}

async function insertMovements(client, rows) {
  const size = 80;
  for (let i = 0; i < rows.length; i += size) {
    const chunk = rows.slice(i, i + size);
    const params = [];
    const values = chunk.map((row, index) => {
      const base = index * 8;
      params.push(row.by, row.productId, row.branchId, row.qty, row.type, row.ref, row.date, row.at);
      return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7}::date,$${base + 8}::timestamp)`;
    });
    await client.query(
      `INSERT INTO stock_movements (
         performed_by, product_id, branch_id, quantity, type, movement_ref, movement_date, created_at
       ) VALUES ${values.join(',')}`,
      params,
    );
  }
}

async function main() {
  const pool = new pg.Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: Number(process.env.DB_PORT || 5432),
  });
  const client = await pool.connect();
  try {
    const existing = await client.query(
      `SELECT COUNT(*)::int AS n FROM restock_headers WHERE restock_ref LIKE 'WHY-%'`,
    );
    if (existing.rows[0].n > 0 && !REPLACE) {
      throw new Error(`Warehouse year already seeded (${existing.rows[0].n} WHY- restocks). Set WAREHOUSE_YEAR_REPLACE=1 to rebuild it.`);
    }

    const branches = (await client.query(
      `SELECT id, name FROM branches WHERE status = 'Active' ORDER BY id`,
    )).rows;
    const products = (await client.query(
      `SELECT id, sku, supplier_id, COALESCE(reorder_point, 5)::int AS reorder_point
       FROM products
       WHERE COALESCE(status, 'Active') = 'Active' AND supplier_id IS NOT NULL
       ORDER BY id`,
    )).rows;
    const staff = (await client.query(
      `SELECT u.id, u.branch_id, u.created_at, r.slug
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
       WHERE u.status = 'Active'
         AND r.slug IN ('inventory_staff', 'sales_staff', 'branch_manager')
       ORDER BY u.id`,
    )).rows;

    if (!branches.length) throw new Error('No active branches.');
    if (!products.length) throw new Error('No active products.');

    const byBranch = new Map();
    for (const branch of branches) {
      const mine = (slug) => staff.filter((row) => row.slug === slug && Number(row.branch_id) === Number(branch.id));
      const warehouse = mine('inventory_staff');
      const sales = mine('sales_staff');
      const managers = mine('branch_manager');
      if (!warehouse.length) throw new Error(`${branch.name} has no active warehouse staff.`);
      if (!sales.length) throw new Error(`${branch.name} has no active sales staff.`);
      if (!managers.length) throw new Error(`${branch.name} has no active branch manager.`);
      byBranch.set(branch.id, { branch, warehouse, sales, managers });
    }

    await client.query('BEGIN');
    if (REPLACE) {
      await client.query(`DELETE FROM stock_movements WHERE movement_ref LIKE 'WHY-%'`);
      await client.query(`DELETE FROM inventory_transfers WHERE transfer_ref LIKE 'WHY-%'`);
      await client.query(`DELETE FROM restock_headers WHERE restock_ref LIKE 'WHY-%'`);
      await client.query(`DELETE FROM stock_count_headers WHERE count_ref LIKE 'WHY-%'`);
    }

    const stock = new Map();
    const keyOf = (branchId, productId) => `${branchId}:${productId}`;
    const getQty = (branchId, productId) => stock.get(keyOf(branchId, productId)) || 0;
    const addQty = (branchId, productId, delta) => {
      const next = getQty(branchId, productId) + delta;
      if (next < 0) throw new Error(`Stock would go negative for branch ${branchId} product ${productId}`);
      stock.set(keyOf(branchId, productId), next);
      return next;
    };

    const movements = [];
    let restockCount = 0;
    let transferCount = 0;
    let countCount = 0;
    let saleCount = 0;
    let damageCount = 0;
    let seq = 1;

    async function postRestock(branchId, supplierId, when, lines, note) {
      const pack = byBranch.get(branchId);
      const clerk = pickStaff(pack.warehouse, when, seq + branchId);
      const manager = pack.managers[0];
      const ref = `WHY-RST-${String(seq).padStart(4, '0')}`;
      const delivery = `WHY-DLV-${String(seq).padStart(4, '0')}`;
      seq += 1;
      const header = await client.query(
        `INSERT INTO restock_headers (
           restock_ref, branch_id, supplier_id, delivery_ref, received_date,
           recorded_by, notes, status, submitted_by, submitted_at,
           approved_by, approved_at, posted_by, posted_at, created_at, updated_at
         ) VALUES (
           $1,$2,$3,$4,$5::date,$6,$7,'Posted',$6,$8::timestamp,$9,$8::timestamp,$6,$8::timestamp,$8::timestamp,$8::timestamp
         ) RETURNING restock_id`,
        [ref, branchId, supplierId, delivery, ymd(when), clerk.id, note, when.toISOString(), manager.id],
      );
      const restockId = header.rows[0].restock_id;
      for (const line of lines) {
        await client.query(
          `INSERT INTO restock_lines (restock_id, product_id, quantity) VALUES ($1,$2,$3)`,
          [restockId, line.productId, line.qty],
        );
        addQty(branchId, line.productId, line.qty);
        movements.push({
          by: clerk.id,
          productId: line.productId,
          branchId,
          qty: line.qty,
          type: 'Restock',
          ref: `WHY-MOV-${ref}-${line.productId}`,
          date: ymd(when),
          at: when.toISOString(),
        });
      }
      restockCount += 1;
    }

    const suppliersByBranch = new Map();
    for (const branch of branches) {
      const groups = new Map();
      for (const product of products) {
        const list = groups.get(product.supplier_id) || [];
        list.push(product);
        groups.set(product.supplier_id, list);
      }
      suppliersByBranch.set(branch.id, groups);
    }

    for (const branch of branches) {
      let day = 0;
      for (const [supplierId, group] of suppliersByBranch.get(branch.id)) {
        const when = addDays(START, day % 5);
        const lines = group.map((product) => ({
          productId: product.id,
          qty: 14 + (hash(product.id * 17 + branch.id) % 22),
        }));
        await postRestock(branch.id, supplierId, when, lines, 'Opening receipt for the branch catalog');
        day += 1;
      }
    }

    for (let cursor = addDays(START, 14); cursor <= END; cursor = addDays(cursor, 14)) {
      const fortnight = Math.round((cursor - START) / 86400000);

      for (const branch of branches) {
        const pack = byBranch.get(branch.id);
        const seller = pickStaff(pack.sales, cursor, fortnight + branch.id);
        for (const product of products) {
          if (hash(product.id + branch.id * 13 + fortnight) % 4 !== 0) continue;
          const onHand = getQty(branch.id, product.id);
          if (onHand < 3) continue;
          const qty = 1 + (hash(product.id + fortnight) % 2);
          addQty(branch.id, product.id, -qty);
          movements.push({
            by: seller.id,
            productId: product.id,
            branchId: branch.id,
            qty: -qty,
            type: 'Sale Deduction',
            ref: `WHY-MOV-SALE-${branch.id}-${product.id}-${fortnight}`,
            date: ymd(cursor),
            at: cursor.toISOString(),
          });
          saleCount += 1;
        }

        if (fortnight % 56 === 0) {
          const clerk = pickStaff(pack.warehouse, cursor, fortnight + 90 + branch.id);
          const victim = products.find((product) => getQty(branch.id, product.id) >= 6
            && hash(product.id + branch.id + fortnight) % 17 === 0);
          if (victim) {
            addQty(branch.id, victim.id, -1);
            movements.push({
              by: clerk.id,
              productId: victim.id,
              branchId: branch.id,
              qty: -1,
              type: 'Damage Write-Off',
              ref: `WHY-MOV-DMG-${branch.id}-${victim.id}-${fortnight}`,
              date: ymd(cursor),
              at: cursor.toISOString(),
            });
            damageCount += 1;
          }
        }
      }

      if (fortnight % 28 === 0) {
        for (const branch of branches) {
          for (const [supplierId, group] of suppliersByBranch.get(branch.id)) {
            const lines = [];
            for (const product of group) {
              const onHand = getQty(branch.id, product.id);
              const target = 16 + (hash(product.id + fortnight) % 12);
              if (onHand >= product.reorder_point + 4 && onHand >= target - 6) continue;
              const qty = Math.max(4, target - onHand);
              lines.push({ productId: product.id, qty });
            }
            if (!lines.length) continue;
            const when = addDays(cursor, hash(supplierId + branch.id) % 4);
            await postRestock(branch.id, supplierId, when, lines, 'Replenishment after branch sales');
          }
        }
      }

      if (fortnight % 28 === 14) {
        for (let index = 0; index < branches.length; index += 1) {
          const source = branches[index];
          const dest = branches[(index + 1) % branches.length];
          const sourcePack = byBranch.get(source.id);
          const destPack = byBranch.get(dest.id);
          const shipper = pickStaff(sourcePack.warehouse, cursor, fortnight + source.id);
          const receiver = pickStaff(destPack.warehouse, addDays(cursor, 2), fortnight + dest.id);
          const chosen = products.filter((product) => getQty(source.id, product.id) >= 6
            && hash(product.id + source.id + fortnight) % 11 === 0).slice(0, 5);
          if (chosen.length < 2) continue;
          const ref = `WHY-TRF-${String(seq).padStart(4, '0')}`;
          seq += 1;
          const sentAt = cursor;
          const receivedAt = addDays(cursor, 2);
          const header = await client.query(
            `INSERT INTO inventory_transfers (
               transfer_ref, source_branch_id, destination_branch_id, status,
               submitted_by, approved_by, submitted_date, completed_date,
               shipped_by, shipped_at, received_by, received_at, notes, created_at, updated_at
             ) VALUES (
               $1,$2,$3,'Received',$4,$5,$6::date,$7::date,$4,$8::timestamp,$9,$10::timestamp,$11,$8::timestamp,$10::timestamp
             ) RETURNING transfer_id`,
            [
              ref, source.id, dest.id, shipper.id, sourcePack.managers[0].id,
              ymd(sentAt), ymd(receivedAt), sentAt.toISOString(), receiver.id, receivedAt.toISOString(),
              `Branch transfer ${source.name} to ${dest.name}`,
            ],
          );
          for (const product of chosen) {
            const qty = 2;
            await client.query(
              `INSERT INTO inventory_transfer_lines (transfer_id, product_id, quantity) VALUES ($1,$2,$3)`,
              [header.rows[0].transfer_id, product.id, qty],
            );
            addQty(source.id, product.id, -qty);
            addQty(dest.id, product.id, qty);
            movements.push({
              by: shipper.id,
              productId: product.id,
              branchId: source.id,
              qty: -qty,
              type: 'Transfer Out',
              ref: `WHY-MOV-OUT-${ref}-${product.id}`,
              date: ymd(sentAt),
              at: sentAt.toISOString(),
            });
            movements.push({
              by: receiver.id,
              productId: product.id,
              branchId: dest.id,
              qty,
              type: 'Transfer In',
              ref: `WHY-MOV-IN-${ref}-${product.id}`,
              date: ymd(receivedAt),
              at: receivedAt.toISOString(),
            });
          }
          transferCount += 1;
        }
      }

      if (fortnight % 84 === 42) {
        for (const branch of branches) {
          const pack = byBranch.get(branch.id);
          const counter = pickStaff(pack.warehouse, cursor, fortnight + 400 + branch.id);
          const ref = `WHY-CNT-${String(seq).padStart(4, '0')}`;
          seq += 1;
          const header = await client.query(
            `INSERT INTO stock_count_headers (
               count_ref, branch_id, counted_by, notes, status, approved_by, approved_at, created_at, updated_at
             ) VALUES ($1,$2,$3,$4,'Completed',$5,$6::timestamp,$6::timestamp,$6::timestamp)
             RETURNING count_id`,
            [ref, branch.id, counter.id, 'Quarterly physical count', pack.managers[0].id, cursor.toISOString()],
          );
          for (const product of products) {
            const systemQty = getQty(branch.id, product.id);
            let variance = 0;
            if (systemQty >= 4 && hash(product.id + branch.id + fortnight) % 9 === 0) {
              variance = hash(product.id + fortnight) % 2 === 0 ? 1 : -1;
            }
            const physical = systemQty + variance;
            await client.query(
              `INSERT INTO stock_count_lines (count_id, product_id, system_quantity, physical_quantity, variance)
               VALUES ($1,$2,$3,$4,$5)`,
              [header.rows[0].count_id, product.id, systemQty, physical, variance],
            );
            if (variance !== 0) {
              addQty(branch.id, product.id, variance);
              movements.push({
                by: counter.id,
                productId: product.id,
                branchId: branch.id,
                qty: variance,
                type: 'Stock Count Adjustment',
                ref: `WHY-MOV-CNT-${ref}-${product.id}`,
                date: ymd(cursor),
                at: cursor.toISOString(),
              });
            }
          }
          countCount += 1;
        }
      }
    }

    await insertMovements(client, movements);

    for (const [key, qty] of stock) {
      const [branchId, productId] = key.split(':').map(Number);
      const product = products.find((row) => row.id === productId);
      const reorder = product?.reorder_point || 5;
      await client.query(
        `INSERT INTO branch_inventory (
           branch_id, product_id, available_stock, reorder_level, last_updated
         ) VALUES ($1,$2,$3,$4,$5::timestamp)
         ON CONFLICT (branch_id, product_id) DO UPDATE SET
           available_stock = EXCLUDED.available_stock,
           reorder_level = EXCLUDED.reorder_level,
           last_updated = EXCLUDED.last_updated`,
        [branchId, productId, qty, reorder, END.toISOString()],
      );
    }

    await client.query('COMMIT');
    console.log(JSON.stringify({
      branches: branches.map((branch) => branch.name),
      products: products.length,
      restocks: restockCount,
      transfers: transferCount,
      stockCounts: countCount,
      saleDeductions: saleCount,
      damageWriteOffs: damageCount,
      movements: movements.length,
      stockRows: stock.size,
      from: ymd(START),
      to: ymd(END),
    }, null, 2));
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* no open transaction */ }
    console.error(err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
