import express from 'express';
import { requireRole, isUnscoped } from '../middleware/auth.js';
import {
  purchaseRequestListFilter,
  userCanManagePurchaseRequest,
  assignSalesAgentToCustomer,
  getPurchaseRequestDetail,
  purchaseRequestStatusMove,
  confirmBlockReason,
  notifyPurchaseRequestCustomer,
  OPEN_VISIT_REFERRAL_SQL,
  mapPurchaseRequestRow,
  ensureReferralVisitCustomer,
  inferRequestType,
  REFERRAL_VISIT_SELECT,
  REFERRAL_VISIT_JOIN,
  linkReferralVisit,
  linkReferralCustomer,
  syncReferralFromVisit,
  attachOpenReferralsToVisit,
} from '../lib/purchaseRequests.js';
import {
  FIELD_VISIT_STATUS_SET,
  ACTIVE_FIELD_VISIT_STATUSES,
  CLOSED_FIELD_VISIT_STATUS_SET,
  normalizeFieldVisitStatus,
  resolveSalesRouteStatusFilter,
} from '../lib/fieldVisitStatuses.js';
import {
  CREDIT_INVESTIGATION_FROM,
  CREDIT_INVESTIGATION_SELECT,
} from '../lib/creditInvestigationQueries.js';
import { notifyCreditInvestigationSubmitted } from '../lib/creditInvestigationNotifications.js';
import {
  buildCustomerCreditEvidence,
  createCreditReview,
  resubmitCreditReview,
  mapCreditReviewApiRow,
  updateRequestedPaymentDueDay,
} from '../lib/creditReview.js';
import { requireCreditConsent } from '../lib/creditConsent.js';
import {
  convertRecommendationToCi,
  listCreditRecommendations,
  updateRecommendationStatus,
} from '../lib/creditRecommendations.js';
import { applySalesInvoice } from '../lib/salesInvoiceWrite.js';
import { calculateSalesPricing } from '../lib/salesPricingPolicy.js';
import { nextPaymentDueDate, normalizePaymentDueDay } from '../lib/paymentDueDay.js';
import {
  notifyFarSubmittedToBranchManagers,
  notifyInvoicePendingReview,
  notifyOverdueAccounts,
  notifyScheduleAssigned,
  publishStockAlerts,
} from '../lib/operationalNotifications.js';
import { AUDIT_STATUS, writeAuditFromReq } from '../lib/auditLog.js';
import {
  AREA_ASSIGNMENT_FROM,
  AREA_ASSIGNMENT_SELECT,
  AREA_ASSIGNMENT_TERMINAL_STATUSES,
  autoCloseStaleAssignments,
  discoverAreaCustomers,
  fetchAssignmentOutcomeStats,
  isValidDate,
  loadAssignmentProducts,
  positiveInteger,
  resolveScopeDates,
  withProducts,
} from '../lib/salesAreaAssignments.js';
import { optimizeFieldStops } from '../lib/fieldRouteOptimize.js';
import { manilaDateString } from '../lib/sawCollection.js';
import {
  SALES_ASSIGNMENT_OUTCOMES,
  isValidSalesFarOutcome,
  isFarEditableNow,
  validateSalesFarEvidence,
  hasFarPhotoEvidence,
  buildFarRevisionSnapshot,
} from '../lib/fieldActivityReports.js';

const router = express.Router();

const VISIT_TYPES = new Set(['Collection', 'Sales']);
const VISIT_STATUSES = FIELD_VISIT_STATUS_SET;

async function getInvoice(invoiceIdentifier, user) {
  const pool = user.pool;
  const identifier = String(invoiceIdentifier || '').trim();

  if (!identifier) return null;

  const conditions = ['(si.sales_invoices_id::text = $1 OR si.invoice_number = $1)'];
  const params = [identifier];

  if (user.roleSlug === 'sales_staff') {
    conditions.push('si.sales_agent_id = $2');
    params.push(user.id);
  } else if (!isUnscoped(user)) {
    conditions.push('si.branch_id = $2');
    params.push(user.branchId);
  }

  const result = await pool.query(
    `SELECT
       si.sales_invoices_id,
       si.invoice_number,
       si.customer_id,
       c.first_name,
       c.middle_name,
       c.last_name,
       COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name), ''), 'Customer') AS customer_name,
       si.sales_agent_id,
       agent.full_name AS sales_agent_name,
       si.branch_id,
       b.name AS branch_name,
       si.total_amount,
       si.status,
       si.invoices_date::text AS invoices_date,
       si.due_date::text AS due_date,
       si.notes,
       si.pay_type,
       si.down_payment,
       si.term_months,
       si.monthly_amount,
       si.first_due_date::text AS first_due_date,
       si.payment_arrangement,
       si.original_total_amount,
       si.discount_rate,
       si.discount_amount,
       si.final_obligation,
       si.pricing_policy_version,
       si.purchase_bracket,
       si.original_maturity_date::text AS original_maturity_date,
      si.spot_cash_settlement,
       pm.method_name AS payment_method,
      pay.reference_number AS gcash_reference,
      pay.receipt_number AS payment_receipt_number,
      pay.amount::float AS payment_amount,
      pay.payment_proof_image,
      CASE
        WHEN pay.payment_proof_image IS NOT NULL AND BTRIM(pay.payment_proof_image) <> '' THEN TRUE
        ELSE FALSE
      END AS has_payment_proof,
      pay.payment_date::text AS payment_date,
      pay.payment_time::text AS payment_time,
       si.created_at,
       si.updated_at
     FROM sales_invoices si
     LEFT JOIN customers c ON c.customer_id = si.customer_id
     LEFT JOIN users agent ON agent.id = si.sales_agent_id
     LEFT JOIN branches b ON b.id = si.branch_id
     LEFT JOIN payment_methods pm ON pm.payment_method_id = si.payment_method_id
     LEFT JOIN LATERAL (
       SELECT cp.reference_number, cp.receipt_number, cp.amount, cp.payment_proof_image,
              cp.payment_date, cp.payment_time
       FROM credit_history ch
       JOIN collection_payment cp ON cp.collectionpayment_id = ch.collection_id
       WHERE ch.sales_id = si.sales_invoices_id
         AND cp.status <> 'Cancelled'
       ORDER BY ch.credit_id DESC
       LIMIT 1
     ) pay ON TRUE
     WHERE ${conditions.join(' AND ')}`,
    params
  );

  return result.rows[0] || null;
}

async function getInvoiceItems(invoiceId, user) {
  const result = await user.pool.query(
    `SELECT
       sii.sales_invoices_items_id,
       sii.invoices_id AS invoice_id,
       sii.product_id,
       p.name AS product_name,
       p.sku,
       sii.quantity,
       sii.unit_price,
       sii.line_total,
       sii.created_at
     FROM sales_invoice_items sii
     JOIN products p ON p.id = sii.product_id
     WHERE sii.invoices_id = $1
     ORDER BY sii.sales_invoices_items_id`,
    [invoiceId]
  );

  return result.rows;
}

async function getVisit(pool, visitId, userId) {
  const result = await pool.query(
    `SELECT
       fv.visit_id,
       fv.customer_id,
       c.first_name,
       c.middle_name,
       c.last_name,
       COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name), ''), 'Customer') AS customer_name,
       c.address,
       c.latitude,
       c.longitude,
       c.contact_phone,
       c.contact_person_fname,
       c.contact_person_mname,
       c.contact_person_lname,
       c.contact_person_phone,
       c.status AS customer_status,
       fv.user_id,
       u.first_name AS agent_first_name,
       u.last_name AS agent_last_name,
       COALESCE(NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), 'Sales Agent') AS agent_name,
       fv.visit_type,
       fv.scheduled_date::text AS scheduled_date,
       fv.status,
       fv.visit_outcome,
       fv.visit_remarks,
       fv.visited_at,
       fv.created_at,
       fv.updated_at
     FROM field_visits fv
     JOIN customers c ON c.customer_id = fv.customer_id
     JOIN users u ON u.id = fv.user_id
     WHERE fv.visit_id = $1
       AND fv.user_id = $2`,
    [visitId, userId]
  );

  return result.rows[0] || null;
}

const salesStaffOnly = requireRole(['sales_staff']);
const salesStaffOrOperatingManager = requireRole(['sales_staff', 'operating_manager', 'branch_manager']);

function manilaTodayString() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

async function assertSalesCustomerAccess(pool, user, customerId) {
  const result = await pool.query(
    `SELECT customer_id, branch_id, assigned_sales_agent_id, territory_id
     FROM customers WHERE customer_id = $1`,
    [customerId]
  );
  if (!result.rows.length) return { ok: false, status: 404, message: 'Customer not found.' };
  const row = result.rows[0];
  if (user.branchId != null && row.branch_id !== user.branchId) {
    return { ok: false, status: 403, message: 'Customer is outside your branch.' };
  }
  if (user.roleSlug === 'sales_staff' && row.assigned_sales_agent_id != null && row.assigned_sales_agent_id !== user.id) {
    const visit = await pool.query(
      `SELECT 1 FROM field_visits WHERE customer_id = $1 AND user_id = $2 LIMIT 1`,
      [customerId, user.id]
    );
    if (visit.rows.length) {
      return { ok: true, row, accessMode: 'field_visit' };
    }
    // Day coverage: covering SA may sell without transferring permanent ownership.
    if (row.territory_id != null) {
      const today = manilaTodayString();
      const coverage = await pool.query(
        `SELECT assignment_id
         FROM sales_area_assignments
         WHERE sales_agent_id = $1
           AND territory_id = $2
           AND status IN ('Assigned', 'In Progress')
           AND work_date <= $3::date
           AND COALESCE(end_date, work_date) >= $3::date
         LIMIT 1`,
        [user.id, row.territory_id, today]
      );
      if (coverage.rows.length) {
        return { ok: true, row, accessMode: 'day_coverage' };
      }
    }
    return { ok: false, status: 403, message: 'Customer is not assigned to you.' };
  }
  return { ok: true, row };
}

router.get('/dashboard', salesStaffOnly, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const userId = user.id;
    const today = manilaTodayString();

    const [
      areasToday,
      salesPeriods,
      recentSales,
      topProducts,
      topCustomers,
      ciCounts,
      actionableCredits,
    ] = await Promise.all([
      pool.query(
        `SELECT ${AREA_ASSIGNMENT_SELECT}
         ${AREA_ASSIGNMENT_FROM}
         WHERE saa.sales_agent_id = $1
           AND saa.work_date <= $2::date
           AND COALESCE(saa.end_date, saa.work_date) >= $2::date
           AND saa.status IN ('Assigned', 'In Progress', 'Done')
         ORDER BY
           CASE saa.status
             WHEN 'In Progress' THEN 0
             WHEN 'Assigned' THEN 1
             ELSE 2
           END,
           saa.assignment_id ASC`,
        [userId, today]
      ),
      pool.query(
        `SELECT
           COALESCE(SUM(total_amount) FILTER (WHERE invoices_date = $2::date AND status IN ('Pending Review', 'Confirmed')), 0) AS daily,
           COALESCE(SUM(total_amount) FILTER (WHERE invoices_date >= $2::date - 6 AND status IN ('Pending Review', 'Confirmed')), 0) AS weekly,
           COALESCE(SUM(total_amount) FILTER (WHERE invoices_date >= date_trunc('month', $2::date)::date AND status IN ('Pending Review', 'Confirmed')), 0) AS monthly,
           COUNT(*) FILTER (WHERE invoices_date = $2::date AND status IN ('Pending Review', 'Confirmed'))::int AS sales_logged_today,
           COUNT(*) FILTER (WHERE status = 'Pending Review')::int AS pending_review_total,
           COUNT(*) FILTER (WHERE status = 'Draft')::int AS draft_total
         FROM sales_invoices
         WHERE sales_agent_id = $1
           AND status IN ('Pending Review', 'Confirmed', 'Cancelled', 'Draft')`,
        [userId, today]
      ),
      pool.query(
        `SELECT si.sales_invoices_id, si.invoice_number, si.total_amount, si.status,
                si.invoices_date::text AS invoices_date,
                COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') AS customer_name
         FROM sales_invoices si
         LEFT JOIN customers c ON c.customer_id = si.customer_id
         WHERE si.sales_agent_id = $1
         ORDER BY si.invoices_date DESC, si.sales_invoices_id DESC
         LIMIT 5`,
        [userId]
      ),
      pool.query(
        `SELECT p.name, SUM(sii.quantity)::int AS units
         FROM sales_invoice_items sii
         JOIN sales_invoices si ON si.sales_invoices_id = sii.invoices_id
         JOIN products p ON p.id = sii.product_id
         WHERE si.sales_agent_id = $1 AND si.invoices_date >= $2::date - 30
         GROUP BY p.name
         ORDER BY units DESC
         LIMIT 5`,
        [userId, today]
      ),
      pool.query(
        `SELECT COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') AS name,
                SUM(si.total_amount) AS revenue
         FROM sales_invoices si
         JOIN customers c ON c.customer_id = si.customer_id
         WHERE si.sales_agent_id = $1 AND si.invoices_date >= $2::date - 90
         GROUP BY c.customer_id, c.first_name, c.last_name
         ORDER BY revenue DESC
         LIMIT 5`,
        [userId, today]
      ),
      pool.query(
        `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE status IN ('Pending', 'Revision Requested'))::int AS pending,
           COUNT(*) FILTER (WHERE status = 'Approved')::int AS approved,
           COUNT(*) FILTER (WHERE status IN ('Rejected', 'Revision Requested'))::int AS needs_action
         FROM credit_investigations
         WHERE submitted_by = $1`,
        [userId]
      ),
      pool.query(
        `SELECT
           ci.ci_id,
           ci.status,
           ci.request_reason,
           ci.purpose,
           ci.updated_at,
           ci.created_at,
           COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') AS customer_name
         FROM credit_investigations ci
         JOIN customers c ON c.customer_id = ci.customer_id
         WHERE ci.submitted_by = $1
           AND ci.status IN ('Rejected', 'Revision Requested')
         ORDER BY ci.updated_at DESC NULLS LAST, ci.created_at DESC
         LIMIT 5`,
        [userId]
      ),
    ]);

    const assignments = areasToday.rows || [];
    const areasAssigned = assignments.length;
    const areasDone = assignments.filter((row) => row.status === 'Done').length;
    const areasInProgress = assignments.filter((row) => row.status === 'In Progress').length;
    const sp = salesPeriods.rows[0] || {};
    const ciRow = ciCounts.rows[0] || {};

    return res.status(200).json({
      success: true,
      data: {
        summary: {
          areasAssignedToday: areasAssigned,
          areasCompletedToday: areasDone,
          areasInProgressToday: areasInProgress,
          areaProgress: areasAssigned > 0 ? Math.round((areasDone / areasAssigned) * 100) : 0,
          salesLogged: Number(sp.sales_logged_today) || 0,
          pendingReviewInvoices: Number(sp.pending_review_total) || 0,
          draftInvoices: Number(sp.draft_total) || 0,
          creditInvestigationsPending: Number(ciRow.pending) || 0,
          creditInvestigationsNeedsAction: Number(ciRow.needs_action) || 0,
          creditInvestigationsTotal: Number(ciRow.total) || 0,
          // Legacy aliases kept so older clients don't crash
          accountsToVisit: areasAssigned,
          completedVisits: areasDone,
          pendingVisits: Math.max(0, areasAssigned - areasDone),
          visitProgress: areasAssigned > 0 ? Math.round((areasDone / areasAssigned) * 100) : 0,
        },
        todayAssignments: assignments.map((row) => ({
          assignmentId: row.assignment_id,
          areaName: row.area_name,
          workDate: row.work_date,
          status: row.status,
          coverageNotes: row.coverage_notes || null,
          territoryName: row.territory_name || null,
          branchName: row.branch_name || null,
        })),
        analytics: {
          dailyRevenue: Number(sp.daily) || 0,
          weeklyRevenue: Number(sp.weekly) || 0,
          monthlyRevenue: Number(sp.monthly) || 0,
          topProducts: topProducts.rows.map((r) => ({ name: r.name, units: r.units })),
          topCustomers: topCustomers.rows.map((r) => ({
            name: r.name,
            revenue: Number(r.revenue) || 0,
          })),
        },
        recentSales: recentSales.rows.map((r) => ({
          id: r.sales_invoices_id,
          invoiceNumber: r.invoice_number,
          customerName: r.customer_name,
          totalAmount: Number(r.total_amount) || 0,
          status: r.status,
          date: r.invoices_date,
        })),
        // Warehouse low-stock monitoring belongs to Inventory Staff; keep empty for older clients.
        lowStockItems: [],
        creditReviewsNeedingAttention: actionableCredits.rows.map((r) => ({
          id: r.ci_id,
          status: r.status,
          customerName: r.customer_name,
          reason: r.request_reason || r.purpose || null,
          updatedAt: r.updated_at || r.created_at,
        })),
      },
    });
  } catch (err) {
    console.error('[Sales] GET /dashboard error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load dashboard.' });
  }
});

