import { ApplyError, SyncConflict } from './syncErrors.js';
import { AUDIT_STATUS, writeAuditLog } from './auditLog.js';
import { markSpotCashCollectedForVisits } from './spotCashPayment.js';
import { manilaDateString } from './sawCollection.js';
import {
  nextInstallmentDueAfterPayment,
  normalizePaymentDueDay,
} from './paymentDueDay.js';
import {
  amountDueThisPeriod,
  buildCollectionTermsPayload,
  buildEarlySettlementInfo,
  loadOpenInvoicesForCollectionTerms,
  selectPrimaryOpenInstallment,
} from './collectionInstallmentTerms.js';

function money(value) {
  return Math.round(Number(value) * 100) / 100;
}

/** Drop persisted SAW row when the account is fully settled. Partial pays wait for next compute. */
export async function clearSawResultIfZeroBalance(client, customerId, remainingBalance) {
  if (money(remainingBalance) > 0.009) return { deleted: false };
  const id = Number(customerId);
  if (!Number.isFinite(id) || id <= 0) return { deleted: false };
  await client.query(`DELETE FROM saw_results WHERE customer_id = $1`, [id]);
  return { deleted: true };
}

/** Label only. Does not change allocation. Collected when the cash covers this period's amount due. */
async function collectionVisitOutcomeLabel(client, customerId, amount, previousBalance, { earlySettlement = false } = {}) {
  if (earlySettlement) return 'Early Settlement';
  const paid = money(amount);
  const outstanding = money(previousBalance);
  if (outstanding > 0 && paid + 0.009 >= outstanding) return 'Collected';
  try {
    const invoices = await loadOpenInvoicesForCollectionTerms(client, customerId);
    const terms = buildCollectionTermsPayload({
      invoices,
      customerOutstanding: outstanding,
      asOfDate: manilaDateString(),
    });
    const due = money(terms.amount_due_this_period);
    if (due > 0 && paid + 0.009 >= due) return 'Collected';
  } catch (err) {
    console.warn('[collectionPayment] amount-due outcome label skipped:', err.message);
  }
  return 'Partial';
}

async function writePaymentAudit(client, userId, action, detail, ipAddress, extras = {}) {
  const userRow = await client.query(
    `SELECT COALESCE(NULLIF(TRIM(full_name), ''), email, 'User') AS name,
            (SELECT role_name FROM roles r WHERE r.role_id = users.role_id) AS role_name
     FROM users WHERE id = $1`,
    [userId]
  );
  const userName = String(userRow.rows[0]?.name || 'User').slice(0, 150);
  const roleName = userRow.rows[0]?.role_name || null;
  const actionText = String(action || 'Payment Activity');
  const lower = actionText.toLowerCase();
  let status = AUDIT_STATUS.SUCCESS;
  if (lower.includes('create') || lower.includes('record')) status = AUDIT_STATUS.CREATED;
  else if (lower.includes('reverse')) status = AUDIT_STATUS.UPDATED;
  else if (lower.includes('reject') || lower.includes('cancel')) status = AUDIT_STATUS.REJECTED;
  else if (lower.includes('confirm')) status = AUDIT_STATUS.APPROVED;
  else if (lower.includes('update') || lower.includes('modify') || lower.includes('edit')) status = AUDIT_STATUS.UPDATED;
  else if (lower.includes('delete') || lower.includes('void')) status = AUDIT_STATUS.DELETED;
  else if (lower.includes('archive')) status = AUDIT_STATUS.ARCHIVED;
  else if (lower.includes('restore')) status = AUDIT_STATUS.RESTORED;

  const paymentId = extras.paymentId ?? extras.collectionpayment_id ?? null;
  await writeAuditLog(client, {
    userId,
    userName,
    roleName,
    module: 'Collections and Payments',
    activity: actionText,
    action: actionText,
    description: String(detail || ''),
    status,
    ipAddress: ipAddress || '127.0.0.1',
    affectedRecord: paymentId != null ? `collection_payment:${paymentId}` : extras.affectedRecord || null,
    branchId: extras.branchId ?? null,
  });
}

function paymentAuditDetail(payment, sentence) {
  return `${payment.receipt_number} PHP ${money(payment.amount).toFixed(2)}. ${sentence}`.slice(0, 150);
}

export function manilaNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const get = (type) => parts.find((part) => part.type === type)?.value || '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}:${get('second')}`,
  };
}

/**
 * Collector may open a customer only when:
 * - same branch, and
 * - they are the permanent Primary Collector, or
 * - the customer is on their published Collection visit for today (cover/own route).
 * Temporary cover does not grant unrestricted browse of another collector's book.
 */
export async function assertCollectorCustomerAccess(pool, user, customerId) {
  const result = await pool.query(
    `SELECT customer_id, branch_id, account_manager_id, first_name, last_name
     FROM customers WHERE customer_id = $1`,
    [customerId]
  );
  if (!result.rows.length) return { ok: false, status: 404, message: 'Customer not found.' };
  const row = result.rows[0];
  if (user.branchId != null && row.branch_id !== user.branchId) {
    return { ok: false, status: 403, message: 'Customer is outside your branch.' };
  }
  if (Number(row.account_manager_id) === Number(user.id)) {
    return { ok: true, row };
  }

  const todayRes = await pool.query(
    `SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date::text AS today`
  );
  const today = todayRes.rows[0]?.today;
  const visitRes = await pool.query(
    `SELECT visit_id
     FROM field_visits
     WHERE customer_id = $1
       AND user_id = $2
       AND visit_type = 'Collection'
       AND scheduled_date = $3::date
     LIMIT 1`,
    [customerId, user.id, today]
  );
  if (!visitRes.rows.length) {
    return {
      ok: false,
      status: 403,
      message: 'Customer is not in your permanent book and is not on your published route for today.',
    };
  }
  return { ok: true, row };
}

/** True when payment was taken at the branch office (not a field stop). */
export function isOfficeCollectionChannel(body = {}) {
  const channel = String(body.collection_channel ?? body.collectionChannel ?? '')
    .trim()
    .toLowerCase()
    .replace(/-/g, '_');
  return channel === 'office' || channel === 'walk_in' || channel === 'walkin';
}

/** Branch Manager (and Super Admin) may record office collections for the assigned branch. */
export function isBranchOfficeRecorder(user = {}) {
  return ['branch_manager', 'super_admin'].includes(String(user.roleSlug || ''));
}

/**
 * Office collections: permanent book only (Primary Collector).
 * Cover stops and directory browsing alone are not enough.
 */
