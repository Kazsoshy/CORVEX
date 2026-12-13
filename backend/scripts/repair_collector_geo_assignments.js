/**
 * Align Primary Collector (account_manager_id) to customers whose territory
 * the collector is staffed on via territory_assignments.
 *
 * Does not invent new territories or wipe history. Cross-zone books are moved
 * to an Active zone collector for the customer's territory when one exists.
 *
 *   node backend/scripts/repair_collector_geo_assignments.js
 *   APPLY=1 node backend/scripts/repair_collector_geo_assignments.js
 */
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const APPLY = process.env.APPLY === '1';

async function main() {
  const pool = new pg.Pool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT) || 5432,
    database: process.env.DB_NAME || 'corvex',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || '',
  });

  const mismatches = await pool.query(`
    SELECT
      c.customer_id,
      c.customer_code,
      c.branch_id,
      c.territory_id,
      t.territory_name,
      c.address_barangay,
      c.account_manager_id AS current_collector_id,
      COALESCE(NULLIF(TRIM(CONCAT_WS(' ', cur.first_name, cur.last_name)), ''), cur.full_name) AS current_collector_name,
      zone.collector_id AS suggested_collector_id,
      zone.collector_name AS suggested_collector_name
    FROM customers c
    JOIN territories t ON t.territory_id = c.territory_id
    LEFT JOIN users cur ON cur.id = c.account_manager_id
    LEFT JOIN LATERAL (
      SELECT
        u.id AS collector_id,
        COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.full_name) AS collector_name
      FROM territory_assignments ta
      JOIN users u ON u.id = ta.user_id
      JOIN roles r ON r.role_id = u.role_id
      WHERE ta.territory_id = c.territory_id
        AND r.slug = 'collector'
        AND u.status = 'Active'
        AND u.branch_id = c.branch_id
      ORDER BY
        CASE WHEN u.id = c.account_manager_id THEN 0 ELSE 1 END,
        u.id
      LIMIT 1
    ) zone ON TRUE
    WHERE c.status = 'Active'
      AND c.territory_id IS NOT NULL
      AND (
        c.account_manager_id IS NULL
        OR NOT EXISTS (
          SELECT 1
          FROM territory_assignments ta2
          WHERE ta2.user_id = c.account_manager_id
            AND ta2.territory_id = c.territory_id
        )
      )
    ORDER BY c.branch_id, t.territory_name, c.customer_id
  `);

  console.log(`Cross-zone / unassigned Active customers: ${mismatches.rows.length}`);
  const byBranch = new Map();
  for (const row of mismatches.rows) {
    const key = Number(row.branch_id);
    if (!byBranch.has(key)) byBranch.set(key, []);
    byBranch.get(key).push(row);
  }
  for (const [branchId, rows] of byBranch) {
    console.log(`\nBranch ${branchId}: ${rows.length}`);
    for (const row of rows.slice(0, 12)) {
      console.log(
        `  #${row.customer_id} ${row.customer_code || ''} · ${row.territory_name}`
        + ` · ${row.current_collector_name || 'Unassigned'}`
        + ` → ${row.suggested_collector_name || 'NO ZONE COLLECTOR'}`,
      );
    }
    if (rows.length > 12) console.log(`  … +${rows.length - 12} more`);
  }

  const fixable = mismatches.rows.filter((r) => r.suggested_collector_id);
  const blocked = mismatches.rows.filter((r) => !r.suggested_collector_id);

  if (!APPLY) {
    console.log(`\nDry run. ${fixable.length} can be realigned; ${blocked.length} lack a zone collector.`);
    console.log('Re-run with APPLY=1 to update account_manager_id.');
    await pool.end();
    return;
  }

  const client = await pool.connect();
  let updated = 0;
  try {
    await client.query('BEGIN');
    for (const row of fixable) {
      const res = await client.query(
        `UPDATE customers
         SET account_manager_id = $1, updated_at = NOW()
         WHERE customer_id = $2
           AND account_manager_id IS DISTINCT FROM $1
         RETURNING customer_id`,
        [row.suggested_collector_id, row.customer_id],
      );
      if (res.rowCount) updated += 1;
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  console.log(`\nUpdated ${updated} customer Primary Collector assignments.`);
  if (blocked.length) {
    console.log(`${blocked.length} still blocked — staff a collector on those territories in Territories / User Management.`);
  }
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