router.post('/credit-investigations', salesStaffOnly, async (req, res) => {
  const client = await req.app.locals.pool.connect();
  try {
    const user = req.currentUser;
    const customerId = Number(req.body.customer_id);
    const requestReason = req.body.request_reason || req.body.purpose;
    const requestedCreditLimit = req.body.requested_credit_limit;
    const requestedPaymentDueDay = req.body.requested_payment_due_day;
    const requestRemarks = req.body.request_remarks || req.body.form_remarks;
    const resubmitCiId = req.body.resubmit_ci_id != null && req.body.resubmit_ci_id !== ''
      ? Number(req.body.resubmit_ci_id)
      : null;
    const recommendationId = req.body.recommendation_id != null && req.body.recommendation_id !== ''
      ? Number(req.body.recommendation_id)
      : null;

    if (!Number.isFinite(customerId)) {
      return res.status(400).json({ success: false, message: 'Customer is required.' });
    }

    let creditConsent;
    try {
      creditConsent = requireCreditConsent(req.body);
    } catch (consentErr) {
      return res.status(consentErr.status || 400).json({ success: false, message: consentErr.message });
    }

    const access = await assertSalesCustomerAccess(client, user, customerId);
    if (!access.ok) {
      return res.status(access.status).json({ success: false, message: access.message });
    }

    const submitterMeta = await client.query(
      `SELECT COALESCE(NULLIF(TRIM(full_name), ''), email) AS display_name FROM users WHERE id = $1`,
      [user.id]
    );
    const submitterName = submitterMeta.rows[0]?.display_name || 'Sales agent';

    const creditLimitRes = await client.query(
      `SELECT COALESCE(credit_limit, 0) AS credit_limit
       FROM customer_credit_info WHERE customer_id = $1`,
      [customerId]
    );
    const hasApprovedCredit = Number(creditLimitRes.rows[0]?.credit_limit || 0) > 0;
    const creditProfile = req.body.credit_profile && typeof req.body.credit_profile === 'object'
      ? req.body.credit_profile
      : null;
    let effectiveReason = requestReason;
    if (!hasApprovedCredit && !Number.isFinite(resubmitCiId)) {
      effectiveReason = 'First installment';
    }

    // Auto-detect open revision for this customer when Sales re-requests without an explicit id.
    let targetResubmitId = Number.isFinite(resubmitCiId) ? resubmitCiId : null;
    if (!targetResubmitId) {
      const openRevision = await client.query(
        `SELECT ci_id FROM credit_investigations
         WHERE customer_id = $1
           AND submitted_by = $2
           AND status = 'Revision Requested'
         ORDER BY updated_at DESC NULLS LAST, created_at DESC
         LIMIT 1`,
        [customerId, user.id]
      );
      if (openRevision.rows.length) {
        targetResubmitId = Number(openRevision.rows[0].ci_id);
      }
    }

    if (!targetResubmitId && !hasApprovedCredit && !creditProfile) {
      return res.status(400).json({
        success: false,
        message: 'First credit application requires civil status, alternate contact, employment, and government ID details.',
      });
    }

    await client.query('BEGIN');

    const created = targetResubmitId
      ? await resubmitCreditReview(client, {
        ciId: targetResubmitId,
        submittedBy: user.id,
        requestReason: effectiveReason || requestReason,
        requestedCreditLimit,
        requestedPaymentDueDay,
        requestRemarks,
        creditProfile: !hasApprovedCredit ? creditProfile : null,
        creditConsent,
      })
      : await createCreditReview(client, {
        customerId,
        branchId: access.row.branch_id,
        submittedBy: user.id,
        requestReason: effectiveReason,
        requestedCreditLimit,
        requestedPaymentDueDay,
        requestRemarks,
        creditProfile: !hasApprovedCredit ? creditProfile : null,
        creditConsent,
      });

    if (Number.isFinite(recommendationId) && recommendationId > 0 && !created.resubmitted) {
      try {
        await updateRecommendationStatus(client, {
          recommendationId,
          branchId: access.row.branch_id,
          status: 'Converted to CI',
          actorId: user.id,
          convertedCiId: created.row.ci_id,
        });
      } catch (linkErr) {
        // Non-fatal: CI was created; recommendation link is best-effort.
        console.error('[Sales] link recommendation after CI:', linkErr.message);
      }
    }

    await client.query('COMMIT');

    const customerName = created.evidence?.customer?.name || 'Customer';
    await notifyCreditInvestigationSubmitted(req.app.locals.pool, {
      branchId: access.row.branch_id,
      ciId: created.row.ci_id,
      customerName,
      submitterName,
    });

    const dueDayMsg = created.row.requested_payment_due_day != null
      ? ` Preferred due day: every ${created.row.requested_payment_due_day}.`
      : '';
    const activityLabel = created.pendingUpdate
      ? 'Update Credit Investigation'
      : (created.resubmitted ? 'Resubmit Credit Investigation' : 'Submit Credit Investigation');
    const responseMessage = created.pendingUpdate
      ? `Credit review updated for Branch Manager decision.${dueDayMsg}`
      : (created.resubmitted
        ? `Revised credit review resubmitted for Branch Manager decision.${dueDayMsg}`
        : `Credit review submitted for Branch Manager decision.${dueDayMsg}`);

    const consentVersion = created.row.credit_consent_version || creditConsent.version;
    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Sales',
      activity: activityLabel,
      action: activityLabel,
      description: created.pendingUpdate
        ? `Updated credit investigation #${created.row.ci_id} for ${customerName} (preferred due day ${created.row.requested_payment_due_day}; credit consent ${consentVersion}).`
        : (created.resubmitted
          ? `Resubmitted credit investigation #${created.row.ci_id} for ${customerName} after revision request (credit consent ${consentVersion}).`
          : `Submitted credit investigation for ${customerName} (credit consent ${consentVersion}).`),
      status: (created.resubmitted || created.pendingUpdate) ? AUDIT_STATUS.UPDATED : AUDIT_STATUS.CREATED,
      affectedRecord: `credit_investigation:${created.row.ci_id}`,
    });

    return res.status(created.resubmitted || created.pendingUpdate ? 200 : 201).json({
      success: true,
      message: responseMessage,
      data: {
        ...created.row,
        customer_id: customerId,
        customer_name: customerName,
        risk_level: created.row.risk_level,
        resubmitted: Boolean(created.resubmitted),
        pending_update: Boolean(created.pendingUpdate),
      },
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    if (err.status === 409) {
      return res.status(409).json({
        success: false,
        message: err.message,
        data: err.existingId ? { ci_id: err.existingId } : undefined,
      });
    }
    if (err.status) {
      return res.status(err.status).json({ success: false, message: err.message });
    }
    console.error('[Sales] POST /credit-investigations error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to submit credit review.' });
  } finally {
    client.release();
  }
});

router.get('/credit-investigations', salesStaffOnly, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const status = String(req.query.status || '').replace(/\+/g, ' ').trim();
    const params = [user.id];
    let statusSql = '';
    if (status && status !== 'All') {
      if (status === 'Open' || status === 'open') {
        statusSql = ` AND ci.status IN ('Pending', 'Revision Requested')`;
      } else if (status === 'Completed' || status === 'completed' || status === 'History') {
        statusSql = ` AND ci.status IN ('Approved', 'Rejected')`;
      } else if (status === 'Needs BM' || status === 'Pending' || status === 'needs_bm') {
        statusSql = ` AND ci.status = 'Pending'`;
      } else if (status === 'Needs More Info' || status === 'Revision Requested') {
        statusSql = ` AND ci.status = 'Revision Requested'`;
      } else {
      statusSql = ' AND ci.status = $2';
        params.push(status);
      }
    }

    const result = await pool.query(
      `SELECT ${CREDIT_INVESTIGATION_SELECT}
       ${CREDIT_INVESTIGATION_FROM}
       WHERE ci.submitted_by = $1${statusSql}
       ORDER BY ci.created_at DESC
       LIMIT 200`,
      params
    );

    return res.status(200).json({
      success: true,
      data: result.rows.map((row) => mapCreditReviewApiRow(row)),
    });
  } catch (err) {
    console.error('[Sales] GET /credit-investigations error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load your credit reviews.' });
  }
});

router.get('/credit-investigations/:id', salesStaffOnly, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const ciId = Number(req.params.id);
    if (!Number.isFinite(ciId)) {
      return res.status(400).json({ success: false, message: 'Invalid credit review id.' });
    }

    const result = await pool.query(
      `SELECT ${CREDIT_INVESTIGATION_SELECT}
       ${CREDIT_INVESTIGATION_FROM}
       WHERE ci.ci_id = $1 AND ci.submitted_by = $2`,
      [ciId, user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Credit review not found.' });
    }

    const row = result.rows[0];
    let liveEvidence = null;
    if (row.status === 'Pending' || row.status === 'Revision Requested') {
      liveEvidence = await buildCustomerCreditEvidence(pool, row.customer_id);
    }

    return res.status(200).json({
      success: true,
      data: mapCreditReviewApiRow(row, { liveEvidence }),
    });
  } catch (err) {
    console.error('[Sales] GET /credit-investigations/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load credit review.' });
  }
});

router.patch('/credit-investigations/:id/preferred-due-day', salesStaffOnly, async (req, res) => {
  const client = await req.app.locals.pool.connect();
  try {
    const user = req.currentUser;
    const ciId = Number(req.params.id);
    if (!Number.isFinite(ciId)) {
      return res.status(400).json({ success: false, message: 'Invalid credit review id.' });
    }
    const paymentDueDay = req.body.requested_payment_due_day
      ?? req.body.preferred_payment_due_day
      ?? req.body.payment_due_day;

    await client.query('BEGIN');
    const updated = await updateRequestedPaymentDueDay(client, {
      ciId,
      paymentDueDay,
      actorId: user.id,
      requireSubmitterId: user.id,
    });
    await client.query('COMMIT');

    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Sales',
      activity: 'Set Preferred Due Day',
      action: 'Set Preferred Due Day',
      description: `Set customer preferred payment due day to ${updated.requestedPaymentDueDay} on credit investigation #${ciId}.`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `credit_investigation:${ciId}`,
      branchId: updated.row?.branch_id ?? null,
    });

    return res.status(200).json({
      success: true,
      message: `Preferred payment due day set to every ${updated.requestedPaymentDueDay}.`,
      data: mapCreditReviewApiRow(updated.row),
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    if (err.status) {
      return res.status(err.status).json({ success: false, message: err.message });
    }
    console.error('[Sales] PATCH /credit-investigations/:id/preferred-due-day error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to set preferred due day.' });
  } finally {
    client.release();
  }
});

router.get('/customers/:id/credit-review-context', salesStaffOnly, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const customerId = Number(req.params.id);
    if (!Number.isFinite(customerId)) {
      return res.status(400).json({ success: false, message: 'Invalid customer id.' });
    }
    const access = await assertSalesCustomerAccess(pool, user, customerId);
    if (!access.ok) {
      return res.status(access.status).json({ success: false, message: access.message });
    }
    const evidence = await buildCustomerCreditEvidence(pool, customerId);
    return res.status(200).json({ success: true, data: evidence });
  } catch (err) {
    console.error('[Sales] GET /customers/:id/credit-review-context error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load credit review context.' });
  }
});

