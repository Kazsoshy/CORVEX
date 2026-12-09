import express from 'express';
import fs from 'fs';
import path from 'path';
import { requirePermission, requireRole } from '../middleware/auth.js';
import { AUDIT_STATUS, summarizeChanges, writeAuditFromReq } from '../lib/auditLog.js';
import {
  BACKUP_DIR,
  DEFAULT_SETTINGS,
  createSystemBackupRecord,
  readSettings,
  writeSettings,
} from '../lib/systemBackup.js';
import { setMaintenanceState } from '../lib/maintenanceMode.js';
import {
  getIntegrationStatuses,
  getTechnicalConfig,
  sanitizeSettingsForResponse,
  validateSystemSettingsInput,
} from '../lib/systemConfig.js';

const router = express.Router();
const requireSuperAdmin = requireRole(['super_admin']);
const SAFE_SETTINGS_AUDIT_FIELDS = [
  'companyName',
  'companyEmail',
  'backupSchedule',
  'smsEnabled',
  'otpEnabled',
  'notificationsEmail',
  'notificationsSms',
];

router.use(requirePermission(
  'settings.view',
  'settings.update',
  'backup.view',
  'backup.create',
  'backup.restore',
  'backup.download',
));

router.get('/config', requireSuperAdmin, requirePermission('settings.view'), async (req, res) => {
  try {
    const data = await getTechnicalConfig(req.app.locals.pool, req.app.locals.technicalLimits);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    console.error('[System] GET /config error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load technical configuration.' });
  }
});

router.get('/integrations', requireSuperAdmin, requirePermission('settings.view'), async (req, res) => {
  try {
    const data = await getIntegrationStatuses(req.app.locals.pool);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    console.error('[System] GET /integrations error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to check integration statuses.' });
  }
});

router.put('/maintenance', requireSuperAdmin, requirePermission('settings.update'), async (req, res) => {
  try {
    if (typeof req.body?.enabled !== 'boolean') {
      return res.status(400).json({
        success: false,
        message: 'A boolean "enabled" flag is required to update maintenance mode.',
      });
    }
    if (req.body.message !== undefined && typeof req.body.message !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Maintenance message must be text.',
      });
    }

    const pool = req.app.locals.pool;
    const actorName = req.currentUser?.fullName || req.currentUser?.email || 'Super Admin';
    const { before, after } = await setMaintenanceState(pool, {
      enabled: req.body.enabled,
      message: req.body.message,
      updatedBy: actorName,
    });

    const action = after.enabled ? 'Enable Maintenance Mode' : 'Disable Maintenance Mode';
    const changeDetail = summarizeChanges(
      { enabled: before.enabled, message: before.message },
      { enabled: after.enabled, message: after.message },
      ['enabled', 'message'],
    );

    await writeAuditFromReq(pool, req, {
      module: 'System Configuration',
      activity: action,
      action,
      description: changeDetail
        ? `${action}. Changes: ${changeDetail}`
        : `${action} (state confirmed as ${after.enabled ? 'enabled' : 'disabled'}).`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: 'system_settings:maintenance_mode',
    });

    return res.status(200).json({
      success: true,
      message: after.enabled
        ? 'Maintenance mode enabled. Non-Super-Admin requests now return HTTP 503.'
        : 'Maintenance mode disabled. Normal platform access restored.',
      data: after,
    });
  } catch (err) {
    console.error('[System] PUT /maintenance error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update maintenance mode.' });
  }
});

router.get('/settings', requirePermission('settings.view', 'backup.view'), async (req, res) => {
  try {
    const settings = await readSettings(req.app.locals.pool);
    return res.status(200).json({ success: true, data: sanitizeSettingsForResponse(settings) });
  } catch (err) {
    console.error('[System] GET /settings error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load settings.' });
  }
});

router.put('/settings', requireSuperAdmin, requirePermission('settings.update'), async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const current = await readSettings(pool);
    const validated = validateSystemSettingsInput(req.body, current);
    if (validated.error) {
      return res.status(400).json({ success: false, message: validated.error });
    }
    const next = validated.data;
    await writeSettings(pool, next);

    const diffParts = [];
    const fieldDiff = summarizeChanges(current, next, SAFE_SETTINGS_AUDIT_FIELDS);
    if (fieldDiff) diffParts.push(fieldDiff);
    if (String(current.logoDataUrl || '') !== String(next.logoDataUrl || '')) {
      diffParts.push(`logo: ${next.logoDataUrl ? 'updated' : 'cleared'}`);
    }

    await writeAuditFromReq(pool, req, {
      module: 'System Configuration',
      activity: 'Update Settings',
      action: 'Update Settings',
      description: diffParts.length
        ? `Updated system settings (${diffParts.join('; ')}).`
        : 'Saved system configuration settings with no field changes.',
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: 'system_settings:platform',
    });
    return res.status(200).json({
      success: true,
      message: 'Settings saved.',
      data: sanitizeSettingsForResponse(next),
    });
  } catch (err) {
    console.error('[System] PUT /settings error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to save settings.' });
  }
});

