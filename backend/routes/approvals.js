import express from 'express';
import { requireAuth, isUnscoped, ROLE_SETS, requireRole } from '../middleware/auth.js';
import {
  CREDIT_INVESTIGATION_FROM,
  CREDIT_INVESTIGATION_SELECT,
} from '../lib/creditInvestigationQueries.js';
import { notifyCreditInvestigationDecision } from '../lib/creditInvestigationNotifications.js';
import {
  applyCreditReviewDecision,
  buildCustomerCreditEvidence,
  mapCreditReviewApiRow,
  updateRequestedPaymentDueDay,
} from '../lib/creditReview.js';
import {
  assertConsolidatedVerificationAccess,
  auditTouchedIds,
  buildConsolidatedCreditVerification,
} from '../lib/consolidatedCreditVerification.js';
import {
  convertRecommendationToCi,
  evaluateBranchCreditRecommendations,
  listCreditRecommendations,
  updateRecommendationStatus,
} from '../lib/creditRecommendations.js';
import { requireCreditConsent } from '../lib/creditConsent.js';
import { notifyCreditInvestigationSubmitted } from '../lib/creditInvestigationNotifications.js';
import { upsertBranchInventoryStock, insertStockMovement } from '../lib/branchInventoryStock.js';
import { reverseCustomerSaleCharge } from '../lib/salesInvoiceWrite.js';
import { publishStockAlerts, notifyInvoiceReviewDecision, clearOverdueDedup, notifyOverdueAccounts } from '../lib/operationalNotifications.js';
import { notifyCustomerInvoiceConfirmed, notifyCustomerPaymentEvent } from '../lib/customerNotifications.js';
import { manilaDateString } from '../lib/sawCollection.js';
import {
  confirmCollectionPayment,
  rejectCollectionPayment,
  reverseCollectionPayment,
} from '../lib/collectionPayment.js';
import { AUDIT_STATUS, writeAuditFromReq } from '../lib/auditLog.js';
import { persistCustomerGeocode } from '../lib/customerGeocode.js';
import {
  loadRestockLines,
  manilaToday,
  postRestockStock,
  postStockCountAdjustments,
  summarizeLines,
} from '../lib/inventoryDocuments.js';
import {
  notifyRestockDecision,
  notifyRestockRecorded,
  notifyStockCountDecision,
} from '../lib/inventoryTransferNotifications.js';
import { logWarehouseAudit } from '../lib/branchInventoryStock.js';

import { CREDIT_POLICY_KEY, loadCreditPolicies, saveCreditPolicies } from '../lib/creditPolicies.js';
import { getSystemSettingMeta } from '../lib/systemSettingMeta.js';
import { loadApprovalDeadlines } from '../lib/alertAgingPolicies.js';

const router = express.Router();
const APPROVAL_ROLES = [...new Set([...ROLE_SETS.branchOps, 'operating_manager', 'super_admin'])];

router.use(requireAuth, requireRole(APPROVAL_ROLES));

router.get('/credit-policies', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const policies = await loadCreditPolicies(pool);
    const meta = await getSystemSettingMeta(pool, CREDIT_POLICY_KEY);
    return res.status(200).json({ success: true, data: policies, meta });
  } catch (err) {
    console.error('[Approvals] GET /credit-policies error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load credit policies.' });
  }
});

router.put('/credit-policies', async (req, res) => {
  try {
    const slug = req.currentUser?.roleSlug;
    if (slug !== 'operating_manager' && slug !== 'super_admin') {
      return res.status(403).json({
        success: false,
        message: 'Only Operating Managers can edit credit suggestion policies. Branch Managers approve CI for their branch.',
      });
    }
    const pool = req.app.locals.pool;
    const saved = await saveCreditPolicies(pool, req.body || {});
    await writeAuditFromReq(pool, req, {
      module: 'Org Policies',
      activity: 'Update Credit Policies',
      action: 'Update Credit Policies',
      description: `Updated credit policies; BM ceiling ₱${Number(saved.max_first_limit).toLocaleString('en-PH')}.`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: 'system_settings:credit_suggestion_policies',
    });
    const meta = await getSystemSettingMeta(pool, CREDIT_POLICY_KEY);
    return res.status(200).json({
      success: true,
      message: 'Credit & escalation policies saved. Applications above the BM ceiling escalate to OM Approval Center.',
      data: saved,
      meta,
    });
  } catch (err) {
    if (err.status === 400) {
      return res.status(400).json({ success: false, message: err.message });
    }
    console.error('[Approvals] PUT /credit-policies error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to save credit policies.' });
  }
});

function branchFilter(user, alias = '', paramOffset = 1) {
  const col = alias ? `${alias}.branch_id` : 'branch_id';
  if (isUnscoped(user)) return { sql: 'TRUE', params: [] };
  return { sql: `${col} = $${paramOffset}`, params: [user.branchId] };
}

router.get('/credit-investigations', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const status = String(req.query.status || '').replace(/\+/g, ' ').trim();
    const search = String(req.query.search || '').trim();
    const riskLevel = String(req.query.risk_level || '').trim();
    const salesAgentId = req.query.sales_agent_id ? Number(req.query.sales_agent_id) : null;
    const customerId = req.query.customer_id ? Number(req.query.customer_id) : null;
    const sort = String(req.query.sort || 'newest').trim().toLowerCase();
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
    const includeStats = String(req.query.include_stats || '') === '1'
      || String(req.query.include_stats || '').toLowerCase() === 'true';

    const scope = branchFilter(user, 'ci');
    const params = [...scope.params];
    let idx = params.length + 1;
    let statusSql = '';
    if (status && status !== 'All') {
      // Open bucket (legacy Needs BM + Needs Decision): both Pending and Revision Requested
      if (status === 'Needs BM' || status === 'needs_bm' || status === 'Needs Decision') {
        statusSql = ` AND ci.status IN ('Pending', 'Revision Requested')`;
      } else if (status === 'Completed' || status === 'Investigation History') {
        statusSql = ` AND ci.status IN ('Approved', 'Rejected')`;
      } else if (status === 'Pending') {
        statusSql = ` AND ci.status = 'Pending'`;
      } else if (status === 'Revision Requested' || status === 'Needs More Info') {
        statusSql = ` AND ci.status = 'Revision Requested'`;
      } else {
        statusSql = ` AND ci.status = $${idx++}`;
        params.push(status);
      }
    }
    if (search) {
      statusSql += ` AND (
        c.first_name ILIKE $${idx}
        OR c.last_name ILIKE $${idx}
        OR c.customer_code ILIKE $${idx}
        OR CONCAT(COALESCE(c.first_name,''),' ',COALESCE(c.last_name,'')) ILIKE $${idx}
        OR CAST(ci.ci_id AS TEXT) ILIKE $${idx}
      )`;
      params.push(`%${search}%`);
      idx += 1;
    }
    if (riskLevel && riskLevel !== 'All') {
      statusSql += ` AND ci.risk_level = $${idx++}`;
      params.push(riskLevel);
    }
    if (Number.isFinite(salesAgentId) && salesAgentId > 0) {
      statusSql += ` AND c.assigned_sales_agent_id = $${idx++}`;
      params.push(salesAgentId);
    }
    if (Number.isFinite(customerId) && customerId > 0) {
      statusSql += ` AND ci.customer_id = $${idx++}`;
      params.push(customerId);
    }

    let orderSql = 'ci.created_at DESC';
    if (sort === 'oldest') orderSql = 'ci.created_at ASC';
    else if (sort === 'risk') {
      orderSql = `CASE ci.risk_level WHEN 'High' THEN 0 WHEN 'Medium' THEN 1 ELSE 2 END, ci.created_at ASC`;
    } else if (sort === 'updated') orderSql = 'ci.updated_at DESC NULLS LAST, ci.created_at DESC';

    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total
       ${CREDIT_INVESTIGATION_FROM}
       WHERE ${scope.sql}${statusSql}`,
      params
    );
    const total = Number(countResult.rows[0]?.total) || 0;
    const offset = (page - 1) * limit;

    const result = await pool.query(
      `SELECT ${CREDIT_INVESTIGATION_SELECT}
       ${CREDIT_INVESTIGATION_FROM}
       WHERE ${scope.sql}${statusSql}
       ORDER BY ${orderSql}
       LIMIT $${idx++} OFFSET $${idx++}`,
      [...params, limit, offset]
    );

    let stats = null;
    if (includeStats) {
      const statsScope = branchFilter(user, 'ci');
      const monthStart = `${manilaDateString().slice(0, 8)}01`;
      const monthParam = statsScope.params.length + 1;
      const statsResult = await pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE ci.status = 'Pending')::int AS pending,
           COUNT(*) FILTER (WHERE ci.status = 'Revision Requested')::int AS revision_requested,
           COUNT(*) FILTER (
             WHERE ci.status IN ('Pending', 'Revision Requested')
               AND ci.risk_level = 'High'
           )::int AS high_risk_open,
           COUNT(*) FILTER (
             WHERE ci.status = 'Approved'
               AND COALESCE(ci.decided_at, ci.updated_at)::date >= $${monthParam}::date
           )::int AS approved_this_month,
           COUNT(*) FILTER (
             WHERE ci.decided_at IS NOT NULL AND ci.status IN ('Approved', 'Rejected')
           )::int AS decided_count,
           AVG(
             EXTRACT(EPOCH FROM (ci.decided_at - ci.created_at)) / 3600.0
           ) FILTER (WHERE ci.decided_at IS NOT NULL AND ci.status IN ('Approved', 'Rejected'))
             ::float AS avg_decision_hours
         FROM credit_investigations ci
         WHERE ${statsScope.sql}`,
        [...statsScope.params, monthStart]
      );
      const row = statsResult.rows[0] || {};
      const decidedCount = Number(row.decided_count) || 0;
      stats = {
        pending: Number(row.pending) || 0,
        revisionRequested: Number(row.revision_requested) || 0,
        highRiskOpen: Number(row.high_risk_open) || 0,
        approvedThisMonth: Number(row.approved_this_month) || 0,
        averageDecisionHours: decidedCount > 0 && row.avg_decision_hours != null
          ? Math.round(Number(row.avg_decision_hours) * 10) / 10
          : null,
      };
    }

    return res.status(200).json({
      success: true,
      data: result.rows.map((row) => mapCreditReviewApiRow(row)),
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 0,
      },
      meta: stats ? { stats } : undefined,
    });
  } catch (err) {
    console.error('[Approvals] GET /credit-investigations error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load credit reviews.' });
  }
});

