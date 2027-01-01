/**
 * Shared customer payment-standing helpers.
 * Standing must match Sales / Collector / BM / Reports / KPI surfaces:
 *   Current | Overdue | Has Balance
 *
 * Authoritative overdue definition (OVERDUE_CUSTOMER / hasOverdueInvoice):
 *   At least one Confirmed/Pending Review invoice with unpaid balance
 *   (cash paid < COALESCE(final_obligation, total_amount) so early-settlement
 *   write-downs clear overdue) and due_date before the as-of Manila calendar date.
 *
 * last_collection_date must NOT independently determine overdue status.
 */

/** SQL EXISTS fragment; alias the customers table as `c`. */
export const OVERDUE_CUSTOMER_SQL = `EXISTS (
  SELECT 1
  FROM sales_invoices si
  LEFT JOIN (
    SELECT sales_id, SUM(payment_amount) AS paid
    FROM credit_history
    WHERE sales_id IS NOT NULL
    GROUP BY sales_id
  ) paid ON paid.sales_id = si.sales_invoices_id
  WHERE si.customer_id = c.customer_id
    AND si.status IN ('Confirmed', 'Pending Review')
    AND si.due_date IS NOT NULL
    AND si.due_date < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
    AND COALESCE(paid.paid, 0) < COALESCE(si.final_obligation, si.total_amount)
)`;

/** Boolean SELECT expression usable in SELECT lists (customers alias `c`). */
export const HAS_OVERDUE_INVOICE_SELECT = `(${OVERDUE_CUSTOMER_SQL}) AS has_overdue_invoice`;

/**
 * Point-in-time overdue: unpaid past-due invoice as of a Manila calendar date parameter.
 * @param {number} asOfParamIndex - 1-based SQL parameter index for the as-of date.
 */
export function overdueCustomerAsOfSql(asOfParamIndex) {
  const p = `$${asOfParamIndex}`;
  return `EXISTS (
  SELECT 1
  FROM sales_invoices si
  LEFT JOIN (
    SELECT sales_id, SUM(payment_amount) AS paid
    FROM credit_history
    WHERE sales_id IS NOT NULL
      AND transaction_date <= ${p}::date
    GROUP BY sales_id
  ) paid ON paid.sales_id = si.sales_invoices_id
  WHERE si.customer_id = c.customer_id
    AND si.status IN ('Confirmed', 'Pending Review')
    AND si.due_date IS NOT NULL
    AND si.due_date < ${p}::date
    AND COALESCE(si.invoices_date, si.due_date) <= ${p}::date
    AND COALESCE(paid.paid, 0) < COALESCE(si.final_obligation, si.total_amount)
)`;
}

/**
 * @param {{ outstandingBalance?: number, hasOverdueInvoice?: boolean }} input
 * @returns {'Current'|'Overdue'|'Has Balance'}
 */
export function paymentStandingFromFlags({ outstandingBalance = 0, hasOverdueInvoice = false } = {}) {
  const balance = Number(outstandingBalance) || 0;
  if (balance <= 0) return 'Current';
  if (hasOverdueInvoice) return 'Overdue';
  return 'Has Balance';
}

/** Shared overdue bands used by reports, credit analysis, and field lists. */
export const WATCH_OVERDUE_DAYS = 31;
export const LONG_OVERDUE_DAYS = 61;
export const SEVERE_OVERDUE_DAYS = 90;

/**
 * @returns {'current'|'early'|'watch'|'long'|'severe'}
 */
export function classifyOverdueDays(days) {
  const d = Number(days) || 0;
  if (d <= 0) return 'current';
  if (d >= SEVERE_OVERDUE_DAYS) return 'severe';
  if (d >= LONG_OVERDUE_DAYS) return 'long';
  if (d >= WATCH_OVERDUE_DAYS) return 'watch';
  return 'early';
}

export function isDelinquentDays(days) {
  return (Number(days) || 0) >= LONG_OVERDUE_DAYS;
}

export function overdueBandLabel(days) {
  return {
    current: 'Current',
    early: 'Overdue',
    watch: 'Needs attention',
    long: 'Long overdue',
    severe: 'Severe overdue',
  }[classifyOverdueDays(days)];
}

/** One row per customer with unpaid past-due invoices, matching OVERDUE_CUSTOMER_SQL. */
export const OPEN_OVERDUE_CTE = `invoice_payments AS (
  SELECT ch.sales_id, COALESCE(SUM(ch.payment_amount), 0) AS paid
  FROM credit_history ch
  WHERE ch.sales_id IS NOT NULL
  GROUP BY ch.sales_id
),
open_overdue AS (
  SELECT
    si.customer_id,
    MIN(si.due_date)::date AS earliest_due,
    COUNT(*)::int AS overdue_invoices,
    COALESCE(SUM(
      GREATEST(0, COALESCE(si.final_obligation, si.total_amount) - COALESCE(ip.paid, 0))
    ), 0)::float AS overdue_amount,
    GREATEST(0, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date - MIN(si.due_date)::date)::int AS days_overdue
  FROM sales_invoices si
  LEFT JOIN invoice_payments ip ON ip.sales_id = si.sales_invoices_id
  WHERE si.status IN ('Confirmed', 'Pending Review')
    AND si.due_date IS NOT NULL
    AND si.due_date < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
    AND COALESCE(ip.paid, 0) < COALESCE(si.final_obligation, si.total_amount)
  GROUP BY si.customer_id
)`;

/** Collector's permanent book plus customers on today's published collection route. */
export function collectorCustomerScopeSql(alias, param) {
  return `(
    ${alias}.account_manager_id = ${param}
    OR EXISTS (
      SELECT 1
      FROM field_visits scope_fv
      WHERE scope_fv.customer_id = ${alias}.customer_id
        AND scope_fv.user_id = ${param}
        AND scope_fv.visit_type = 'Collection'
        AND scope_fv.scheduled_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
    )
  )`;
}