router.post('/settings/reset', requireSuperAdmin, requirePermission('settings.update'), async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const current = await readSettings(pool);
    await writeSettings(pool, DEFAULT_SETTINGS);
    const fieldDiff = summarizeChanges(current, DEFAULT_SETTINGS, SAFE_SETTINGS_AUDIT_FIELDS);
    await writeAuditFromReq(pool, req, {
      module: 'System Configuration',
      activity: 'Reset Settings',
      action: 'Reset Settings',
      description: fieldDiff
        ? `Restored system settings to defaults (${fieldDiff}).`
        : 'Restored system settings to defaults.',
      status: AUDIT_STATUS.RESTORED,
      affectedRecord: 'system_settings:platform',
    });
    return res.status(200).json({
      success: true,
      message: 'Settings restored to defaults.',
      data: sanitizeSettingsForResponse(DEFAULT_SETTINGS),
    });
  } catch (err) {
    console.error('[System] POST /settings/reset error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to restore defaults.' });
  }
});

router.get('/backups', requirePermission('backup.view'), async (req, res) => {
  try {
    const result = await req.app.locals.pool.query(
      `SELECT b.backup_id, b.backup_type, b.status, b.size_bytes, b.file_name, b.created_at,
              TRIM(CONCAT(u.first_name, ' ', u.last_name)) AS created_by_name
       FROM system_backups b
       LEFT JOIN users u ON u.id = b.created_by
       ORDER BY b.created_at DESC
       LIMIT 100`
    );
    return res.status(200).json({ success: true, data: result.rows });
  } catch (err) {
    console.error('[System] GET /backups error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load backups.' });
  }
});

router.post('/backups', requirePermission('backup.create'), async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const row = await createSystemBackupRecord(pool, {
      backupType: 'Manual',
      createdBy: req.currentUser.id,
    });
    return res.status(201).json({
      success: true,
      message: 'Backup created. Download it from the history table.',
      data: row,
    });
  } catch (err) {
    console.error('[System] POST /backups error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to create backup.' });
  }
});

router.get('/backups/:id/download', requirePermission('backup.download'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ success: false, message: 'Invalid backup ID.' });
    const pool = req.app.locals.pool;
    const result = await pool.query(
      `SELECT file_name FROM system_backups WHERE backup_id = $1`,
      [id]
    );
    if (!result.rows.length) return res.status(404).json({ success: false, message: 'Backup not found.' });
    const fileName = result.rows[0].file_name;
    const filePath = path.join(BACKUP_DIR, path.basename(fileName));
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ success: false, message: 'Backup file is missing on the server.' });
    }
    await writeAuditFromReq(pool, req, {
      module: 'System Configuration',
      activity: 'Download Backup',
      action: 'Download Backup',
      description: `Downloaded system backup ${fileName}.`,
      status: AUDIT_STATUS.EXPORTED,
      affectedRecord: `backup:${id}`,
    });
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="${path.basename(fileName)}"`);
    return res.sendFile(filePath);
  } catch (err) {
    console.error('[System] GET /backups/:id/download error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to download backup.' });
  }
});

router.post('/backups/:id/restore', requirePermission('backup.restore'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ success: false, message: 'Invalid backup ID.' });
    const pool = req.app.locals.pool;
    const result = await pool.query(`SELECT file_name FROM system_backups WHERE backup_id = $1`, [id]);
    if (!result.rows.length) return res.status(404).json({ success: false, message: 'Backup not found.' });
    const filePath = path.join(BACKUP_DIR, path.basename(result.rows[0].file_name));
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ success: false, message: 'Backup file is missing on the server.' });
    }
    const snapshot = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!snapshot?.settings || typeof snapshot.settings !== 'object') {
      return res.status(400).json({ success: false, message: 'Backup file does not contain settings.' });
    }
    const next = { ...DEFAULT_SETTINGS };
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (snapshot.settings[key] !== undefined) next[key] = String(snapshot.settings[key] ?? '');
    }
    await writeSettings(pool, next);
    await writeAuditFromReq(pool, req, {
      module: 'System Configuration',
      activity: 'Restore Backup',
      action: 'Restore Backup',
      description: `Restored company settings from backup #${id}.`,
      status: AUDIT_STATUS.RESTORED,
      affectedRecord: `backup:${id}`,
    });
    return res.status(200).json({
      success: true,
      message: 'Company settings restored from this backup. Transactions, users, and payments were not overwritten.',
      data: sanitizeSettingsForResponse(next),
    });
  } catch (err) {
    console.error('[System] POST /backups/:id/restore error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to restore backup.' });
  }
});

export default router;
