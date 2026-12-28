/**
 * Credit Review helpers — snapshot, risk assessment, BM decision persistence.
 * Reuses credit_investigations + customer_credit_info (canonical limit).
 */

import { suggestFirstCreditLimit } from './creditPolicies.js';
import { normalizePaymentDueDay } from './paymentDueDay.js';
import {
  CREDIT_CONSENT_REQUIRED_MESSAGE,
  CREDIT_CONSENT_VERSION,
  persistCustomerCreditConsent,
} from './creditConsent.js';
import { classifyOverdueDays, isDelinquentDays, overdueBandLabel } from './customerStanding.js';
import { daysOverdueFromDueDate, manilaDateString } from './sawCollection.js';

export const CREDIT_REVIEW_REASONS = [
  'First installment',
  'Need higher limit',
  'Customer over limit but wants another sale',
  'Other',
];

export const CREDIT_REVIEW_RISK_LEVELS = ['Low', 'Medium', 'High'];

function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function cleanText(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text || null;
}

function parseJson(value, fallback) {
  if (value == null) return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/**
 * Build live financial evidence for a customer (used at request time + live BM compare).
 */
export async function buildCustomerCreditEvidence(client, customerId) {
  const customerRes = await client.query(
    `SELECT c.customer_id, c.customer_code, c.first_name, c.middle_name, c.last_name,
            c.status, c.id_verification_status, c.id_type, c.id_number, c.id_photo,
            c.civil_status, c.mothers_maiden_name,
            c.contact_person_fname, c.contact_person_mname, c.contact_person_lname,
            c.contact_person_phone, c.contact_person_relationship,
            c.contact_phone, c.branch_id, b.name AS branch_name,
            c.customer_type, c.business_name, c.registration_profile_json,
            c.estimated_monthly_revenue, c.estimated_monthly_expenses, c.existing_obligations,
            c.territory_id, t.territory_name,
            COALESCE(ca.outstanding_balance, 0) AS outstanding_balance,
            ca.last_collection_date, ca.last_sales_visit,
            cci.credit_limit, cci.payment_due_day, cci.monthly_income, cci.employment_status, cci.credit_score,
            cci.approved_by, cci.approved_date,
            apv.full_name AS credit_approved_by_name
     FROM customers c
     LEFT JOIN branches b ON b.id = c.branch_id
     LEFT JOIN territories t ON t.territory_id = c.territory_id
     LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
     LEFT JOIN customer_credit_info cci ON cci.customer_id = c.customer_id
     LEFT JOIN users apv ON apv.id = cci.approved_by
     WHERE c.customer_id = $1`,
    [customerId]
  );

  if (!customerRes.rows.length) {
    return null;
  }

  const customer = customerRes.rows[0];
  const outstanding = money(customer.outstanding_balance);
  const creditLimit = customer.credit_limit == null ? null : money(customer.credit_limit);
  const paymentDueDay = normalizePaymentDueDay(customer.payment_due_day);
  const hasLimit = creditLimit != null && creditLimit > 0;
  const remaining = hasLimit ? Math.max(0, creditLimit - outstanding) : null;
  const utilization = hasLimit ? Math.round((outstanding / creditLimit) * 1000) / 10 : null;

  const paymentsRes = await client.query(
    `SELECT ch.credit_id,
            ch.payment_amount AS amount,
            ch.remaining_balance,
            ch.payment_status,
            ch.transaction_date AS payment_date,
            ch.collection_id,
            cp.receipt_number,
            cp.notes AS collection_notes,
            pm.method_name AS payment_method,
            si.invoice_number,
            CASE
              WHEN ch.remaining_balance > 0
                AND si.due_date IS NOT NULL
                AND si.due_date < CURRENT_DATE
              THEN 'Overdue'
              WHEN ch.remaining_balance <= 0 THEN 'Paid'
              WHEN ch.payment_status = 'Paid' AND ch.remaining_balance > 0 THEN 'Partial'
              ELSE ch.payment_status
            END AS display_status
     FROM credit_history ch
     LEFT JOIN collection_payment cp ON cp.collectionpayment_id = ch.collection_id
     LEFT JOIN payment_methods pm ON pm.payment_method_id = cp.payment_method_id
     LEFT JOIN sales_invoices si ON si.sales_invoices_id = ch.sales_id
     WHERE ch.customer_id = $1
     ORDER BY ch.transaction_date DESC, ch.credit_id DESC
     LIMIT 12`,
    [customerId]
  );

  const invoicesRes = await client.query(
    `SELECT si.sales_invoices_id, si.invoice_number, si.total_amount, si.final_obligation,
            si.status, si.invoices_date, si.due_date,
            si.pay_type, si.down_payment, si.term_months, si.monthly_amount, si.first_due_date,
            COALESCE((
              SELECT SUM(ch.payment_amount) FROM credit_history ch WHERE ch.sales_id = si.sales_invoices_id
            ), 0)::float AS amount_paid,
            GREATEST(
              0,
              COALESCE(si.final_obligation, si.total_amount)
                - COALESCE((
                  SELECT SUM(ch.payment_amount) FROM credit_history ch WHERE ch.sales_id = si.sales_invoices_id
                ), 0)
            )::float AS remaining_balance
     FROM sales_invoices si
     WHERE si.customer_id = $1
       AND si.status NOT IN ('Cancelled', 'Draft')
     ORDER BY si.invoices_date DESC, si.sales_invoices_id DESC
     LIMIT 20`,
    [customerId]
  );

  // Open = still unpaid. Status alone is not enough: Spot Cash Cash pickups stay
  // Confirmed/Pending Review after settlement with remaining_balance 0.
  // remaining_balance uses final_obligation so early-settlement write-downs clear open/overdue.
  const openInvoices = invoicesRes.rows.filter((row) => {
    const status = String(row.status || '');
    if (['Paid', 'Completed', 'Cancelled', 'Draft'].includes(status)) return false;
    const obligation = Number(row.final_obligation ?? row.total_amount ?? 0);
    const remaining = money(
      row.remaining_balance != null
        ? row.remaining_balance
        : (obligation - Number(row.amount_paid || 0))
    );
    return remaining > 0.009;
  });

  // Align with OVERDUE_CUSTOMER_SQL: unpaid + past due date (not merely past-due status).
  const today = manilaDateString();
  const overdueInvoices = openInvoices.filter((row) => (
    row.due_date
    && ['Confirmed', 'Pending Review'].includes(String(row.status || ''))
    && daysOverdueFromDueDate(today, row.due_date) > 0
  ));
  const daysOverdue = outstanding > 0
    ? overdueInvoices.reduce((max, row) => Math.max(max, daysOverdueFromDueDate(today, row.due_date)), 0)
    : 0;

  const previousDecisionsRes = await client.query(
    `SELECT ci.ci_id, ci.status, ci.purpose, ci.request_reason, ci.requested_credit_limit, ci.approved_credit_limit,
            ci.risk_level, ci.rejection_reason, ci.decision_remarks, ci.created_at, ci.decided_at, ci.updated_at,
            apv.full_name AS decided_by_name
     FROM credit_investigations ci
     LEFT JOIN users apv ON apv.id = ci.approved_by
     WHERE ci.customer_id = $1
       AND ci.status IN ('Approved', 'Rejected', 'Revision Requested')
     ORDER BY COALESCE(ci.decided_at, ci.updated_at, ci.created_at) DESC
     LIMIT 8`,
    [customerId]
  );

  const pendingRes = await client.query(
    `SELECT ci_id, status, request_reason, purpose, requested_credit_limit, risk_level, created_at
     FROM credit_investigations
     WHERE customer_id = $1 AND status IN ('Pending', 'Revision Requested')
     ORDER BY created_at DESC
     LIMIT 1`,
    [customerId]
  );

  let creditStatus = 'No Credit';
  if (hasLimit) {
    creditStatus = outstanding > creditLimit ? 'Over Limit' : 'Has Limit';
  }

  const paymentHistory = paymentsRes.rows.map((row) => ({
    credit_id: row.credit_id,
    collection_id: row.collection_id,
    amount: money(row.amount),
    remaining_balance: money(row.remaining_balance),
    payment_date: row.payment_date,
    status: row.display_status || row.payment_status,
    payment_status: row.display_status || row.payment_status,
    receipt_number: row.receipt_number || null,
    invoice_number: row.invoice_number || null,
    reference_number: row.receipt_number || row.invoice_number || null,
    payment_method: row.payment_method || null,
    collection_notes: row.collection_notes || null,
  }));

  const profile = customer.registration_profile_json
    && typeof customer.registration_profile_json === 'object'
    ? customer.registration_profile_json
    : {};
  const employment = profile.employment && typeof profile.employment === 'object'
    ? profile.employment
    : {};
  const evidencePhotos = Array.isArray(profile.evidence_photos) ? profile.evidence_photos : [];
  const profileMonthlyIncome = employment.monthly_income != null
    ? money(employment.monthly_income)
    : (profile.monthly_income != null ? money(profile.monthly_income) : null);
  const classification = profile.classification
    || (customer.customer_type === 'Business' ? 'Business Owner' : 'Employed Individual');

  const evidence = {
    customer: {
      customer_id: customer.customer_id,
      customer_code: customer.customer_code || null,
      name: customer.business_name
        || [customer.first_name, customer.middle_name, customer.last_name].filter(Boolean).join(' '),
      customer_type: customer.customer_type || 'Individual',
      classification,
      business_name: customer.business_name || null,
      status: customer.status || 'Active',
      id_verification_status: customer.id_verification_status || 'Unverified',
      id_type: customer.id_type || null,
      id_number: customer.id_number || null,
      id_photo: customer.id_photo || null,
      civil_status: customer.civil_status || profile.civil_status || null,
      mothers_maiden_name: customer.mothers_maiden_name || profile.mothers_maiden_name || null,
      contact_person_fname: customer.contact_person_fname || null,
      contact_person_mname: customer.contact_person_mname || null,
      contact_person_lname: customer.contact_person_lname || null,
      contact_person_phone: customer.contact_person_phone || null,
      contact_person_relationship: customer.contact_person_relationship || null,
      contact_phone: customer.contact_phone || null,
      branch_name: customer.branch_name || null,
      territory_name: customer.territory_name || null,
      credit_status: creditStatus,
      estimated_monthly_revenue: customer.estimated_monthly_revenue != null
        ? money(customer.estimated_monthly_revenue) : null,
      existing_obligations: customer.existing_obligations != null
        ? money(customer.existing_obligations) : null,
      has_supporting_evidence: evidencePhotos.length > 0 || Boolean(profile.business_document),
      registration_profile: profile,
      employment,
    },
    financial: {
      outstanding_balance: outstanding,
      credit_limit: hasLimit ? creditLimit : null,
      payment_due_day: paymentDueDay,
      remaining_credit: remaining,
      utilization_pct: utilization,
      monthly_income: customer.monthly_income != null
        ? money(customer.monthly_income)
        : profileMonthlyIncome,
      estimated_monthly_revenue: customer.estimated_monthly_revenue != null
        ? money(customer.estimated_monthly_revenue)
        : (profile.estimated_monthly_revenue != null ? money(profile.estimated_monthly_revenue) : null),
      estimated_monthly_expenses: customer.estimated_monthly_expenses != null
        ? money(customer.estimated_monthly_expenses)
        : (profile.estimated_monthly_expenses != null ? money(profile.estimated_monthly_expenses) : null),
      existing_obligations: customer.existing_obligations != null
        ? money(customer.existing_obligations)
        : (profile.existing_obligations != null ? money(profile.existing_obligations) : null),
      requested_credit_limit: profile.requested_credit_limit != null
        ? money(profile.requested_credit_limit) : null,
      has_supporting_evidence: evidencePhotos.length > 0,
      evidence_photos: evidencePhotos.slice(0, 3).map((p) => ({
        name: p.name || null,
        // omit raw base64 from list payloads in evidence summary size — keep flag only for suggestion
      })),
      employment_status: customer.employment_status || null,
      credit_score: customer.credit_score != null ? Number(customer.credit_score) : null,
      credit_approved_by: customer.credit_approved_by_name || null,
      credit_approved_date: customer.approved_date || null,
      last_collection_date: customer.last_collection_date || null,
      last_sales_visit: customer.last_sales_visit || null,
      payment_history: paymentHistory,
      open_invoices: openInvoices.map((row) => ({
        sales_invoices_id: row.sales_invoices_id,
        invoice_number: row.invoice_number,
        total_amount: money(row.total_amount),
        amount_paid: money(row.amount_paid),
        remaining_balance: money(row.remaining_balance),
        status: row.status,
        invoices_date: row.invoices_date,
        due_date: row.due_date,
        pay_type: row.pay_type,
        term_months: row.term_months,
      })),
      overdue_invoices: overdueInvoices.map((row) => ({
        invoice_number: row.invoice_number,
        total_amount: money(row.total_amount),
        amount_paid: money(row.amount_paid),
        remaining_balance: money(row.remaining_balance),
        status: row.status,
        due_date: row.due_date,
      })),
      overdue_count: overdueInvoices.length,
      days_overdue: daysOverdue,
      delinquency_band: classifyOverdueDays(daysOverdue),
      delinquency_status: overdueBandLabel(daysOverdue),
      is_delinquent: isDelinquentDays(daysOverdue),
      credit_exposure: outstanding,
      over_limit_amount: hasLimit ? money(Math.max(0, outstanding - creditLimit)) : 0,
      overdue_amount: money(overdueInvoices.reduce((sum, row) => {
        const remaining = row.remaining_balance != null
          ? Number(row.remaining_balance)
          : (Number(row.total_amount || 0) - Number(row.amount_paid || 0));
        return sum + Math.max(0, remaining);
      }, 0)),
    },
    previous_decisions: previousDecisionsRes.rows.map((row) => ({
      ci_id: row.ci_id,
      status: row.status,
      reason: row.request_reason || row.purpose || null,
      requested_credit_limit: row.requested_credit_limit != null ? money(row.requested_credit_limit) : null,
      approved_credit_limit: row.approved_credit_limit != null ? money(row.approved_credit_limit) : null,
      risk_level: row.risk_level || null,
      rejection_reason: row.rejection_reason || null,
      decision_remarks: row.decision_remarks || null,
      decided_by: row.decided_by_name || null,
      decided_at: row.decided_at || row.updated_at || null,
      created_at: row.created_at,
    })),
    pending_review: pendingRes.rows[0] || null,
  };

  const risk = assessCreditRisk(evidence);
  evidence.risk = risk;
  let creditPolicies = null;
  try {
    const { loadCreditPolicies } = await import('./creditPolicies.js');
    creditPolicies = await loadCreditPolicies(client);
  } catch {
    creditPolicies = null;
  }
  evidence.suggestion = buildLimitSuggestion(evidence, risk, creditPolicies);

  return evidence;
}

/**
 * Transparent rule-based risk heuristic. Returns { level, score, reasons[] }.
 * Cutoffs are system defaults — not official company credit policy until confirmed.
 */
export function assessCreditRisk(evidence) {
  const financial = evidence?.financial || {};
  const customer = evidence?.customer || {};
  const reasons = [];
  let score = 20;

  const outstanding = money(financial.outstanding_balance);
  const creditLimit = financial.credit_limit;
  const hasLimit = creditLimit != null && creditLimit > 0;
  const utilization = financial.utilization_pct;
  const overdueCount = Number(financial.overdue_count || 0);
  const overdueAmount = money(financial.overdue_amount);
  const payments = Array.isArray(financial.payment_history) ? financial.payment_history : [];
  const completedPayments = payments.filter((p) => {
    const status = String(p.status || p.payment_status || '');
    return status === 'Paid' || status === 'Partial' || status === 'Completed';
  });

  if (String(customer.status || '') === 'Inactive') {
    score += 35;
    reasons.push('Account status is Inactive.');
  }

  const kyc = String(customer.id_verification_status || 'Unverified');
  if (kyc === 'Unverified') {
    score += 15;
    reasons.push('ID / KYC is still Unverified.');
  } else if (kyc === 'Pending Review') {
    score += 8;
    reasons.push('ID / KYC is Pending Review.');
  } else {
    score -= 5;
    reasons.push('ID / KYC is Verified.');
  }

  if (!hasLimit) {
    score += 20;
    reasons.push('No approved credit limit on file.');
  } else if (outstanding > creditLimit) {
    score += 30;
    reasons.push(`Outstanding balance exceeds the ₱${creditLimit.toLocaleString('en-PH', { minimumFractionDigits: 2 })} limit.`);
  } else if (utilization != null && utilization >= 90) {
    score += 22;
    reasons.push(`Credit utilization is high (${utilization}%).`);
  } else if (utilization != null && utilization >= 70) {
    score += 12;
    reasons.push(`Credit utilization is elevated (${utilization}%).`);
  } else if (utilization != null && utilization < 40 && outstanding > 0) {
    score -= 5;
    reasons.push(`Credit utilization is moderate-to-low (${utilization}%).`);
  }

  if (overdueCount > 0) {
    score += Math.min(30, 10 + overdueCount * 6);
    reasons.push(
      `${overdueCount} overdue invoice${overdueCount === 1 ? '' : 's'} totaling ₱${overdueAmount.toLocaleString('en-PH', { minimumFractionDigits: 2 })}.`
    );
  } else if (hasLimit || outstanding > 0) {
    reasons.push('No overdue invoices detected from available due dates.');
  }

  if (completedPayments.length >= 3) {
    score -= 8;
    reasons.push(`${completedPayments.length} recent completed payments on record.`);
  } else if (completedPayments.length === 0 && outstanding > 0) {
    score += 10;
    reasons.push('Outstanding balance with no recent completed payments.');
  } else if (completedPayments.length === 0 && !hasLimit) {
    reasons.push('No payment history on file yet.');
  }

  if (String(customer.credit_status) === 'Over Limit') {
    // already counted via outstanding > limit; keep reason if missing
    if (!reasons.some((r) => r.includes('exceeds'))) {
      reasons.push('Customer is currently over the approved credit limit.');
      score += 10;
    }
  }

  score = Math.max(0, Math.min(100, score));
  let level = 'Low';
  if (score >= 65) level = 'High';
  else if (score >= 40) level = 'Medium';

  if (!reasons.length) {
    reasons.push('Insufficient history — defaulting to a cautious baseline.');
  }

  return { level, score, reasons };
}

export function buildLimitSuggestion(evidence, risk, creditPolicies = null) {
  const financial = evidence.financial || {};
  const customer = evidence.customer || {};
  const hasLimit = financial.credit_limit != null && financial.credit_limit > 0;
  const payments = (financial.payment_history || []).filter((p) => {
    const status = String(p.status || p.payment_status || '');
    return status === 'Paid' || status === 'Partial' || status === 'Completed';
  });
  const overdueCount = Number(financial.overdue_count || 0);

  if (risk.level === 'High') {
    return {
      eligible: false,
      message: 'High risk indicators present — Branch Manager should review carefully before increasing credit.',
      suggested_limit: null,
    };
  }

  if (payments.length >= 3 && overdueCount === 0) {
    const base = hasLimit ? financial.credit_limit : Math.max(5000, money(financial.outstanding_balance) * 1.5);
    const suggested = money(base * (hasLimit ? 1.25 : 1));
    return {
      eligible: true,
      message: hasLimit
        ? 'Customer demonstrates consistent payments and may be eligible for a higher credit limit.'
        : 'Customer shows recent payment activity and may be eligible for an initial credit limit.',
      suggested_limit: suggested,
    };
  }

  if (!hasLimit) {
    const profile = customer.registration_profile || {};
    const employment = customer.employment || profile.employment || {};
    const result = suggestFirstCreditLimit({
      policies: creditPolicies || undefined,
      estimatedMonthlyRevenue: financial.estimated_monthly_revenue ?? customer.estimated_monthly_revenue,
      monthlyIncome: financial.monthly_income
        ?? employment.monthly_income
        ?? profile.monthly_income,
      existingObligations: financial.existing_obligations ?? customer.existing_obligations,
      requestedCreditLimit: financial.requested_credit_limit ?? evidence.requested_credit_limit,
      classification: customer.classification || profile.classification,
      hasEvidence: Boolean(
        financial.has_supporting_evidence
        || customer.has_supporting_evidence
        || (Array.isArray(financial.evidence_photos) && financial.evidence_photos.length)
        || profile.business_document
      ),
    });
    return {
      eligible: result.eligible,
      message: result.message,
      suggested_limit: result.suggested_limit,
      path: result.path || null,
      policy: result.policy || null,
    };
  }

  return {
    eligible: false,
    message: 'Maintain current limit unless Branch Manager finds a reason to change it.',
    suggested_limit: null,
  };
}

/** Snapshot frozen at request time. */
export function freezeCreditSnapshot(evidence) {
  return {
    captured_at: new Date().toISOString(),
    customer: evidence.customer,
    financial: {
      ...evidence.financial,
      // keep payment/invoice arrays inside snapshot
    },
    risk: evidence.risk,
    suggestion: evidence.suggestion,
    previous_decisions: evidence.previous_decisions,
  };
}

const FIRST_CREDIT_CIVIL_STATUSES = new Set([
  'Single', 'Married', 'Widowed', 'Separated', 'Annulled', 'Divorced',
]);
const FIRST_CREDIT_ID_TYPES = new Set([
  "Driver's License", 'Passport', 'UMID', 'PhilSys ID', 'SSS ID', 'TIN ID',
  "Voter's ID", 'Postal ID', 'PRC ID', 'Senior Citizen ID', 'Other Government ID',
]);
const FIRST_CREDIT_EMPLOYMENT = new Set([
  'Employed', 'Self-Employed', 'Business Owner', 'OFW', 'Retired', 'Unemployed', 'Student', 'Other',
]);

function normalizeCreditIdPhoto(value) {
  if (value === undefined || value === null || value === '') return null;
  const photo = String(value).trim();
  if (!photo.startsWith('data:image/')) {
    const err = new Error('Government ID photo must be a valid image upload.');
    err.status = 400;
    throw err;
  }
  if (photo.length > 900_000) {
    const err = new Error('Government ID photo is too large. Use a smaller image.');
    err.status = 400;
    throw err;
  }
  return photo;
}

/**
 * Persist KYC / employment fields collected on first Apply for Credit (cash customers).
 * Only allowed when customer has no approved credit_limit yet.
 */
export async function applyFirstCreditApplicationProfile(client, customerId, profile = {}) {
  const creditCheck = await client.query(
    `SELECT COALESCE(credit_limit, 0) AS credit_limit
     FROM customer_credit_info WHERE customer_id = $1`,
    [customerId]
  );
  const existingLimit = money(creditCheck.rows[0]?.credit_limit);
  if (existingLimit > 0) {
    const err = new Error('Credit profile can only be updated on a first installment application.');
    err.status = 400;
    throw err;
  }

  const civilStatus = cleanText(profile.civil_status);
  const mothersMaiden = cleanText(profile.mothers_maiden_name);
  const altName = cleanText(profile.alternate_contact_name);
  const altPhone = cleanText(profile.alternate_contact_phone);
  const altRel = cleanText(profile.alternate_contact_relationship);
  const altNameParts = String(altName || '').trim().split(/\s+/).filter(Boolean);
  const altFirst = altNameParts[0] || null;
  const altLast = altNameParts.length > 1 ? altNameParts.slice(1).join(' ') : altFirst;
  const employmentStatus = cleanText(profile.employment_status);
  const employerOrOccupation = cleanText(profile.employer_or_occupation);
  const monthlyIncomeRaw = profile.monthly_income;
  const idType = cleanText(profile.id_type);
  const idNumber = cleanText(profile.id_number);

  if (!civilStatus || !FIRST_CREDIT_CIVIL_STATUSES.has(civilStatus)) {
    const err = new Error('Civil status is required for first credit application.');
    err.status = 400;
    throw err;
  }
  if (!mothersMaiden) {
    const err = new Error("Mother's maiden name is required for first credit application.");
    err.status = 400;
    throw err;
  }
  if (!altName || !altPhone || !altRel) {
    const err = new Error('Alternate contact name, phone, and relationship are required.');
    err.status = 400;
    throw err;
  }
  if (!employmentStatus || !FIRST_CREDIT_EMPLOYMENT.has(employmentStatus)) {
    const err = new Error('Employment status is required for first credit application.');
    err.status = 400;
    throw err;
  }
  if (!employerOrOccupation) {
    const err = new Error('Employer or occupation is required for first credit application.');
    err.status = 400;
    throw err;
  }
  const monthlyIncome = money(monthlyIncomeRaw);
  if (!(monthlyIncome > 0)) {
    const err = new Error('Monthly income must be a positive amount.');
    err.status = 400;
    throw err;
  }
  if (!idType || !FIRST_CREDIT_ID_TYPES.has(idType)) {
    const err = new Error('Government ID type is required for first credit application.');
    err.status = 400;
    throw err;
  }
  if (!idNumber) {
    const err = new Error('Government ID number is required for first credit application.');
    err.status = 400;
    throw err;
  }

  const existing = await client.query(
    `SELECT registration_profile_json, id_photo FROM customers WHERE customer_id = $1`,
    [customerId]
  );
  if (!existing.rows.length) {
    const err = new Error('Customer not found.');
    err.status = 404;
    throw err;
  }
  const storedPhoto = existing.rows[0].id_photo || null;
  const rawPhoto = profile.id_photo;
  let idPhoto = null;
  if (rawPhoto != null && String(rawPhoto).trim() !== '' && String(rawPhoto).startsWith('data:image/')) {
    try {
      idPhoto = normalizeCreditIdPhoto(rawPhoto);
    } catch (err) {
      if (!err.status) err.status = 400;
      throw err;
    }
  } else if (storedPhoto) {
    // Keep existing on-file photo when Sales revises without a new upload.
    idPhoto = storedPhoto;
  }
  if (!idPhoto) {
    const err = new Error('Government ID photo is required for first credit application.');
    err.status = 400;
    throw err;
  }
  const priorProfile = parseJson(existing.rows[0].registration_profile_json, {}) || {};
  const nextProfile = {
    ...priorProfile,
    employment: {
      ...(priorProfile.employment && typeof priorProfile.employment === 'object' ? priorProfile.employment : {}),
      status: employmentStatus,
      employer_or_occupation: employerOrOccupation,
      monthly_income: monthlyIncome,
    },
  };

  await client.query(
    `UPDATE customers SET
       civil_status = $2,
       mothers_maiden_name = $3,
       contact_person_fname = $4,
       contact_person_lname = $5,
       contact_person_phone = $6,
       contact_person_relationship = $7,
       id_type = $8,
       id_number = $9,
       id_photo = $10,
       id_verification_status = COALESCE(NULLIF(TRIM(id_verification_status), ''), 'Pending'),
       registration_profile_json = $11::jsonb,
       updated_at = CURRENT_TIMESTAMP
     WHERE customer_id = $1`,
    [
      customerId,
      civilStatus,
      mothersMaiden,
      altFirst,
      altLast,
      altPhone,
      altRel,
      idType,
      idNumber,
      idPhoto,
      JSON.stringify(nextProfile),
    ]
  );

  await client.query(
    `INSERT INTO customer_credit_info (customer_id, credit_limit, monthly_income, employment_status, updated_at)
     VALUES ($1, 0, $2, $3, CURRENT_TIMESTAMP)
     ON CONFLICT (customer_id) DO UPDATE SET
       monthly_income = EXCLUDED.monthly_income,
       employment_status = EXCLUDED.employment_status,
       updated_at = CURRENT_TIMESTAMP`,
    [customerId, monthlyIncome, employmentStatus]
  );

  return { monthlyIncome, employmentStatus };
}

function normalizeCreditConsent(creditConsent) {
  if (!creditConsent || !creditConsent.acknowledged) {
    const err = new Error(CREDIT_CONSENT_REQUIRED_MESSAGE);
    err.status = 400;
    throw err;
  }
  return {
    version: cleanText(creditConsent.version)?.slice(0, 40) || CREDIT_CONSENT_VERSION,
  };
}

export async function createCreditReview(client, {
  customerId,
  branchId,
  submittedBy,
  requestReason,
  requestedCreditLimit,
  requestedPaymentDueDay,
  requestRemarks,
  creditProfile = null,
  creditConsent = null,
}) {
  const consent = normalizeCreditConsent(creditConsent);
  const reason = cleanText(requestReason);
  if (!reason || !CREDIT_REVIEW_REASONS.includes(reason)) {
    const err = new Error('A valid request reason is required.');
    err.status = 400;
    throw err;
  }

  const pending = await client.query(
    `SELECT ci_id, status FROM credit_investigations
     WHERE customer_id = $1 AND status IN ('Pending', 'Revision Requested')
     ORDER BY created_at DESC LIMIT 1`,
    [customerId]
  );
  if (pending.rows.length) {
    const err = new Error('A credit review is already pending Branch Manager decision for this customer.');
    err.status = 409;
    err.existingId = pending.rows[0].ci_id;
    throw err;
  }

  const creditLimitRes = await client.query(
    `SELECT COALESCE(credit_limit, 0) AS credit_limit,
            is_blacklisted
     FROM customer_credit_info WHERE customer_id = $1`,
    [customerId]
  );
  if (creditLimitRes.rows[0]?.is_blacklisted) {
    const err = new Error(
      'This account is blacklisted. Credit applications stay blocked until a Branch Manager clears the blacklist.'
    );
    err.status = 403;
    throw err;
  }
  const hasApprovedCredit = money(creditLimitRes.rows[0]?.credit_limit) > 0;
  if (!hasApprovedCredit && !(creditProfile && typeof creditProfile === 'object')) {
    const err = new Error(
      'First credit application requires civil status, alternate contact, employment, and government ID details.'
    );
    err.status = 400;
    throw err;
  }

  if (creditProfile && typeof creditProfile === 'object') {
    await applyFirstCreditApplicationProfile(client, customerId, creditProfile);
  }

  const evidence = await buildCustomerCreditEvidence(client, customerId);
  if (!evidence) {
    const err = new Error('Customer not found.');
    err.status = 404;
    throw err;
  }
  const customerStatus = String(evidence.customer?.status || evidence.status || 'Active');
  if (customerStatus === 'Pending Identity Review') {
    const err = new Error(
      'This customer is Pending Identity Review. Wait for Branch Manager approval before requesting credit.'
    );
    err.status = 400;
    throw err;
  }
  if (customerStatus === 'Rejected') {
    const err = new Error(
      'This registration was declined (Rejected). Fix details and resubmit for Branch Manager review before requesting credit.'
    );
    err.status = 400;
    throw err;
  }
  if (customerStatus !== 'Active') {
    const err = new Error('Only Active customers can request a credit review.');
    err.status = 400;
    throw err;
  }

  const snapshot = freezeCreditSnapshot(evidence);
  const risk = evidence.risk;
  let requested = null;
  if (requestedCreditLimit !== undefined && requestedCreditLimit !== null && requestedCreditLimit !== '') {
    requested = money(requestedCreditLimit);
    if (!(requested > 0)) {
      const err = new Error('Requested credit limit must be a positive amount.');
      err.status = 400;
      throw err;
    }
  }

  const suggestedDueDay = normalizePaymentDueDay(requestedPaymentDueDay);
  if (suggestedDueDay == null) {
    const err = new Error('Preferred payment due day (1–28) is required so Branch Manager knows the customer\'s collection day.');
    err.status = 400;
    throw err;
  }

  await persistCustomerCreditConsent(client, customerId, consent.version);

  const result = await client.query(
    `INSERT INTO credit_investigations (
       customer_id, branch_id, submitted_by, status,
       purpose, request_reason, requested_credit_limit, requested_payment_due_day,
       request_remarks, form_remarks,
       monthly_income, financial_snapshot_json,
       risk_level, risk_score, risk_reasons_json, leaflet_classification,
       delinquency_status, delinquency_flags_json, payment_history_json,
       credit_consent_acknowledged_at, credit_consent_version
     ) VALUES (
       $1, $2, $3, 'Pending',
       $4, $4, $5, $6, $7, $7,
       $8, $9::jsonb,
       $10, $11, $12::jsonb, $10,
       $13, $14::jsonb, $15::jsonb,
       CURRENT_TIMESTAMP, $16
     )
     RETURNING ci_id, status, created_at, risk_level, requested_credit_limit, requested_payment_due_day,
               credit_consent_acknowledged_at, credit_consent_version`,
    [
      customerId,
      branchId,
      submittedBy,
      reason,
      requested,
      suggestedDueDay,
      cleanText(requestRemarks),
      evidence.financial.monthly_income || 0,
      JSON.stringify(snapshot),
      risk.level,
      risk.score,
      JSON.stringify(risk.reasons),
      evidence.financial.delinquency_status,
      JSON.stringify(risk.reasons),
      JSON.stringify(evidence.financial.payment_history || []),
      consent.version,
    ]
  );

  return {
    row: result.rows[0],
    evidence,
    snapshot,
    creditConsent: consent,
  };
}

/**
 * In-place resubmit after BM requested revision.
 * Updates the same CI row back to Pending with a fresh snapshot (previous snapshot preserved in revision history).
 */
export async function resubmitCreditReview(client, {
  ciId,
  submittedBy,
  requestReason,
  requestedCreditLimit,
  requestedPaymentDueDay,
  requestRemarks,
  creditProfile = null,
  creditConsent = null,
}) {
  const consent = normalizeCreditConsent(creditConsent);
  const existing = await client.query(
    `SELECT ci.*, c.branch_id AS customer_branch_id
     FROM credit_investigations ci
     JOIN customers c ON c.customer_id = ci.customer_id
     WHERE ci.ci_id = $1
     FOR UPDATE`,
    [Number(ciId)]
  );
  if (!existing.rows.length) {
    const err = new Error('Credit review not found.');
    err.status = 404;
    throw err;
  }

  const review = existing.rows[0];
  if (Number(review.submitted_by) !== Number(submittedBy)) {
    const err = new Error('Only the original submitter can resubmit this credit review.');
    err.status = 403;
    throw err;
  }
  const isPendingUpdate = review.status === 'Pending';
  const isRevisionResubmit = review.status === 'Revision Requested';
  if (!isPendingUpdate && !isRevisionResubmit) {
    const err = new Error(
      `This credit review cannot be updated while status is ${review.status}.`
    );
    err.status = 409;
    err.existingId = review.ci_id;
    throw err;
  }

  const reason = cleanText(requestReason) || cleanText(review.request_reason) || cleanText(review.purpose);
  if (!reason || !CREDIT_REVIEW_REASONS.includes(reason)) {
    const err = new Error('A valid request reason is required.');
    err.status = 400;
    throw err;
  }

  // Allow Sales to correct first-credit KYC/employment/ID before BM sees the refreshed case.
  if (creditProfile && typeof creditProfile === 'object') {
    await applyFirstCreditApplicationProfile(client, review.customer_id, creditProfile);
  }

  const evidence = await buildCustomerCreditEvidence(client, review.customer_id);
  if (!evidence) {
    const err = new Error('Customer not found.');
    err.status = 404;
    throw err;
  }

  const snapshot = freezeCreditSnapshot(evidence);
  const risk = evidence.risk;
  let requested = null;
  if (requestedCreditLimit !== undefined && requestedCreditLimit !== null && requestedCreditLimit !== '') {
    requested = money(requestedCreditLimit);
    if (!(requested > 0)) {
      const err = new Error('Requested credit limit must be a positive amount.');
      err.status = 400;
      throw err;
    }
  } else if (review.requested_credit_limit != null) {
    requested = money(review.requested_credit_limit);
  }

  let suggestedDueDay = normalizePaymentDueDay(requestedPaymentDueDay);
  if (suggestedDueDay == null) {
    suggestedDueDay = normalizePaymentDueDay(review.requested_payment_due_day);
  }
  if (suggestedDueDay == null) {
    const err = new Error('Preferred payment due day (1–28) is required so Branch Manager knows the customer\'s collection day.');
    err.status = 400;
    throw err;
  }

  const previousHistory = parseJson(review.revision_history_json, []);
  const history = Array.isArray(previousHistory) ? [...previousHistory] : [];
  history.push({
    event: isPendingUpdate ? 'sales_update_pending' : 'sales_resubmit',
    at: new Date().toISOString(),
    by: submittedBy,
    previous_status: review.status,
    previous_snapshot: parseJson(review.financial_snapshot_json, {}),
    previous_decision_remarks: review.decision_remarks || null,
    previous_rejection_reason: review.rejection_reason || null,
    previous_requested_payment_due_day: normalizePaymentDueDay(review.requested_payment_due_day),
    requested_payment_due_day: suggestedDueDay,
  });

  await persistCustomerCreditConsent(client, review.customer_id, consent.version);

  // Pending: Sales can still set/fix preferred due day + request details before BM decides.
  // Revision Requested: clear BM decision fields and return to Pending.
  const result = await client.query(
    `UPDATE credit_investigations SET
       status = 'Pending',
       purpose = $1,
       request_reason = $1,
       requested_credit_limit = $2,
       requested_payment_due_day = $15,
       request_remarks = $3,
       form_remarks = $3,
       decision_remarks = CASE WHEN $16::boolean THEN NULL ELSE decision_remarks END,
       rejection_reason = CASE WHEN $16::boolean THEN NULL ELSE rejection_reason END,
       monthly_income = $4,
       financial_snapshot_json = $5::jsonb,
       risk_level = $6,
       risk_score = $7,
       risk_reasons_json = $8::jsonb,
       leaflet_classification = $6,
       delinquency_status = $9,
       delinquency_flags_json = $10::jsonb,
       payment_history_json = $11::jsonb,
       revision_history_json = $12::jsonb,
       approved_by = CASE WHEN $16::boolean THEN NULL ELSE approved_by END,
       approved_credit_limit = CASE WHEN $16::boolean THEN NULL ELSE approved_credit_limit END,
       approved_payment_due_day = CASE WHEN $16::boolean THEN NULL ELSE approved_payment_due_day END,
       decided_at = CASE WHEN $16::boolean THEN NULL ELSE decided_at END,
       credit_consent_acknowledged_at = CURRENT_TIMESTAMP,
       credit_consent_version = $17,
       updated_at = CURRENT_TIMESTAMP,
       resubmitted_at = CURRENT_TIMESTAMP,
       resubmitted_by = $13
     WHERE ci_id = $14
     RETURNING ci_id, status, created_at, updated_at, risk_level, requested_credit_limit, requested_payment_due_day,
               customer_id, credit_consent_acknowledged_at, credit_consent_version`,
    [
      reason,
      requested,
      cleanText(requestRemarks),
      evidence.financial.monthly_income || 0,
      JSON.stringify(snapshot),
      risk.level,
      risk.score,
      JSON.stringify(risk.reasons),
      evidence.financial.delinquency_status,
      JSON.stringify(risk.reasons),
      JSON.stringify(evidence.financial.payment_history || []),
      JSON.stringify(history),
      submittedBy,
      review.ci_id,
      suggestedDueDay,
      isRevisionResubmit,
      consent.version,
    ]
  );

  return {
    row: result.rows[0],
    evidence,
    snapshot,
    creditConsent: consent,
    resubmitted: true,
    pendingUpdate: isPendingUpdate,
  };
}

/**
 * Set/update customer preferred payment due day on a still-open CI.
 * Used when Sales omitted it at submit or BM captures it before decide.
 */
export async function updateRequestedPaymentDueDay(client, {
  ciId,
  paymentDueDay,
  actorId = null,
  branchId = null,
  requireSubmitterId = null,
}) {
  const day = normalizePaymentDueDay(paymentDueDay);
  if (day == null) {
    const err = new Error('Preferred payment due day must be between 1 and 28.');
    err.status = 400;
    throw err;
  }

  const params = [ciId];
  let scopeSql = 'TRUE';
  if (branchId != null && Number.isFinite(Number(branchId))) {
    params.push(Number(branchId));
    scopeSql = `ci.branch_id = $${params.length}`;
  }
  if (requireSubmitterId != null && Number.isFinite(Number(requireSubmitterId))) {
    params.push(Number(requireSubmitterId));
    scopeSql += ` AND ci.submitted_by = $${params.length}`;
  }

  const existing = await client.query(
    `SELECT ci.ci_id, ci.status, ci.requested_payment_due_day, ci.revision_history_json
     FROM credit_investigations ci
     WHERE ci.ci_id = $1 AND ${scopeSql}
     FOR UPDATE`,
    params
  );
  if (!existing.rows.length) {
    const err = new Error('Credit review not found.');
    err.status = 404;
    throw err;
  }
  const review = existing.rows[0];
  if (review.status !== 'Pending' && review.status !== 'Revision Requested') {
    const err = new Error(`Preferred due day can only be set while the review is open (currently ${review.status}).`);
    err.status = 409;
    throw err;
  }

  const history = parseJson(review.revision_history_json, []);
  const nextHistory = Array.isArray(history) ? [...history] : [];
  nextHistory.push({
    event: 'preferred_due_day_set',
    at: new Date().toISOString(),
    by: actorId,
    previous: normalizePaymentDueDay(review.requested_payment_due_day),
    requested_payment_due_day: day,
  });

  const updated = await client.query(
    `UPDATE credit_investigations
     SET requested_payment_due_day = $2,
         revision_history_json = $3::jsonb,
         updated_at = CURRENT_TIMESTAMP
     WHERE ci_id = $1
     RETURNING *`,
    [ciId, day, JSON.stringify(nextHistory)]
  );
  return { row: updated.rows[0], requestedPaymentDueDay: day };
}

/**
 * Apply BM decision. Approval UPSERTS customer_credit_info.credit_limit.
 * @param {object} opts
 * @param {number|null} opts.branchId - null/undefined means unscoped (OM/super admin)
 */
export async function applyCreditReviewDecision(client, {
  ciId,
  branchId = null,
  reviewerId,
  status,
  approvedCreditLimit,
  approvedPaymentDueDay,
  rejectionReason,
  decisionRemarks,
}) {
  const allowed = new Set(['Approved', 'Rejected', 'Revision Requested']);
  if (!allowed.has(status)) {
    const err = new Error('Invalid status.');
    err.status = 400;
    throw err;
  }

  const params = [ciId];
  let scopeSql = 'TRUE';
  if (branchId != null && Number.isFinite(Number(branchId))) {
    params.push(Number(branchId));
    scopeSql = `ci.branch_id = $2`;
  }

  const existing = await client.query(
    `SELECT ci.*, c.first_name || ' ' || c.last_name AS customer_name
     FROM credit_investigations ci
     JOIN customers c ON c.customer_id = ci.customer_id
     WHERE ci.ci_id = $1 AND ${scopeSql}`,
    params
  );

  if (!existing.rows.length) {
    const err = new Error('Credit review not found.');
    err.status = 404;
    throw err;
  }

  const review = existing.rows[0];
  if (review.status === 'Revision Requested') {
    const err = new Error(
      'This credit review is waiting for Sales to revise and resubmit. Another Branch Manager decision is not allowed until then.'
    );
    err.status = 409;
    throw err;
  }
  if (review.status !== 'Pending') {
    const err = new Error(`This credit review is already ${review.status}.`);
    err.status = 409;
    throw err;
  }

  const remarks = cleanText(decisionRemarks);
  const rejectText = cleanText(rejectionReason);

  if (status === 'Rejected' && !rejectText && !remarks) {
    const err = new Error('Rejection reason is required.');
    err.status = 400;
    throw err;
  }
  if (status === 'Revision Requested' && !remarks && !rejectText) {
    const err = new Error('Revision instructions are required.');
    err.status = 400;
    throw err;
  }

  // Request Revision is only for first-installment / zero-limit applications.
  if (status === 'Revision Requested') {
    const reason = String(review.request_reason || review.purpose || '').trim();
    const isFirstReason = reason === 'First installment' || reason === 'Initial CI';
    const limitRes = await client.query(
      `SELECT credit_limit FROM customer_credit_info WHERE customer_id = $1`,
      [review.customer_id]
    );
    const liveLimit = limitRes.rows[0]?.credit_limit;
    const hasApprovedLimit = liveLimit != null && Number(liveLimit) > 0;
    if (hasApprovedLimit && !isFirstReason) {
      const err = new Error(
        'Request Revision is only available for first-installment applications. Approve or reject this limit increase instead.'
      );
      err.status = 400;
      throw err;
    }
  }

  let approvedLimit = null;
  let approvedDueDay = null;
  if (status === 'Approved') {
    const snapshot = parseJson(review.financial_snapshot_json, {});
    const suggested = snapshot?.suggestion?.suggested_limit;
    const requested = review.requested_credit_limit != null ? money(review.requested_credit_limit) : null;
    const current = snapshot?.financial?.credit_limit != null ? money(snapshot.financial.credit_limit) : null;

    if (approvedCreditLimit !== undefined && approvedCreditLimit !== null && approvedCreditLimit !== '') {
      approvedLimit = money(approvedCreditLimit);
    } else if (requested != null && requested > 0) {
      approvedLimit = requested;
    } else if (suggested != null && suggested > 0) {
      approvedLimit = money(suggested);
    } else if (current != null && current > 0) {
      approvedLimit = current;
    }

    if (!(approvedLimit > 0)) {
      const err = new Error('Approved credit limit is required when approving a credit review.');
      err.status = 400;
      throw err;
    }

    approvedDueDay = normalizePaymentDueDay(approvedPaymentDueDay);
    if (approvedDueDay == null) {
      const err = new Error('Payment due day (1–28) is required when approving a credit review.');
      err.status = 400;
      throw err;
    }
  }

  const previousHistory = parseJson(review.revision_history_json, []);
  const history = Array.isArray(previousHistory) ? [...previousHistory] : [];
  history.push({
    event: 'bm_decision',
    at: new Date().toISOString(),
    by: reviewerId,
    previous_status: review.status,
    new_status: status,
    remarks: remarks || rejectText || null,
    approved_credit_limit: status === 'Approved' ? approvedLimit : null,
    approved_payment_due_day: status === 'Approved' ? approvedDueDay : null,
  });

  const updated = await client.query(
    `UPDATE credit_investigations
     SET status = $1::text,
         approved_by = $2,
         rejection_reason = CASE WHEN $1::text = 'Rejected' THEN COALESCE($3::text, rejection_reason) ELSE rejection_reason END,
         decision_remarks = COALESCE($4::text, decision_remarks),
         approved_credit_limit = CASE WHEN $1::text = 'Approved' THEN $5::numeric ELSE approved_credit_limit END,
         approved_payment_due_day = CASE WHEN $1::text = 'Approved' THEN $8::smallint ELSE approved_payment_due_day END,
         requested_payment_due_day = CASE
           WHEN $1::text = 'Approved' AND requested_payment_due_day IS NULL THEN $8::smallint
           ELSE requested_payment_due_day
         END,
         decided_at = CURRENT_TIMESTAMP,
         revision_history_json = $7::jsonb,
         updated_at = CURRENT_TIMESTAMP
     WHERE ci_id = $6
     RETURNING *`,
    [status, reviewerId, rejectText, remarks, approvedLimit, ciId, JSON.stringify(history), approvedDueDay]
  );

  if (status === 'Approved') {
    await client.query(
      `INSERT INTO customer_credit_info (
         customer_id, credit_limit, payment_due_day, monthly_income, approved_by, approved_date, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, CURRENT_DATE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT (customer_id) DO UPDATE SET
         credit_limit = EXCLUDED.credit_limit,
         payment_due_day = EXCLUDED.payment_due_day,
         monthly_income = COALESCE(customer_credit_info.monthly_income, EXCLUDED.monthly_income),
         approved_by = EXCLUDED.approved_by,
         approved_date = EXCLUDED.approved_date,
         updated_at = CURRENT_TIMESTAMP`,
      [
        review.customer_id,
        approvedLimit,
        approvedDueDay,
        review.monthly_income || 0,
        reviewerId,
      ]
    );
  }

  return {
    row: updated.rows[0],
    customerName: review.customer_name,
    submittedBy: review.submitted_by,
    approvedLimit,
    approvedPaymentDueDay: approvedDueDay,
    branchId: review.branch_id ?? updated.rows[0]?.branch_id ?? null,
  };
}

export function mapCreditReviewApiRow(row, { liveEvidence = null } = {}) {
  const snapshot = parseJson(row.financial_snapshot_json, {});
  const riskReasons = parseJson(row.risk_reasons_json, []);
  const flags = parseJson(row.delinquency_flags_json, []);
  const payments = parseJson(row.payment_history_json, []);

  const displayStatus = row.status === 'Pending'
    ? 'Needs Decision'
    : row.status === 'Revision Requested'
      ? 'Needs More Info'
      : row.status;
  const revisionHistory = parseJson(row.revision_history_json, []);

  return {
    ci_id: row.ci_id,
    customer_id: row.customer_id,
    branch_id: row.branch_id,
    status: row.status,
    display_status: displayStatus,
    request_reason: row.request_reason || row.purpose || null,
    purpose: row.purpose,
    requested_credit_limit: row.requested_credit_limit != null ? money(row.requested_credit_limit) : null,
    requested_payment_due_day: normalizePaymentDueDay(row.requested_payment_due_day),
    request_remarks: row.request_remarks || row.form_remarks || null,
    form_remarks: row.form_remarks,
    risk_level: row.risk_level || row.leaflet_classification || null,
    risk_score: row.risk_score ?? null,
    risk_reasons: Array.isArray(riskReasons) ? riskReasons : (Array.isArray(flags) ? flags : []),
    approved_credit_limit: row.approved_credit_limit != null ? money(row.approved_credit_limit) : null,
    approved_payment_due_day: normalizePaymentDueDay(row.approved_payment_due_day),
    decision_remarks: row.decision_remarks || null,
    rejection_reason: row.rejection_reason || null,
    decided_at: row.decided_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    resubmitted_at: row.resubmitted_at || null,
    customer_name: row.customer_name,
    customer_code: row.customer_code,
    contact_phone: row.contact_phone || null,
    branch_name: row.branch_name,
    submitted_by_name: row.submitted_by_name,
    approved_by_name: row.approved_by_name,
    assigned_sales_agent_id: row.assigned_sales_agent_id || null,
    assigned_sales_agent_name: row.assigned_sales_agent_name || null,
    account_manager_name: row.account_manager_name || null,
    outstanding_balance: row.outstanding_balance != null ? money(row.outstanding_balance) : null,
    live_credit_limit: row.live_credit_limit != null ? money(row.live_credit_limit) : null,
    live_payment_due_day: normalizePaymentDueDay(row.live_payment_due_day),
    revision_history: Array.isArray(revisionHistory) ? revisionHistory : [],
    snapshot,
    live: liveEvidence || null,
    // legacy compatibility fields used by older UI mappers
    monthly_income: row.monthly_income,
    business_type: row.business_type,
    references_summary: row.references_summary,
    delinquency_status: row.delinquency_status,
    leaflet_classification: row.leaflet_classification || row.risk_level,
    delinquency_flags_json: Array.isArray(riskReasons) && riskReasons.length ? riskReasons : flags,
    payment_history_json: Array.isArray(payments) ? payments : (snapshot?.financial?.payment_history || []),
  };
}
