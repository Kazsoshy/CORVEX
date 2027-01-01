import express from 'express';
import bcrypt from 'bcryptjs';
import { issueSessionToken, requireAuth } from '../middleware/auth.js';
import { activatePortalAccount, hashPortalToken, isCustomerDefaultPassword } from '../lib/customerPortal.js';
import {
  avatarContentType,
  deleteAvatarFile,
  detectAvatarImage,
  readAvatarFile,
  saveAvatarFile,
} from '../lib/avatars.js';
import { recordAuthFailureEvent } from '../lib/security/detectors.js';
import { inspectUpload } from '../lib/security/malwareScanner.js';
import { AUDIT_STATUS, writeAuditLog, clientIp as auditClientIp } from '../lib/auditLog.js';
import { resolvePermissionCodes } from '../lib/permissions.js';
import { getMaintenanceState, sendMaintenanceUnavailable } from '../lib/maintenanceMode.js';
import {
  createPasswordResetRequest,
  PASSWORD_RESET_SUCCESS_MESSAGE,
} from '../lib/passwordResetRequests.js';
import {
  isTurnstileEnabled,
  getTurnstileSiteKey,
  verifyTurnstileToken,
} from '../lib/turnstile.js';

const router = express.Router();

// GET /api/auth/public-config — non-secret flags for the login screen (Turnstile site key).
router.get('/public-config', (_req, res) => {
  const enabled = isTurnstileEnabled();
  return res.status(200).json({
    success: true,
    data: {
      turnstile: {
        enabled,
        siteKey: enabled ? getTurnstileSiteKey() : null,
      },
    },
  });
});

/** Unknown-email attempts still tracked in-memory by IP+email */
const loginAttempts = new Map();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_MAX_ATTEMPTS = 5;
export const LOCKOUT_MINUTES = 15;

/** Public forgot-password throttle by IP (DB also cooldowns by identifier). */
const passwordResetAttempts = new Map();
const PASSWORD_RESET_WINDOW_MS = 15 * 60 * 1000;
const PASSWORD_RESET_MAX_ATTEMPTS = 8;

function clientAddress(req) {
  return auditClientIp(req);
}

function attemptKey(address, email) {
  return `${address}|${String(email || '').toLowerCase().trim()}`;
}

function tooManyAttempts(key) {
  const now = Date.now();
  const recent = (loginAttempts.get(key) || []).filter((stamp) => now - stamp < LOGIN_WINDOW_MS);
  loginAttempts.set(key, recent);
  return recent.length >= LOGIN_MAX_ATTEMPTS;
}

function recordAttempt(key) {
  const now = Date.now();
  const recent = (loginAttempts.get(key) || []).filter((stamp) => now - stamp < LOGIN_WINDOW_MS);
  recent.push(now);
  loginAttempts.set(key, recent);
  return recent.length;
}

function attemptNotice(attemptCount) {
  const remaining = LOGIN_MAX_ATTEMPTS - attemptCount;
  if (remaining <= 0) {
    return `Too many login attempts for this account. Try again in ${LOCKOUT_MINUTES} minutes.`;
  }
  const attemptsLabel = remaining === 1 ? '1 attempt' : `${remaining} attempts`;
  return `${attemptsLabel} remaining before this account is locked for ${LOCKOUT_MINUTES} minutes.`;
}

