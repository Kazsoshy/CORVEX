import express from 'express';
import bcrypt from 'bcryptjs';
import { linkReferralCustomer } from '../lib/purchaseRequests.js';
import { customerCoordError } from '../lib/customerLocation.js';
import { allow, assertSameBranch, canViewCustomerFinancialDetails, isUnscoped, ROLE_SETS } from '../middleware/auth.js';
import {
  createPortalInvitation,
  resendPortalInvitation,
  dispatchPortalActivationEmail,
  attachPortalAccountStatus,
  recordPortalInviteDispatch,
  isCustomerLoginEmail,
  assertCustomerLoginEmailAvailable,
  createActiveCustomerLogin,
  issueCustomerLoginTemporaryPassword,
} from '../lib/customerPortal.js';
import {
  isValidEmailFormat,
  normalizeEmail,
  sendEmailOtpChallenge,
  verifyEmailOtpChallenge,
  verifyEmailVerificationToken,
} from '../lib/customerEmailOtp.js';
import { AUDIT_STATUS, writeAuditFromReq } from '../lib/auditLog.js';
import { generateTemporaryPassword } from '../lib/initialCredentials.js';
import { fulfillPasswordResetRequestsForUser } from '../lib/passwordResetRequests.js';
import {
  PRIVACY_NOTICE_REQUIRED_MESSAGE,
  PRIVACY_NOTICE_VERSION,
} from '../lib/privacyNotice.js';
import { requireCreditConsent } from '../lib/creditConsent.js';
import {
  notifyCustomerAccountStatus,
  notifyCustomerCreated,
  notifyCustomerProfileUpdated,
  notifyTerritoryReviewDecided,
  notifyTerritoryReviewSubmitted,
  writeCustomerAudit,
} from '../lib/customerNotifications.js';
import { resolveAlertsBySourceKey } from '../lib/operationalAlerts.js';
import {
  LONG_OVERDUE_DAYS,
  OVERDUE_CUSTOMER_SQL,
  paymentStandingFromFlags,
  collectorCustomerScopeSql,
} from '../lib/customerStanding.js';
import {
  explainOverdueAccount,
  loadOverdueAccounts,
  loadOverdueExplanations,
  overdueAgingMinDays,
} from '../lib/branchReports.js';
import { createCreditReview } from '../lib/creditReview.js';
import {
  findCustomerDuplicates,
  limitedMatchCard,
  digitsOnly,
} from '../lib/customerDuplicateLookup.js';
import {
  customerAddressParts,
  geocodeCustomerAddress,
  persistCustomerGeocode,
} from '../lib/customerGeocode.js';
import { assertPrimaryCollectorTerritory } from '../lib/collectorTerritoryStaffing.js';
import {
  BRANCH_SAW_RANK_SUBQUERY,
  canViewCustomerSawRank,
  loadCustomerSawRank,
  mapSawRankRow,
} from '../lib/customerSawRank.js';
import {
  createBranchTransferRequest,
  findOpenBranchTransferForCustomer,
  listBranchTransfers,
  getBranchTransferById,
  deriveTransferProgress,
  receivingBmSubmitTransfer,
  resubmitBranchTransferBySa,
  sourceBmSubmitTransfer,
  omDecideTransfer,
} from '../lib/customerBranchTransfer.js';
import {
  notifyBranchTransferSubmitted,
  notifyBranchTransferReturnedToSa,
  notifyBranchTransferPendingSource,
  notifyBranchTransferPendingOm,
  notifyBranchTransferRejected,
  notifyBranchTransferApproved,
} from '../lib/branchTransferNotifications.js';

function transferCustomerLabel(row) {
  return [row?.first_name, row?.last_name].filter(Boolean).join(' ')
    || row?.customer_code
    || (row?.customer_id != null ? `Customer #${row.customer_id}` : 'Customer');
}

/** Stable advisory-lock key for concurrent cash registration by phone. */
const CUSTOMER_CREATE_PHONE_LOCK_NS = 748392210;
function phoneAdvisoryKey(phoneDigits) {
  const digits = String(phoneDigits || '');
  let h = 0;
  for (let i = 0; i < digits.length; i += 1) {
    h = ((h << 5) - h + digits.charCodeAt(i)) | 0;
  }
  return h || 1;
}

const GOVERNMENT_ID_TYPES = new Set([
  'Philippine National ID',
  "Driver's License",
  'Passport',
  'UMID',
  'SSS ID',
  'PhilHealth ID',
  'Postal ID',
  "Voter's ID",
  'PRC ID',
  'Other',
]);

const ID_VERIFICATION_STATUSES = new Set(['Unverified', 'Pending Review', 'Verified']);

const CIVIL_STATUSES = new Set([
  'Single',
  'Married',
  'Widowed',
  'Separated',
  'Annulled',
  'Divorced',
]);

function parseOptionalCoord(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function normalizeIdPhoto(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const photo = String(value).trim();
  if (!photo.startsWith('data:image/')) {
    throw new Error('id_photo must be a valid image upload.');
  }
  if (photo.length > 900_000) {
    throw new Error('id_photo is too large. Use a smaller image.');
  }
  return photo;
}

function cleanPart(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text || null;
}

function composeAddress(parts = {}) {
  return [
    parts.address_street,
    parts.address_barangay,
    parts.address_city,
    parts.address_province,
    parts.address_region,
    parts.address_zip,
  ]
    .map((part) => cleanPart(part))
    .filter(Boolean)
    .join(', ');
}

function namesMatchCustomer(customerName, contactName) {
  const normalize = (value) => String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  const left = normalize(customerName);
  const right = normalize(contactName);
  return Boolean(left && right && left === right);
}

function phonesMatch(a, b) {
  const digits = (value) => String(value || '').replace(/\D/g, '');
  const left = digits(a);
  const right = digits(b);
  if (!left || !right) return false;
  return left === right || left.endsWith(right) || right.endsWith(left);
}

function salesAgentDisplayName(user) {
  if (!user) return 'Sales Agent';
  return user.fullName
    || user.full_name
    || [user.first_name, user.last_name].filter(Boolean).join(' ')
    || 'Sales Agent';
}

function buildPortalApiPayload(portalMeta, emailResult) {
  const emailSent = Boolean(emailResult?.sent);
  return {
    status: 'invited',
    email: portalMeta.portalEmail,
    expiresAt: portalMeta.expiresAt,
    emailSent,
    emailSkipped: Boolean(emailResult?.skipped),
    ...(emailSent ? {} : { activationUrl: portalMeta.activationUrl }),
    ...(emailResult?.error ? { emailError: emailResult.error } : {}),
  };
}

async function loadSalesAgentContact(pool, userId) {
  if (!userId) return { name: null, email: null };
  const result = await pool.query(
    `SELECT email,
            COALESCE(NULLIF(TRIM(full_name), ''), CONCAT_WS(' ', first_name, last_name)) AS display_name
     FROM users WHERE id = $1`,
    [userId]
  );
  const row = result.rows[0];
  if (!row) return { name: null, email: null };
  return { name: row.display_name, email: row.email };
}

const router = express.Router();
router.use(allow(ROLE_SETS.customerRead, ROLE_SETS.customerWrite));

const PURCHASE_VOLUME_UNITS_SQL = `
  COALESCE((
    SELECT SUM(sii.quantity)::INTEGER
    FROM sales_invoice_items sii
    JOIN sales_invoices si ON si.sales_invoices_id = sii.invoices_id
    WHERE si.customer_id = c.customer_id
  ), 0)`;

const CUSTOMER_SELECT_CORE = `
         c.customer_id,
         c.customer_code,
         c.customer_type,
         c.business_name,
         c.registration_profile_json,
         c.estimated_monthly_revenue,
         c.estimated_monthly_expenses,
         c.existing_obligations,
         c.branch_id,
         c.account_manager_id,
         c.assigned_sales_agent_id,
         c.territory_id,
         t.territory_name,
         c.first_name,
         c.middle_name,
         c.last_name,
         c.name_suffix,
         c.mothers_maiden_name,
         c.civil_status,
         c.address,
         c.address_region,
         c.address_province,
         c.address_city,
         c.address_barangay,
         c.address_street,
         c.address_zip,
         c.latitude,
         c.longitude,
         COALESCE(c.location_verified, FALSE) AS location_verified,
         c.location_verified_at,
         c.location_verified_by,
         c.contact_phone,
         c.contact_person_fname,
         c.contact_person_mname,
         c.contact_person_lname,
         c.contact_person_phone,
         c.contact_person_relationship,
         c.secondary_contact_fname,
         c.secondary_contact_lname,
         c.secondary_contact_phone,
         c.secondary_contact_relationship,
         c.status,
         c.user_id,
         c.portal_email,
         c.portal_status,
         (SELECT i.expires_at
            FROM customer_portal_invitations i
           WHERE i.customer_id = c.customer_id
           ORDER BY i.invitation_id DESC
           LIMIT 1) AS portal_invite_expires_at,
         (SELECT i.activated_at
            FROM customer_portal_invitations i
           WHERE i.customer_id = c.customer_id
           ORDER BY i.invitation_id DESC
           LIMIT 1) AS portal_invite_activated_at,
         c.id_type,
         c.id_number,
         c.id_photo,
         c.id_verification_status,
         c.privacy_notice_acknowledged_at,
         c.privacy_notice_version,
         c.marketing_opt_in,
         c.phone_verification_status,
         c.email_verification_status,
         c.identity_match_json,
         c.identity_review_note,
         c.identity_reviewed_by,
         c.identity_reviewed_at,
         c.source_assignment_id,
         c.territory_override_note,
         c.created_at,
         c.updated_at,
         b.name AS branch_name,
         COALESCE(NULLIF(TRIM(mgr.full_name), ''), TRIM(CONCAT_WS(' ', mgr.first_name, mgr.last_name))) AS account_manager_name,
         COALESCE(NULLIF(TRIM(agent.full_name), ''), TRIM(CONCAT_WS(' ', agent.first_name, agent.last_name))) AS assigned_sales_agent_name,
         ${PURCHASE_VOLUME_UNITS_SQL} AS "purchaseVolumeUnits"`;

const OUTSTANDING_BALANCE_SQL = `COALESCE((
  SELECT outstanding_balance FROM customer_activity WHERE customer_id = c.customer_id
), 0)`;

router.get('/', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    let {
      branch_id,
      status,
      search,
      standing,
      name_search,
      territory_id,
      assigned_sales_agent_id,
      agent,
      eligibility,
      page = 1,
      limit = 20,
      include_stats,
      sort_by: sortByRaw,
      sort_dir: sortDirRaw,
    } = req.query;

    if (!branch_id && req.currentUser && req.currentUser.branchId) {
      branch_id = String(req.currentUser.branchId);
    }

    const conditions = [];
    const params = [];
    let pIdx = 1;

    if (branch_id) { conditions.push(`c.branch_id = $${pIdx++}`); params.push(Number(branch_id)); }
    if (status)    { conditions.push(`c.status = $${pIdx++}`);    params.push(status); }

    // Collectors: permanent book + today's published route only (not full branch / cover book).
    if (req.currentUser?.roleSlug === 'collector' && req.currentUser?.id) {
      conditions.push(collectorCustomerScopeSql('c', `$${pIdx}`));
      params.push(req.currentUser.id);
      pIdx += 1;
    }

    // Match list "creditLimit" column: Cash = no approved limit; Credit = limit > 0.
    const creditLimitExpr = `COALESCE((
      SELECT cci.credit_limit FROM customer_credit_info cci WHERE cci.customer_id = c.customer_id LIMIT 1
    ), 0)`;
    const eligibilityKey = String(eligibility || req.query.eligibility || '').trim().toLowerCase();
    if (eligibilityKey === 'cash') {
      conditions.push(`${creditLimitExpr} <= 0`);
    } else if (eligibilityKey === 'credit' || eligibilityKey === 'installment') {
      conditions.push(`${creditLimitExpr} > 0`);
    }
    const salesAgentFilter = Number(assigned_sales_agent_id || agent);
    if (Number.isInteger(salesAgentFilter) && salesAgentFilter > 0) {
      conditions.push(`c.assigned_sales_agent_id = $${pIdx++}`);
      params.push(salesAgentFilter);
    }
    if (territory_id === 'none' || territory_id === 'null') {
      conditions.push(`c.territory_id IS NULL`);
    } else if (territory_id) {
      conditions.push(`c.territory_id = $${pIdx++}`);
      params.push(Number(territory_id));
    }
    if (search) {
      const searchFields = name_search === 'true'
        ? `
        CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name) ILIKE $${pIdx}
        OR c.business_name ILIKE $${pIdx}
        OR c.customer_code ILIKE $${pIdx}
        OR c.contact_phone ILIKE $${pIdx}
      `
        : `
        c.first_name ILIKE $${pIdx}
        OR c.last_name ILIKE $${pIdx}
        OR c.middle_name ILIKE $${pIdx}
        OR c.customer_code ILIKE $${pIdx}
        OR c.address ILIKE $${pIdx}
        OR c.address_region ILIKE $${pIdx}
        OR c.address_province ILIKE $${pIdx}
        OR c.address_city ILIKE $${pIdx}
        OR c.address_barangay ILIKE $${pIdx}
        OR c.address_street ILIKE $${pIdx}
        OR c.contact_phone ILIKE $${pIdx}
        OR t.territory_name ILIKE $${pIdx}
        OR b.name ILIKE $${pIdx}
        OR CONCAT(COALESCE(c.first_name, ''), ' ', COALESCE(c.last_name, '')) ILIKE $${pIdx}
        OR CONCAT(COALESCE(c.contact_person_fname, ''), ' ', COALESCE(c.contact_person_lname, '')) ILIKE $${pIdx}
      `;
      conditions.push(`(
        ${searchFields}
      )`);
      params.push(`%${search}%`);
      pIdx += 1;
    }

    const standingKey = String(standing || '').trim().toLowerCase().replace(/\s+/g, '_');
    if (standingKey === 'with_balance') {
      // Collector-compatible: any positive outstanding balance (may include Overdue).
      conditions.push(`${OUTSTANDING_BALANCE_SQL} > 0`);
    } else if (standingKey === 'has_balance') {
      conditions.push(`${OUTSTANDING_BALANCE_SQL} > 0`);
      conditions.push(`NOT (${OVERDUE_CUSTOMER_SQL})`);
    } else if (standingKey === 'current') {
      conditions.push(`${OUTSTANDING_BALANCE_SQL} <= 0`);
    } else if (standingKey === 'overdue') {
      conditions.push(OVERDUE_CUSTOMER_SQL);
    } else if (standingKey === 'long_overdue') {
      // 61+ days past due (same threshold as BM delinquency "long").
      conditions.push(OVERDUE_CUSTOMER_SQL);
      conditions.push(`COALESCE(
        GREATEST(
          0,
          (
            (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
            - (
              SELECT MIN(si.due_date)::date
              FROM sales_invoices si
              LEFT JOIN (
                SELECT sales_id, COALESCE(SUM(payment_amount), 0) AS paid
                FROM credit_history WHERE sales_id IS NOT NULL GROUP BY sales_id
              ) ip ON ip.sales_id = si.sales_invoices_id
              WHERE si.customer_id = c.customer_id
                AND si.status IN ('Confirmed', 'Pending Review')
                AND si.due_date IS NOT NULL
                AND si.due_date < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
                AND COALESCE(ip.paid, 0) < COALESCE(si.final_obligation, si.total_amount)
            )
          )
        ),
        0
      ) >= ${LONG_OVERDUE_DAYS}`);
    } else if (standingKey === 'assigned_today') {
      if (req.currentUser?.roleSlug !== 'collector' || !req.currentUser?.id) {
        return res.status(403).json({
          success: false,
          message: 'Assigned Today filter is only available to collectors.',
        });
      }
      conditions.push(`EXISTS (
        SELECT 1
        FROM field_visits fv
        WHERE fv.customer_id = c.customer_id
          AND fv.user_id = $${pIdx}
          AND fv.visit_type = 'Collection'
          AND fv.scheduled_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
      )`);
      params.push(req.currentUser.id);
      pIdx += 1;
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (Number(page) - 1) * Number(limit);

    const sortKey = String(sortByRaw || 'created_at').trim().toLowerCase();
    const sortDir = String(sortDirRaw || 'desc').trim().toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    const SORT_MAP = {
      name: `LOWER(TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name))) ${sortDir} NULLS LAST, c.customer_id DESC`,
      code: `c.customer_code ${sortDir} NULLS LAST, c.customer_id DESC`,
      territory: `LOWER(COALESCE(t.territory_name, '')) ${sortDir} NULLS LAST, c.customer_id DESC`,
      outstanding: `"outstandingBalance" ${sortDir} NULLS LAST, c.customer_id DESC`,
      credit_limit: `"creditLimit" ${sortDir} NULLS LAST, c.customer_id DESC`,
      status: `c.status ${sortDir}, c.customer_id DESC`,
      created_at: `c.created_at ${sortDir} NULLS LAST, c.customer_id DESC`,
    };
    // SAW rank columns are Branch Manager only.
    const includeSawRank = canViewCustomerSawRank(req.currentUser?.roleSlug);
    if (includeSawRank) {
      SORT_MAP.saw_rank = `saw_rank.branch_rank ${sortDir} NULLS LAST, c.customer_id DESC`;
    }
    const orderSql = SORT_MAP[sortKey] || SORT_MAP.created_at;
    const sawRankSelect = includeSawRank
      ? 'saw_rank.branch_rank AS "sawBranchRank", saw_rank.branch_total AS "sawBranchTotal", saw_rank.score AS "sawScore", saw_rank.generated_at AS "sawGeneratedAt",'
      : '';
    const sawRankJoin = includeSawRank
      ? `LEFT JOIN (${BRANCH_SAW_RANK_SUBQUERY}) saw_rank ON saw_rank.customer_id = c.customer_id`
      : '';

    const countResult = await pool.query(
      `SELECT COUNT(*) FROM customers c
       LEFT JOIN territories t ON t.territory_id = c.territory_id
       LEFT JOIN branches b ON b.id = c.branch_id
       ${where}`,
      params
    );
    const total = Number(countResult.rows[0].count);

    let activityColumns = `
      ${OUTSTANDING_BALANCE_SQL} AS "outstandingBalance",
    `;
    try {
      const tableCheck = await pool.query(`SELECT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'customer_activity')`);
      if (tableCheck.rows[0]?.exists) {
        activityColumns = `
          ${OUTSTANDING_BALANCE_SQL} AS "outstandingBalance",
          COALESCE(TO_CHAR((SELECT last_sales_visit FROM customer_activity WHERE customer_id = c.customer_id), 'YYYY-MM-DD'), '') AS "lastVisitDate",
          COALESCE(TO_CHAR((SELECT last_collection_date FROM customer_activity WHERE customer_id = c.customer_id), 'YYYY-MM-DD'), '') AS "lastCollectionDate",
          (
            SELECT TO_CHAR(MIN(si.due_date), 'YYYY-MM-DD')
            FROM sales_invoices si
            LEFT JOIN (
              SELECT sales_id, COALESCE(SUM(payment_amount), 0) AS paid
              FROM credit_history WHERE sales_id IS NOT NULL GROUP BY sales_id
            ) ip ON ip.sales_id = si.sales_invoices_id
            WHERE si.customer_id = c.customer_id
              AND si.status IN ('Confirmed', 'Pending Review')
              AND si.due_date IS NOT NULL
              AND COALESCE(ip.paid, 0) < COALESCE(si.final_obligation, si.total_amount)
          ) AS "earliestDueDate",
          (${OVERDUE_CUSTOMER_SQL}) AS "hasOverdueInvoice",
          CASE
            WHEN NOT (${OVERDUE_CUSTOMER_SQL})
              THEN 0
            ELSE COALESCE(
              GREATEST(
                0,
                (
                  (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
                  - (
                    SELECT MIN(si.due_date)::date
                    FROM sales_invoices si
                    LEFT JOIN (
                      SELECT sales_id, COALESCE(SUM(payment_amount), 0) AS paid
                      FROM credit_history WHERE sales_id IS NOT NULL GROUP BY sales_id
                    ) ip ON ip.sales_id = si.sales_invoices_id
                    WHERE si.customer_id = c.customer_id
                      AND si.status IN ('Confirmed', 'Pending Review')
                      AND si.due_date IS NOT NULL
                      AND si.due_date < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
                      AND COALESCE(ip.paid, 0) < COALESCE(si.final_obligation, si.total_amount)
                  )
                )
              ),
              0
            )
          END AS "daysOverdue",
          (SELECT updated_at FROM customer_activity WHERE customer_id = c.customer_id) AS "activityUpdatedAt",
        `;
      }
    } catch (err) {
      console.error('[Customers] customer_activity check failed:', err.message);
    }

    const creditColumns = `
      COALESCE((
        SELECT cci.credit_limit FROM customer_credit_info cci WHERE cci.customer_id = c.customer_id LIMIT 1
      ), 0) AS "creditLimit",
      (
        SELECT ci.ci_id
        FROM credit_investigations ci
        WHERE ci.customer_id = c.customer_id
          AND ci.status IN ('Pending', 'Revision Requested')
        ORDER BY ci.created_at DESC
        LIMIT 1
      ) AS "openCiId",
      (
        SELECT ci.status
        FROM credit_investigations ci
        WHERE ci.customer_id = c.customer_id
          AND ci.status IN ('Pending', 'Revision Requested')
        ORDER BY ci.created_at DESC
        LIMIT 1
      ) AS "openCiStatus",
    `;

    const result = await pool.query(
      `SELECT
         ${CUSTOMER_SELECT_CORE},
         ${activityColumns}
         ${creditColumns}
         ${sawRankSelect}
         COALESCE(c.contact_phone, '') AS phone
       FROM customers c
       LEFT JOIN branches b ON b.id = c.branch_id
       LEFT JOIN users mgr ON mgr.id = c.account_manager_id
       LEFT JOIN users agent ON agent.id = c.assigned_sales_agent_id
       LEFT JOIN territories t ON t.territory_id = c.territory_id
       ${sawRankJoin}
       ${where}
       ORDER BY ${orderSql}
       LIMIT $${pIdx++} OFFSET $${pIdx++}`,
      [...params, Number(limit), offset]
    );

    const data = result.rows.map((row) => {
      const outstandingBalance = Number(row.outstandingBalance) || 0;
      const hasOverdueInvoice = Boolean(row.hasOverdueInvoice);
      const paymentStatus = paymentStandingFromFlags({
        outstandingBalance,
        hasOverdueInvoice,
      });
      const creditLimit = Number(row.creditLimit) || 0;
      const { sawBranchRank, sawBranchTotal, sawScore, sawGeneratedAt, ...rest } = row;
      return {
        ...attachPortalAccountStatus(rest),
        ...(includeSawRank
          ? {
            sawRank: mapSawRankRow({
              branch_rank: sawBranchRank,
              branch_total: sawBranchTotal,
              score: sawScore,
              generated_at: sawGeneratedAt,
            }),
          }
          : {}),
        outstanding_balance: outstandingBalance,
        approved_credit_limit: creditLimit,
        available_credit: creditLimit - outstandingBalance,
        has_overdue_invoice: hasOverdueInvoice,
        paymentStatus,
        paymentStanding: paymentStatus,
      };
    });

    let stats = null;
    if (String(include_stats || '') === '1' || String(include_stats || '').toLowerCase() === 'true') {
      const statsParams = [];
      const statsConditions = [];
      if (branch_id) {
        statsParams.push(Number(branch_id));
        statsConditions.push(`c.branch_id = $1`);
      }
      const statsWhere = statsConditions.length ? `WHERE ${statsConditions.join(' AND ')}` : '';
      const statsResult = await pool.query(
        `SELECT
           COUNT(*)::int AS total_customers,
           COUNT(*) FILTER (WHERE c.status = 'Active')::int AS active_customers,
           COUNT(*) FILTER (WHERE ${OVERDUE_CUSTOMER_SQL})::int AS overdue_customers,
           COUNT(*) FILTER (
             WHERE ${OUTSTANDING_BALANCE_SQL} > 0
               AND NOT (${OVERDUE_CUSTOMER_SQL})
           )::int AS has_balance_customers,
           COALESCE(SUM(${OUTSTANDING_BALANCE_SQL}), 0)::float AS total_outstanding
         FROM customers c
         ${statsWhere}`,
        statsParams
      );
      const row = statsResult.rows[0] || {};
      stats = {
        totalCustomers: Number(row.total_customers) || 0,
        activeCustomers: Number(row.active_customers) || 0,
        overdueCustomers: Number(row.overdue_customers) || 0,
        hasBalanceCustomers: Number(row.has_balance_customers) || 0,
        totalOutstanding: Number(row.total_outstanding) || 0,
      };
    }

    return res.status(200).json({
      success: true,
      data,
      pagination: {
        total,
        page: Number(page),
        limit: Number(limit),
        totalPages: Math.ceil(total / Number(limit)) || 0,
      },
      meta: stats ? { stats } : undefined,
    });
  } catch (err) {
    console.error('[Customers] GET / error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch customers.' });
  }
});