/**
 * GET /api/approvals/credit-investigations/:id/consolidated-verification
 * Controlled cross-branch obligations for the CI customer (BM+OM only; CI supplies BM context).
 * Registered before /:id so nested paths are not shadowed.
 */
router.get('/credit-investigations/:id/consolidated-verification', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const ciId = Number(req.params.id);
    if (!Number.isFinite(ciId)) {
      return res.status(400).json({ success: false, message: 'Invalid credit investigation id.' });
    }

    const scope = branchFilter(user, 'ci', 2);
    const ciRes = await pool.query(
      `SELECT ci.ci_id, ci.customer_id, ci.branch_id, ci.status
       FROM credit_investigations ci
       WHERE ci.ci_id = $1 AND ${scope.sql}`,
      [ciId, ...scope.params]
    );
    if (!ciRes.rows.length) {
      return res.status(404).json({ success: false, message: 'Credit review not found.' });
    }
    const ci = ciRes.rows[0];

    const access = await assertConsolidatedVerificationAccess(pool, user, {
      customerId: ci.customer_id,
      ciId: ci.ci_id,
    });
    if (!access.ok) {
      return res.status(access.status).json({ success: false, message: access.message });
    }

    const payload = await buildConsolidatedCreditVerification(pool, ci.customer_id, {
      actorBranchId: isUnscoped(user) ? null : user.branchId,
    });
    if (!payload) {
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }

    const touched = auditTouchedIds(payload);
    await writeAuditFromReq(pool, req, {
      module: 'Credit Approvals',
      activity: 'View Consolidated Verification',
      action: 'View Consolidated Verification',
      description: `Viewed consolidated payment/credit verification for CI #${ciId}; customers [${touched.customer_ids.join(', ')}]; branches [${touched.branch_ids.join(', ')}].`,
      status: AUDIT_STATUS.SUCCESS,
      affectedRecord: `credit_investigation:${ciId}`,
      branchId: ci.branch_id ?? null,
    });

    return res.status(200).json({
      success: true,
      data: {
        ...payload,
        ci_id: ci.ci_id,
        ci_status: ci.status,
      },
    });
  } catch (err) {
    console.error('[Approvals] GET /credit-investigations/:id/consolidated-verification error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load consolidated verification.' });
  }
});

/**
 * GET /api/approvals/customers/:customerId/consolidated-verification?ci_id=
 * Same payload by customer; BM must pass an active CI context (or have one on their branch).
 */
router.get('/customers/:customerId/consolidated-verification', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const customerId = Number(req.params.customerId);
    const ciId = req.query.ci_id != null && req.query.ci_id !== ''
      ? Number(req.query.ci_id)
      : null;

    if (!Number.isFinite(customerId)) {
      return res.status(400).json({ success: false, message: 'Invalid customer id.' });
    }

    const access = await assertConsolidatedVerificationAccess(pool, user, {
      customerId,
      ciId: Number.isFinite(ciId) ? ciId : null,
    });
    if (!access.ok) {
      return res.status(access.status).json({ success: false, message: access.message });
    }

    const payload = await buildConsolidatedCreditVerification(pool, customerId, {
      actorBranchId: isUnscoped(user) ? null : user.branchId,
    });
    if (!payload) {
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }

    const touched = auditTouchedIds(payload);
    await writeAuditFromReq(pool, req, {
      module: 'Credit Approvals',
      activity: 'View Consolidated Verification',
      action: 'View Consolidated Verification',
      description: `Viewed consolidated payment/credit verification for customer #${customerId}${ciId ? ` via CI #${ciId}` : ''}; customers [${touched.customer_ids.join(', ')}]; branches [${touched.branch_ids.join(', ')}].`,
      status: AUDIT_STATUS.SUCCESS,
      affectedRecord: `customer:${customerId}`,
      branchId: isUnscoped(user) ? null : user.branchId,
    });

    return res.status(200).json({
      success: true,
      data: {
        ...payload,
        ci_id: access.ci?.ci_id ?? (Number.isFinite(ciId) ? ciId : null),
      },
    });
  } catch (err) {
    console.error('[Approvals] GET /customers/:customerId/consolidated-verification error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load consolidated verification.' });
  }
});

router.get('/customers/:customerId/credit-profile', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const customerId = Number(req.params.customerId);
    if (!Number.isInteger(customerId) || customerId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid customer id.' });
    }
    const scope = branchFilter(user, 'c', 2);
    const found = await pool.query(
      `SELECT c.customer_id FROM customers c WHERE c.customer_id = $1 AND ${scope.sql}`,
      [customerId, ...scope.params]
    );
    if (!found.rows.length) {
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }
    const { loadOverdueMonitoring, listCustomerCollectionCases } = await import('../lib/collectionFollowUp.js');
    const [evidence, monitoring, cases] = await Promise.all([
      buildCustomerCreditEvidence(pool, customerId),
      loadOverdueMonitoring(pool, [customerId]),
      listCustomerCollectionCases(pool, { customerId, limit: 10 }),
    ]);
    return res.status(200).json({
      success: true,
      data: {
        customer: {
          customer_id: evidence.customer.customer_id,
          name: evidence.customer.name,
          credit_status: evidence.customer.credit_status,
        },
        financial: evidence.financial,
        risk: evidence.risk,
        pending_review: evidence.pending_review,
        monitoring: monitoring.get(customerId) || null,
        follow_ups: cases.map((row) => ({
          report_id: row.report_id,
          activity_type: row.activity_type,
          follow_up_status: row.follow_up_status,
          case_status_chip: row.case_status_chip,
          collector_name: row.collector_name,
          created_at: row.created_at,
        })),
      },
    });
  } catch (err) {
    console.error('[Approvals] GET /customers/:customerId/credit-profile error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load credit profile.' });
  }
});

router.get('/credit-investigations/:id', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const ciId = Number(req.params.id);
    const scope = branchFilter(user, 'ci', 2);
    const params = [ciId, ...scope.params];

    const result = await pool.query(
      `SELECT ${CREDIT_INVESTIGATION_SELECT}
       ${CREDIT_INVESTIGATION_FROM}
       WHERE ci.ci_id = $1 AND ${scope.sql}`,
      params
    );

    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Credit review not found.' });
    }

    const row = result.rows[0];
    const liveEvidence = await buildCustomerCreditEvidence(pool, row.customer_id);

    return res.status(200).json({
      success: true,
      data: mapCreditReviewApiRow(row, { liveEvidence }),
    });
  } catch (err) {
    console.error('[Approvals] GET /credit-investigations/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load credit review.' });
  }
});

router.patch('/credit-investigations/:id/preferred-due-day', async (req, res) => {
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
      branchId: isUnscoped(user) ? null : user.branchId,
    });
    await client.query('COMMIT');

    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Credit Approvals',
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
    console.error('[Approvals] PATCH /credit-investigations/:id/preferred-due-day error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to set preferred due day.' });
  } finally {
    client.release();
  }
});

