import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { sendPortalActivationEmail } from './customerPortalEmail.js';

const CUSTOMER_LOGIN_EMAIL_RE = /^[^\s@]+@corvex\.ph$/;

/** Assigned on new Customer login creation. Hashed before storage. Change required at first sign-in. */
export const CUSTOMER_DEFAULT_PASSWORD = 'Corvex@2026';

export function isCustomerDefaultPassword(password) {
  return String(password || '') === CUSTOMER_DEFAULT_PASSWORD;
}

/** Default 24 hours — override with PORTAL_INVITE_TTL_HOURS in .env */
const INVITE_TTL_MS = (Number(process.env.PORTAL_INVITE_TTL_HOURS) || 24) * 60 * 60 * 1000;

export function portalInviteTtlHours() {
  return Number(process.env.PORTAL_INVITE_TTL_HOURS) || 24;
}

export function generatePortalToken() {
  return crypto.randomBytes(32).toString('hex');
}

export function hashPortalToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function frontendBaseUrl() {
  return (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/$/, '');
}

export function buildActivationUrl(token) {
  return `${frontendBaseUrl()}/activate-account?token=${encodeURIComponent(token)}`;
}

export function buildCustomerLoginUrl() {
  return `${frontendBaseUrl()}/customer/login`;
}

export function portalAccountStatusLabel({
  portalStatus,
  userId,
  inviteExpiresAt,
  inviteActivatedAt,
} = {}) {
  const status = String(portalStatus || 'none').toLowerCase();
  if (status === 'active') return 'Active';
  if (status === 'invite_failed') return 'Invitation Failed';
  if (status === 'invited' || status === 'pending' || userId) {
    const expired = inviteExpiresAt && new Date(inviteExpiresAt).getTime() < Date.now();
    if (expired && !inviteActivatedAt) return 'Pending Activation';
    return 'Invitation Sent';
  }
  return 'Not Yet Created';
}

export function attachPortalAccountStatus(row = {}) {
  return {
    ...row,
    portal_account_status: portalAccountStatusLabel({
      portalStatus: row.portal_status,
      userId: row.user_id,
      inviteExpiresAt: row.portal_invite_expires_at,
      inviteActivatedAt: row.portal_invite_activated_at,
    }),
  };
}

export async function recordPortalInviteDispatch(pool, { customerId, emailResult }) {
  const sent = Boolean(emailResult?.sent);
  await pool.query(
    `UPDATE customers
        SET portal_status = $1, updated_at = CURRENT_TIMESTAMP
      WHERE customer_id = $2
        AND COALESCE(portal_status, 'none') <> 'active'`,
    [sent ? 'invited' : 'invite_failed', customerId]
  );
  return sent;
}

export async function getCustomerRoleId(client) {
  const result = await client.query(`SELECT role_id FROM roles WHERE slug = 'customer' LIMIT 1`);
  if (!result.rows.length) {
    throw new Error('Customer role is not configured in the database.');
  }
  return result.rows[0].role_id;
}

export function normalizeCustomerLoginEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export function isCustomerLoginEmail(email) {
  return CUSTOMER_LOGIN_EMAIL_RE.test(normalizeCustomerLoginEmail(email));
}

export function slugCustomerLoginPart(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 30);
}

export function buildCustomerLoginLocalPart(firstName, lastName) {
  const first = slugCustomerLoginPart(firstName) || 'customer';
  const last = slugCustomerLoginPart(lastName) || 'account';
  return `${first}.${last}`;
}

export function buildCustomerLoginEmail(firstName, lastName, suffix = '') {
  return `${buildCustomerLoginLocalPart(firstName, lastName)}${suffix}@corvex.ph`;
}

function loginError(message, status = 400, code = null) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