async function registerFailedLogin(pool, {
  user = null,
  email,
  ip,
  reason,
  activity = 'Failed Login',
  status = AUDIT_STATUS.FAILED_LOGIN,
}) {
  let attemptCount = user ? Number(user.failed_login_count || 0) + 1 : null;
  let locked = false;

  if (user) {
    const result = await pool.query(
      `UPDATE users
       SET failed_login_count = failed_login_count + 1,
           login_locked_until = CASE
             WHEN failed_login_count + 1 >= $2 THEN NOW() + ($3 || ' minutes')::interval
             ELSE login_locked_until
           END,
           updated_at = NOW()
       WHERE id = $1
       RETURNING failed_login_count, login_locked_until`,
      [user.id, LOGIN_MAX_ATTEMPTS, String(LOCKOUT_MINUTES)]
    );
    attemptCount = result.rows[0]?.failed_login_count ?? attemptCount;
    locked = result.rows[0]?.login_locked_until != null
      && new Date(result.rows[0].login_locked_until).getTime() > Date.now();
  }

  await writeAuditLog(pool, {
    userId: user?.id ?? null,
    userName: user?.full_name || email || 'Unknown',
    roleName: user?.role_name || null,
    module: 'Authentication',
    activity,
    action: activity,
    description: `${reason}. Attempt ${attemptCount ?? 'n/a'} of ${LOGIN_MAX_ATTEMPTS}.`,
    status,
    ipAddress: ip,
    affectedRecord: email || null,
  });

  if (locked && user) {
    await writeAuditLog(pool, {
      userId: user.id,
      userName: user.full_name,
      roleName: user.role_name,
      module: 'Authentication',
      activity: 'Account Locked',
      action: 'Account Locked',
      description: `Account locked after ${LOGIN_MAX_ATTEMPTS} consecutive failed login attempts. Unlocks after ${LOCKOUT_MINUTES} minutes or admin unlock.`,
      status: AUDIT_STATUS.ACCOUNT_LOCKED,
      ipAddress: ip,
      affectedRecord: `user:${user.id}`,
    });
  }

  try {
    await recordAuthFailureEvent(pool, {
      userId: user?.id ?? null,
      userName: user?.full_name || email,
      email,
      ip,
      reason,
      attemptCount,
      locked,
    });
  } catch (_) { /* non-blocking */ }

  return { attemptCount: attemptCount ?? 0, locked };
}