router.post('/pricing/calculate', salesStaffOnly, async (req, res) => {
  try {
    const user = req.currentUser;
    const customerId = Number(req.body.customer_id);
    if (customerId) {
      const access = await assertSalesCustomerAccess(req.app.locals.pool, user, customerId);
      if (!access.ok) return res.status(access.status).json({ success: false, message: access.message });
    }

    const items = Array.isArray(req.body.items) ? req.body.items : [];
    if (!items.length) return res.status(400).json({ success: false, message: 'At least one product is required.' });
    const ids = items.map((item) => Number(item.product_id)).filter((id) => Number.isInteger(id) && id > 0);
    if (ids.length !== items.length) return res.status(400).json({ success: false, message: 'Invalid product line.' });
    const products = await req.app.locals.pool.query(
      'SELECT id AS product_id, unit_price FROM products WHERE id = ANY($1::int[]) AND status = $2',
      [ids, 'Active']
    );
    const prices = new Map(products.rows.map((row) => [Number(row.product_id), Number(row.unit_price)]));
    if (prices.size !== new Set(ids).size) {
      return res.status(400).json({ success: false, message: 'One or more products are unavailable.' });
    }
    const total = items.reduce((sum, item) => {
      const unitPrice = Number(prices.get(Number(item.product_id)));
      const quantity = Number(item.quantity || 0);
      if (!Number.isFinite(unitPrice) || !Number.isFinite(quantity)) return sum;
      return sum + (unitPrice * quantity);
    }, 0);
    const arrangement = req.body.payment_arrangement || req.body.pay_type;
    const isInstallment = arrangement === 'installment' || arrangement === 'monthly';
    let firstDueDate = req.body.first_due_date;
    let paymentDueDay = null;
    if (isInstallment && customerId) {
      const dueRes = await req.app.locals.pool.query(
        `SELECT payment_due_day FROM customer_credit_info WHERE customer_id = $1`,
        [customerId]
      );
      paymentDueDay = normalizePaymentDueDay(dueRes.rows[0]?.payment_due_day);
      if (paymentDueDay != null) {
        const invoiceDate = req.body.invoices_date
          || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
        firstDueDate = nextPaymentDueDate(invoiceDate, paymentDueDay);
      }
    }
    const calculation = calculateSalesPricing({
      total,
      arrangement,
      invoiceDate: req.body.invoices_date,
      firstDueDate,
    });
    if (calculation.error) return res.status(400).json({ success: false, message: calculation.error, data: calculation });
    return res.status(200).json({
      success: true,
      data: {
        ...calculation,
        payment_due_day: paymentDueDay,
        locked_first_due_date: isInstallment ? firstDueDate || null : null,
      },
    });
  } catch (err) {
    console.error('[Sales] POST /pricing/calculate error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to calculate sale pricing.' });
  }
});

router.get('/credit-recommendations', salesStaffOnly, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
    const status = String(req.query.status || 'New').trim() || 'New';
    const listed = await listCreditRecommendations(pool, {
      branchId: user.branchId || null,
      salesAgentId: user.id,
      status,
      recommendationType: req.query.recommendation_type || null,
      page,
      limit,
    });
    return res.status(200).json({
      success: true,
      data: listed.rows,
      pagination: {
        total: listed.total,
        page,
        limit,
        totalPages: Math.ceil(listed.total / limit) || 0,
      },
    });
  } catch (err) {
    console.error('[Sales] GET /credit-recommendations error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load credit recommendations.' });
  }
});

router.post('/credit-recommendations/:id/convert', salesStaffOnly, async (req, res) => {
  const client = await req.app.locals.pool.connect();
  try {
    const user = req.currentUser;
    const recommendationId = Number(req.params.id);
    if (!Number.isFinite(recommendationId)) {
      return res.status(400).json({ success: false, message: 'Invalid recommendation id.' });
    }

    await client.query('BEGIN');
    const owned = await client.query(
      `SELECT cr.recommendation_id, cr.customer_id, c.assigned_sales_agent_id, c.branch_id
       FROM credit_recommendations cr
       JOIN customers c ON c.customer_id = cr.customer_id
       WHERE cr.recommendation_id = $1`,
      [recommendationId]
    );
    if (!owned.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Recommendation not found.' });
    }
    const row = owned.rows[0];
    if (Number(row.assigned_sales_agent_id) !== Number(user.id)) {
      await client.query('ROLLBACK');
      return res.status(403).json({
        success: false,
        message: 'You can only convert recommendations for your assigned customers.',
      });
    }

    const creditProfile = req.body.credit_profile && typeof req.body.credit_profile === 'object'
      ? req.body.credit_profile
      : null;
    let creditConsent;
    try {
      creditConsent = requireCreditConsent(req.body);
    } catch (consentErr) {
      await client.query('ROLLBACK');
      return res.status(consentErr.status || 400).json({ success: false, message: consentErr.message });
    }
    const converted = await convertRecommendationToCi(client, {
      recommendationId,
      branchId: row.branch_id,
      submittedBy: user.id,
      requestReason: req.body.request_reason || null,
      requestedCreditLimit: req.body.requested_credit_limit,
      requestedPaymentDueDay: req.body.requested_payment_due_day,
      requestRemarks: req.body.request_remarks || null,
      creditProfile,
      creditConsent,
    });
    await client.query('COMMIT');

    await notifyCreditInvestigationSubmitted(req.app.locals.pool, {
      branchId: row.branch_id,
      ciId: converted.created.row.ci_id,
      customerName: converted.created.evidence?.customer?.name || 'Customer',
      submitterName: user.fullName || user.email || 'Sales agent',
    });

    const consentVersion = converted.created.row.credit_consent_version || creditConsent.version;
    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Sales',
      activity: 'Convert Credit Recommendation',
      action: 'Convert Credit Recommendation',
      description: `Converted recommendation #${recommendationId} to CI #${converted.created.row.ci_id} (credit consent ${consentVersion}).`,
      status: AUDIT_STATUS.CREATED,
      affectedRecord: `credit_investigation:${converted.created.row.ci_id}`,
    });

    return res.status(201).json({
      success: true,
      message: 'Recommendation converted to a formal credit investigation.',
      data: {
        recommendation_id: recommendationId,
        ci_id: converted.created.row.ci_id,
        status: converted.created.row.status,
      },
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    if (err.status === 409) {
      return res.status(409).json({
        success: false,
        message: err.message,
        data: err.existingId ? { ci_id: err.existingId } : undefined,
      });
    }
    if (err.status) {
      return res.status(err.status).json({ success: false, message: err.message });
    }
    console.error('[Sales] POST /credit-recommendations/:id/convert error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to convert recommendation.' });
  } finally {
    client.release();
  }
});

router.get('/audit-logs', salesStaffOnly, async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const userId = req.currentUser.id;
    const limit = Math.min(Number(req.query.limit) || 100, 300);
    const result = await pool.query(
      `SELECT log_id AS audit_id, action, status_details AS detail, ip_address, created_at
       FROM audit_logs
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [userId, limit]
    );
    return res.status(200).json({ success: true, data: result.rows });
  } catch (err) {
    console.error('[Sales] GET /audit-logs error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load audit log.' });
  }
});

router.get('/invoices', salesStaffOrOperatingManager, async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const userId = user.id;
  const { status, page = 1, limit = 50, start_date: startDate, end_date: endDate, branch_id: branchId } = req.query;
  const pageNumber = positiveInteger(page) || 1;
  const pageSize = Math.min(positiveInteger(limit) || 50, 100);
  const conditions = [];
  const params = [];
  let pIdx = 1;

  if (user.roleSlug === 'operating_manager') {
    conditions.push('1=1');
    if (branchId) {
      conditions.push(`si.branch_id = $${pIdx++}`);
      params.push(Number(branchId));
    }
  } else if (user.roleSlug === 'branch_manager') {
    conditions.push(`si.branch_id = $${pIdx++}`);
    params.push(user.branchId);
  } else {
    conditions.push(`si.sales_agent_id = $${pIdx++}`);
    params.push(userId);
  }

  if (typeof status === 'string' && status.trim() && status !== 'All') {
    conditions.push(`si.status = $${pIdx++}`);
    params.push(status.trim());
  }
  if (isValidDate(startDate)) {
    conditions.push(`si.invoices_date >= $${pIdx++}`);
    params.push(startDate);
  }
  if (isValidDate(endDate)) {
    conditions.push(`si.invoices_date <= $${pIdx++}`);
    params.push(endDate);
  }

  const where = `WHERE ${conditions.join(' AND ')}`;
  const offset = (pageNumber - 1) * pageSize;
  const countParams = [...params];

  try {
    const result = await pool.query(
      `SELECT
         si.sales_invoices_id,
         si.invoice_number,
         si.customer_id,
         c.first_name,
         c.middle_name,
         c.last_name,
         COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name), ''), 'Customer') AS customer_name,
         si.sales_agent_id,
         agent.full_name AS sales_agent_name,
         si.branch_id,
         b.name AS branch_name,
         si.total_amount,
         si.status,
         si.invoices_date::text AS invoices_date,
         si.due_date::text AS due_date,
         si.notes,
         si.pay_type,
         si.down_payment,
         si.term_months,
         si.monthly_amount,
         si.first_due_date::text AS first_due_date,
         pm.method_name AS payment_method,
         pay.receipt_number AS payment_receipt_number,
         ARRAY(
           SELECT DISTINCT p.name
           FROM sales_invoice_items sii
           JOIN products p ON p.id = sii.product_id
           WHERE sii.invoices_id = si.sales_invoices_id
           ORDER BY p.name
         ) AS product_names,
         si.created_at,
         si.updated_at
       FROM sales_invoices si
       LEFT JOIN customers c ON c.customer_id = si.customer_id
       LEFT JOIN users agent ON agent.id = si.sales_agent_id
       LEFT JOIN branches b ON b.id = si.branch_id
       LEFT JOIN payment_methods pm ON pm.payment_method_id = si.payment_method_id
       LEFT JOIN LATERAL (
         SELECT cp.receipt_number
         FROM credit_history ch
         JOIN collection_payment cp ON cp.collectionpayment_id = ch.collection_id
         WHERE ch.sales_id = si.sales_invoices_id
           AND cp.status <> 'Cancelled'
         ORDER BY ch.credit_id DESC
         LIMIT 1
       ) pay ON TRUE
       ${where}
       ORDER BY si.invoices_date DESC, si.sales_invoices_id DESC
       LIMIT $${pIdx++} OFFSET $${pIdx++}`,
      [...params, pageSize, offset]
    );

    const countResult = await pool.query(
      `SELECT COUNT(*) FROM sales_invoices si ${where}`,
      countParams
    );
    const total = Number(countResult.rows[0].count);

    return res.status(200).json({
      success: true,
      data: result.rows,
      pagination: {
        total,
        page: pageNumber,
        limit: pageSize,
        totalPages: Math.ceil(total / pageSize),
      },
    });
  } catch (error) {
    console.error('[Sales] GET /invoices error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch invoices',
      error: error.message,
    });
  }
});

router.get('/invoices/:invoiceId/items', salesStaffOrOperatingManager, async (req, res) => {
  const user = { ...req.currentUser, pool: req.app.locals.pool };

  try {
    const invoice = await getInvoice(req.params.invoiceId, user);

    if (!invoice) {
      return res.status(404).json({
        success: false,
        message: 'Invoice not found',
      });
    }

    const items = await getInvoiceItems(invoice.sales_invoices_id, user);

    return res.status(200).json({
      success: true,
      invoice,
      data: items,
      count: items.length,
    });
  } catch (error) {
    console.error('[Sales] GET /invoices/:invoiceId/items error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch invoice items',
    });
  }
});

router.get('/invoices/:invoiceId', salesStaffOrOperatingManager, async (req, res) => {
  const user = { ...req.currentUser, pool: req.app.locals.pool };

  try {
    const invoice = await getInvoice(req.params.invoiceId, user);

    if (!invoice) {
      return res.status(404).json({
        success: false,
        message: 'Invoice not found',
      });
    }

    return res.status(200).json({
      success: true,
      data: invoice,
    });
  } catch (error) {
    console.error('[Sales] GET /invoices/:invoiceId error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch invoice',
    });
  }
});

router.use(salesStaffOnly);

router.get('/branch-payment-settings', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const branchId = req.currentUser.branchId;
    if (branchId == null) {
      return res.status(400).json({ success: false, message: 'No branch assigned.' });
    }
    const result = await pool.query(
      `SELECT id AS branch_id,
              name AS branch_name,
              gcash_account_name,
              gcash_mobile,
              gcash_qr_image
       FROM branches
       WHERE id = $1`,
      [branchId]
    );
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Branch not found.' });
    }
    const row = result.rows[0];
    return res.status(200).json({
      success: true,
      data: {
        ...row,
        configured: Boolean(String(row.gcash_qr_image || '').trim()),
      },
    });
  } catch (error) {
    console.error('[Sales] GET /branch-payment-settings error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to load branch payment settings',
    });
  }
});

router.get('/payment-methods', async (req, res) => {
  const pool = req.app.locals.pool;

  try {
    const result = await pool.query(
      `SELECT payment_method_id, method_name
       FROM payment_methods
       WHERE status = 'Active'
         AND LOWER(method_name) IN ('cash', 'gcash')
       ORDER BY method_name`
    );

    return res.status(200).json({
      success: true,
      data: result.rows,
    });
  } catch (error) {
    console.error('[Sales] GET /payment-methods error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch payment methods',
    });
  }
});

router.post('/invoices', async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const customerId = positiveInteger(req.body.customer_id);
  const invoicesDate = req.body.invoices_date;
  const items = Array.isArray(req.body.items) ? req.body.items : [];

  if (!customerId || !isValidDate(invoicesDate)) {
    return res.status(400).json({
      success: false,
      message: 'Valid customer_id and invoices_date are required.',
    });
  }

  if (!items.length) {
    return res.status(400).json({
      success: false,
      message: 'At least one line item is required.',
    });
  }

  if (user.branchId === null) {
    return res.status(400).json({
      success: false,
      message: 'Sales invoices must be logged by a branch-assigned sales agent.',
    });
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const applied = await applySalesInvoice(client, {
      ...user,
    }, {
      ...req.body,
      ip_address: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });
    const invoiceNumber = applied.invoiceNumber;
    const stockAlerts = applied.stockAlerts;
    await client.query('COMMIT');
    await publishStockAlerts(pool, stockAlerts);
    await notifyOverdueAccounts(pool);
    await notifyInvoicePendingReview(pool, {
      branchId: user.branchId,
      invoiceId: applied.invoiceId,
      invoiceNumber,
      customerId,
      agentId: user.id,
    });

    await writeAuditFromReq(pool, req, {
      module: 'Sales',
      activity: 'Create Sales Invoice',
      action: 'Create Sales Invoice',
      description: `Logged sales invoice ${invoiceNumber}.`,
      status: AUDIT_STATUS.CREATED,
      affectedRecord: `invoice:${applied.invoiceId}`,
    });

    const settlement = applied.spotCashSettlement;
    let message = 'Sale logged successfully.';
    if (settlement === 'gcash_recorded') {
      message = 'Sale logged. GCash Spot Cash payment recorded; invoice awaits Branch Head review.';
    } else if (settlement === 'awaiting_pickup') {
      message = 'Sale logged. Spot Cash Cash awaits same-day collector pickup.';
    }

    try {
      const invoice = await getInvoice(invoiceNumber, { ...user, pool });
      return res.status(201).json({
        success: true,
        data: {
          ...invoice,
          spot_cash_payment: applied.spotCashPayment || null,
          receipts_id: applied.receiptsId || null,
        },
        message,
      });
    } catch (lookupError) {
      console.error('[Sales] invoice lookup after commit:', lookupError.message);
      return res.status(201).json({
        success: true,
        data: {
          invoice_number: invoiceNumber,
          sales_invoices_id: applied.invoiceId,
          spot_cash_settlement: settlement || null,
          spot_cash_payment: applied.spotCashPayment || null,
          receipts_id: applied.receiptsId || null,
        },
        message,
      });
    }
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* transaction already finished */ }
    if (error.status || error.conflict) {
      return res.status(error.status || 409).json({
        success: false,
        message: error.message,
        conflict: Boolean(error.conflict),
      });
    }
    console.error('[Sales] POST /invoices error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to log sale',
    });
  } finally {
    client.release();
  }
});

router.get('/visits', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;
  const { status, scheduled_date: scheduledDate, start_date: startDate, end_date: endDate } = req.query;
  const conditions = ['fv.user_id = $1'];
  const params = [userId];
  let pIdx = 2;

  if (typeof status === 'string' && status.trim() && status !== 'All') {
    conditions.push(`fv.status = $${pIdx++}`);
    params.push(status.trim());
  }
  if (isValidDate(scheduledDate)) {
    conditions.push(`fv.scheduled_date = $${pIdx++}`);
    params.push(scheduledDate);
  }
  if (isValidDate(startDate)) {
    conditions.push(`fv.scheduled_date >= $${pIdx++}`);
    params.push(startDate);
  }
  if (isValidDate(endDate)) {
    conditions.push(`fv.scheduled_date <= $${pIdx++}`);
    params.push(endDate);
  }

  try {
    const result = await pool.query(
      `SELECT
         fv.visit_id,
         fv.customer_id,
         c.first_name,
         c.middle_name,
         c.last_name,
         COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name), ''), 'Customer') AS customer_name,
         c.address,
         c.latitude,
         c.longitude,
         c.contact_phone,
         c.contact_person_fname,
         c.contact_person_mname,
         c.contact_person_lname,
         c.contact_person_phone,
         c.status AS customer_status,
         c.source_assignment_id,
         c.assigned_sales_agent_id,
         CASE
           WHEN ${OPEN_VISIT_REFERRAL_SQL('c', 'pr.sales_agent_id = fv.user_id')}
           OR EXISTS (SELECT 1 FROM purchase_requests linked WHERE linked.visit_id = fv.visit_id AND linked.request_type = 'referral')
           THEN 'Customer referral'
           WHEN c.source_assignment_id IS NOT NULL THEN 'Area canvass'
           WHEN c.assigned_sales_agent_id = fv.user_id THEN 'Assigned book'
           ELSE 'Scheduled visit'
         END AS referral_source,
         fv.user_id,
         u.first_name AS agent_first_name,
         u.last_name AS agent_last_name,
         COALESCE(NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), 'Sales Agent') AS agent_name,
         fv.visit_type,
         fv.scheduled_date::text AS scheduled_date,
         fv.status,
         fv.visit_outcome,
         fv.visit_remarks,
         fv.visited_at,
         fv.created_at,
         fv.updated_at
       FROM field_visits fv
       JOIN customers c ON c.customer_id = fv.customer_id
       JOIN users u ON u.id = fv.user_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY fv.scheduled_date ASC, fv.visit_id ASC`,
      params
    );

    return res.status(200).json({
      success: true,
      data: result.rows,
      count: result.rows.length,
    });
  } catch (error) {
    console.error('[Sales] GET /visits error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch field visits',
      error: error.message,
    });
  }
});

router.get('/visits/:id', async (req, res) => {
  const visitId = positiveInteger(req.params.id);
  const userId = req.currentUser.id;

  try {
    const visit = await getVisit(req.app.locals.pool, visitId, userId);

    if (!visit) {
      return res.status(404).json({
        success: false,
        message: 'Field visit not found',
      });
    }

    return res.status(200).json({
      success: true,
      data: visit,
    });
  } catch (error) {
    console.error('[Sales] GET /visits/:id error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch field visit',
    });
  }
});

router.post('/visits', async (req, res) => {
  const pool = req.app.locals.pool;
  const customerId = positiveInteger(req.body.customer_id);
  const visitType = typeof req.body.visit_type === 'string' ? req.body.visit_type.trim() : '';
  const scheduledDate = req.body.scheduled_date;
  const status = normalizeFieldVisitStatus(
    req.body.status === undefined ? 'Pending Visit' : req.body.status
  );

  if (!customerId || !VISIT_TYPES.has(visitType) || !isValidDate(scheduledDate)) {
    return res.status(400).json({
      success: false,
      message: 'Valid customer_id, visit_type (Collection or Sales), and scheduled_date are required.',
    });
  }

  if (!status) {
    return res.status(400).json({
      success: false,
      message: `status must be one of: ${[...VISIT_STATUSES].join(', ')}.`,
    });
  }

  try {
    const customerResult = await pool.query(
      `SELECT customer_id, branch_id
       FROM customers
       WHERE customer_id = $1`,
      [customerId]
    );

    if (customerResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Customer not found',
      });
    }

    if (req.currentUser.branchId !== null
      && customerResult.rows[0].branch_id !== req.currentUser.branchId) {
      return res.status(403).json({
        success: false,
        message: 'Access denied: customer is not in your assigned branch.',
      });
    }

    const result = await pool.query(
      `INSERT INTO field_visits
         (customer_id, user_id, visit_type, scheduled_date, status)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING visit_id`,
      [customerId, req.currentUser.id, visitType, scheduledDate, status]
    );

    if (status === 'Completed' && visitType === 'Sales' && req.currentUser.roleSlug === 'sales_staff') {
      await assignSalesAgentToCustomer(pool, customerId, req.currentUser.id);
    }
    if (visitType === 'Sales') await attachOpenReferralsToVisit(pool, result.rows[0].visit_id);

    if (ACTIVE_FIELD_VISIT_STATUSES.includes(status)) {
      const nameRow = await pool.query(
        `SELECT COALESCE(NULLIF(TRIM(CONCAT_WS(' ', first_name, last_name)), ''), 'Customer') AS customer_name
         FROM customers WHERE customer_id = $1`,
        [customerId]
      );
      await notifyScheduleAssigned(pool, {
        userId: req.currentUser.id,
        scheduledDate,
        visitType,
        customerNames: [nameRow.rows[0]?.customer_name || 'Customer'],
      });
    }

    const visit = await getVisit.call({ pool }, result.rows[0].visit_id, req.currentUser.id);

    await writeAuditFromReq(pool, req, {
      module: 'Sales',
      activity: 'Create Field Visit',
      action: 'Create Field Visit',
      description: `Created ${visitType} visit for customer #${customerId} on ${scheduledDate}.`,
      status: AUDIT_STATUS.CREATED,
      affectedRecord: `visit:${result.rows[0].visit_id}`,
    });

    return res.status(201).json({
      success: true,
      data: visit,
      message: 'Field visit created successfully',
    });
  } catch (error) {
    console.error('[Sales] POST /visits error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to create field visit',
    });
  }
});