router.get('/overdue', async (req, res) => {
  try {
    const aging = String(req.query.aging || 'all').toLowerCase();
    const data = await loadOverdueAccounts(req.app.locals.pool, req.currentUser, {
      aging,
      branchId: Number(req.query.branch_id) || null,
    });
    return res.status(200).json({
      success: true,
      data,
      meta: { aging, min_days: overdueAgingMinDays(aging), count: data.length },
    });
  } catch (err) {
    console.error('[Customers] GET /overdue error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load overdue accounts.' });
  }
});

router.get('/lookup', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const actorBranchId = req.currentUser?.branchId != null ? Number(req.currentUser.branchId) : null;
    const result = await findCustomerDuplicates(pool, req.query, { actorBranchId });
    if (result.error) {
      return res.status(400).json({ success: false, message: result.error });
    }
    return res.status(200).json({
      success: true,
      data: result.matches,
      count: result.matches.length,
      summary: result.summary,
      requires_bm_verification: Boolean(result.requires_bm_verification),
    });
  } catch (err) {
    console.error('[Customers] GET /lookup error:', err.message);
    return res.status(500).json({ success: false, message: 'Lookup failed.' });
  }
});

router.post('/email-otp/send', allow(ROLE_SETS.customerWrite), async (req, res) => {
  try {
    const result = await sendEmailOtpChallenge(req.app.locals.pool, {
      email: req.body?.email,
      userId: req.currentUser?.id,
    });
    return res.status(200).json({
      success: true,
      message: 'Verification code sent.',
      data: result,
    });
  } catch (err) {
    const status = Number(err.status) || 500;
    if (status >= 500) console.error('[Customers] POST /email-otp/send error:', err.message);
    return res.status(status).json({
      success: false,
      message: err.message || 'Failed to send verification code.',
      cooldown_seconds: err.cooldownSeconds,
    });
  }
});

router.post('/email-otp/verify', allow(ROLE_SETS.customerWrite), async (req, res) => {
  try {
    const result = await verifyEmailOtpChallenge(req.app.locals.pool, {
      email: req.body?.email,
      code: req.body?.code,
      userId: req.currentUser?.id,
    });
    return res.status(200).json({
      success: true,
      message: 'Email verified.',
      data: {
        email: result.email,
        email_verification_token: result.email_verification_token,
        expires_in_seconds: result.expires_in_seconds,
      },
    });
  } catch (err) {
    const status = Number(err.status) || 500;
    if (status >= 500) console.error('[Customers] POST /email-otp/verify error:', err.message);
    return res.status(status).json({
      success: false,
      message: err.message || 'Failed to verify email code.',
    });
  }
});

router.get('/branch-transfers', allow(ROLE_SETS.customerRead, ROLE_SETS.branchOps), async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const mine = String(req.query.mine || '') === '1';
    const forOm = String(req.query.for_om || '') === '1' && isUnscoped(req.currentUser);
    const branchId = isUnscoped(req.currentUser) ? null : req.currentUser.branchId;
    const rows = await listBranchTransfers(pool, {
      branchId: mine ? null : branchId,
      status: req.query.status || null,
      forOm,
      requestedBy: mine ? req.currentUser.id : null,
      limit: req.query.limit,
    });
    const enriched = rows.map((row) => ({ ...row, progress: deriveTransferProgress(row) }));
    return res.json({ success: true, data: enriched });
  } catch (err) {
    console.error('[Customers] GET /branch-transfers error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load branch transfers.' });
  }
});

router.get('/branch-transfers/:id', allow(ROLE_SETS.customerRead, ROLE_SETS.branchOps), async (req, res) => {
  try {
    const transferId = Number(req.params.id);
    if (!Number.isInteger(transferId) || transferId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid transfer id.' });
    }
    const row = await getBranchTransferById(req.app.locals.pool, transferId);
    if (!row) {
      return res.status(404).json({ success: false, message: 'Transfer not found.' });
    }
    const actorId = Number(req.currentUser?.id || req.currentUser?.user_id);
    const isRequester = Number(row.requested_by) === actorId;
    const isBranchOps = ROLE_SETS.branchOps.includes(req.currentUser?.roleSlug);
    if (!isRequester && !isUnscoped(req.currentUser) && !isBranchOps) {
      return res.status(403).json({ success: false, message: 'Not allowed to view this transfer.' });
    }
    if (!isRequester && isBranchOps && !isUnscoped(req.currentUser)) {
      const actorBranch = Number(req.currentUser.branchId);
      if (actorBranch !== Number(row.source_branch_id) && actorBranch !== Number(row.target_branch_id)) {
        return res.status(403).json({ success: false, message: 'Transfer is outside your branch.' });
      }
    }
    return res.json({
      success: true,
      data: { ...row, progress: deriveTransferProgress(row) },
    });
  } catch (err) {
    console.error('[Customers] GET /branch-transfers/:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load transfer.' });
  }
});

router.get('/:id/open-branch-transfer', allow(ROLE_SETS.customerRead, ROLE_SETS.branchOps), async (req, res) => {
  const customerId = Number(req.params.id);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid customer id.' });
  }
  try {
    const row = await findOpenBranchTransferForCustomer(req.app.locals.pool, customerId);
    if (!row) {
      return res.json({ success: true, data: null });
    }
    const actorId = Number(req.currentUser?.id || req.currentUser?.user_id);
    const isRequester = Number(row.requested_by) === actorId;
    const isBranchOps = ROLE_SETS.branchOps.includes(req.currentUser?.roleSlug);
    if (!isRequester && !isUnscoped(req.currentUser) && !isBranchOps) {
      return res.status(403).json({ success: false, message: 'Not allowed to view this transfer.' });
    }
    return res.json({
      success: true,
      data: { ...row, progress: deriveTransferProgress(row) },
    });
  } catch (err) {
    console.error('[Customers] GET /:id/open-branch-transfer error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load open transfer.' });
  }
});

router.post('/:id/branch-transfer-requests', async (req, res) => {
  const customerId = Number(req.params.id);
  const targetBranchId = Number(
    req.body?.target_branch_id
    || req.currentUser?.branchId
    || req.currentUser?.branch_id
    || req.currentUser?.branch?.id
  );
  if (!Number.isInteger(customerId) || customerId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid customer id.' });
  }
  if (!Number.isInteger(targetBranchId) || targetBranchId <= 0) {
    return res.status(400).json({ success: false, message: 'target_branch_id is required.' });
  }
  const client = await req.app.locals.pool.connect();
  try {
    await client.query('BEGIN');
    const transfer = await createBranchTransferRequest(client, {
      customerId,
      targetBranchId,
      requestedBy: req.currentUser.id,
      reason: req.body?.reason || null,
      location: {
        address_region: req.body?.address_region,
        address_province: req.body?.address_province,
        address_city: req.body?.address_city,
        address_barangay: req.body?.address_barangay,
        address_street: req.body?.address_street,
        address: req.body?.address,
        latitude: req.body?.latitude,
        longitude: req.body?.longitude,
      },
      proposedTerritoryId: req.body?.proposed_territory_id
        ? Number(req.body.proposed_territory_id)
        : null,
    });
    await client.query('COMMIT');

    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Customer Management',
      activity: 'Branch Transfer',
      action: 'Request Branch Transfer',
      description: `Requested branch transfer #${transfer.transfer_id} for customer ${customerId}.`,
      status: AUDIT_STATUS.CREATED,
      affectedRecord: `customer_branch_transfer:${transfer.transfer_id}`,
    });

    const full = await getBranchTransferById(req.app.locals.pool, transfer.transfer_id);
    try {
      await notifyBranchTransferSubmitted(req.app.locals.pool, {
        transferId: transfer.transfer_id,
        customerName: transferCustomerLabel(full),
        targetBranchId: full.target_branch_id,
        sourceBranchId: full.source_branch_id,
      });
    } catch (notifyErr) {
      console.error('[Customers] branch transfer submit notify:', notifyErr.message);
    }
    return res.status(201).json({
      success: true,
      message: 'Branch transfer requested. Receiving Branch Manager will validate location, territory, and staffing.',
      data: { ...full, progress: deriveTransferProgress(full) },
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    const isConflict = err.status === 409 || err.code === '23505' || err.code === 'TRANSFER_IN_PROGRESS'
      || /uq_customer_branch_transfers_open/i.test(String(err.message || ''));
    if (isConflict) {
      let existingId = err.existingId || null;
      if (!existingId) {
        try {
          const open = await findOpenBranchTransferForCustomer(req.app.locals.pool, customerId);
          existingId = open?.transfer_id || null;
        } catch { /* ignore */ }
      }
      console.error('[Customers] POST /:id/branch-transfer-requests conflict:', err.message);
      return res.status(409).json({
        success: false,
        code: 'TRANSFER_IN_PROGRESS',
        message: 'A branch transfer is already in progress for this customer.',
        data: {
          transfer_id: existingId,
          status: err.existingStatus || null,
          can_resubmit: Boolean(err.canResubmit),
        },
      });
    }
    console.error('[Customers] POST /:id/branch-transfer-requests error:', err.message);
    return res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Failed to request branch transfer.',
      data: err.existingId ? { transfer_id: err.existingId } : undefined,
    });
  } finally {
    client.release();
  }
});