// POST /api/auth/password-reset-request  { identifier, contactNote? }
// Public: creates an in-app request and notifies OM/BM. Never reveals whether the account exists.
router.post('/password-reset-request', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const ip = clientAddress(req);
    const now = Date.now();
    const recent = (passwordResetAttempts.get(ip) || []).filter((stamp) => now - stamp < PASSWORD_RESET_WINDOW_MS);
    if (recent.length >= PASSWORD_RESET_MAX_ATTEMPTS) {
      return res.status(429).json({
        success: false,
        message: 'Too many password reset requests from this network. Try again in a few minutes.',
      });
    }
    recent.push(now);
    passwordResetAttempts.set(ip, recent);

    const turnstile = await verifyTurnstileToken(
      req.body?.turnstileToken ?? req.body?.turnstile_token,
      ip,
    );
    if (!turnstile.ok) {
      return res.status(400).json({ success: false, message: turnstile.message });
    }

    const identifier = req.body?.identifier ?? req.body?.email ?? req.body?.username;
    const contactNote = req.body?.contactNote ?? req.body?.contact_note ?? null;
    const outcome = await createPasswordResetRequest(pool, { identifier, contactNote });

    if (!outcome.ok) {
      return res.status(outcome.status || 400).json({
        success: false,
        message: outcome.message || 'Unable to submit password reset request.',
      });
    }

    await writeAuditLog(pool, {
      userId: outcome.matchedUserId ?? null,
      userName: String(identifier || '').trim() || 'Unknown',
      roleName: null,
      module: 'Authentication',
      activity: 'Password Reset Requested',
      action: 'Password Reset Requested',
      description: outcome.notified
        ? `Password reset requested for matched ${outcome.accountKind || 'account'} (request #${outcome.requestId}). Managers notified.`
        : outcome.throttled
          ? 'Password reset request throttled (recent pending request for same identifier).'
          : `Password reset requested with no matched Active account (request #${outcome.requestId || 'n/a'}).`,
      status: AUDIT_STATUS.SUCCESS,
      ipAddress: ip,
      affectedRecord: outcome.matchedUserId ? `user:${outcome.matchedUserId}` : null,
    }).catch(() => {});

    return res.status(200).json({
      success: true,
      message: PASSWORD_RESET_SUCCESS_MESSAGE,
    });
  } catch (err) {
    console.error('[Auth] POST /password-reset-request error:', err.message);
    return res.status(500).json({ success: false, message: 'Unable to submit password reset request.' });
  }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  const { email, password } = req.body;
  const turnstileToken = req.body?.turnstileToken ?? req.body?.turnstile_token;

  if (!email || !password) {
    return res.status(400).json({
      success: false,
      message: 'Email and password are required.',
    });
  }

  const ip = clientAddress(req);
  const attempt = attemptKey(ip, email);

  try {
    const pool = req.app.locals.pool;

    const turnstile = await verifyTurnstileToken(turnstileToken, ip);
    if (!turnstile.ok) {
      return res.status(400).json({ success: false, message: turnstile.message });
    }

    // Fetch user with role info + lockout fields
    const result = await pool.query(
      `SELECT
         u.id,
         u.first_name,
         u.last_name,
         u.email,
         u.password_hash,
         u.status,
         u.avatar_file,
         u.created_at,
         COALESCE(u.failed_login_count, 0) AS failed_login_count,
         u.login_locked_until,
         COALESCE(u.must_change_password, FALSE) AS must_change_password,
         r.role_id,
         r.role_name,
         r.slug AS role_slug,
         b.id AS branch_id,
         b.name AS branch_name,
         u.full_name,
         c.customer_id,
         c.customer_code
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
       LEFT JOIN branches b ON b.id = u.branch_id
       LEFT JOIN customers c ON c.user_id = u.id
       WHERE LOWER(u.email) = $1`,
      [email.toLowerCase().trim()]
    );

    if (result.rows.length === 0) {
      const attemptCount = recordAttempt(attempt);
      await writeAuditLog(pool, {
        userId: null,
        userName: email,
        module: 'Authentication',
        activity: 'Failed Login',
        action: 'Failed Login',
        description: `Failed login for unknown or invalid account (${email}).`,
        status: AUDIT_STATUS.FAILED_LOGIN,
        ipAddress: ip,
        affectedRecord: email,
      });
      if (tooManyAttempts(attempt)) {
        await writeAuditLog(pool, {
          userId: null,
          userName: email,
          module: 'Authentication',
          activity: 'Account Locked',
          action: 'Account Locked',
          description: `Temporary lockout after ${LOGIN_MAX_ATTEMPTS} failed attempts for ${email}.`,
          status: AUDIT_STATUS.ACCOUNT_LOCKED,
          ipAddress: ip,
          affectedRecord: email,
        });
      }
      return res.status(401).json({
        success: false,
        message: `Invalid email or password. ${attemptNotice(attemptCount)}`,
        attemptsRemaining: Math.max(0, LOGIN_MAX_ATTEMPTS - attemptCount),
      });
    }

    const user = result.rows[0];

    // Active lockout blocks authentication until unlock time or admin unlock
    if (user.login_locked_until && new Date(user.login_locked_until).getTime() > Date.now()) {
      await writeAuditLog(pool, {
        userId: user.id,
        userName: user.full_name,
        roleName: user.role_name,
        module: 'Authentication',
        activity: 'Unauthorized Access Attempt',
        action: 'Unauthorized Access Attempt',
        description: `Login blocked while account is locked until ${new Date(user.login_locked_until).toISOString()}.`,
        status: AUDIT_STATUS.UNAUTHORIZED,
        ipAddress: ip,
        affectedRecord: `user:${user.id}`,
      });
      return res.status(429).json({
        success: false,
        message: `Account is locked due to too many failed login attempts. Try again after ${LOCKOUT_MINUTES} minutes or contact an administrator.`,
        attemptsRemaining: 0,
      });
    }

    if (user.status === 'Invited') {
      const { attemptCount } = await registerFailedLogin(pool, {
        user, email, ip, reason: 'Portal account not activated',
      });
      return res.status(403).json({
        success: false,
        message: `Your portal account is not activated yet. Ask your sales agent to create the login from the customer profile. ${attemptNotice(attemptCount)}`,
        attemptsRemaining: Math.max(0, LOGIN_MAX_ATTEMPTS - attemptCount),
      });
    }

    if (user.status !== 'Active') {
      const { attemptCount } = await registerFailedLogin(pool, {
        user,
        email,
        ip,
        reason: `Login denied for non-active account (status: ${user.status})`,
        activity: 'Unauthorized Access Attempt',
        status: AUDIT_STATUS.UNAUTHORIZED,
      });
      return res.status(401).json({
        success: false,
        message: `Invalid email or password. ${attemptNotice(attemptCount)}`,
        attemptsRemaining: Math.max(0, LOGIN_MAX_ATTEMPTS - attemptCount),
      });
    }

    // Verify password
    const isValid = await bcrypt.compare(password, user.password_hash);
    if (!isValid) {
      const { attemptCount, locked } = await registerFailedLogin(pool, {
        user, email, ip, reason: 'Invalid password',
      });
      return res.status(locked ? 429 : 401).json({
        success: false,
        message: locked
          ? `Account locked after ${LOGIN_MAX_ATTEMPTS} failed login attempts. Try again in ${LOCKOUT_MINUTES} minutes.`
          : `Invalid email or password. ${attemptNotice(attemptCount)}`,
        attemptsRemaining: Math.max(0, LOGIN_MAX_ATTEMPTS - attemptCount),
      });
    }

    loginAttempts.delete(attempt);

    // During maintenance mode, only Super Admin accounts may sign in.
    if (user.role_slug !== 'super_admin') {
      const maintenance = await getMaintenanceState(pool);
      if (maintenance.enabled) {
        return sendMaintenanceUnavailable(res, maintenance);
      }
    }

    await pool.query(
      `UPDATE users
       SET last_login = NOW(),
           failed_login_count = 0,
           login_locked_until = NULL,
           updated_at = NOW()
       WHERE id = $1`,
      [user.id]
    );

    await writeAuditLog(pool, {
      userId: user.id,
      userName: user.full_name,
      roleName: user.role_name,
      module: 'Authentication',
      activity: 'Successful Login',
      action: 'Successful Login',
      description: `User signed in successfully as ${user.role_name}.`,
      status: AUDIT_STATUS.SUCCESSFUL_LOGIN,
      ipAddress: ip,
      affectedRecord: `user:${user.id}`,
    });

    let permissions = [];
    try {
      const codes = await resolvePermissionCodes(pool, {
        userId: user.id,
        roleId: user.role_id,
        roleSlug: user.role_slug,
      });
      permissions = [...codes];
    } catch (permErr) {
      console.error('[Auth] Login permission resolve error:', permErr.message);
    }

    // Return user info (never return password)
    return res.status(200).json({
      success: true,
      message: 'Login successful.',
      token: issueSessionToken(user.id),
      user: {
        id:             user.id,
        fullName:       user.full_name,
        email:          user.email,
        status:         user.status,
        role: {
          id:   user.role_id,
          name: user.role_name,
          slug: user.role_slug,
        },
        branch: user.branch_id ? {
          id:   user.branch_id,
          name: user.branch_name,
        } : null,
        customerId: user.customer_id ?? null,
        customerCode: user.customer_code ?? null,
        hasAvatar: Boolean(user.avatar_file),
        mustChangePassword: Boolean(user.must_change_password),
        permissions,
      },
    });
  } catch (err) {
    console.error('[Auth] Login error:', err.message);
    return res.status(500).json({ success: false, message: 'Internal server error.' });
  }
});

