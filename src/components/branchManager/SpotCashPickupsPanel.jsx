import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  assignSpotCashPickup,
  getBranchStaff,
  getSpotCashPickups,
} from '../../api/branchManagerService';
import { formatCurrency } from '../../utils/formatters.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { CollapsibleCard } from '../shared/CollapsibleCard';

function collectorOptionId(c) {
  return Number(c.id || c.user_id);
}

function collectorOptionLabel(c) {
  return c.name || c.full_name || `Collector ${c.id || c.user_id}`;
}

function collectorWorkloadLabel(c) {
  const stops = Number(c.todayStops || 0);
  const stopText = `${stops} stop${stops === 1 ? '' : 's'}`;
  if (c.unavailable) return `unavailable · ${stopText}`;
  return `available · ${stopText}`;
}

const hintStyle = { fontSize: '0.82rem', color: 'var(--text-secondary)' };

export function SpotCashPickupsPanel({ showToast, navigate, opsBase, dispatchDate, onChanged }) {
  const location = useLocation();
  const focusInvoiceId = useMemo(() => {
    try {
      return Number(new URLSearchParams(location.search).get('spotCashPickup')) || null;
    } catch {
      return null;
    }
  }, [location.search]);

  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState([]);
  const [collectors, setCollectors] = useState([]);
  const [assigningId, setAssigningId] = useState(null);
  const [selectedCollector, setSelectedCollector] = useState({});
  const [cardOpen, setCardOpen] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    const staffParams = dispatchDate ? { date: dispatchDate } : {};
    const [pickups, staff] = await Promise.all([
      getSpotCashPickups(),
      getBranchStaff(staffParams),
    ]);
    setLoading(false);
    if (!pickups.success) {
      showToast?.(pickups.message || 'Failed to load Spot Cash pickups.', 'error');
      setRows([]);
      return;
    }
    // Defense in depth: API must already gate on Confirmed; never surface Pending Review.
    const nextRows = (pickups.data || []).filter(
      (row) => String(row.invoice_status || row.status || '') === 'Confirmed'
        && String(row.spot_cash_settlement || '') === 'awaiting_pickup'
    );
    setRows(nextRows);

    const list = staff?.data?.collectors || staff?.data?.Collectors || [];
    const activeCollectors = Array.isArray(list)
      ? list.filter((c) => String(c.status || 'Active') === 'Active')
      : [];
    setCollectors(activeCollectors);
    const availableIds = new Set(
      activeCollectors.filter((c) => !c.unavailable).map((c) => String(collectorOptionId(c)))
    );

    // Preselect SAW-suggested collector for unassigned pickups (keep any manual choice).
    setSelectedCollector((prev) => {
      const next = { ...prev };
      for (const row of nextRows) {
        if (row.assigned_collector_id) continue;
        const invId = row.sales_invoices_id;
        if (next[invId] && availableIds.has(String(next[invId]))) continue;
        if (next[invId] && !availableIds.has(String(next[invId]))) {
          delete next[invId];
        }
        const suggestedId = row.suggested_collector?.collector_id;
        if (suggestedId != null && availableIds.has(String(suggestedId))) {
          next[invId] = String(suggestedId);
        }
      }
      return next;
    });
  }, [showToast, dispatchDate]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!focusInvoiceId || loading) return;
    const el = document.querySelector(`[data-spot-cash-invoice="${focusInvoiceId}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [focusInvoiceId, loading, rows]);

  const openCount = useMemo(
    () => rows.filter((r) => !r.assigned_collector_id).length,
    [rows]
  );

  async function handleAssign(invoiceId) {
    const collectorId = Number(selectedCollector[invoiceId]);
    if (!Number.isFinite(collectorId) || collectorId <= 0) {
      showToast?.('Select a collector first.', 'error');
      return;
    }
    setAssigningId(invoiceId);
    const result = await assignSpotCashPickup(invoiceId, { collector_id: collectorId });
    setAssigningId(null);
    if (!result.success) {
      showToast?.(result.message || 'Assignment failed.', 'error');
      return;
    }
    showToast?.(result.message || 'Pickup assigned.', 'success');
    await load();
    onChanged?.();
  }

  if (loading && !rows.length && !collectors.length) {
    return <LoadingState message="Loading Spot Cash pickups…" />;
  }

  // Default open when there is pending work (or a pickup was just acknowledged and deep-linked).
  const cardIsOpen = cardOpen ?? (openCount > 0 || Boolean(focusInvoiceId));
  const countText = rows.length === openCount
    ? `${openCount} awaiting assignment`
    : `${openCount} awaiting assignment · ${rows.length} total (${rows.length - openCount} assigned)`;

  return (
    <CollapsibleCard
      title="Spot Cash pickups (today)"
      subtitle={(
        <>
          Only BM-acknowledged Spot Cash invoices appear here (one assignment per invoice).
          Suggested collectors come from today&apos;s SAW Collection stops nearest the customer.
        </>
      )}
      summary={<span style={{ fontSize: '0.9rem' }}><strong>{countText}</strong></span>}
      open={cardIsOpen}
      onToggle={() => setCardOpen(!cardIsOpen)}
      actions={(
        <button className="button secondary" type="button" disabled={loading} onClick={load}>
          Refresh
        </button>
      )}
    >
      {!rows.length ? (
        <EmptyState
          title="No Spot Cash pickups waiting"
          description="Acknowledged Spot Cash invoices appear here after Approval Center. Pending Review sales are not assignable yet."
        />
      ) : (
        <div className="corvex-table-wrapper" style={{ marginTop: 4 }}>
          <table className="corvex-table">
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Customer</th>
                <th>Amount</th>
                <th>Agent</th>
                <th>Assignment</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const assigned = Boolean(row.assigned_collector_id);
                const focused = Number(row.sales_invoices_id) === Number(focusInvoiceId);
                const suggestion = row.suggested_collector || null;
                const suggestedId = suggestion?.collector_id != null
                  ? Number(suggestion.collector_id)
                  : null;
                const selectedId = Number(selectedCollector[row.sales_invoices_id]) || null;
                const usingSuggestion = !assigned
                  && suggestedId != null
                  && selectedId === suggestedId;
                const assigning = assigningId === row.sales_invoices_id;

                return (
                  <tr
                    key={row.sales_invoices_id}
                    data-spot-cash-invoice={row.sales_invoices_id}
                    style={focused ? { outline: '2px solid var(--brand, #0B1E30)', outlineOffset: -2 } : undefined}
                  >
                    <td>
                      <strong>{row.invoice_number}</strong>
                      <div style={hintStyle}>{row.invoices_date}</div>
                      {focused ? (
                        <div style={hintStyle}>Just acknowledged — assign a collector</div>
                      ) : null}
                    </td>
                    <td>
                      {row.customer_name}
                      <div style={hintStyle}>
                        {[row.customer_code, row.contact_phone].filter(Boolean).join(' · ') || '—'}
                      </div>
                    </td>
                    <td>{formatCurrency(row.final_obligation || row.amount_due)}</td>
                    <td>{row.sales_agent_name || '—'}</td>
                    <td>
                      {assigned ? (
                        <div className="flex flex-wrap gap-2 items-center" style={{ justifyContent: 'space-between' }}>
                          <span>
                            {row.assigned_collector_name || 'Collector'}
                            <div style={hintStyle}>{row.visit_status || 'Pending'}</div>
                          </span>
                          <button
                            className="button ghost"
                            type="button"
                            onClick={() => navigate?.(
                              `${opsBase}/field-operations/collectors/${row.assigned_collector_id}`
                            )}
                          >
                            Open route
                          </button>
                        </div>
                      ) : (
                        <div style={{ minWidth: 280 }}>
                          <div className="flex gap-2 items-center">
                            <select
                              className="filter-select"
                              style={{ flex: 1, minWidth: 0 }}
                              value={selectedCollector[row.sales_invoices_id] || ''}
                              onChange={(e) => setSelectedCollector((prev) => ({
                                ...prev,
                                [row.sales_invoices_id]: e.target.value,
                              }))}
                              aria-label={`Collector for ${row.invoice_number}`}
                            >
                              <option value="">Select collector</option>
                              {collectors.map((c) => {
                                const id = collectorOptionId(c);
                                const isSuggested = suggestedId != null && id === suggestedId && !c.unavailable;
                                return (
                                  <option key={id} value={id} disabled={Boolean(c.unavailable)}>
                                    {`${collectorOptionLabel(c)} (${collectorWorkloadLabel(c)}${isSuggested ? ' · suggested' : ''})`}
                                  </option>
                                );
                              })}
                            </select>
                            <button
                              className="button"
                              type="button"
                              disabled={assigning || !selectedId}
                              onClick={() => handleAssign(row.sales_invoices_id)}
                              style={{ whiteSpace: 'nowrap' }}
                            >
                              {assigning
                                ? 'Assigning…'
                                : usingSuggestion
                                  ? 'Assign suggested'
                                  : 'Assign'}
                            </button>
                          </div>
                          {suggestion && suggestedId != null && collectors.some((c) => collectorOptionId(c) === suggestedId && !c.unavailable) ? (
                            <div style={{ ...hintStyle, marginTop: 6, lineHeight: 1.35, maxWidth: 360 }}>
                              {usingSuggestion ? 'Suggested: ' : 'SAW suggestion: '}
                              <strong>{suggestion.collector_name}</strong>
                              {suggestion.nearest_stop_km != null
                                ? ` · ${suggestion.nearest_stop_km} km from today's stop`
                                : null}
                              {suggestion.reason ? (
                                <div style={{ marginTop: 2 }}>{suggestion.reason}</div>
                              ) : null}
                            </div>
                          ) : suggestion ? (
                            <div style={{ ...hintStyle, marginTop: 6 }}>
                              SAW suggestion unavailable today — pick another available collector.
                            </div>
                          ) : (
                            <div style={{ ...hintStyle, marginTop: 6 }}>
                              No SAW proximity hint — pick any available collector.
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </CollapsibleCard>
  );
}
