import express from 'express';
import { requireRole } from '../middleware/auth.js';
import {
  resolveSalesAgentIdForCustomer,
  notifyPurchaseRequestSalesAgent,
  mapPurchaseRequestRow,
  validateReferralPayload,
  findSameBranchPhoneMatch,
  REFERRAL_VISIT_SELECT,
  REFERRAL_VISIT_JOIN,
} from '../lib/purchaseRequests.js';
import { digitsOnly } from '../lib/customerDuplicateLookup.js';
import {
  formatCompleteAddress,
  listCustomerInvoices,
  getCustomerInvoice,
  loadCustomerDashboard,
  summarizeBalances,
  attachRecordedOverdueReasons,
  recordedOverdueReasonFromFar,
  attachInvoiceRecordedOverdueReason,
} from '../lib/customerPortalData.js';
import { calculateCustomerMonthlyPayment } from '../lib/collectionInstallmentTerms.js';
import { loadOverdueAccounts, loadOverdueExplanations, explainOverdueAccount } from '../lib/branchReports.js';
import {
  loadCustomerPaymentLedger,
  loadCustomerPaymentLedgerById,
} from '../lib/customerPaymentLedger.js';

const router = express.Router();

router.use(requireRole(['customer']));

async function getLinkedCustomer(pool, userId) {
  const result = await pool.query(
    `SELECT c.customer_id, c.customer_code, c.branch_id, c.first_name, c.middle_name, c.last_name,
            c.address, c.address_street, c.address_barangay, c.address_city, c.address_province,
            c.address_region, c.address_zip, c.contact_phone, c.portal_email, c.portal_status,
            c.status, c.created_at, c.territory_id,
            c.assigned_sales_agent_id,
            t.territory_name,
            u.email AS sign_in_email,
            b.name AS branch_name,
            COALESCE(NULLIF(CONCAT_WS(' ', agent.first_name, agent.last_name), ''), NULL) AS assigned_sales_agent_name,
            agent.employee_id AS assigned_sales_agent_employee_id,
            COALESCE(ca.outstanding_balance, 0) AS outstanding_balance,
            COALESCE(ca.purchase_volume, 0) AS purchase_volume,
            COALESCE(cci.credit_limit, 0) AS credit_limit,
            cci.payment_due_day,
            ca.last_collection_date,
            ca.last_sales_visit
     FROM customers c
     LEFT JOIN branches b ON b.id = c.branch_id
     LEFT JOIN territories t ON t.territory_id = c.territory_id
     LEFT JOIN users u ON u.id = c.user_id
     LEFT JOIN users agent ON agent.id = c.assigned_sales_agent_id
     LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
     LEFT JOIN customer_credit_info cci ON cci.customer_id = c.customer_id
     WHERE c.user_id = $1
     LIMIT 1`,
    [userId]
  );
  return result.rows[0] || null;
}

function manilaTodayIso() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function daysBetweenIso(fromIso, toIso) {
  if (!fromIso || !toIso) return null;
  const diff = Math.floor(
    (new Date(`${String(toIso).slice(0, 10)}T12:00:00`)
      - new Date(`${String(fromIso).slice(0, 10)}T12:00:00`)) / 86400000
  );
  return Number.isFinite(diff) ? diff : null;
}

