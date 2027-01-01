/**
 * Each customer has at most one assigned sales agent (creator or latest completed Sales visit).
 * Purchase requests are visible only to that agent (and stored on pr.sales_agent_id).
 */

import { insertUserNotification } from './creditInvestigationNotifications.js';
import { digitsOnly, findCustomerDuplicates, namesLikelySame } from './customerDuplicateLookup.js';

export const REQUEST_TYPES = new Set(['purchase', 'assistance', 'referral']);

/** Open referral rows that mark this customer as someone the agent should visit. */
export const OPEN_VISIT_REFERRAL_SQL = (customerAlias, agentMatchSql) => `
  EXISTS (
    SELECT 1 FROM purchase_requests pr
    WHERE pr.status IN ('Pending', 'In Review')
      AND pr.request_type = 'referral'
      AND (${agentMatchSql})
      AND pr.referred_customer_id = ${customerAlias}.customer_id
  )
`;

export const REFERRAL_VISIT_SELECT = `
  pr.visit_id,
  rv.status AS visit_status,
  rv.scheduled_date::text AS visit_scheduled_date,
  rv.visit_outcome,
  rv.visited_at,
  COALESCE(NULLIF(CONCAT_WS(' ', agent.first_name, agent.last_name), ''), 'Unassigned') AS sales_agent_name`;

export const REFERRAL_VISIT_JOIN = `
  LEFT JOIN field_visits rv ON rv.visit_id = pr.visit_id
  LEFT JOIN users agent ON agent.id = pr.sales_agent_id`;

export async function resolveSalesAgentIdForCustomer(pool, customerId) {
  const result = await pool.query(
    `SELECT assigned_sales_agent_id FROM customers WHERE customer_id = $1`,
    [customerId]
  );
  const id = result.rows[0]?.assigned_sales_agent_id;
  return id != null ? Number(id) : null;
}

export async function assignSalesAgentToCustomer(client, customerId, salesAgentUserId) {
  if (!customerId || !salesAgentUserId) return;
  await client.query(
    `UPDATE customers
     SET assigned_sales_agent_id = $1, updated_at = CURRENT_TIMESTAMP
     WHERE customer_id = $2`,
    [salesAgentUserId, customerId]
  );
}

function requestAccessClause(userIdParam) {
  return `(pr.sales_agent_id = ${userIdParam}
    OR (COALESCE(pr.request_type, '') <> 'referral' AND c.assigned_sales_agent_id = ${userIdParam}))`;
}

export function purchaseRequestListFilter(user) {
  const params = [user.id];
  let whereSql = requestAccessClause('$1');
  if (user.branchId != null && user.roleSlug === 'sales_staff') {
    whereSql += ' AND pr.branch_id = $2';
    params.push(user.branchId);
  }
  return { whereSql, params };
}

export function purchaseRequestAccessSql(user, paramOffset = 2) {
  const userIdParam = `$${paramOffset}`;
  return {
    sql: requestAccessClause(userIdParam),
    extraParams: [user.id],
  };
}

export function userCanManagePurchaseRequest(user, row) {
  if (!row || !user) return false;
  const userId = Number(user.id);
  if (!userId) return false;
  if (Number(row.sales_agent_id) === userId) return true;
  if (row.request_type === 'referral') return false;
  return Number(row.assigned_sales_agent_id) === userId;
}

const STATUS_FROM = {
  'In Review': ['Pending', 'Rejected', 'Cancelled'],
  Confirmed: ['Pending', 'In Review'],
  Rejected: ['Pending', 'In Review'],
  Cancelled: ['Pending', 'In Review', 'Confirmed'],
};

export function purchaseRequestStatusMove(fromStatus, toStatus) {
  const allowed = STATUS_FROM[toStatus];
  if (!allowed || !allowed.includes(fromStatus)) {
    return `This request cannot move from ${fromStatus} to ${toStatus}.`;
  }
  return null;
}

function mapCatalogLine(row) {
  return {
    ...row,
    product_id: Number(row.product_id),
    unit_price: Number(row.unit_price) || 0,
    available_stock: Number(row.available_stock) || 0,
    ...(row.quantity != null ? { quantity: Number(row.quantity) } : {}),
  };
}

