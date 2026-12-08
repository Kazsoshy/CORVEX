/**
 * Shared Super Admin Backup & Restore helpers.
 * Creates JSON company/catalog snapshots (not full pg_dump disaster recovery).
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { AUDIT_STATUS, writeAuditLog } from './auditLog.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const BACKUP_DIR = path.join(__dirname, '..', 'data', 'backups');

export const DEFAULT_SETTINGS = {
  companyName: 'CORVEX Furniture',
  companyEmail: 'ops@corvex.ph',
  smsEnabled: 'true',
  otpEnabled: 'true',
  leafletApiKey: '',
  backupSchedule: 'Daily at 02:00 AM',
  notificationsEmail: 'true',
  notificationsSms: 'true',
  logoDataUrl: '',
};

export const LAST_AUTO_BACKUP_KEY = 'last_auto_backup_as_of';
const AUTO_RETENTION_DAYS = 14;

export function ensureBackupDir() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

export function parseSettings(rows) {
  const settings = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    if (Object.prototype.hasOwnProperty.call(settings, row.setting_key)) {
      settings[row.setting_key] = row.setting_value ?? '';
    }
  }
  return settings;
}

export async function readSettings(pool) {
  const result = await pool.query(`SELECT setting_key, setting_value FROM system_settings`);
  return parseSettings(result.rows);
}

export async function writeSettings(pool, settings) {
  const entries = Object.entries(settings).filter(([key]) =>
    Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key)
  );
  for (const [key, value] of entries) {
    await pool.query(
      `INSERT INTO system_settings (setting_key, setting_value, updated_at)
       VALUES ($1, $2, CURRENT_TIMESTAMP)
       ON CONFLICT (setting_key)
       DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = CURRENT_TIMESTAMP`,
      [key, value == null ? '' : String(value)]
    );
  }
}

export async function buildSnapshot(pool) {
  const settings = await readSettings(pool);
  const [branches, products, categories, suppliers] = await Promise.all([
    pool.query(`SELECT id, name, address, status FROM branches ORDER BY id`),
    pool.query(`SELECT id, name, sku, unit_price, status FROM products ORDER BY id`),
    pool.query(`SELECT category_id, category_name, status FROM product_categories ORDER BY category_id`),
    pool.query(`SELECT suppliers_id, supplier_name, contact, email, status FROM suppliers ORDER BY suppliers_id`),
  ]);
  return {
    createdAt: new Date().toISOString(),
    settings,
    branches: branches.rows,
    products: products.rows,
    categories: categories.rows,
    suppliers: suppliers.rows,
  };
}

function manilaClockParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value || '0';
  return {
    asOf: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')),
    minute: Number(get('minute')),
  };
}

/**
 * Parse free-text Backup Schedule from system settings.
 * Supported examples: "Daily at 02:00 AM", "Daily at 2:00 PM", "02:00", "Off".
 */
export function parseBackupSchedule(raw) {
  const text = String(raw || '').trim();
  if (!text) {
    return { enabled: true, hour: 2, minute: 0, label: DEFAULT_SETTINGS.backupSchedule };
  }
  if (/^(off|disabled|manual(\s+only)?|none)$/i.test(text)) {
    return { enabled: false, hour: null, minute: null, label: text };
  }

  const match = text.match(/(\d{1,2})\s*:\s*(\d{2})\s*(AM|PM)?/i);
  if (!match) {
    // Unrecognized text — keep default gate so automation still runs.
    return { enabled: true, hour: 2, minute: 0, label: text, fallback: true };
  }

  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const meridiem = match[3] ? match[3].toUpperCase() : null;
  if (meridiem === 'AM') {
    if (hour === 12) hour = 0;
  } else if (meridiem === 'PM') {
    if (hour !== 12) hour += 12;
  }
  if (!Number.isFinite(hour) || hour < 0 || hour > 23 || !Number.isFinite(minute) || minute < 0 || minute > 59) {
    return { enabled: true, hour: 2, minute: 0, label: text, fallback: true };
  }
  return { enabled: true, hour, minute, label: text };
}