export async function assertCustomerLoginEmailAvailable(client, email, {
  excludeUserId = null,
  excludeCustomerId = null,
} = {}) {
  const normalized = normalizeCustomerLoginEmail(email);
  if (!isCustomerLoginEmail(normalized)) {
    throw loginError('Login email must be a unique address ending in @corvex.ph.');
  }

  const userDup = excludeUserId
    ? await client.query(`SELECT id FROM users WHERE LOWER(email) = $1 AND id <> $2 LIMIT 1`, [normalized, excludeUserId])
    : await client.query(`SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1`, [normalized]);
  if (userDup.rows.length) {
    throw loginError('An account with this email already exists (including disabled accounts).', 409, 'EMAIL_IN_USE');
  }

  const customerDup = excludeCustomerId
    ? await client.query(
      `SELECT customer_id FROM customers WHERE LOWER(portal_email) = $1 AND customer_id <> $2 LIMIT 1`,
      [normalized, excludeCustomerId]
    )
    : await client.query(
      `SELECT customer_id FROM customers WHERE LOWER(portal_email) = $1 LIMIT 1`,
      [normalized]
    );
  if (customerDup.rows.length) {
    throw loginError('This login email is already used by another customer.', 409, 'EMAIL_IN_USE');
  }

  return normalized;
}

export async function generateUniqueCustomerLoginEmail(client, {
  firstName,
  lastName,
  excludeCustomerId = null,
  excludeUserId = null,
} = {}) {
  const baseLocal = buildCustomerLoginLocalPart(firstName, lastName);
  for (let n = 0; n < 100; n += 1) {
    const local = n === 0 ? baseLocal : `${baseLocal}${n + 1}`;
    const candidate = `${local}@corvex.ph`;
    try {
      return await assertCustomerLoginEmailAvailable(client, candidate, {
        excludeCustomerId,
        excludeUserId,
      });
    } catch (err) {
      if (err.code !== 'EMAIL_IN_USE') throw err;
    }
  }
  throw loginError('Could not generate a unique login identifier.', 409, 'LOGIN_ID_GENERATION_FAILED');
}

/**
 * Active Customer login with the default password. Role is always Customer. Does not send email.
 */
export async function createActiveCustomerLogin(client, {
  customerId,
  branchId,
  portalEmail,
  contactFirstName,
  contactLastName,
  contactPhone,
}) {
  const email = await assertCustomerLoginEmailAvailable(client, portalEmail, { excludeCustomerId: customerId });

  const linked = await client.query(
    `SELECT user_id, portal_status FROM customers WHERE customer_id = $1`,
    [customerId]
  );
  if (!linked.rows.length) {
    throw loginError('Customer not found.', 404);
  }
  if (linked.rows[0].user_id) {
    throw loginError('This customer already has a login account.');
  }

  const roleId = await getCustomerRoleId(client);
  const temporaryPassword = CUSTOMER_DEFAULT_PASSWORD;
  const passwordHash = await bcrypt.hash(temporaryPassword, 12);
  const firstName = (contactFirstName || 'Customer').trim().slice(0, 50);
  const lastName = (contactLastName || 'Account').trim().slice(0, 50);
  const phone = contactPhone ? String(contactPhone).trim().slice(0, 30) : null;

  const userResult = await client.query(
    `INSERT INTO users
       (first_name, last_name, email, password_hash, role_id, branch_id, status, phone, must_change_password)
     VALUES ($1, $2, $3, $4, $5, $6, 'Active', $7, TRUE)
     RETURNING id, created_at`,
    [firstName, lastName, email, passwordHash, roleId, branchId, phone]
  );
  const userId = userResult.rows[0].id;
  const createdAt = userResult.rows[0].created_at;

  await client.query(
    `UPDATE customers
     SET user_id = $1, portal_email = $2, portal_status = 'active', updated_at = CURRENT_TIMESTAMP
     WHERE customer_id = $3`,
    [userId, email, customerId]
  );

  return {
    userId,
    portalEmail: email,
    temporaryPassword,
    mustChangePassword: true,
    createdAt,
  };
}

/**
 * Finish a Customer login without SMTP: set Active and assign the default password.
 */