export async function getPurchaseRequestDetail(pool, user, requestId) {
  const access = purchaseRequestAccessSql(user, 2);
  const result = await pool.query(
    `SELECT pr.request_id, pr.status, pr.notes, pr.agent_reply, pr.reviewed_at,
            pr.created_at, pr.updated_at, pr.sales_invoices_id, pr.branch_id, pr.sales_agent_id,
            pr.request_type, pr.referred_full_name, pr.referred_phone, pr.referred_address,
            pr.referred_customer_id,
            ${REFERRAL_VISIT_SELECT},
            c.customer_id, c.customer_code, c.contact_phone, c.assigned_sales_agent_id,
            c.first_name || ' ' || c.last_name AS customer_name,
            referred.customer_code AS referred_customer_code,
            referred.latitude::float AS referred_latitude,
            referred.longitude::float AS referred_longitude,
            COALESCE(ca.outstanding_balance, 0) AS outstanding_balance,
            COALESCE(cci.credit_limit, 0) AS credit_limit,
            COALESCE(NULLIF(CONCAT_WS(' ', reviewer.first_name, reviewer.last_name), ''), '') AS reviewed_by_name
     FROM purchase_requests pr
     JOIN customers c ON c.customer_id = pr.customer_id
     LEFT JOIN customers referred ON referred.customer_id = pr.referred_customer_id
     LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
     LEFT JOIN customer_credit_info cci ON cci.customer_id = c.customer_id
     LEFT JOIN users reviewer ON reviewer.id = pr.reviewed_by
     ${REFERRAL_VISIT_JOIN}
     WHERE pr.request_id = $1
       AND ${access.sql}`,
    [requestId, ...access.extraParams]
  );
  if (!result.rows.length) return null;
  const request = result.rows[0];
  if (inferRequestType(request) === 'referral') {
    const { outstanding_balance: _balance, credit_limit: _limit, ...referral } = request;
    return mapPurchaseRequestRow({ ...referral, items: [] });
  }
  const items = await pool.query(
    `SELECT pri.item_id, pri.product_id, pri.quantity, pri.notes,
            p.name AS product_name, p.sku, p.unit_price, p.image_url,
            COALESCE(bi.available_stock, 0) AS available_stock
     FROM purchase_request_items pri
     JOIN products p ON p.id = pri.product_id
     LEFT JOIN branch_inventory bi ON bi.product_id = p.id AND bi.branch_id = $2
     WHERE pri.request_id = $1
     ORDER BY pri.item_id`,
    [requestId, request.branch_id]
  );
  const catalog = await pool.query(
    `SELECT p.id AS product_id, p.name AS product_name, p.sku, p.unit_price, p.image_url,
            COALESCE(bi.available_stock, 0) AS available_stock
     FROM products p
     LEFT JOIN branch_inventory bi ON bi.product_id = p.id AND bi.branch_id = $1
     WHERE p.status = 'Active'
     ORDER BY p.name`,
    [request.branch_id]
  );
  const mapped = mapPurchaseRequestRow({
    ...request,
    outstanding_balance: Number(request.outstanding_balance) || 0,
    credit_limit: Number(request.credit_limit) || 0,
    items: items.rows.map(mapCatalogLine),
  });
  return {
    ...mapped,
    catalog: catalog.rows.map(mapCatalogLine),
  };
}

