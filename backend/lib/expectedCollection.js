/**
 * Expected installment collection for a Manila date range.
 * No Spot Cash. No monthly_amount fallback. Schedule rows required.
 *
 * Cap: remainder as of range START (payments with transaction_date < from).
 * Open-on-due: cancelled or early-settled before the installment due date → expected 0.
 * Attribution: cover overlapping due date → covering collector; else current account_manager_id.
 */

import { manilaToday, addManilaDays } from './reportsDateRange.js';

function money(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function iso(value) {
  const s = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

/**
 * Pure: allocate remainder_at_start across installments (FIFO by due_date, number).
 * @param {Array<object>} installments
 * @param {number} remainderAtStart
 * @param {{ from: string, to: string }} range
 */
export function allocateExpectedInstallments(installments, remainderAtStart, range) {
  const from = iso(range.from);
  const to = iso(range.to);
  let pool = money(remainderAtStart);
  const rows = [];
  const sorted = [...(installments || [])].sort((a, b) => {
    const da = iso(a.dueDate) || '';
    const db = iso(b.dueDate) || '';
    if (da !== db) return da.localeCompare(db);
    return (Number(a.installmentNumber) || 0) - (Number(b.installmentNumber) || 0);
  });

  for (const inst of sorted) {
    const due = iso(inst.dueDate);
    if (!due || !from || !to) continue;
    if (due > to) continue; // future beyond range — not expected in this window

    // Must have been open on due date
    if (inst.closedBeforeDue) {
      rows.push({
        ...inst,
        dueDate: due,
        expected: 0,
        bucket: due < from ? 'overdueCarriedIn' : 'currentDue',
        skipped: 'closed_before_due',
      });
      continue;
    }

    // Only overdue carried in (< from) or current due in [from, to]
    if (due < from || (due >= from && due <= to)) {
      const scheduled = money(inst.scheduledAmount);
      const expected = money(Math.min(scheduled, Math.max(0, pool)));
      pool = money(pool - expected);
      rows.push({
        ...inst,
        dueDate: due,
        expected,
        bucket: due < from ? 'overdueCarriedIn' : 'currentDue',
        skipped: null,
      });
    }
  }
  return rows;
}

/**
 * Pick holder for one due date from cover rows + account manager.
 * covers: { primaryCollectorId, coveringCollectorId, startDate, endDate, zoneId? }
 */
export function holderForDueDate({
  accountManagerId,
  territoryId = null,
  dueDate,
  covers = [],
}) {
  const due = iso(dueDate);
  const am = accountManagerId == null || accountManagerId === ''
    ? null
    : Number(accountManagerId);
  if (!due) {
    return { collectorId: Number.isFinite(am) && am > 0 ? am : null, via: 'none' };
  }

  const zone = territoryId == null || territoryId === '' ? null : Number(territoryId);
  for (const cover of covers || []) {
    const start = iso(cover.startDate || cover.start_date);
    const end = iso(cover.endDate || cover.end_date);
    if (!start || !end || due < start || due > end) continue;
    const primary = Number(cover.primaryCollectorId ?? cover.primary_collector_id);
    const covering = Number(cover.coveringCollectorId ?? cover.covering_collector_id);
    if (!Number.isFinite(covering) || covering <= 0) continue;
    if (Number.isFinite(am) && am > 0 && primary !== am) continue;
    const coverZoneRaw = cover.zoneId ?? cover.zone_id ?? cover.territory_id ?? null;
    const coverZone = coverZoneRaw == null || coverZoneRaw === '' ? null : Number(coverZoneRaw);
    if (coverZone != null && Number.isFinite(coverZone)) {
      if (!Number.isFinite(zone) || zone !== coverZone) continue;
    }
    return { collectorId: covering, via: 'cover' };
  }

  if (Number.isFinite(am) && am > 0) {
    return { collectorId: am, via: 'account_manager' };
  }
  return { collectorId: null, via: 'unassigned' };
}

export function buildCollectorExpectedMap(allocatedRows, coversByPrimary = new Map()) {
  const byCollector = new Map(); // id -> { currentDue, overdueCarriedIn, expected, items }
  let unassigned = { currentDue: 0, overdueCarriedIn: 0, expected: 0, items: [] };
  let excludedNoScheduleAccounts = 0;

  for (const row of allocatedRows || []) {
    if (row.noSchedule) {
      excludedNoScheduleAccounts += 1;
      continue;
    }
    const covers = coversByPrimary.get(Number(row.accountManagerId)) || coversByPrimary.get('all') || [];
    const holder = holderForDueDate({
      accountManagerId: row.accountManagerId,
      territoryId: row.territoryId,
      dueDate: row.dueDate,
      covers: row.covers || covers,
    });
    const expected = money(row.expected);
    const bucket = row.bucket;
    const entry = {
      invoiceId: row.invoiceId,
      customerId: row.customerId,
      dueDate: row.dueDate,
      expected,
      bucket,
      via: holder.via,
    };

    if (holder.collectorId == null) {
      if (bucket === 'overdueCarriedIn') unassigned.overdueCarriedIn = money(unassigned.overdueCarriedIn + expected);
      else unassigned.currentDue = money(unassigned.currentDue + expected);
      unassigned.expected = money(unassigned.expected + expected);
      unassigned.items.push(entry);
      continue;
    }

    const key = String(holder.collectorId);
    if (!byCollector.has(key)) {
      byCollector.set(key, {
        collectorId: key,
        currentDue: 0,
        overdueCarriedIn: 0,
        expected: 0,
        items: [],
      });
    }
    const slot = byCollector.get(key);
    if (bucket === 'overdueCarriedIn') slot.overdueCarriedIn = money(slot.overdueCarriedIn + expected);
    else slot.currentDue = money(slot.currentDue + expected);
    slot.expected = money(slot.expected + expected);
    slot.items.push(entry);
  }

  return {
    byCollector,
    unassigned,
    excludedNoScheduleAccounts,
    footnote: 'Past ranges use the current account manager unless a cover record applies.',
  };
}

export function cashReceivedPct(collected, expected) {
  const exp = money(expected);
  const col = money(collected);
  if (exp <= 0) return null;
  return Math.round((col / exp) * 1000) / 10;
}

/**
 * Load expected collection for a branch + range from Postgres.
 */
export async function loadExpectedCollection(pool, {
  branchId,
  from,
  to,
  branchScoped = true,
  bid = null,
} = {}) {
  const start = iso(from);
  const end = iso(to);
  const branch = branchScoped ? Number(bid ?? branchId) : null;
  if (!start || !end) {
    return {
      collectors: {},
      unassigned: { currentDue: 0, overdueCarriedIn: 0, expected: 0 },
      branchExpected: 0,
      branchCurrentDue: 0,
      branchOverdueCarriedIn: 0,
      excludedNoScheduleAccounts: 0,
      excludedNoScheduleAccountList: [],
      footnote: 'Past ranges use the current account manager unless a cover record applies.',
      asOfStart: start,
      dateFrom: start,
      dateTo: end,
    };
  }

  const params = [start, end];
  let branchSql = '';
  if (branch != null && Number.isFinite(branch) && branch > 0) {
    params.push(branch);
    branchSql = `AND c.branch_id = $${params.length}`;
  }

  // Installment invoices in branch that have dues overlapping interest window
  // (due <= end). Exclude Spot Cash (pay_type full).
  const invoiceRes = await pool.query(
    `SELECT
       si.sales_invoices_id AS invoice_id,
       si.customer_id,
       c.account_manager_id,
       c.territory_id,
       COALESCE(si.final_obligation, si.total_amount)::float AS final_obligation,
       COALESCE(si.original_total_amount, si.total_amount)::float AS original_total,
       si.status,
       si.updated_at,
       si.reviewed_at,
       (
         SELECT COUNT(*)::int FROM sales_invoice_installments inst
         WHERE inst.invoice_id = si.sales_invoices_id
       ) AS schedule_count,
       (
         SELECT COALESCE(SUM(ch.payment_amount), 0)::float
         FROM credit_history ch
         WHERE ch.sales_id = si.sales_invoices_id
           AND ch.transaction_date < $1::date
       ) AS paid_before_start,
       (
         SELECT COALESCE(SUM(sia.discount_amount), 0)::float
         FROM sales_invoice_adjustments sia
         WHERE sia.invoice_id = si.sales_invoices_id
           AND sia.adjustment_type ILIKE 'early_settlement%'
           AND sia.applied_at::date >= $1::date
       ) AS settlement_discount_on_or_after_start,
       (
         SELECT MIN(sia.applied_at)::date::text
         FROM sales_invoice_adjustments sia
         WHERE sia.invoice_id = si.sales_invoices_id
           AND sia.adjustment_type ILIKE 'early_settlement%'
       ) AS early_settled_on,
       CASE
         WHEN si.status = 'Cancelled'
         THEN COALESCE(si.reviewed_at, si.updated_at)::date::text
         ELSE NULL
       END AS cancelled_on
     FROM sales_invoices si
     JOIN customers c ON c.customer_id = si.customer_id
     WHERE LOWER(COALESCE(si.pay_type, '')) IN ('installment', 'monthly')
       AND si.status IN ('Confirmed', 'Pending Review', 'Cancelled')
       AND EXISTS (
         SELECT 1 FROM sales_invoice_installments inst
         WHERE inst.invoice_id = si.sales_invoices_id
           AND inst.due_date <= $2::date
       )
       ${branchSql}`,
    params,
  );

  // Also find installment invoices with NO schedule (for exclusion note) that look open
  const noSchedParams = [end];
  let noSchedBranch = '';
  if (branch != null && Number.isFinite(branch) && branch > 0) {
    noSchedParams.push(branch);
    noSchedBranch = `AND c.branch_id = $${noSchedParams.length}`;
  }
  const noSchedRes = await pool.query(
    `SELECT DISTINCT c.customer_id,
            TRIM(CONCAT(COALESCE(c.first_name, ''), ' ', COALESCE(c.last_name, ''))) AS customer_name
     FROM sales_invoices si
     JOIN customers c ON c.customer_id = si.customer_id
     WHERE LOWER(COALESCE(si.pay_type, '')) IN ('installment', 'monthly')
       AND si.status IN ('Confirmed', 'Pending Review')
       AND NOT EXISTS (
         SELECT 1 FROM sales_invoice_installments inst
         WHERE inst.invoice_id = si.sales_invoices_id
       )
       AND COALESCE(si.invoices_date, si.due_date) <= $1::date
       ${noSchedBranch}
     ORDER BY customer_name ASC`,
    noSchedParams,
  );
  const excludedNoScheduleAccountList = noSchedRes.rows.map((r) => ({
    customerId: Number(r.customer_id),
    customerName: String(r.customer_name || '').trim() || `Customer #${r.customer_id}`,
  }));
  const excludedNoScheduleAccounts = excludedNoScheduleAccountList.length;

  const invoiceIds = invoiceRes.rows
    .filter((r) => Number(r.schedule_count) > 0)
    .map((r) => Number(r.invoice_id));

  let installmentsByInvoice = new Map();
  if (invoiceIds.length) {
    const instRes = await pool.query(
      `SELECT invoice_id, installment_number, due_date::text AS due_date,
              scheduled_amount::float AS scheduled_amount
       FROM sales_invoice_installments
       WHERE invoice_id = ANY($1::int[])
         AND due_date <= $2::date
       ORDER BY due_date ASC, installment_number ASC`,
      [invoiceIds, end],
    );
    for (const row of instRes.rows) {
      const id = Number(row.invoice_id);
      if (!installmentsByInvoice.has(id)) installmentsByInvoice.set(id, []);
      installmentsByInvoice.get(id).push(row);
    }
  }

  // Covers that could affect dues (including overdue lookback).
  const coverLookback = addManilaDays(start, -400);
  const coverParams = [coverLookback, end];
  let coverBranchSql = '';
  if (branch != null && Number.isFinite(branch) && branch > 0) {
    coverParams.push(branch);
    coverBranchSql = `AND cbc.branch_id = $${coverParams.length}`;
  }
  const coverRes = await pool.query(
    `SELECT cbc.coverage_id, cbc.primary_collector_id, cbc.covering_collector_id,
            cbc.zone_id, cbc.start_date::text AS start_date, cbc.end_date::text AS end_date
     FROM collector_book_coverage cbc
     WHERE cbc.status = 'Active'
       AND cbc.start_date <= $2::date
       AND cbc.end_date >= $1::date
       ${coverBranchSql}`,
    coverParams,
  );
  const allCovers = coverRes.rows.map((r) => ({
    primaryCollectorId: Number(r.primary_collector_id),
    coveringCollectorId: Number(r.covering_collector_id),
    zoneId: r.zone_id,
    startDate: r.start_date,
    endDate: r.end_date,
  }));

  const allocated = [];
  for (const inv of invoiceRes.rows) {
    const invoiceId = Number(inv.invoice_id);
    if (!(Number(inv.schedule_count) > 0)) continue;

    const paidBefore = money(inv.paid_before_start);
    const addBack = money(inv.settlement_discount_on_or_after_start);
    const obligationAtStart = money(money(inv.final_obligation) + addBack);
    const remainderAtStart = money(Math.max(0, obligationAtStart - paidBefore));

    const earlySettledOn = iso(inv.early_settled_on);
    const cancelledOn = iso(inv.cancelled_on);

    const rawInst = (installmentsByInvoice.get(invoiceId) || []).map((inst) => {
      const due = iso(inst.due_date);
      const closedBeforeDue = Boolean(
        (cancelledOn && due && cancelledOn < due)
        || (earlySettledOn && due && earlySettledOn < due),
      );
      return {
        invoiceId,
        customerId: Number(inv.customer_id),
        accountManagerId: inv.account_manager_id != null ? Number(inv.account_manager_id) : null,
        territoryId: inv.territory_id != null ? Number(inv.territory_id) : null,
        installmentNumber: Number(inst.installment_number) || 0,
        dueDate: due,
        scheduledAmount: money(inst.scheduled_amount),
        closedBeforeDue,
        covers: allCovers,
      };
    });

    const rows = allocateExpectedInstallments(rawInst, remainderAtStart, { from: start, to: end });
    allocated.push(...rows);
  }

  const mapped = buildCollectorExpectedMap(allocated);
  mapped.excludedNoScheduleAccounts = excludedNoScheduleAccounts;

  const collectors = {};
  for (const [id, slot] of mapped.byCollector.entries()) {
    collectors[id] = {
      collectorId: id,
      expected: slot.expected,
      currentDue: slot.currentDue,
      overdueCarriedIn: slot.overdueCarriedIn,
    };
  }

  const branchExpected = money(
    Object.values(collectors).reduce((s, c) => s + money(c.expected), 0)
    + money(mapped.unassigned.expected),
  );
  const branchCurrentDue = money(
    Object.values(collectors).reduce((s, c) => s + money(c.currentDue), 0)
    + money(mapped.unassigned.currentDue),
  );
  const branchOverdueCarriedIn = money(
    Object.values(collectors).reduce((s, c) => s + money(c.overdueCarriedIn), 0)
    + money(mapped.unassigned.overdueCarriedIn),
  );

  return {
    collectors,
    unassigned: {
      currentDue: money(mapped.unassigned.currentDue),
      overdueCarriedIn: money(mapped.unassigned.overdueCarriedIn),
      expected: money(mapped.unassigned.expected),
    },
    branchExpected,
    branchCurrentDue,
    branchOverdueCarriedIn,
    excludedNoScheduleAccounts,
    excludedNoScheduleAccountList,
    footnote: mapped.footnote,
    asOfStart: start,
    dateFrom: start,
    dateTo: end,
    today: manilaToday(),
  };
}

/** Parity helper for tests. */
export function branchExpectedEqualsParts(branchExpected, collectorExpectedSum, unassignedExpected) {
  return money(branchExpected) === money(money(collectorExpectedSum) + money(unassignedExpected));
}