router.put('/visits/:id', async (req, res) => {
  const pool = req.app.locals.pool;
  const visitId = positiveInteger(req.params.id);
  const {
    status,
    scheduled_date: scheduledDate,
    visit_type: visitType,
    visit_remarks: visitRemarks,
    visit_outcome: visitOutcome,
  } = req.body;
  const updates = [];
  const params = [];
  let paramIndex = 1;

  const addUpdate = (column, value) => {
    updates.push(`${column} = $${paramIndex}`);
    params.push(value);
    paramIndex += 1;
  };

  if (!visitId) {
    return res.status(400).json({
      success: false,
      message: 'A valid visit id is required.',
    });
  }

  let nextStatus = null;
  if (status !== undefined) {
    nextStatus = normalizeFieldVisitStatus(status);
    if (!nextStatus) {
      return res.status(400).json({
        success: false,
        message: `status must be one of: ${[...VISIT_STATUSES].join(', ')}.`,
      });
    }
    addUpdate('status', nextStatus);
  }

  if (scheduledDate !== undefined) {
    if (!isValidDate(scheduledDate)) {
      return res.status(400).json({
        success: false,
        message: 'scheduled_date must be a valid date in YYYY-MM-DD format.',
      });
    }
    addUpdate('scheduled_date', scheduledDate);
  }

  if (visitType !== undefined) {
    const normalizedVisitType = String(visitType).trim();
    if (!VISIT_TYPES.has(normalizedVisitType)) {
      return res.status(400).json({
        success: false,
        message: 'visit_type must be Collection or Sales.',
      });
    }
    addUpdate('visit_type', normalizedVisitType);
  }

  if (visitRemarks !== undefined) {
    const remarks = visitRemarks == null ? null : String(visitRemarks).trim();
    addUpdate('visit_remarks', remarks || null);
  }

  if (visitOutcome !== undefined) {
    const outcome = visitOutcome == null ? null : String(visitOutcome).trim();
    addUpdate('visit_outcome', outcome || null);
  }

  if (updates.length === 0) {
    return res.status(400).json({
      success: false,
      message: 'No supported fields were provided.',
    });
  }

  updates.push('updated_at = NOW()');
  params.push(visitId, req.currentUser.id);

  try {
    const priorVisit = await pool.query(
      `SELECT customer_id, visit_type, status, visit_remarks
       FROM field_visits
       WHERE visit_id = $1 AND user_id = $2`,
      [visitId, req.currentUser.id]
    );
    if (!priorVisit.rows.length) {
      return res.status(404).json({
        success: false,
        message: 'Field visit not found',
      });
    }
    const prior = priorVisit.rows[0];

    // Terminal statuses require a recorded result (remarks or outcome) so visits
    // are not marked done without confirmation from the agent.
    const effectiveStatus = nextStatus || prior.status;
    if (
      CLOSED_FIELD_VISIT_STATUS_SET.has(effectiveStatus)
      && nextStatus
      && nextStatus !== prior.status
    ) {
      const remarksText = visitRemarks !== undefined
        ? String(visitRemarks || '').trim()
        : String(prior.visit_remarks || '').trim();
      const outcomeText = visitOutcome !== undefined
        ? String(visitOutcome || '').trim()
        : '';
      if (!remarksText && !outcomeText) {
        return res.status(400).json({
          success: false,
          message: 'Record visit remarks or an outcome before marking this visit closed.',
        });
      }
      if (!updates.some((clause) => clause.startsWith('visited_at'))) {
        updates.push('visited_at = COALESCE(visited_at, NOW())');
      }
    }

    await pool.query(
      `UPDATE field_visits
       SET ${updates.join(', ')}
       WHERE visit_id = $${paramIndex}
         AND user_id = $${paramIndex + 1}`,
      params
    );

    const visit = await getVisit(pool, visitId, req.currentUser.id);

    if (!visit) {
      return res.status(404).json({
        success: false,
        message: 'Field visit not found',
      });
    }

    const savedStatus = nextStatus || visit.status;
    const effectiveType = visitType !== undefined ? String(visitType).trim() : (visit.visit_type || prior.visit_type);
    if (savedStatus === 'Completed' && effectiveType === 'Sales' && req.currentUser.roleSlug === 'sales_staff') {
      await assignSalesAgentToCustomer(pool, visit.customer_id, req.currentUser.id);
    }
    if (effectiveType === 'Sales' && (nextStatus || visitOutcome !== undefined)) {
      await syncReferralFromVisit(pool, visitId);
    }

    await writeAuditFromReq(pool, req, {
      module: 'Sales',
      activity: 'Edit Field Visit',
      action: 'Edit Field Visit',
      description: `Updated field visit #${visitId} (status: ${savedStatus}).`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `visit:${visitId}`,
    });

    return res.status(200).json({
      success: true,
      data: visit,
      message: 'Field visit updated successfully',
    });
  } catch (error) {
    console.error('[Sales] PUT /visits/:id error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update field visit',
    });
  }
});