router.post('/branch-transfers/:id/sa-resubmit', async (req, res) => {
  const transferId = Number(req.params.id);
  const client = await req.app.locals.pool.connect();
  try {
    await client.query('BEGIN');
    const transfer = await resubmitBranchTransferBySa(client, {
      transferId,
      requestedBy: req.currentUser.id,
      reason: req.body?.reason || null,
      location: {
        address_region: req.body?.address_region,
        address_province: req.body?.address_province,
        address_city: req.body?.address_city,
        address_barangay: req.body?.address_barangay,
        address_street: req.body?.address_street,
        address: req.body?.address,
        latitude: req.body?.latitude,
        longitude: req.body?.longitude,
      },
      proposedTerritoryId: req.body?.proposed_territory_id
        ? Number(req.body.proposed_territory_id)
        : null,
    });
    await client.query('COMMIT');

    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Customer Management',
      activity: 'Branch Transfer',
      action: 'Resubmit Branch Transfer',
      description: `SA resubmitted branch transfer #${transferId}.`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `customer_branch_transfer:${transferId}`,
    });

    const full = await getBranchTransferById(req.app.locals.pool, transfer.transfer_id);
    try {
      await notifyBranchTransferSubmitted(req.app.locals.pool, {
        transferId: transfer.transfer_id,
        customerName: transferCustomerLabel(full),
        targetBranchId: full.target_branch_id,
        sourceBranchId: full.source_branch_id,
        resubmit: true,
      });
    } catch (notifyErr) {
      console.error('[Customers] branch transfer resubmit notify:', notifyErr.message);
    }
    return res.json({
      success: true,
      message: 'Transfer resubmitted to Receiving Branch Manager.',
      data: { ...full, progress: deriveTransferProgress(full) },
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    return res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Failed to resubmit transfer.',
    });
  } finally {
    client.release();
  }
});

router.get('/branch-transfers/:id/target-territories', allow(ROLE_SETS.branchOps), async (req, res) => {
  try {
    const transferId = Number(req.params.id);
    const existing = await req.app.locals.pool.query(
      `SELECT transfer_id, source_branch_id, target_branch_id, status
       FROM customer_branch_transfers WHERE transfer_id = $1`,
      [transferId]
    );
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: 'Transfer not found.' });
    }
    const row = existing.rows[0];
    // Receiving BM (or OM) lists receiving-branch territories.
    if (!isUnscoped(req.currentUser) && !assertSameBranch(res, req.currentUser, row.target_branch_id)) {
      return;
    }
    const terr = await req.app.locals.pool.query(
      `SELECT territory_id, territory_name, branch_id, barangay_name, COALESCE(status, 'Active') AS status
       FROM territories
       WHERE branch_id = $1 AND COALESCE(status, 'Active') = 'Active'
       ORDER BY territory_name ASC`,
      [row.target_branch_id]
    );
    return res.json({ success: true, data: terr.rows });
  } catch (err) {
    console.error('[Customers] GET /branch-transfers/:id/target-territories error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load territories.' });
  }
});

router.post('/branch-transfers/:id/receiving-submit', allow(ROLE_SETS.branchOps), async (req, res) => {
  const transferId = Number(req.params.id);
  const client = await req.app.locals.pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      `SELECT * FROM customer_branch_transfers WHERE transfer_id = $1 FOR UPDATE`,
      [transferId]
    );
    if (!existing.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Transfer not found.' });
    }
    if (!assertSameBranch(res, req.currentUser, existing.rows[0].target_branch_id)) {
      await client.query('ROLLBACK');
      return;
    }
    const transfer = await receivingBmSubmitTransfer(client, {
      transferId,
      receivingBmId: req.currentUser.id,
      decision: req.body?.decision || 'confirm',
      targetTerritoryId: req.body?.target_territory_id
        ? Number(req.body.target_territory_id)
        : null,
      assignedSalesAgentId: req.body?.assigned_sales_agent_id
        ? Number(req.body.assigned_sales_agent_id)
        : null,
      accountManagerId: req.body?.account_manager_id
        ? Number(req.body.account_manager_id)
        : null,
      note: req.body?.note || req.body?.remarks || null,
    });
    await client.query('COMMIT');

    const decisionLabel = String(req.body?.decision || 'confirm').trim().toLowerCase();
    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Customer Management',
      activity: 'Branch Transfer',
      action: decisionLabel === 'return' || decisionLabel === 'needs_revision' || decisionLabel === 'revision'
        ? 'Receiving Return to SA'
        : 'Receiving Confirm Territory & Staffing',
      description: `Receiving BM updated branch transfer #${transferId} (${transfer.status}).`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `customer_branch_transfer:${transferId}`,
    });

    const full = await getBranchTransferById(req.app.locals.pool, transfer.transfer_id);
    try {
      if (transfer.status === 'Returned to SA') {
        await notifyBranchTransferReturnedToSa(req.app.locals.pool, {
          transferId,
          customerName: transferCustomerLabel(full),
          requestedBy: full.requested_by,
          note: full.revision_note,
        });
      } else if (transfer.status === 'Pending Source') {
        await notifyBranchTransferPendingSource(req.app.locals.pool, {
          transferId,
          customerName: transferCustomerLabel(full),
          sourceBranchId: full.source_branch_id,
        });
      }
    } catch (notifyErr) {
      console.error('[Customers] branch transfer receiving notify:', notifyErr.message);
    }
    return res.json({
      success: true,
      message: transfer.status === 'Pending Source'
        ? 'Territory and staffing confirmed. Waiting on Source Branch Manager ownership release.'
        : 'Transfer returned to Sales Agent for location correction.',
      data: { ...full, progress: deriveTransferProgress(full) },
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    return res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Failed to submit receiving review.',
    });
  } finally {
    client.release();
  }
});

router.post('/branch-transfers/:id/source-submit', allow(ROLE_SETS.branchOps), async (req, res) => {
  const transferId = Number(req.params.id);
  const client = await req.app.locals.pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      `SELECT * FROM customer_branch_transfers WHERE transfer_id = $1 FOR UPDATE`,
      [transferId]
    );
    if (!existing.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Transfer not found.' });
    }
    if (!assertSameBranch(res, req.currentUser, existing.rows[0].source_branch_id)) {
      await client.query('ROLLBACK');
      return;
    }
    const transfer = await sourceBmSubmitTransfer(client, {
      transferId,
      sourceBmId: req.currentUser.id,
      decision: req.body?.decision || 'release',
      note: req.body?.note || req.body?.remarks || req.body?.reason || null,
    });
    await client.query('COMMIT');

    const sourceDecision = String(req.body?.decision || 'release').trim().toLowerCase();
    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Customer Management',
      activity: 'Branch Transfer',
      action: sourceDecision === 'reject' || sourceDecision === 'rejected'
        ? 'Source Reject Branch Transfer'
        : 'Source Release Ownership',
      description: `Source BM updated branch transfer #${transferId} (${transfer.status}).`,
      status: transfer.status === 'Rejected' ? AUDIT_STATUS.UPDATED : AUDIT_STATUS.UPDATED,
      affectedRecord: `customer_branch_transfer:${transferId}`,
    });

    const full = await getBranchTransferById(req.app.locals.pool, transfer.transfer_id);
    try {
      if (transfer.status === 'Rejected') {
        await notifyBranchTransferRejected(req.app.locals.pool, {
          transferId,
          customerName: transferCustomerLabel(full),
          requestedBy: full.requested_by,
          note: full.rejection_note,
        });
      } else if (transfer.status === 'Pending OM') {
        await notifyBranchTransferPendingOm(req.app.locals.pool, {
          transferId,
          customerName: transferCustomerLabel(full),
        });
      }
    } catch (notifyErr) {
      console.error('[Customers] branch transfer source notify:', notifyErr.message);
    }
    return res.json({
      success: true,
      message: transfer.status === 'Pending OM'
        ? 'Ownership released. Transfer submitted to Operating Manager.'
        : `Transfer updated (${transfer.status}).`,
      data: { ...full, progress: deriveTransferProgress(full) },
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    return res.status(err.status || 500).json({ success: false, message: err.message || 'Failed to submit transfer.' });
  } finally {
    client.release();
  }
});

router.post('/branch-transfers/:id/om-decide', allow(ROLE_SETS.org), async (req, res) => {
  const transferId = Number(req.params.id);
  const client = await req.app.locals.pool.connect();
  try {
    await client.query('BEGIN');
    const result = await omDecideTransfer(client, {
      transferId,
      decision: req.body?.decision,
      note: req.body?.note || req.body?.remarks,
      omUserId: req.currentUser.id,
      assignedSalesAgentId: req.body?.assigned_sales_agent_id
        ? Number(req.body.assigned_sales_agent_id)
        : null,
      accountManagerId: req.body?.account_manager_id
        ? Number(req.body.account_manager_id)
        : null,
    });

    // Keep linked identity tickets in sync so SA waiting screens can resolve.
    if (result.applied) {
      await client.query(
        `UPDATE customer_identity_verifications
         SET status = 'Completed', updated_at = CURRENT_TIMESTAMP
         WHERE linked_transfer_id = $1 AND status = 'Transfer Linked'`,
        [transferId]
      );
    } else if (result.transfer?.status === 'Rejected') {
      await client.query(
        `UPDATE customer_identity_verifications
         SET decision_note = COALESCE(decision_note, '') || $2,
             updated_at = CURRENT_TIMESTAMP
         WHERE linked_transfer_id = $1 AND status = 'Transfer Linked'`,
        [transferId, `\nTransfer rejected: ${req.body?.note || req.body?.remarks || ''}`.trim()]
      );
    }

    await client.query('COMMIT');

    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Customer Management',
      activity: 'Branch Transfer',
      action: `OM ${String(req.body?.decision || '').trim()}`,
      description: `OM decided branch transfer #${transferId}.`,
      status: result.applied ? AUDIT_STATUS.APPROVED : AUDIT_STATUS.UPDATED,
      affectedRecord: `customer_branch_transfer:${transferId}`,
    });

    try {
      const full = await getBranchTransferById(req.app.locals.pool, transferId);
      if (result.applied) {
        await notifyBranchTransferApproved(req.app.locals.pool, {
          transferId,
          customerName: transferCustomerLabel(full),
          requestedBy: full?.requested_by,
          targetBranchId: full?.target_branch_id,
        });
      } else if (result.transfer?.status === 'Rejected') {
        await notifyBranchTransferRejected(req.app.locals.pool, {
          transferId,
          customerName: transferCustomerLabel(full),
          requestedBy: full?.requested_by,
          note: full?.rejection_note || req.body?.note || req.body?.remarks,
        });
      }
    } catch (notifyErr) {
      console.error('[Customers] branch transfer OM notify:', notifyErr.message);
    }

    return res.json({
      success: true,
      message: result.applied
        ? 'Branch transfer approved. Customer is now in the receiving branch with assigned SA and collector.'
        : `Transfer updated (${result.transfer.status}).`,
      data: result.transfer,
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    return res.status(err.status || 500).json({ success: false, message: err.message || 'Failed to decide transfer.' });
  } finally {
    client.release();
  }
});

router.get('/:id', async (req, res) => {
  try {
    const pool = req.app.locals.pool;

    const customerResult = await pool.query(
      `SELECT
         ${CUSTOMER_SELECT_CORE}
       FROM customers c
       LEFT JOIN branches b ON b.id = c.branch_id
       LEFT JOIN users mgr ON mgr.id = c.account_manager_id
       LEFT JOIN users agent ON agent.id = c.assigned_sales_agent_id
       LEFT JOIN territories t ON t.territory_id = c.territory_id
       WHERE c.customer_id = $1`,
      [req.params.id]
    );
    if (customerResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }
    if (!assertSameBranch(res, req.currentUser, customerResult.rows[0].branch_id)) return;

    if (req.currentUser?.roleSlug === 'collector' && req.currentUser?.id) {
      const { assertCollectorCustomerAccess } = await import('../lib/collectionPayment.js');
      const access = await assertCollectorCustomerAccess(pool, req.currentUser, Number(req.params.id));
      if (!access.ok) {
        return res.status(access.status || 403).json({ success: false, message: access.message });
      }
    }

    let activityResult = { rows: [] };
    let creditResult = { rows: [] };
    let paymentsResult = { rows: [] };

    try {
      const tableCheck = await pool.query(`SELECT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'customer_activity')`);
      if (tableCheck.rows[0]?.exists) {
        activityResult = await pool.query(`SELECT * FROM customer_activity WHERE customer_id = $1`, [req.params.id]);
      }
    } catch (err) {
      console.error('[Customers] customer_activity lookup failed:', err.message);
    }

    try {
      const tableCheck = await pool.query(`SELECT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'customer_credit_info')`);
      if (tableCheck.rows[0]?.exists) {
        creditResult = await pool.query(
          `SELECT cci.*, u.full_name AS approved_by_name
           FROM customer_credit_info cci
           LEFT JOIN users u ON u.id = cci.approved_by
           WHERE cci.customer_id = $1`,
          [req.params.id]
        );
      }
    } catch (err) {
      console.error('[Customers] customer_credit_info lookup failed:', err.message);
    }

    try {
      const tableCheck = await pool.query(`SELECT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'payment_methods')`);
      if (tableCheck.rows[0]?.exists) {
        paymentsResult = await pool.query(
          `SELECT cp.collectionpayment_id AS payment_id,
                  cp.receipt_number,
                  cp.amount,
                  cp.payment_date,
                  cp.status             AS payment_status,
                  cp.notes,
                  pm.method_name        AS payment_method,
                  u.full_name           AS collector_name
           FROM collection_payment cp
           LEFT JOIN payment_methods pm ON pm.payment_method_id = cp.payment_method_id
           LEFT JOIN users u ON u.id = cp.collector_id
           WHERE cp.customer_id = $1
           ORDER BY cp.payment_date DESC
           LIMIT 30`,
          [req.params.id]
        );
      }
    } catch (err) {
      console.error('[Customers] payments lookup failed:', err.message);
    }

    let recentSales = [];
    let unpaidInvoiceCount = 0;
    let hasOverdueInvoice = false;
    let earliestDueDate = null;
    let lastFieldVisitDate = null;
    let todayVisit = null;
    try {
      const [salesResult, countResult, overdue, earliestDueRes, lastVisitRes, todayVisitRes] = await Promise.all([
        pool.query(
          `SELECT si.sales_invoices_id,
                  si.invoice_number,
                  si.total_amount,
                  si.status,
                  si.invoices_date::text AS invoices_date,
                  si.due_date::text AS due_date,
                  si.pay_type,
                  si.payment_arrangement,
                  si.term_months,
                  si.monthly_amount,
                  si.first_due_date::text AS first_due_date,
                  si.discount_rate,
                  si.discount_amount,
                  si.original_total_amount,
                  si.final_obligation,
                  si.purchase_bracket,
                  si.original_maturity_date::text AS original_maturity_date,
                  -- Use final_obligation so early-settlement write-downs match remaining balance.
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
                          'status', inst.status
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
           FROM sales_invoices si
           LEFT JOIN (
             SELECT sales_id, COALESCE(SUM(payment_amount), 0) AS paid
             FROM credit_history WHERE sales_id IS NOT NULL GROUP BY sales_id
           ) ip ON ip.sales_id = si.sales_invoices_id
           WHERE si.customer_id = $1
             AND si.status IN ('Pending Review', 'Confirmed')
           ORDER BY si.invoices_date DESC, si.sales_invoices_id DESC
           LIMIT 10`,
          [req.params.id]
        ),
        pool.query(
          `SELECT COUNT(*)::int AS count
           FROM sales_invoices si
           LEFT JOIN (
             SELECT sales_id, COALESCE(SUM(payment_amount), 0) AS paid
             FROM credit_history WHERE sales_id IS NOT NULL GROUP BY sales_id
           ) ip ON ip.sales_id = si.sales_invoices_id
           WHERE si.customer_id = $1
             AND si.status IN ('Pending Review', 'Confirmed')
             AND COALESCE(ip.paid, 0) < COALESCE(si.final_obligation, si.total_amount)`,
          [req.params.id]
        ),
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
          [req.params.id]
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
          [req.params.id]
        ),
        pool.query(
          `SELECT TO_CHAR(MAX(scheduled_date), 'YYYY-MM-DD') AS last_visit_date
           FROM field_visits
           WHERE customer_id = $1
             AND status = 'Completed'
             AND visit_type = 'Collection'`,
          [req.params.id]
        ),
        req.currentUser?.id
          ? pool.query(
              `SELECT visit_id, customer_id, visit_type, scheduled_date::text AS scheduled_date,
                      status, visit_outcome, visit_remarks, visited_at
               FROM field_visits
               WHERE customer_id = $1
                 AND user_id = $2
                 AND visit_type = 'Collection'
                 AND scheduled_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
               ORDER BY visit_id DESC
               LIMIT 1`,
              [req.params.id, req.currentUser.id]
            )
          : Promise.resolve({ rows: [] }),
      ]);
      recentSales = salesResult.rows;
      unpaidInvoiceCount = countResult.rows[0]?.count || 0;
      hasOverdueInvoice = Boolean(overdue.rows[0]?.has_overdue);
      earliestDueDate = earliestDueRes.rows[0]?.earliest_due_date || null;
      lastFieldVisitDate = lastVisitRes.rows[0]?.last_visit_date || null;
      todayVisit = todayVisitRes.rows[0] || null;
    } catch (err) {
      console.error('[Customers] recent sales lookup failed:', err.message);
    }

    const outstandingBalance = Number(activityResult.rows[0]?.outstanding_balance) || 0;
    const creditLimit = Number(creditResult.rows[0]?.credit_limit) || 0;
    const canViewFinancialDetails = canViewCustomerFinancialDetails(req.currentUser?.roleSlug);
    const paymentStatus = paymentStandingFromFlags({
      outstandingBalance,
      hasOverdueInvoice,
    });
    let daysOverdue = 0;
    if (hasOverdueInvoice && earliestDueDate) {
      const manilaToday = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Manila',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
      const diff = Math.floor(
        (new Date(`${manilaToday}T12:00:00`) - new Date(`${earliestDueDate}T12:00:00`)) / 86400000
      );
      daysOverdue = Math.max(0, diff);
    }

    const activity = activityResult.rows[0] || null;
    const creditInfo = creditResult.rows[0]
      ? {
        ...creditResult.rows[0],
        approved_credit_limit: creditLimit,
        available_credit: creditLimit - outstandingBalance,
      }
      : {
        credit_limit: 0,
        approved_credit_limit: 0,
        available_credit: -outstandingBalance,
      };

    let collectionCases = [];
    if (canViewFinancialDetails) {
      try {
        const { listCustomerCollectionCases } = await import('../lib/collectionFollowUp.js');
        collectionCases = await listCustomerCollectionCases(pool, {
          customerId: req.params.id,
          limit: 20,
        });
      } catch (caseErr) {
        console.warn('[Customers] collection cases lookup skipped:', caseErr.message);
      }
    }

    let overdueReason = null;
    let overdueReasonCode = null;
    let overdueReasonDetail = null;
    let overdueReasonRecordedAt = null;
    if (hasOverdueInvoice && daysOverdue > 0) {
      try {
        const explanationByCustomer = await loadOverdueExplanations(pool, [req.params.id]);
        const far = explanationByCustomer.get(Number(req.params.id)) || null;
        const reason = explainOverdueAccount({
          activityType: far?.activityType,
          followUpReason: far?.followUpReason,
        });
        overdueReason = reason.label;
        overdueReasonCode = reason.code;
        overdueReasonDetail = far?.remarks || null;
        overdueReasonRecordedAt = far?.recordedAt || null;
      } catch (reasonErr) {
        console.warn('[Customers] overdue reason lookup skipped:', reasonErr.message);
      }
    }

    let sawRank = null;
    try {
      sawRank = await loadCustomerSawRank(pool, req.params.id, { roleSlug: req.currentUser?.roleSlug });
    } catch (rankErr) {
      console.warn('[Customers] SAW rank lookup skipped:', rankErr.message);
    }

    return res.status(200).json({
      success: true,
      data: {
        ...attachPortalAccountStatus(customerResult.rows[0]),
        sawRank,
        activity: canViewFinancialDetails ? activity : (activity ? {
          outstanding_balance: activity.outstanding_balance,
          purchase_volume: activity.purchase_volume,
          updated_at: activity.updated_at,
        } : null),
        creditInfo,
        paymentHistory: canViewFinancialDetails ? paymentsResult.rows : [],
        recentSales: canViewFinancialDetails ? recentSales : [],
        collectionCases: canViewFinancialDetails ? collectionCases : [],
        unpaidInvoiceCount,
        hasOverdueInvoice,
        earliestDueDate,
        lastFieldVisitDate,
        todayVisit,
        outstandingBalance,
        outstanding_balance: outstandingBalance,
        approved_credit_limit: creditLimit,
        available_credit: creditLimit - outstandingBalance,
        daysOverdue,
        paymentStatus,
        paymentStanding: paymentStatus,
        overdueReason,
        overdueReasonCode,
        overdueReasonDetail,
        overdueReasonRecordedAt,
        overdueReasonEditable: false,
      },
    });
  } catch (err) {
    console.error('[Customers] GET /:id error:', err.message);
    console.error('[Customers] GET /:id stack:', err.stack);
    return res.status(500).json({ success: false, message: 'Failed to fetch customer.' });
  }
});

