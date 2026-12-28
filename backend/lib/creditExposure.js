import { classifyOverdueDays, isDelinquentDays, LONG_OVERDUE_DAYS, SEVERE_OVERDUE_DAYS } from './customerStanding.js';

function money(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/** Current credit exposure for the organization, or one branch when branchId is set. */
export async function readCreditExposure(pool, branchId) {
  const branch = Number(branchId);
  const scoped = Number.isInteger(branch) && branch > 0;
  const result = await pool.query(
    `SELECT
       COALESCE(SUM(cci.credit_limit), 0)::float AS total_limit,
       COALESCE(SUM(ca.outstanding_balance), 0)::float AS credit_used
     FROM customers c
     LEFT JOIN customer_credit_info cci ON cci.customer_id = c.customer_id
     LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
     ${scoped ? 'WHERE c.branch_id = $1' : ''}`,
    scoped ? [branch] : []
  );
  const totalCreditLimit = money(result.rows[0]?.total_limit);
  const creditUsed = money(result.rows[0]?.credit_used);
  return {
    totalCreditLimit,
    creditUsed,
    creditRemaining: money(totalCreditLimit - creditUsed),
  };
}

/**
 * A customer is flagged delinquent from 61 days past due. Same "long overdue" band the delinquency
 * report already uses (statusIndicator 'long' = 61+, 'severe' = 90+); no new threshold.
 */
export const DELINQUENT_FLAG_DAYS = LONG_OVERDUE_DAYS;
export const SEVERE_FLAG_DAYS = SEVERE_OVERDUE_DAYS;

function pct(num, den) {
  return den > 0 ? Math.round((num / den) * 1000) / 10 : null;
}

/** Credit limit and balance per customer, from the same tables readCreditExposure sums. */
export async function readCustomerCreditStanding(pool, customerIds) {
  const ids = [...new Set((customerIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  const byCustomer = new Map();
  if (!ids.length) return byCustomer;
  const result = await pool.query(
    `SELECT c.customer_id,
            COALESCE(MAX(cci.credit_limit), 0)::float AS credit_limit,
            COALESCE(MAX(ca.outstanding_balance), 0)::float AS credit_used
     FROM customers c
     LEFT JOIN customer_credit_info cci ON cci.customer_id = c.customer_id
     LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
     WHERE c.customer_id = ANY($1::int[])
     GROUP BY c.customer_id`,
    [ids]
  );
  for (const row of result.rows) {
    const creditLimit = money(row.credit_limit);
    const creditUsed = money(row.credit_used);
    byCustomer.set(Number(row.customer_id), {
      creditLimit,
      creditUsed,
      utilizationPct: pct(creditUsed, creditLimit),
      overLimit: creditLimit > 0 && creditUsed > creditLimit,
    });
  }
  return byCustomer;
}

/**
 * Pure: flags delinquent customers out of the overdue accounts the delinquency report already built.
 * `standing` maps customerId (number) to { creditLimit, creditUsed, utilizationPct, overLimit }.
 */
export function buildDelinquentCreditFlags(accounts, standing = new Map(), { limit = 10 } = {}) {
  const list = accounts || [];
  const overdueAmount = money(list.reduce((s, a) => s + (Number(a.outstanding) || 0), 0));
  const flagged = list
    .filter((a) => isDelinquentDays(a.daysOverdue))
    .sort((a, b) => (Number(b.daysOverdue) - Number(a.daysOverdue))
      || (Number(b.outstanding) - Number(a.outstanding)));
  const flaggedAmount = money(flagged.reduce((s, a) => s + (Number(a.outstanding) || 0), 0));
  const severeAccounts = flagged.filter((a) => classifyOverdueDays(a.daysOverdue) === 'severe').length;
  return {
    thresholdDays: DELINQUENT_FLAG_DAYS,
    severeDays: SEVERE_FLAG_DAYS,
    delinquentAccounts: flagged.length,
    severeAccounts,
    flaggedAmount,
    shareOfOverduePct: pct(flaggedAmount, overdueAmount),
    customers: flagged.slice(0, limit).map((a) => {
      const credit = standing.get(Number(a.customerId)) || null;
      return {
        customerId: a.customerId,
        customerName: a.customerName,
        customerCode: a.customerCode ?? null,
        daysOverdue: a.daysOverdue,
        outstanding: a.outstanding,
        flag: classifyOverdueDays(a.daysOverdue) === 'severe' ? 'severe' : 'delinquent',
        overdueReason: a.overdueReason ?? null,
        collectorName: a.collectorName ?? null,
        creditLimit: credit?.creditLimit ?? 0,
        creditUsed: credit?.creditUsed ?? 0,
        utilizationPct: credit?.utilizationPct ?? null,
        overLimit: credit?.overLimit ?? false,
      };
    }),
  };
}

/** Branch (or organization) credit exposure plus the delinquent-customer flags for the delinquency report. */
export async function buildCreditAnalysis(pool, { accounts, branchId = null, limit = 10 }) {
  const exposure = await readCreditExposure(pool, branchId);
  const flagged = (accounts || [])
    .filter((a) => isDelinquentDays(a.daysOverdue))
    .map((a) => a.customerId);
  const standing = await readCustomerCreditStanding(pool, flagged);
  return {
    exposure: {
      ...exposure,
      utilizationPct: pct(exposure.creditUsed, exposure.totalCreditLimit),
    },
    delinquent: buildDelinquentCreditFlags(accounts, standing, { limit }),
  };
}