router.post('/touch', requireAuth, (req, res) => {
  // Explicit user activity ping — refresh last-activity on the sliding session.
  res.setHeader(
    'X-Session-Token',
    issueSessionToken(req.currentUser.id, req.currentUser.tokenIat || Date.now(), Date.now())
  );
  res.json({ success: true });
});

router.get('/portal/invitation/:token', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const maintenance = await getMaintenanceState(pool);
    if (maintenance.enabled) {
      return sendMaintenanceUnavailable(res, maintenance);
    }
    const tokenHash = hashPortalToken(req.params.token);
    const result = await pool.query(
      `SELECT i.expires_at, i.activated_at, c.customer_code, c.first_name, c.last_name, u.email
       FROM customer_portal_invitations i
       JOIN customers c ON c.customer_id = i.customer_id
       JOIN users u ON u.id = i.user_id
       WHERE i.token_hash = $1`,
      [tokenHash]
    );
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Invalid activation link.' });
    }
    const row = result.rows[0];
    if (row.activated_at) {
      return res.status(400).json({ success: false, message: 'This account is already activated. Please log in.' });
    }
    if (new Date(row.expires_at) < new Date()) {
      return res.status(400).json({ success: false, message: 'This activation link has expired.' });
    }
    return res.status(200).json({
      success: true,
      data: {
        email: row.email,
        customerCode: row.customer_code,
        customerName: `${row.first_name} ${row.last_name}`.trim(),
        expiresAt: row.expires_at,
      },
    });
  } catch (err) {
    console.error('[Auth] GET /portal/invitation error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to validate invitation.' });
  }
});