router.post('/', async (req, res) => {
  const {
    first_name, middle_name, last_name, name_suffix, mothers_maiden_name, civil_status,
    address, latitude, longitude,
    address_region, address_province, address_city, address_barangay, address_street, address_zip,
    contact_phone, contact_person_fname, contact_person_mname, contact_person_lname,
    contact_person_phone, contact_person_relationship,
    secondary_contact_fname, secondary_contact_lname,
    secondary_contact_phone, secondary_contact_relationship,
    branch_id, territory_id, account_manager_id, status,
    create_portal_account, portal_email,
    id_type, id_number, id_photo,
    customer_type: customerTypeRaw,
    business_name: businessNameRaw,
    registration_profile: registrationProfileRaw,
    source_assignment_id: sourceAssignmentIdRaw,
    territory_override_note: territoryOverrideNoteRaw,
    estimated_monthly_revenue: estimatedMonthlyRevenueRaw,
    estimated_monthly_expenses: estimatedMonthlyExpensesRaw,
    existing_obligations: existingObligationsRaw,
    request_credit: requestCreditRaw,
    requested_credit_limit: requestedCreditLimitRaw,
    credit_request_reason: creditRequestReasonRaw,
    credit_request_remarks: creditRequestRemarksRaw,
    acknowledge_duplicate: acknowledgeDuplicateRaw,
    privacy_notice_acknowledged: privacyNoticeAcknowledgedRaw,
    privacy_notice_version: privacyNoticeVersionRaw,
    marketing_opt_in: marketingOptInRaw,
    phone_verification_status: phoneVerificationStatusRaw,
    email_verification_token: emailVerificationTokenRaw,
    cash_registration: cashRegistrationRaw,
  } = req.body;

  const isSalesAgent = req.currentUser?.roleSlug === 'sales_staff';
  const actorBranchId = req.currentUser?.branchId != null ? Number(req.currentUser.branchId) : null;
  // Branch ownership is never inferred from GPS. Sales / BM / collector always
  // inherit the authenticated user's branch. Only unscoped roles may set branch_id.
  let resolvedBranchId = null;
  if (isSalesAgent || req.currentUser?.roleSlug === 'branch_manager' || req.currentUser?.roleSlug === 'collector') {
    resolvedBranchId = actorBranchId;
  } else if (!isUnscoped(req.currentUser) && actorBranchId != null) {
    resolvedBranchId = actorBranchId;
  } else if (branch_id != null && branch_id !== '') {
    resolvedBranchId = Number(branch_id);
  } else {
    resolvedBranchId = actorBranchId;
  }

  const addressParts = {
    address_region: cleanPart(address_region),
    address_province: cleanPart(address_province),
    address_city: cleanPart(address_city),
    address_barangay: cleanPart(address_barangay),
    address_street: cleanPart(address_street),
    address_zip: cleanPart(address_zip),
  };
  const composedAddress = composeAddress(addressParts) || cleanPart(address);

  const cashRegistration = Boolean(cashRegistrationRaw)
    || String(cashRegistrationRaw || '').toLowerCase() === 'true'
    || isSalesAgent;
  // Sales Agent cash registration always creates natural-person records.
  const customerType = (cashRegistration || String(customerTypeRaw || 'Individual').trim() !== 'Business')
    ? 'Individual'
    : 'Business';
  const businessName = cleanPart(businessNameRaw);
  const maidenName = cashRegistration ? null : cleanPart(mothers_maiden_name);
  const civilStatus = cashRegistration ? null : cleanPart(civil_status);
  const nameSuffix = cleanPart(name_suffix);
  const resolvedFirstName = cleanPart(first_name)
    || (customerType === 'Business' ? cleanPart(contact_person_fname) : '');
  const resolvedLastName = cleanPart(last_name)
    || (customerType === 'Business' ? cleanPart(contact_person_lname) : '');
  if (resolvedFirstName && resolvedFirstName.length > 100) {
    return res.status(400).json({ success: false, message: 'First name must be 100 characters or fewer.' });
  }
  if (resolvedLastName && resolvedLastName.length > 100) {
    return res.status(400).json({ success: false, message: 'Last name must be 100 characters or fewer.' });
  }
  if (middle_name && String(middle_name).trim().length > 50) {
    return res.status(400).json({ success: false, message: 'Middle name must be 50 characters or fewer.' });
  }
  if (nameSuffix && nameSuffix.length > 20) {
    return res.status(400).json({ success: false, message: 'Name suffix must be 20 characters or fewer.' });
  }
  const alternateFirstName = cashRegistration ? null : cleanPart(contact_person_fname);
  const alternateMiddleName = cashRegistration ? null : cleanPart(contact_person_mname);
  const alternateLastName = cashRegistration ? null : cleanPart(contact_person_lname);
  const alternatePhone = cashRegistration ? null : cleanPart(contact_person_phone);
  const alternateRelationship = cashRegistration ? null : cleanPart(contact_person_relationship);

  if (customerType === 'Business' && !businessName) {
    return res.status(400).json({ success: false, message: 'Business name is required for business customers.' });
  }
  if (!resolvedFirstName || !resolvedLastName || !composedAddress || !contact_phone) {
    return res.status(400).json({ success: false, message: 'All required customer fields must be provided.' });
  }
  if (!cashRegistration && customerType === 'Individual') {
    if (civilStatus && !CIVIL_STATUSES.has(civilStatus)) {
    return res.status(400).json({ success: false, message: 'A valid civil status is required.' });
    }
  }
  if (!addressParts.address_province || !addressParts.address_city || !addressParts.address_barangay) {
    return res.status(400).json({
      success: false,
      message: 'Province, city/municipality, and barangay are required.',
    });
  }
  if (cashRegistration && !addressParts.address_street) {
    return res.status(400).json({
      success: false,
      message: 'House number / street / landmark is required.',
    });
  }

  const privacyAcknowledged = Boolean(privacyNoticeAcknowledgedRaw)
    || String(privacyNoticeAcknowledgedRaw || '').toLowerCase() === 'true'
    || Boolean(req.body?.privacy_notice_acknowledged_at);
  if (!privacyAcknowledged) {
    return res.status(400).json({
      success: false,
      message: PRIVACY_NOTICE_REQUIRED_MESSAGE,
    });
  }
  const privacyVersion = cleanPart(privacyNoticeVersionRaw) || PRIVACY_NOTICE_VERSION;
  const marketingOptIn = Boolean(marketingOptInRaw)
    || String(marketingOptInRaw || '').toLowerCase() === 'true';
  const phoneVerificationStatus = String(phoneVerificationStatusRaw || 'Unverified').trim() === 'Verified'
    ? 'Verified'
    : 'Unverified';

  if (!cashRegistration) {
    const customerFullName = [resolvedFirstName, middle_name, resolvedLastName].filter(Boolean).join(' ');
  const contactFullName = [contact_person_fname, contact_person_mname, contact_person_lname].filter(Boolean).join(' ');
    const alternateContactProvided = Boolean(
      contact_person_fname || contact_person_mname || contact_person_lname
        || contact_person_phone || contact_person_relationship
    );
    if (alternateContactProvided && (!contact_person_fname || !contact_person_lname
      || !contact_person_phone || !contact_person_relationship)) {
      return res.status(400).json({
        success: false,
        message: 'Complete all alternate contact fields or leave the alternate contact blank.',
      });
    }
    if (alternateContactProvided && customerType === 'Individual'
      && (namesMatchCustomer(customerFullName, contactFullName) || phonesMatch(contact_phone, contact_person_phone))) {
    return res.status(400).json({
      success: false,
      message: 'Primary contact must be someone else to call when the customer is unreachable.',
    });
    }
  }

  const idType = cashRegistration ? '' : (typeof id_type === 'string' ? id_type.trim() : '');
  const idNumber = cashRegistration ? '' : (typeof id_number === 'string' ? id_number.trim() : '');
  // Credit is a separate process for SA cash registration.
  const wantsCredit = cashRegistration
    ? false
    : (Boolean(requestCreditRaw)
      || String(requestCreditRaw || '').toLowerCase() === 'true'
      || String(req.body?.apply_for_credit || '').toLowerCase() === 'true');
  if (customerType === 'Individual' && wantsCredit) {
  if (!idType || !GOVERNMENT_ID_TYPES.has(idType)) {
    return res.status(400).json({ success: false, message: 'A valid government ID type is required.' });
  }
  if (!idNumber) {
    return res.status(400).json({ success: false, message: 'Government ID number is required.' });
    }
  }

  if (!resolvedBranchId || !Number.isFinite(resolvedBranchId)) {
    return res.status(400).json({ success: false, message: 'branch_id is required to create a customer.' });
  }
  if ((isSalesAgent || req.currentUser?.roleSlug === 'branch_manager') && actorBranchId == null) {
    return res.status(403).json({ success: false, message: 'No branch assigned. Cannot create a customer.' });
  }

  const requestedRole = String(req.body?.role || req.body?.role_slug || req.body?.roleSlug || '').trim().toLowerCase();
  if (requestedRole && !['customer', 'client'].includes(requestedRole)) {
    return res.status(403).json({
      success: false,
      message: 'Customer registration can create only a Customer login.',
    });
  }
  if (isSalesAgent && (req.body?.password || req.body?.temporaryPassword || req.body?.temporary_password)) {
    return res.status(400).json({
      success: false,
      message: 'Do not supply a password. CORVEX generates a temporary password after save.',
    });
  }

  // Sales Agent: email is a Customer login, created Active with a one-time temporary password.
  // Other writers keep the invitation workflow.
  const portalEmailNormalized = normalizeEmail(portal_email);
  const portalRequested = Boolean(portalEmailNormalized);
  if (portalRequested && isSalesAgent && !isCustomerLoginEmail(portalEmailNormalized)) {
    return res.status(400).json({
      success: false,
      message: 'Login email must be a unique address ending in @corvex.ph.',
    });
  }
  if (portalRequested && !isSalesAgent && !isValidEmailFormat(portalEmailNormalized)) {
    return res.status(400).json({ success: false, message: 'A valid portal email is required.' });
  }
  let emailVerificationStatus = 'Unverified';
  if (portalRequested && !isSalesAgent) {
    const tokenCheck = verifyEmailVerificationToken(emailVerificationTokenRaw, portalEmailNormalized);
    if (!tokenCheck.ok) {
      return res.status(400).json({
        success: false,
        message: tokenCheck.reason === 'expired'
          ? 'Email verification expired. Send a new code and verify again.'
          : 'Verify the portal email with the code we sent before registering.',
        code: 'EMAIL_VERIFICATION_REQUIRED',
      });
    }
    emailVerificationStatus = 'Verified';
  }
  let idPhotoValue = null;
  try {
    idPhotoValue = normalizeIdPhoto(id_photo) ?? null;
  } catch (photoError) {
    return res.status(400).json({ success: false, message: photoError.message });
  }

  const coordError = customerCoordError(latitude, longitude);
  if (coordError) return res.status(400).json({ success: false, message: coordError });

  const client = await req.app.locals.pool.connect();

  try {
    let lat = parseOptionalCoord(latitude);
    let lng = parseOptionalCoord(longitude);
    if (lat == null || lng == null || (lat === 0 && lng === 0)) {
      const geocoded = await geocodeCustomerAddress({
        ...addressParts,
        address: composedAddress,
      });
      if (geocoded.ok) {
        lat = geocoded.latitude;
        lng = geocoded.longitude;
      } else {
        lat = null;
        lng = null;
      }
    }

    await client.query('BEGIN');

    if (isSalesAgent && portalRequested) {
      try {
        await assertCustomerLoginEmailAvailable(client, portalEmailNormalized);
      } catch (emailErr) {
        await client.query('ROLLBACK');
        return res.status(emailErr.status || 400).json({
          success: false,
          message: emailErr.message,
          code: emailErr.code || undefined,
        });
      }
    }

    let resolvedTerritoryId = territory_id ? Number(territory_id) : null;
    const customerFullNameForLookup = [resolvedFirstName, middle_name, resolvedLastName]
      .filter(Boolean)
      .join(' ');

    let identityMatchJson = {};
    let customerStatus = isSalesAgent ? 'Active' : (status || 'Active');

    if (cashRegistration) {
      const phoneDigits = digitsOnly(contact_phone);
      if (phoneDigits) {
        await client.query(
          'SELECT pg_advisory_xact_lock($1, $2)',
          [CUSTOMER_CREATE_PHONE_LOCK_NS, phoneAdvisoryKey(phoneDigits)]
        );
      }

      const dup = await findCustomerDuplicates(client, {
        contact_phone: contact_phone.trim(),
        portal_email: portalEmailNormalized || portal_email,
        name: customerFullNameForLookup,
        address_barangay: addressParts.address_barangay,
        address: composedAddress,
        customer_code: req.body?.customer_code,
        id_number: idNumber || req.body?.id_number,
      }, { actorBranchId: resolvedBranchId });

      const exactMatches = (dup.matches || []).filter((m) => m.match_tier === 'exact');
      const possibleMatches = (dup.matches || []).filter((m) => m.match_tier === 'possible');

      if (exactMatches.length) {
        await client.query('ROLLBACK');
        const primary = exactMatches[0];
        return res.status(409).json({
          success: false,
          message: primary.same_branch
            ? 'An exact customer match already exists in your branch. Open the existing profile instead of creating a duplicate.'
            : 'An exact customer match exists in another branch. Request a branch transfer — do not create a duplicate.',
          code: primary.same_branch ? 'EXACT_SAME_BRANCH' : 'EXACT_CROSS_BRANCH',
          match_summary: 'exact',
          matches: exactMatches.map(limitedMatchCard),
          data: limitedMatchCard(primary),
        });
      }

      if (possibleMatches.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          success: false,
          message: 'Possible duplicate detected. Registration cannot continue. Review existing profiles from Find Existing Customer.',
          code: 'REQUIRES_IDENTITY_VERIFICATION',
          match_summary: 'possible',
          matches: possibleMatches.map(limitedMatchCard),
        });
      }
    }

    const requiresTerritory = customerStatus === 'Active' || customerStatus === 'Pending Identity Review';
    if (requiresTerritory && !resolvedTerritoryId) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: 'Customer must be assigned to an Active territory in the same branch.',
      });
    }

    if (resolvedTerritoryId) {
      const territoryCheck = await client.query(
        `SELECT territory_id, branch_id, COALESCE(status, 'Active') AS status
         FROM territories
         WHERE territory_id = $1`,
        [resolvedTerritoryId]
      );
      if (!territoryCheck.rows.length) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'Territory not found.' });
      }
      if (Number(territoryCheck.rows[0].branch_id) !== Number(resolvedBranchId)) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'Territory belongs to a different branch than the customer.',
        });
      }
      if (requiresTerritory && territoryCheck.rows[0].status !== 'Active') {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'Customers can only be assigned to Active territories.',
        });
      }
    }

    const assignedSalesAgentId = isSalesAgent
      ? req.currentUser.id
      : null;

    // Permanent Account Manager is the Collector relationship — not the creating Sales Agent
    // and not the territory (geography ≠ personnel).
    let resolvedAccountManagerId = account_manager_id ? Number(account_manager_id) : null;
    if (!resolvedAccountManagerId && !isSalesAgent && req.currentUser?.roleSlug === 'collector') {
      resolvedAccountManagerId = req.currentUser.id;
    }

    let crossZonePrimaryException = false;
    if (resolvedAccountManagerId && resolvedTerritoryId) {
      const zoneGate = await assertPrimaryCollectorTerritory(client, {
        collectorId: resolvedAccountManagerId,
        territoryId: resolvedTerritoryId,
        allowCrossZone: Boolean(req.body?.allow_cross_zone_assignment),
        canApproveException: ROLE_SETS.branchOps.includes(req.currentUser?.roleSlug),
      });
      if (!zoneGate.ok) {
        await client.query('ROLLBACK');
        return res.status(zoneGate.status || 400).json({
          success: false,
          message: zoneGate.message,
          code: zoneGate.code,
        });
      }
      crossZonePrimaryException = Boolean(zoneGate.exception);
    }

    const sourceAssignmentId = Number(sourceAssignmentIdRaw);
    const hasSourceAssignment = Number.isInteger(sourceAssignmentId) && sourceAssignmentId > 0;
    if (hasSourceAssignment) {
      const assignment = await client.query(
        `SELECT assignment_id, territory_id, sales_agent_id, branch_id
         FROM sales_area_assignments
         WHERE assignment_id = $1`,
        [sourceAssignmentId]
      );
      const row = assignment.rows[0];
      if (!row
        || Number(row.branch_id) !== Number(resolvedBranchId)
        || Number(row.territory_id) !== Number(resolvedTerritoryId)
        || (isSalesAgent && Number(row.sales_agent_id) !== Number(req.currentUser.id))) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'The selected territory does not match your assigned schedule.',
        });
      }
    }
    const territoryOverrideNote = cleanPart(territoryOverrideNoteRaw);
    const parseMoney = (v) => {
      if (v === undefined || v === null || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
    };
    const estimatedMonthlyRevenue = cashRegistration ? null : parseMoney(estimatedMonthlyRevenueRaw);
    const estimatedMonthlyExpenses = cashRegistration ? null : parseMoney(estimatedMonthlyExpensesRaw);
    const existingObligations = cashRegistration ? null : parseMoney(existingObligationsRaw);
    const profileInput = registrationProfileRaw && typeof registrationProfileRaw === 'object'
      ? registrationProfileRaw
      : {};
    const registrationProfile = {
      ...profileInput,
      customer_type: customerType,
      business_name: businessName || null,
      estimated_monthly_revenue: estimatedMonthlyRevenue,
      estimated_monthly_expenses: estimatedMonthlyExpenses,
      existing_obligations: existingObligations,
      requested_credit_limit: cashRegistration ? null : parseMoney(requestedCreditLimitRaw),
      preferred_payment_terms: profileInput.preferred_payment_terms || null,
      business_type: profileInput.business_type || null,
      business_category: profileInput.business_category || null,
      years_of_operation: profileInput.years_of_operation != null
        ? Number(profileInput.years_of_operation) : null,
      store_type: profileInput.store_type || null,
      supplier_references: profileInput.supplier_references || null,
      evidence_photos: Array.isArray(profileInput.evidence_photos)
        ? profileInput.evidence_photos.slice(0, 3)
        : [],
      acknowledge_duplicate: Boolean(acknowledgeDuplicateRaw),
      cash_registration: Boolean(cashRegistration),
      territory_outside_review: Boolean(territoryOverrideNote) || Boolean(profileInput.territory_outside_review),
      account_eligibility: 'Cash',
    };

    const territoryHold = Boolean(territoryOverrideNote)
      || Boolean(profileInput.territory_outside_review)
      || String(profileInput.hold_reason || '') === 'territory_exception';
    if (territoryHold) {
      if (!territoryOverrideNote) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'Territory exception note is required when registering outside coverage.',
          code: 'TERRITORY_EXCEPTION_NOTE_REQUIRED',
        });
      }
      customerStatus = 'Pending Identity Review';
      registrationProfile.hold_reason = 'territory_exception';
      registrationProfile.territory_outside_review = true;
    }

    const result = await client.query(
      `INSERT INTO customers
        (branch_id, account_manager_id, assigned_sales_agent_id, territory_id,
         first_name, middle_name, last_name, name_suffix, mothers_maiden_name, civil_status, address,
         address_region, address_province, address_city, address_barangay, address_street, address_zip,
         latitude, longitude,
         contact_phone, contact_person_fname, contact_person_mname, contact_person_lname, contact_person_phone,
         contact_person_relationship,
         secondary_contact_fname, secondary_contact_lname, secondary_contact_phone,
         secondary_contact_relationship, status,
         id_type, id_number, id_photo, id_verification_status,
         customer_type, business_name, registration_profile_json, source_assignment_id,
         territory_override_note, estimated_monthly_revenue, estimated_monthly_expenses, existing_obligations,
         privacy_notice_acknowledged_at, privacy_notice_version, marketing_opt_in,
         phone_verification_status, email_verification_status, identity_match_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,'Unverified',$34,$35,$36::jsonb,$37,$38,$39,$40,$41,
         $42,$43,$44,$45,$46,$47::jsonb)
       RETURNING customer_id, created_at`,
      [
        resolvedBranchId,
        resolvedAccountManagerId,
        assignedSalesAgentId,
        resolvedTerritoryId,
        resolvedFirstName,
        middle_name ? String(middle_name).trim() : null,
        resolvedLastName,
        nameSuffix || null,
        maidenName || null,
        civilStatus || null,
        composedAddress,
        addressParts.address_region,
        addressParts.address_province,
        addressParts.address_city,
        addressParts.address_barangay,
        addressParts.address_street,
        addressParts.address_zip,
        lat,
        lng,
        contact_phone.trim(),
        alternateFirstName,
        alternateMiddleName,
        alternateLastName,
        alternatePhone,
        alternateRelationship,
        cashRegistration ? null : cleanPart(secondary_contact_fname),
        cashRegistration ? null : cleanPart(secondary_contact_lname),
        cashRegistration ? null : cleanPart(secondary_contact_phone),
        cashRegistration ? null : cleanPart(secondary_contact_relationship),
        customerStatus,
        idType || null,
        idNumber || null,
        idPhotoValue,
        customerType,
        businessName || null,
        JSON.stringify(registrationProfile),
        hasSourceAssignment ? sourceAssignmentId : null,
        territoryOverrideNote || null,
        estimatedMonthlyRevenue,
        estimatedMonthlyExpenses,
        existingObligations,
        privacyAcknowledged ? new Date() : null,
        privacyAcknowledged ? privacyVersion : null,
        marketingOptIn,
        phoneVerificationStatus,
        emailVerificationStatus,
        JSON.stringify(identityMatchJson),
      ]
    );

    const customerId = result.rows[0].customer_id;
    const createdAt = result.rows[0].created_at || new Date();
    const generatedCode = `C-${String(customerId).padStart(3, '0')}-${new Date(createdAt).getFullYear()}`;
    await client.query(
      `UPDATE customers SET customer_code = $1 WHERE customer_id = $2`,
      [generatedCode, customerId]
    );

    await client.query(
      `INSERT INTO customer_activity (customer_id, outstanding_balance, purchase_volume)
       VALUES ($1, 0, 0)
       ON CONFLICT (customer_id) DO NOTHING`,
      [customerId]
    );

    let creditReview = null;
    if (wantsCredit) {
      const creditConsent = requireCreditConsent(req.body);
      const reason = String(creditRequestReasonRaw || 'First installment').trim() || 'First installment';
      const createdCi = await createCreditReview(client, {
        customerId,
        branchId: resolvedBranchId,
        submittedBy: req.currentUser.id,
        requestReason: reason,
        requestedCreditLimit: requestedCreditLimitRaw,
        requestedPaymentDueDay: req.body.requested_payment_due_day
          ?? req.body.preferred_payment_due_day
          ?? req.body.payment_due_day,
        requestRemarks: String(creditRequestRemarksRaw || '').trim()
          || 'Submitted with customer registration.',
        creditConsent,
      });
      creditReview = createdCi;
    }

    let portalMeta = null;
    let createdLogin = null;
    const deferPortalInvite = territoryHold && portalRequested;
    if (isSalesAgent && portalRequested && !deferPortalInvite) {
      createdLogin = await createActiveCustomerLogin(client, {
        customerId,
        branchId: resolvedBranchId,
        portalEmail: portalEmailNormalized,
        contactFirstName: resolvedFirstName,
        contactLastName: resolvedLastName,
        contactPhone: contact_phone,
      });
    } else if (portalRequested && !deferPortalInvite && !isSalesAgent) {
      portalMeta = await createPortalInvitation(client, {
        customerId,
        branchId: resolvedBranchId,
        portalEmail: portalEmailNormalized,
        contactFirstName: contact_person_fname,
        contactLastName: contact_person_lname,
      });
      console.log(`[CustomerPortal] Invitation created for customer ${customerId}: ${portalMeta.activationUrl}`);
    } else if (deferPortalInvite) {
      await client.query(
        `UPDATE customers
         SET portal_email = $1, portal_status = 'none'
         WHERE customer_id = $2`,
        [portalEmailNormalized, customerId]
      );
    } else {
      await client.query(
        `UPDATE customers SET portal_status = 'none' WHERE customer_id = $1 AND (portal_status IS NULL OR portal_status = 'none')`,
        [customerId]
      );
    }

    // Territory exception is decided in Approval Center / customer review — no operational_alerts row.

    const referralId = Number(req.body?.referral_id);
    if (Number.isInteger(referralId) && referralId > 0) {
      const linked = await linkReferralCustomer(client, {
        requestId: referralId,
        customerId,
        agentUserId: req.currentUser.id,
        branchId: resolvedBranchId,
      });
      if (!linked) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'This referral is no longer open for registration.' });
      }
    }

    await client.query('COMMIT');

    let emailResult = null;
    if (createdLogin) {
      await writeAuditFromReq(req.app.locals.pool, req, {
        module: 'Customer Management',
        activity: 'Create Customer Login',
        action: 'Create Customer Login',
        description: `Created Active Customer login for customer #${customerId} (${createdLogin.portalEmail}). A temporary password was issued; change required at first sign-in.`,
        status: AUDIT_STATUS.CREATED,
        affectedRecord: `customer:${customerId}`,
        branchId: resolvedBranchId,
      });
    } else if (portalMeta) {
      const agentContact = await loadSalesAgentContact(req.app.locals.pool, req.currentUser?.id);
      emailResult = await dispatchPortalActivationEmail(req.app.locals.pool, {
        portalMeta,
        customerFirstName: contact_person_fname,
        salesAgentName: agentContact.name || salesAgentDisplayName(req.currentUser),
        salesAgentEmail: agentContact.email || undefined,
        branchId: resolvedBranchId,
      });
      await recordPortalInviteDispatch(req.app.locals.pool, {
        customerId,
        emailResult,
      });
      await writeAuditFromReq(req.app.locals.pool, req, {
        module: 'Customer Management',
        activity: 'Customer Login Invitation',
        action: emailResult?.sent ? 'Send Customer Invitation' : 'Customer Invitation Failed',
        description: emailResult?.sent
          ? `Sent customer login invitation for customer #${customerId} to ${portalMeta.portalEmail}.`
          : `Customer login created for customer #${customerId}, but the invitation email to ${portalMeta.portalEmail} was not delivered.`,
        status: emailResult?.sent ? AUDIT_STATUS.SUCCESS : AUDIT_STATUS.FAILED,
        affectedRecord: `customer:${customerId}`,
      });
    }

    const detail = await req.app.locals.pool.query(
      `SELECT ${CUSTOMER_SELECT_CORE}
       FROM customers c
       LEFT JOIN branches b ON b.id = c.branch_id
       LEFT JOIN users mgr ON mgr.id = c.account_manager_id
       LEFT JOIN users agent ON agent.id = c.assigned_sales_agent_id
       LEFT JOIN territories t ON t.territory_id = c.territory_id
       WHERE c.customer_id = $1`,
      [customerId]
    );

    const portalPayload = createdLogin
      ? { status: 'active', email: createdLogin.portalEmail }
      : (portalMeta ? buildPortalApiPayload(portalMeta, emailResult) : null);
    const displayName = `${resolvedFirstName} ${resolvedLastName}`.trim();
    const actorLabel = salesAgentDisplayName(req.currentUser);

    let createMessage = 'Customer created.';
    if (territoryHold) {
      createMessage = 'Customer submitted for Branch Manager territory exception review. Sales stay blocked until approved.';
      if (deferPortalInvite) {
        createMessage += isSalesAgent
          ? ' Create the Customer login from the profile after approval.'
          : ' Portal invitation will send after approval.';
      }
      await notifyTerritoryReviewSubmitted(req.app.locals.pool, {
        branchId: resolvedBranchId,
        customerId,
        customerCode: generatedCode,
        customerName: displayName,
        actorName: actorLabel,
        note: territoryOverrideNote,
      });
    } else {
      if (createdLogin) {
        createMessage = `Customer created. Hand the temporary password to the customer. They must change it at first sign-in with ${createdLogin.portalEmail}.`;
      } else if (portalMeta) {
      const inbox = portalMeta.portalEmail;
      createMessage = emailResult?.sent
        ? `Customer created. Activation email sent to ${inbox}. The customer can open it and set a password.`
        : `Customer created, but the activation email could not be delivered to ${inbox}. Share the activation link or resend the invitation.`;
      if (emailResult?.error) {
        createMessage += ` (${emailResult.error})`;
      }
      }
      await notifyCustomerCreated(req.app.locals.pool, {
        branchId: resolvedBranchId,
        customerId,
        customerCode: generatedCode,
        customerName: displayName,
        actorName: actorLabel,
      });
    }

    if (creditReview?.row?.ci_id) {
      createMessage = `${createMessage.replace(/\.$/, '')}. Credit investigation #${creditReview.row.ci_id} submitted for Branch Manager review.`;
    }

    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Customer Management',
      activity: 'Create Customer',
      action: territoryHold ? 'Submit Territory Exception' : 'Create Customer',
      description: territoryHold
        ? `Submitted territory exception for ${displayName} (#${customerId}).`
        : `Created customer ${displayName}${creditReview?.row?.ci_id ? ` with CI #${creditReview.row.ci_id}` : ''}.`,
      status: AUDIT_STATUS.CREATED,
      affectedRecord: `customer:${customerId}`,
    });

    if (crossZonePrimaryException) {
      await writeAuditFromReq(req.app.locals.pool, req, {
        module: 'Customer Management',
        activity: 'Field staffing',
        action: 'Approve Cross-Zone Primary Collector',
        description: `Approved cross-zone Primary Collector #${resolvedAccountManagerId} for ${displayName} (#${customerId}) in territory #${resolvedTerritoryId}.`,
        status: AUDIT_STATUS.SUCCESS,
        affectedRecord: `customer:${customerId}`,
      });
    }

    if (createdLogin) res.setHeader('Cache-Control', 'no-store');
    return res.status(201).json({
      success: true,
      message: createMessage,
      data: attachPortalAccountStatus(detail.rows[0] || {}),
      portal: portalPayload,
      ...(createdLogin ? {
        initialCredential: {
          temporaryPassword: createdLogin.temporaryPassword,
          mustChangePassword: true,
        },
      } : {}),
      territory_hold: territoryHold,
      credit_investigation: creditReview?.row
        ? {
          ci_id: creditReview.row.ci_id,
          status: creditReview.row.status,
          requested_credit_limit: creditReview.row.requested_credit_limit,
          suggestion: creditReview.evidence?.suggestion || null,
        }
        : null,
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    console.error('[Customers] POST / error:', err.message);
    const clientMessage = err.message || 'Failed to create customer.';
    const status = err.status || (/email|portal|valid|required/i.test(clientMessage) ? 400 : 500);
    return res.status(status).json({
      success: false,
      message: clientMessage,
      data: err.existingId ? { ci_id: err.existingId } : undefined,
    });
  } finally {
    client.release();
  }
});

