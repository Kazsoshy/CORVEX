/**
 * One way to show "Stops closed" everywhere (BM dashboard, OM dashboard, Branch Performance):
 * the percentage is the headline, "9 of 16 stops closed" is the subtitle.
 * Stops closed = (productive + worked-no-cash) / assigned collection stops, leave excluded.
 * @param {{ stopsClosed?: number, stopsAssigned?: number, stopsClosedPct?: number|null }|null|undefined} source
 * @returns {{ value: string, sub: string, pct: number|null }}
 */
export function stopsClosedDisplay(source) {
  const assigned = Number(source?.stopsAssigned) || 0;
  const closed = Number(source?.stopsClosed) || 0;
  if (assigned <= 0) return { value: '—', sub: 'No stops in this period', pct: null };
  const pct = source?.stopsClosedPct != null ? Number(source.stopsClosedPct) : Math.round((closed / assigned) * 100);
  return { value: `${pct}%`, sub: `${closed} of ${assigned} stops closed`, pct };
}

export const STOPS_CLOSED_TOOLTIP =
  'Stops closed = (productive + worked-no-cash stops) ÷ assigned collection stops in range, leave excluded. Past-due open stops reflect current open status.';