router.post('/portal/activate', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const maintenance = await getMaintenanceState(pool);
    if (maintenance.enabled) {
      return sendMaintenanceUnavailable(res, maintenance);
    }
    const { token, password, confirm_password } = req.body;
    if (confirm_password !== undefined && password !== confirm_password) {
      return res.status(400).json({ success: false, message: 'Passwords do not match.' });
    }
    const outcome = await activatePortalAccount(pool, { token, password });
    if (!outcome.ok) {
      return res.status(outcome.status || 400).json({ success: false, message: outcome.message });
    }
    await writeAuditLog(pool, {
      userId: null,
      userName: outcome.email,
      module: 'Authentication',
      activity: 'Customer Account Activation',
      action: 'Activate Customer Account',
      description: `Customer #${outcome.customerId} activated the portal login for ${outcome.email}.`,
      status: AUDIT_STATUS.SUCCESS,
      ipAddress: auditClientIp(req),
      affectedRecord: `customer:${outcome.customerId}`,
    });
    return res.status(200).json({
      success: true,
      message: 'Account activated. You can now log in with your email and password.',
      data: { email: outcome.email, customerId: outcome.customerId },
    });
  } catch (err) {
    console.error('[Auth] POST /portal/activate error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to activate account.' });
  }
});

const PROFILE_SELECT = `
  SELECT
    u.id AS user_id,
    u.branch_id,
    u.role_id,
    u.first_name,
    u.middle_name,
    u.last_name,
    u.full_name,
    u.email,
    u.phone,
    u.status,
    u.created_at,
    u.updated_at,
    u.last_login,
    u.avatar_file,
    COALESCE(u.must_change_password, FALSE) AS must_change_password,
    r.role_name,
    r.slug AS role_slug,
    b.name AS branch_name
  FROM users u
  JOIN roles r ON r.role_id = u.role_id
  LEFT JOIN branches b ON b.id = u.branch_id
  WHERE u.id = $1
`;

function formatProfileRow(row) {
  const fullName = (
    row.full_name
    || [row.first_name, row.middle_name, row.last_name].filter(Boolean).join(' ')
  ).replace(/\s+/g, ' ').trim();
  return {
    user_id: row.user_id,
    first_name: row.first_name,
    middle_name: row.middle_name || null,
    last_name: row.last_name,
    full_name: fullName || null,
    email: row.email,
    phone: row.phone || null,
    status: row.status,
    created_at: row.created_at || null,
    updated_at: row.updated_at || null,
    last_login: row.last_login || null,
    has_avatar: Boolean(row.avatar_file),
    must_change_password: Boolean(row.must_change_password),
    role: { id: row.role_id, name: row.role_name, slug: row.role_slug },
    branch: row.branch_id ? { id: row.branch_id, name: row.branch_name } : null,
  };
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());
}