/**
 * BM/OM confirms the stored map pin matches the registered address.
 * Body: { verified: true|false }
 */
/**
 * REQ-PAY-08: BM/OM blacklist flag. Blocks new installment arrangements until cleared.
 * Body: { blacklisted: true|false, reason?: string }
 */
router.post('/:id/blacklist', allow(ROLE_SETS.branchOps), async (req, res) => {
  const customerId = Number(req.params.id);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid customer id.' });
  }
  const blacklisted = req.body?.blacklisted === true
    || req.body?.blacklisted === 'true'
    || req.body?.blacklisted === 1;
  const reason = req.body?.reason != null ? String(req.body.reason) : null;

  const client = await req.app.locals.pool.connect();
  try {
    const existing = await client.query(
      `SELECT customer_id, branch_id, first_name, last_name FROM customers WHERE customer_id = $1`,
      [customerId]
    );
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }
    const row = existing.rows[0];
    if (!assertSameBranch(res, req.currentUser, row.branch_id)) return;

    if (blacklisted && !(reason && String(reason).trim())) {
      return res.status(400).json({
        success: false,
        message: 'A reason is required when blacklisting an account.',
      });
    }

    await client.query('BEGIN');
    const { setCustomerBlacklist } = await import('../lib/customerBlacklist.js');
    const updated = await setCustomerBlacklist(client, {
      customerId,
      blacklisted,
      actorUserId: req.currentUser.id,
      reason,
    });
    await client.query('COMMIT');

    await writeCustomerAudit(req.app.locals.pool, {
      userId: req.currentUser?.id,
      userName: salesAgentDisplayName(req.currentUser),
      action: blacklisted ? 'Customer blacklisted' : 'Customer blacklist cleared',
      statusDetails: blacklisted
        ? `Customer ${customerId} blacklisted: ${String(reason).trim().slice(0, 200)}`
        : `Customer ${customerId} blacklist cleared (new arrangements allowed).`,
      ipAddress: req.ip,
    }).catch(() => {});

    return res.json({
      success: true,
      message: blacklisted
        ? 'Account blacklisted. New installment arrangements are blocked until cleared.'
        : 'Blacklist cleared. New installment arrangements are allowed again.',
      data: updated,
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    console.error('[Customers] POST /:id/blacklist error:', error);
    return res.status(error.status || 500).json({
      success: false,
      message: error.message || 'Failed to update blacklist.',
    });
  } finally {
    client.release();
  }
});

