/**
 * Shared KPI ⓘ copy for OM + BM dashboards (keep wording aligned).
 */

export const DASHBOARD_KPI_TIPS = {
  collections:
    'Confirmed cash payments collected in the selected date range. Compared with the prior equivalent period. Branch goal progress can exceed 100%.',
  sales:
    'Total confirmed invoice revenue in the selected date range, compared with the prior equivalent period.',
  overdue:
    'Overdue balance, overdue account count, PAR % (Overdue ÷ Total Outstanding), and Total Outstanding are live point-in-time balances as of today.',
  stopsClosed:
    'Stops closed = (productive + worked-no-cash stops) ÷ assigned collection stops in range, leave excluded. Past-due open stops reflect current open status.',
  branchHealth:
    'Composite score 0–100. Equal weights: Collections momentum 25%, Stops closed 25%, Overdue control (100−PAR) 25%, Stock health 25%. Healthy ≥ 80, Watch 50–79, Needs Attention < 50.',
  orgPerformance:
    'Composite score 0–100. Weights: Stops closed 25%, Sales visit completion 15%, Inventory health 20%, Overdue control 20%, Stock control 20%. Healthy ≥ 80, Watch 50–79, Needs Attention < 50.',
};

export function formatCompactGoalMoney(value) {
  const n = Number(value) || 0;
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `₱${(n / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `₱${(n / 1_000).toFixed(1)}k`;
  return `₱${n.toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

export function goalProgressPct(actual, goal) {
  const g = Number(goal) || 0;
  if (g <= 0) return null;
  return Math.round(((Number(actual) || 0) / g) * 1000) / 10;
}