router.patch('/credit-investigations/:id', async (req, res) => {
  const client = await req.app.locals.pool.connect();
  try {
    const user = req.currentUser;
    const ciId = Number(req.params.id);
    const {
      status,
      rejection_reason: rejectionReason,
      decision_remarks: decisionRemarks,
      approved_credit_limit: approvedCreditLimit,
      approved_payment_due_day: approvedPaymentDueDay,
      cross_branch_obligations_acknowledged: crossBranchAck,
    } = req.body;

    // Soft gate: Approve requires acknowledgment when linked other-branch records are unsettled.
    // Reject / revision do not require it. We do not hard-block approval forever — only until ack.
    if (status === 'Approved') {
      const scope = branchFilter(user, 'ci', 2);
      const ciRes = await client.query(
        `SELECT ci.ci_id, ci.customer_id, ci.branch_id, ci.status, ci.requested_credit_limit
         FROM credit_investigations ci
         WHERE ci.ci_id = $1 AND ${scope.sql}`,
        [ciId, ...scope.params]
      );
      if (!ciRes.rows.length) {
        return res.status(404).json({ success: false, message: 'Credit review not found.' });
      }
      // BM cannot approve above the org first-limit ceiling; those stay OM escalations.
      if (user.roleSlug === 'branch_manager') {
        const policies = await loadCreditPolicies(client);
        const ceiling = Number(policies.max_first_limit);
        const requested = Number(ciRes.rows[0].requested_credit_limit);
        const approved = approvedCreditLimit != null && approvedCreditLimit !== ''
          ? Number(approvedCreditLimit)
          : requested;
        const limitToApply = Number.isFinite(approved) && approved > 0 ? approved : requested;
        if (Number.isFinite(ceiling) && ceiling > 0
          && Number.isFinite(limitToApply) && limitToApply > ceiling) {
          return res.status(403).json({
            success: false,
            code: 'CI_ESCALATION_REQUIRED',
            message: `This credit limit exceeds the Branch Manager ceiling (₱${ceiling.toLocaleString('en-PH')}). Escalate to Operating Manager.`,
          });
        }
      }
      const consolidated = await buildConsolidatedCreditVerification(client, ciRes.rows[0].customer_id, {
        actorBranchId: isUnscoped(user) ? null : user.branchId,
      });
      if (consolidated?.summary?.requires_acknowledgment && !crossBranchAck) {
        return res.status(400).json({
          success: false,
          code: 'CROSS_BRANCH_ACK_REQUIRED',
          message: 'Linked other-branch customer records have unsettled obligations. Acknowledge them before approving.',
          data: {
            requires_acknowledgment: true,
            summary: consolidated.summary,
            cross_branch_links: consolidated.cross_branch_links,
          },
        });
      }
    }

    await client.query('BEGIN');
    const decided = await applyCreditReviewDecision(client, {
      ciId,
      branchId: isUnscoped(user) ? null : user.branchId,
      reviewerId: user.id,
      status,
      approvedCreditLimit,
      approvedPaymentDueDay,
      rejectionReason,
      decisionRemarks: decisionRemarks || rejectionReason,
    });
    await client.query('COMMIT');

    await notifyCreditInvestigationDecision(req.app.locals.pool, {
      submitterId: decided.submittedBy,
      ciId,
      customerName: decided.customerName,
      status,
      rejectionReason: rejectionReason || null,
    });

    const message = status === 'Approved'
      ? `Credit review approved. Limit set to ₱${Number(decided.approvedLimit || 0).toLocaleString('en-PH', { minimumFractionDigits: 2 })}${decided.approvedPaymentDueDay != null ? ` · due day ${decided.approvedPaymentDueDay}` : ''}.`
      : `Credit review ${String(status).toLowerCase()}.`;

    const auditStatus = status === 'Approved'
      ? AUDIT_STATUS.APPROVED
      : status === 'Rejected'
        ? AUDIT_STATUS.REJECTED
        : AUDIT_STATUS.UPDATED;
    const ackNote = status === 'Approved' && crossBranchAck
      ? ' Cross-branch unsettled obligations were acknowledged before approval.'
      : '';
    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Credit Approvals',
      activity: `Credit ${status}`,
      action: `Credit ${status}`,
      description: `${status} credit investigation #${ciId}${decided.customerName ? ` for ${decided.customerName}` : ''}${status === 'Rejected' && rejectionReason ? `. Reason: ${rejectionReason}` : ''}${status === 'Approved' && decided.approvedLimit != null ? `. Limit set to ₱${Number(decided.approvedLimit).toLocaleString('en-PH', { minimumFractionDigits: 2 })}` : ''}.${ackNote}`,
      status: auditStatus,
      affectedRecord: `credit_investigation:${ciId}`,
      branchId: decided.branchId ?? null,
    });

    return res.status(200).json({
      success: true,
      message,
      data: mapCreditReviewApiRow(decided.row),
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    if (err.status) {
      return res.status(err.status).json({ success: false, message: err.message });
    }
    console.error('[Approvals] PATCH /credit-investigations/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update credit review.' });
  } finally {
    client.release();
  }
});

router.get('/special-collections', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const scope = branchFilter(user, 'scr', 1);

    const result = await pool.query(
      `SELECT scr.request_id, scr.customer_id, scr.branch_id, scr.request_type, scr.amount, scr.notes,
              scr.status, scr.created_at, scr.updated_at,
              c.first_name || ' ' || c.last_name AS customer_name,
              c.customer_code,
              b.name AS branch_name,
              req.full_name AS requested_by_name
       FROM special_collection_requests scr
       JOIN customers c ON c.customer_id = scr.customer_id
       JOIN branches b ON b.id = scr.branch_id
       JOIN users req ON req.id = scr.requested_by
       WHERE ${scope.sql}
       ORDER BY scr.created_at DESC
       LIMIT 200`,
      scope.params
    );

    return res.status(200).json({ success: true, data: result.rows });
  } catch (err) {
    console.error('[Approvals] GET /special-collections error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load special collection requests.' });
  }
});

router.patch('/special-collections/:id', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const requestId = Number(req.params.id);
    const { status } = req.body;
    if (!['Approved', 'Rejected'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status.' });
    }

    const scope = branchFilter(user, 'scr', 4);
    const params = [status, user.id, requestId, ...scope.params];

    const result = await pool.query(
      `UPDATE special_collection_requests scr
       SET status = $1, approved_by = $2, updated_at = CURRENT_TIMESTAMP
       WHERE scr.request_id = $3 AND ${scope.sql}
       RETURNING request_id, status`,
      params
    );

    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Request not found.' });
    }

    await writeAuditFromReq(pool, req, {
      module: 'Approvals',
      activity: `Special Collection ${status}`,
      action: `Special Collection ${status}`,
      description: `${status} special collection request #${requestId}.`,
      status: status === 'Approved' ? AUDIT_STATUS.APPROVED : AUDIT_STATUS.REJECTED,
      affectedRecord: `special_collection:${requestId}`,
    });

    return res.status(200).json({ success: true, message: `Request ${status.toLowerCase()}.`, data: result.rows[0] });
  } catch (err) {
    console.error('[Approvals] PATCH /special-collections/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update request.' });
  }
});

router.get('/sales-invoices', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const scope = branchFilter(user, 'si');
    const result = await pool.query(
      `SELECT
         si.sales_invoices_id,
         si.invoice_number,
         si.customer_id,
         si.sales_agent_id,
         si.branch_id,
         si.total_amount,
         si.original_total_amount,
         si.discount_rate,
         si.discount_amount,
         si.final_obligation,
         si.status,
         si.pay_type,
         si.payment_arrangement,
         si.spot_cash_settlement,
         si.term_months,
         si.monthly_amount,
         si.down_payment,
         si.first_due_date::text AS first_due_date,
         si.original_maturity_date::text AS original_maturity_date,
         si.purchase_bracket,
         si.invoices_date::text AS invoices_date,
         si.due_date::text AS due_date,
         si.notes,
         si.created_at,
         COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), 'Customer') AS customer_name,
         c.customer_code,
         c.contact_phone,
         COALESCE(NULLIF(TRIM(CONCAT_WS(' ', agent.first_name, agent.last_name)), ''), 'Sales Agent') AS sales_agent_name,
         b.name AS branch_name,
         pm.method_name AS payment_method,
         pay.reference_number AS gcash_reference,
         pay.receipt_number AS payment_receipt_number,
         pay.amount::float AS payment_amount,
         CASE
           WHEN pay.payment_proof_image IS NOT NULL AND BTRIM(pay.payment_proof_image) <> '' THEN TRUE
           ELSE FALSE
         END AS has_payment_proof,
         COALESCE(cci.credit_limit, 0)::float AS credit_limit,
         COALESCE(ca.outstanding_balance, 0)::float AS outstanding_balance,
         COALESCE(
           json_agg(
             json_build_object(
               'product_id', p.id,
               'product_name', p.name,
               'sku', p.sku,
               'quantity', sii.quantity,
               'unit_price', sii.unit_price,
               'line_total', sii.line_total
             )
             ORDER BY sii.sales_invoices_items_id
           ) FILTER (WHERE sii.sales_invoices_items_id IS NOT NULL),
           '[]'::json
         ) AS items
       FROM sales_invoices si
       LEFT JOIN customers c ON c.customer_id = si.customer_id
       LEFT JOIN users agent ON agent.id = si.sales_agent_id
       LEFT JOIN branches b ON b.id = si.branch_id
       LEFT JOIN payment_methods pm ON pm.payment_method_id = si.payment_method_id
       LEFT JOIN sales_invoice_items sii ON sii.invoices_id = si.sales_invoices_id
       LEFT JOIN products p ON p.id = sii.product_id
       LEFT JOIN customer_credit_info cci ON cci.customer_id = si.customer_id
       LEFT JOIN customer_activity ca ON ca.customer_id = si.customer_id
       LEFT JOIN LATERAL (
         SELECT cp.reference_number, cp.receipt_number, cp.amount, cp.payment_proof_image
         FROM credit_history ch
         JOIN collection_payment cp ON cp.collectionpayment_id = ch.collection_id
         WHERE ch.sales_id = si.sales_invoices_id
           AND cp.status <> 'Cancelled'
         ORDER BY ch.credit_id DESC
         LIMIT 1
       ) pay ON TRUE
       WHERE si.status = 'Pending Review' AND ${scope.sql}
       GROUP BY si.sales_invoices_id, c.first_name, c.last_name, c.customer_code, c.contact_phone,
                agent.first_name, agent.last_name, b.name, pm.method_name,
                si.pay_type, si.term_months, si.payment_arrangement, si.spot_cash_settlement,
                si.original_total_amount, si.discount_rate, si.discount_amount, si.final_obligation,
                si.monthly_amount, si.down_payment, si.first_due_date, si.original_maturity_date,
                si.purchase_bracket, pay.reference_number, pay.receipt_number, pay.amount,
                pay.payment_proof_image, cci.credit_limit, ca.outstanding_balance
       ORDER BY si.created_at ASC`,
      scope.params
    );
    return res.status(200).json({ success: true, data: result.rows });
  } catch (err) {
    console.error('[Approvals] GET /sales-invoices error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load sales invoices for review.' });
  }
});

