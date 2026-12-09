/**
 * CORVEX Auth Middleware
 *
 * requireAuth          — verifies a signed session token from Authorization.
 * requireBranchScope   — branch roles may only touch their own branch.
 * requireAssignedBranch — branch roles without a branch are rejected.
 * requireRole          — rejects callers whose role slug is not allowed.
 * requirePermission    — rejects callers missing a catalog permission code.
 * allowRolesOrPermission — role slug allowlist OR permission code.
 */

import crypto from 'crypto';
import { resolvePermissionCodes, userHasPermission } from '../lib/permissions.js';
import {
  getMaintenanceState,
  isMaintenanceExemptRequest,
  sendMaintenanceUnavailable,
} from '../lib/maintenanceMode.js';

export const SESSION_MAX_TTL_HOURS = 12;
export const SESSION_IDLE_TIMEOUT_MINUTES = 15;
export const SESSION_IDLE_GRACE_SECONDS = 30;

export const TOKEN_TTL_MS = SESSION_MAX_TTL_HOURS * 60 * 60 * 1000;
/** 15 minutes of inactivity + 30s client warning grace before hard reject. */
export const IDLE_TTL_MS =
  (SESSION_IDLE_TIMEOUT_MINUTES * 60 * 1000) + (SESSION_IDLE_GRACE_SECONDS * 1000);

export const UNSCOPED_ROLES = ['super_admin', 'operating_manager'];

export const ROLE_SETS = {
  org: ['super_admin', 'operating_manager'],
  userAdmin: ['super_admin', 'operating_manager'],
  roleAdmin: ['super_admin'],
  catalogRead: ['super_admin', 'operating_manager', 'branch_manager', 'inventory_staff', 'sales_staff'],
  catalogWrite: ['super_admin', 'operating_manager', 'inventory_staff'],
  /** Warehouse may read the company supplier directory; only OM/admin may mutate it. */
  suppliersRead: ['super_admin', 'operating_manager', 'inventory_staff', 'branch_manager'],
  suppliersWrite: ['super_admin', 'operating_manager'],
  /** @deprecated use suppliersRead / suppliersWrite */
  suppliers: ['super_admin', 'operating_manager', 'inventory_staff', 'branch_manager'],
  categoriesRead: ['super_admin', 'operating_manager', 'inventory_staff', 'branch_manager', 'sales_staff'],
  categoriesWrite: ['super_admin', 'operating_manager'],
  customerRead: ['super_admin', 'operating_manager', 'branch_manager', 'sales_staff', 'collector'],
  customerWrite: ['super_admin', 'operating_manager', 'branch_manager', 'sales_staff'],
  territoryRead: ['super_admin', 'operating_manager', 'branch_manager', 'sales_staff', 'collector'],
  territoryWrite: ['super_admin', 'operating_manager', 'branch_manager'],
  reportsBranch: ['super_admin', 'operating_manager', 'branch_manager', 'inventory_staff'],
  reportsOrg: ['super_admin', 'operating_manager'],
  // Customer payment ledger — not warehouse inventory access.
  // Collectors keep assigned-customer payment history; consolidated cross-branch is separate.
  creditHistory: ['super_admin', 'operating_manager', 'branch_manager', 'collector'],
  /** Consolidated cross-branch payment/credit verification (CONTRA-02 → BM + OM). */
  consolidatedCreditVerification: ['super_admin', 'operating_manager', 'branch_manager'],
  inventory: ['super_admin', 'operating_manager', 'branch_manager', 'inventory_staff'],
  branchOps: ['super_admin', 'operating_manager', 'branch_manager'],
  /** Branch goals (cash / sales per week or month) are set by the Branch Manager only; the OM reads them. */
  branchGoalWrite: ['branch_manager'],
  receipts: ['super_admin', 'operating_manager', 'branch_manager'],
  /** Reversing a confirmed collection is restricted; confirm/reject stay on branchOps. */
  collectionReverse: ['super_admin'],
  audit: ['super_admin', 'operating_manager'],
  branches: ['super_admin', 'operating_manager', 'branch_manager'],
  dashboardOrg: ['super_admin'],
  dashboardBranches: ['super_admin', 'operating_manager'],
  dashboardBranch: ['super_admin', 'operating_manager', 'branch_manager'],
};

export function canViewCustomerFinancialDetails(roleSlug) {
  // Sales needs invoice / payment history on customer Money + Log a Sale credit gates.
  return ['super_admin', 'operating_manager', 'branch_manager', 'collector', 'sales_staff'].includes(
    String(roleSlug || '')
  );
}

