/**
 * Re-geocode stored customer addresses with Nominatim.
 * Successful street matches replace coordinates and clear pin verification.
 * Failed matches clear coordinates so maps do not plot a guessed location.
 *
 * Usage: node backend/scripts/repair_customer_geocodes.js
 */
import pkg from 'pg';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { persistCustomerGeocode } from '../lib/customerGeocode.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

const { Pool } = pkg;
const pool = new Pool({
  user: process.env.DB_USER || 'postgres',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'corvex',
  password: process.env.DB_PASSWORD,
  port: Number(process.env.DB_PORT) || 5432,
});

try {
  if (!process.env.DB_PASSWORD) {
    console.error('DB_PASSWORD is not set.');
    process.exit(1);
  }

  const { rows } = await pool.query(
    `SELECT customer_id, customer_code, address
     FROM customers
     ORDER BY customer_id`
  );

  let located = 0;
  let cleared = 0;
  for (const row of rows) {
    const result = await persistCustomerGeocode(pool, row.customer_id, { clearOnFail: false });
    if (result.ok) {
      located += 1;
      console.log(`located #${row.customer_id} ${row.customer_code}: ${row.address}`);
    } else {
      cleared += 1;
      console.log(`cleared #${row.customer_id} ${row.customer_code}: ${result.message} | ${row.address}`);
    }
  }

  console.log(`\nLocated ${located}. Cleared ${cleared} unmatched address pin(s).`);
} finally {
  await pool.end();
}