router.get('/sales-invoices/:id', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const invoiceId = Number(req.params.id);
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid invoice id.' });
    }
    const scope = branchFilter(user, 'si');
    const params = [...scope.params, invoiceId];
    const idParam = `$${params.length}`;
    const result = await pool.query(
      `SELECT
         si.sales_invoices_id,
         si.invoice_number,
         si.customer_id,
         si.sales_agent_id,
         si.branch_id,
         si.total_amount,
         si.original_total_amount,
         si.discount_rate,
         si.discount_amount,
         si.final_obligation,
         si.status,
         si.pay_type,
         si.payment_arrangement,
         si.spot_cash_settlement,
         si.term_months,
         si.monthly_amount,
         si.down_payment,
         si.first_due_date::text AS first_due_date,
         si.original_maturity_date::text AS original_maturity_date,
         si.purchase_bracket,
         si.invoices_date::text AS invoices_date,
         si.due_date::text AS due_date,
         si.notes,
         si.created_at,
         COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), 'Customer') AS customer_name,
         c.customer_code,
         c.contact_phone,
         COALESCE(NULLIF(TRIM(CONCAT_WS(' ', agent.first_name, agent.last_name)), ''), 'Sales Agent') AS sales_agent_name,
         b.name AS branch_name,
         pm.method_name AS payment_method,
         pay.reference_number AS gcash_reference,
         pay.receipt_number AS payment_receipt_number,
         pay.amount::float AS payment_amount,
         pay.payment_proof_image,
         pay.notes AS payment_notes,
         pay.payment_date::text AS payment_date,
         pay.payment_time::text AS payment_time,
         COALESCE(cci.credit_limit, 0)::float AS credit_limit,
         COALESCE(ca.outstanding_balance, 0)::float AS outstanding_balance,
         COALESCE(
           (
             SELECT json_agg(
               json_build_object(
                 'installment_number', inst.installment_number,
                 'due_date', inst.due_date::text,
                 'scheduled_amount', inst.scheduled_amount
               )
               ORDER BY inst.installment_number
             )
             FROM sales_invoice_installments inst
             WHERE inst.invoice_id = si.sales_invoices_id
           ),
           '[]'::json
         ) AS installment_schedule,
         COALESCE(
           json_agg(
             json_build_object(
               'product_id', p.id,
               'product_name', p.name,
               'sku', p.sku,
               'quantity', sii.quantity,
               'unit_price', sii.unit_price,
               'line_total', sii.line_total
             )
             ORDER BY sii.sales_invoices_items_id
           ) FILTER (WHERE sii.sales_invoices_items_id IS NOT NULL),
           '[]'::json
         ) AS items
       FROM sales_invoices si
       LEFT JOIN customers c ON c.customer_id = si.customer_id
       LEFT JOIN users agent ON agent.id = si.sales_agent_id
       LEFT JOIN branches b ON b.id = si.branch_id
       LEFT JOIN payment_methods pm ON pm.payment_method_id = si.payment_method_id
       LEFT JOIN sales_invoice_items sii ON sii.invoices_id = si.sales_invoices_id
       LEFT JOIN products p ON p.id = sii.product_id
       LEFT JOIN customer_credit_info cci ON cci.customer_id = si.customer_id
       LEFT JOIN customer_activity ca ON ca.customer_id = si.customer_id
       LEFT JOIN LATERAL (
         SELECT cp.reference_number, cp.receipt_number, cp.amount, cp.payment_proof_image,
                cp.notes, cp.payment_date, cp.payment_time
         FROM credit_history ch
         JOIN collection_payment cp ON cp.collectionpayment_id = ch.collection_id
         WHERE ch.sales_id = si.sales_invoices_id
           AND cp.status <> 'Cancelled'
         ORDER BY ch.credit_id DESC
         LIMIT 1
       ) pay ON TRUE
       WHERE si.sales_invoices_id = ${idParam}
         AND si.status = 'Pending Review'
         AND ${scope.sql}
       GROUP BY si.sales_invoices_id, c.first_name, c.last_name, c.customer_code, c.contact_phone,
                agent.first_name, agent.last_name, b.name, pm.method_name,
                pay.reference_number, pay.receipt_number, pay.amount, pay.payment_proof_image,
                pay.notes, pay.payment_date, pay.payment_time,
                cci.credit_limit, ca.outstanding_balance`,
      params
    );
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Invoice not found or not pending review in your branch.' });
    }
    return res.status(200).json({ success: true, data: result.rows[0] });
  } catch (err) {
    console.error('[Approvals] GET /sales-invoices/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load sales invoice detail.' });
  }
});

router.patch('/sales-invoices/:id', async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const invoiceId = Number(req.params.id);
  const status = req.body.status === 'Confirmed' ? 'Confirmed' : req.body.status === 'Cancelled' ? 'Cancelled' : null;
  const reviewNote = String(req.body.review_note || '').trim();

  if (!Number.isInteger(invoiceId) || invoiceId <= 0 || !status) {
    return res.status(400).json({ success: false, message: 'Confirm or cancel a valid invoice.' });
  }
  if (status === 'Cancelled' && !reviewNote) {
    return res.status(400).json({ success: false, message: 'A rejection reason is required.' });
  }

  const client = await pool.connect();
  const stockAlerts = [];
  try {
    await client.query('BEGIN');
    const params = [invoiceId];
    let branchSql = 'TRUE';
    if (!isUnscoped(user)) {
      params.push(user.branchId);
      branchSql = `si.branch_id = $${params.length}`;
    }
    const existing = await client.query(
      `SELECT si.sales_invoices_id, si.invoice_number, si.sales_agent_id, si.branch_id,
              si.customer_id, si.total_amount, si.due_date, si.first_due_date
       FROM sales_invoices si
       WHERE si.sales_invoices_id = $1
         AND si.status = 'Pending Review'
         AND ${branchSql}
       FOR UPDATE`,
      params
    );
    if (!existing.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        success: false,
        message: 'Invoice is not waiting for review in your branch.',
      });
    }
    const invoice = existing.rows[0];

    let reopenedRequest = false;
    if (status === 'Cancelled') {
      const items = await client.query(
        `SELECT product_id, quantity FROM sales_invoice_items WHERE invoices_id = $1 ORDER BY sales_invoices_items_id`,
        [invoiceId]
      );
      for (let index = 0; index < items.rows.length; index += 1) {
        const item = items.rows[index];
        const snapshot = await upsertBranchInventoryStock(client, {
          branchId: invoice.branch_id,
          productId: item.product_id,
          delta: Number(item.quantity),
        });
        stockAlerts.push(snapshot);
        await insertStockMovement(client, {
          performedBy: user.id,
          productId: item.product_id,
          branchId: invoice.branch_id,
          quantity: Number(item.quantity),
          type: 'Sale Reversal',
          movementRef: `REV-${invoice.invoice_number}-${item.product_id}-${index + 1}`,
          movementDate: manilaDateString(),
        });
      }
      const reopened = await client.query(
        `UPDATE purchase_requests
         SET status = 'Confirmed', sales_invoices_id = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE sales_invoices_id = $1`,
        [invoiceId]
      );
      reopenedRequest = reopened.rowCount > 0;
      await reverseCustomerSaleCharge(client, {
        customerId: invoice.customer_id,
        amount: invoice.total_amount,
      });
    }

    const updated = await client.query(
      `UPDATE sales_invoices
       SET status = $1,
           reviewed_by = $2,
           reviewed_at = CURRENT_TIMESTAMP,
           review_note = $3
       WHERE sales_invoices_id = $4
       RETURNING sales_invoices_id, invoice_number, status`,
      [status, user.id, reviewNote || null, invoiceId]
    );

    await client.query('COMMIT');
    await publishStockAlerts(pool, stockAlerts);
    await notifyInvoiceReviewDecision(pool, {
      salesAgentId: invoice.sales_agent_id,
      invoiceId,
      invoiceNumber: invoice.invoice_number,
      status,
      reviewNote,
      reopenedRequest,
    });
    if (status === 'Confirmed') {
      await notifyCustomerInvoiceConfirmed(pool, {
        customerId: invoice.customer_id,
        invoiceNumber: invoice.invoice_number,
        amount: invoice.total_amount,
        dueDate: invoice.due_date || invoice.first_due_date,
      });
    }

    await writeAuditFromReq(pool, req, {
      module: 'Approvals',
      activity: status === 'Confirmed' ? 'Approve Invoice' : 'Reject Invoice',
      action: status === 'Confirmed' ? 'Approve Invoice' : 'Reject Invoice',
      description: status === 'Confirmed'
        ? `Approved sales invoice ${invoice.invoice_number}.`
        : `Rejected sales invoice ${invoice.invoice_number}${reviewNote ? `. Reason: ${reviewNote}` : ''}.`,
      status: status === 'Confirmed' ? AUDIT_STATUS.APPROVED : AUDIT_STATUS.REJECTED,
      affectedRecord: `invoice:${invoiceId}`,
      branchId: invoice.branch_id,
    });

    return res.status(200).json({
      success: true,
      message: status === 'Confirmed'
        ? `Invoice ${invoice.invoice_number} confirmed.`
        : `Invoice ${invoice.invoice_number} rejected. Stock and the unpaid balance were returned.`,
      data: updated.rows[0],
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* transaction already finished */ }
    console.error('[Approvals] PATCH /sales-invoices/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to review the invoice.' });
  } finally {
    client.release();
  }
});