// GET /api/auth/me — current user profile (including phone + permissions)
router.get('/me', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const userId = req.currentUser.id;
    const result = await pool.query(PROFILE_SELECT, [userId]);
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }
    const profile = formatProfileRow(result.rows[0]);
    let permissions = [];
    try {
      const codes = req.currentUser.permissionCodes instanceof Set
        ? req.currentUser.permissionCodes
        : await resolvePermissionCodes(pool, {
          userId,
          roleId: result.rows[0].role_id,
          roleSlug: result.rows[0].role_slug,
        });
      permissions = [...codes];
    } catch (permErr) {
      console.error('[Auth] GET /me permission resolve error:', permErr.message);
    }
    return res.status(200).json({
      success: true,
      data: {
        ...profile,
        permissions,
      },
    });
  } catch (err) {
    console.error('[Auth] GET /me error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load profile.' });
  }
});

// GET /api/auth/permissions — refresh effective permission codes for the session
router.get('/permissions', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const codes = await resolvePermissionCodes(pool, {
      userId: req.currentUser.id,
      roleId: req.currentUser.roleId,
      roleSlug: req.currentUser.roleSlug,
    });
    return res.status(200).json({
      success: true,
      data: { permissions: [...codes] },
    });
  } catch (err) {
    console.error('[Auth] GET /permissions error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load permissions.' });
  }
});

function readAvatarBody(req, res, next) {
  express.raw({ type: () => true, limit: '2mb' })(req, res, (error) => {
    if (!error) return next();
    if (error.status === 413 || error.type === 'entity.too.large') {
      return res.status(413).json({ success: false, message: 'Photo must be 2 MB or smaller.' });
    }
    return next(error);
  });
}

function sanitizeUserPreferences(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  try {
    return JSON.parse(JSON.stringify(raw));
  } catch {
    return null;
  }
}

// GET /api/auth/me/preferences — signed-in user's UI preferences only
router.get('/me/preferences', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const result = await pool.query(
      `SELECT preferences FROM users WHERE id = $1`,
      [req.currentUser.id]
    );
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }
    return res.status(200).json({
      success: true,
      data: result.rows[0].preferences || null,
    });
  } catch (err) {
    console.error('[Auth] GET /me/preferences error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load preferences.' });
  }
});

// PUT /api/auth/me/preferences — save UI preferences for the signed-in user only
router.put('/me/preferences', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const preferences = sanitizeUserPreferences(req.body?.preferences ?? req.body);
    if (!preferences) {
      return res.status(400).json({ success: false, message: 'Preferences payload is required.' });
    }
    const result = await pool.query(
      `UPDATE users
          SET preferences = $1::jsonb,
              updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
      RETURNING preferences`,
      [JSON.stringify(preferences), req.currentUser.id]
    );
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }
    return res.status(200).json({
      success: true,
      data: result.rows[0].preferences || preferences,
      message: 'Preferences saved.',
    });
  } catch (err) {
    console.error('[Auth] PUT /me/preferences error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to save preferences.' });
  }
});

// GET /api/auth/me/avatar — the signed-in user's profile photo
router.get('/me/avatar', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const result = await pool.query(`SELECT avatar_file FROM users WHERE id = $1`, [req.currentUser.id]);
    const fileName = result.rows[0]?.avatar_file;
    const file = fileName ? await readAvatarFile(fileName) : null;
    if (!file) return res.status(404).json({ success: false, message: 'No profile photo.' });
    res.set('Content-Type', avatarContentType(fileName));
    res.set('Cache-Control', 'private, no-store');
    return res.status(200).send(file);
  } catch (err) {
    console.error('[Auth] GET /me/avatar error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load profile photo.' });
  }
});