const CUSTOMER_INVOICE_SELECT = `
  si.sales_invoices_id,
  si.invoice_number,
  si.total_amount,
  si.status,
  si.invoices_date::text AS invoices_date,
  si.due_date::text AS due_date,
  si.pay_type,
  si.payment_arrangement,
  si.term_months,
  si.monthly_amount,
  si.down_payment,
  si.first_due_date::text AS first_due_date,
  si.discount_rate,
  si.discount_amount,
  si.original_total_amount,
  si.final_obligation,
  si.purchase_bracket,
  si.original_maturity_date::text AS original_maturity_date,
  GREATEST(
    0,
    COALESCE(si.final_obligation, si.total_amount) - COALESCE(ip.paid, 0)
  )::float AS balance,
  EXISTS (
    SELECT 1
    FROM sales_invoice_adjustments sia
    WHERE sia.invoice_id = si.sales_invoices_id
      AND sia.adjustment_type ILIKE 'early_settlement%'
  ) AS early_settled,
  COALESCE(
    (
      SELECT json_agg(
        json_build_object(
          'installment_number', inst.installment_number,
          'due_date', inst.due_date::text,
          'scheduled_amount', inst.scheduled_amount,
          'paid_amount', inst.paid_amount,
          'status', inst.status,
          'remaining_amount', GREATEST(0, COALESCE(inst.scheduled_amount, 0) - COALESCE(inst.paid_amount, 0))
        )
        ORDER BY inst.installment_number
      )
      FROM sales_invoice_installments inst
      WHERE inst.invoice_id = si.sales_invoices_id
    ),
    '[]'::json
  ) AS installment_schedule,
  COALESCE(
    (
      SELECT json_agg(
        json_build_object(
          'product_id', p.id,
          'product_name', p.name,
          'image_url', p.image_url,
          'quantity', sii.quantity,
          'unit_price', sii.unit_price,
          'line_total', sii.line_total
        )
        ORDER BY sii.sales_invoices_items_id
      )
      FROM sales_invoice_items sii
      JOIN products p ON p.id = sii.product_id
      WHERE sii.invoices_id = si.sales_invoices_id
    ),
    '[]'::json
  ) AS items
`;

async function loadCustomerInvoices(pool, customerId, { invoiceId = null } = {}) {
  const params = [customerId];
  let filter = `si.customer_id = $1 AND si.status IN ('Pending Review', 'Confirmed')`;
  if (invoiceId != null) {
    params.push(invoiceId);
    filter += ` AND si.sales_invoices_id = $2`;
  }
  const result = await pool.query(
    `SELECT ${CUSTOMER_INVOICE_SELECT}
     FROM sales_invoices si
     LEFT JOIN (
       SELECT sales_id, COALESCE(SUM(payment_amount), 0) AS paid
       FROM credit_history WHERE sales_id IS NOT NULL GROUP BY sales_id
     ) ip ON ip.sales_id = si.sales_invoices_id
     WHERE ${filter}
     ORDER BY si.invoices_date DESC, si.sales_invoices_id DESC`,
    params
  );
  return result.rows;
}

async function loadPaymentDeadlineSummary(pool, customer) {
  const customerId = customer.customer_id;
  const outstanding = Number(customer.outstanding_balance || 0);
  const [overdueRes, earliestDueRes, customerInvoices] = await Promise.all([
    pool.query(
      `SELECT EXISTS (
         SELECT 1
         FROM sales_invoices si
         LEFT JOIN (
           SELECT sales_id, SUM(payment_amount) AS paid
           FROM credit_history
           WHERE sales_id IS NOT NULL
           GROUP BY sales_id
         ) paid ON paid.sales_id = si.sales_invoices_id
         WHERE si.customer_id = $1
           AND si.status IN ('Confirmed', 'Pending Review')
           AND si.due_date IS NOT NULL
           AND si.due_date < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
           AND COALESCE(paid.paid, 0) < COALESCE(si.final_obligation, si.total_amount)
       ) AS has_overdue`,
      [customerId]
    ),
    pool.query(
      `SELECT TO_CHAR(MIN(si.due_date), 'YYYY-MM-DD') AS earliest_due_date
       FROM sales_invoices si
       LEFT JOIN (
         SELECT sales_id, COALESCE(SUM(payment_amount), 0) AS paid
         FROM credit_history WHERE sales_id IS NOT NULL GROUP BY sales_id
       ) ip ON ip.sales_id = si.sales_invoices_id
       WHERE si.customer_id = $1
         AND si.status IN ('Pending Review', 'Confirmed')
         AND si.due_date IS NOT NULL
         AND COALESCE(ip.paid, 0) < COALESCE(si.final_obligation, si.total_amount)`,
      [customerId]
    ),
    loadCustomerInvoices(pool, customerId),
  ]);

  const { monthlyAmount, openInstallmentInvoices } = calculateCustomerMonthlyPayment(customerInvoices);

  const hasOverdueInvoice = Boolean(overdueRes.rows[0]?.has_overdue);
  const earliestDueDate = earliestDueRes.rows[0]?.earliest_due_date || null;
  const today = manilaTodayIso();
  let daysOverdue = 0;
  let daysUntilDue = null;
  if (earliestDueDate) {
    const delta = daysBetweenIso(today, earliestDueDate);
    if (delta == null) {
      daysUntilDue = null;
    } else if (delta < 0) {
      daysOverdue = hasOverdueInvoice ? Math.abs(delta) : 0;
      daysUntilDue = delta;
    } else {
      daysUntilDue = delta;
    }
  }

  let paymentStatus = 'Fully Paid';
  if (outstanding > 0.009) {
    if (hasOverdueInvoice) paymentStatus = 'Overdue';
    else if (daysUntilDue === 0) paymentStatus = 'Due Today';
    else paymentStatus = 'Upcoming';
  }

  return {
    earliest_due_date: earliestDueDate,
    has_overdue_invoice: hasOverdueInvoice,
    days_overdue: daysOverdue,
    days_until_due: daysUntilDue,
    payment_status: paymentStatus,
    monthly_amount: monthlyAmount,
    open_installment_invoices: openInstallmentInvoices,
  };
}

