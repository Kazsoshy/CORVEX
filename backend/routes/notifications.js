import express from 'express';
import { requirePermission } from '../middleware/auth.js';

const router = express.Router();

/**
 * Personal inbox for operational roles stays open to any authenticated user.
 * Super Admin / Operating Manager catalog permissions gate the SA Notifications module.
 */
function requireSaNotificationPermission(...codes) {
  return (req, res, next) => {
    const slug = req.currentUser?.roleSlug;
    if (slug !== 'super_admin' && slug !== 'operating_manager') {
      return next();
    }
    return requirePermission(...codes)(req, res, next);
  };
}

// GET /api/notifications — current user's notifications
router.get('/', requireSaNotificationPermission('notifications.view', 'notifications.manage'), async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const userId = req.currentUser?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Unauthorized.' });
    }

    const result = await pool.query(
      `SELECT
         n.id AS notification_id,
         n.title,
         n.message,
         n.status,
         n.category,
         n.related_entity,
         n.related_id,
         COALESCE(n.priority, 'normal') AS priority,
         n.created_at
       FROM notifications n
       WHERE n.user_id = $1
       ORDER BY
         CASE WHEN n.status = 'Unread' AND COALESCE(n.priority, 'normal') = 'urgent' THEN 0
              WHEN n.status = 'Unread' THEN 1
              ELSE 2 END,
         n.created_at DESC
       LIMIT 200`,
      [userId]
    );

    return res.status(200).json({
      success: true,
      data: result.rows,
      count: result.rows.length,
    });
  } catch (err) {
    console.error('[Notifications] GET / error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch notifications.' });
  }
});

// PATCH /api/notifications/read-all
router.patch('/read-all', requireSaNotificationPermission('notifications.manage'), async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const userId = req.currentUser?.id;
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Unauthorized.' });
    }
    await pool.query(
      `UPDATE notifications SET status = 'Read' WHERE user_id = $1 AND status <> 'Read'`,
      [userId]
    );
    return res.status(200).json({ success: true, message: 'All notifications marked read.' });
  } catch (err) {
    console.error('[Notifications] PATCH /read-all error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to mark notifications read.' });
  }
});

// PATCH /api/notifications/:id/read
router.patch('/:id/read', requireSaNotificationPermission('notifications.manage'), async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const userId = req.currentUser?.id;
    const id = Number(req.params.id);

    if (!Number.isFinite(id)) {
      return res.status(400).json({ success: false, message: 'Invalid notification ID.' });
    }

    const result = await pool.query(
      `UPDATE notifications
       SET status = 'Read'
       WHERE id = $1 AND user_id = $2
       RETURNING
         id AS notification_id,
         title,
         message,
         status,
         category,
         related_entity,
         related_id,
         COALESCE(priority, 'normal') AS priority,
         created_at`,
      [id, userId]
    );

    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Notification not found.' });
    }

    return res.status(200).json({ success: true, data: result.rows[0] });
  } catch (err) {
    console.error('[Notifications] PATCH /:id/read error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update notification.' });
  }
});

export default router;
