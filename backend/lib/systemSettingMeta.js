/**
 * Last-change stamp for system_settings rows (updated_at + latest audit actor).
 */
export async function getSystemSettingMeta(pool, settingKey) {
  if (!pool || !settingKey) {
    return { updatedAt: null, updatedBy: null };
  }
  try {
    const [settingRes, auditRes] = await Promise.all([
      pool.query(
        `SELECT updated_at FROM system_settings WHERE setting_key = $1 LIMIT 1`,
        [settingKey]
      ),
      pool.query(
        `SELECT user_name, created_at
         FROM audit_logs
         WHERE affected_record = $1
         ORDER BY created_at DESC
         LIMIT 1`,
        [`system_settings:${settingKey}`]
      ),
    ]);
    const audit = auditRes.rows[0] || null;
    const setting = settingRes.rows[0] || null;
    return {
      updatedAt: audit?.created_at || setting?.updated_at || null,
      updatedBy: audit?.user_name || null,
    };
  } catch {
    return { updatedAt: null, updatedBy: null };
  }
}