router.post('/visits/route-preview', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const userId = req.currentUser.id;
    const scheduledDate = isValidDate(req.body?.scheduled_date)
      ? req.body.scheduled_date
      : manilaDateString();
    const rawStatus = typeof req.body?.status === 'string' ? req.body.status.trim() : '';
    const statusFilter = resolveSalesRouteStatusFilter(rawStatus);
    const visitTypeFilter = typeof req.body?.visit_type === 'string' && VISIT_TYPES.has(req.body.visit_type.trim())
      ? req.body.visit_type.trim()
      : 'Sales';

    const conditions = ['fv.user_id = $1', 'fv.scheduled_date = $2', 'fv.visit_type = $3'];
    const params = [userId, scheduledDate, visitTypeFilter];
    if (statusFilter.kind === 'exact') {
      conditions.push(`fv.status = $${params.length + 1}`);
      params.push(statusFilter.status);
    } else if (statusFilter.kind === 'active') {
      conditions.push(`fv.status = ANY($${params.length + 1}::text[])`);
      params.push(statusFilter.statuses);
    }

    const visits = await pool.query(
      `SELECT
         fv.visit_id,
         fv.customer_id,
         fv.status,
         fv.visit_type,
         COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name), ''), 'Customer') AS customer_name,
         c.latitude::float AS latitude,
         c.longitude::float AS longitude,
         c.address,
         c.contact_phone
       FROM field_visits fv
       JOIN customers c ON c.customer_id = fv.customer_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY fv.visit_id ASC`,
      params
    );

    const seenCustomers = new Set();
    const stops = [];
    let skippedMissingCoords = 0;
    let skippedDuplicates = 0;
    for (const row of visits.rows) {
      const customerKey = Number(row.customer_id);
      if (seenCustomers.has(customerKey)) {
        skippedDuplicates += 1;
        continue;
      }
      const lat = Number(row.latitude);
      const lng = Number(row.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
        skippedMissingCoords += 1;
        continue;
      }
      seenCustomers.add(customerKey);
      stops.push({
        id: `visit-${row.visit_id}`,
        visit_id: row.visit_id,
        customer_id: row.customer_id,
        lat,
        lng,
        label: row.customer_name,
        status: row.status,
        visit_type: row.visit_type,
        address: row.address || null,
        contact_phone: row.contact_phone || null,
      });
    }

    const bodyLat = Number(req.body?.start_lat ?? req.body?.latitude);
    const bodyLng = Number(req.body?.start_lng ?? req.body?.longitude);
    const hasLiveStart = Number.isFinite(bodyLat) && Number.isFinite(bodyLng)
      && !(bodyLat === 0 && bodyLng === 0)
      && Math.abs(bodyLat) <= 90
      && Math.abs(bodyLng) <= 180;

    let start = null;
    let startSource = null;
    if (hasLiveStart) {
      start = { lat: bodyLat, lng: bodyLng };
      startSource = 'device';
    } else if (req.currentUser.branchId) {
      const branch = await pool.query(
        `SELECT name, latitude::float AS lat, longitude::float AS lng
         FROM branches WHERE id = $1`,
        [req.currentUser.branchId]
      );
      const branchLat = Number(branch.rows[0]?.lat);
      const branchLng = Number(branch.rows[0]?.lng);
      if (Number.isFinite(branchLat) && Number.isFinite(branchLng) && !(branchLat === 0 && branchLng === 0)) {
        start = { lat: branchLat, lng: branchLng };
        startSource = 'branch';
      }
    }

    if (!start) {
      return res.status(400).json({
        success: false,
        message: 'Could not determine a starting point. Allow location access or set a map pin on the branch.',
      });
    }

    if (!stops.length) {
      return res.status(200).json({
        success: true,
        data: {
          mode: 'visit_tour',
          scheduled_date: scheduledDate,
          start: { ...start, label: startSource === 'device' ? 'Your current location' : 'Branch location', source: startSource },
          provider: 'none',
          note: 'No visit stops with coordinates are available for this day.',
          distance_km: 0,
          duration_min: 0,
          stops: [{
            id: 'origin',
            sequence: 0,
            kind: 'origin',
            label: startSource === 'device' ? 'Your current location' : 'Branch location',
            lat: start.lat,
            lng: start.lng,
            source: startSource,
          }],
          polyline: [],
          skipped_missing_coords: skippedMissingCoords,
          skipped_duplicates: skippedDuplicates,
        },
      });
    }

    const optimized = await optimizeFieldStops(start, stops);
    const stopById = new Map(stops.map((s) => [String(s.id), s]));
    const orderedStops = (optimized.ordered || []).map((row, index) => {
      const original = stopById.get(String(row.id)) || {};
      return {
        id: row.id,
        sequence: index + 1,
        kind: 'customer',
        label: row.label || original.label,
        lat: row.lat,
        lng: row.lng,
        visit_id: original.visit_id || null,
        customer_id: original.customer_id || null,
        status: original.status || null,
        visit_type: original.visit_type || null,
        address: original.address || null,
        contact_phone: original.contact_phone || null,
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        mode: 'visit_tour',
        scheduled_date: scheduledDate,
        start: {
          ...start,
          label: startSource === 'device' ? 'Your current location' : 'Branch location',
          source: startSource,
        },
        provider: optimized.provider,
        note: [
          startSource === 'device'
            ? 'Optimized visit sequence from your current location.'
            : 'Optimized visit sequence from your branch (device location unavailable).',
          String(optimized.provider || '').startsWith('osrm')
            ? 'Road network via OSRM (no live traffic).'
            : 'Stop order optimized; road geometry unavailable (no straight-line path drawn).',
        ].join(' '),
        distance_km: optimized.distanceKm,
        duration_min: optimized.durationMin,
        stops: [
          {
            id: 'origin',
            sequence: 0,
            kind: 'origin',
            label: startSource === 'device' ? 'Your current location' : 'Branch location',
            lat: start.lat,
            lng: start.lng,
            source: startSource,
          },
          ...orderedStops,
        ],
        polyline: optimized.polyline,
        skipped_missing_coords: skippedMissingCoords,
        skipped_duplicates: skippedDuplicates,
      },
    });
  } catch (error) {
    console.error('[Sales] POST /visits/route-preview error:', error);
    return res.status(500).json({ success: false, message: 'Failed to build visit route preview.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// Collection Payments — scoped to the logged-in collector
// GET /api/sales/payments
// ──────────────────────────────────────────────────────────────────────────────
router.get('/payments', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;

  try {
    const result = await pool.query(
      `SELECT
         cp.collectionpayment_id,
         cp.customer_id,
         COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name), ''), 'Customer') AS customer_name,
         cp.collector_id,
         COALESCE(NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), 'Collector') AS collector_name,
         cp.branch_id,
         b.name AS branch_name,
         cp.payment_method_id,
         COALESCE(pm.method_name, '—') AS payment_method,
         cp.receipt_number,
         cp.amount,
         cp.payment_date,
         cp.payment_time,
         cp.status,
         cp.notes,
         cp.created_at,
         cp.updated_at
       FROM collection_payment cp
       JOIN customers c ON c.customer_id = cp.customer_id
       JOIN users u ON u.id = cp.collector_id
       JOIN branches b ON b.id = cp.branch_id
       LEFT JOIN payment_methods pm ON pm.payment_method_id = cp.payment_method_id
       WHERE cp.collector_id = $1
       ORDER BY cp.payment_date DESC, cp.payment_time DESC, cp.collectionpayment_id DESC`,
      [userId]
    );

    return res.status(200).json({
      success: true,
      data: result.rows,
      count: result.rows.length,
    });
  } catch (error) {
    console.error('[Sales] GET /payments error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch collection payments',
    });
  }
});

router.get('/purchase-requests', async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;

  try {
    const { whereSql, params } = purchaseRequestListFilter(user);

    const result = await pool.query(
      `SELECT pr.request_id, pr.status, pr.notes, pr.agent_reply, pr.created_at, pr.updated_at,
              pr.sales_invoices_id, pr.sales_agent_id, pr.request_type,
              pr.referred_full_name, pr.referred_phone, pr.referred_address, pr.referred_customer_id,
              ${REFERRAL_VISIT_SELECT},
              c.customer_id, c.customer_code, c.contact_phone, c.address,
              c.latitude::float AS latitude, c.longitude::float AS longitude,
              c.first_name || ' ' || c.last_name AS customer_name,
              referred.customer_code AS referred_customer_code,
              referred.latitude::float AS referred_latitude,
              referred.longitude::float AS referred_longitude
       FROM purchase_requests pr
       JOIN customers c ON c.customer_id = pr.customer_id
       LEFT JOIN customers referred ON referred.customer_id = pr.referred_customer_id
       ${REFERRAL_VISIT_JOIN}
       WHERE ${whereSql}
       ORDER BY pr.created_at DESC
       LIMIT 100`,
      params
    );

    const ids = result.rows.map((r) => r.request_id);
    let itemsByRequest = {};
    if (ids.length) {
      const items = await pool.query(
        `SELECT pri.request_id, pri.item_id, pri.product_id, pri.quantity, pri.notes,
                p.name AS product_name, p.sku, p.unit_price, p.image_url
         FROM purchase_request_items pri
         JOIN products p ON p.id = pri.product_id
         WHERE pri.request_id = ANY($1::int[])`,
        [ids]
      );
      itemsByRequest = items.rows.reduce((acc, row) => {
        if (!acc[row.request_id]) acc[row.request_id] = [];
        acc[row.request_id].push({
          ...row,
          unit_price: Number(row.unit_price) || 0,
          quantity: Number(row.quantity),
        });
        return acc;
      }, {});
    }

    return res.status(200).json({
      success: true,
      data: result.rows.map((row) => {
        const items = itemsByRequest[row.request_id] || [];
        const estimated_total = items.reduce((sum, item) => sum + item.unit_price * item.quantity, 0);
        const mapped = mapPurchaseRequestRow({ ...row, items });
        return {
          ...mapped,
          estimated_total,
          referral_source: mapped.request_type === 'referral' ? 'Customer referral' : null,
        };
      }),
    });
  } catch (err) {
    console.error('[Sales] GET /purchase-requests error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch purchase requests.' });
  }
});

router.get('/purchase-requests/:id', async (req, res) => {
  const pool = req.app.locals.pool;
  const requestId = Number(req.params.id);
  try {
    const data = await getPurchaseRequestDetail(pool, req.currentUser, requestId);
    if (!data) {
      return res.status(404).json({ success: false, message: 'Purchase request not found.' });
    }
    return res.status(200).json({ success: true, data });
  } catch (err) {
    console.error('[Sales] GET /purchase-requests/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch purchase request.' });
  }
});

router.post('/purchase-requests/:id/visit', async (req, res) => {
  const pool = req.app.locals.pool;
  const requestId = Number(req.params.id);
  const scheduledDate = req.body?.scheduled_date;
  if (!Number.isInteger(requestId) || requestId <= 0 || !isValidDate(scheduledDate)) {
    return res.status(400).json({
      success: false,
      message: 'A valid request and scheduled_date are required.',
    });
  }

  try {
    const existing = await pool.query(
      `SELECT pr.request_id, pr.status, pr.sales_agent_id, pr.customer_id, pr.branch_id,
              pr.request_type, pr.notes, pr.referred_full_name, pr.referred_phone,
              pr.referred_address, pr.referred_customer_id, c.assigned_sales_agent_id
       FROM purchase_requests pr
       JOIN customers c ON c.customer_id = pr.customer_id
       WHERE pr.request_id = $1`,
      [requestId]
    );
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: 'Referral not found.' });
    }
    const row = existing.rows[0];
    if (!userCanManagePurchaseRequest(req.currentUser, row)) {
      return res.status(403).json({ success: false, message: 'You are not assigned to this request.' });
    }
    if (['Rejected', 'Cancelled'].includes(row.status)) {
      return res.status(400).json({
        success: false,
        message: 'This request is closed and cannot be scheduled.',
      });
    }

    const isReferral = inferRequestType(row) === 'referral';
    if (isReferral && row.status === 'Confirmed') {
      return res.status(400).json({ success: false, message: 'This referral has already been visited.' });
    }
    const visitTarget = await ensureReferralVisitCustomer(pool, row);
    const customerResult = await pool.query(
      `SELECT customer_id, branch_id,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', first_name, last_name)), ''), 'Customer') AS customer_name
       FROM customers
       WHERE customer_id = $1`,
      [visitTarget.customerId]
    );
    if (!customerResult.rows.length) {
      return res.status(404).json({ success: false, message: 'Visit customer not found.' });
    }
    if (req.currentUser.branchId !== null
      && customerResult.rows[0].branch_id !== req.currentUser.branchId) {
      return res.status(403).json({
        success: false,
        message: 'Access denied: customer is not in your assigned branch.',
      });
    }

    const existingVisit = await pool.query(
      `SELECT visit_id
       FROM field_visits
       WHERE customer_id = $1
         AND user_id = $2
         AND visit_type = 'Sales'
         AND scheduled_date = $3
         AND status = ANY($4::text[])
       ORDER BY visit_id DESC
       LIMIT 1`,
      [visitTarget.customerId, req.currentUser.id, scheduledDate, [...ACTIVE_FIELD_VISIT_STATUSES]]
    );
    if (existingVisit.rows.length) {
      if (isReferral) await linkReferralVisit(pool, requestId, existingVisit.rows[0].visit_id);
      return res.status(200).json({
        success: true,
        message: `Visit already scheduled for ${customerResult.rows[0].customer_name} on ${scheduledDate}.`,
        data: {
          visit_id: existingVisit.rows[0].visit_id,
          customer_id: visitTarget.customerId,
          created_customer: false,
          existing: true,
        },
      });
    }

    const result = await pool.query(
      `INSERT INTO field_visits
         (customer_id, user_id, visit_type, scheduled_date, status)
       VALUES ($1, $2, 'Sales', $3, 'Pending Visit')
       RETURNING visit_id`,
      [visitTarget.customerId, req.currentUser.id, scheduledDate]
    );
    if (isReferral) await linkReferralVisit(pool, requestId, result.rows[0].visit_id);

    await notifyScheduleAssigned(pool, {
      userId: req.currentUser.id,
      scheduledDate,
      visitType: 'Sales',
      customerNames: [customerResult.rows[0].customer_name],
    });

    await writeAuditFromReq(pool, req, {
      module: 'Sales',
      activity: 'Create Field Visit',
      action: 'Create Field Visit',
      description: `Scheduled a sales visit for ${customerResult.rows[0].customer_name} from request #${requestId}.`,
      status: AUDIT_STATUS.CREATED,
      affectedRecord: `visit:${result.rows[0].visit_id}`,
    });

    return res.status(201).json({
      success: true,
      message: `Visit scheduled for ${customerResult.rows[0].customer_name} on ${scheduledDate}.`,
      data: {
        visit_id: result.rows[0].visit_id,
        customer_id: visitTarget.customerId,
        created_customer: visitTarget.created,
      },
    });
  } catch (err) {
    const status = err.status || 500;
    console.error('[Sales] POST /purchase-requests/:id/visit error:', err.message);
    return res.status(status).json({
      success: false,
      message: status === 400 ? err.message : 'Failed to schedule visit.',
    });
  }
});

router.post('/purchase-requests/:id/prospect', async (req, res) => {
  const pool = req.app.locals.pool;
  const requestId = Number(req.params.id);
  const customerId = Number(req.body?.customer_id);
  if (!Number.isInteger(requestId) || requestId <= 0 || !Number.isInteger(customerId) || customerId <= 0) {
    return res.status(400).json({ success: false, message: 'A valid referral and customer are required.' });
  }
  try {
    const customer = await pool.query(
      `SELECT customer_id FROM customers WHERE customer_id = $1 AND branch_id = $2`,
      [customerId, req.currentUser.branchId]
    );
    const linked = customer.rows.length && await linkReferralCustomer(pool, {
      requestId,
      customerId,
      agentUserId: req.currentUser.id,
      branchId: req.currentUser.branchId,
    });
    if (!linked) {
      return res.status(400).json({ success: false, message: 'This customer cannot be linked to the referral.' });
    }
    return res.status(200).json({ success: true, message: 'Prospect linked to the referral.' });
  } catch (err) {
    console.error('[Sales] POST /purchase-requests/:id/prospect error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to link prospect.' });
  }
});