// POST /api/auth/me/avatar — store a JPG, PNG, or WebP for the signed-in user
router.post('/me/avatar', requireAuth, readAvatarBody, async (req, res) => {
  try {
    const detected = detectAvatarImage(req.body);
    if (!detected) {
      return res.status(400).json({
        success: false,
        message: 'Choose a JPG, PNG, or WebP image up to 2 MB.',
      });
    }
    const pool = req.app.locals.pool;
    const userId = req.currentUser.id;
    try {
      const scan = await inspectUpload(pool, req.body, {
        fileName: `avatar-${userId}.${detected.ext}`,
        mime: detected.mime,
        userId,
        userName: req.currentUser.fullName || req.currentUser.email || null,
        sourceIp: clientAddress(req),
      });
      if (!scan.clean) {
        return res.status(400).json({
          success: false,
          message: 'Upload blocked: malware or suspicious content detected. File quarantined for review.',
        });
      }
    } catch (scanErr) {
      console.error('[Auth] avatar malware scan failed:', scanErr.message);
    }
    const fileName = await saveAvatarFile(userId, req.body, detected.ext);
    await pool.query(
      `UPDATE users SET avatar_file = $1, updated_at = NOW() WHERE id = $2`,
      [fileName, userId]
    );
    const result = await pool.query(PROFILE_SELECT, [userId]);
    return res.status(200).json({
      success: true,
      message: 'Profile photo updated.',
      data: formatProfileRow(result.rows[0]),
    });
  } catch (err) {
    console.error('[Auth] POST /me/avatar error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to save profile photo.' });
  }
});

// DELETE /api/auth/me/avatar — remove the signed-in user's profile photo
router.delete('/me/avatar', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const userId = req.currentUser.id;
    const current = await pool.query(`SELECT avatar_file FROM users WHERE id = $1`, [userId]);
    if (!current.rows.length) return res.status(404).json({ success: false, message: 'User not found.' });
    await deleteAvatarFile(current.rows[0].avatar_file);
    await pool.query(`UPDATE users SET avatar_file = NULL, updated_at = NOW() WHERE id = $1`, [userId]);
    const result = await pool.query(PROFILE_SELECT, [userId]);
    return res.status(200).json({
      success: true,
      message: 'Profile photo removed.',
      data: formatProfileRow(result.rows[0]),
    });
  } catch (err) {
    console.error('[Auth] DELETE /me/avatar error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to remove profile photo.' });
  }
});