router.get('/collections', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const status = req.query.status === 'Completed' ? 'Completed' : 'Pending';
    const scope = branchFilter(user, 'cp');
    const params = [...scope.params, status];
    const statusIndex = params.length;
    const result = await pool.query(
      `SELECT
         cp.collectionpayment_id,
         cp.receipt_number,
         cp.amount,
         cp.status,
         cp.payment_date::text AS payment_date,
         cp.notes,
         cp.review_note,
         cp.reference_number,
         cp.customer_id,
         cp.created_at,
         COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), 'Customer') AS customer_name,
         COALESCE(NULLIF(TRIM(CONCAT_WS(' ', collector.first_name, collector.last_name)), ''), 'Collector') AS collector_name,
         b.name AS branch_name,
         COALESCE(pm.method_name, 'Cash') AS payment_method
       FROM collection_payment cp
       LEFT JOIN customers c ON c.customer_id = cp.customer_id
       LEFT JOIN users collector ON collector.id = cp.collector_id
       LEFT JOIN branches b ON b.id = cp.branch_id
       LEFT JOIN payment_methods pm ON pm.payment_method_id = cp.payment_method_id
       WHERE ${scope.sql}
         AND cp.status = $${statusIndex}
       ORDER BY cp.created_at ASC
       LIMIT 100`,
      params
    );
    return res.status(200).json({ success: true, data: result.rows });
  } catch (err) {
    console.error('[Approvals] GET /collections error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load collections for review.' });
  }
});

router.patch('/collections/:id', async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const paymentId = Number(req.params.id);
  const action = req.body.action === 'confirm' || req.body.action === 'reject' || req.body.action === 'reverse'
    ? req.body.action
    : null;
  const reviewNote = String(req.body.review_note || '').trim();
  if (!Number.isInteger(paymentId) || paymentId <= 0 || !action) {
    return res.status(400).json({ success: false, message: 'Confirm, reject, or reverse a valid collection.' });
  }
  if (action === 'reverse' && !ROLE_SETS.collectionReverse.includes(user.roleSlug)) {
    return res.status(403).json({ success: false, message: 'Only a Super Admin can reverse a collection.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const scopedBranchId = isUnscoped(user) ? null : user.branchId;
    let result;
    if (action === 'confirm') {
      result = await confirmCollectionPayment(client, user, paymentId, scopedBranchId, reviewNote, req.ip);
    } else if (action === 'reject') {
      result = await rejectCollectionPayment(client, user, paymentId, scopedBranchId, reviewNote, req.ip);
    } else {
      result = await reverseCollectionPayment(client, user, paymentId, scopedBranchId, reviewNote, req.ip);
    }
    await client.query('COMMIT');
    if (action === 'confirm' && result.remainingBalance === 0) {
      await clearOverdueDedup(pool, result.customerId);
    }
    if (action === 'confirm' || action === 'reverse') await notifyOverdueAccounts(pool);
    await notifyCustomerPaymentEvent(pool, {
      customerId: result.customerId,
      receiptNumber: result.payment.receipt_number,
      amount: result.payment.amount,
      kind: action === 'confirm' ? 'confirmed' : action === 'reject' ? 'rejected' : 'reversed',
      reason: reviewNote,
    });
    const message = action === 'confirm'
      ? `Collection ${result.payment.receipt_number} confirmed. The balance is updated.`
      : action === 'reject'
        ? `Collection ${result.payment.receipt_number} rejected. The balance was left unchanged.`
        : `Collection ${result.payment.receipt_number} reversed. The amount was returned to the balance.`;
    return res.status(200).json({ success: true, message, data: result.payment });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* transaction already finished */ }
    if (err.status || err.conflict) {
      return res.status(err.status || 409).json({ success: false, message: err.message });
    }
    console.error('[Approvals] PATCH /collections/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to review the collection.' });
  } finally {
    client.release();
  }
});

router.get('/customer-change-requests', async (req, res) => {
  try {
    const scope = branchFilter(req.currentUser, 'r');
    const result = await req.app.locals.pool.query(
      `SELECT r.request_id, r.customer_id, r.branch_id, r.status, r.change_type,
              r.proposed_json, r.original_json, r.reason, r.created_at,
              COALESCE(NULLIF(TRIM(u.full_name), ''), CONCAT_WS(' ', u.first_name, u.last_name)) AS requester_name,
              CONCAT_WS(' ', c.first_name, c.last_name) AS customer_name, c.customer_code
       FROM customer_change_requests r
       JOIN customers c ON c.customer_id = r.customer_id
       LEFT JOIN users u ON u.id = r.requested_by
       WHERE ${scope.sql}
         AND ($${scope.params.length + 1} = 'All' OR r.status = $${scope.params.length + 1})
       ORDER BY CASE WHEN r.status = 'Pending' THEN 0 ELSE 1 END, r.created_at ASC`,
      [...scope.params, String(req.query.status || 'Pending')]
    );
    return res.status(200).json({ success: true, data: result.rows });
  } catch (err) {
    console.error('[Approvals] GET /customer-change-requests error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load customer change requests.' });
  }
});

router.get('/customer-change-requests/:id', async (req, res) => {
  try {
    const scope = branchFilter(req.currentUser, 'r', 2);
    const result = await req.app.locals.pool.query(
      `SELECT r.*, CONCAT_WS(' ', c.first_name, c.last_name) AS customer_name, c.customer_code,
              COALESCE(NULLIF(TRIM(u.full_name), ''), CONCAT_WS(' ', u.first_name, u.last_name)) AS requester_name
       FROM customer_change_requests r
       JOIN customers c ON c.customer_id = r.customer_id
       LEFT JOIN users u ON u.id = r.requested_by
       WHERE r.request_id = $1 AND ${scope.sql}`,
      [Number(req.params.id), ...scope.params]
    );
    if (!result.rows.length) return res.status(404).json({ success: false, message: 'Customer change request not found.' });
    return res.status(200).json({ success: true, data: result.rows[0] });
  } catch (err) {
    console.error('[Approvals] GET /customer-change-requests/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load customer change request.' });
  }
});

