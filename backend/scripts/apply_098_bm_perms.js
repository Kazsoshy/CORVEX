import pg from 'pg';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '../../.env') });

const pool = new pg.Pool({
  user: process.env.DB_USER,
  host: process.env.DB_HOST,
  database: process.env.DB_NAME,
  password: process.env.DB_PASSWORD,
  port: Number(process.env.DB_PORT || 5432),
});

const sqlPath = path.join(__dirname, '../migrations/098_bm_user_management_permissions.sql');
const sql = fs.readFileSync(sqlPath, 'utf8');
await pool.query(sql);

const check = await pool.query(`
  SELECT p.code, rp.granted
  FROM role_permissions rp
  JOIN roles r ON r.role_id = rp.role_id
  JOIN permissions p ON p.permission_id = rp.permission_id
  WHERE r.slug = 'branch_manager'
    AND p.code IN (
      'users.view', 'users.create', 'users.edit', 'users.disable', 'users.activate', 'roles.view'
    )
  ORDER BY p.code
`);
console.log(check.rows);
await pool.end();
