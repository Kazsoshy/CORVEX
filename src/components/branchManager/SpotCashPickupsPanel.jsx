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

function collectorOptionId(c) {
  return Number(c.id || c.user_id);
}

function collectorOptionLabel(c) {
  return c.name || c.full_name || `Collector ${c.id || c.user_id}`;
}

export function SpotCashPickupsPanel({ showToast, navigate, opsBase }) {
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

  const load = useCallback(async () => {
    setLoading(true);
    const [pickups, staff] = await Promise.all([
      getSpotCashPickups(),
      getBranchStaff(),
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

    // Preselect SAW-suggested collector for unassigned pickups (keep any manual choice).
    setSelectedCollector((prev) => {
      const next = { ...prev };
      for (const row of nextRows) {
        if (row.assigned_collector_id) continue;
        const invId = row.sales_invoices_id;
        if (next[invId]) continue;
        const suggestedId = row.suggested_collector?.collector_id;
        if (suggestedId != null && Number.isFinite(Number(suggestedId))) {
          next[invId] = String(suggestedId);
        }
      }
      return next;
    });
  }, [showToast]);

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
  }

  if (loading) return <LoadingState message="Loading Spot Cash pickups…" />;

  return (
    <section className="panel content-panel" style={{ marginBottom: 16 }}>
      <div className="list-section-header" style={{ alignItems: 'flex-start' }}>
        <div>
          <h3 style={{ margin: 0 }}>Spot Cash pickups (today)</h3>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            Only BM-acknowledged Cash Spot Cash invoices appear here (one assignment per invoice).
            Suggested collectors come from today&apos;s SAW Collection stops nearest the customer.
          </p>
        </div>
        <button className="button secondary" type="button" onClick={load}>
          Refresh
        </button>
      </div>

      <p className="muted" style={{ marginTop: 8 }}>
        Open unassigned: <strong>{openCount}</strong> · Total awaiting: <strong>{rows.length}</strong>
      </p>

      {!rows.length ? (
        <EmptyState
          title="No Spot Cash Cash pickups waiting"
          description="Acknowledged Spot Cash (Cash) invoices appear here after Approval Center. Pending Review sales are not assignable yet."
        />
      ) : (
        <div className="corvex-table-wrapper" style={{ marginTop: 12 }}>
          <table className="corvex-table">
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Customer</th>
                <th>Amount</th>
                <th>Agent</th>
                <th>Assignment</th>
                <th aria-label="Actions" />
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

                return (
                  <tr
                    key={row.sales_invoices_id}
                    data-spot-cash-invoice={row.sales_invoices_id}
                    style={focused ? { outline: '2px solid var(--brand, #0B1E30)', outlineOffset: -2 } : undefined}
                  >
                    <td>
                      <strong>{row.invoice_number}</strong>
                      <div className="muted" style={{ fontSize: '0.78rem' }}>{row.invoices_date}</div>
                      {focused ? (
                        <div className="muted" style={{ fontSize: '0.75rem' }}>Just acknowledged — assign a collector</div>
                      ) : null}
                    </td>
                    <td>
                      {row.customer_name}
                      <div className="muted" style={{ fontSize: '0.78rem' }}>
                        {[row.customer_code, row.contact_phone].filter(Boolean).join(' · ') || '—'}
                      </div>
                    </td>
                    <td>{formatCurrency(row.final_obligation || row.amount_due)}</td>
                    <td>{row.sales_agent_name || '—'}</td>
                    <td>
                      {assigned ? (
                        <span>
                          {row.assigned_collector_name || 'Collector'}
                          <div className="muted" style={{ fontSize: '0.78rem' }}>{row.visit_status || 'Pending'}</div>
                        </span>
                      ) : (
                        <div style={{ minWidth: 220 }}>
                          <select
                            className="filter-select"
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
                              const isSuggested = suggestedId != null && id === suggestedId;
                              return (
                                <option key={id} value={id}>
                                  {isSuggested
                                    ? `${collectorOptionLabel(c)} (suggested)`
                                    : collectorOptionLabel(c)}
                                </option>
                              );
                            })}
                          </select>
                          {suggestion ? (
                            <div
                              className="muted"
                              style={{ fontSize: '0.75rem', marginTop: 6, lineHeight: 1.35, maxWidth: 280 }}
                            >
                              {usingSuggestion ? 'Suggested: ' : 'SAW suggestion: '}
                              <strong>{suggestion.collector_name}</strong>
                              {suggestion.nearest_stop_km != null
                                ? ` · ${suggestion.nearest_stop_km} km from today's stop`
                                : null}
                              {suggestion.reason ? (
                                <div style={{ marginTop: 2 }}>{suggestion.reason}</div>
                              ) : null}
                            </div>
                          ) : (
                            <div className="muted" style={{ fontSize: '0.75rem', marginTop: 6 }}>
                              No SAW proximity hint — pick any active collector.
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {assigned ? (
                        <button
                          className="button ghost"
                          type="button"
                          onClick={() => navigate?.(
                            `${opsBase}/field-operations/collectors/${row.assigned_collector_id}`
                          )}
                        >
                          Open route
                        </button>
                      ) : (
                        <button
                          className="button"
                          type="button"
                          disabled={assigningId === row.sales_invoices_id}
                          onClick={() => handleAssign(row.sales_invoices_id)}
                        >
                          {assigningId === row.sales_invoices_id
                            ? 'Assigning…'
                            : usingSuggestion
                              ? 'Assign suggested'
                              : 'Assign today'}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