router.post('/:id/geocode', allow(ROLE_SETS.customerWrite), async (req, res) => {
  const customerId = Number(req.params.id);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid customer id.' });
  }
  try {
    const existing = await req.app.locals.pool.query(
      `SELECT customer_id, branch_id, address, address_street, address_barangay, address_city, address_province
       FROM customers WHERE customer_id = $1`,
      [customerId]
    );
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }
    if (!assertSameBranch(res, req.currentUser, existing.rows[0].branch_id)) return;

    const result = await persistCustomerGeocode(req.app.locals.pool, customerId, { clearOnFail: false });
    if (!result.ok) {
      return res.status(422).json({
        success: false,
        message: result.message,
        data: result.data || null,
        reason: result.reason,
      });
    }
    return res.json({
      success: true,
      message: result.message,
      data: result.data,
    });
  } catch (error) {
    console.error('[Customers] POST /:id/geocode error:', error);
    return res.status(502).json({
      success: false,
      message: 'Address lookup is unavailable. Place the map pin only after confirming the registered address.',
    });
  }
});

router.post('/geocode-preview', allow(ROLE_SETS.customerWrite), async (req, res) => {
  try {
    const parts = customerAddressParts(req.body || {});
    const result = await geocodeCustomerAddress(parts);
    if (!result.ok) {
      return res.status(422).json({
        success: false,
        message: result.message,
        reason: result.reason,
      });
    }
    return res.json({ success: true, data: result });
  } catch (error) {
    console.error('[Customers] POST /geocode-preview error:', error);
    return res.status(502).json({
      success: false,
      message: 'Address lookup is unavailable. Place the map pin manually after confirming the site.',
    });
  }
});

router.post('/:id/location-verify', allow(ROLE_SETS.branchOps), async (req, res) => {
  const customerId = Number(req.params.id);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid customer id.' });
  }
  const verified = req.body?.verified !== false && req.body?.verified !== 'false';

  try {
    const existing = await req.app.locals.pool.query(
      `SELECT customer_id, branch_id, latitude, longitude, location_verified
       FROM customers WHERE customer_id = $1`,
      [customerId]
    );
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }
    const row = existing.rows[0];
    if (!assertSameBranch(res, req.currentUser, row.branch_id)) return;

    if (verified) {
      const lat = Number(row.latitude);
      const lng = Number(row.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
        return res.status(400).json({
          success: false,
          message: 'Add a map pin before verifying the location.',
        });
      }
    }

    const result = await req.app.locals.pool.query(
      `UPDATE customers
       SET location_verified = $2,
           location_verified_at = CASE WHEN $2 THEN NOW() ELSE NULL END,
           location_verified_by = CASE WHEN $2 THEN $3 ELSE NULL END,
           updated_at = NOW()
       WHERE customer_id = $1
       RETURNING customer_id, latitude, longitude, location_verified, location_verified_at, location_verified_by`,
      [customerId, verified, req.currentUser.id]
    );

    await writeCustomerAudit(req.app.locals.pool, {
      userId: req.currentUser?.id,
      userName: salesAgentDisplayName(req.currentUser),
      action: verified ? 'Customer location verified' : 'Customer location unmarked',
      statusDetails: `Customer ${customerId}: location ${verified ? 'verified' : 'set to unverified'}`,
      ipAddress: req.ip,
    }).catch(() => {});

    return res.json({
      success: true,
      message: verified ? 'Location marked as verified.' : 'Location marked as unverified.',
      data: result.rows[0],
    });
  } catch (error) {
    console.error('[Customers] POST /:id/location-verify error:', error);
    return res.status(500).json({ success: false, message: 'Failed to update location verification.' });
  }
});

router.post('/:id/identity-review', allow(ROLE_SETS.branchOps), async (req, res) => {
  const customerId = Number(req.params.id);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid customer id.' });
  }
  const decision = String(req.body?.decision || '').trim().toLowerCase();
  if (!['approve', 'reject'].includes(decision)) {
    return res.status(400).json({
      success: false,
      message: 'decision must be approve or reject.',
    });
  }
  const note = cleanPart(req.body?.note) || cleanPart(req.body?.remarks) || null;

  const client = await req.app.locals.pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      `SELECT customer_id, branch_id, status, first_name, last_name, contact_phone,
              customer_code, portal_email, portal_status, assigned_sales_agent_id,
              registration_profile_json, territory_override_note
       FROM customers
       WHERE customer_id = $1
       FOR UPDATE`,
      [customerId]
    );
    if (!existing.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }
    const customer = existing.rows[0];
    if (!assertSameBranch(res, req.currentUser, customer.branch_id)) {
      await client.query('ROLLBACK');
      return;
    }
    if (String(customer.status) !== 'Pending Identity Review') {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: 'Only customers in Pending Identity Review can be decided here.',
      });
    }

    const profile = customer.registration_profile_json && typeof customer.registration_profile_json === 'object'
      ? customer.registration_profile_json
      : {};
    const isTerritoryHold = String(profile.hold_reason || '') === 'territory_exception'
      || Boolean(profile.territory_outside_review)
      || Boolean(customer.territory_override_note);

    const nextStatus = decision === 'approve' ? 'Active' : 'Rejected';
    const clearHold = decision === 'approve';
    const updated = await client.query(
      `UPDATE customers
       SET status = $2,
           identity_match_json = CASE WHEN $5 THEN '{}'::jsonb ELSE identity_match_json END,
           identity_review_note = $3,
           identity_reviewed_by = $4,
           identity_reviewed_at = CURRENT_TIMESTAMP,
           registration_profile_json = CASE
             WHEN $5 THEN COALESCE(registration_profile_json, '{}'::jsonb) - 'hold_reason'
             ELSE registration_profile_json
           END,
           updated_at = CURRENT_TIMESTAMP
       WHERE customer_id = $1
       RETURNING customer_id, status, identity_review_note, identity_reviewed_at`,
      [customerId, nextStatus, note, req.currentUser.id, clearHold]
    );

    // Close any legacy territory-exception alert rows (writers no longer create these).
    if (isTerritoryHold) {
      await resolveAlertsBySourceKey(client, `customer-territory-review:${customerId}`, {
        resolvedBy: req.currentUser.id,
        resolutionNote: decision === 'approve'
          ? (note || 'Territory exception approved — customer activated.')
          : (note || 'Territory exception rejected — registration declined (Rejected).'),
      });
    }

    await client.query('COMMIT');

    const displayName = [customer.first_name, customer.last_name].filter(Boolean).join(' ');
    const actorLabel = salesAgentDisplayName(req.currentUser);
    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Customer Management',
      activity: isTerritoryHold ? 'Territory Exception Review' : 'Identity Review',
      action: decision === 'approve'
        ? (isTerritoryHold ? 'Approve Territory Exception' : 'Approve Identity')
        : (isTerritoryHold ? 'Reject Territory Exception' : 'Reject Identity'),
      description: `${decision === 'approve' ? 'Approved' : 'Rejected'} ${isTerritoryHold ? 'territory exception' : 'identity review'} for ${displayName} (#${customerId}).`,
      status: decision === 'approve' ? AUDIT_STATUS.APPROVED : AUDIT_STATUS.REJECTED,
      affectedRecord: `customer:${customerId}`,
    });

    if (isTerritoryHold) {
      await notifyTerritoryReviewDecided(req.app.locals.pool, {
        salesAgentId: customer.assigned_sales_agent_id,
        customerId,
        customerCode: customer.customer_code,
        customerName: displayName,
        approved: decision === 'approve',
        note,
        actorName: actorLabel,
      });
    }

    const detail = await req.app.locals.pool.query(
      `SELECT ${CUSTOMER_SELECT_CORE}
       FROM customers c
       LEFT JOIN branches b ON b.id = c.branch_id
       LEFT JOIN users mgr ON mgr.id = c.account_manager_id
       LEFT JOIN users agent ON agent.id = c.assigned_sales_agent_id
       LEFT JOIN territories t ON t.territory_id = c.territory_id
       WHERE c.customer_id = $1`,
      [customerId]
    );

    return res.json({
      success: true,
      message: decision === 'approve'
        ? (isTerritoryHold
          ? 'Territory exception approved. Account is now Active for cash sales.'
          : 'Customer identity approved. Account is now Active for cash sales.')
        : (isTerritoryHold
          ? 'Territory exception rejected. Registration declined (Rejected) — fix address/territory and resubmit for review; do not create a new customer.'
          : 'Customer identity rejected. Registration declined (Rejected) — fix details and resubmit for review; do not create a new customer.'),
      data: detail.rows[0] || updated.rows[0],
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    console.error('[Customers] POST /:id/identity-review error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to decide identity review.' });
  } finally {
    client.release();
  }
});

/**
 * SA reopen: Rejected → Pending Identity Review (same customer_id).
 * Soft address/territory/exception patches may be included; otherwise use prior PUT edits.
 */
router.post('/:id/identity-review/resubmit', allow(ROLE_SETS.customerWrite), async (req, res) => {
  const customerId = Number(req.params.id);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid customer id.' });
  }
  if (req.currentUser?.roleSlug !== 'sales_staff') {
    return res.status(403).json({ success: false, message: 'Only Sales Agents can resubmit a declined registration.' });
  }

  const client = await req.app.locals.pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      `SELECT customer_id, branch_id, status, first_name, last_name, customer_code,
              assigned_sales_agent_id, territory_id, territory_override_note,
              registration_profile_json, identity_review_note, identity_reviewed_at,
              address, address_street, address_barangay, address_city, address_province,
              address_region, address_zip, latitude, longitude
       FROM customers
       WHERE customer_id = $1
       FOR UPDATE`,
      [customerId]
    );
    if (!existing.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }
    const customer = existing.rows[0];
    if (!assertSameBranch(res, req.currentUser, customer.branch_id)) {
      await client.query('ROLLBACK');
      return;
    }
    if (Number(customer.assigned_sales_agent_id) !== Number(req.currentUser.id)) {
      await client.query('ROLLBACK');
      return res.status(403).json({
        success: false,
        message: 'Only the assigned Sales Agent can resubmit this registration.',
      });
    }
    if (String(customer.status) !== 'Rejected') {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: 'Only Rejected registrations can be resubmitted for Branch Manager review.',
      });
    }

    const softKeys = [
      'territory_id', 'territory_override_note',
      'address', 'address_street', 'address_barangay', 'address_city',
      'address_province', 'address_region', 'address_zip',
      'latitude', 'longitude',
    ];
    const updates = [];
    const params = [];
    let pIdx = 1;
    for (const key of softKeys) {
      if (req.body?.[key] !== undefined) {
        updates.push(`${key} = $${pIdx++}`);
        const raw = req.body[key];
        params.push(raw === '' || raw === null ? null : raw);
      }
    }

    let nextTerritoryId = req.body?.territory_id !== undefined
      ? (req.body.territory_id === '' || req.body.territory_id == null ? null : Number(req.body.territory_id))
      : (customer.territory_id != null ? Number(customer.territory_id) : null);
    let nextOverrideNote = req.body?.territory_override_note !== undefined
      ? cleanPart(req.body.territory_override_note)
      : cleanPart(customer.territory_override_note);

    if (nextTerritoryId != null && !Number.isFinite(nextTerritoryId)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'Invalid territory.' });
    }
    if (nextTerritoryId) {
      const territoryCheck = await client.query(
        `SELECT territory_id, branch_id, COALESCE(status, 'Active') AS status
         FROM territories WHERE territory_id = $1`,
        [nextTerritoryId]
      );
      if (!territoryCheck.rows.length || Number(territoryCheck.rows[0].branch_id) !== Number(customer.branch_id)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'Territory must belong to the customer branch.' });
      }
      if (territoryCheck.rows[0].status !== 'Active') {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'Territory must be Active.' });
      }
    } else {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: 'Assign an Active territory before resubmitting.',
      });
    }

    const priorProfile = customer.registration_profile_json && typeof customer.registration_profile_json === 'object'
      ? { ...customer.registration_profile_json }
      : {};
    // Hold only when SA still claims outside coverage (note and/or explicit flag).
    const territoryHold = Boolean(nextOverrideNote)
      || Boolean(req.body?.territory_outside_review);
    if (Boolean(req.body?.territory_outside_review) && !nextOverrideNote) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: 'Territory exception note is required when resubmitting outside coverage.',
        code: 'TERRITORY_EXCEPTION_NOTE_REQUIRED',
      });
    }

    const priorRejection = {
      note: customer.identity_review_note || null,
      decided_at: customer.identity_reviewed_at || null,
      resubmitted_at: new Date().toISOString(),
    };
    const nextProfile = {
      ...priorProfile,
      prior_rejection: priorRejection,
    };
    if (territoryHold) {
      nextProfile.hold_reason = 'territory_exception';
      nextProfile.territory_outside_review = true;
    } else {
      delete nextProfile.hold_reason;
      delete nextProfile.territory_outside_review;
    }

    // Still outside coverage → Pending for BM. In coverage with no exception → Active.
    const nextStatus = territoryHold ? 'Pending Identity Review' : 'Active';

    updates.push(`status = $${pIdx++}`);
    params.push(nextStatus);
    updates.push(`registration_profile_json = $${pIdx++}::jsonb`);
    params.push(JSON.stringify(nextProfile));
    updates.push('identity_review_note = NULL');
    updates.push('identity_reviewed_by = NULL');
    updates.push('identity_reviewed_at = NULL');
    if (!updates.some((u) => u.startsWith('territory_override_note'))) {
      updates.push(`territory_override_note = $${pIdx++}`);
      params.push(nextOverrideNote);
    }
    updates.push('updated_at = CURRENT_TIMESTAMP');
    params.push(customerId);

    const updated = await client.query(
      `UPDATE customers SET ${updates.join(', ')} WHERE customer_id = $${pIdx}
       RETURNING customer_id, status, territory_override_note, registration_profile_json`,
      params
    );

    // Territory exception is decided in Approval Center / customer review — no operational_alerts row.

    await client.query('COMMIT');

    const displayName = [customer.first_name, customer.last_name].filter(Boolean).join(' ');
    const actorLabel = salesAgentDisplayName(req.currentUser);

    if (territoryHold) {
      await notifyTerritoryReviewSubmitted(req.app.locals.pool, {
        branchId: customer.branch_id,
        customerId,
        customerCode: customer.customer_code,
        customerName: displayName,
        actorName: actorLabel,
        note: nextOverrideNote,
      });
    }

    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Customer Management',
      activity: 'Resubmit Identity Review',
      action: territoryHold ? 'Resubmit Territory Exception' : 'Resubmit Registration After Decline',
      description: territoryHold
        ? `Resubmitted territory exception for ${displayName} (#${customerId}) for Branch Manager review.`
        : `Resubmitted declined registration for ${displayName} (#${customerId}); account activated (in coverage).`,
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `customer:${customerId}`,
    });

    const detail = await req.app.locals.pool.query(
      `SELECT ${CUSTOMER_SELECT_CORE}
       FROM customers c
       LEFT JOIN branches b ON b.id = c.branch_id
       LEFT JOIN users mgr ON mgr.id = c.account_manager_id
       LEFT JOIN users agent ON agent.id = c.assigned_sales_agent_id
       LEFT JOIN territories t ON t.territory_id = c.territory_id
       WHERE c.customer_id = $1`,
      [customerId]
    );

    return res.json({
      success: true,
      message: territoryHold
        ? 'Resubmitted for Branch Manager territory exception review. Sales stay blocked until approved.'
        : 'Registration reopened in coverage. Account is now Active for cash sales.',
      data: detail.rows[0] || updated.rows[0],
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    console.error('[Customers] POST /:id/identity-review/resubmit error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to resubmit registration for review.' });
  } finally {
    client.release();
  }
});

