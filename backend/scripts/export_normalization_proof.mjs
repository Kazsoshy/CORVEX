import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
dotenv.config({ path: path.join(root, '.env') });

const pool = new pg.Pool({
  user: process.env.DB_USER || 'postgres',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'corvex',
  password: process.env.DB_PASSWORD,
  port: Number(process.env.DB_PORT) || 5432,
});

const generatedAt = new Date().toISOString();
const db = await pool.query('SELECT current_database() AS db, current_user AS db_user, version() AS version');
const relations = await pool.query(`
  SELECT c.relname AS name,
         CASE c.relkind WHEN 'r' THEN 'table' WHEN 'v' THEN 'view' ELSE c.relkind::text END AS kind,
         COALESCE(s.n_live_tup, 0)::bigint AS approx_rows
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'v')
  ORDER BY c.relname
`);
const migrations = await pool.query(`
  SELECT migration, applied_at
  FROM schema_migrations
  WHERE migration LIKE '111%' OR migration LIKE '112%' OR migration LIKE '110%'
  ORDER BY migration
`);
const markers = await pool.query(`
  SELECT
    to_regclass('public.restocks')::text AS restocks,
    (SELECT relkind::text FROM pg_class WHERE relname = 'central_inventory' AND relnamespace = 'public'::regnamespace) AS central_inventory_relkind,
    (SELECT is_generated FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'full_name') AS users_full_name_generated,
    (
      SELECT string_agg(column_name, ', ' ORDER BY column_name)
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'branch_inventory'
        AND column_name IN ('quantity', 'status', 'available_stock', 'stock_status')
    ) AS branch_inventory_stock_columns,
    (
      SELECT COUNT(*)::int
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'inventory_transfers'
        AND column_name IN ('product_id', 'quantity')
    ) AS transfer_header_product_qty_columns,
    (
      SELECT COUNT(*)::int
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'products'
        AND column_name = 'category'
    ) AS products_category_column,
    (
      SELECT COUNT(*)::int
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'users'
        AND column_name IN ('contact_number', 'avatar_initials')
    ) AS users_retired_columns,
    (
      SELECT COUNT(*)::int
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'territories'
        AND column_name IN ('assigned_user', 'default_collector_id', 'default_sales_agent_id')
    ) AS territories_retired_columns
`);

const tables = relations.rows.filter((row) => row.kind === 'table');
const views = relations.rows.filter((row) => row.kind === 'view');
const m = markers.rows[0];

const lines = [];
lines.push('# CORVEX normalized database proof');
lines.push('');
lines.push(`Generated: ${generatedAt}`);
lines.push(`Database: \`${db.rows[0].db}\` as \`${db.rows[0].db_user}\``);
lines.push(`Engine: ${db.rows[0].version.split(',')[0]}`);
lines.push('');
lines.push('This file is evidence that the cutover schema is in place on the database that was queried when the file was generated. Companion docs: [NORMALIZATION_DESIGN.md](NORMALIZATION_DESIGN.md), [NORMALIZATION_CUTOVER.md](NORMALIZATION_CUTOVER.md), [database-schema-columns.md](database-schema-columns.md), [database-tables.csv](database-tables.csv).');
lines.push('');
lines.push('## Cutover markers');
lines.push('');
lines.push('| Check | Value | Expected after normalization |');
lines.push('| --- | --- | --- |');
lines.push(`| \`restocks\` relation | ${m.restocks ?? 'null'} | null (dropped) |`);
lines.push(`| \`central_inventory\` relkind | ${m.central_inventory_relkind ?? 'null'} | \`v\` (view) |`);
lines.push(`| \`users.full_name\` is_generated | ${m.users_full_name_generated ?? 'null'} | ALWAYS |`);
lines.push(`| \`branch_inventory\` stock columns | ${m.branch_inventory_stock_columns ?? ''} | available_stock, stock_status |`);
lines.push(`| transfer header product/qty columns | ${m.transfer_header_product_qty_columns} | 0 |`);
lines.push(`| \`products.category\` column | ${m.products_category_column} | 0 |`);
lines.push(`| \`users\` retired phone/initials columns | ${m.users_retired_columns} | 0 |`);
lines.push(`| \`territories\` retired assignee columns | ${m.territories_retired_columns} | 0 |`);
lines.push('');
lines.push('## Normalization migrations');
lines.push('');
lines.push('| Migration | Applied at |');
lines.push('| --- | --- |');
for (const row of migrations.rows) {
  lines.push(`| \`${row.migration}\` | ${row.applied_at.toISOString?.() || row.applied_at} |`);
}
lines.push('');
lines.push('## Relation inventory');
lines.push('');
lines.push(`Totals: **${tables.length} tables**, **${views.length} views**.`);
lines.push('');
lines.push('Approx rows come from `pg_stat_user_tables.n_live_tup` (fast estimate; views show 0).');
lines.push('');
lines.push('| Name | Kind | Approx rows |');
lines.push('| --- | --- | ---: |');
for (const row of relations.rows) {
  lines.push(`| \`${row.name}\` | ${row.kind} | ${row.approx_rows} |`);
}
lines.push('');
lines.push('## How to regenerate');
lines.push('');
lines.push('```bash');
lines.push('node backend/scripts/export_normalization_proof.mjs');
lines.push('```');
lines.push('');
lines.push('Point `.env` at the database you want to prove (local or a dump restore). For production, run the same SQL checks on the server and keep that output with this file.');

const outMd = path.join(root, 'docs', 'NORMALIZATION_PROOF.md');
fs.writeFileSync(outMd, `${lines.join('\n')}\n`, 'utf8');

const csv = ['name,kind,approx_rows', ...relations.rows.map((row) => `${row.name},${row.kind},${row.approx_rows}`)].join('\n');
const outCsv = path.join(root, 'docs', 'normalization-proof-tables.csv');
fs.writeFileSync(outCsv, `${csv}\n`, 'utf8');

console.log(JSON.stringify({
  outMd,
  outCsv,
  tables: tables.length,
  views: views.length,
  markers: m,
  migrations: migrations.rows.map((row) => row.migration),
}, null, 2));

await pool.end();