export async function assertCollectorPermanentBook(pool, user, customerId) {
  const result = await pool.query(
    `SELECT customer_id, branch_id, account_manager_id, first_name, last_name
     FROM customers WHERE customer_id = $1`,
    [customerId]
  );
  if (!result.rows.length) return { ok: false, status: 404, message: 'Customer not found.' };
  const row = result.rows[0];
  if (user.branchId != null && row.branch_id !== user.branchId) {
    return { ok: false, status: 403, message: 'Customer is outside your branch.' };
  }
  if (Number(row.account_manager_id) !== Number(user.id)) {
    return {
      ok: false,
      status: 403,
      message: 'Office collections are limited to customers in your permanent book.',
    };
  }
  return { ok: true, row };
}

/**
 * BM office collection: any Active customer in the manager's branch.
 */
export async function assertBranchOfficeCustomer(pool, user, customerId) {
  const result = await pool.query(
    `SELECT customer_id, branch_id, account_manager_id, first_name, last_name, status
     FROM customers WHERE customer_id = $1`,
    [customerId]
  );
  if (!result.rows.length) return { ok: false, status: 404, message: 'Customer not found.' };
  const row = result.rows[0];
  if (user.branchId != null && Number(row.branch_id) !== Number(user.branchId)) {
    return { ok: false, status: 403, message: 'Customer is outside your branch.' };
  }
  if (String(row.status || '') !== 'Active') {
    return { ok: false, status: 409, message: 'Office collection is limited to Active customers.' };
  }
  return { ok: true, row };
}

/**
 * After an office payment, close open Collection stops for this customer so they
 * leave the pending list for the current payment period.
 */
export async function closePendingOfficeCollectionVisits(client, customerId, visitOutcome) {
  const id = Number(customerId);
  if (!Number.isFinite(id) || id <= 0) return [];
  const today = manilaDateString();
  const outcome = String(visitOutcome || 'Collected').slice(0, 40);
  try {
    const completed = await client.query(
      `UPDATE field_visits
       SET status = 'Completed',
           visit_outcome = $3,
           visited_at = COALESCE(visited_at, CURRENT_TIMESTAMP),
           updated_at = CURRENT_TIMESTAMP
       WHERE customer_id = $1
         AND visit_type = 'Collection'
         AND scheduled_date <= $2::date
         AND status NOT IN ('Completed', 'Cancelled')
         AND sales_invoice_id IS NULL
       RETURNING visit_id, user_id`,
      [id, today, outcome]
    );
    return completed.rows;
  } catch {
    const completed = await client.query(
      `UPDATE field_visits
       SET status = 'Completed'
       WHERE customer_id = $1
         AND visit_type = 'Collection'
         AND scheduled_date <= $2::date
         AND status NOT IN ('Completed', 'Cancelled')
         AND sales_invoice_id IS NULL
       RETURNING visit_id, user_id`,
      [id, today]
    );
    return completed.rows;
  }
}

/**
 * Collections may only be logged against a published Collection visit for this collector.
 * Directory browsing alone must not authorize a payment.
 * Office / walk-in payments use assertCollectorPermanentBook instead.
 */
export async function assertCollectorPublishedVisit(pool, user, customerId, visitId = null) {
  const todayRes = await pool.query(
    `SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date::text AS today`
  );
  const today = todayRes.rows[0]?.today;

  if (visitId != null && Number.isFinite(Number(visitId))) {
    const byId = await pool.query(
      `SELECT visit_id, customer_id, scheduled_date::text AS scheduled_date, status, visit_type,
              sales_invoice_id, visit_outcome
       FROM field_visits
       WHERE visit_id = $1
         AND user_id = $2
         AND visit_type = 'Collection'`,
      [Number(visitId), user.id]
    );
    if (!byId.rows.length) {
      return { ok: false, status: 403, message: 'Visit not found on your published route.' };
    }
    const visit = byId.rows[0];
    if (Number(visit.customer_id) !== Number(customerId)) {
      return { ok: false, status: 403, message: 'Visit does not match this customer.' };
    }
    if (String(visit.scheduled_date).slice(0, 10) !== String(today).slice(0, 10)) {
      return { ok: false, status: 403, message: 'Collections are only allowed for today\'s published route stops.' };
    }
    if (String(visit.status || '') === 'Completed') {
      return {
        ok: false,
        status: 409,
        message: visit.visit_outcome
          ? `This stop is already closed (${visit.visit_outcome}). Collection is not allowed.`
          : 'This stop is already closed. Collection is not allowed.',
      };
    }
    return { ok: true, visit };
  }

  const byCustomer = await pool.query(
    `SELECT visit_id, customer_id, scheduled_date::text AS scheduled_date, status, visit_type,
            sales_invoice_id, visit_outcome
     FROM field_visits
     WHERE customer_id = $1
       AND user_id = $2
       AND visit_type = 'Collection'
       AND scheduled_date = $3::date
     ORDER BY visit_id DESC
     LIMIT 1`,
    [customerId, user.id, today]
  );
  if (!byCustomer.rows.length) {
    return {
      ok: false,
      status: 403,
      message: 'This customer is not on your published route for today.',
    };
  }
  const visit = byCustomer.rows[0];
  if (String(visit.status || '') === 'Completed') {
    return {
      ok: false,
      status: 409,
      message: visit.visit_outcome
        ? `This stop is already closed (${visit.visit_outcome}). Collection is not allowed.`
        : 'This stop is already closed. Collection is not allowed.',
    };
  }
  return { ok: true, visit };
}

async function nextReceiptNumber(client) {
  const year = new Date().getFullYear();
  const prefix = `RCP-${year}-`;
  const found = await client.query(
    `SELECT receipt_number FROM collection_payment
     WHERE receipt_number LIKE $1
     ORDER BY collectionpayment_id DESC LIMIT 1`,
    [`${prefix}%`]
  );
  let seq = 1;
  if (found.rows.length) {
    const tail = found.rows[0].receipt_number.split('-').pop();
    seq = (Number(tail) || 0) + 1;
  }
  return `${prefix}${String(seq).padStart(4, '0')}`;
}

const ALLOWED_COLLECTOR_METHODS = new Map([
  ['cash', 'Cash'],
  ['gcash', 'GCash'],
  ['mobile money', 'GCash'],
]);

function normalizeCollectorMethod(methodName) {
  const key = String(methodName || '').trim().toLowerCase();
  return ALLOWED_COLLECTOR_METHODS.get(key) || null;
}