function peso(value) {
  return `₱${Number(value || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export async function confirmBlockReason(pool, requestId, branchId) {
  const items = await pool.query(
    `SELECT pri.quantity, p.name AS product_name, p.unit_price,
            COALESCE(bi.available_stock, 0) AS available_stock
     FROM purchase_request_items pri
     JOIN products p ON p.id = pri.product_id
     LEFT JOIN branch_inventory bi ON bi.product_id = p.id AND bi.branch_id = $2
     WHERE pri.request_id = $1`,
    [requestId, branchId]
  );
  const short = items.rows.filter((row) => Number(row.quantity) > Number(row.available_stock));
  if (short.length) {
    const detail = short
      .map((row) => `${row.product_name} asks for ${row.quantity} and the branch has ${Number(row.available_stock)}`)
      .join('; ');
    return `Confirm stays blocked until every line fits branch stock. ${detail}.`;
  }
  const money = await pool.query(
    `SELECT COALESCE(ca.outstanding_balance, 0) AS outstanding_balance,
            COALESCE(cci.credit_limit, 0) AS credit_limit
     FROM purchase_requests pr
     LEFT JOIN customer_activity ca ON ca.customer_id = pr.customer_id
     LEFT JOIN customer_credit_info cci ON cci.customer_id = pr.customer_id
     WHERE pr.request_id = $1`,
    [requestId]
  );
  const balance = Number(money.rows[0]?.outstanding_balance) || 0;
  const limit = Number(money.rows[0]?.credit_limit) || 0;
  const total = items.rows.reduce((sum, row) => sum + (Number(row.unit_price) || 0) * Number(row.quantity), 0);
  if (limit > 0 && balance + total > limit) {
    return `Confirm stays blocked. Outstanding ${peso(balance)} plus this request ${peso(total)} is above the ${peso(limit)} credit limit.`;
  }
  return null;
}

export function purchaseRequestCustomerNotice({
  requestId,
  status,
  reply,
  reopened,
  requestType = 'purchase',
}) {
  const isReferral = requestType === 'referral';
  const noun = isReferral ? 'Referral' : 'Request';
  const note = reply ? ` ${reply}` : '';
  const titles = isReferral
    ? {
      'In Review': reopened ? 'Referral reopened' : 'Referral in review',
      Confirmed: 'Referral confirmed',
      Rejected: 'Referral rejected',
      Cancelled: 'Referral cancelled',
    }
    : {
      'In Review': reopened ? 'Purchase request reopened' : 'Purchase request in review',
      Confirmed: 'Purchase request confirmed',
      Rejected: 'Purchase request rejected',
      Cancelled: 'Purchase request cancelled',
    };
  let message = `${noun} #${requestId} is in review.${note}`;
  if (reopened) message = `${noun} #${requestId} was reopened and is in review again.${note}`;
  else if (status === 'Rejected') message = `${noun} #${requestId} was rejected. Reason: ${reply}`;
  else if (status === 'Cancelled') message = `${noun} #${requestId} was cancelled. Reason: ${reply}`;
  else if (status === 'Confirmed') {
    message = isReferral
      ? `Referral #${requestId} was confirmed after the sales agent's visit.${note}`
      : `Request #${requestId} was confirmed. Your sales agent will prepare the invoice.${note}`;
  }
  return {
    title: titles[status] || (isReferral ? 'Referral update' : 'Purchase request update'),
    message: message.trim(),
  };
}

export async function notifyPurchaseRequestCustomer(pool, {
  customerId,
  requestId,
  status,
  reply,
  reopened,
  requestType = 'purchase',
}) {
  const found = await pool.query(
    `SELECT user_id FROM customers WHERE customer_id = $1`,
    [customerId]
  );
  const userId = found.rows[0]?.user_id;
  if (!userId) return;
  const notice = purchaseRequestCustomerNotice({
    requestId,
    status,
    reply,
    reopened,
    requestType,
  });
  await insertUserNotification(pool, {
    userId,
    title: notice.title,
    message: notice.message,
    category: 'Purchase',
    relatedEntity: 'purchase_request',
    relatedId: requestId,
  });
}

/** Notify the assigned sales agent when a customer submits a referral / purchase request. */
export async function notifyPurchaseRequestSalesAgent(pool, {
  salesAgentId,
  requestId,
  customerName,
  requestType = 'purchase',
}) {
  const agentId = Number(salesAgentId);
  if (!Number.isInteger(agentId) || agentId <= 0) return;
  const isReferral = requestType === 'referral';
  const isAssistance = requestType === 'assistance';
  const title = isReferral
    ? 'New customer referral'
    : (isAssistance ? 'New customer assistance request' : 'New purchase request');
  const message = isReferral
    ? `${customerName || 'A customer'} referred a person to visit. Open Customer Referrals to review request #${requestId}.`
    : isAssistance
      ? `${customerName || 'A customer'} submitted assistance request #${requestId}. Open Customer Referrals > Purchase and help requests to review.`
      : `${customerName || 'A customer'} submitted purchase request #${requestId}. Open Customer Referrals > Purchase and help requests to review.`;
  await insertUserNotification(pool, {
    userId: agentId,
    title,
    message,
    category: 'Purchase',
    relatedEntity: 'purchase_request',
    relatedId: requestId,
  });
}