function authSecret() {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;
  if (!globalThis.__corvexAuthSecret) {
    globalThis.__corvexAuthSecret = crypto.randomBytes(32).toString('hex');
    console.warn('[Auth] AUTH_SECRET is not set. Issued sessions end when this process restarts.');
  }
  return globalThis.__corvexAuthSecret;
}

export function issueSessionToken(userId, issuedAt = Date.now(), lastActivity = Date.now()) {
  const now = Date.now();
  const iat = Number(issuedAt) || now;
  const la = Number(lastActivity) || now;
  const payload = Buffer.from(JSON.stringify({
    sub: Number(userId),
    iat,
    la,
    exp: iat + TOKEN_TTL_MS,
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', authSecret()).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

export function readSessionToken(header) {
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  const expected = crypto.createHmac('sha256', authSecret()).update(payload).digest('base64url');
  const actualBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return null;
  }
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const userId = Number(data?.sub);
    const iat = Number(data?.iat);
    const la = Number(data?.la);
    const exp = Number(data?.exp);
    if (!Number.isInteger(userId) || userId <= 0 || !iat || !la || !exp) return null;
    if (Date.now() > exp) return { error: 'expired' };
    if (Date.now() - la > IDLE_TTL_MS) return { error: 'idle' };
    return { userId, iat, la };
  } catch {
    return null;
  }
}

export function isUnscoped(user) {
  return Boolean(user && UNSCOPED_ROLES.includes(user.roleSlug));
}

export async function requireAuth(req, res, next) {
  if (req.currentUser) return next();

  const session = readSessionToken(req.headers.authorization);
  if (!session?.userId) {
    return res.status(401).json({
      success: false,
      message: session?.error === 'idle'
        ? 'Your session ended after 15 minutes of inactivity. Sign in again.'
        : 'Authentication required. No valid user session found.',
    });
  }
  const userId = session.userId;

  try {
    const pool = req.app.locals.pool;
    const result = await pool.query(
      `SELECT u.id, u.status, u.branch_id, u.email, u.role_id,
              COALESCE(NULLIF(TRIM(u.full_name), ''), TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), u.email) AS full_name,
              COALESCE(u.must_change_password, FALSE) AS must_change_password,
              u.session_revoked_at,
              r.slug AS role_slug,
              r.role_name
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
       WHERE u.id = $1`,
      [userId]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({ success: false, message: 'Authentication required. No valid user session found.' });
    }

    const user = result.rows[0];
    // 401 (not 403) so clients discard the token immediately.
    if (user.status !== 'Active') {
      return res.status(401).json({
        success: false,
        code: 'ACCOUNT_DISABLED',
        message: 'This account has been disabled. Contact your administrator.',
      });
    }
    if (user.session_revoked_at && session.iat < new Date(user.session_revoked_at).getTime()) {
      return res.status(401).json({
        success: false,
        code: 'SESSION_REVOKED',
        message: 'Your session was ended by an administrator. Sign in again.',
      });
    }
    if (user.must_change_password && !String(req.originalUrl || '').startsWith('/api/auth/')) {
      return res.status(403).json({
        success: false,
        code: 'PASSWORD_CHANGE_REQUIRED',
        message: 'You must change your temporary password before using CORVEX.',
      });
    }

    let permissionCodes = new Set();
    try {
      permissionCodes = await resolvePermissionCodes(pool, {
        userId: user.id,
        roleId: user.role_id,
        roleSlug: user.role_slug,
      });
    } catch (permErr) {
      console.error('[Auth Middleware] permission resolve error:', permErr.message);
    }

    req.currentUser = {
      id: user.id,
      email: user.email,
      fullName: user.full_name,
      roleSlug: user.role_slug,
      roleName: user.role_name,
      roleId: user.role_id,
      branchId: user.branch_id,
      permissionCodes,
      mustChangePassword: Boolean(user.must_change_password),
      tokenIat: session.iat,
      tokenLa: session.la,
    };

    // Enforce backend maintenance mode for all non-Super-Admin requests.
    if (!isMaintenanceExemptRequest(req)) {
      const maintenance = await getMaintenanceState(pool);
      if (maintenance.enabled) {
        return sendMaintenanceUnavailable(res, maintenance);
      }
    }

    // Preserve last-activity unless /auth/touch refreshes it — background API
    // calls must not reset the inactivity clock.
    res.setHeader('X-Session-Token', issueSessionToken(user.id, session.iat, session.la));
    next();
  } catch (err) {
    console.error('[Auth Middleware] requireAuth error:', err.message);
    return res.status(500).json({ success: false, message: 'Internal server error during auth.' });
  }
}

export function requireAssignedBranch(req, res, next) {
  const user = req.currentUser;
  if (!user) {
    return res.status(401).json({ success: false, message: 'Not authenticated.' });
  }
  if (isUnscoped(user)) return next();
  if (user.branchId == null) {
    return res.status(403).json({
      success: false,
      message: 'Access denied: no branch is assigned to this account.',
    });
  }
  next();
}

export function requireBranchScope(req, res, next) {
  const user = req.currentUser;
  if (!user) {
    return res.status(401).json({ success: false, message: 'Not authenticated.' });
  }
  if (isUnscoped(user)) return next();
  if (user.branchId == null) {
    return res.status(403).json({
      success: false,
      message: 'Access denied: no branch is assigned to this account.',
    });
  }

  const rawBranchId = req.query.branch_id
    ?? req.body?.branch_id
    ?? req.params.branch_id
    ?? null;
  const requestedBranchId = rawBranchId === null || rawBranchId === '' ? null : Number(rawBranchId);

  if (requestedBranchId !== null && (!Number.isFinite(requestedBranchId) || requestedBranchId !== Number(user.branchId))) {
    return res.status(403).json({
      success: false,
      message: 'Access denied: you can only access data for your assigned branch.',
    });
  }

  if (requestedBranchId === null) {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'DELETE') {
      req.query.branch_id = String(user.branchId);
    } else if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
      req.body.branch_id = user.branchId;
    }
  }

  next();
}