async function resolvePaymentMethodId(client, methodName) {
  const canonical = normalizeCollectorMethod(methodName) || String(methodName || 'Cash').trim();
  const found = await client.query(
    `SELECT payment_method_id FROM payment_methods
     WHERE LOWER(method_name) = LOWER($1) AND status = 'Active' LIMIT 1`,
    [canonical]
  );
  if (found.rows.length) return found.rows[0].payment_method_id;
  const insert = await client.query(
    `INSERT INTO payment_methods (method_name, description, status)
     VALUES ($1, $2, 'Active')
     ON CONFLICT (method_name) DO UPDATE SET status = 'Active'
     RETURNING payment_method_id`,
    [canonical, `${canonical} payment`]
  );
  return insert.rows[0]?.payment_method_id || 1;
}

export async function applyCollectionPayment(client, user, body, ipAddress = '127.0.0.1') {
  const officeChannelEarly = isOfficeCollectionChannel(body);
  if (user.roleSlug && user.roleSlug !== 'collector') {
    if (!(officeChannelEarly && isBranchOfficeRecorder(user))) {
      throw new ApplyError('Only a collector can sync a collection.', 403);
    }
  }
  const customerId = Number(body.customer_id);
  const amount = money(body.amount);
  const generateReceipt = body.generate_receipt !== false;
  const rawNotes = body.notes ? String(body.notes).trim() : '';
  const canonicalMethod = normalizeCollectorMethod(body.payment_method);

  if (!Number.isFinite(customerId) || !Number.isFinite(amount) || amount <= 0) {
    throw new ApplyError('Valid customer_id and amount greater than zero are required.');
  }
  if (!canonicalMethod) {
    throw new ApplyError('Only Cash and GCash payment modes are accepted.', 400);
  }
  if (user.branchId == null) {
    throw new ApplyError('No branch assigned.', 403);
  }

  const rawRef = String(body.reference_number ?? body.gcash_reference ?? '').trim();
  const rawProof = String(
    body.payment_proof_image ?? body.gcash_payment_proof ?? body.paymentProof ?? ''
  ).trim();
  const officeChannel = isOfficeCollectionChannel(body);

  if (canonicalMethod === 'GCash') {
    if (!rawRef || rawRef.length < 6) {
      throw new ApplyError('A valid GCash reference number (at least 6 characters) is required.', 400);
    }
    const dupRef = await client.query(
      `SELECT collectionpayment_id FROM collection_payment
       WHERE LOWER(COALESCE(reference_number, '')) = LOWER($1)
         AND status <> 'Cancelled'
       LIMIT 1`,
      [rawRef]
    );
    if (dupRef.rows.length) {
      throw new ApplyError('This GCash reference number has already been recorded.', 409);
    }
    if (officeChannel && !rawProof) {
      throw new ApplyError('GCash office collections require a payment proof image.', 400);
    }
    if (rawProof && !rawProof.startsWith('data:image/')) {
      throw new ApplyError('payment_proof_image must be a valid image upload.', 400);
    }
    if (rawProof && rawProof.length > 900_000) {
      throw new ApplyError('Payment proof is too large. Use a smaller image.', 400);
    }
  }
  const paymentProofImage = canonicalMethod === 'GCash' && rawProof ? rawProof : null;

  let access;
  let visitGate;
  if (officeChannel) {
    access = isBranchOfficeRecorder(user)
      ? await assertBranchOfficeCustomer(client, user, customerId)
      : await assertCollectorPermanentBook(client, user, customerId);
    if (!access.ok) throw new ApplyError(access.message, access.status);
    visitGate = { ok: true, visit: null };
  } else {
    access = await assertCollectorCustomerAccess(client, user, customerId);
    if (!access.ok) throw new ApplyError(access.message, access.status);

    visitGate = await assertCollectorPublishedVisit(
      client,
      user,
      customerId,
      body.visit_id ?? body.visitId ?? null
    );
    if (!visitGate.ok) throw new ApplyError(visitGate.message, visitGate.status);
  }

  // Spot Cash Cash pickup visits must be collected in full (Log a Sale same-day rule).
  const spotVisitId = Number(visitGate.visit?.visit_id || body.visit_id || body.visitId);
  if (Number.isFinite(spotVisitId) && spotVisitId > 0) {
    const spotVisit = await client.query(
      `SELECT fv.visit_id, fv.sales_invoice_id,
              si.pay_type, si.spot_cash_settlement, si.total_amount
       FROM field_visits fv
       LEFT JOIN sales_invoices si ON si.sales_invoices_id = fv.sales_invoice_id
       WHERE fv.visit_id = $1`,
      [spotVisitId]
    );
    const spot = spotVisit.rows[0];
    if (
      spot?.sales_invoice_id
      && String(spot.pay_type || '').toLowerCase() === 'full'
      && spot.spot_cash_settlement === 'awaiting_pickup'
    ) {
      // GCash is collected at Log a Sale; field Spot Cash pickup is Cash only.
      if (canonicalMethod === 'GCash') {
        throw new ApplyError(
          'Spot Cash pickup accepts Cash only. GCash should be collected during Log a Sale.',
          400
        );
      }
      const invoiceDue = money(spot.total_amount);
      const balCheck = await client.query(
        `SELECT outstanding_balance FROM customer_activity WHERE customer_id = $1`,
        [customerId]
      );
      const outstandingNow = money(balCheck.rows[0]?.outstanding_balance || 0);
      const required = Math.min(invoiceDue > 0 ? invoiceDue : outstandingNow, outstandingNow);
      if (required > 0 && Math.abs(amount - required) > 0.009) {
        throw new ApplyError(
          `Spot Cash must be collected in full today (₱${required.toFixed(2)}). Partial payment is not allowed — use No Payment to cancel the sale.`,
          400
        );
      }
    }
  }

  const paymentCollectorId = (
    officeChannel
    && isBranchOfficeRecorder(user)
    && Number(access.row?.account_manager_id) > 0
  )
    ? Number(access.row.account_manager_id)
    : Number(user.id);

  // Prevent accidental rapid duplicate submissions for the same customer and amount
  const recentDup = isBranchOfficeRecorder(user) && officeChannel
    ? await client.query(
      `SELECT collectionpayment_id, receipt_number
       FROM collection_payment
       WHERE customer_id = $1
         AND amount = $2
         AND status <> 'Cancelled'
         AND created_at >= CURRENT_TIMESTAMP - INTERVAL '60 seconds'
       LIMIT 1`,
      [customerId, amount]
    )
    : await client.query(
      `SELECT collectionpayment_id, receipt_number
       FROM collection_payment
       WHERE collector_id = $1
         AND customer_id = $2
         AND amount = $3
         AND status <> 'Cancelled'
         AND created_at >= CURRENT_TIMESTAMP - INTERVAL '60 seconds'
       LIMIT 1`,
      [user.id, customerId, amount]
    );
  if (recentDup.rows.length) {
    throw new ApplyError(
      `Duplicate submission prevented: collection ${recentDup.rows[0].receipt_number} for this amount was just recorded.`,
      409
    );
  }

  const balRow = await client.query(
    `SELECT outstanding_balance FROM customer_activity WHERE customer_id = $1 FOR UPDATE`,
    [customerId]
  );
  const previousBalance = money(balRow.rows[0]?.outstanding_balance || 0);
  if (body.expected_balance != null && money(body.expected_balance) !== previousBalance) {
    throw new SyncConflict(
      `The outstanding balance changed from ${money(body.expected_balance)} to ${previousBalance} after this collection was saved on the device.`
    );
  }
  if (previousBalance <= 0) {
    throw new ApplyError('Customer has no outstanding balance to collect.');
  }
  if (amount > previousBalance) {
    throw new SyncConflict(`Amount exceeds outstanding balance (${previousBalance}).`);
  }

  const wantEarlySettlement = body.early_settlement === true
    || String(body.settlement_mode || '').trim().toLowerCase() === 'early_first_month';

  let earlyPlan = null;
  if (wantEarlySettlement) {
    const invoices = await loadOpenInvoicesForCollectionTerms(client, customerId);
    const primary = selectPrimaryOpenInstallment(invoices);
    if (!primary) {
      throw new ApplyError('Early settlement requires an open installment invoice.', 400);
    }
    const originalTotal = money(
      primary.original_total_amount ?? primary.final_obligation ?? primary.total_amount
    );
    const invoiceBalance = money(primary.invoice_balance ?? primary.balance);
    const early = buildEarlySettlementInfo({
      originalTotal,
      termMonths: primary.term_months,
      saleDate: primary.invoices_date || primary.sale_date,
      invoiceBalance,
      asOfDate: manilaDateString(),
    });
    if (!early.eligible || !early.can_apply) {
      throw new ApplyError(
        'First-month early settlement is not available for this account right now.',
        409
      );
    }
    if (Math.abs(amount - money(early.settle_amount)) > 0.009) {
      throw new ApplyError(
        `Early settlement cash amount must be PHP ${money(early.settle_amount).toFixed(2)} (save PHP ${money(early.savings_amount).toFixed(2)}).`,
        400
      );
    }
    earlyPlan = {
      invoiceId: Number(primary.sales_invoices_id),
      settleAmount: money(early.settle_amount),
      savingsAmount: money(early.savings_amount),
      clearsBalance: money(early.clears_invoice_balance),
      discountedObligation: money(early.discounted_obligation),
      rate: Number(early.rate) || 0,
      originalTotal,
    };
  }

  const paymentMethodId = await resolvePaymentMethodId(client, canonicalMethod);
  const receiptNumber = await nextReceiptNumber(client);
  const { date, time } = manilaNow();
  const combinedNotes = [
    officeChannel
      ? (isBranchOfficeRecorder(user) ? 'Office collection at branch' : 'Office collection')
      : null,
    earlyPlan
      ? `Early settlement (1st month): paid PHP ${earlyPlan.settleAmount.toFixed(2)}, discount PHP ${earlyPlan.savingsAmount.toFixed(2)}`
      : null,
    canonicalMethod === 'GCash' && rawRef ? `GCash Ref: ${rawRef}` : null,
    rawNotes || null,
  ]
    .filter(Boolean)
    .join(' · ') || null;

  const paymentInsert = await client.query(
    `INSERT INTO collection_payment (
       receipt_number, customer_id, collector_id, branch_id, amount,
       payment_method_id, payment_date, payment_time, status, notes, reference_number,
       payment_proof_image, early_settlement_discount, early_settlement_invoice_id
     ) VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8::time, 'Completed', $9, $10, $11, $12, $13)
     RETURNING collectionpayment_id, receipt_number, amount, payment_date::text AS payment_date, payment_time::text AS payment_time, status, reference_number, notes,
               early_settlement_discount, early_settlement_invoice_id,
               CASE WHEN payment_proof_image IS NOT NULL AND BTRIM(payment_proof_image) <> '' THEN TRUE ELSE FALSE END AS has_payment_proof`,
    [
      receiptNumber,
      customerId,
      paymentCollectorId,
      user.branchId,
      amount,
      paymentMethodId,
      date,
      time,
      combinedNotes,
      canonicalMethod === 'GCash' ? rawRef : null,
      paymentProofImage,
      earlyPlan ? earlyPlan.savingsAmount : null,
      earlyPlan ? earlyPlan.invoiceId : null,
    ]
  );
  const payment = paymentInsert.rows[0];
  const collectionId = payment.collectionpayment_id;

  const spotCashLateNote = String(body.spot_cash_late_note ?? body.late_note ?? '').trim() || null;
  const spotCashLateReason = String(body.spot_cash_late_reason ?? body.late_reason ?? '').trim() || null;
  const paymentWithLate = {
    ...payment,
    customer_id: customerId,
    collector_id: paymentCollectorId,
    visit_id: visitGate.visit?.visit_id ?? null,
    spot_cash_late_note: spotCashLateNote,
    spot_cash_late_reason: spotCashLateReason,
  };

  const balances = earlyPlan
    ? await applyEarlySettlementCollection(client, paymentWithLate, earlyPlan, user.id)
    : await applyConfirmedCollection(client, paymentWithLate);

  let closedOfficeVisits = [];
  if (officeChannel) {
    const outcome = earlyPlan
      ? 'Early Settlement'
      : await collectionVisitOutcomeLabel(client, customerId, amount, balances.previousBalance);
    closedOfficeVisits = await closePendingOfficeCollectionVisits(client, customerId, outcome);
  }

  let receiptsId = null;
  if (generateReceipt) {
    const receipt = await client.query(
      `INSERT INTO digital_receipts (collection_id, receipt_number, receipt_date, generated_by)
       VALUES ($1, $2, ($3::date + $4::time)::timestamp, $5)
       RETURNING receipts_id`,
      [collectionId, receiptNumber, date, time, user.id]
    );
    receiptsId = receipt.rows[0].receipts_id;
  }

  await writePaymentAudit(
    client,
    user.id,
    earlyPlan ? 'Early settlement collection recorded' : 'Collection recorded',
    paymentAuditDetail(
      payment,
      earlyPlan
        ? `Early settle cash PHP ${earlyPlan.settleAmount.toFixed(2)}, discount PHP ${earlyPlan.savingsAmount.toFixed(2)}. Balance updated to PHP ${balances.remainingBalance.toFixed(2)}.`
        : `Balance updated to PHP ${balances.remainingBalance.toFixed(2)}.`
    ),
    ipAddress,
    { paymentId: collectionId, branchId: user.branchId }
  );

  return {
    kind: 'payment',
    payment: {
      ...payment,
      payment_method: canonicalMethod,
      early_settlement: Boolean(earlyPlan),
      early_settlement_discount: earlyPlan ? earlyPlan.savingsAmount : null,
    },
    customerId,
    receiptsId,
    previousBalance: balances.previousBalance,
    remainingBalance: balances.remainingBalance,
    awaitingReview: false,
    collectorId: paymentCollectorId,
    closedVisitCollectorIds: [...new Set(
      closedOfficeVisits.map((row) => Number(row.user_id)).filter((id) => Number.isFinite(id) && id > 0)
    )],
  };
}