router.put('/purchase-requests/:id/items', async (req, res) => {
  const pool = req.app.locals.pool;
  const requestId = Number(req.params.id);
  const items = Array.isArray(req.body?.items) ? req.body.items : null;
  if (!items?.length) {
    return res.status(400).json({ success: false, message: 'Keep at least one product line.' });
  }
  const normalized = items.map((item) => ({
    product_id: Number(item.product_id),
    quantity: Number(item.quantity),
  }));
  if (normalized.some((item) => !Number.isInteger(item.product_id) || item.product_id <= 0
    || !Number.isInteger(item.quantity) || item.quantity <= 0)) {
    return res.status(400).json({ success: false, message: 'Each line needs an active product and a whole quantity.' });
  }
  if (new Set(normalized.map((item) => item.product_id)).size !== normalized.length) {
    return res.status(400).json({ success: false, message: 'Each product can appear once. Change the quantity instead.' });
  }

  const client = await pool.connect();
  try {
    const existing = await client.query(
      `SELECT pr.request_id, pr.status, pr.sales_agent_id, pr.customer_id, pr.request_type, c.assigned_sales_agent_id
       FROM purchase_requests pr
       JOIN customers c ON c.customer_id = pr.customer_id
       WHERE pr.request_id = $1`,
      [requestId]
    );
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: 'Purchase request not found.' });
    }
    const row = existing.rows[0];
    if (!userCanManagePurchaseRequest(req.currentUser, row)) {
      return res.status(403).json({ success: false, message: 'You are not assigned to this request.' });
    }
    if (row.request_type === 'referral') {
      return res.status(400).json({ success: false, message: 'Referrals do not have product lines.' });
    }
    if (!['Pending', 'In Review', 'Confirmed'].includes(row.status)) {
      return res.status(400).json({ success: false, message: 'Quantities can be adjusted before the request is invoiced, rejected, or cancelled.' });
    }
    const current = await client.query(
      `SELECT product_id FROM purchase_request_items WHERE request_id = $1 ORDER BY product_id`,
      [requestId]
    );
    const currentIds = current.rows.map((item) => Number(item.product_id));
    const nextIds = normalized.map((item) => item.product_id).sort((a, b) => a - b);
    if (currentIds.length !== nextIds.length || currentIds.some((id, index) => id !== nextIds[index])) {
      return res.status(400).json({
        success: false,
        message: 'The customer chose these products. Adjust a quantity, or reject the request.',
      });
    }

    await client.query('BEGIN');
    for (const item of normalized) {
      await client.query(
        `UPDATE purchase_request_items SET quantity = $1 WHERE request_id = $2 AND product_id = $3`,
        [item.quantity, requestId, item.product_id]
      );
    }
    await client.query(
      `UPDATE purchase_requests SET updated_at = CURRENT_TIMESTAMP WHERE request_id = $1`,
      [requestId]
    );
    await client.query('COMMIT');

    const data = await getPurchaseRequestDetail(pool, req.currentUser, requestId);
    return res.status(200).json({
      success: true,
      message: 'Quantities updated. The customer’s products are unchanged.',
      data,
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* transaction already finished */ }
    console.error('[Sales] PUT /purchase-requests/:id/items error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update request lines.' });
  } finally {
    client.release();
  }
});

router.patch('/purchase-requests/:id', async (req, res) => {
  const pool = req.app.locals.pool;
  const requestId = Number(req.params.id);
  const { status, reply, reopen } = req.body || {};
  const allowed = new Set(['In Review', 'Confirmed', 'Rejected', 'Cancelled']);
  if (!allowed.has(status)) {
    return res.status(400).json({ success: false, message: 'Invalid status.' });
  }
  const replyText = typeof reply === 'string' ? reply.trim() : '';
  if ((status === 'Rejected' || status === 'Cancelled') && !replyText) {
    return res.status(400).json({ success: false, message: 'A reason is required. The customer will see it.' });
  }
  if (replyText.length > 1000) {
    return res.status(400).json({ success: false, message: 'Keep the reply under 1000 characters.' });
  }

  try {
    const existing = await pool.query(
      `SELECT pr.request_id, pr.status, pr.agent_reply, pr.sales_agent_id, pr.customer_id,
              pr.branch_id, pr.request_type, pr.notes, pr.referred_full_name, pr.referred_phone,
              pr.referred_address, pr.referred_customer_id, c.assigned_sales_agent_id
       FROM purchase_requests pr
       JOIN customers c ON c.customer_id = pr.customer_id
       WHERE pr.request_id = $1`,
      [requestId]
    );
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: 'Purchase request not found.' });
    }
    const row = existing.rows[0];
    if (!userCanManagePurchaseRequest(req.currentUser, row)) {
      return res.status(403).json({ success: false, message: 'You are not assigned to this request.' });
    }
    const moveError = purchaseRequestStatusMove(row.status, status);
    if (moveError) {
      return res.status(400).json({ success: false, message: moveError });
    }
    if (status === 'Confirmed' && inferRequestType(row) === 'purchase') {
      const block = await confirmBlockReason(pool, requestId, row.branch_id);
      if (block) return res.status(400).json({ success: false, message: block });
    }
    if (status === 'Confirmed' && inferRequestType(row) === 'referral') {
      return res.status(400).json({
        success: false,
        message: 'Referral status updates from the recorded field visit outcome.',
      });
    }

    const nextReply = replyText || (status === 'In Review' ? row.agent_reply : null);
    const updated = await pool.query(
      `UPDATE purchase_requests
       SET status = $1,
           agent_reply = $2,
           reviewed_by = $3,
           reviewed_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE request_id = $4
       RETURNING request_id, status, agent_reply, reviewed_at`,
      [status, nextReply, req.currentUser.id, requestId]
    );

    await notifyPurchaseRequestCustomer(pool, {
      customerId: row.customer_id,
      requestId,
      status,
      reply: nextReply,
      reopened: Boolean(reopen) && status === 'In Review',
      requestType: inferRequestType(row),
    });

    await writeAuditFromReq(pool, req, {
      module: 'Sales',
      activity: 'Update Purchase Request',
      action: 'Update Purchase Request',
      description: `Updated purchase request #${requestId} to status ${status}.`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `purchase_request:${requestId}`,
    });

    const requestLabel = inferRequestType(row) === 'referral' ? 'Referral' : 'Purchase request';
    return res.status(200).json({
      success: true,
      message: status === 'Rejected' || status === 'Cancelled'
        ? `${requestLabel} ${status.toLowerCase()}. The customer was notified.`
        : `${requestLabel} marked as ${status}. The customer was notified.`,
      data: {
        ...updated.rows[0],
        customer_id: row.customer_id,
      },
    });
  } catch (err) {
    console.error('[Sales] PATCH /purchase-requests/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update purchase request.' });
  }
});

const SALES_FAR_SELECT = `
         far.report_id,
         far.visit_id,
  far.assignment_id,
  far.customer_id,
         far.activity_type,
         far.remarks,
         far.sync_status,
         far.photo,
         far.created_at,
  far.updated_at,
  far.updated_by,
  far.review_status,
  far.reviewed_at,
  far.reviewed_by,
  far.review_notes,
  far.photo_exception_reason,
  far.is_superseded,
  far.superseded_by,
  far.edit_reopened_until,
  far.followup_edit_used,
  far.revision_history_json,
  saa.area_name,
  saa.work_date::text AS work_date,
  saa.end_date::text AS end_date,
  saa.status AS assignment_status,
  saa.territory_id,
         fv.scheduled_date,
         fv.visit_type,
         fv.status AS visit_status,
  COALESCE(
    NULLIF(CONCAT_WS(' ', linked.first_name, linked.last_name), ''),
    NULLIF(CONCAT_WS(' ', visit_c.first_name, visit_c.last_name), ''),
    NULL
  ) AS customer_name
`;

const SALES_FAR_FROM = `
       FROM field_activity_reports far
  LEFT JOIN sales_area_assignments saa ON saa.assignment_id = far.assignment_id
  LEFT JOIN field_visits fv ON fv.visit_id = far.visit_id
  LEFT JOIN customers visit_c ON visit_c.customer_id = fv.customer_id
  LEFT JOIN customers linked ON linked.customer_id = far.customer_id
`;

function decorateSalesFarRow(row) {
  if (!row) return row;
  return {
    ...row,
    overall_outcome: row.activity_type,
    followup_edit_used: Boolean(row.followup_edit_used),
    editable: isFarEditableNow({
      workDate: row.work_date,
      endDate: row.end_date,
      editReopenedUntil: row.edit_reopened_until,
      reviewStatus: row.review_status,
      followupEditUsed: Boolean(row.followup_edit_used),
    }),
    revision_history: Array.isArray(row.revision_history_json)
      ? row.revision_history_json
      : (typeof row.revision_history_json === 'string'
        ? (() => { try { return JSON.parse(row.revision_history_json); } catch { return []; } })()
        : []),
  };
}

async function buildFarActivitySummary(pool, {
  userId,
  assignmentId,
  workDate,
  endDate,
}) {
  const safeAssignmentId = positiveInteger(assignmentId);
  if (!safeAssignmentId || !userId || !workDate) return null;

  const rangeEnd = endDate || workDate;
  const assignmentResult = await pool.query(
    `SELECT ${AREA_ASSIGNMENT_SELECT}
     ${AREA_ASSIGNMENT_FROM}
     WHERE saa.assignment_id = $1 AND saa.sales_agent_id = $2`,
    [safeAssignmentId, userId]
  );
  const assignment = assignmentResult.rows[0];
  if (!assignment) return null;

  const coveredCustomers = await discoverAreaCustomers(pool, assignment, userId);
  const customerIds = coveredCustomers
    .map((row) => Number(row.customer_id))
    .filter((id) => Number.isInteger(id) && id > 0);
  const hasCoverage = customerIds.length > 0;

  const salesQuery = hasCoverage
    ? pool.query(
      `SELECT
         si.customer_id,
         si.total_amount,
         COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name), ''), 'Customer') AS customer_name
       FROM sales_invoices si
       LEFT JOIN customers c ON c.customer_id = si.customer_id
       WHERE si.sales_agent_id = $1
         AND si.invoices_date >= $2::date
         AND si.invoices_date <= $3::date
         AND si.status IN ('Pending Review', 'Confirmed', 'Cancelled')
         AND si.customer_id = ANY($4::int[])`,
      [userId, workDate, rangeEnd, customerIds]
    )
    : pool.query(
      `SELECT
         si.customer_id,
         si.total_amount,
         COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name), ''), 'Customer') AS customer_name
       FROM sales_invoices si
       LEFT JOIN customers c ON c.customer_id = si.customer_id
       WHERE si.sales_agent_id = $1
         AND si.invoices_date >= $2::date
         AND si.invoices_date <= $3::date
         AND si.status IN ('Pending Review', 'Confirmed', 'Cancelled')`,
      [userId, workDate, rangeEnd]
    );

  const visitsQuery = hasCoverage
    ? pool.query(
      `SELECT
         fv.customer_id,
         COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name), ''), 'Customer') AS customer_name
       FROM field_visits fv
       LEFT JOIN customers c ON c.customer_id = fv.customer_id
       WHERE fv.user_id = $1
         AND fv.scheduled_date >= $2::date
         AND fv.scheduled_date <= $3::date
         AND fv.customer_id = ANY($4::int[])`,
      [userId, workDate, rangeEnd, customerIds]
    )
    : pool.query(
      `SELECT
         fv.customer_id,
         COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name), ''), 'Customer') AS customer_name
       FROM field_visits fv
       LEFT JOIN customers c ON c.customer_id = fv.customer_id
       WHERE fv.user_id = $1
         AND fv.scheduled_date >= $2::date
         AND fv.scheduled_date <= $3::date`,
      [userId, workDate, rangeEnd]
    );

  const newAccountsQuery = hasCoverage
    ? pool.query(
      `SELECT
         c.customer_id,
         COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name), ''), 'Customer') AS customer_name
       FROM customers c
       WHERE c.assigned_sales_agent_id = $1
         AND (c.created_at AT TIME ZONE 'Asia/Manila')::date >= $2::date
         AND (c.created_at AT TIME ZONE 'Asia/Manila')::date <= $3::date
         AND c.customer_id = ANY($4::int[])`,
      [userId, workDate, rangeEnd, customerIds]
    )
    : pool.query(
      `SELECT
         c.customer_id,
         COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name), ''), 'Customer') AS customer_name
       FROM customers c
       WHERE c.assigned_sales_agent_id = $1
         AND (c.created_at AT TIME ZONE 'Asia/Manila')::date >= $2::date
         AND (c.created_at AT TIME ZONE 'Asia/Manila')::date <= $3::date`,
      [userId, workDate, rangeEnd]
    );

  const [salesResult, visitsResult, newAccountsResult] = await Promise.all([
    salesQuery,
    visitsQuery,
    newAccountsQuery,
  ]);

  const visitedMap = new Map();
  for (const row of [...visitsResult.rows, ...salesResult.rows]) {
    const id = Number(row.customer_id);
    if (!Number.isInteger(id) || id <= 0 || visitedMap.has(id)) continue;
    visitedMap.set(id, row.customer_name || 'Customer');
  }
  const newAccountsMap = new Map();
  for (const row of newAccountsResult.rows) {
    const id = Number(row.customer_id);
    if (!Number.isInteger(id) || id <= 0 || newAccountsMap.has(id)) continue;
    newAccountsMap.set(id, row.customer_name || 'Customer');
  }

  const totalSalesAmount = salesResult.rows.reduce((sum, row) => sum + Number(row.total_amount || 0), 0);
  return {
    sales_logged: salesResult.rows.length,
    total_sales_amount: Number(totalSalesAmount.toFixed(2)),
    customers_visited_count: visitedMap.size,
    customers_visited_names: [...visitedMap.values()].slice(0, 25),
    new_accounts_created: newAccountsMap.size,
    new_accounts_names: [...newAccountsMap.values()].slice(0, 25),
    assignment_progress: {
      covered: visitedMap.size,
      total: hasCoverage ? customerIds.length : 0,
    },
    far_submitted: true,
  };
}

