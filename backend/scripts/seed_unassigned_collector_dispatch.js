/**
 * Idempotent seed: ensures each active branch has 1 active collector with
 * no route assigned for today (0 `field_visits` on today's Manila date) so
 * Collector Dispatch shows an Available / No Route individual ready to assign.
 */
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';
import { SEED_PASSWORD_HASH } from '../lib/seedDefaults.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const pool = new pg.Pool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_NAME || 'corvex',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD,
});

function manilaToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

async function run() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: roleRows } = await client.query(
      `SELECT role_id FROM roles WHERE slug = 'collector' LIMIT 1`,
    );
    const collectorRoleId = roleRows[0]?.role_id;
    if (!collectorRoleId) throw new Error('collector role not found.');

    const { rows: branches } = await client.query(
      `SELECT id, name FROM branches WHERE status = 'Active' ORDER BY id ASC`,
    );

    const today = manilaToday();
    const seeded = [];

    for (const branch of branches) {
      const email = `collector.standby.b${branch.id}@corvexph.site`;
      const existing = await client.query(
        `SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
        [email],
      );

      let userId = existing.rows[0]?.id;
      if (!userId) {
        const ins = await client.query(
          `INSERT INTO users (
             first_name, last_name, email, password_hash, role_id, branch_id, status
           ) VALUES (
             'Miguel', 'Santos', $1, $2, $3, $4, 'Active'
           )
           RETURNING id`,
          [email, SEED_PASSWORD_HASH, collectorRoleId, branch.id],
        );
        userId = ins.rows[0].id;
      } else {
        await client.query(
          `UPDATE users SET status = 'Active', branch_id = $1, role_id = $2, updated_at = NOW() WHERE id = $3`,
          [branch.id, collectorRoleId, userId],
        );
      }

      // Ensure no route is assigned for today so Collector Dispatch shows "No Route" / Available.
      await client.query(
        `DELETE FROM field_visits WHERE user_id = $1 AND scheduled_date = $2::date`,
        [userId, today],
      );

      seeded.push({
        branch: branch.name,
        userId,
        name: 'Miguel Santos',
        email,
        todayRoute: 'No Route',
      });
    }

    await client.query('COMMIT');
    console.log(JSON.stringify({ ok: true, today, collectors: seeded }, null, 2));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

run();