export function inferRequestType(row) {
  const stored = String(row?.request_type || '').trim().toLowerCase();
  const notes = String(row?.notes || '');
  const items = Array.isArray(row?.items) ? row.items : [];
  if (stored === 'referral' || row?.referred_full_name) return 'referral';
  if (stored === 'assistance' || /^\[Assistance\]/i.test(notes)) return 'assistance';
  if (stored === 'purchase' && items.length) return 'purchase';
  if (!items.length) return stored === 'purchase' ? 'purchase' : 'assistance';
  return 'purchase';
}

export function splitPersonName(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  return {
    first_name: parts[0].slice(0, 100),
    last_name: parts.slice(1).join(' ').slice(0, 100),
  };
}

export function mapPurchaseRequestRow(row) {
  const items = Array.isArray(row.items) ? row.items : [];
  const requestType = inferRequestType({ ...row, items });
  const notes = String(row.notes || '');
  const visitName = requestType === 'referral'
    ? (row.referred_full_name || 'Referred prospect')
    : (row.customer_name || 'Customer');
  const visitPhone = requestType === 'referral'
    ? (row.referred_phone || null)
    : row.contact_phone;
  const visitAddress = requestType === 'referral'
    ? (row.referred_address || null)
    : row.address;
  const visitCustomerId = requestType === 'referral'
    ? (row.referred_customer_id || null)
    : row.customer_id;
  const latitude = requestType === 'referral'
    ? row.referred_latitude
    : row.latitude;
  const longitude = requestType === 'referral'
    ? row.referred_longitude
    : row.longitude;
  return {
    ...row,
    items,
    request_type: requestType,
    display_notes: notes.replace(/^\[Assistance\]\s*/i, ''),
    visit_customer_id: visitCustomerId,
    visit_name: visitName,
    visit_phone: visitPhone,
    visit_address: visitAddress,
    latitude: latitude != null ? Number(latitude) : null,
    longitude: longitude != null ? Number(longitude) : null,
    referred_by_name: row.customer_name || null,
    ...(requestType === 'referral' ? { referral_status: referralStatusLabel(row) } : {}),
  };
}

export function referralStatusLabel(row) {
  if (row.status === 'Rejected') return 'Declined';
  if (row.status === 'Cancelled') return 'Cancelled';
  if (row.status === 'Confirmed') return 'Visited';
  if (row.visit_status === 'Unsuccessful Visit') return 'Unsuccessful visit';
  if (row.visit_status === 'Follow-up Required') return 'Follow-up required';
  if (row.visit_id && row.visit_status && row.visit_status !== 'Cancelled') return 'Visit scheduled';
  if (row.referred_customer_id) return 'Prospect registered';
  return row.status === 'In Review' ? 'In review' : 'Pending';
}

/** Maps a recorded sales visit outcome onto the stored referral status. */
export function referralStatusForVisit({ status, visit_outcome: outcome }) {
  const text = String(outcome || '').toLowerCase();
  if (status === 'Unsuccessful Visit' || status === 'Follow-up Required') return 'In Review';
  if (status !== 'Visited' && status !== 'Completed') return null;
  if (/not interested|declin|refus|reject/.test(text)) return 'Rejected';
  if (/follow|not home|not available|unavailable|no answer|reschedul/.test(text)) return 'In Review';
  return 'Confirmed';
}

export async function linkReferralVisit(db, requestId, visitId) {
  await db.query(
    `UPDATE purchase_requests
     SET visit_id = $2,
         status = CASE WHEN status = 'Pending' THEN 'In Review' ELSE status END,
         updated_at = CURRENT_TIMESTAMP
     WHERE request_id = $1 AND request_type = 'referral'`,
    [requestId, visitId]
  );
}

export async function attachOpenReferralsToVisit(db, visitId) {
  await db.query(
    `UPDATE purchase_requests pr
     SET visit_id = fv.visit_id,
         status = CASE WHEN pr.status = 'Pending' THEN 'In Review' ELSE pr.status END,
         updated_at = CURRENT_TIMESTAMP
     FROM field_visits fv
     WHERE fv.visit_id = $1
       AND fv.visit_type = 'Sales'
       AND pr.request_type = 'referral'
       AND pr.referred_customer_id = fv.customer_id
       AND pr.sales_agent_id = fv.user_id
       AND pr.status IN ('Pending', 'In Review')`,
    [visitId]
  );
  await syncReferralFromVisit(db, visitId);
}