router.get('/field-reports', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;
  const includeSuperseded = String(req.query.include_superseded || '') === '1'
    || String(req.query.include_superseded || '').toLowerCase() === 'true';

  try {
    const result = await pool.query(
      `SELECT ${SALES_FAR_SELECT}
       ${SALES_FAR_FROM}
       WHERE far.user_id = $1
         AND ($2::boolean OR COALESCE(far.is_superseded, FALSE) = FALSE)
       ORDER BY far.created_at DESC
       LIMIT 100`,
      [userId, includeSuperseded]
    );

    const rows = result.rows.map(decorateSalesFarRow);
    const data = await Promise.all(rows.map(async (row) => ({
      ...row,
      activity_summary: await buildFarActivitySummary(pool, {
        userId,
        assignmentId: row.assignment_id,
        workDate: row.work_date,
        endDate: row.end_date,
      }),
    })));

    return res.status(200).json({
      success: true,
      data,
      count: result.rows.length,
      outcomes: SALES_ASSIGNMENT_OUTCOMES,
    });
  } catch (error) {
    console.error('[Sales] GET /field-reports error:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch field activity reports.' });
  }
});

router.get('/field-reports/:id', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;
  const reportId = positiveInteger(req.params.id);
  if (!reportId) {
    return res.status(400).json({ success: false, message: 'Invalid report id.' });
  }

  try {
    const result = await pool.query(
      `SELECT ${SALES_FAR_SELECT}
       ${SALES_FAR_FROM}
       WHERE far.user_id = $1 AND far.report_id = $2`,
      [userId, reportId]
    );
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Field activity report not found.' });
    }
    const row = decorateSalesFarRow(result.rows[0]);
    const activity_summary = await buildFarActivitySummary(pool, {
      userId,
      assignmentId: row.assignment_id,
      workDate: row.work_date,
      endDate: row.end_date,
    });
    return res.status(200).json({ success: true, data: { ...row, activity_summary } });
  } catch (error) {
    console.error('[Sales] GET /field-reports/:id error:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch field activity report.' });
  }
});

router.post('/field-reports', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;
  const {
    assignment_id: assignmentIdRaw,
    activity_type,
    overall_outcome,
    remarks,
    photo,
    photo_exception_reason: photoExceptionReason,
  } = req.body;
  const assignmentId = positiveInteger(assignmentIdRaw);
  const activity = String(overall_outcome || activity_type || '').trim();
  const remarksText = String(remarks || '').trim();

  if (!assignmentId) {
    return res.status(400).json({
      success: false,
      message: 'assignment_id is required for sales field reports.',
    });
  }
  if (!activity || !remarksText) {
    return res.status(400).json({
      success: false,
      message: 'Overall assignment outcome and remarks are required.',
    });
  }
  if (!SALES_ASSIGNMENT_OUTCOMES.includes(activity) && !isValidSalesFarOutcome(activity)) {
    return res.status(400).json({
      success: false,
      message: 'overall_outcome is not a supported sales assignment outcome.',
    });
  }
  if (!SALES_ASSIGNMENT_OUTCOMES.includes(activity)) {
    return res.status(400).json({
      success: false,
      message: 'Select an Overall Assignment Outcome.',
    });
  }

  const evidence = validateSalesFarEvidence({ photo, photoExceptionReason });
  if (!evidence.ok) {
    return res.status(400).json({ success: false, message: evidence.message });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const assignmentCheck = await client.query(
      `SELECT assignment_id, status, work_date::text AS work_date,
              COALESCE(end_date, work_date)::text AS end_date,
              area_name, closeout_report_id, branch_id
       FROM sales_area_assignments
       WHERE assignment_id = $1 AND sales_agent_id = $2
       FOR UPDATE`,
      [assignmentId, userId]
    );
    if (!assignmentCheck.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Area assignment not found for this sales agent.' });
    }
    const assignment = assignmentCheck.rows[0];
    if (assignment.status !== 'In Progress') {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: 'Field reports for an assignment require status In Progress.',
      });
    }

    const existing = await client.query(
      `SELECT report_id FROM field_activity_reports
       WHERE assignment_id = $1 AND COALESCE(is_superseded, FALSE) = FALSE
       LIMIT 1`,
      [assignmentId]
    );
    if (existing.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        success: false,
        message: 'A Field Activity Report already exists for this assignment. Open it to view or edit.',
        data: { report_id: existing.rows[0].report_id, existing: true },
      });
    }

    const result = await client.query(
      `INSERT INTO field_activity_reports
         (visit_id, assignment_id, customer_id, user_id, activity_type, remarks, photo,
          photo_exception_reason, sync_status, review_status, updated_at, updated_by)
       VALUES (NULL, $1, NULL, $2, $3, $4, $5, $6, 'Synced', 'Submitted', CURRENT_TIMESTAMP, $2)
       RETURNING report_id, visit_id, assignment_id, customer_id, activity_type, remarks, photo,
                 photo_exception_reason, sync_status, review_status, created_at, updated_at`,
      [
        assignmentId,
        userId,
        activity,
        remarksText,
        evidence.photo,
        evidence.photoExceptionReason,
      ]
    );

    await client.query(
      `UPDATE sales_area_assignments
       SET closeout_report_id = $1, updated_at = CURRENT_TIMESTAMP
       WHERE assignment_id = $2`,
      [result.rows[0].report_id, assignmentId]
    );

    await client.query('COMMIT');

    await writeAuditFromReq(pool, req, {
      module: 'Sales',
      activity: 'Submit Field Report',
      action: 'Submit Field Report',
      description: `Submitted consolidated FAR (${activity}) for assignment #${assignmentId}.`,
      status: AUDIT_STATUS.CREATED,
      affectedRecord: `field_report:${result.rows[0].report_id}`,
    });
    await notifyFarSubmittedToBranchManagers(pool, {
      branchId: assignment.branch_id,
      reportId: result.rows[0].report_id,
      areaName: assignment.area_name,
      workDate: assignment.work_date,
      salesAgentName: req.currentUser?.full_name
        || req.currentUser?.name
        || req.currentUser?.email
        || `Sales Agent #${userId}`,
    });

    return res.status(201).json({
      success: true,
      message: 'Field activity report submitted. You can mark the assignment Done and your Branch Manager can review the report.',
      data: {
        ...decorateSalesFarRow({
        ...result.rows[0],
        area_name: assignment.area_name,
        work_date: assignment.work_date,
        end_date: assignment.end_date,
        assignment_status: assignment.status,
      }),
        activity_summary: await buildFarActivitySummary(pool, {
          userId,
          assignmentId,
          workDate: assignment.work_date,
          endDate: assignment.end_date,
        }),
      },
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    if (error?.code === '23505') {
      return res.status(409).json({
        success: false,
        message: 'A Field Activity Report already exists for this assignment.',
      });
    }
    console.error('[Sales] POST /field-reports error:', error);
    return res.status(500).json({ success: false, message: 'Failed to submit field activity report.' });
  } finally {
    client.release();
  }
});

router.put('/field-reports/:id', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;
  const reportId = positiveInteger(req.params.id);
  if (!reportId) {
    return res.status(400).json({ success: false, message: 'Invalid report id.' });
  }

  const activity = String(req.body?.overall_outcome || req.body?.activity_type || '').trim();
  const remarksText = String(req.body?.remarks || '').trim();
  if (!activity || !remarksText) {
    return res.status(400).json({
      success: false,
      message: 'Overall assignment outcome and remarks are required.',
    });
  }
  if (!SALES_ASSIGNMENT_OUTCOMES.includes(activity)) {
    return res.status(400).json({
      success: false,
      message: 'Select an Overall Assignment Outcome.',
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      `SELECT far.*, saa.work_date::text AS work_date, COALESCE(saa.end_date, saa.work_date)::text AS end_date,
              saa.area_name, saa.status AS assignment_status, saa.sales_agent_id
       FROM field_activity_reports far
       JOIN sales_area_assignments saa ON saa.assignment_id = far.assignment_id
       WHERE far.report_id = $1 AND far.user_id = $2
       FOR UPDATE OF far`,
      [reportId, userId]
    );
    if (!existing.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Field activity report not found.' });
    }
    const row = existing.rows[0];
    if (row.is_superseded) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'This report was superseded and cannot be edited.' });
    }
    if (!row.assignment_id) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'Only assignment Field Activity Reports can be edited here.' });
    }
    if (String(row.review_status || '') === 'Reviewed') {
      await client.query('ROLLBACK');
      return res.status(409).json({
        success: false,
        message: 'This report was acknowledged by the Branch Manager and can no longer be edited.',
      });
    }
    if (!isFarEditableNow({
      workDate: row.work_date,
      endDate: row.end_date,
      editReopenedUntil: row.edit_reopened_until,
      reviewStatus: row.review_status,
      followupEditUsed: Boolean(row.followup_edit_used),
    })) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: 'The editing deadline for this report has passed. Ask your Branch Manager to reopen editing if needed.',
      });
    }

    const keepPhoto = Object.prototype.hasOwnProperty.call(req.body || {}, 'photo')
      ? req.body.photo
      : row.photo;
    const keepException = Object.prototype.hasOwnProperty.call(req.body || {}, 'photo_exception_reason')
      ? req.body.photo_exception_reason
      : row.photo_exception_reason;
    const evidence = validateSalesFarEvidence({
      photo: keepPhoto,
      photoExceptionReason: keepException,
    });
    if (!evidence.ok) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: evidence.message });
    }

    const history = Array.isArray(row.revision_history_json)
      ? row.revision_history_json
      : [];
    const nextHistory = [...history, buildFarRevisionSnapshot(row, userId)].slice(-50);

    const priorStatus = String(row.review_status || 'Submitted');
    const reopenActive = Boolean(row.edit_reopened_until)
      && Number.isFinite(new Date(row.edit_reopened_until).getTime())
      && new Date(row.edit_reopened_until).getTime() > Date.now();
    const consumeFollowupEdit = priorStatus === 'Needs Follow-up' || reopenActive;
    const wasReviewed = ['Reviewed', 'Needs Follow-up'].includes(priorStatus);
    const nextReviewNotes = wasReviewed
      ? [row.review_notes, 'Re-submitted after edit; awaiting Branch Manager review again.'].filter(Boolean).join('\n')
      : row.review_notes;

    const updated = await client.query(
      `UPDATE field_activity_reports
       SET activity_type = $1,
           remarks = $2,
           photo = $3,
           photo_exception_reason = $4,
           revision_history_json = $5::jsonb,
           review_status = 'Submitted',
           reviewed_at = NULL,
           reviewed_by = NULL,
           review_notes = $6,
           followup_edit_used = CASE WHEN $7 THEN TRUE ELSE followup_edit_used END,
           edit_reopened_until = CASE WHEN $7 THEN NULL ELSE edit_reopened_until END,
           updated_at = CURRENT_TIMESTAMP,
           updated_by = $8
       WHERE report_id = $9
       RETURNING report_id, assignment_id, activity_type, remarks, photo, photo_exception_reason,
                 sync_status, review_status, created_at, updated_at, revision_history_json,
                 edit_reopened_until, followup_edit_used`,
      [
        activity,
        remarksText,
        evidence.photo,
        evidence.photoExceptionReason,
        JSON.stringify(nextHistory),
        nextReviewNotes,
        consumeFollowupEdit,
        userId,
        reportId,
      ]
    );

    await client.query('COMMIT');

    await writeAuditFromReq(pool, req, {
      module: 'Sales',
      activity: 'Edit Field Report',
      action: 'Edit Field Report',
      description: `Updated FAR #${reportId} for assignment #${row.assignment_id}.`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `field_report:${reportId}`,
    });

    return res.status(200).json({
      success: true,
      message: 'Field activity report updated.',
      data: {
        ...decorateSalesFarRow({
        ...updated.rows[0],
        area_name: row.area_name,
        work_date: row.work_date,
        end_date: row.end_date,
        assignment_status: row.assignment_status,
      }),
        activity_summary: await buildFarActivitySummary(pool, {
          userId,
          assignmentId: row.assignment_id,
          workDate: row.work_date,
          endDate: row.end_date,
        }),
      },
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    console.error('[Sales] PUT /field-reports/:id error:', error);
    return res.status(500).json({ success: false, message: 'Failed to update field activity report.' });
  } finally {
    client.release();
  }
});

// ── Area assignments (canvass schedule — not customer field_visits) ───────────

router.get('/area-assignments', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    await autoCloseStaleAssignments(pool, { salesAgentId: user.id });
    const { scope, today, dateSql } = resolveScopeDates(req.query.scope);
    const params = [user.id, today];
    const result = await pool.query(
      `SELECT ${AREA_ASSIGNMENT_SELECT}
       ${AREA_ASSIGNMENT_FROM}
       WHERE saa.sales_agent_id = $1
         AND ${dateSql}
       ORDER BY
         CASE saa.status
           WHEN 'In Progress' THEN 0
           WHEN 'Assigned' THEN 1
           ELSE 2
         END,
         saa.work_date ASC,
         saa.assignment_id ASC`,
      params
    );
    const productsByAssignment = await loadAssignmentProducts(
      pool,
      result.rows.map((row) => row.assignment_id)
    );
    const data = result.rows.map((row) => withProducts(row, productsByAssignment));
    let summary = null;
    if (scope === 'today') {
      summary = await fetchAssignmentOutcomeStats(pool, user.id, today);
      summary.areas_assigned = data.length;
      summary.areas_done = data.filter((row) => row.status === 'Done').length;
      summary.areas_in_progress = data.filter((row) => row.status === 'In Progress').length;
    }
    return res.status(200).json({
      success: true,
      data,
      count: data.length,
      meta: { scope, today, summary },
    });
  } catch (error) {
    console.error('[Sales] GET /area-assignments error:', error);
    return res.status(500).json({ success: false, message: 'Failed to load area assignments.' });
  }
});

router.get('/area-assignments/:id', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const assignmentId = positiveInteger(req.params.id);
    if (!assignmentId) {
      return res.status(400).json({ success: false, message: 'Invalid assignment id.' });
    }
    await autoCloseStaleAssignments(pool, { salesAgentId: user.id });
    const result = await pool.query(
      `SELECT ${AREA_ASSIGNMENT_SELECT}
       ${AREA_ASSIGNMENT_FROM}
       WHERE saa.assignment_id = $1 AND saa.sales_agent_id = $2`,
      [assignmentId, user.id]
    );
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Area assignment not found.' });
    }
    const productsByAssignment = await loadAssignmentProducts(pool, [assignmentId]);
    const row = withProducts(result.rows[0], productsByAssignment);
    const outcomes = await fetchAssignmentOutcomeStats(pool, user.id, row.work_date, {
      endDate: row.end_date,
      assignmentId,
    });
    return res.status(200).json({
      success: true,
      data: { ...row, outcomes },
    });
  } catch (error) {
    console.error('[Sales] GET /area-assignments/:id error:', error);
    return res.status(500).json({ success: false, message: 'Failed to load area assignment.' });
  }
});

