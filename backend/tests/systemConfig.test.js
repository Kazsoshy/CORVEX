import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  SESSION_IDLE_TIMEOUT_MINUTES,
  SESSION_IDLE_GRACE_SECONDS,
  IDLE_TTL_MS,
  issueSessionToken,
  readSessionToken,
  requireAuth,
} from '../middleware/auth.js';
import {
  DEFAULT_MAINTENANCE_MESSAGE,
  MAINTENANCE_SETTING_KEY,
  getMaintenanceState,
  isMaintenanceExemptRequest,
  parseMaintenanceSetting,
  resetMaintenanceCache,
  sanitizeMaintenanceMessage,
  sendMaintenanceUnavailable,
  setMaintenanceState,
} from '../lib/maintenanceMode.js';
import {
  getIntegrationStatuses,
  getTechnicalConfig,
  sanitizeSettingsForResponse,
  validateSystemSettingsInput,
} from '../lib/systemConfig.js';

function createMockPool({ maintenanceRow = null, userRow = null } = {}) {
  const store = new Map();
  if (maintenanceRow) {
    store.set(MAINTENANCE_SETTING_KEY, {
      setting_value: maintenanceRow.setting_value,
      updated_at: maintenanceRow.updated_at || new Date().toISOString(),
    });
  }

  return {
    options: { max: 10, connectionTimeoutMillis: 5000 },
    async query(sql, params = []) {
      const text = String(sql);
      if (text.includes('SELECT 1')) {
        return { rows: [{ '?column?': 1 }] };
      }
      if (text.includes('FROM system_settings') && text.includes('WHERE setting_key')) {
        const key = params[0];
        const row = store.get(key);
        return { rows: row ? [row] : [] };
      }
      if (text.includes('INSERT INTO system_settings')) {
        const [key, value] = params;
        store.set(key, { setting_value: value, updated_at: new Date().toISOString() });
        return { rows: [] };
      }
      if (text.includes('FROM users u') && text.includes('JOIN roles r')) {
        return { rows: userRow ? [userRow] : [] };
      }
      return { rows: [] };
    },
  };
}