router.get('/me', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customer = await getLinkedCustomer(pool, req.currentUser.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'No customer record is linked to this account.' });
    }
    const deadline = await loadPaymentDeadlineSummary(pool, customer);
    let recordedOverdueReason = null;
    if (deadline.has_overdue_invoice) {
      const explanations = await loadOverdueExplanations(pool, [customer.customer_id]);
      recordedOverdueReason = recordedOverdueReasonFromFar(
        explanations.get(Number(customer.customer_id)) || null,
        explainOverdueAccount,
      );
    }
    return res.status(200).json({
      success: true,
      data: {
        ...customer,
        ...deadline,
        complete_address: formatCompleteAddress(customer),
        recorded_overdue_reason: recordedOverdueReason,
      },
    });
  } catch (err) {
    console.error('[CustomerPortal] GET /me error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load account.' });
  }
});

router.put('/me', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customer = await getLinkedCustomer(pool, req.currentUser.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'No customer record is linked to this account.' });
    }

    const contactPhone = req.body.contact_phone !== undefined
      ? String(req.body.contact_phone || '').trim()
      : customer.contact_phone;
    const portalEmail = req.body.portal_email !== undefined
      ? String(req.body.portal_email || '').trim().toLowerCase()
      : customer.portal_email;

    if (portalEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(portalEmail)) {
      return res.status(400).json({ success: false, message: 'Enter a valid email address.' });
    }

    await pool.query(
      `UPDATE customers
       SET contact_phone = $1, portal_email = $2, updated_at = CURRENT_TIMESTAMP
       WHERE customer_id = $3`,
      [contactPhone, portalEmail || null, customer.customer_id]
    );

    const updated = await getLinkedCustomer(pool, req.currentUser.id);
    return res.status(200).json({
      success: true,
      message: 'Contact information updated.',
      data: updated ? { ...updated, complete_address: formatCompleteAddress(updated) } : updated,
    });
  } catch (err) {
    console.error('[CustomerPortal] PUT /me error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update contact information.' });
  }
});

router.get('/dashboard', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customer = await getLinkedCustomer(pool, req.currentUser.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer record not found.' });
    }
    const data = await loadCustomerDashboard(pool, customer);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    console.error('[CustomerPortal] GET /dashboard error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load dashboard.' });
  }
});

router.get('/balances', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customer = await getLinkedCustomer(pool, req.currentUser.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer record not found.' });
    }
    const invoices = await listCustomerInvoices(pool, customer.customer_id);
    const summary = summarizeBalances(invoices, customer.outstanding_balance, manilaTodayIso());
    const explanations = await loadOverdueExplanations(pool, [customer.customer_id]);
    const recorded = explanations.get(Number(customer.customer_id)) || null;
    return res.status(200).json({
      success: true,
      data: attachRecordedOverdueReasons(summary, recorded, explainOverdueAccount),
    });
  } catch (err) {
    console.error('[CustomerPortal] GET /balances error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load outstanding balances.' });
  }
});