async function lockReviewedCollection(client, paymentId, expectedStatus, scopedBranchId) {
  const params = [paymentId, expectedStatus];
  let branchSql = 'TRUE';
  if (scopedBranchId != null) {
    params.push(scopedBranchId);
    branchSql = `branch_id = $${params.length}`;
  }
  const existing = await client.query(
    `SELECT collectionpayment_id, receipt_number, customer_id, collector_id, branch_id,
            amount, payment_date::text AS payment_date, status
     FROM collection_payment
     WHERE collectionpayment_id = $1
       AND status = $2
       AND ${branchSql}
     FOR UPDATE`,
    params
  );
  return existing.rows[0] || null;
}

/**
 * After an installment period is paid, move invoice.due_date to the next payment_due_day
 * so SAW stops listing the account as Overdue until that next cycle.
 */
export async function advanceInstallmentDueAfterPayment(client, {
  customerId,
  paymentAmount,
  paymentDate,
  remainingBalance,
}) {
  const paid = money(paymentAmount);
  const remaining = money(remainingBalance);
  const payDate = String(paymentDate || '').slice(0, 10);
  if (!Number.isFinite(customerId) || paid <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(payDate)) {
    return { advanced: 0 };
  }
  // Fully paid — invoice closed; SAW already excludes zero balance.
  if (remaining <= 0.009) return { advanced: 0 };

  const inv = await client.query(
    `SELECT si.sales_invoices_id,
            si.due_date::text AS due_date,
            si.monthly_amount,
            si.pay_type,
            cci.payment_due_day
     FROM sales_invoices si
     LEFT JOIN customer_credit_info cci ON cci.customer_id = si.customer_id
     WHERE si.customer_id = $1
       AND si.status IN ('Confirmed', 'Pending Review')
       AND LOWER(COALESCE(si.pay_type, '')) IN ('installment', 'monthly')
       AND si.due_date IS NOT NULL
     ORDER BY si.due_date ASC, si.sales_invoices_id ASC
     LIMIT 1
     FOR UPDATE OF si`,
    [customerId]
  );
  const row = inv.rows[0];
  if (!row) return { advanced: 0 };

  const monthly = money(row.monthly_amount);
  const periodDue = amountDueThisPeriod(monthly, money(paid + remaining));
  // Must cover at least one installment period (or the remaining balance if smaller).
  if (periodDue <= 0 || paid + 0.009 < periodDue) return { advanced: 0 };

  const dueDay = normalizePaymentDueDay(row.payment_due_day);
  let nextDue = dueDay != null
    ? nextInstallmentDueAfterPayment(payDate, dueDay)
    : null;
  if (!nextDue) {
    // Fallback: +1 calendar month from current due date.
    const current = String(row.due_date || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(current)) {
      const [y, m, d] = current.split('-').map(Number);
      const dt = new Date(Date.UTC(y, m, d)); // month+1 via Date.UTC month index
      nextDue = dt.toISOString().slice(0, 10);
    }
  }
  if (!nextDue) return { advanced: 0 };
  const currentDue = String(row.due_date || '').slice(0, 10);
  if (currentDue && nextDue <= currentDue) return { advanced: 0 };

  await client.query(
    `UPDATE sales_invoices
     SET due_date = $2::date
     WHERE sales_invoices_id = $1`,
    [row.sales_invoices_id, nextDue]
  );

  // Mark oldest open schedule row(s) Paid for this period payment.
  try {
    let left = paid;
    const openRows = await client.query(
      `SELECT installment_id, scheduled_amount, paid_amount
       FROM sales_invoice_installments
       WHERE invoice_id = $1
         AND status IS DISTINCT FROM 'Paid'
       ORDER BY installment_number ASC
       FOR UPDATE`,
      [row.sales_invoices_id]
    );
    for (const inst of openRows.rows) {
      if (left <= 0.009) break;
      const scheduled = money(inst.scheduled_amount);
      const already = money(inst.paid_amount);
      const need = Math.max(0, money(scheduled - already));
      if (need <= 0) {
        await client.query(
          `UPDATE sales_invoice_installments
           SET status = 'Paid', paid_amount = scheduled_amount
           WHERE installment_id = $1`,
          [inst.installment_id]
        );
        continue;
      }
      const apply = money(Math.min(left, need));
      const newPaid = money(already + apply);
      const status = newPaid + 0.009 >= scheduled ? 'Paid' : 'Partial';
      await client.query(
        `UPDATE sales_invoice_installments
         SET paid_amount = $2, status = $3
         WHERE installment_id = $1`,
        [inst.installment_id, newPaid, status]
      );
      left = money(left - apply);
    }
  } catch (schedErr) {
    console.warn('[collectionPayment] installment schedule advance skipped:', schedErr.message);
  }

  return { advanced: 1, invoiceId: row.sales_invoices_id, nextDue };
}

