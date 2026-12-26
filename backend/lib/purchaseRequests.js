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
      AND (${agentMatchSql})
      AND (
        pr.referred_customer_id = ${customerAlias}.customer_id
        OR (
          pr.customer_id = ${customerAlias}.customer_id
          AND COALESCE(pr.request_type, '') <> 'referral'
        )
      )
  )
`;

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

export function purchaseRequestListFilter(user) {
  const params = [user.id];
  let whereSql = '(pr.sales_agent_id = $1 OR c.assigned_sales_agent_id = $1)';
  if (user.branchId != null && user.roleSlug === 'sales_staff') {
    whereSql += ' AND pr.branch_id = $2';
    params.push(user.branchId);
  }
  return { whereSql, params };
}

export function purchaseRequestAccessSql(user, paramOffset = 2) {
  const userIdParam = `$${paramOffset}`;
  return {
    sql: `(pr.sales_agent_id = ${userIdParam} OR c.assigned_sales_agent_id = ${userIdParam})`,
    extraParams: [user.id],
  };
}

export function userCanManagePurchaseRequest(user, row) {
  if (!row || !user) return false;
  const userId = Number(user.id);
  if (!userId) return false;
  return Number(row.sales_agent_id) === userId || Number(row.assigned_sales_agent_id) === userId;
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
     WHERE pr.request_id = $1
       AND ${access.sql}`,
    [requestId, ...access.extraParams]
  );
  if (!result.rows.length) return null;
  const request = result.rows[0];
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
      ? `Referral #${requestId} was confirmed. Your sales agent can schedule a visit.${note}`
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
      ? `${customerName || 'A customer'} submitted assistance request #${requestId}. Open Customer Referrals to review.`
      : `${customerName || 'A customer'} submitted purchase request #${requestId}. Open Customer Referrals to review.`;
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
    ? (row.referred_phone || row.contact_phone)
    : row.contact_phone;
  const visitAddress = requestType === 'referral'
    ? (row.referred_address || row.address)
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
    latitude: latitude != null ? Number(latitude) : row.latitude,
    longitude: longitude != null ? Number(longitude) : row.longitude,
    referred_by_name: row.customer_name || null,
  };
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

export async function ensureReferralVisitCustomer(pool, request, agentUserId) {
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

  const names = splitPersonName(request.referred_full_name);
  if (!names) {
    const err = new Error('Referred person needs a first and last name before a visit can be scheduled.');
    err.status = 400;
    throw err;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const inserted = await client.query(
      `INSERT INTO customers (
         branch_id, assigned_sales_agent_id, first_name, last_name,
         address, contact_phone, status, customer_type
       ) VALUES ($1, $2, $3, $4, $5, $6, 'Active', 'Individual')
       RETURNING customer_id, created_at`,
      [
        request.branch_id,
        agentUserId,
        names.first_name,
        names.last_name,
        String(request.referred_address || '').trim().slice(0, 150),
        String(request.referred_phone || '').trim(),
      ]
    );
    const customerId = inserted.rows[0].customer_id;
    await client.query(
      `INSERT INTO customer_activity (customer_id, outstanding_balance, purchase_volume)
       VALUES ($1, 0, 0)
       ON CONFLICT (customer_id) DO NOTHING`,
      [customerId]
    );
    await client.query(
      `UPDATE purchase_requests
       SET referred_customer_id = $1, updated_at = CURRENT_TIMESTAMP
       WHERE request_id = $2`,
      [customerId, request.request_id]
    );
    await client.query('COMMIT');
    return { customerId: Number(customerId), created: true };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