router.get('/products', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customer = await getLinkedCustomer(pool, req.currentUser.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer record not found.' });
    }

    const result = await pool.query(
      `SELECT p.id AS product_id, p.name AS product_name, p.sku, p.unit_price,
              p.image_url,
              COALESCE(pc.category_name, 'Uncategorized') AS category_name,
              COALESCE(bi.available_stock, 0) AS available_stock
       FROM products p
       LEFT JOIN product_categories pc ON pc.category_id = p.category_id
       LEFT JOIN branch_inventory bi ON bi.product_id = p.id AND bi.branch_id = $1
       WHERE p.status = 'Active'
       ORDER BY p.name`,
      [customer.branch_id]
    );

    return res.status(200).json({ success: true, data: result.rows });
  } catch (err) {
    console.error('[CustomerPortal] GET /products error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load products.' });
  }
});

router.get('/sales-agents', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customer = await getLinkedCustomer(pool, req.currentUser.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer record not found.' });
    }

    const result = await pool.query(
      `SELECT u.id AS sales_agent_id,
              COALESCE(NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), 'Sales Agent') AS sales_agent_name,
              u.employee_id,
              CASE WHEN c.assigned_sales_agent_id = u.id THEN TRUE ELSE FALSE END AS is_assigned
       FROM users u
       JOIN roles r ON r.role_id = u.role_id AND r.slug = 'sales_staff'
       LEFT JOIN customers c ON c.customer_id = $1
       WHERE u.branch_id = $2
         AND COALESCE(u.status, 'Active') = 'Active'
       ORDER BY is_assigned DESC, sales_agent_name ASC`,
      [customer.customer_id, customer.branch_id]
    );

    return res.status(200).json({
      success: true,
      data: result.rows,
      assigned_sales_agent_id: customer.assigned_sales_agent_id || null,
      assigned_sales_agent_name: customer.assigned_sales_agent_name || null,
    });
  } catch (err) {
    console.error('[CustomerPortal] GET /sales-agents error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load sales agents.' });
  }
});

router.get('/purchase-requests', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customer = await getLinkedCustomer(pool, req.currentUser.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer record not found.' });
    }

    const result = await pool.query(
      `SELECT pr.request_id, pr.status, pr.notes, pr.agent_reply, pr.reviewed_at, pr.created_at, pr.updated_at,
              pr.sales_agent_id, pr.request_type, pr.referred_full_name, pr.referred_phone,
              pr.referred_address, pr.referred_customer_id,
              ${REFERRAL_VISIT_SELECT}
       FROM purchase_requests pr
       ${REFERRAL_VISIT_JOIN}
       WHERE pr.customer_id = $1
       ORDER BY pr.created_at DESC`,
      [customer.customer_id]
    );

    const ids = result.rows.map((r) => r.request_id);
    let itemsByRequest = {};
    if (ids.length) {
      const items = await pool.query(
        `SELECT pri.request_id, pri.item_id, pri.product_id, pri.quantity, pri.notes,
                p.name AS product_name, p.sku, p.image_url, p.unit_price
         FROM purchase_request_items pri
         JOIN products p ON p.id = pri.product_id
         WHERE pri.request_id = ANY($1::int[])`,
        [ids]
      );
      itemsByRequest = items.rows.reduce((acc, row) => {
        if (!acc[row.request_id]) acc[row.request_id] = [];
        acc[row.request_id].push(row);
        return acc;
      }, {});
    }

    const data = result.rows.map((row) => {
      const { visit_outcome: _outcome, ...mapped } = mapPurchaseRequestRow({
        ...row,
        items: itemsByRequest[row.request_id] || [],
      });
      return mapped;
    });

    return res.status(200).json({ success: true, data });
  } catch (err) {
    console.error('[CustomerPortal] GET /purchase-requests error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load purchase requests.' });
  }
});