router.get('/area-assignments/:id/customers', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const assignmentId = positiveInteger(req.params.id);
    if (!assignmentId) {
      return res.status(400).json({ success: false, message: 'Invalid assignment id.' });
    }
    await autoCloseStaleAssignments(pool, { salesAgentId: user.id });
    const result = await pool.query(
      `SELECT ${AREA_ASSIGNMENT_SELECT}
       ${AREA_ASSIGNMENT_FROM}
       WHERE saa.assignment_id = $1 AND saa.sales_agent_id = $2`,
      [assignmentId, user.id]
    );
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Area assignment not found.' });
    }
    const customers = await discoverAreaCustomers(pool, result.rows[0], user.id);
    return res.status(200).json({
      success: true,
      data: customers,
      count: customers.length,
      meta: {
        ownership_unchanged: true,
        territory_id: result.rows[0].territory_id,
        radius_meters: result.rows[0].radius_meters,
      },
    });
  } catch (error) {
    console.error('[Sales] GET /area-assignments/:id/customers error:', error);
    return res.status(500).json({ success: false, message: 'Failed to discover area customers.' });
  }
});

router.post('/area-assignments/:id/route-preview', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const assignmentId = positiveInteger(req.params.id);
    if (!assignmentId) {
      return res.status(400).json({ success: false, message: 'Invalid assignment id.' });
    }
    await autoCloseStaleAssignments(pool, { salesAgentId: user.id });
    const result = await pool.query(
      `SELECT ${AREA_ASSIGNMENT_SELECT}
       ${AREA_ASSIGNMENT_FROM}
       WHERE saa.assignment_id = $1 AND saa.sales_agent_id = $2`,
      [assignmentId, user.id]
    );
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Area assignment not found.' });
    }
    const assignment = result.rows[0];
    if (assignment.status !== 'In Progress') {
      return res.status(400).json({
        success: false,
        message: 'Route preview is available only while the assignment is In Progress.',
      });
    }

    const areaLat = Number(assignment.latitude);
    const areaLng = Number(assignment.longitude);
    const hasAreaPin = Number.isFinite(areaLat) && Number.isFinite(areaLng)
      && !(areaLat === 0 && areaLng === 0);
    if (!hasAreaPin) {
      return res.status(400).json({
        success: false,
        message: 'This assigned area has no map pin. Ask your Branch Head to set the canvassing location.',
      });
    }

    // Origin priority: live agent GPS → branch pin. Destination is the canvassing area, not customers.
    const bodyLat = Number(req.body?.start_lat ?? req.body?.latitude);
    const bodyLng = Number(req.body?.start_lng ?? req.body?.longitude);
    const hasLiveStart = Number.isFinite(bodyLat) && Number.isFinite(bodyLng)
      && !(bodyLat === 0 && bodyLng === 0)
      && Math.abs(bodyLat) <= 90
      && Math.abs(bodyLng) <= 180;

    let start = null;
    let startSource = null;
    if (hasLiveStart) {
      start = { lat: bodyLat, lng: bodyLng };
      startSource = 'device';
    } else {
      const branch = await pool.query(
        `SELECT name, latitude::float AS lat, longitude::float AS lng
         FROM branches WHERE id = $1`,
        [assignment.branch_id]
      );
      const branchLat = Number(branch.rows[0]?.lat);
      const branchLng = Number(branch.rows[0]?.lng);
      if (Number.isFinite(branchLat) && Number.isFinite(branchLng) && !(branchLat === 0 && branchLng === 0)) {
        start = { lat: branchLat, lng: branchLng };
        startSource = 'branch';
      }
    }

    if (!start) {
      return res.status(400).json({
        success: false,
        message: 'Could not determine a starting point. Allow location access or set a map pin on the branch.',
      });
    }

    const routeMode = String(req.body?.mode || 'customer_tour').trim().toLowerCase() === 'agent_to_area'
      ? 'agent_to_area'
      : 'customer_tour';

    const startLabel = startSource === 'device'
      ? 'Your current location'
      : 'Branch location';

    if (routeMode === 'agent_to_area') {
      const destination = {
        id: `area-${assignment.assignment_id}`,
        lat: areaLat,
        lng: areaLng,
        label: assignment.area_name || 'Canvassing area',
      };
      const optimized = await optimizeFieldStops(start, [destination]);
      const noteParts = [
        startSource === 'device'
          ? 'Route from your current location to the assigned canvassing area.'
          : 'Route from your branch to the assigned canvassing area (device location unavailable).',
        optimized.provider.startsWith('osrm')
          ? 'Road network via OSRM (no live traffic).'
          : 'Stop order optimized; road geometry unavailable (no straight-line path drawn).',
      ];

      return res.status(200).json({
        success: true,
        data: {
          mode: 'agent_to_area',
          start: { ...start, label: startLabel, source: startSource },
          destination: {
            lat: areaLat,
            lng: areaLng,
            label: destination.label,
            radius_meters: assignment.radius_meters || null,
          },
          provider: optimized.provider,
          note: noteParts.join(' '),
          distance_km: optimized.distanceKm,
          duration_min: optimized.durationMin,
          stops: [
            {
              id: 'origin',
              sequence: 0,
              kind: 'origin',
              label: startLabel,
              lat: start.lat,
              lng: start.lng,
              source: startSource,
            },
            {
              id: destination.id,
              sequence: 1,
              kind: 'area',
              label: destination.label,
              lat: areaLat,
              lng: areaLng,
            },
          ],
          polyline: optimized.polyline,
          skipped_missing_coords: 0,
          skipped_duplicates: 0,
        },
      });
    }

    const areaCustomers = await discoverAreaCustomers(pool, assignment, user.id);
    const priorityFilter = String(req.body?.priority || 'all').trim().toLowerCase();
    const seenCustomers = new Set();
    const stops = [];
    let skippedMissingCoords = 0;
    let skippedDuplicates = 0;

    const prioritized = [...areaCustomers].sort((a, b) => {
      const score = (row) => {
        let value = 0;
        if (row.has_open_referral) value += 40;
        if (row.in_book) value += 20;
        if (row.visit_status === 'Pending') value += 15;
        if (row.territory_match) value += 5;
        if (row.distance_meters != null) value += Math.max(0, 10 - (Number(row.distance_meters) / 500));
        return value;
      };
      return score(b) - score(a);
    });

    for (const row of prioritized) {
      if (priorityFilter === 'referred' && !(row.has_open_referral || row.referral_source === 'Customer referral')) continue;
      if (priorityFilter === 'book' && !row.in_book) continue;
      if (priorityFilter === 'pending_visit' && row.visit_status !== 'Pending') continue;
      if (priorityFilter === 'prospect' && (row.in_book || row.has_open_referral)) continue;

      const customerKey = Number(row.customer_id);
      if (seenCustomers.has(customerKey)) {
        skippedDuplicates += 1;
        continue;
      }
      const lat = Number(row.latitude);
      const lng = Number(row.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
        skippedMissingCoords += 1;
        continue;
      }
      seenCustomers.add(customerKey);
      stops.push({
        id: `customer-${row.customer_id}`,
        customer_id: row.customer_id,
        lat,
        lng,
        label: row.customer_name,
        referral_source: row.referral_source,
        visit_status: row.visit_status,
        in_book: Boolean(row.in_book),
        address: row.address || null,
        contact_phone: row.contact_phone || null,
        score: row.has_open_referral ? 3 : (row.in_book ? 2 : 1),
        rank: row.has_open_referral ? 1 : (row.in_book ? 2 : 3),
      });
    }

    // Cap tour size for practical field days while keeping highest-priority stops.
    const cappedStops = stops.slice(0, 25);
    const optimized = await optimizeFieldStops(start, cappedStops);
    const stopById = new Map(cappedStops.map((s) => [String(s.id), s]));
    const orderedStops = (optimized.ordered || []).map((row, index) => {
      const original = stopById.get(String(row.id)) || {};
      return {
        id: row.id,
        sequence: index + 1,
        kind: 'customer',
        label: row.label || original.label,
        lat: row.lat,
        lng: row.lng,
        customer_id: original.customer_id || null,
        referral_source: original.referral_source || null,
        visit_status: original.visit_status || null,
        in_book: Boolean(original.in_book),
        address: original.address || null,
        contact_phone: original.contact_phone || null,
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        mode: 'customer_tour',
        start: { ...start, label: startLabel, source: startSource },
        destination: {
          lat: areaLat,
          lng: areaLng,
          label: assignment.area_name || 'Canvassing area',
          radius_meters: assignment.radius_meters || null,
        },
        provider: optimized.provider,
        note: [
          startSource === 'device'
            ? 'Optimized stop order for customers and prospects in this coverage area.'
            : 'Optimized stop order from your branch for customers and prospects in this coverage area.',
          optimized.provider.startsWith('osrm')
            ? 'Road network via OSRM (no live traffic).'
            : 'Stop order optimized; road geometry unavailable (no straight-line path drawn).',
          cappedStops.length < stops.length
            ? `Showing the first ${cappedStops.length} priority stops of ${stops.length}.`
            : null,
        ].filter(Boolean).join(' '),
        distance_km: optimized.distanceKm,
        duration_min: optimized.durationMin,
        stops: [
          {
            id: 'origin',
            sequence: 0,
            kind: 'origin',
            label: startLabel,
            lat: start.lat,
            lng: start.lng,
            source: startSource,
          },
          ...orderedStops,
        ],
        polyline: optimized.polyline,
        skipped_missing_coords: skippedMissingCoords,
        skipped_duplicates: skippedDuplicates,
      },
    });
  } catch (error) {
    console.error('[Sales] POST /area-assignments/:id/route-preview error:', error);
    return res.status(500).json({ success: false, message: 'Failed to build route preview.' });
  }
});

router.patch('/area-assignments/:id/status', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const assignmentId = positiveInteger(req.params.id);
    const nextStatus = String(req.body?.status || '').trim();
    if (!assignmentId) {
      return res.status(400).json({ success: false, message: 'Invalid assignment id.' });
    }
    if (nextStatus !== 'In Progress' && nextStatus !== 'Done') {
      return res.status(400).json({
        success: false,
        message: 'Status must be In Progress or Done.',
      });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query(
        `SELECT assignment_id, status, started_at, completed_at, work_date,
                COALESCE(end_date, work_date)::text AS end_date, closeout_report_id
         FROM sales_area_assignments
         WHERE assignment_id = $1 AND sales_agent_id = $2
         FOR UPDATE`,
        [assignmentId, user.id]
      );
      if (!existing.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Area assignment not found.' });
      }

      const current = existing.rows[0];
      if (AREA_ASSIGNMENT_TERMINAL_STATUSES.has(current.status)) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: `Assignment is ${current.status} and cannot be updated by the sales agent.`,
        });
      }
      if (nextStatus === 'In Progress' && current.status !== 'Assigned') {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'Only Assigned assignments can be started.',
        });
      }
      if (nextStatus === 'Done' && current.status !== 'In Progress') {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'Mark Done is only allowed from In Progress. Start the day first.',
        });
      }

      let closeoutReportId = current.closeout_report_id || null;
      let closureNotes = null;
      if (nextStatus === 'Done') {
        const far = await client.query(
          `SELECT report_id, activity_type, remarks, photo, photo_exception_reason, is_superseded
           FROM field_activity_reports
           WHERE assignment_id = $1
             AND COALESCE(is_superseded, FALSE) = FALSE
           ORDER BY created_at DESC
           LIMIT 1
           FOR UPDATE`,
          [assignmentId]
        );
        if (!far.rows.length) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            success: false,
            message: 'Submit your Field Activity Report before completing this assignment.',
          });
        }
        const report = far.rows[0];
        if (!String(report.remarks || '').trim()) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            success: false,
            message: 'The Field Activity Report is incomplete. Add remarks before marking Done.',
          });
        }
        if (!hasFarPhotoEvidence(report.photo, report.photo_exception_reason)) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            success: false,
            message: 'The Field Activity Report needs photo evidence or a photo exception reason before Mark Done.',
          });
        }
        if (!isValidSalesFarOutcome(report.activity_type)) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            success: false,
            message: 'The Field Activity Report needs a valid overall assignment outcome before Mark Done.',
          });
        }
        closeoutReportId = report.report_id;
        closureNotes = String(report.remarks).trim();
      }

      const startedAt = nextStatus === 'In Progress' || nextStatus === 'Done'
        ? (current.started_at || new Date())
        : current.started_at;
      const completedAt = nextStatus === 'Done' ? new Date() : null;

      const updated = await client.query(
        `UPDATE sales_area_assignments
         SET status = $1::text,
             started_at = $2,
             completed_at = $3,
             closure_notes = CASE WHEN $1::text = 'Done' THEN $6::text ELSE closure_notes END,
             closeout_report_id = CASE WHEN $1::text = 'Done' THEN $7::int ELSE closeout_report_id END,
             updated_at = CURRENT_TIMESTAMP
         WHERE assignment_id = $4 AND sales_agent_id = $5
         RETURNING assignment_id`,
        [
          nextStatus,
          startedAt,
          completedAt,
          assignmentId,
          user.id,
          closureNotes,
          closeoutReportId,
        ]
      );
      await client.query('COMMIT');

      const detail = await pool.query(
        `SELECT ${AREA_ASSIGNMENT_SELECT}
         ${AREA_ASSIGNMENT_FROM}
         WHERE saa.assignment_id = $1`,
        [updated.rows[0].assignment_id]
      );
      const productsByAssignment = await loadAssignmentProducts(pool, [assignmentId]);
      return res.status(200).json({
        success: true,
        message: nextStatus === 'Done' ? 'Area marked as done.' : 'Area started.',
        data: withProducts(detail.rows[0], productsByAssignment),
      });
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error('[Sales] PATCH /area-assignments/:id/status error:', error);
    return res.status(500).json({ success: false, message: 'Failed to update area assignment.' });
  }
});

export default router;