/**
 * Repair invoices that were collected but never had due_date advanced (legacy payments).
 */
export async function repairInstallmentDueDatesAfterCollections(pool, { customerIds = null } = {}) {
  const params = [];
  let customerFilter = '';
  if (Array.isArray(customerIds) && customerIds.length) {
    params.push(customerIds.map(Number).filter((n) => Number.isFinite(n) && n > 0));
    customerFilter = `AND si.customer_id = ANY($${params.length}::int[])`;
  }

  const rows = await pool.query(
    `SELECT si.sales_invoices_id, si.customer_id, si.due_date::text AS due_date,
            si.monthly_amount, cci.payment_due_day,
            ca.last_collection_date::text AS last_collection_date,
            ca.outstanding_balance,
            (
              SELECT ch.payment_amount
              FROM credit_history ch
              WHERE ch.customer_id = si.customer_id
                AND ch.sales_id = si.sales_invoices_id
              ORDER BY ch.transaction_date DESC NULLS LAST
              LIMIT 1
            ) AS last_payment_amount,
            (
              SELECT ch.transaction_date::text
              FROM credit_history ch
              WHERE ch.customer_id = si.customer_id
                AND ch.sales_id = si.sales_invoices_id
              ORDER BY ch.transaction_date DESC NULLS LAST
              LIMIT 1
            ) AS last_payment_date
     FROM sales_invoices si
     JOIN customer_activity ca ON ca.customer_id = si.customer_id
     LEFT JOIN customer_credit_info cci ON cci.customer_id = si.customer_id
     WHERE si.status IN ('Confirmed', 'Pending Review')
       AND LOWER(COALESCE(si.pay_type, '')) IN ('installment', 'monthly')
       AND si.due_date IS NOT NULL
       AND COALESCE(ca.outstanding_balance, 0) > 0
       AND ca.last_collection_date IS NOT NULL
       AND si.due_date <= ca.last_collection_date
       ${customerFilter}`,
    params
  );

  let advanced = 0;
  for (const row of rows.rows) {
    const payDate = String(row.last_payment_date || row.last_collection_date || '').slice(0, 10);
    const payAmt = money(row.last_payment_amount || row.monthly_amount || 0);
    if (!payDate || payAmt <= 0) continue;
    const result = await advanceInstallmentDueAfterPayment(pool, {
      customerId: row.customer_id,
      paymentAmount: payAmt,
      paymentDate: payDate,
      remainingBalance: row.outstanding_balance,
    });
    if (result.advanced) advanced += 1;
  }
  return { advanced, checked: rows.rowCount || 0 };
}

