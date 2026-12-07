import { insertUserNotification } from './creditInvestigationNotifications.js';

/**
 * Notify active Branch Managers and Warehouse/inventory staff about catalog changes.
 */
export async function notifyCatalogStakeholders(pool, {
  title,
  message,
  relatedEntity,
  relatedId = null,
}) {
  if (!pool || !title || !message) return { notified: 0 };
  const recipients = await pool.query(
    `SELECT u.id
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.status = 'Active'
       AND r.slug IN ('branch_manager', 'inventory_staff', 'warehouse', 'warehouse_staff')`
  );
  if (!recipients.rows.length) return { notified: 0 };

  await Promise.all(recipients.rows.map((row) => insertUserNotification(pool, {
    userId: row.id,
    title,
    message,
    category: 'Inventory',
    relatedEntity: relatedEntity || 'catalog',
    relatedId,
  })));

  return { notified: recipients.rows.length };
}