router.post('/purchase-requests', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customer = await getLinkedCustomer(pool, req.currentUser.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer record not found.' });
    }

    const {
      items, notes, payment_terms, pay_type, request_type, sales_agent_id,
      referred_full_name, referred_phone, referred_address,
    } = req.body;
    const requestType = String(request_type || 'purchase').trim().toLowerCase();
    const isReferral = requestType === 'referral';
    const isAssistance = requestType === 'assistance';
    const noteText = notes ? String(notes).trim() : '';
    const itemRows = !isReferral && Array.isArray(items) ? items : [];

    if (isReferral) {
      const referralError = validateReferralPayload({
        referred_full_name,
        referred_phone,
        referred_address,
      });
      if (referralError) {
        return res.status(400).json({ success: false, message: referralError });
      }
      if (digitsOnly(referred_phone) && digitsOnly(referred_phone) === digitsOnly(customer.contact_phone)) {
        return res.status(400).json({
          success: false,
          message: 'Enter the contact number of the person you are referring.',
        });
      }
    } else if (isAssistance) {
      if (!noteText) {
        return res.status(400).json({
          success: false,
          message: 'Describe the assistance you need so your sales agent can follow up.',
        });
      }
    } else if (!itemRows.length) {
      return res.status(400).json({ success: false, message: 'At least one product line is required.' });
    }

    const normalized = itemRows.map((item) => ({
      product_id: Number(item.product_id),
      quantity: Number(item.quantity),
      notes: item.notes ? String(item.notes).trim() : null,
    }));

    if (normalized.some((item) => !Number.isInteger(item.product_id) || item.product_id <= 0
      || !Number.isInteger(item.quantity) || item.quantity <= 0)) {
      return res.status(400).json({ success: false, message: 'Each item needs a valid product and quantity.' });
    }

    const requestedPayType = String(pay_type || payment_terms || 'cash').trim().toLowerCase();
    const isCreditPurchase = !isAssistance && !isReferral && (
      requestedPayType === 'installment'
      || requestedPayType === 'credit'
      || Number(req.body.term_months) > 0
    );
    if (isCreditPurchase && Number(customer.credit_limit) <= 0) {
      return res.status(403).json({
        success: false,
        message: 'Credit purchases are unavailable until your credit limit is approved.',
      });
    }

    let salesAgentId = await resolveSalesAgentIdForCustomer(pool, customer.customer_id);
    const requestedAgentId = Number(sales_agent_id);
    if (isReferral && !(Number.isInteger(requestedAgentId) && requestedAgentId > 0)) {
      return res.status(400).json({ success: false, message: 'Select a sales agent for this referral.' });
    }
    if (Number.isInteger(requestedAgentId) && requestedAgentId > 0) {
      const agentCheck = await pool.query(
        `SELECT id
         FROM users
         WHERE id = $1
           AND role_id = (SELECT role_id FROM roles WHERE slug = 'sales_staff' LIMIT 1)
           AND branch_id = $2
           AND COALESCE(status, 'Active') = 'Active'
         LIMIT 1`,
        [requestedAgentId, customer.branch_id]
      );
      if (!agentCheck.rows.length) {
        return res.status(400).json({
          success: false,
          message: 'The selected sales agent is not available for your branch.',
        });
      }
      // Prefer the assigned agent for purchases; referrals and assistance may name a branch agent.
      if (isAssistance || isReferral || !salesAgentId) {
        salesAgentId = requestedAgentId;
      }
    }
    if (!salesAgentId) {
      return res.status(400).json({
        success: false,
        message: 'No sales agent is assigned to your account yet. Please contact your branch.',
      });
    }

    const storedNotes = isAssistance
      ? `[Assistance] ${noteText}`
      : (noteText || null);
    const storedType = isReferral ? 'referral' : (isAssistance ? 'assistance' : 'purchase');
    let referredCustomerId = null;
    if (isReferral) {
      const match = await findSameBranchPhoneMatch(pool, {
        phone: referred_phone,
        name: referred_full_name,
        branchId: customer.branch_id,
        excludeCustomerId: customer.customer_id,
      });
      referredCustomerId = match?.customer_id || null;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const requestResult = await client.query(
        `INSERT INTO purchase_requests (
           customer_id, branch_id, sales_agent_id, status, notes, request_type,
           referred_full_name, referred_phone, referred_address, referred_customer_id
         )
         VALUES ($1, $2, $3, 'Pending', $4, $5, $6, $7, $8, $9)
         RETURNING request_id, status, created_at`,
        [
          customer.customer_id,
          customer.branch_id,
          salesAgentId,
          storedNotes,
          storedType,
          isReferral ? String(referred_full_name).trim() : null,
          isReferral ? String(referred_phone).trim() : null,
          isReferral ? String(referred_address).trim() : null,
          referredCustomerId,
        ]
      );
      const requestId = requestResult.rows[0].request_id;

      for (const item of normalized) {
        await client.query(
          `INSERT INTO purchase_request_items (request_id, product_id, quantity, notes)
           VALUES ($1, $2, $3, $4)`,
          [requestId, item.product_id, item.quantity, item.notes]
        );
      }
      await client.query('COMMIT');

      const customerName = [customer.first_name, customer.last_name]
        .map((part) => String(part || '').trim())
        .filter(Boolean)
        .join(' ') || 'A customer';
      try {
        await notifyPurchaseRequestSalesAgent(pool, {
          salesAgentId,
          requestId,
          customerName,
          requestType: storedType,
        });
      } catch (notifyErr) {
        console.error('[CustomerPortal] referral notify failed:', notifyErr.message);
      }

      return res.status(201).json({
        success: true,
        message: isReferral
          ? 'Referral submitted. The selected sales agent will review it and can schedule a visit.'
          : isAssistance
            ? 'Assistance request submitted. Your sales agent will review it.'
            : 'Purchase request submitted. Your sales agent will review it.',
        data: {
          request_id: requestId,
          ...requestResult.rows[0],
          request_type: storedType,
        },
      });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('[CustomerPortal] POST /purchase-requests error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to submit purchase request.' });
  }
});

