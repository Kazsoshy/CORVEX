/**
 * Technical system metadata, integration monitoring, and settings validation
 * for the Super Admin System Configuration module.
 *
 * Security invariant: never expose database credentials, SMTP credentials,
 * API keys, tokens, or raw internal stack traces in responses.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  SESSION_IDLE_GRACE_SECONDS,
  SESSION_IDLE_TIMEOUT_MINUTES,
  SESSION_MAX_TTL_HOURS,
} from '../middleware/auth.js';
import { LOGIN_MAX_ATTEMPTS, LOCKOUT_MINUTES } from '../routes/auth.js';
import { getMaintenanceState } from './maintenanceMode.js';
import { verifyMailTransport } from './mail.js';
import { checkOsrmIntegration } from './osrm.js';
import { DEFAULT_SETTINGS, parseBackupSchedule } from './systemBackup.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_PKG_PATH = path.join(__dirname, '..', '..', 'package.json');

const MAP_TILE_PROBE_URL = 'https://tile.openstreetmap.org/0/0/0.png';
const LOGO_MAX_DATA_URL_LENGTH = 200000;
const LOGO_MAX_KB = 150;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOGO_DATA_URL_PATTERN = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-zA-Z0-9+/=]+$/;

let cachedPackageMeta = null;

function readPackageMeta() {
  if (cachedPackageMeta) return cachedPackageMeta;
  try {
    const raw = fs.readFileSync(ROOT_PKG_PATH, 'utf8');
    const pkg = JSON.parse(raw);
    cachedPackageMeta = {
      name: 'CORVEX',
      packageName: String(pkg.name || 'corvex'),
      version: String(pkg.version || '0.1.0'),
    };
  } catch {
    cachedPackageMeta = {
      name: 'CORVEX',
      packageName: 'corvex',
      version: '0.1.0',
    };
  }
  return cachedPackageMeta;
}

async function checkPostgresIntegration(pool) {
  const configured = Boolean(process.env.DB_PASSWORD);
  if (!pool || typeof pool.query !== 'function') {
    return {
      key: 'postgresql',
      name: 'PostgreSQL',
      purpose: 'Primary relational database storing users, branches, inventory, customers, transactions, and audit logs.',
      configStatus: configured ? 'Configured' : 'Not Configured',
      operationalStatus: 'Unreachable',
      latencyMs: null,
      detail: 'Database connection pool is not initialized.',
    };
  }

  const startedAt = Date.now();
  try {
    await pool.query('SELECT 1');
    const latencyMs = Date.now() - startedAt;
    return {
      key: 'postgresql',
      name: 'PostgreSQL',
      purpose: 'Primary relational database storing users, branches, inventory, customers, transactions, and audit logs.',
      configStatus: configured ? 'Configured' : 'Not Configured',
      operationalStatus: 'Operational',
      latencyMs,
      detail: `Database connection healthy (${latencyMs} ms).`,
    };
  } catch {
    return {
      key: 'postgresql',
      name: 'PostgreSQL',
      purpose: 'Primary relational database storing users, branches, inventory, customers, transactions, and audit logs.',
      configStatus: configured ? 'Configured' : 'Not Configured',
      operationalStatus: 'Unreachable',
      latencyMs: Date.now() - startedAt,
      detail: 'Database connectivity check failed.',
    };
  }
}

async function checkMapTilesIntegration({ timeoutMs = 3500 } = {}) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(MAP_TILE_PROBE_URL, {
      method: 'HEAD',
      headers: { 'User-Agent': 'CORVEX-SystemCheck/1.0' },
      signal: controller.signal,
    });
    const latencyMs = Date.now() - startedAt;
    if (res.ok) {
      return {
        key: 'map_tiles',
        name: 'Map Tiles',
        purpose: 'OpenStreetMap raster tile provider rendering Leaflet maps for territories, customer locations, and routes.',
        configStatus: 'Configured',
        operationalStatus: 'Operational',
        latencyMs,
        detail: `OpenStreetMap tile server reachable (${latencyMs} ms).`,
      };
    }
    return {
      key: 'map_tiles',
      name: 'Map Tiles',
      purpose: 'OpenStreetMap raster tile provider rendering Leaflet maps for territories, customer locations, and routes.',
      configStatus: 'Configured',
      operationalStatus: 'Unreachable',
      latencyMs,
      detail: `OpenStreetMap tile server responded with HTTP ${res.status}.`,
    };
  } catch {
    return {
      key: 'map_tiles',
      name: 'Map Tiles',
      purpose: 'OpenStreetMap raster tile provider rendering Leaflet maps for territories, customer locations, and routes.',
      configStatus: 'Configured',
      operationalStatus: 'Unreachable',
      latencyMs: Date.now() - startedAt,
      detail: `OpenStreetMap tile server could not be reached within ${timeoutMs} ms.`,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function getIntegrationStatuses(pool, options = {}) {
  const [pgStatus, osrmResult, mailResult, mapTilesStatus] = await Promise.all([
    checkPostgresIntegration(pool),
    checkOsrmIntegration({ timeoutMs: options.osrmTimeoutMs || 3500 }),
    verifyMailTransport({ timeoutMs: options.mailTimeoutMs || 4000 }),
    checkMapTilesIntegration({ timeoutMs: options.mapTimeoutMs || 3500 }),
  ]);

  const integrations = [
    pgStatus,
    {
      key: 'osrm',
      name: 'OSRM',
      purpose: 'Open Source Routing Machine used for road-following route geometry, driving distances, and travel duration.',
      configStatus: osrmResult.configured ? 'Configured' : 'Not Configured',
      operationalStatus: osrmResult.status,
      latencyMs: osrmResult.latencyMs,
      detail: osrmResult.detail,
    },
    {
      key: 'mail_smtp',
      name: 'Mail / SMTP',
      purpose: 'Outbound email transport for customer portal activation invitations, OTP delivery, and system notifications.',
      configStatus: mailResult.configured ? 'Configured' : 'Not Configured',
      operationalStatus: mailResult.configured ? mailResult.status : 'Unavailable',
      latencyMs: mailResult.latencyMs,
      detail: mailResult.detail,
    },
    mapTilesStatus,
  ];

  return {
    checkedAt: new Date().toISOString(),
    integrations,
  };
}

export async function getTechnicalConfig(pool, technicalLimits = {}) {
  const pkg = readPackageMeta();
  const environment = process.env.NODE_ENV || 'development';
  const [maintenance, dbCheck] = await Promise.all([
    getMaintenanceState(pool, { bypassCache: true }),
    checkPostgresIntegration(pool),
  ]);

  const dbOnline = dbCheck.operationalStatus === 'Operational';
  let applicationStatus = 'Operational';
  if (!dbOnline) applicationStatus = 'Degraded';
  else if (maintenance.enabled) applicationStatus = 'Maintenance Mode';

  return {
    application: {
      name: pkg.name,
      version: pkg.version,
      environment,
      status: applicationStatus,
      databaseConnected: dbOnline,
      maintenanceMode: maintenance.enabled,
      nodeVersion: process.version,
    },
    session: {
      idleTimeoutMinutes: SESSION_IDLE_TIMEOUT_MINUTES,
      warningGraceSeconds: SESSION_IDLE_GRACE_SECONDS,
      maxLifetimeHours: SESSION_MAX_TTL_HOURS,
      enforcedOnBackend: true,
    },
    limits: {
      requestBodyLimit: technicalLimits.requestBodyLimit || '2 MB',
      dbPoolMax: Number(technicalLimits.dbPoolMax || pool?.options?.max || 10),
      dbConnectionTimeoutMs: Number(technicalLimits.dbConnectionTimeoutMs || pool?.options?.connectionTimeoutMillis || 5000),
      loginMaxAttempts: LOGIN_MAX_ATTEMPTS,
      loginLockoutMinutes: LOCKOUT_MINUTES,
      logoMaxKb: LOGO_MAX_KB,
    },
    maintenance,
  };
}

/**
 * Strips sensitive values (such as legacy API keys) from settings responses.
 */
