/**
 * Operating Manager dashboard "Performance Score" (0–100). Same weights as before; the field-execution input is
 * now "Stops closed" (the KPI shown next to the score) instead of the old visit-completion routeCompliance.
 * A scope with no assigned stops contributes 0 for that component, as no recorded visits did before.
 */
export const OM_SCORE_WEIGHTS = {
  stopsClosed: 0.25,
  salesVisitCompletion: 0.15,
  inventoryHealth: 0.2,
  overdueControl: 0.2,
  stockControl: 0.2,
};

export function computeOmPerformanceScore({
  stopsClosedPct,
  salesVisitCompletion,
  inventoryHealth,
  overdueCount,
  stockAlerts,
}) {
  const w = OM_SCORE_WEIGHTS;
  const raw = ((Number(stopsClosedPct) || 0) * w.stopsClosed)
    + ((Number(salesVisitCompletion) || 0) * w.salesVisitCompletion)
    + ((Number(inventoryHealth) || 0) * w.inventoryHealth)
    + (Math.max(0, 100 - Math.min(100, (Number(overdueCount) || 0) * 5)) * w.overdueControl)
    + (Math.max(0, 100 - Math.min(100, (Number(stockAlerts) || 0) * 2)) * w.stockControl);
  return Math.max(0, Math.min(100, Math.round(raw)));
}