const PAYMENT_SELECT = `
  cp.collectionpayment_id,
  cp.amount,
  cp.payment_date,
  cp.payment_time,
  cp.status,
  cp.reference_number,
  cp.receipt_number AS collection_receipt_number,
  cp.early_settlement_discount,
  cp.early_settlement_invoice_id,
  pm.method_name AS payment_method,
  COALESCE(NULLIF(CONCAT_WS(' ', col.first_name, col.last_name), ''), 'Collector') AS collector_name,
  dr.receipts_id,
  COALESCE(dr.receipt_number, cp.receipt_number) AS receipt_number,
  dr.receipt_date,
  ch.previous_balance,
  ch.remaining_balance,
  ch.payment_status AS ledger_status,
  ch.sales_id,
  si.invoice_number,
  es.invoice_number AS early_settlement_invoice_number,
  (
    SELECT COALESCE(json_agg(json_build_object(
      'sales_invoices_id', linked.sales_invoices_id,
      'invoice_number', linked.invoice_number
    ) ORDER BY linked.invoice_number), '[]'::json)
    FROM (
      SELECT DISTINCT si2.sales_invoices_id, si2.invoice_number
      FROM credit_history ch2
      JOIN sales_invoices si2 ON si2.sales_invoices_id = ch2.sales_id
      WHERE ch2.collection_id = cp.collectionpayment_id
    ) linked
  ) AS invoices
`;

router.get('/overdue', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customer = await getLinkedCustomer(pool, req.currentUser.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer record not found.' });
    }
    const data = await loadOverdueAccounts(pool, { id: req.currentUser.id, roleSlug: 'customer' }, {
      customerId: customer.customer_id,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    console.error('[CustomerPortal] GET /overdue error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load overdue information.' });
  }
});

