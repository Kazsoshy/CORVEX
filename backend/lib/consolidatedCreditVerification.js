/**
 * Controlled cross-branch consolidated payment/credit verification (FR-26/27, CONTRA-02).
 *
 * Access (product decision resolving CONTRA-02):
 * - operating_manager / super_admin: always
 * - branch_manager: only inside an active credit evaluation/approval context
 * - collectors / sales / warehouse: never on this consolidated surface
 *
 * Acknowledgment policy: unsettled obligations on linked other-branch records WARN and
 * REQUIRE explicit acknowledgment before Approve. We do not hard-block the decision —
 * BM/OM may still approve after acknowledging the foreign-branch exposure.
 */

import { findCustomerDuplicates } from './customerDuplicateLookup.js';
import { buildCustomerCreditEvidence } from './creditReview.js';
import { isUnscoped } from '../middleware/auth.js';

const ACTIVE_CI_STATUSES = ['Pending', 'Revision Requested'];

function money(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function slimLinkedRecord(evidence, matchMeta = {}) {
  if (!evidence) return null;
  const financial = evidence.financial || {};
  const customer = evidence.customer || {};
  const outstanding = money(financial.outstanding_balance);
  const openCount = Array.isArray(financial.open_invoices) ? financial.open_invoices.length : 0;
  const overdueCount = Number(financial.overdue_count || 0);
  const overdueAmount = money(financial.overdue_amount);
  const creditLimit = financial.credit_limit;
  const overLimit = creditLimit != null && creditLimit > 0 && outstanding > creditLimit;

  return {
    customer_id: customer.customer_id,
    customer_code: customer.customer_code || null,
    display_name: customer.name || null,
    branch_id: matchMeta.branch_id ?? null,
    branch_name: customer.branch_name || matchMeta.branch_name || null,
    match_tier: matchMeta.match_tier || null,
    match_reasons: matchMeta.match_reasons || [],
    cross_branch: Boolean(matchMeta.cross_branch),
    outstanding_balance: outstanding,
    credit_limit: creditLimit,
    credit_status: customer.credit_status || null,
    open_invoice_count: openCount,
    overdue_count: overdueCount,
    overdue_amount: overdueAmount,
    over_limit: overLimit,
    unsettled: outstanding > 0.009 || openCount > 0 || overdueCount > 0,
    recent_payments: (financial.payment_history || []).slice(0, 5).map((p) => ({
      amount: money(p.amount),
      payment_date: p.payment_date,
      status: p.status || p.payment_status,
      reference_number: p.reference_number || p.receipt_number || p.invoice_number || null,
    })),
    open_invoices: (financial.open_invoices || []).slice(0, 8).map((inv) => ({
      invoice_number: inv.invoice_number,
      remaining_balance: money(inv.remaining_balance),
      due_date: inv.due_date,
      status: inv.status,
    })),
  };
}

/** Exported for focused tests of the soft acknowledgment gate. */
export function summarizeLinkedObligations(home, linked) {
  const records = [home, ...linked].filter(Boolean);
  const branches = [...new Set(records.map((r) => r.branch_name).filter(Boolean))];
  const totalOutstanding = money(records.reduce((sum, r) => sum + money(r.outstanding_balance), 0));
  const crossBranchUnsettled = linked.filter((r) => r.cross_branch && r.unsettled);
  const flags = [];
  if (crossBranchUnsettled.length) {
    flags.push({
      code: 'cross_branch_unsettled',
      severity: 'warn',
      message: `${crossBranchUnsettled.length} linked other-branch record(s) still have unsettled obligations.`,
    });
  }
  if (records.some((r) => r.overdue_count > 0)) {
    flags.push({
      code: 'overdue',
      severity: 'warn',
      message: 'Overdue invoices exist on one or more linked customer records.',
    });
  }
  if (records.some((r) => r.over_limit)) {
    flags.push({
      code: 'over_limit',
      severity: 'warn',
      message: 'At least one linked record is over its credit limit.',
    });
  }

  const requiresAcknowledgment = crossBranchUnsettled.length > 0;

  return {
    total_outstanding: totalOutstanding,
    branch_count: branches.length,
    branches_involved: branches,
    linked_record_count: linked.length,
    cross_branch_unsettled_count: crossBranchUnsettled.length,
    requires_acknowledgment: requiresAcknowledgment,
    // Soft gate: warn + require ack on Approve; do not hard-block the decision API without ack.
    acknowledgment_policy: 'warn_and_require_ack_on_approve',
    highest_risk_flags: flags,
    empty_cross_branch: linked.filter((r) => r.cross_branch).length === 0,
  };
}

/**
 * Resolve whether the actor may load consolidated verification for a customer.
 * @returns {{ ok: true, ci?: object } | { ok: false, status: number, message: string }}
 */
export async function assertConsolidatedVerificationAccess(db, user, {
  customerId,
  ciId = null,
} = {}) {
  if (!user) {
    return { ok: false, status: 401, message: 'Not authenticated.' };
  }

  const role = String(user.roleSlug || '');
  if (role === 'operating_manager' || role === 'super_admin' || isUnscoped(user)) {
    return { ok: true };
  }

  if (role !== 'branch_manager') {
    return {
      ok: false,
      status: 403,
      message: 'Consolidated cross-branch payment verification is limited to Branch Managers and Operating Managers during credit decisions.',
    };
  }

  if (user.branchId == null) {
    return { ok: false, status: 403, message: 'No branch assigned.' };
  }

  const cid = Number(customerId);
  if (!Number.isFinite(cid)) {
    return { ok: false, status: 400, message: 'Invalid customer id.' };
  }

  // Explicit CI context: BM may only use CIs on their branch.
  if (ciId != null && ciId !== '') {
    const ciNum = Number(ciId);
    if (!Number.isFinite(ciNum)) {
      return { ok: false, status: 400, message: 'Invalid credit investigation id.' };
    }
    const ciRes = await db.query(
      `SELECT ci_id, customer_id, branch_id, status
       FROM credit_investigations
       WHERE ci_id = $1`,
      [ciNum]
    );
    if (!ciRes.rows.length) {
      return { ok: false, status: 404, message: 'Credit investigation not found.' };
    }
    const ci = ciRes.rows[0];
    if (Number(ci.branch_id) !== Number(user.branchId)) {
      return { ok: false, status: 403, message: 'Credit investigation is outside your branch.' };
    }
    if (!ACTIVE_CI_STATUSES.includes(String(ci.status))) {
      return {
        ok: false,
        status: 403,
        message: 'Consolidated verification is only available while a credit investigation is Pending or awaiting revision.',
      };
    }

    // Home customer on the CI, or a linked identity of that home customer (other branch).
    if (Number(ci.customer_id) === cid) {
      return { ok: true, ci };
    }

    const home = await db.query(
      `SELECT customer_id, contact_phone, portal_email, first_name, middle_name, last_name,
              business_name, id_number, customer_code, address, address_barangay
       FROM customers WHERE customer_id = $1`,
      [ci.customer_id]
    );
    if (!home.rows.length) {
      return { ok: false, status: 404, message: 'Credit investigation customer not found.' };
    }
    const h = home.rows[0];
    const dupes = await findCustomerDuplicates(db, {
      contact_phone: h.contact_phone,
      portal_email: h.portal_email,
      name: [h.first_name, h.middle_name, h.last_name].filter(Boolean).join(' '),
      business_name: h.business_name,
      id_number: h.id_number,
      customer_code: h.customer_code,
      address: h.address,
      address_barangay: h.address_barangay,
    }, { actorBranchId: user.branchId });
    const linked = (dupes.matches || []).some((m) => Number(m.customer_id) === cid);
    if (!linked) {
      return {
        ok: false,
        status: 403,
        message: 'Customer is not part of this credit investigation’s identity set.',
      };
    }
    return { ok: true, ci };
  }

  // No ci_id: require an active CI on BM's branch for this customer (home record).
  const active = await db.query(
    `SELECT ci_id, customer_id, branch_id, status
     FROM credit_investigations
     WHERE customer_id = $1
       AND branch_id = $2
       AND status = ANY($3::text[])
     ORDER BY created_at DESC
     LIMIT 1`,
    [cid, user.branchId, ACTIVE_CI_STATUSES]
  );
  if (!active.rows.length) {
    return {
      ok: false,
      status: 403,
      message: 'Branch Managers may open consolidated verification only during an active credit evaluation for the customer.',
    };
  }
  return { ok: true, ci: active.rows[0] };
}

/**
 * Build consolidated verification payload for a home customer_id.
 */
export async function buildConsolidatedCreditVerification(db, customerId, {
  actorBranchId = null,
} = {}) {
  const homeMeta = await db.query(
    `SELECT customer_id, branch_id, contact_phone, portal_email, first_name, middle_name, last_name,
            business_name, id_number, customer_code, address, address_barangay
     FROM customers WHERE customer_id = $1`,
    [customerId]
  );
  if (!homeMeta.rows.length) {
    return null;
  }
  const homeRow = homeMeta.rows[0];

  const homeEvidence = await buildCustomerCreditEvidence(db, customerId);
  if (!homeEvidence) {
    return null;
  }

  const homeCustomer = homeEvidence.customer || {};
  const homeSlim = slimLinkedRecord(homeEvidence, {
    branch_id: homeRow.branch_id,
    branch_name: homeCustomer.branch_name,
    match_tier: 'home',
    match_reasons: ['home_record'],
    cross_branch: false,
  });

  const dupes = await findCustomerDuplicates(db, {
    contact_phone: homeRow.contact_phone,
    portal_email: homeRow.portal_email,
    name: [homeRow.first_name, homeRow.middle_name, homeRow.last_name].filter(Boolean).join(' '),
    business_name: homeRow.business_name,
    id_number: homeRow.id_number,
    customer_code: homeRow.customer_code,
    address: homeRow.address,
    address_barangay: homeRow.address_barangay,
  }, { actorBranchId });

  const linked = [];
  for (const match of dupes.matches || []) {
    if (Number(match.customer_id) === Number(customerId)) continue;
    const evidence = await buildCustomerCreditEvidence(db, match.customer_id);
    const slim = slimLinkedRecord(evidence, {
      branch_id: match.branch_id,
      branch_name: match.branch_name,
      match_tier: match.match_tier,
      match_reasons: match.match_reasons || [],
      cross_branch: actorBranchId != null
        ? Number(match.branch_id) !== Number(actorBranchId)
        : (homeSlim?.branch_id != null
          ? Number(match.branch_id) !== Number(homeSlim.branch_id)
          : true),
    });
    if (slim) linked.push(slim);
  }

  const crossBranchLinks = linked.filter((r) => r.cross_branch);
  const summary = summarizeLinkedObligations(homeSlim, linked);

  return {
    home: homeSlim,
    linked_customers: linked,
    cross_branch_links: crossBranchLinks,
    summary: {
      ...summary,
      empty_cross_branch: crossBranchLinks.length === 0,
      empty_state_message: crossBranchLinks.length === 0
        ? 'No cross-branch linked customer records were found for this identity.'
        : null,
      match_summary: dupes.summary || 'no_match',
    },
    // Full home evidence for decision UI (payments / open invoices already on home slim).
    home_evidence: {
      financial: homeEvidence.financial,
      risk: homeEvidence.risk,
      customer: {
        customer_id: homeCustomer.customer_id,
        credit_status: homeCustomer.credit_status,
        branch_name: homeCustomer.branch_name,
        status: homeCustomer.status,
      },
    },
  };
}

export function auditTouchedIds(payload) {
  if (!payload) return { customer_ids: [], branch_ids: [] };
  const records = [payload.home, ...(payload.linked_customers || [])].filter(Boolean);
  return {
    customer_ids: records.map((r) => r.customer_id).filter((id) => id != null),
    branch_ids: [...new Set(records.map((r) => r.branch_id).filter((id) => id != null))],
  };
}