export async function issueCustomerLoginTemporaryPassword(client, {
  customerId,
  portalEmail,
}) {
  const customerResult = await client.query(
    `SELECT customer_id, branch_id, user_id, portal_email, portal_status,
            contact_person_fname, contact_person_lname, first_name, last_name, contact_phone
     FROM customers WHERE customer_id = $1`,
    [customerId]
  );
  if (!customerResult.rows.length) {
    throw loginError('Customer not found.', 404);
  }
  const customer = customerResult.rows[0];
  const email = portalEmail || customer.portal_email;

  if (!customer.user_id) {
    return createActiveCustomerLogin(client, {
      customerId,
      branchId: customer.branch_id,
      portalEmail: email,
      contactFirstName: customer.contact_person_fname || customer.first_name,
      contactLastName: customer.contact_person_lname || customer.last_name,
      contactPhone: customer.contact_phone,
    });
  }

  const normalized = await assertCustomerLoginEmailAvailable(client, email, {
    excludeUserId: customer.user_id,
    excludeCustomerId: customerId,
  });

  const temporaryPassword = CUSTOMER_DEFAULT_PASSWORD;
  const passwordHash = await bcrypt.hash(temporaryPassword, 12);

  await client.query(
    `UPDATE users
        SET email = $1,
            password_hash = $2,
            status = 'Active',
            must_change_password = TRUE,
            session_revoked_at = NOW(),
            failed_login_count = 0,
            login_locked_until = NULL,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = $3`,
    [normalized, passwordHash, customer.user_id]
  );
  await client.query(
    `UPDATE customers
        SET portal_email = $1, portal_status = 'active', updated_at = CURRENT_TIMESTAMP
      WHERE customer_id = $2`,
    [normalized, customerId]
  );

  const createdRow = await client.query(
    `SELECT created_at FROM users WHERE id = $1`,
    [customer.user_id]
  );

  return {
    userId: customer.user_id,
    portalEmail: normalized,
    temporaryPassword,
    mustChangePassword: true,
    createdAt: createdRow.rows[0]?.created_at || new Date(),
  };
}