function createMockRes() {
  const headers = {};
  return {
    statusCode: 200,
    body: null,
    headers,
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

describe('System Configuration: Session Timeout, Maintenance Mode & Integrations', () => {
  beforeEach(() => {
    resetMaintenanceCache();
  });

  it('enforces a 15-minute session idle timeout (+30s warning grace) on the backend', () => {
    assert.equal(SESSION_IDLE_TIMEOUT_MINUTES, 15);
    assert.equal(SESSION_IDLE_GRACE_SECONDS, 30);
    assert.equal(IDLE_TTL_MS, (15 * 60 + 30) * 1000);

    const now = Date.now();
    const activeToken = issueSessionToken(7, now - 5 * 60 * 1000, now - 14 * 60 * 1000);
    assert.equal(readSessionToken(`Bearer ${activeToken}`)?.userId, 7);

    const idleToken = issueSessionToken(7, now - 20 * 60 * 1000, now - (15 * 60 + 31) * 1000);
    assert.deepEqual(readSessionToken(`Bearer ${idleToken}`), { error: 'idle' });
  });

  it('persists, sanitizes, and reads maintenance mode state cleanly', async () => {
    const pool = createMockPool();
    const initial = await getMaintenanceState(pool, { bypassCache: true });
    assert.equal(initial.enabled, false);
    assert.equal(initial.message, DEFAULT_MAINTENANCE_MESSAGE);

    const { before, after } = await setMaintenanceState(pool, {
      enabled: true,
      message: '  Database   upgrade in progress.\nBack soon.  ',
      updatedBy: 'Root Admin',
    });

    assert.equal(before.enabled, false);
    assert.equal(after.enabled, true);
    assert.equal(after.message, 'Database upgrade in progress. Back soon.');
    assert.equal(after.updatedBy, 'Root Admin');

    const loaded = await getMaintenanceState(pool, { bypassCache: true });
    assert.equal(loaded.enabled, true);
    assert.equal(loaded.message, 'Database upgrade in progress. Back soon.');
  });

  it('sanitizes empty or oversized maintenance messages and parses malformed rows safely', () => {
    assert.equal(sanitizeMaintenanceMessage('   '), DEFAULT_MAINTENANCE_MESSAGE);
    assert.equal(sanitizeMaintenanceMessage('x'.repeat(500)).length, 300);
    assert.equal(parseMaintenanceSetting('{broken-json').enabled, false);
  });

  it('blocks non-Super-Admin requests with HTTP 503 during maintenance mode while allowing Super Admin', async () => {
    const pool = createMockPool({
      maintenanceRow: {
        setting_value: JSON.stringify({
          enabled: true,
          message: 'Planned maintenance window.',
          updatedAt: new Date().toISOString(),
          updatedBy: 'System Admin',
        }),
      },
      userRow: {
        id: 22,
        status: 'Active',
        branch_id: 1,
        email: 'collector@corvex.ph',
        role_id: 4,
        full_name: 'Field Collector',
        must_change_password: false,
        session_revoked_at: null,
        role_slug: 'collector',
        role_name: 'Collector',
      },
    });

    const token = issueSessionToken(22);
    const reqCollector = {
      method: 'GET',
      originalUrl: '/api/customers',
      headers: { authorization: `Bearer ${token}` },
      app: { locals: { pool } },
    };
    const resCollector = createMockRes();
    let collectorNextCalled = false;

    await requireAuth(reqCollector, resCollector, () => {
      collectorNextCalled = true;
    });

    assert.equal(collectorNextCalled, false);
    assert.equal(resCollector.statusCode, 503);
    assert.equal(resCollector.body?.code, 'MAINTENANCE_MODE');
    assert.equal(resCollector.body?.message, 'Planned maintenance window.');
    assert.equal(resCollector.headers['retry-after'], '300');

    // Now test Super Admin access during the same maintenance window
    const superPool = createMockPool({
      maintenanceRow: {
        setting_value: JSON.stringify({ enabled: true, message: 'Planned maintenance window.' }),
      },
      userRow: {
        id: 1,
        status: 'Active',
        branch_id: null,
        email: 'admin@corvex.ph',
        role_id: 1,
        full_name: 'Super Admin',
        must_change_password: false,
        session_revoked_at: null,
        role_slug: 'super_admin',
        role_name: 'Super Admin',
      },
    });

    const adminToken = issueSessionToken(1);
    const reqAdmin = {
      method: 'GET',
      originalUrl: '/api/system/config',
      headers: { authorization: `Bearer ${adminToken}` },
      app: { locals: { pool: superPool } },
    };
    const resAdmin = createMockRes();
    let adminNextCalled = false;

    await requireAuth(reqAdmin, resAdmin, () => {
      adminNextCalled = true;
    });

    assert.equal(adminNextCalled, true);
    assert.equal(reqAdmin.currentUser?.roleSlug, 'super_admin');
  });

  it('exempts Super Admin and POST /api/auth/logout from maintenance mode blocking', () => {
    assert.equal(isMaintenanceExemptRequest({ currentUser: { roleSlug: 'super_admin' } }), true);
    assert.equal(isMaintenanceExemptRequest({ method: 'POST', originalUrl: '/api/auth/logout' }), true);
    assert.equal(isMaintenanceExemptRequest({ method: 'GET', originalUrl: '/api/sales', currentUser: { roleSlug: 'sales_staff' } }), false);

    const res = createMockRes();
    sendMaintenanceUnavailable(res, { message: 'Down for maintenance' });
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.code, 'MAINTENANCE_MODE');
  });

  it('returns real technical metadata and limits with 15-minute session timeout', async () => {
    const pool = createMockPool();
    const config = await getTechnicalConfig(pool, { requestBodyLimit: '2 MB', dbPoolMax: 10 });

    assert.equal(config.application.name, 'CORVEX');
    assert.ok(config.application.version);
    assert.equal(config.application.status, 'Operational');
    assert.equal(config.session.idleTimeoutMinutes, 15);
    assert.equal(config.session.enforcedOnBackend, true);
    assert.equal(config.limits.requestBodyLimit, '2 MB');
    assert.equal(config.limits.dbPoolMax, 10);
  });

  it('never exposes credentials or secrets in integration status or settings responses', async () => {
    const prevDbPass = process.env.DB_PASSWORD;
    const prevSmtpUser = process.env.SMTP_USER;
    const prevSmtpPass = process.env.SMTP_PASS;
    const prevSmtpHost = process.env.SMTP_HOST;

    process.env.DB_PASSWORD = 'super-secret-db-password-xyz';
    process.env.SMTP_HOST = '';
    process.env.SMTP_USER = 'secret-smtp-user@example.com';
    process.env.SMTP_PASS = 'super-secret-smtp-pass-xyz';

    try {
      const pool = createMockPool();
      const result = await getIntegrationStatuses(pool, {
        osrmTimeoutMs: 50,
        mailTimeoutMs: 50,
        mapTimeoutMs: 50,
      });

      const serialized = JSON.stringify(result);
      assert.equal(result.integrations.length, 4);
      assert.ok(!serialized.includes('super-secret-db-password-xyz'));
      assert.ok(!serialized.includes('super-secret-smtp-pass-xyz'));
      assert.ok(!serialized.includes('secret-smtp-user@example.com'));

      const keys = result.integrations.map((i) => i.key);
      assert.deepEqual(keys, ['postgresql', 'osrm', 'mail_smtp', 'map_tiles']);
    } finally {
      process.env.DB_PASSWORD = prevDbPass;
      process.env.SMTP_USER = prevSmtpUser;
      process.env.SMTP_PASS = prevSmtpPass;
      process.env.SMTP_HOST = prevSmtpHost;
    }

    const safeSettings = sanitizeSettingsForResponse({
      companyName: 'CORVEX Furniture',
      companyEmail: 'ops@corvex.ph',
      leafletApiKey: 'SECRET-API-KEY-1234',
      backupSchedule: 'Daily at 02:00 AM',
    });
    assert.equal(Object.prototype.hasOwnProperty.call(safeSettings, 'leafletApiKey'), false);
  });

  it('validates settings inputs and ignores out-of-scope business rule fields', () => {
    const badEmail = validateSystemSettingsInput({ companyEmail: 'not-an-email' });
    assert.ok(badEmail.error);

    const badSchedule = validateSystemSettingsInput({ backupSchedule: 'every blue moon' });
    assert.ok(badSchedule.error);

    const good = validateSystemSettingsInput({
      companyName: '  CORVEX Enterprise  ',
      companyEmail: 'admin@corvex.ph',
      backupSchedule: 'Daily at 03:00 AM',
      sawBalanceWeight: 0.9,
      creditLimitRule: 50000,
    });
    assert.equal(good.error, undefined);
    assert.equal(good.data.companyName, 'CORVEX Enterprise');
    assert.equal(Object.prototype.hasOwnProperty.call(good.data, 'sawBalanceWeight'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(good.data, 'creditLimitRule'), false);
  });
});
