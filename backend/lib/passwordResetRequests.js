import { insertUserNotification } from './creditInvestigationNotifications.js';

export const PASSWORD_RESET_SUCCESS_MESSAGE =
  'If an account matches, a Branch Manager or Operating Manager was notified. They will reset the password and contact you. Return to sign in after they update yours.';

const COOLDOWN_MINUTES = 15;
const EMPLOYEE_ROLE_SLUGS = new Set([
  'branch_manager',
  'collector',
  'sales_staff',
  'inventory_staff',
  'operating_manager',
  'super_admin',
]);

function displayName(row) {
  return String(row?.full_name || '').trim()
    || [row?.first_name, row?.last_name].filter(Boolean).join(' ').trim()
    || row?.email
    || row?.username
    || 'Account';
}

/**
 * Lookup Active users by username, email, or employee_id (case-insensitive).
 */
export async function findUserForPasswordReset(pool, identifier) {
  const raw = String(identifier || '').trim();
  if (!raw || raw.length > 255) return null;

  const result = await pool.query(
    `SELECT u.id AS user_id,
            u.branch_id,
            u.email,
            u.username,
            u.employee_id,
            u.first_name,
            u.last_name,
            u.full_name,
            u.status,
            r.slug AS role_slug,
            r.role_name,
            c.customer_id
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
       LEFT JOIN customers c ON c.user_id = u.id
      WHERE u.status = 'Active'
        AND (
          LOWER(TRIM(COALESCE(u.email, ''))) = LOWER($1)
          OR LOWER(TRIM(COALESCE(u.username, ''))) = LOWER($1)
          OR LOWER(TRIM(COALESCE(u.employee_id, ''))) = LOWER($1)
        )
      ORDER BY u.id
      LIMIT 1`,
    [raw]
  );
  return result.rows[0] || null;
}

export async function hasRecentPendingRequest(pool, identifier) {
  const raw = String(identifier || '').trim().toLowerCase();
  if (!raw) return false;
  const result = await pool.query(
    `SELECT 1
       FROM password_reset_requests
      WHERE LOWER(identifier_raw) = $1
        AND status = 'pending'
        AND created_at > NOW() - ($2 || ' minutes')::interval
      LIMIT 1`,
    [raw, String(COOLDOWN_MINUTES)]
  );
  return result.rows.length > 0;
}

function accountKindForUser(user) {
  if (!user) return 'unknown';
  if (user.role_slug === 'customer' || user.customer_id != null) return 'customer';
  if (EMPLOYEE_ROLE_SLUGS.has(user.role_slug)) return 'employee';
  return 'unknown';
}

async function notifyManagers(pool, {
  branchId,
  title,
  message,
  relatedEntity,
  relatedId,
}) {
  const recipients = await pool.query(
    `SELECT DISTINCT u.id
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
      WHERE u.status = 'Active'
        AND (
          r.slug = 'operating_manager'
          OR (r.slug = 'branch_manager' AND ($1::int IS NOT NULL AND u.branch_id = $1))
        )`,
    [branchId ?? null]
  );

  await Promise.all(
    recipients.rows.map((row) =>
      insertUserNotification(pool, {
        userId: row.id,
        title,
        message,
        category: 'Account',
        relatedEntity,
        relatedId,
        priority: 'urgent',
      })
    )
  );
}

/**
 * Create a password reset request and notify OM + branch BM when a user matches.
 * Always safe to call; returns whether managers were notified.
 */
export async function createPasswordResetRequest(pool, {
  identifier,
  contactNote = null,
}) {
  const identifierRaw = String(identifier || '').trim().slice(0, 255);
  const note = contactNote == null || contactNote === ''
    ? null
    : String(contactNote).trim().slice(0, 500);

  if (!identifierRaw) {
    return { ok: false, status: 400, message: 'Enter your username, email, or employee ID.' };
  }

  if (await hasRecentPendingRequest(pool, identifierRaw)) {
    return { ok: true, notified: false, throttled: true };
  }

  const user = await findUserForPasswordReset(pool, identifierRaw);
  const kind = accountKindForUser(user);

  const insert = await pool.query(
    `INSERT INTO password_reset_requests (
       identifier_raw, matched_user_id, account_kind, branch_id, contact_note, status
     ) VALUES ($1, $2, $3, $4, $5, 'pending')
     RETURNING id`,
    [
      identifierRaw,
      user?.user_id ?? null,
      kind,
      user?.branch_id ?? null,
      note,
    ]
  );
  const requestId = insert.rows[0].id;

  if (!user) {
    return { ok: true, notified: false, requestId, accountKind: 'unknown' };
  }

  const name = displayName(user);
  const idHint = user.employee_id || user.email || user.username || identifierRaw;
  const noteSuffix = note ? ` Contact note: ${note}` : '';

  if (kind === 'customer' && user.customer_id != null) {
    await notifyManagers(pool, {
      branchId: user.branch_id,
      title: 'Password reset requested',
      message: `${name} (customer portal, ${idHint}) requested a password reset. Open the customer profile and issue a temporary portal password, then hand it over securely.${noteSuffix}`,
      relatedEntity: 'customer',
      relatedId: user.customer_id,
    });
  } else {
    await notifyManagers(pool, {
      branchId: user.branch_id,
      title: 'Password reset requested',
      message: `${name} (${idHint}) requested a password reset. Open User Management and issue a temporary password, then hand it over securely.${noteSuffix}`,
      relatedEntity: 'user',
      relatedId: user.user_id,
    });
  }

  return {
    ok: true,
    notified: true,
    requestId,
    accountKind: kind,
    matchedUserId: user.user_id,
  };
}

/** Mark open pending requests for a user as fulfilled. */
export async function fulfillPasswordResetRequestsForUser(pool, {
  userId,
  fulfilledBy,
}) {
  if (userId == null) return 0;
  const result = await pool.query(
    `UPDATE password_reset_requests
        SET status = 'fulfilled',
            fulfilled_at = NOW(),
            fulfilled_by = $2
      WHERE matched_user_id = $1
        AND status = 'pending'`,
    [userId, fulfilledBy ?? null]
  );
  return result.rowCount || 0;
}