// POST /api/customers/:id/temporary-portal-password  { reason }
// OM/BM account recovery for active customer portal logins (shown once; hand over out of band).
router.post('/:id/temporary-portal-password', allow([...ROLE_SETS.branchOps, 'sales_staff']), async (req, res) => {
  const pool = req.app.locals.pool;
  const actor = req.currentUser;
  const reason = String(req.body?.reason || '').trim();
  if (reason.length < 5 || reason.length > 500) {
    return res.status(400).json({
      success: false,
      message: 'Enter a reason for issuing a temporary password (5–500 characters).',
    });
  }

  try {
    const customerId = Number(req.params.id);
    const existing = await pool.query(
      `SELECT c.customer_id, c.branch_id, c.portal_email, c.portal_status, c.user_id,
              c.first_name, c.last_name, c.customer_code,
              u.email AS user_email, u.status AS user_status,
              COALESCE(NULLIF(TRIM(u.full_name), ''), TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), u.email) AS user_name
         FROM customers c
         LEFT JOIN users u ON u.id = c.user_id
        WHERE c.customer_id = $1`,
      [customerId]
    );
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }
    const customer = existing.rows[0];
    if (!assertSameBranch(res, actor, customer.branch_id)) return;

    if (!customer.user_id) {
      return res.status(400).json({
        success: false,
        message: req.currentUser?.roleSlug === 'sales_staff'
          ? 'This customer has no login yet. Create the login account first.'
          : 'This customer has no portal login yet. Send a portal invitation first.',
      });
    }
    if (String(customer.portal_status || '').toLowerCase() !== 'active'
      || String(customer.user_status || '') !== 'Active') {
      return res.status(400).json({
        success: false,
        message: 'Issue a temporary password only for an active portal account.',
      });
    }

    const temporaryPassword = generateTemporaryPassword();
    const hash = await bcrypt.hash(temporaryPassword, 12);
    await pool.query(
      `UPDATE users
          SET password_hash = $2,
              must_change_password = TRUE,
              session_revoked_at = NOW(),
              failed_login_count = 0,
              login_locked_until = NULL,
              updated_at = NOW()
        WHERE id = $1`,
      [customer.user_id, hash]
    );

    const label = [customer.first_name, customer.last_name].filter(Boolean).join(' ').trim()
      || customer.customer_code
      || `Customer #${customer.customer_id}`;

    await writeAuditFromReq(pool, req, {
      module: 'Customer Portal',
      activity: 'Temporary Portal Password Issued',
      action: 'Password Reset',
      description: `Issued a temporary portal password for ${label} (${customer.portal_email || customer.user_email || `user #${customer.user_id}`}). Reason: ${reason}. Change required at next sign-in; existing sessions ended.`,
      status: AUDIT_STATUS.PASSWORD_RESET,
      affectedRecord: `customer:${customer.customer_id}`,
      branchId: customer.branch_id,
    });
    await fulfillPasswordResetRequestsForUser(pool, {
      userId: customer.user_id,
      fulfilledBy: actor.id,
    });

    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({
      success: true,
      message: 'Temporary portal password issued. It will not be shown again.',
      initialCredential: { temporaryPassword, mustChangePassword: true },
      data: {
        customer_id: customer.customer_id,
        email: customer.portal_email || customer.user_email,
        name: label,
      },
    });
  } catch (err) {
    console.error('[Customers] temporary-portal-password error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to issue a temporary portal password.' });
  }
});

router.post('/:id/portal/resend', allow(ROLE_SETS.customerWrite), async (req, res) => {
  const client = await req.app.locals.pool.connect();
  try {
    const customerId = Number(req.params.id);
    const existing = await client.query(
      `SELECT customer_id, branch_id, status, portal_email, portal_status, user_id, contact_person_fname, contact_person_lname, first_name, last_name
       FROM customers WHERE customer_id = $1`,
      [customerId]
    );
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }
    const customer = existing.rows[0];
    if (!assertSameBranch(res, req.currentUser, customer.branch_id)) return;

    const registeredEmail = normalizeEmail(customer.portal_email);
    const requestedEmail = normalizeEmail(req.body?.portal_email);
    if (registeredEmail && requestedEmail && registeredEmail !== requestedEmail) {
      return res.status(400).json({
        success: false,
        message: 'Login email must match the customer\'s registered email address.',
      });
    }
    const portalEmail = registeredEmail || requestedEmail;
    const isSalesAgent = req.currentUser?.roleSlug === 'sales_staff';

    if (isSalesAgent) {
      if (String(customer.status || '') !== 'Active') {
        return res.status(400).json({
          success: false,
          message: 'Create the Customer login after the customer record is Active.',
        });
      }
      if (!portalEmail || !isCustomerLoginEmail(portalEmail)) {
        return res.status(400).json({
          success: false,
          message: 'Login email must be a unique address ending in @corvex.ph.',
        });
      }
      if (String(customer.portal_status || '').toLowerCase() === 'active' && customer.user_id) {
        return res.status(400).json({
          success: false,
          message: 'This customer already has an Active login. Issue a temporary password instead.',
        });
      }

      await client.query('BEGIN');
      if (!registeredEmail) {
        await client.query(
          `UPDATE customers SET portal_email = $1, updated_at = CURRENT_TIMESTAMP WHERE customer_id = $2`,
          [portalEmail, customerId]
        );
      }
      const createdLogin = await issueCustomerLoginTemporaryPassword(client, {
        customerId,
        portalEmail,
      });
      await client.query('COMMIT');

      await writeAuditFromReq(req.app.locals.pool, req, {
        module: 'Customer Management',
        activity: 'Create Customer Login',
        action: 'Create Customer Login',
        description: `Created or recovered Active Customer login for customer #${customerId} (${createdLogin.portalEmail}). A temporary password was issued; change required at first sign-in.`,
        status: AUDIT_STATUS.CREATED,
        affectedRecord: `customer:${customerId}`,
        branchId: customer.branch_id,
      });

      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({
        success: true,
        message: 'Customer login is Active. Hand the temporary password over securely. It will not be shown again.',
        portal: { status: 'active', email: createdLogin.portalEmail },
        initialCredential: {
          temporaryPassword: createdLogin.temporaryPassword,
          mustChangePassword: true,
        },
      });
    }

    if (!portalEmail || !isValidEmailFormat(portalEmail)) {
      return res.status(400).json({ success: false, message: 'A valid registered email is required to create a login account.' });
    }

    await client.query('BEGIN');

    if (String(customer.portal_status || '').toLowerCase() === 'active') {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'Portal account is already active for this customer.' });
    }

    if (!registeredEmail) {
      await client.query(
        `UPDATE customers SET portal_email = $1, updated_at = CURRENT_TIMESTAMP WHERE customer_id = $2`,
        [portalEmail, customerId]
      );
    }

    const portalMeta = await resendPortalInvitation(client, { customerId, portalEmail });

    await client.query('COMMIT');

    const agentRow = await req.app.locals.pool.query(
      `SELECT agent.email AS agent_email,
              COALESCE(NULLIF(TRIM(agent.full_name), ''), CONCAT_WS(' ', agent.first_name, agent.last_name)) AS agent_name
       FROM customers c
       LEFT JOIN users agent ON agent.id = c.assigned_sales_agent_id
       WHERE c.customer_id = $1`,
      [customerId]
    );
    const emailResult = await dispatchPortalActivationEmail(req.app.locals.pool, {
      portalMeta,
      customerFirstName: customer.contact_person_fname || customer.first_name,
      salesAgentName: agentRow.rows[0]?.agent_name || salesAgentDisplayName(req.currentUser),
      salesAgentEmail: agentRow.rows[0]?.agent_email || undefined,
      branchId: customer.branch_id,
    });
    await recordPortalInviteDispatch(req.app.locals.pool, {
      customerId,
      emailResult,
    });
    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Customer Management',
      activity: 'Customer Login Invitation',
      action: emailResult?.sent ? 'Resend Customer Invitation' : 'Customer Invitation Failed',
      description: emailResult?.sent
        ? `Sent customer login invitation for customer #${customerId} to ${portalMeta.portalEmail}.`
        : `Customer login invitation for customer #${customerId} was renewed, but email to ${portalMeta.portalEmail} was not delivered.`,
      status: emailResult?.sent ? AUDIT_STATUS.SUCCESS : AUDIT_STATUS.FAILED,
      affectedRecord: `customer:${customerId}`,
    });

    const inbox = portalMeta.portalEmail;
    let resendMessage = emailResult?.sent
      ? `Activation email sent to ${inbox}.`
      : `Invitation renewed but email could not be delivered to ${inbox}. Share the activation link so the customer can set a password.`;
    if (emailResult?.error) {
      resendMessage += ` (${emailResult.error})`;
    }

    return res.status(200).json({
      success: true,
      message: resendMessage,
      portal: buildPortalApiPayload(portalMeta, emailResult),
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    console.error('[Customers] POST /:id/portal/resend error:', err.message);
    return res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Failed to create the login account.',
      code: err.code || undefined,
    });
  } finally {
    client.release();
  }
});

/** Protected master data — Sales Agents must use change-request / BM approval. */
const CUSTOMER_PROTECTED_FIELDS = [
  'first_name', 'middle_name', 'last_name', 'mothers_maiden_name', 'civil_status',
  'customer_type', 'business_name', 'registration_profile_json',
  'address', 'address_region', 'address_province', 'address_city', 'address_barangay',
  'address_street', 'address_zip', 'latitude', 'longitude', 'contact_phone',
  'contact_person_fname', 'contact_person_mname', 'contact_person_lname',
  'contact_person_phone', 'contact_person_relationship',
  'territory_id', 'id_type', 'id_number', 'id_photo',
  'estimated_monthly_revenue', 'estimated_monthly_expenses', 'existing_obligations',
];

/** Soft fields Sales Agents may update directly without maker-checker. */
const CUSTOMER_SOFT_FIELDS = [
  'secondary_contact_fname', 'secondary_contact_lname', 'secondary_contact_phone',
  'secondary_contact_relationship', 'portal_email',
];

const CUSTOMER_CHANGE_FIELDS = [...CUSTOMER_PROTECTED_FIELDS, ...CUSTOMER_SOFT_FIELDS];

function customerChangePatch(body = {}, { protectedOnly = false } = {}) {
  const proposed = body.proposed && typeof body.proposed === 'object' ? body.proposed : body;
  const allowed = protectedOnly ? CUSTOMER_PROTECTED_FIELDS : CUSTOMER_CHANGE_FIELDS;
  const patch = {};
  for (const field of allowed) {
    if (proposed[field] !== undefined) patch[field] = proposed[field];
  }
  return patch;
}

function customerSoftPatch(body = {}) {
  const patch = {};
  for (const field of CUSTOMER_SOFT_FIELDS) {
    if (body[field] !== undefined) patch[field] = body[field];
  }
  return patch;
}

router.post('/:id/change-requests', async (req, res) => {
  try {
    const customerId = Number(req.params.id);
    const existing = await req.app.locals.pool.query(
      'SELECT * FROM customers WHERE customer_id = $1',
      [customerId]
    );
    if (!existing.rows.length) return res.status(404).json({ success: false, message: 'Customer not found.' });
    if (!assertSameBranch(res, req.currentUser, existing.rows[0].branch_id)) return;
    if (req.currentUser?.roleSlug !== 'sales_staff') {
      return res.status(403).json({ success: false, message: 'Only Sales Agents submit customer change requests.' });
    }

    const proposed = customerChangePatch(req.body, { protectedOnly: true });
    if (!Object.keys(proposed).length) {
      return res.status(400).json({
        success: false,
        message: 'No protected customer fields were submitted. Soft fields (e.g. alternate phone) can be updated directly.',
      });
    }
    const reason = String(req.body.reason || '').trim();
    if (!reason) return res.status(400).json({ success: false, message: 'A reason is required.' });

    const credit = await req.app.locals.pool.query(
      'SELECT * FROM customer_credit_info WHERE customer_id = $1',
      [customerId]
    );
    const original = { ...existing.rows[0], credit_info: credit.rows[0] || null };
    const type = Object.prototype.hasOwnProperty.call(proposed, 'territory_id')
      || Object.prototype.hasOwnProperty.call(proposed, 'address')
      ? 'Profile'
      : 'Profile';
    const result = await req.app.locals.pool.query(
      `INSERT INTO customer_change_requests
        (customer_id, branch_id, requested_by, change_type, proposed_json, original_json, reason)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)
       RETURNING request_id, status, created_at`,
      [
        customerId,
        existing.rows[0].branch_id,
        req.currentUser.id,
        type,
        JSON.stringify(proposed),
        JSON.stringify(original),
        reason,
      ]
    );
    return res.status(202).json({
      success: true,
      pending: true,
      message: 'Customer change submitted for Branch Manager approval.',
      data: result.rows[0],
    });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ success: false, message: 'A customer change request is already pending.' });
    }
    console.error('[Customers] POST /:id/change-requests error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to submit customer change.' });
  }
});

router.get('/:id/change-requests', async (req, res) => {
  try {
    const customerId = Number(req.params.id);
    const customer = await req.app.locals.pool.query(
      'SELECT branch_id FROM customers WHERE customer_id = $1',
      [customerId]
    );
    if (!customer.rows.length) return res.status(404).json({ success: false, message: 'Customer not found.' });
    if (!assertSameBranch(res, req.currentUser, customer.rows[0].branch_id)) return;
    const result = await req.app.locals.pool.query(
      `SELECT r.*, COALESCE(NULLIF(TRIM(u.full_name), ''), CONCAT_WS(' ', u.first_name, u.last_name)) AS requester_name
       FROM customer_change_requests r
       LEFT JOIN users u ON u.id = r.requested_by
       WHERE r.customer_id = $1
       ORDER BY r.created_at DESC`,
      [customerId]
    );
    return res.status(200).json({ success: true, data: result.rows });
  } catch (err) {
    console.error('[Customers] GET /:id/change-requests error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load customer change requests.' });
  }
});