async function recordAllocatedCredit(client, payment, previousBalance, amount) {
  const open = await client.query(
    `SELECT si.sales_invoices_id,
            COALESCE(si.final_obligation, si.total_amount)::float AS obligation,
            COALESCE(paid.paid, 0)::float AS paid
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
       AND COALESCE(paid.paid, 0) < COALESCE(si.final_obligation, si.total_amount)
     ORDER BY si.due_date ASC, si.sales_invoices_id ASC
     FOR UPDATE OF si`,
    [payment.customer_id]
  );

  const slices = [];
  let left = money(amount);
  for (const invoice of open.rows) {
    if (left <= 0) break;
    const unpaid = money(Number(invoice.obligation) - Number(invoice.paid));
    if (unpaid <= 0) continue;
    const slice = money(Math.min(left, unpaid));
    slices.push({ salesId: invoice.sales_invoices_id, amount: slice });
    left = money(left - slice);
  }
  if (left > 0) slices.push({ salesId: null, amount: left });

  let running = money(previousBalance);
  for (const slice of slices) {
    const remaining = Math.max(0, money(running - slice.amount));
    await client.query(
      `INSERT INTO credit_history (
         customer_id, sales_id, collection_id, previous_balance, payment_amount,
         remaining_balance, payment_status, transaction_date
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date)`,
      [
        payment.customer_id,
        slice.salesId,
        payment.collectionpayment_id,
        running,
        slice.amount,
        remaining,
        remaining === 0 ? 'Paid' : 'Partial',
        payment.payment_date,
      ]
    );
    running = remaining;
  }
}

/**
 * Phase 2: cash settle_amount + write off savings against the installment invoice.
 * Collection totals stay cash-only; discount is audited on sales_invoice_adjustments.
 */