export function shouldRunScheduledBackup(scheduleRaw, now = new Date(), lastAsOf = null) {
  const schedule = parseBackupSchedule(scheduleRaw);
  const { asOf, hour, minute } = manilaClockParts(now);
  if (!schedule.enabled) {
    return { run: false, asOf, reason: 'disabled', schedule };
  }
  const pastGate =
    hour > schedule.hour || (hour === schedule.hour && minute >= schedule.minute);
  if (!pastGate) {
    return { run: false, asOf, reason: 'before_gate', schedule };
  }
  if (lastAsOf && String(lastAsOf).slice(0, 10) === asOf) {
    return { run: false, asOf, reason: 'already_ran', schedule };
  }
  return {
    run: true,
    asOf,
    reason: lastAsOf ? 'catch_up' : 'scheduled',
    schedule,
  };
}

export async function getLastAutoBackupAsOf(pool) {
  const result = await pool.query(
    `SELECT setting_value FROM system_settings WHERE setting_key = $1`,
    [LAST_AUTO_BACKUP_KEY]
  );
  return result.rows[0]?.setting_value || null;
}

export async function setLastAutoBackupAsOf(pool, asOf) {
  await pool.query(
    `INSERT INTO system_settings (setting_key, setting_value, updated_at)
     VALUES ($1, $2, CURRENT_TIMESTAMP)
     ON CONFLICT (setting_key)
     DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = CURRENT_TIMESTAMP`,
    [LAST_AUTO_BACKUP_KEY, String(asOf).slice(0, 10)]
  );
}

async function pruneOldAutomaticBackups(pool) {
  const stale = await pool.query(
    `SELECT backup_id, file_name
     FROM system_backups
     WHERE backup_type = 'Automatic'
       AND created_at < NOW() - make_interval(days => $1::int)
     ORDER BY created_at ASC
     LIMIT 50`,
    [AUTO_RETENTION_DAYS]
  );
  for (const row of stale.rows) {
    const filePath = path.join(BACKUP_DIR, path.basename(row.file_name || ''));
    try {
      if (row.file_name && fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // Keep DB row cleanup even if file already gone.
    }
    await pool.query(`DELETE FROM system_backups WHERE backup_id = $1`, [row.backup_id]);
  }
  return stale.rows.length;
}

/**
 * @param {import('pg').Pool|import('pg').PoolClient} pool
 * @param {{ backupType?: 'Manual'|'Automatic', createdBy?: number|null, writeAudit?: boolean }} options
 */
export async function createSystemBackupRecord(pool, options = {}) {
  const backupType = options.backupType === 'Automatic' ? 'Automatic' : 'Manual';
  const createdBy = options.createdBy ?? null;
  const shouldAudit = options.writeAudit !== false;

  ensureBackupDir();
  const snapshot = await buildSnapshot(pool);
  const fileName = `corvex-backup-${Date.now()}.json`;
  const filePath = path.join(BACKUP_DIR, fileName);
  const body = JSON.stringify(snapshot, null, 2);
  fs.writeFileSync(filePath, body, 'utf8');

  const inserted = await pool.query(
    `INSERT INTO system_backups (backup_type, status, size_bytes, created_by, file_name)
     VALUES ($1, 'Completed', $2, $3, $4)
     RETURNING backup_id, backup_type, status, size_bytes, file_name, created_at`,
    [backupType, Buffer.byteLength(body), createdBy, fileName]
  );
  const row = inserted.rows[0];

  if (shouldAudit) {
    await writeAuditLog(pool, {
      userId: createdBy,
      userName: createdBy ? null : 'System',
      module: 'System Configuration',
      activity: backupType === 'Automatic' ? 'Automatic Backup' : 'Create Backup',
      action: backupType === 'Automatic' ? 'Automatic Backup' : 'Create Backup',
      description: `Created ${backupType.toLowerCase()} system backup ${fileName}.`,
      status: AUDIT_STATUS.CREATED,
      affectedRecord: `backup:${row.backup_id}`,
      ipAddress: 'system',
    });
  }

  if (backupType === 'Automatic') {
    await pruneOldAutomaticBackups(pool);
  }

  return row;
}

export async function runScheduledSystemBackup(pool, { now = new Date() } = {}) {
  const settings = await readSettings(pool);
  const lastAsOf = await getLastAutoBackupAsOf(pool);
  const decision = shouldRunScheduledBackup(settings.backupSchedule, now, lastAsOf);
  if (!decision.run) {
    return { created: false, ...decision };
  }

  const row = await createSystemBackupRecord(pool, {
    backupType: 'Automatic',
    createdBy: null,
  });
  await setLastAutoBackupAsOf(pool, decision.asOf);
  return { created: true, backup: row, ...decision };
}