router.put('/:id', async (req, res) => {
  try {
    const pool = req.app.locals.pool;
    const customerId = Number(req.params.id);
    const existing = await pool.query(
      `SELECT * FROM customers WHERE customer_id = $1`,
      [customerId]
    );
    if (existing.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }
    if (!assertSameBranch(res, req.currentUser, existing.rows[0].branch_id)) return;
    const before = existing.rows[0];
    const isSalesAgent = req.currentUser?.roleSlug === 'sales_staff';
    if (isSalesAgent) {
      const protectedPatch = customerChangePatch(req.body, { protectedOnly: true });
      const softPatch = customerSoftPatch(req.body);
      if (softPatch.portal_email != null && String(softPatch.portal_email).trim()) {
        const loginEmail = normalizeEmail(softPatch.portal_email);
        if (!isCustomerLoginEmail(loginEmail)) {
          return res.status(400).json({
            success: false,
            message: 'Login email must be a unique address ending in @corvex.ph.',
          });
        }
        try {
          await assertCustomerLoginEmailAvailable(pool, loginEmail, {
            excludeCustomerId: customerId,
            excludeUserId: before.user_id || null,
          });
        } catch (emailErr) {
          return res.status(emailErr.status || 400).json({
            success: false,
            message: emailErr.message,
            code: emailErr.code || undefined,
          });
        }
        softPatch.portal_email = loginEmail;
      }

      // Declined registrations: SA may fix address/territory directly, then resubmit for BM.
      if (String(before.status) === 'Rejected') {
        const reopenKeys = new Set([
          'territory_id', 'territory_override_note',
          'address', 'address_region', 'address_province', 'address_city',
          'address_barangay', 'address_street', 'address_zip',
          'latitude', 'longitude',
        ]);
        const reopenOnly = Object.keys(protectedPatch).every((k) => reopenKeys.has(k));
        if (reopenOnly && (Object.keys(protectedPatch).length || Object.keys(softPatch).length)) {
          const merged = { ...protectedPatch, ...softPatch };
          const reopenUpdates = [];
          const reopenParams = [];
          let reopenIdx = 1;
          for (const [col, val] of Object.entries(merged)) {
            reopenUpdates.push(`${col} = $${reopenIdx++}`);
            reopenParams.push(val === '' ? null : val);
          }
          reopenUpdates.push('updated_at = CURRENT_TIMESTAMP');
          reopenParams.push(customerId);
          const reopenResult = await pool.query(
            `UPDATE customers SET ${reopenUpdates.join(', ')} WHERE customer_id = $${reopenIdx} RETURNING *`,
            reopenParams
          );
          return res.status(200).json({
            success: true,
            message: 'Updated declined registration. Use Fix & resubmit to send it back to Branch Manager.',
            data: reopenResult.rows[0],
          });
        }
      }

      // Soft-only updates apply immediately.
      if (!Object.keys(protectedPatch).length && Object.keys(softPatch).length) {
        const softUpdates = [];
        const softParams = [];
        let softIdx = 1;
        for (const [col, val] of Object.entries(softPatch)) {
          softUpdates.push(`${col} = $${softIdx++}`);
          softParams.push(val === '' ? null : val);
        }
        softUpdates.push('updated_at = CURRENT_TIMESTAMP');
        softParams.push(customerId);
        const softResult = await pool.query(
          `UPDATE customers SET ${softUpdates.join(', ')} WHERE customer_id = $${softIdx} RETURNING *`,
          softParams
        );
        return res.status(200).json({
          success: true,
          message: 'Customer soft fields updated.',
          data: softResult.rows[0],
        });
      }

      if (!Object.keys(protectedPatch).length) {
        return res.status(403).json({
          success: false,
          message: 'Sales Agents cannot directly mutate protected customer master data. Submit a change request.',
        });
      }

      const reason = String(req.body.reason || 'Customer profile update requested by Sales Agent.').trim();
      const credit = await pool.query(
        'SELECT * FROM customer_credit_info WHERE customer_id = $1',
        [customerId]
      );
      try {
        const request = await pool.query(
          `INSERT INTO customer_change_requests
            (customer_id, branch_id, requested_by, change_type, proposed_json, original_json, reason)
           VALUES ($1, $2, $3, 'Profile', $4::jsonb, $5::jsonb, $6)
           RETURNING request_id, status, created_at`,
          [
            customerId,
            before.branch_id,
            req.currentUser.id,
            JSON.stringify(protectedPatch),
            JSON.stringify({ ...before, credit_info: credit.rows[0] || null }),
            reason,
          ]
        );
        return res.status(202).json({
          success: true,
          pending: true,
          message: 'Customer change submitted for Branch Manager approval. Protected fields were not applied directly.',
          data: request.rows[0],
        });
      } catch (err) {
        if (err.code === '23505') {
          return res.status(409).json({ success: false, message: 'A customer change request is already pending.' });
        }
        throw err;
      }
    }
    const {
      first_name, middle_name, last_name, mothers_maiden_name, civil_status,
      address, latitude, longitude,
      address_region, address_province, address_city, address_barangay, address_street, address_zip,
      contact_phone, contact_person_fname, contact_person_mname, contact_person_lname,
      contact_person_phone, contact_person_relationship,
      secondary_contact_fname, secondary_contact_lname,
      secondary_contact_phone, secondary_contact_relationship,
      branch_id, territory_id, account_manager_id, assigned_sales_agent_id, status,
      id_type, id_number, id_photo, id_verification_status,
    } = req.body;

    const updates = [];
    const params = [];
    let pIdx = 1;
    const changedFields = [];

    const addField = (col, val, label = col) => {
      updates.push(`${col} = $${pIdx++}`);
      params.push(val);
      const previous = before[col];
      const nextText = val === null || val === undefined ? '' : String(val);
      const prevText = previous === null || previous === undefined ? '' : String(previous);
      if (prevText !== nextText) changedFields.push(label);
    };

    if (first_name !== undefined)            addField('first_name', first_name, 'first name');
    if (middle_name !== undefined)           addField('middle_name', middle_name ? String(middle_name).trim() : null, 'middle name');
    if (last_name !== undefined)             addField('last_name', last_name, 'last name');
    if (mothers_maiden_name !== undefined) {
      const maidenName = cleanPart(mothers_maiden_name);
      if (!maidenName) {
        return res.status(400).json({ success: false, message: "Mother's maiden name is required." });
      }
      addField('mothers_maiden_name', maidenName, "mother's maiden name");
    }
    if (civil_status !== undefined) {
      const civilStatus = cleanPart(civil_status);
      if (!civilStatus || !CIVIL_STATUSES.has(civilStatus)) {
        return res.status(400).json({ success: false, message: 'A valid civil status is required.' });
      }
      addField('civil_status', civilStatus, 'civil status');
    }
    if (address_region !== undefined)        addField('address_region', cleanPart(address_region), 'region');
    if (address_province !== undefined)      addField('address_province', cleanPart(address_province), 'province');
    if (address_city !== undefined)          addField('address_city', cleanPart(address_city), 'city');
    if (address_barangay !== undefined)      addField('address_barangay', cleanPart(address_barangay), 'barangay');
    if (address_street !== undefined)        addField('address_street', cleanPart(address_street), 'street');
    if (address_zip !== undefined)           addField('address_zip', cleanPart(address_zip), 'ZIP');

    const nextAddressParts = {
      address_region: address_region !== undefined ? cleanPart(address_region) : before.address_region,
      address_province: address_province !== undefined ? cleanPart(address_province) : before.address_province,
      address_city: address_city !== undefined ? cleanPart(address_city) : before.address_city,
      address_barangay: address_barangay !== undefined ? cleanPart(address_barangay) : before.address_barangay,
      address_street: address_street !== undefined ? cleanPart(address_street) : before.address_street,
      address_zip: address_zip !== undefined ? cleanPart(address_zip) : before.address_zip,
    };
    const composedFromParts = composeAddress(nextAddressParts);
    if (composedFromParts) {
      addField('address', composedFromParts, 'address');
    } else if (address !== undefined) {
      addField('address', address, 'address');
    }

    if (latitude !== undefined)              addField('latitude', parseOptionalCoord(latitude), 'latitude');
    if (longitude !== undefined)             addField('longitude', parseOptionalCoord(longitude), 'longitude');
    if (latitude !== undefined || longitude !== undefined) {
      const nextLat = latitude !== undefined ? parseOptionalCoord(latitude) : before.latitude;
      const nextLng = longitude !== undefined ? parseOptionalCoord(longitude) : before.longitude;
      const latChanged = Number(nextLat) !== Number(before.latitude);
      const lngChanged = Number(nextLng) !== Number(before.longitude);
      const coordError = customerCoordError(
        latitude !== undefined ? latitude : before.latitude,
        longitude !== undefined ? longitude : before.longitude,
      );
      if (coordError && (latChanged || lngChanged || nextLat == null || nextLng == null)) {
        return res.status(400).json({ success: false, message: coordError });
      }
      if (latChanged || lngChanged) {
        addField('location_verified', false, 'location verification');
        addField('location_verified_at', null, 'location verification');
        addField('location_verified_by', null, 'location verification');
      }
    }
    if (contact_phone !== undefined)         addField('contact_phone', contact_phone, 'phone');
    if (contact_person_fname !== undefined)  addField('contact_person_fname', contact_person_fname, 'primary contact');
    if (contact_person_mname !== undefined)  addField('contact_person_mname', contact_person_mname ? String(contact_person_mname).trim() : null, 'primary contact');
    if (contact_person_lname !== undefined)  addField('contact_person_lname', contact_person_lname, 'primary contact');
    if (contact_person_phone !== undefined)  addField('contact_person_phone', contact_person_phone, 'primary contact phone');
    if (contact_person_relationship !== undefined) {
      addField('contact_person_relationship', contact_person_relationship ? String(contact_person_relationship).trim() : null, 'primary relationship');
    }
    if (secondary_contact_fname !== undefined) addField('secondary_contact_fname', secondary_contact_fname, 'secondary contact');
    if (secondary_contact_lname !== undefined) addField('secondary_contact_lname', secondary_contact_lname, 'secondary contact');
    if (secondary_contact_phone !== undefined) addField('secondary_contact_phone', secondary_contact_phone, 'secondary contact phone');
    if (secondary_contact_relationship !== undefined) {
      addField('secondary_contact_relationship', secondary_contact_relationship ? String(secondary_contact_relationship).trim() : null, 'secondary relationship');
    }
    if (!isSalesAgent && branch_id !== undefined) {
      addField('branch_id', branch_id ? Number(branch_id) : null, 'branch');
    }
    if (territory_id !== undefined) {
      const nextTerritoryId = territory_id ? Number(territory_id) : null;
      if (!nextTerritoryId && String(before.status || 'Active') === 'Active') {
        return res.status(400).json({
          success: false,
          message: 'Active customers require an Active territory in the same branch.',
        });
      }
      if (nextTerritoryId) {
        const territoryCheck = await req.app.locals.pool.query(
          `SELECT territory_id, branch_id, COALESCE(status, 'Active') AS status
           FROM territories WHERE territory_id = $1`,
          [nextTerritoryId]
        );
        if (!territoryCheck.rows.length) {
          return res.status(400).json({ success: false, message: 'Territory not found.' });
        }
        const customerBranchId = branch_id !== undefined && !isSalesAgent
          ? Number(branch_id)
          : Number(before.branch_id);
        if (Number(territoryCheck.rows[0].branch_id) !== Number(customerBranchId)) {
          return res.status(400).json({
            success: false,
            message: 'Territory belongs to a different branch than the customer.',
          });
        }
        if (territoryCheck.rows[0].status !== 'Active' && String(before.status || 'Active') === 'Active') {
          return res.status(400).json({
            success: false,
            message: 'Active customers can only be assigned to Active territories.',
          });
        }
      }
      addField('territory_id', nextTerritoryId, 'territory');
    }
    const assertBranchStaff = async (userId, roleSlug, label) => {
      const id = Number(userId);
      if (!Number.isInteger(id) || id <= 0) {
        return { ok: false, message: `${label} is invalid.` };
      }
      const customerBranchId = branch_id !== undefined && !isSalesAgent
        ? Number(branch_id)
        : Number(before.branch_id);
      const staff = await pool.query(
        `SELECT u.id, u.branch_id, u.status, r.slug
         FROM users u
         JOIN roles r ON r.role_id = u.role_id
         WHERE u.id = $1`,
        [id]
      );
      const row = staff.rows[0];
      if (!row || row.status !== 'Active') {
        return { ok: false, message: `${label} must be an Active user.` };
      }
      if (Number(row.branch_id) !== Number(customerBranchId)) {
        return { ok: false, message: `${label} must belong to the customer branch.` };
      }
      if (String(row.slug) !== String(roleSlug)) {
        return { ok: false, message: `${label} must have role ${roleSlug}.` };
      }
      return { ok: true };
    };

    const nextTerritoryForCollector = territory_id !== undefined
      ? (territory_id ? Number(territory_id) : null)
      : (before.territory_id != null ? Number(before.territory_id) : null);
    const nextCollectorId = account_manager_id !== undefined
      ? (account_manager_id ? Number(account_manager_id) : null)
      : (before.account_manager_id != null ? Number(before.account_manager_id) : null);
    const prevCollectorId = before.account_manager_id != null ? Number(before.account_manager_id) : null;
    const prevTerritoryId = before.territory_id != null ? Number(before.territory_id) : null;
    const staffingZoneChanged = (
      nextCollectorId
      && nextTerritoryForCollector
      && (
        nextCollectorId !== prevCollectorId
        || nextTerritoryForCollector !== prevTerritoryId
      )
    );

    if (!isSalesAgent && staffingZoneChanged) {
      const zoneGate = await assertPrimaryCollectorTerritory(pool, {
        collectorId: nextCollectorId,
        territoryId: nextTerritoryForCollector,
        allowCrossZone: Boolean(req.body?.allow_cross_zone_assignment),
        canApproveException: ROLE_SETS.branchOps.includes(req.currentUser?.roleSlug),
      });
      if (!zoneGate.ok) {
        return res.status(zoneGate.status || 400).json({
          success: false,
          message: zoneGate.message,
          code: zoneGate.code,
        });
      }
      if (zoneGate.exception) {
        await writeAuditFromReq(pool, req, {
          module: 'Customer Management',
          activity: 'Field staffing',
          action: 'Approve Cross-Zone Primary Collector',
          description: `Approved cross-zone Primary Collector #${nextCollectorId} for customer #${customerId} in territory #${nextTerritoryForCollector}.`,
          status: AUDIT_STATUS.SUCCESS,
          affectedRecord: `customer:${customerId}`,
        });
      }
    }

    if (!isSalesAgent && account_manager_id !== undefined) {
      if (account_manager_id) {
        const check = await assertBranchStaff(account_manager_id, 'collector', 'Collector');
        if (!check.ok) {
          return res.status(400).json({ success: false, message: check.message });
        }
      }
      addField('account_manager_id', account_manager_id ? Number(account_manager_id) : null, 'collector');
    }
    if (!isSalesAgent && assigned_sales_agent_id !== undefined) {
      if (assigned_sales_agent_id) {
        const check = await assertBranchStaff(assigned_sales_agent_id, 'sales_staff', 'Sales Agent');
        if (!check.ok) {
          return res.status(400).json({ success: false, message: check.message });
        }
      }
      addField(
        'assigned_sales_agent_id',
        assigned_sales_agent_id ? Number(assigned_sales_agent_id) : null,
        'sales agent'
      );
    }
    if (!isSalesAgent && status !== undefined) {
      addField('status', status, 'account status');
    }

    const mergedFirst = first_name !== undefined ? first_name : before.first_name;
    const mergedMiddle = middle_name !== undefined ? middle_name : before.middle_name;
    const mergedLast = last_name !== undefined ? last_name : before.last_name;
    const mergedPhone = contact_phone !== undefined ? contact_phone : before.contact_phone;
    const mergedContactFirst = contact_person_fname !== undefined ? contact_person_fname : before.contact_person_fname;
    const mergedContactMiddle = contact_person_mname !== undefined ? contact_person_mname : before.contact_person_mname;
    const mergedContactLast = contact_person_lname !== undefined ? contact_person_lname : before.contact_person_lname;
    const mergedContactPhone = contact_person_phone !== undefined ? contact_person_phone : before.contact_person_phone;
    const customerFullName = [mergedFirst, mergedMiddle, mergedLast].filter(Boolean).join(' ');
    const contactFullName = [mergedContactFirst, mergedContactMiddle, mergedContactLast].filter(Boolean).join(' ');
    if (namesMatchCustomer(customerFullName, contactFullName) || phonesMatch(mergedPhone, mergedContactPhone)) {
      return res.status(400).json({
        success: false,
        message: 'Primary contact must be someone else to call when the customer is unreachable.',
      });
    }

    if (id_type !== undefined) {
      const nextType = id_type ? String(id_type).trim() : null;
      if (nextType && !GOVERNMENT_ID_TYPES.has(nextType)) {
        return res.status(400).json({ success: false, message: 'Invalid government ID type.' });
      }
      addField('id_type', nextType, 'ID type');
    }
    if (id_number !== undefined) {
      addField('id_number', id_number ? String(id_number).trim() : null, 'ID number');
    }
    if (id_photo !== undefined) {
      try {
        addField('id_photo', normalizeIdPhoto(id_photo), 'ID photo');
      } catch (photoError) {
        return res.status(400).json({ success: false, message: photoError.message });
      }
    }
    if (id_verification_status !== undefined) {
      if (isSalesAgent) {
        return res.status(403).json({
          success: false,
          message: 'Sales agents cannot change ID verification status.',
        });
      }
      const nextStatus = String(id_verification_status || '').trim();
      if (!ID_VERIFICATION_STATUSES.has(nextStatus)) {
        return res.status(400).json({ success: false, message: 'Invalid ID verification status.' });
      }
      addField('id_verification_status', nextStatus, 'ID verification');
    }

    if (!updates.length) return res.status(400).json({ success: false, message: 'No fields to update.' });

    params.push(customerId);
    const result = await pool.query(
      `UPDATE customers SET ${updates.join(', ')}, updated_at = NOW() WHERE customer_id = $${pIdx} RETURNING *`,
      params
    );

    if (result.rows.length === 0) return res.status(404).json({ success: false, message: 'Customer not found.' });

    let after = result.rows[0];
    const addressChanged = changedFields.some((label) => (
      ['address', 'region', 'province', 'city', 'barangay', 'street', 'ZIP'].includes(label)
    ));
    const coordsProvided = latitude !== undefined || longitude !== undefined;
    let geocodeWarning = null;
    if (addressChanged && !coordsProvided) {
      try {
        const geocoded = await persistCustomerGeocode(pool, customerId, { clearOnFail: false });
        if (geocoded.data) after = { ...after, ...geocoded.data };
        if (!geocoded.ok) geocodeWarning = geocoded.message;
      } catch (geoError) {
        geocodeWarning = 'Address saved, but the map pin could not be refreshed from the new address.';
        console.error('[Customers] address geocode after update:', geoError.message);
      }
    }
    const actorName = salesAgentDisplayName(req.currentUser);
    const uniqueChanges = [...new Set(changedFields)];
    if (uniqueChanges.length) {
      const code = after.customer_code || `C-${customerId}`;
      await writeCustomerAudit(pool, {
        userId: req.currentUser?.id,
        userName: actorName,
        action: 'Customer profile updated',
        statusDetails: `${code}: ${uniqueChanges.join(', ')}`,
        ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
      });
      await notifyCustomerProfileUpdated(pool, {
        branchId: after.branch_id,
        customerId,
        customerCode: after.customer_code,
        customerName: `${after.first_name || ''} ${after.last_name || ''}`.trim(),
        actorName,
        changedFields: uniqueChanges,
      });
      if (uniqueChanges.includes('account status')) {
        await notifyCustomerAccountStatus(pool, { customerId, status: after.status });
      }
    }

    await writeAuditFromReq(pool, req, {
      module: 'Customer Management',
      activity: 'Update Customer',
      action: 'Update Customer',
      description: `Updated customer ${after.first_name || ''} ${after.last_name || ''}`.trim(),
      status: AUDIT_STATUS.UPDATED,
      affectedRecord: `customer:${after.customer_id}`,
    });

    return res.status(200).json({
      success: true,
      message: geocodeWarning || 'Customer updated.',
      data: after,
      geocodeWarning,
    });
  } catch (err) {
    console.error('[Customers] PUT /:id error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update customer.' });
  }
});

export default router;