export async function createPortalInvitation(client, {
  customerId,
  branchId,
  portalEmail,
  contactFirstName,
  contactLastName,
}) {
  const email = String(portalEmail || '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('A valid portal email is required.');
  }

  const linked = await client.query(
    `SELECT user_id, portal_status FROM customers WHERE customer_id = $1`,
    [customerId]
  );
  if (!linked.rows.length) {
    throw new Error('Customer not found.');
  }
  if (linked.rows[0].user_id) {
    throw new Error('This customer already has a login account.');
  }

  const existingUser = await client.query(`SELECT id, status FROM users WHERE LOWER(email) = $1`, [email]);
  if (existingUser.rows.length) {
    throw new Error('This email is already registered in the system.');
  }

  const roleId = await getCustomerRoleId(client);
  const placeholderPassword = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 12);
  const firstName = (contactFirstName || 'Customer').trim().slice(0, 50);
  const lastName = (contactLastName || 'Account').trim().slice(0, 50);

  const userResult = await client.query(
    `INSERT INTO users (first_name, last_name, email, password_hash, role_id, branch_id, status)
     VALUES ($1, $2, $3, $4, $5, $6, 'Invited')
     RETURNING id`,
    [firstName, lastName, email, placeholderPassword, roleId, branchId]
  );
  const userId = userResult.rows[0].id;

  await client.query(
    `UPDATE customers
     SET user_id = $1, portal_email = $2, portal_status = 'invited'
     WHERE customer_id = $3`,
    [userId, email, customerId]
  );

  const token = generatePortalToken();
  const tokenHash = hashPortalToken(token);
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

  await client.query(
    `INSERT INTO customer_portal_invitations (customer_id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [customerId, userId, tokenHash, expiresAt]
  );

  return {
    userId,
    portalEmail: email,
    activationToken: token,
    activationUrl: buildActivationUrl(token),
    expiresAt,
  };
}

export async function resendPortalInvitation(client, { customerId, portalEmail }) {
  const email = String(portalEmail || '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('A valid portal email is required.');
  }

  const customerResult = await client.query(
    `SELECT customer_id, branch_id, user_id, portal_status, contact_person_fname, contact_person_lname
     FROM customers WHERE customer_id = $1`,
    [customerId]
  );
  if (!customerResult.rows.length) {
    throw new Error('Customer not found.');
  }
  const customer = customerResult.rows[0];

  if (String(customer.portal_status || '').toLowerCase() === 'active') {
    throw new Error('Portal account is already active for this customer.');
  }

  if (!customer.user_id) {
    return createPortalInvitation(client, {
      customerId,
      branchId: customer.branch_id,
      portalEmail: email,
      contactFirstName: customer.contact_person_fname,
      contactLastName: customer.contact_person_lname,
    });
  }

  const emailOwner = await client.query(
    `SELECT id FROM users WHERE LOWER(email) = $1 AND id <> $2`,
    [email, customer.user_id]
  );
  if (emailOwner.rows.length) {
    throw new Error('This email is already registered in the system.');
  }

  await client.query(
    `UPDATE users SET email = $1, status = 'Invited', updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
    [email, customer.user_id]
  );
  await client.query(
    `UPDATE customers SET portal_email = $1, portal_status = 'invited', updated_at = CURRENT_TIMESTAMP WHERE customer_id = $2`,
    [email, customerId]
  );

  const token = generatePortalToken();
  const tokenHash = hashPortalToken(token);
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

  await client.query(
    `INSERT INTO customer_portal_invitations (customer_id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [customerId, customer.user_id, tokenHash, expiresAt]
  );

  return {
    userId: customer.user_id,
    portalEmail: email,
    activationToken: token,
    activationUrl: buildActivationUrl(token),
    expiresAt,
  };
}

export async function activatePortalAccount(pool, { token, password }) {
  const tokenHash = hashPortalToken(token);
  const inviteResult = await pool.query(
    `SELECT i.invitation_id, i.customer_id, i.user_id, i.expires_at, i.activated_at,
            c.portal_status, u.email, u.status AS user_status
     FROM customer_portal_invitations i
     JOIN customers c ON c.customer_id = i.customer_id
     JOIN users u ON u.id = i.user_id
     WHERE i.token_hash = $1`,
    [tokenHash]
  );

  if (!inviteResult.rows.length) {
    return { ok: false, status: 404, message: 'Invalid or expired activation link.' };
  }

  const invite = inviteResult.rows[0];
  if (invite.activated_at) {
    return { ok: false, status: 400, message: 'This account has already been activated. Please log in.' };
  }
  if (new Date(invite.expires_at) < new Date()) {
    return { ok: false, status: 400, message: 'This activation link has expired. Ask your sales agent to resend an invitation.' };
  }

  if (!password || String(password).length < 8) {
    return { ok: false, status: 400, message: 'Password must be at least 8 characters.' };
  }
  if (isCustomerDefaultPassword(password)) {
    return { ok: false, status: 400, message: 'Choose a password other than the default login password.' };
  }

  const passwordHash = await bcrypt.hash(String(password), 12);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE users SET password_hash = $1, status = 'Active', updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
      [passwordHash, invite.user_id]
    );
    await client.query(
      `UPDATE customers SET portal_status = 'active', updated_at = CURRENT_TIMESTAMP WHERE customer_id = $1`,
      [invite.customer_id]
    );
    await client.query(
      `UPDATE customer_portal_invitations SET activated_at = CURRENT_TIMESTAMP WHERE invitation_id = $1`,
      [invite.invitation_id]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  return {
    ok: true,
    email: invite.email,
    customerId: invite.customer_id,
  };
}

/**
 * Send activation email after invitation is committed. Does not throw — returns { sent, ... }.
 */
export async function dispatchPortalActivationEmail(pool, {
  portalMeta,
  customerFirstName,
  salesAgentName,
  salesAgentEmail,
  branchId,
}) {
  if (!portalMeta?.portalEmail || !portalMeta?.activationUrl) {
    return { sent: false, skipped: true, reason: 'missing_portal_meta' };
  }

  let supportEmail = process.env.SUPPORT_EMAIL || '';
  let supportPhone = process.env.SUPPORT_PHONE || '';
  const companyName = process.env.COMPANY_NAME || 'Corvex';

  if (branchId != null) {
    try {
      const branch = await pool.query(
        `SELECT name, email, phone FROM branches WHERE id = $1`,
        [branchId]
      );
      if (branch.rows[0]) {
        supportEmail = branch.rows[0].email || supportEmail;
        supportPhone = branch.rows[0].phone || supportPhone;
      }
    } catch (err) {
      console.warn('[CustomerPortal] Branch lookup for email footer failed:', err.message);
    }
  }

  return sendPortalActivationEmail({
    to: portalMeta.portalEmail,
    customerFirstName,
    salesAgentName,
    salesAgentEmail,
    activationUrl: portalMeta.activationUrl,
    loginUrl: buildCustomerLoginUrl(),
    expiresHours: portalInviteTtlHours(),
    companyName,
    supportEmail,
    supportPhone,
  });
}
