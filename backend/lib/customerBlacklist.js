/**
 * REQ-PAY-08: blacklisted accounts cannot start new credit arrangements
 * until a Branch Manager / OM clears the flag (manager approval).
 */

export function isCreditBlacklisted(creditRow) {
  return Boolean(creditRow?.is_blacklisted);
}

export const BLACKLIST_BLOCKS_ARRANGEMENT_MESSAGE =
  'This account is blacklisted. New installment arrangements stay blocked until a Branch Manager clears the blacklist.';

export const BLACKLIST_BLOCKS_CREDIT_REVIEW_MESSAGE =
  'This account is blacklisted. Credit applications stay blocked until a Branch Manager clears the blacklist.';

/**
 * Ensure a customer_credit_info row exists, then set/clear blacklist.
 */
export async function setCustomerBlacklist(client, {
  customerId,
  blacklisted,
  actorUserId,
  reason = null,
}) {
  const id = Number(customerId);
  if (!Number.isFinite(id) || id <= 0) {
    const err = new Error('Valid customer_id is required.');
    err.status = 400;
    throw err;
  }

  await client.query(
    `INSERT INTO customer_credit_info (customer_id, credit_limit)
     VALUES ($1, 0)
     ON CONFLICT (customer_id) DO NOTHING`,
    [id],
  );

  const next = Boolean(blacklisted);
  const trimmedReason = reason != null ? String(reason).trim().slice(0, 500) : null;

  if (next) {
    const result = await client.query(
      `UPDATE customer_credit_info
       SET is_blacklisted = TRUE,
           blacklisted_at = CURRENT_TIMESTAMP,
           blacklisted_by = $2,
           blacklist_reason = COALESCE(NULLIF($3, ''), blacklist_reason),
           updated_at = CURRENT_TIMESTAMP
       WHERE customer_id = $1
       RETURNING customer_id, is_blacklisted, blacklisted_at, blacklisted_by, blacklist_reason`,
      [id, actorUserId || null, trimmedReason],
    );
    return result.rows[0] || null;
  }

  const result = await client.query(
    `UPDATE customer_credit_info
     SET is_blacklisted = FALSE,
         blacklisted_at = NULL,
         blacklisted_by = NULL,
         blacklist_reason = NULL,
         updated_at = CURRENT_TIMESTAMP
     WHERE customer_id = $1
     RETURNING customer_id, is_blacklisted, blacklisted_at, blacklisted_by, blacklist_reason`,
    [id],
  );
  return result.rows[0] || null;
}

export async function readCustomerBlacklist(pool, customerId) {
  const result = await pool.query(
    `SELECT cci.is_blacklisted,
            cci.blacklisted_at,
            cci.blacklisted_by,
            cci.blacklist_reason,
            u.full_name AS blacklisted_by_name
     FROM customer_credit_info cci
     LEFT JOIN users u ON u.id = cci.blacklisted_by
     WHERE cci.customer_id = $1`,
    [customerId],
  );
  return result.rows[0] || null;
}