router.patch('/customer-change-requests/:id', async (req, res) => {
  const client = await req.app.locals.pool.connect();
  try {
    const requestId = Number(req.params.id);
    const decision = String(req.body?.status || '').trim();
    const remarks = String(req.body?.decision_remarks || '').trim();
    if (!['Approved', 'Rejected'].includes(decision)) {
      return res.status(400).json({ success: false, message: 'Status must be Approved or Rejected.' });
    }
    if (decision === 'Rejected' && !remarks) {
      return res.status(400).json({ success: false, message: 'Rejection remarks are required.' });
    }

    await client.query('BEGIN');
    const scope = branchFilter(req.currentUser, 'r', 2);
    const loaded = await client.query(
      `SELECT r.*, c.branch_id
       FROM customer_change_requests r
       JOIN customers c ON c.customer_id = r.customer_id
       WHERE r.request_id = $1 AND ${scope.sql}
       FOR UPDATE`,
      [requestId, ...scope.params]
    );
    if (!loaded.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Customer change request not found.' });
    }
    const request = loaded.rows[0];
    if (request.status !== 'Pending') {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, message: 'This request has already been decided.' });
    }

    if (decision === 'Approved') {
      const allowed = new Set([
        'first_name', 'middle_name', 'last_name', 'mothers_maiden_name', 'civil_status',
        'customer_type', 'business_name', 'registration_profile_json', 'address',
        'address_region', 'address_province', 'address_city', 'address_barangay',
        'address_street', 'address_zip', 'latitude', 'longitude', 'contact_phone',
        'contact_person_fname', 'contact_person_mname', 'contact_person_lname',
        'contact_person_phone', 'contact_person_relationship',
        'secondary_contact_fname', 'secondary_contact_lname', 'secondary_contact_phone',
        'secondary_contact_relationship', 'territory_id',
      ]);
      const patch = request.proposed_json || {};
      const entries = Object.entries(patch).filter(([key]) => allowed.has(key));
      if (entries.length) {
        const values = [];
        const clauses = entries.map(([key, value], index) => {
          values.push(value);
          return `${key} = $${index + 1}`;
        });
        values.push(request.customer_id);
        await client.query(
          `UPDATE customers SET ${clauses.join(', ')}, updated_at = CURRENT_TIMESTAMP
           WHERE customer_id = $${values.length}`,
          values
        );
      }
    }

    const updated = await client.query(
      `UPDATE customer_change_requests
       SET status = $1, decision_remarks = $2, decided_by = $3, decided_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE request_id = $4
       RETURNING *`,
      [decision, remarks || null, req.currentUser.id, requestId]
    );
    await client.query('COMMIT');

    if (decision === 'Approved') {
      const patch = request.proposed_json || {};
      const addressChanged = ['address', 'address_region', 'address_province', 'address_city', 'address_barangay', 'address_street', 'address_zip']
        .some((key) => patch[key] !== undefined);
      const coordsProvided = patch.latitude !== undefined || patch.longitude !== undefined;
      if (addressChanged && !coordsProvided) {
        try {
          await persistCustomerGeocode(req.app.locals.pool, request.customer_id, { clearOnFail: false });
        } catch (geoError) {
          console.error('[Approvals] customer address geocode failed:', geoError.message);
        }
      }
    }

    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Customer Management',
      activity: `${decision} Customer Change`,
      action: `${decision} Customer Change`,
      description: `${decision} customer change request #${requestId}.`,
      status: decision === 'Approved' ? AUDIT_STATUS.APPROVED : AUDIT_STATUS.REJECTED,
      affectedRecord: `customer_change_request:${requestId}`,
    });
    return res.status(200).json({ success: true, message: `Customer change ${decision.toLowerCase()}.`, data: updated.rows[0] });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* transaction already ended */ }
    console.error('[Approvals] PATCH /customer-change-requests/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to decide customer change request.' });
  } finally {
    client.release();
  }
});

router.get('/center-summary', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const scopeCi = branchFilter(user, 'ci');
    const scopeInv = branchFilter(user, 'si');
    const scopePay = branchFilter(user, 'cp');
    const branchParams = isUnscoped(user) ? [] : [user.branchId];

    const [ciPending, transfersPending, invoicesPending, collectionsPending, restocksPending, countsPending, customerChangesPending, identityPending, branchTransfersPendingOm] =
      await Promise.all([
        pool.query(
          `SELECT COUNT(*)::int AS count
           FROM credit_investigations ci
           WHERE ci.status IN ('Pending', 'Revision Requested') AND ${scopeCi.sql}`,
          scopeCi.params
        ),
        pool.query(
          `SELECT COUNT(*)::int AS count FROM inventory_transfers it
           WHERE it.status IN ('Pending Approval', 'Submitted')
           ${isUnscoped(user) ? '' : 'AND (it.source_branch_id = $1 OR it.destination_branch_id = $1)'}`,
          branchParams
        ),
        pool.query(
          `SELECT COUNT(*)::int AS count
           FROM sales_invoices si
           WHERE si.status = 'Pending Review' AND ${scopeInv.sql}`,
          scopeInv.params
        ),
        pool.query(
          `SELECT COUNT(*)::int AS count
           FROM collection_payment cp
           WHERE cp.status = 'Pending' AND ${scopePay.sql}`,
          scopePay.params
        ),
        pool.query(
          `SELECT COUNT(*)::int AS count FROM restock_headers h
           WHERE h.status = 'Pending Approval'
           ${isUnscoped(user) ? '' : 'AND h.branch_id = $1'}`,
          branchParams
        ),
        pool.query(
          `SELECT COUNT(*)::int AS count FROM stock_count_headers h
           WHERE h.status = 'Pending Approval'
           ${isUnscoped(user) ? '' : 'AND h.branch_id = $1'}`,
          branchParams
        ),
        pool.query(
          `SELECT COUNT(*)::int AS count FROM customer_change_requests r
           WHERE r.status = 'Pending' AND ${branchFilter(user, 'r').sql}`,
          branchFilter(user, 'r').params
        ),
        pool.query(
          `SELECT COUNT(*)::int AS count FROM customers c
           WHERE c.status = 'Pending Identity Review'
           ${isUnscoped(user) ? '' : 'AND c.branch_id = $1'}`,
          branchParams
        ),
        pool.query(
          `SELECT COUNT(*)::int AS count
           FROM customer_branch_transfers cbt
           WHERE cbt.status = 'Pending OM'
           ${isUnscoped(user) ? '' : 'AND (cbt.source_branch_id = $1 OR cbt.target_branch_id = $1)'}`,
          branchParams
        ),
      ]);

    const ci_pending = ciPending.rows[0]?.count || 0;
    const transfers_pending = transfersPending.rows[0]?.count || 0;
    const invoices_pending = invoicesPending.rows[0]?.count || 0;
    const collections_pending = collectionsPending.rows[0]?.count || 0;
    const restocks_pending = restocksPending.rows[0]?.count || 0;
    const stock_counts_pending = countsPending.rows[0]?.count || 0;
    const customer_changes_pending = customerChangesPending.rows[0]?.count || 0;
    const identity_pending = identityPending.rows[0]?.count || 0;
    const branch_transfers_pending_om = branchTransfersPendingOm.rows[0]?.count || 0;

    return res.status(200).json({
      success: true,
      data: {
        collections_pending,
        invoices_pending,
        transfers_pending,
        restocks_pending,
        stock_counts_pending,
        customer_changes_pending,
        identity_pending,
        ci_pending,
        branch_transfers_pending_om,
        ...(isUnscoped(user) ? { approval_deadlines: await loadApprovalDeadlines(pool) } : {}),
        needs_action:
          collections_pending
          + invoices_pending
          + transfers_pending
          + restocks_pending
          + stock_counts_pending
          + customer_changes_pending
          + identity_pending
          + ci_pending
          + branch_transfers_pending_om,
      },
    });
  } catch (err) {
    console.error('[Approvals] GET /center-summary error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load approval summary.' });
  }
});

// ── Restock approvals ─────────────────────────────────────────────────────────

router.get('/restocks', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const params = [];
    const conditions = [`h.status = 'Pending Approval'`];
    if (!isUnscoped(user)) {
      params.push(user.branchId);
      conditions.push(`h.branch_id = $${params.length}`);
    }
    const result = await pool.query(
      `SELECT
         h.restock_id, h.restock_ref, h.delivery_ref, h.received_date, h.notes, h.status,
         h.branch_id, h.supplier_id, h.recorded_by, h.submitted_by, h.submitted_at, h.created_at,
         b.name AS branch_name, s.supplier_name,
         COALESCE(rec.full_name, sub.full_name) AS recorded_by_name,
         sub.full_name AS submitted_by_name,
         COALESCE(agg.line_count, 0)::int AS line_count,
         COALESCE(agg.total_quantity, 0)::int AS total_quantity,
         COALESCE(agg.total_quantity, 0)::int AS quantity,
         CASE
           WHEN COALESCE(agg.line_count, 0) <= 1 THEN agg.first_product_name
           ELSE agg.first_product_name || ' +' || (agg.line_count - 1)::text || ' more'
         END AS product_name
       FROM restock_headers h
       JOIN branches b ON b.id = h.branch_id
       JOIN suppliers s ON s.suppliers_id = h.supplier_id
       LEFT JOIN users rec ON rec.id = h.recorded_by
       LEFT JOIN users sub ON sub.id = COALESCE(h.submitted_by, h.recorded_by)
       LEFT JOIN LATERAL (
         SELECT
           COUNT(*)::int AS line_count,
           COALESCE(SUM(l.quantity), 0)::int AS total_quantity,
           (ARRAY_AGG(p.name ORDER BY p.name))[1] AS first_product_name
         FROM restock_lines l
         JOIN products p ON p.id = l.product_id
         WHERE l.restock_id = h.restock_id
       ) agg ON TRUE
       WHERE ${conditions.join(' AND ')}
       ORDER BY h.submitted_at ASC NULLS FIRST, h.created_at ASC
       LIMIT 200`,
      params
    );
    return res.status(200).json({ success: true, data: result.rows });
  } catch (err) {
    console.error('[Approvals] GET /restocks error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load restock approvals.' });
  }
});