async function applyEarlySettlementCollection(client, payment, earlyPlan, authorizedBy) {
  const settleAmount = money(earlyPlan.settleAmount);
  const savingsAmount = money(earlyPlan.savingsAmount);
  const clearsBalance = money(earlyPlan.clearsBalance);
  const discountedObligation = money(earlyPlan.discountedObligation);

  const balRow = await client.query(
    `SELECT outstanding_balance FROM customer_activity WHERE customer_id = $1 FOR UPDATE`,
    [payment.customer_id]
  );
  const previousBalance = money(balRow.rows[0]?.outstanding_balance || 0);
  if (previousBalance <= 0) {
    throw new ApplyError('Customer has no outstanding balance to collect.', 409);
  }
  if (clearsBalance > previousBalance + 0.009) {
    throw new SyncConflict(
      `Early settlement clear amount exceeds outstanding balance (${previousBalance}).`
    );
  }

  const inv = await client.query(
    `SELECT sales_invoices_id, final_obligation, total_amount, original_total_amount, discount_amount
     FROM sales_invoices
     WHERE sales_invoices_id = $1
       AND customer_id = $2
     FOR UPDATE`,
    [earlyPlan.invoiceId, payment.customer_id]
  );
  if (!inv.rows.length) {
    throw new ApplyError('Early settlement invoice was not found.', 404);
  }

  await client.query(
    `INSERT INTO sales_invoice_adjustments (
       invoice_id, adjustment_type, original_total_amount, discount_rate, discount_amount,
       resulting_obligation, reason, authorized_by
     ) VALUES ($1, 'early_settlement_within_1_month', $2, $3, $4, $5, $6, $7)`,
    [
      earlyPlan.invoiceId,
      earlyPlan.originalTotal,
      earlyPlan.rate,
      savingsAmount,
      discountedObligation,
      `First-month early settlement on collection ${payment.receipt_number}: customer paid PHP ${settleAmount.toFixed(2)}; write-off PHP ${savingsAmount.toFixed(2)}.`,
      authorizedBy || null,
    ]
  );

  await client.query(
    `UPDATE sales_invoices
     SET final_obligation = $2,
         discount_rate = GREATEST(COALESCE(discount_rate, 0), $3),
         discount_amount = COALESCE(discount_amount, 0) + $4,
         original_total_amount = COALESCE(original_total_amount, $5)
     WHERE sales_invoices_id = $1`,
    [
      earlyPlan.invoiceId,
      discountedObligation,
      earlyPlan.rate,
      savingsAmount,
      earlyPlan.originalTotal,
    ]
  );

  const remainingBalance = Math.max(0, money(previousBalance - clearsBalance));
  if (balRow.rows.length) {
    await client.query(
      `UPDATE customer_activity
       SET outstanding_balance = $1, last_collection_date = $2::date, updated_at = NOW()
       WHERE customer_id = $3`,
      [remainingBalance, payment.payment_date, payment.customer_id]
    );
  } else {
    await client.query(
      `INSERT INTO customer_activity (customer_id, outstanding_balance, purchase_volume, last_collection_date)
       VALUES ($1, $2, 0, $3::date)`,
      [payment.customer_id, remainingBalance, payment.payment_date]
    );
  }

  // Cash allocation only (discount is on adjustments). Clears invoice vs reduced final_obligation.
  await client.query(
    `INSERT INTO credit_history (
       customer_id, sales_id, collection_id, previous_balance, payment_amount,
       remaining_balance, payment_status, transaction_date
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date)`,
    [
      payment.customer_id,
      earlyPlan.invoiceId,
      payment.collectionpayment_id,
      previousBalance,
      settleAmount,
      remainingBalance,
      remainingBalance === 0 ? 'Paid' : 'Partial',
      payment.payment_date,
    ]
  );

  const paymentVisitId = Number(payment.visit_id);
  const hasPaymentVisit = Number.isFinite(paymentVisitId) && paymentVisitId > 0;
  let completedVisitIds = [];
  try {
    const completed = await client.query(
      `UPDATE field_visits
       SET status = 'Completed',
           visit_outcome = 'Early Settlement',
           visited_at = COALESCE(visited_at, CURRENT_TIMESTAMP),
           updated_at = CURRENT_TIMESTAMP
       WHERE user_id = $1 AND customer_id = $2
         AND scheduled_date <= CURRENT_DATE
         AND (
           status <> 'Completed'
           OR visit_outcome IS DISTINCT FROM 'Early Settlement'
         )
         AND (
           sales_invoice_id IS NULL
           OR ($3::int IS NOT NULL AND visit_id = $3::int)
         )
       RETURNING visit_id`,
      [payment.collector_id, payment.customer_id, hasPaymentVisit ? paymentVisitId : null]
    );
    completedVisitIds = completed.rows.map((r) => Number(r.visit_id));
  } catch {
    const completed = await client.query(
      `UPDATE field_visits
       SET status = 'Completed',
           visit_outcome = 'Early Settlement'
       WHERE user_id = $1 AND customer_id = $2
         AND scheduled_date <= CURRENT_DATE
         AND status <> 'Completed'
         AND (
           sales_invoice_id IS NULL
           OR ($3::int IS NOT NULL AND visit_id = $3::int)
         )
       RETURNING visit_id`,
      [payment.collector_id, payment.customer_id, hasPaymentVisit ? paymentVisitId : null]
    );
    completedVisitIds = completed.rows.map((r) => Number(r.visit_id));
  }
  if (hasPaymentVisit && !completedVisitIds.includes(paymentVisitId)) {
    completedVisitIds.push(paymentVisitId);
  }
  try {
    await markSpotCashCollectedForVisits(client, completedVisitIds, payment.payment_date, {
      lateNote: payment.spot_cash_late_note || null,
      lateReason: payment.spot_cash_late_reason || null,
      actorUserId: payment.collector_id,
    });
  } catch (spotErr) {
    if (spotErr?.name === 'ApplyError') throw spotErr;
    console.warn('[collectionPayment] spot cash collected mark skipped:', spotErr.message);
  }

  // Close installment schedule rows so Progress / schedule UI show Paid after early discount.
  try {
    await client.query(
      `UPDATE sales_invoice_installments
       SET paid_amount = scheduled_amount,
           status = 'Paid'
       WHERE invoice_id = $1
         AND status IS DISTINCT FROM 'Paid'`,
      [earlyPlan.invoiceId]
    );
  } catch (schedErr) {
    console.warn('[collectionPayment] installment schedule close skipped:', schedErr.message);
  }

  try {
    const {
      markPromiseKeptIfApplicable,
      resetFollowUpCountersOnPayment,
    } = await import('./collectionFollowUp.js');
    await markPromiseKeptIfApplicable(client, payment.customer_id, settleAmount);
    await resetFollowUpCountersOnPayment(client, payment.customer_id);
  } catch (fuErr) {
    console.warn('[collectionPayment] follow-up reset skipped:', fuErr.message);
  }

  try {
    await clearSawResultIfZeroBalance(client, payment.customer_id, remainingBalance);
  } catch (sawErr) {
    console.warn('[collectionPayment] saw_results zero-balance cleanup skipped:', sawErr.message);
  }

  return { previousBalance, remainingBalance, earlySettlement: earlyPlan };
}

async function applyConfirmedCollection(client, payment) {
  const amount = money(payment.amount);
  const balRow = await client.query(
    `SELECT outstanding_balance FROM customer_activity WHERE customer_id = $1 FOR UPDATE`,
    [payment.customer_id]
  );
  const previousBalance = money(balRow.rows[0]?.outstanding_balance || 0);
  if (previousBalance <= 0) {
    throw new ApplyError('Customer has no outstanding balance to collect.', 409);
  }
  if (amount > previousBalance) {
    throw new SyncConflict(`Amount exceeds outstanding balance (${money(previousBalance)}).`);
  }
  const remainingBalance = Math.max(0, money(previousBalance - amount));
  if (balRow.rows.length) {
    await client.query(
      `UPDATE customer_activity
       SET outstanding_balance = $1, last_collection_date = $2::date, updated_at = NOW()
       WHERE customer_id = $3`,
      [remainingBalance, payment.payment_date, payment.customer_id]
    );
  } else {
    await client.query(
      `INSERT INTO customer_activity (customer_id, outstanding_balance, purchase_volume, last_collection_date)
       VALUES ($1, $2, 0, $3::date)`,
      [payment.customer_id, remainingBalance, payment.payment_date]
    );
  }
  await recordAllocatedCredit(client, payment, previousBalance, amount);
  try {
    await advanceInstallmentDueAfterPayment(client, {
      customerId: payment.customer_id,
      paymentAmount: amount,
      paymentDate: payment.payment_date,
      remainingBalance,
    });
  } catch (dueErr) {
    console.warn('[collectionPayment] installment due advance skipped:', dueErr.message);
  }
  const paymentVisitId = Number(payment.visit_id);
  const hasPaymentVisit = Number.isFinite(paymentVisitId) && paymentVisitId > 0;
  const visitOutcomeLabel = await collectionVisitOutcomeLabel(
    client,
    payment.customer_id,
    amount,
    previousBalance,
  );
  let completedVisitIds = [];
  try {
    const completed = await client.query(
      `UPDATE field_visits
       SET status = 'Completed',
           visit_outcome = $4,
           visited_at = COALESCE(visited_at, CURRENT_TIMESTAMP),
           updated_at = CURRENT_TIMESTAMP
       WHERE user_id = $1 AND customer_id = $2
         AND scheduled_date <= CURRENT_DATE
         AND (status <> 'Completed' OR visit_outcome IS DISTINCT FROM 'Collected')
         AND (
           sales_invoice_id IS NULL
           OR ($3::int IS NOT NULL AND visit_id = $3::int)
         )
       RETURNING visit_id`,
      [payment.collector_id, payment.customer_id, hasPaymentVisit ? paymentVisitId : null, visitOutcomeLabel]
    );
    completedVisitIds = completed.rows.map((r) => Number(r.visit_id));
  } catch {
    const completed = await client.query(
      `UPDATE field_visits
       SET status = 'Completed'
       WHERE user_id = $1 AND customer_id = $2
         AND scheduled_date <= CURRENT_DATE
         AND status <> 'Completed'
         AND (
           sales_invoice_id IS NULL
           OR ($3::int IS NOT NULL AND visit_id = $3::int)
         )
       RETURNING visit_id`,
      [payment.collector_id, payment.customer_id, hasPaymentVisit ? paymentVisitId : null]
    );
    completedVisitIds = completed.rows.map((r) => Number(r.visit_id));
  }
  // If payment targeted a Spot Cash invoice visit that was already Completed, still settle it.
  if (hasPaymentVisit && !completedVisitIds.includes(paymentVisitId)) {
    completedVisitIds.push(paymentVisitId);
  }
  try {
    await markSpotCashCollectedForVisits(client, completedVisitIds, payment.payment_date, {
      lateNote: payment.spot_cash_late_note || null,
      lateReason: payment.spot_cash_late_reason || null,
      actorUserId: payment.collector_id,
    });
  } catch (spotErr) {
    if (spotErr?.name === 'ApplyError') throw spotErr;
    console.warn('[collectionPayment] spot cash collected mark skipped:', spotErr.message);
  }
  try {
    const {
      markPromiseKeptIfApplicable,
      resetFollowUpCountersOnPayment,
    } = await import('./collectionFollowUp.js');
    await markPromiseKeptIfApplicable(client, payment.customer_id, amount);
    await resetFollowUpCountersOnPayment(client, payment.customer_id);
  } catch (fuErr) {
    console.warn('[collectionPayment] follow-up reset skipped:', fuErr.message);
  }
  try {
    await clearSawResultIfZeroBalance(client, payment.customer_id, remainingBalance);
  } catch (sawErr) {
    console.warn('[collectionPayment] saw_results zero-balance cleanup skipped:', sawErr.message);
  }
  return { previousBalance, remainingBalance };
}