router.get('/payments', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customer = await getLinkedCustomer(pool, req.currentUser.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer record not found.' });
    }

    const { start_date: startDate, end_date: endDate, payment_method: paymentMethod } = req.query;
    const conditions = ['cp.customer_id = $1'];
    const params = [customer.customer_id];
    let pIdx = 2;

    if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(String(startDate))) {
      conditions.push(`cp.payment_date >= $${pIdx++}`);
      params.push(startDate);
    }
    if (endDate && /^\d{4}-\d{2}-\d{2}$/.test(String(endDate))) {
      conditions.push(`cp.payment_date <= $${pIdx++}`);
      params.push(endDate);
    }
    if (paymentMethod && paymentMethod !== 'All') {
      conditions.push(`pm.method_name ILIKE $${pIdx++}`);
      params.push(paymentMethod);
    }

    const result = await pool.query(
      `SELECT ${PAYMENT_SELECT}
       FROM collection_payment cp
       LEFT JOIN payment_methods pm ON pm.payment_method_id = cp.payment_method_id
       LEFT JOIN users col ON col.id = cp.collector_id
       LEFT JOIN digital_receipts dr ON dr.collection_id = cp.collectionpayment_id
       LEFT JOIN LATERAL (
         SELECT ch.previous_balance, ch.remaining_balance, ch.payment_status, ch.sales_id
         FROM credit_history ch
         WHERE ch.collection_id = cp.collectionpayment_id
         ORDER BY ch.credit_id DESC
         LIMIT 1
       ) ch ON TRUE
       LEFT JOIN sales_invoices si ON si.sales_invoices_id = ch.sales_id
       LEFT JOIN sales_invoices es ON es.sales_invoices_id = cp.early_settlement_invoice_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY cp.payment_date DESC, cp.payment_time DESC NULLS LAST, cp.collectionpayment_id DESC`,
      params
    );

    return res.status(200).json({ success: true, data: result.rows, count: result.rows.length });
  } catch (err) {
    console.error('[CustomerPortal] GET /payments error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load payment history.' });
  }
});

router.get('/invoices', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customer = await getLinkedCustomer(pool, req.currentUser.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer record not found.' });
    }
    const invoices = await loadCustomerInvoices(pool, customer.customer_id);
    return res.status(200).json({ success: true, data: invoices, count: invoices.length });
  } catch (err) {
    console.error('[CustomerPortal] GET /invoices error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load invoices.' });
  }
});

router.get('/invoices/:id', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customer = await getLinkedCustomer(pool, req.currentUser.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer record not found.' });
    }
    const invoiceId = Number(req.params.id);
    if (!Number.isFinite(invoiceId)) {
      return res.status(400).json({ success: false, message: 'Invalid invoice ID.' });
    }
    let invoice = await getCustomerInvoice(pool, customer.customer_id, invoiceId);
    if (!invoice) {
      return res.status(404).json({ success: false, message: 'Invoice not found.' });
    }
    if (String(invoice.payment_status) === 'Overdue') {
      const explanations = await loadOverdueExplanations(pool, [customer.customer_id]);
      invoice = attachInvoiceRecordedOverdueReason(
        invoice,
        explanations.get(Number(customer.customer_id)) || null,
        explainOverdueAccount,
      );
    }
    return res.status(200).json({ success: true, data: invoice });
  } catch (err) {
    console.error('[CustomerPortal] GET /invoices/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load invoice.' });
  }
});

router.get('/ledger', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customer = await getLinkedCustomer(pool, req.currentUser.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer record not found.' });
    }

    const ledger = await loadCustomerPaymentLedger(pool, customer.customer_id, req.query);
    return res.status(200).json({
      success: true,
      data: ledger.data,
      count: ledger.data.length,
      summary: ledger.summary,
      pagination: ledger.pagination,
    });
  } catch (err) {
    console.error('[CustomerPortal] GET /ledger error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load payment ledger.' });
  }
});

router.get('/ledger/:id', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customer = await getLinkedCustomer(pool, req.currentUser.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer record not found.' });
    }

    const creditId = Number(req.params.id);
    if (!Number.isFinite(creditId) || creditId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid payment record id.' });
    }

    const row = await loadCustomerPaymentLedgerById(pool, customer.customer_id, creditId);
    if (!row) {
      return res.status(404).json({ success: false, message: 'Payment record not found.' });
    }
    return res.status(200).json({ success: true, data: row });
  } catch (err) {
    console.error('[CustomerPortal] GET /ledger/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load payment record.' });
  }
});