router.get('/restocks/:id', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const restockId = Number(req.params.id);
    const params = [restockId];
    let branchSql = '';
    if (!isUnscoped(user)) {
      branchSql = ' AND h.branch_id = $2';
      params.push(user.branchId);
    }
    const header = await pool.query(
      `SELECT h.*, b.name AS branch_name, s.supplier_name,
              rec.full_name AS recorded_by_name,
              sub.full_name AS submitted_by_name,
              appr.full_name AS approved_by_name,
              comp.full_name AS completed_by_name
       FROM restock_headers h
       JOIN branches b ON b.id = h.branch_id
       JOIN suppliers s ON s.suppliers_id = h.supplier_id
       LEFT JOIN users rec ON rec.id = h.recorded_by
       LEFT JOIN users sub ON sub.id = COALESCE(h.submitted_by, h.recorded_by)
       LEFT JOIN users appr ON appr.id = h.approved_by
       LEFT JOIN users comp ON comp.id = h.completed_by
       WHERE h.restock_id = $1${branchSql}`,
      params
    );
    if (!header.rows.length) {
      return res.status(404).json({ success: false, message: 'Restock not found.' });
    }
    const lines = await loadRestockLines(pool, restockId);
    const summary = summarizeLines(lines);
    return res.status(200).json({
      success: true,
      data: { ...header.rows[0], ...summary, lines },
    });
  } catch (err) {
    console.error('[Approvals] GET /restocks/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load restock.' });
  }
});

router.patch('/restocks/:id', async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const restockId = Number(req.params.id);
  const decision = String(req.body.status || req.body.decision || '').trim();
  const reason = String(req.body.decision_remarks || req.body.reason || req.body.approval_info || '').trim();

  if (!['Approved', 'Rejected', 'Posted'].includes(decision)) {
    return res.status(400).json({ success: false, message: 'status must be Approved or Rejected.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      `SELECT * FROM restock_headers WHERE restock_id = $1 FOR UPDATE`,
      [restockId]
    );
    if (!existing.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Restock not found.' });
    }
    const row = existing.rows[0];
    if (!isUnscoped(user) && Number(row.branch_id) !== Number(user.branchId)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ success: false, message: 'Restock is outside your branch.' });
    }
    if (row.status === 'Posted') {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'Restock is already posted.' });
    }
    if (row.status !== 'Pending Approval') {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: `Cannot decide restock in status ${row.status}.`,
      });
    }

    const submitterId = row.submitted_by || row.recorded_by;
    if (submitterId && Number(submitterId) === Number(user.id) && user.roleSlug !== 'super_admin') {
      await client.query('ROLLBACK');
      return res.status(403).json({
        success: false,
        message: 'You cannot approve a restock you submitted.',
      });
    }

    if (decision === 'Rejected') {
      if (!reason) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'Rejection reason is required.' });
      }
      const updated = await client.query(
        `UPDATE restock_headers
         SET status = 'Rejected',
             approved_by = $1,
             approved_at = CURRENT_TIMESTAMP,
             decision_remarks = $2,
             updated_at = CURRENT_TIMESTAMP
         WHERE restock_id = $3
         RETURNING *`,
        [user.id, reason, restockId]
      );
      await client.query('COMMIT');
      await notifyRestockDecision(pool, {
        submitterId,
        restockId,
        restockRef: row.restock_ref,
        status: 'Rejected',
        rejectionReason: reason,
      });
      await logWarehouseAudit(pool, user.id, 'Restock rejected', row.restock_ref, req.ip, {
        branchId: row.branch_id,
        affectedRecord: `restock:${restockId}`,
      });
      await writeAuditFromReq(pool, req, {
        module: 'Approvals',
        activity: 'Restock rejected',
        action: 'Restock rejected',
        description: `Rejected restock ${row.restock_ref}. Reason: ${reason}`,
        status: AUDIT_STATUS.REJECTED,
        affectedRecord: `restock:${restockId}`,
        branchId: row.branch_id,
      });
      return res.status(200).json({
        success: true,
        message: 'Restock rejected. No stock changes were made.',
        data: updated.rows[0],
      });
    }

    const lines = await loadRestockLines(client, restockId);
    if (!lines.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'Restock has no product lines.' });
    }

    const snapshots = await postRestockStock(client, {
      restockRef: row.restock_ref,
      deliveryRef: row.delivery_ref,
      branchId: row.branch_id,
      supplierId: row.supplier_id,
      receivedDate: row.received_date || manilaToday(),
      postedBy: user.id,
      lines,
    });

    const updated = await client.query(
      `UPDATE restock_headers
       SET status = 'Posted',
           approved_by = $1,
           approved_at = CURRENT_TIMESTAMP,
           posted_by = $1,
           posted_at = CURRENT_TIMESTAMP,
           decision_remarks = $2,
           updated_at = CURRENT_TIMESTAMP
       WHERE restock_id = $3
       RETURNING *`,
      [user.id, reason || null, restockId]
    );
    await client.query('COMMIT');
    if (snapshots.length) await publishStockAlerts(pool, snapshots);

    const summary = summarizeLines(lines);
    await notifyRestockDecision(pool, {
      submitterId,
      restockId,
      restockRef: row.restock_ref,
      status: 'Posted',
    });
    await notifyRestockRecorded(pool, {
      userId: submitterId,
      restockId,
      restockRef: row.restock_ref,
      deliveryRef: row.delivery_ref,
      lineCount: summary.line_count,
      totalQuantity: summary.total_quantity,
    });
    await logWarehouseAudit(
      pool,
      user.id,
      'Restock approved & posted',
      `${row.restock_ref}: +${summary.total_quantity} units`,
      req.ip,
      { branchId: row.branch_id, affectedRecord: `restock:${restockId}` }
    );
    await writeAuditFromReq(pool, req, {
      module: 'Approvals',
      activity: 'Restock approved & posted',
      action: 'Restock approved & posted',
      description: `Approved and posted restock ${row.restock_ref}: ${summary.line_count} lines, +${summary.total_quantity} units.`,
      status: AUDIT_STATUS.APPROVED,
      affectedRecord: `restock:${restockId}`,
      branchId: row.branch_id,
    });

    return res.status(200).json({
      success: true,
      message: 'Restock approved and stock posted.',
      data: { ...updated.rows[0], ...summary, lines },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Approvals] PATCH /restocks/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to decide restock.' });
  } finally {
    client.release();
  }
});

// ── Stock count approvals ─────────────────────────────────────────────────────

router.get('/stock-counts', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const params = [];
    const conditions = [`h.status = 'Pending Approval'`];
    if (!isUnscoped(user)) {
      params.push(user.branchId);
      conditions.push(`h.branch_id = $${params.length}`);
    }
    const result = await pool.query(
      `SELECT
         h.count_id, h.count_ref, h.branch_id, h.counted_by, h.notes, h.status, h.created_at,
         b.name AS branch_name, u.full_name AS counted_by_name,
         COALESCE(agg.line_count, 0)::int AS line_count,
         COALESCE(agg.discrepancy_count, 0)::int AS discrepancy_count
       FROM stock_count_headers h
       JOIN branches b ON b.id = h.branch_id
       LEFT JOIN users u ON u.id = h.counted_by
       LEFT JOIN LATERAL (
         SELECT
           COUNT(*)::int AS line_count,
           COUNT(*) FILTER (WHERE l.variance <> 0)::int AS discrepancy_count
         FROM stock_count_lines l
         WHERE l.count_id = h.count_id
       ) agg ON TRUE
       WHERE ${conditions.join(' AND ')}
       ORDER BY h.created_at ASC
       LIMIT 200`,
      params
    );
    return res.status(200).json({ success: true, data: result.rows });
  } catch (err) {
    console.error('[Approvals] GET /stock-counts error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load stock count approvals.' });
  }
});

router.get('/stock-counts/:id', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const countId = Number(req.params.id);
    const params = [countId];
    let branchSql = '';
    if (!isUnscoped(user)) {
      branchSql = ' AND h.branch_id = $2';
      params.push(user.branchId);
    }
    const header = await pool.query(
      `SELECT h.*, b.name AS branch_name, u.full_name AS counted_by_name
       FROM stock_count_headers h
       JOIN branches b ON b.id = h.branch_id
       LEFT JOIN users u ON u.id = h.counted_by
       WHERE h.count_id = $1${branchSql}`,
      params
    );
    if (!header.rows.length) {
      return res.status(404).json({ success: false, message: 'Stock count not found.' });
    }
    const lines = await pool.query(
      `SELECT l.*, p.name AS product_name, p.sku
       FROM stock_count_lines l
       JOIN products p ON p.id = l.product_id
       WHERE l.count_id = $1
       ORDER BY p.name`,
      [countId]
    );
    const discrepancyCount = lines.rows.filter((l) => Number(l.variance) !== 0).length;
    return res.status(200).json({
      success: true,
      data: {
        ...header.rows[0],
        line_count: lines.rows.length,
        discrepancy_count: discrepancyCount,
        lines: lines.rows,
      },
    });
  } catch (err) {
    console.error('[Approvals] GET /stock-counts/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load stock count.' });
  }
});