export async function confirmCollectionPayment(client, reviewer, paymentId, scopedBranchId, reviewNote, ipAddress = '127.0.0.1') {
  const payment = await lockReviewedCollection(client, paymentId, 'Pending', scopedBranchId);
  if (!payment) {
    throw new ApplyError('Collection is not waiting for review in your branch.', 404);
  }
  const balances = await applyConfirmedCollection(client, payment);
  const updated = await client.query(
    `UPDATE collection_payment
     SET status = 'Completed', reviewed_by = $2, reviewed_at = CURRENT_TIMESTAMP, review_note = $3
     WHERE collectionpayment_id = $1
     RETURNING collectionpayment_id, receipt_number, amount, status`,
    [paymentId, reviewer.id, reviewNote || null]
  );
  await writePaymentAudit(
    client,
    reviewer.id,
    'Collection confirmed',
    paymentAuditDetail(updated.rows[0], 'Balance updated.'),
    ipAddress,
    { paymentId, branchId: payment.branch_id }
  );
  return {
    payment: updated.rows[0],
    customerId: payment.customer_id,
    remainingBalance: balances.remainingBalance,
  };
}

export async function rejectCollectionPayment(client, reviewer, paymentId, scopedBranchId, reviewNote, ipAddress = '127.0.0.1') {
  const reason = String(reviewNote || '').trim();
  if (!reason) throw new ApplyError('A rejection reason is required.');
  const payment = await lockReviewedCollection(client, paymentId, 'Pending', scopedBranchId);
  if (!payment) {
    throw new ApplyError('Collection is not waiting for review in your branch.', 404);
  }
  const updated = await client.query(
    `UPDATE collection_payment
     SET status = 'Cancelled', reviewed_by = $2, reviewed_at = CURRENT_TIMESTAMP, review_note = $3
     WHERE collectionpayment_id = $1
     RETURNING collectionpayment_id, receipt_number, amount, status`,
    [paymentId, reviewer.id, reason]
  );
  await writePaymentAudit(
    client,
    reviewer.id,
    'Collection rejected',
    paymentAuditDetail(updated.rows[0], 'Balance unchanged.'),
    ipAddress,
    { paymentId, branchId: payment.branch_id }
  );
  return { payment: updated.rows[0], customerId: payment.customer_id };
}

export async function reverseCollectionPayment(client, reviewer, paymentId, scopedBranchId, reviewNote, ipAddress = '127.0.0.1') {
  const reason = String(reviewNote || '').trim();
  if (!reason) throw new ApplyError('A reversal reason is required.');
  const payment = await lockReviewedCollection(client, paymentId, 'Completed', scopedBranchId);
  if (!payment) {
    throw new ApplyError('Only a confirmed collection in your branch can be reversed.', 404);
  }
  const amount = money(payment.amount);
  const balRow = await client.query(
    `SELECT outstanding_balance FROM customer_activity WHERE customer_id = $1 FOR UPDATE`,
    [payment.customer_id]
  );
  const previousBalance = money(balRow.rows[0]?.outstanding_balance || 0);
  const restoredBalance = money(previousBalance + amount);
  if (balRow.rows.length) {
    await client.query(
      `UPDATE customer_activity
       SET outstanding_balance = $1, updated_at = NOW()
       WHERE customer_id = $2`,
      [restoredBalance, payment.customer_id]
    );
  } else {
    await client.query(
      `INSERT INTO customer_activity (customer_id, outstanding_balance, purchase_volume)
       VALUES ($1, $2, 0)`,
      [payment.customer_id, restoredBalance]
    );
  }
  await client.query(`DELETE FROM credit_history WHERE collection_id = $1`, [paymentId]);
  const updated = await client.query(
    `UPDATE collection_payment
     SET status = 'Cancelled', reviewed_by = $2, reviewed_at = CURRENT_TIMESTAMP, review_note = $3
     WHERE collectionpayment_id = $1
     RETURNING collectionpayment_id, receipt_number, amount, status`,
    [paymentId, reviewer.id, reason]
  );
  await writePaymentAudit(
    client,
    reviewer.id,
    'Collection reversed',
    paymentAuditDetail(updated.rows[0], 'Amount returned to the balance.'),
    ipAddress,
    { paymentId, branchId: payment.branch_id }
  );
  return {
    payment: updated.rows[0],
    customerId: payment.customer_id,
    remainingBalance: restoredBalance,
  };
}