router.get('/receipts', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customer = await getLinkedCustomer(pool, req.currentUser.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer record not found.' });
    }

    const result = await pool.query(
      `SELECT ${PAYMENT_SELECT}
       FROM digital_receipts dr
       JOIN collection_payment cp ON cp.collectionpayment_id = dr.collection_id
       LEFT JOIN payment_methods pm ON pm.payment_method_id = cp.payment_method_id
       LEFT JOIN users col ON col.id = cp.collector_id
       LEFT JOIN LATERAL (
         SELECT ch.previous_balance, ch.remaining_balance, ch.payment_status, ch.sales_id
         FROM credit_history ch
         WHERE ch.collection_id = cp.collectionpayment_id
         ORDER BY ch.credit_id DESC
         LIMIT 1
       ) ch ON TRUE
       LEFT JOIN sales_invoices si ON si.sales_invoices_id = ch.sales_id
       LEFT JOIN sales_invoices es ON es.sales_invoices_id = cp.early_settlement_invoice_id
       WHERE cp.customer_id = $1
       ORDER BY dr.receipt_date DESC, dr.receipts_id DESC`,
      [customer.customer_id]
    );

    return res.status(200).json({ success: true, data: result.rows, count: result.rows.length });
  } catch (err) {
    console.error('[CustomerPortal] GET /receipts error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load digital receipts.' });
  }
});

router.get('/receipts/:id', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customer = await getLinkedCustomer(pool, req.currentUser.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer record not found.' });
    }

    const receiptId = Number(req.params.id);
    if (!Number.isFinite(receiptId)) {
      return res.status(400).json({ success: false, message: 'Invalid receipt ID.' });
    }

    const result = await pool.query(
      `SELECT ${PAYMENT_SELECT},
              c.customer_code,
              c.address AS customer_address,
              c.contact_phone AS customer_phone,
              b.name AS branch_name
       FROM digital_receipts dr
       JOIN collection_payment cp ON cp.collectionpayment_id = dr.collection_id
       JOIN customers c ON c.customer_id = cp.customer_id
       JOIN branches b ON b.id = cp.branch_id
       LEFT JOIN payment_methods pm ON pm.payment_method_id = cp.payment_method_id
       LEFT JOIN users col ON col.id = cp.collector_id
       LEFT JOIN LATERAL (
         SELECT ch.previous_balance, ch.remaining_balance, ch.payment_status, ch.sales_id
         FROM credit_history ch
         WHERE ch.collection_id = cp.collectionpayment_id
         ORDER BY ch.credit_id DESC
         LIMIT 1
       ) ch ON TRUE
       LEFT JOIN sales_invoices si ON si.sales_invoices_id = ch.sales_id
       LEFT JOIN sales_invoices es ON es.sales_invoices_id = cp.early_settlement_invoice_id
       WHERE dr.receipts_id = $1 AND cp.customer_id = $2`,
      [receiptId, customer.customer_id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Receipt not found.' });
    }

    return res.status(200).json({ success: true, data: result.rows[0] });
  } catch (err) {
    console.error('[CustomerPortal] GET /receipts/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load receipt.' });
  }
});

router.get('/statements/summary', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customer = await getLinkedCustomer(pool, req.currentUser.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer record not found.' });
    }

    const payments = await pool.query(
      `SELECT DATE_TRUNC('month', cp.payment_date)::date AS month_start,
              COALESCE(SUM(cp.amount), 0) AS total_paid
       FROM collection_payment cp
       WHERE cp.customer_id = $1
       GROUP BY DATE_TRUNC('month', cp.payment_date)
       ORDER BY month_start DESC
       LIMIT 12`,
      [customer.customer_id]
    );

    return res.status(200).json({
      success: true,
      data: {
        outstanding_balance: Number(customer.outstanding_balance || 0),
        months: payments.rows.map((row) => ({
          month_start: row.month_start,
          total_paid: Number(row.total_paid),
        })),
      },
    });
  } catch (err) {
    console.error('[CustomerPortal] GET /statements/summary error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load statement summary.' });
  }
});

export default router;