// PUT /api/auth/me — update own profile (name, email, phone) and/or password
router.put('/me', requireAuth, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const userId = req.currentUser.id;
    const {
      first_name,
      middle_name,
      last_name,
      email,
      phone,
      password,
      new_password,
      confirm_password,
      current_password,
    } = req.body;

    const nextPassword = password ?? new_password;
    const updates = [];
    const params = [];
    let pIdx = 1;
    let changingPassword = false;
    let changingIdentity = false;

    const currentResult = await pool.query(
      `SELECT id, first_name, middle_name, last_name, email, phone, password_hash,
              COALESCE(must_change_password, FALSE) AS must_change_password
       FROM users WHERE id = $1`,
      [userId]
    );
    if (!currentResult.rows.length) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }
    const current = currentResult.rows[0];
    const hasNewPassword = nextPassword !== undefined && nextPassword !== null && String(nextPassword).length > 0;
    if (current.must_change_password) {
      if (!hasNewPassword || [first_name, middle_name, last_name, email, phone].some((v) => v !== undefined)) {
        return res.status(403).json({
          success: false,
          code: 'PASSWORD_CHANGE_REQUIRED',
          message: 'Change your temporary password before updating anything else.',
        });
      }
      if (String(current_password || '') === String(nextPassword)) {
        return res.status(400).json({
          success: false,
          message: 'Choose a new password that is different from your temporary password.',
        });
      }
      if (!confirm_password) {
        return res.status(400).json({
          success: false,
          message: 'Confirm the new password.',
        });
      }
    }

    if (first_name !== undefined) {
      const value = String(first_name || '').trim();
      if (!value) {
        return res.status(400).json({ success: false, message: 'First name is required.' });
      }
      updates.push(`first_name = $${pIdx++}`);
      params.push(value);
      changingIdentity = true;
    }
    if (middle_name !== undefined) {
      updates.push(`middle_name = $${pIdx++}`);
      params.push(middle_name ? String(middle_name).trim() : null);
      changingIdentity = true;
    }
    if (last_name !== undefined) {
      const value = String(last_name || '').trim();
      if (!value) {
        return res.status(400).json({ success: false, message: 'Last name is required.' });
      }
      updates.push(`last_name = $${pIdx++}`);
      params.push(value);
      changingIdentity = true;
    }
    if (email !== undefined) {
      const value = String(email || '').toLowerCase().trim();
      if (!value || !isValidEmail(value)) {
        return res.status(400).json({ success: false, message: 'Enter a valid email address.' });
      }
      if (value !== String(current.email || '').toLowerCase()) {
        const dup = await pool.query(
          `SELECT id FROM users WHERE LOWER(email) = LOWER($1) AND id <> $2 LIMIT 1`,
          [value, userId]
        );
        if (dup.rows.length) {
          return res.status(409).json({ success: false, message: 'Email already in use.' });
        }
      }
      updates.push(`email = $${pIdx++}`);
      params.push(value);
    }
    if (phone !== undefined) {
      updates.push(`phone = $${pIdx++}`);
      params.push(phone ? String(phone).trim() : null);
    }

    if (nextPassword !== undefined && nextPassword !== null && String(nextPassword).length > 0) {
      changingPassword = true;
      if (!current_password) {
        return res.status(400).json({
          success: false,
          message: 'Current password is required to set a new password.',
        });
      }
      const matches = await bcrypt.compare(String(current_password), current.password_hash);
      if (!matches) {
        return res.status(401).json({ success: false, message: 'Current password is incorrect.' });
      }
      if (String(nextPassword).length < 8) {
        return res.status(400).json({ success: false, message: 'Password must be at least 8 characters.' });
      }
      if (confirm_password === undefined || confirm_password === null || String(confirm_password) === '') {
        return res.status(400).json({ success: false, message: 'Confirm the new password.' });
      }
      if (String(confirm_password) !== String(nextPassword)) {
        return res.status(400).json({ success: false, message: 'New password and confirmation do not match.' });
      }
      if (isCustomerDefaultPassword(nextPassword)) {
        return res.status(400).json({
          success: false,
          message: 'Choose a password other than the default login password.',
        });
      }
      const hash = await bcrypt.hash(String(nextPassword), 12);
      updates.push(`password_hash = $${pIdx++}`);
      params.push(hash);
      updates.push('must_change_password = FALSE');
    }

    if (!updates.length) {
      return res.status(400).json({ success: false, message: 'No fields to update.' });
    }

    params.push(userId);
    await pool.query(
      `UPDATE users SET ${updates.join(', ')}, updated_at = NOW() WHERE id = $${pIdx}`,
      params
    );

    if (changingPassword) {
      await writeAuditLog(pool, {
        req,
        module: 'Authentication',
        activity: 'Password Changed',
        action: 'Password Changed',
        description: current.must_change_password
          ? 'User replaced their temporary password (required password change completed).'
          : 'User changed their account password.',
        status: AUDIT_STATUS.PASSWORD_CHANGED,
        affectedRecord: `user:${userId}`,
      });
    } else if (changingIdentity || email !== undefined || phone !== undefined) {
      await writeAuditLog(pool, {
        req,
        module: 'Authentication',
        activity: 'Profile Updated',
        action: 'Profile Updated',
        description: 'User updated profile details.',
        status: AUDIT_STATUS.UPDATED,
        affectedRecord: `user:${userId}`,
      });
    }

    const result = await pool.query(PROFILE_SELECT, [userId]);
    return res.status(200).json({
      success: true,
      message: changingPassword && updates.length === 1
        ? 'Password updated.'
        : changingPassword
          ? 'Profile and password updated.'
          : 'Profile updated.',
      data: formatProfileRow(result.rows[0]),
    });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ success: false, message: 'Email already in use.' });
    }
    console.error('[Auth] PUT /me error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update profile.' });
  }
});

// POST /api/auth/logout — record logout (client discards token)
router.post('/logout', requireAuth, async (req, res) => {
  try {
    await writeAuditLog(req.app.locals.pool, {
      req,
      module: 'Authentication',
      activity: 'Logout',
      action: 'Logout',
      description: 'User signed out.',
      status: AUDIT_STATUS.LOGOUT,
      affectedRecord: `user:${req.currentUser.id}`,
    });
    return res.status(200).json({ success: true, message: 'Logged out.' });
  } catch (err) {
    console.error('[Auth] POST /logout error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to record logout.' });
  }
});

export default router;