export function sanitizeSettingsForResponse(settings = {}) {
  const safe = {};
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (key === 'leafletApiKey') continue;
    safe[key] = settings[key] ?? DEFAULT_SETTINGS[key];
  }
  return safe;
}

/**
 * Validates and sanitizes mutable platform settings.
 * Never accepts business-rule settings (pricing, credit, SAW, etc.).
 */
export function validateSystemSettingsInput(body = {}, current = DEFAULT_SETTINGS) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Invalid settings payload.' };
  }

  const next = { ...DEFAULT_SETTINGS, ...current };

  if (body.companyName !== undefined) {
    const companyName = String(body.companyName ?? '').trim();
    if (!companyName || companyName.length > 120) {
      return { error: 'Company name must be between 1 and 120 characters.' };
    }
    next.companyName = companyName;
  }

  if (body.companyEmail !== undefined) {
    const companyEmail = String(body.companyEmail ?? '').trim();
    if (!companyEmail || companyEmail.length > 160 || !EMAIL_PATTERN.test(companyEmail)) {
      return { error: 'Enter a valid company email address.' };
    }
    next.companyEmail = companyEmail;
  }

  if (body.backupSchedule !== undefined) {
    const backupSchedule = String(body.backupSchedule ?? '').trim();
    if (!backupSchedule || backupSchedule.length > 80) {
      return { error: 'Backup schedule must be between 1 and 80 characters.' };
    }
    const parsed = parseBackupSchedule(backupSchedule);
    if (parsed.fallback) {
      return { error: 'Use a valid schedule such as "Daily at 02:00 AM", "14:30", or "Off".' };
    }
    next.backupSchedule = backupSchedule;
  }

  if (body.logoDataUrl !== undefined) {
    const logoDataUrl = String(body.logoDataUrl ?? '').trim();
    if (logoDataUrl.length > LOGO_MAX_DATA_URL_LENGTH) {
      return { error: `Logo must be smaller than ${LOGO_MAX_KB} KB.` };
    }
    if (logoDataUrl && !LOGO_DATA_URL_PATTERN.test(logoDataUrl)) {
      return { error: 'Logo must be a valid PNG, JPEG, WebP, or GIF image.' };
    }
    next.logoDataUrl = logoDataUrl;
  }

  for (const boolKey of ['smsEnabled', 'otpEnabled', 'notificationsEmail', 'notificationsSms']) {
    if (body[boolKey] !== undefined) {
      const val = body[boolKey];
      next[boolKey] = val === true || val === 'true' ? 'true' : 'false';
    }
  }

  return { data: next };
}