export async function syncReferralFromVisit(db, visitId) {
  const found = await db.query(
    `SELECT pr.request_id, pr.customer_id, pr.status, fv.visit_id, fv.user_id,
            fv.status AS visit_status, fv.visit_outcome, fv.visit_remarks
     FROM field_visits fv
     JOIN purchase_requests pr
       ON pr.request_type = 'referral'
      AND pr.referred_customer_id = fv.customer_id
      AND pr.sales_agent_id = fv.user_id
      AND pr.status IN ('Pending', 'In Review')
     WHERE fv.visit_id = $1 AND fv.visit_type = 'Sales'`,
    [visitId]
  );
  for (const row of found.rows) {
    const next = referralStatusForVisit({ status: row.visit_status, visit_outcome: row.visit_outcome });
    if (!next) continue;
    const reply = next === 'Rejected'
      ? String(row.visit_outcome || 'The prospect was not interested.').slice(0, 1000)
      : null;
    await db.query(
      `UPDATE purchase_requests
       SET status = $2::varchar,
           visit_id = $3,
           agent_reply = COALESCE($4::text, agent_reply),
           reviewed_by = $5,
           reviewed_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE request_id = $1`,
      [row.request_id, next, row.visit_id, reply, row.user_id]
    );
    if (next !== row.status) {
      await notifyPurchaseRequestCustomer(db, {
        customerId: row.customer_id,
        requestId: row.request_id,
        status: next,
        reply,
        requestType: 'referral',
      });
    }
  }
}

export async function linkReferralCustomer(db, { requestId, customerId, agentUserId, branchId }) {
  const result = await db.query(
    `UPDATE purchase_requests
     SET referred_customer_id = $2,
         status = CASE WHEN status = 'Pending' THEN 'In Review' ELSE status END,
         updated_at = CURRENT_TIMESTAMP
     WHERE request_id = $1
       AND request_type = 'referral'
       AND sales_agent_id = $3
       AND branch_id = $4
       AND customer_id <> $2
       AND status IN ('Pending', 'In Review')
       AND (referred_customer_id IS NULL OR referred_customer_id = $2)
     RETURNING request_id`,
    [requestId, customerId, agentUserId, branchId]
  );
  return result.rows.length > 0;
}

export function validateReferralPayload({ referred_full_name, referred_phone, referred_address }) {
  const name = String(referred_full_name || '').trim();
  const phone = String(referred_phone || '').trim();
  const address = String(referred_address || '').trim();
  if (!splitPersonName(name)) {
    return 'Enter the referred person\'s first and last name.';
  }
  if (digitsOnly(phone).length < 7) {
    return 'Enter a contact number for the referred person.';
  }
  if (address.length < 5) {
    return 'Enter the referred person\'s address so the sales agent can visit.';
  }
  if (address.length > 150) {
    return 'Keep the referred address to 150 characters or fewer.';
  }
  return null;
}

export async function findSameBranchPhoneMatch(pool, { phone, name, branchId, excludeCustomerId }) {
  const lookup = await findCustomerDuplicates(pool, {
    contact_phone: phone,
    name,
  }, { actorBranchId: branchId });
  const match = (lookup.matches || []).find((row) => (
    Number(row.branch_id) === Number(branchId)
    && Number(row.customer_id) !== Number(excludeCustomerId)
    && (row.match_reasons || []).includes('phone')
    && !row.same_phone_diff_name
    && namesLikelySame(
      [row.first_name, row.middle_name, row.last_name].filter(Boolean).join(' '),
      name
    )
  ));
  return match || null;
}

export async function ensureReferralVisitCustomer(pool, request) {
  if (inferRequestType(request) !== 'referral') {
    return { customerId: Number(request.customer_id), created: false };
  }
  if (request.referred_customer_id) {
    return { customerId: Number(request.referred_customer_id), created: false };
  }

  const match = await findSameBranchPhoneMatch(pool, {
    phone: request.referred_phone,
    name: request.referred_full_name,
    branchId: request.branch_id,
    excludeCustomerId: request.customer_id,
  });
  if (match) {
    await pool.query(
      `UPDATE purchase_requests
       SET referred_customer_id = $1, updated_at = CURRENT_TIMESTAMP
       WHERE request_id = $2`,
      [match.customer_id, request.request_id]
    );
    return { customerId: Number(match.customer_id), created: false };
  }

  const err = new Error('Register this prospect with the customer registration form before scheduling a visit.');
  err.status = 400;
  err.code = 'REFERRAL_REGISTRATION_REQUIRED';
  throw err;
}