export function assertSameBranch(res, user, resourceBranchId) {
  if (isUnscoped(user)) return true;
  if (Number(resourceBranchId) !== Number(user.branchId)) {
    res.status(403).json({
      success: false,
      message: 'Access denied: you can only access data for your assigned branch.',
    });
    return false;
  }
  return true;
}

export function requireRole(allowedRoles) {
  return function roleGuard(req, res, next) {
    const user = req.currentUser;
    if (!user) {
      return res.status(401).json({ success: false, message: 'Not authenticated.' });
    }
    if (!allowedRoles.includes(user.roleSlug)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied.',
      });
    }
    next();
  };
}

export function allow(readRoles, writeRoles = readRoles) {
  return function methodGuard(req, res, next) {
    const roles = req.method === 'GET' || req.method === 'HEAD' ? readRoles : writeRoles;
    return requireRole(roles)(req, res, next);
  };
}

export function requirePermission(...codes) {
  const required = codes.flat().filter(Boolean);
  return function permissionGuard(req, res, next) {
    const user = req.currentUser;
    if (!user) {
      return res.status(401).json({ success: false, message: 'Not authenticated.' });
    }
    if (!required.length || userHasPermission(user, ...required)) {
      return next();
    }
    return res.status(403).json({
      success: false,
      message: 'Access denied: missing required permission.',
    });
  };
}

/**
 * Allow if the caller's role slug is in `roles`, OR they hold any of `codes`.
 * Useful while migrating from ROLE_SETS to catalog permissions.
 */
export function allowRolesOrPermission(roles, ...codes) {
  const allowedRoles = Array.isArray(roles) ? roles : [roles];
  const required = codes.flat().filter(Boolean);
  return function hybridGuard(req, res, next) {
    const user = req.currentUser;
    if (!user) {
      return res.status(401).json({ success: false, message: 'Not authenticated.' });
    }
    if (allowedRoles.includes(user.roleSlug)) return next();
    if (required.length && userHasPermission(user, ...required)) return next();
    return res.status(403).json({
      success: false,
      message: 'Access denied.',
    });
  };
}

/**
 * Method-aware hybrid guard: read and write can require different permission codes
 * while still honoring legacy role slug allowlists.
 */
export function allowWithPermissions({
  readRoles,
  writeRoles = readRoles,
  readPermissions = [],
  writePermissions = readPermissions,
} = {}) {
  return function methodHybridGuard(req, res, next) {
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    const roles = isRead ? readRoles : writeRoles;
    const perms = isRead ? readPermissions : writePermissions;
    return allowRolesOrPermission(roles, ...perms)(req, res, next);
  };
}