router.patch('/stock-counts/:id', async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const countId = Number(req.params.id);
  const decision = String(req.body.status || req.body.decision || '').trim();
  const reason = String(req.body.decision_remarks || req.body.reason || req.body.approval_info || '').trim();

  if (!['Approved', 'Rejected', 'Completed'].includes(decision)) {
    return res.status(400).json({ success: false, message: 'status must be Approved or Rejected.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      `SELECT * FROM stock_count_headers WHERE count_id = $1 FOR UPDATE`,
      [countId]
    );
    if (!existing.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Stock count not found.' });
    }
    const row = existing.rows[0];
    if (!isUnscoped(user) && Number(row.branch_id) !== Number(user.branchId)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ success: false, message: 'Stock count is outside your branch.' });
    }
    if (row.status === 'Completed') {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'Stock count is already completed.' });
    }
    if (row.status !== 'Pending Approval') {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: `Cannot decide stock count in status ${row.status}.`,
      });
    }
    if (row.counted_by && Number(row.counted_by) === Number(user.id) && user.roleSlug !== 'super_admin') {
      await client.query('ROLLBACK');
      return res.status(403).json({
        success: false,
        message: 'You cannot approve a stock count you submitted.',
      });
    }

    if (decision === 'Rejected') {
      if (!reason) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'Rejection reason is required.' });
      }
      const updated = await client.query(
        `UPDATE stock_count_headers
         SET status = 'Rejected',
             approved_by = $1,
             approved_at = CURRENT_TIMESTAMP,
             decision_remarks = $2,
             updated_at = CURRENT_TIMESTAMP
         WHERE count_id = $3
         RETURNING *`,
        [user.id, reason, countId]
      );
      await client.query('COMMIT');
      await notifyStockCountDecision(pool, {
        submitterId: row.counted_by,
        countId,
        countRef: row.count_ref,
        status: 'Rejected',
        rejectionReason: reason,
      });
      try {
        const { resolveAlertsBySourceKey } = await import('../lib/operationalAlerts.js');
        await resolveAlertsBySourceKey(pool, `stock_count:${countId}`, {
          resolvedBy: user.id,
          resolutionNote: `Stock count rejected. ${reason || ''}`.trim(),
        });
      } catch (alertErr) {
        console.error('[Approvals] stock count alert resolve:', alertErr.message);
      }
      await logWarehouseAudit(pool, user.id, 'Stock count rejected', row.count_ref, req.ip);
      return res.status(200).json({
        success: true,
        message: 'Stock count rejected. No inventory adjustments were made.',
        data: updated.rows[0],
      });
    }

    const linesRes = await client.query(
      `SELECT l.*, bi.reorder_level
       FROM stock_count_lines l
       LEFT JOIN branch_inventory bi
         ON bi.branch_id = $2 AND bi.product_id = l.product_id
       WHERE l.count_id = $1`,
      [countId, row.branch_id]
    );
    const lines = linesRes.rows.map((l) => ({
      ...l,
      reorder_level: l.reorder_level,
    }));
    const snapshots = await postStockCountAdjustments(client, {
      countRef: row.count_ref,
      branchId: row.branch_id,
      postedBy: user.id,
      lines,
    });

    const updated = await client.query(
      `UPDATE stock_count_headers
       SET status = 'Completed',
           approved_by = $1,
           approved_at = CURRENT_TIMESTAMP,
           decision_remarks = $2,
           updated_at = CURRENT_TIMESTAMP
       WHERE count_id = $3
       RETURNING *`,
      [user.id, reason || null, countId]
    );
    await client.query('COMMIT');
    if (snapshots.length) await publishStockAlerts(pool, snapshots);

    await notifyStockCountDecision(pool, {
      submitterId: row.counted_by,
      countId,
      countRef: row.count_ref,
      status: 'Completed',
    });
    try {
      const { resolveAlertsBySourceKey } = await import('../lib/operationalAlerts.js');
      await resolveAlertsBySourceKey(pool, `stock_count:${countId}`, {
        resolvedBy: user.id,
        resolutionNote: 'Stock count approved; inventory adjustments posted.',
      });
    } catch (alertErr) {
      console.error('[Approvals] stock count alert resolve:', alertErr.message);
    }
    await logWarehouseAudit(
      pool,
      user.id,
      'Stock count approved',
      `${row.count_ref}: ${snapshots.length} adjustment(s)`,
      req.ip
    );

    return res.status(200).json({
      success: true,
      message: 'Stock count approved and inventory adjustments posted.',
      data: updated.rows[0],
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Approvals] PATCH /stock-counts/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to decide stock count.' });
  } finally {
    client.release();
  }
});

// ── Credit recommendations (proactive candidates — not formal CI) ─────────────

router.post('/credit-recommendations/evaluate', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const branchId = isUnscoped(user)
      ? (req.body?.branch_id != null ? Number(req.body.branch_id) : user.branchId)
      : user.branchId;
    if (branchId == null) {
      return res.status(400).json({ success: false, message: 'branch_id is required.' });
    }
    if (!isUnscoped(user) && Number(branchId) !== Number(user.branchId)) {
      return res.status(403).json({ success: false, message: 'Cannot evaluate another branch.' });
    }
    const result = await evaluateBranchCreditRecommendations(pool, {
      branchId,
      limit: req.body?.limit || 200,
    });
    await writeAuditFromReq(pool, req, {
      module: 'Credit Approvals',
      activity: 'Evaluate Credit Recommendations',
      action: 'Evaluate Credit Recommendations',
      description: `Evaluated branch #${branchId} credit recommendations (created ${result.created}, refreshed ${result.refreshed}).`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `branch:${branchId}`,
    });
    return res.status(200).json({ success: true, data: result });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ success: false, message: err.message });
    console.error('[Approvals] POST /credit-recommendations/evaluate error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to evaluate recommendations.' });
  }
});

router.get('/credit-recommendations', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const user = req.currentUser;
    const branchId = isUnscoped(user)
      ? (req.query.branch_id ? Number(req.query.branch_id) : null)
      : user.branchId;
    const result = await listCreditRecommendations(pool, {
      branchId,
      status: req.query.status || null,
      recommendationType: req.query.recommendation_type || null,
      riskLevel: req.query.risk_level || null,
      search: req.query.search || null,
      page: req.query.page,
      limit: req.query.limit,
    });
    return res.status(200).json({
      success: true,
      data: result.rows,
      pagination: {
        total: result.total,
        page: Number(req.query.page) || 1,
        limit: Number(req.query.limit) || 25,
        totalPages: Math.ceil(result.total / (Number(req.query.limit) || 25)) || 0,
      },
    });
  } catch (err) {
    console.error('[Approvals] GET /credit-recommendations error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load recommendations.' });
  }
});

router.patch('/credit-recommendations/:id', async (req, res) => {
  const client = await req.app.locals.pool.connect();
  try {
    const user = req.currentUser;
    const recommendationId = Number(req.params.id);
    const status = String(req.body?.status || '').trim();
    await client.query('BEGIN');
    const row = await updateRecommendationStatus(client, {
      recommendationId,
      branchId: isUnscoped(user) ? null : user.branchId,
      status,
      dismissedReason: req.body?.dismissed_reason || req.body?.reason || null,
      actorId: user.id,
    });
    await client.query('COMMIT');
    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Credit Approvals',
      activity: `Credit Recommendation ${status}`,
      action: `Credit Recommendation ${status}`,
      description: `Updated recommendation #${recommendationId} to ${status}.`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `credit_recommendation:${recommendationId}`,
    });
    return res.status(200).json({ success: true, data: row });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    if (err.status) return res.status(err.status).json({ success: false, message: err.message });
    console.error('[Approvals] PATCH /credit-recommendations/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update recommendation.' });
  } finally {
    client.release();
  }
});

router.post('/credit-recommendations/:id/convert', async (req, res) => {
  const client = await req.app.locals.pool.connect();
  try {
    const user = req.currentUser;
    const recommendationId = Number(req.params.id);
    await client.query('BEGIN');
    const creditProfile = req.body?.credit_profile && typeof req.body.credit_profile === 'object'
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
      branchId: isUnscoped(user) ? null : user.branchId,
      submittedBy: user.id,
      requestReason: req.body?.request_reason || null,
      requestedCreditLimit: req.body?.requested_credit_limit || null,
      requestedPaymentDueDay: req.body?.requested_payment_due_day || null,
      requestRemarks: req.body?.request_remarks || null,
      creditProfile,
      creditConsent,
    });
    await client.query('COMMIT');

    const customerName = converted.created.evidence?.customer?.name || 'Customer';
    await notifyCreditInvestigationSubmitted(req.app.locals.pool, {
      branchId: converted.recommendation.branch_id,
      ciId: converted.created.row.ci_id,
      customerName,
      submitterName: user.fullName || user.email || 'Branch Manager',
    });
    const consentVersion = converted.created.row.credit_consent_version || creditConsent.version;
    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Credit Approvals',
      activity: 'Convert Credit Recommendation',
      action: 'Convert Credit Recommendation',
      description: `Converted recommendation #${recommendationId} into CI #${converted.created.row.ci_id} for ${customerName} (credit consent ${consentVersion}).`,
      status: AUDIT_STATUS.CREATED,
      affectedRecord: `credit_investigation:${converted.created.row.ci_id}`,
    });

    return res.status(201).json({
      success: true,
      message: 'Recommendation converted into a formal credit investigation.',
      data: {
        recommendation_id: recommendationId,
        ci_id: converted.created.row.ci_id,
        review: mapCreditReviewApiRow({
          ...converted.created.row,
          customer_id: converted.recommendation.customer_id,
        }),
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
    if (err.status) return res.status(err.status).json({ success: false, message: err.message });
    console.error('[Approvals] POST /credit-recommendations/:id/convert error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to convert recommendation.' });
  } finally {
    client.release();
  }
});

export default router;
