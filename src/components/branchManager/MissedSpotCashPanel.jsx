import { useCallback, useEffect, useState } from 'react';
import {
  getBranchStaff,
  getMissedSpotCashPickups,
  getMissedSpotCashReport,
  reassignMissedSpotCash,
  scheduleNextDayMissedSpotCash,
  voidMissedSpotCash,
} from '../../api/branchManagerService';
import { formatCurrency } from '../../utils/formatters.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { CollapsibleCard } from '../shared/CollapsibleCard';

const LATE_REASONS = [
  { id: 'not_assigned', label: 'Not assigned' },
  { id: 'collector_unavailable', label: 'Collector unavailable' },
  { id: 'route_overload', label: 'Route overload' },
  { id: 'other', label: 'Other' },
];

function collectorOptionId(c) {
  return Number(c.id || c.user_id);
}

function collectorOptionLabel(c) {
  return c.name || c.full_name || `Collector ${c.id || c.user_id}`;
}

export function MissedSpotCashPanel({ showToast, dispatchDate, onChanged }) {
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState([]);
  const [report, setReport] = useState({ by_cause: [], by_collector: [] });
  const [collectors, setCollectors] = useState([]);
  const [busyId, setBusyId] = useState(null);
  const [draft, setDraft] = useState({});

  const load = useCallback(async () => {
    setLoading(true);
    const staffParams = dispatchDate ? { date: dispatchDate } : {};
    const [missed, staff, reportRes] = await Promise.all([
      getMissedSpotCashPickups(),
      getBranchStaff(staffParams),
      getMissedSpotCashReport(),
    ]);
    setLoading(false);
    if (!missed.success) {
      showToast?.(missed.message || 'Failed to load missed Spot Cash pickups.', 'error');
      setRows([]);
    } else {
      setRows(missed.data || []);
    }
    if (reportRes.success) {
      setReport(reportRes.data || { by_cause: [], by_collector: [] });
    }
    const list = staff?.data?.collectors || staff?.data?.Collectors || [];
    setCollectors(
      Array.isArray(list) ? list.filter((c) => String(c.status || 'Active') === 'Active') : []
    );
  }, [dispatchDate, showToast]);

  useEffect(() => {
    load();
  }, [load]);

  function updateDraft(invoiceId, patch) {
    setDraft((prev) => ({
      ...prev,
      [invoiceId]: { ...(prev[invoiceId] || {}), ...patch },
    }));
  }

  async function runAction(invoiceId, kind) {
    const form = draft[invoiceId] || {};
    const collectorId = Number(form.collector_id || form.collectorId);
    const note = String(form.note || '').trim();
    const lateReason = String(form.late_reason || '').trim();
    if (!note || !lateReason) {
      showToast?.('Note and late reason are required.', 'error');
      return;
    }
    if (kind !== 'void' && !Number.isFinite(collectorId)) {
      showToast?.('Choose a collector.', 'error');
      return;
    }
    setBusyId(invoiceId);
    const body = { note, late_reason: lateReason, collector_id: collectorId };
    let result;
    if (kind === 'reassign') result = await reassignMissedSpotCash(invoiceId, body);
    else if (kind === 'next') result = await scheduleNextDayMissedSpotCash(invoiceId, body);
    else result = await voidMissedSpotCash(invoiceId, { note, late_reason: lateReason });
    setBusyId(null);
    if (!result.success) {
      showToast?.(result.message || 'Action failed.', 'error');
      return;
    }
    showToast?.(result.message || 'Updated.', 'success');
    await load();
    onChanged?.();
  }

  if (loading) return <LoadingState message="Loading missed Spot Cash pickups…" />;

  return (
    <CollapsibleCard
      title={`Missed Spot Cash pickups (${rows.length})`}
      defaultOpen={rows.length > 0}
      description="Ops-side misses stay open — never auto-cancelled. Reassign, schedule next day (full Spot Cash amount), or void with a note."
    >
      {(report.by_cause?.length || report.by_collector?.length) ? (
        <div className="muted" style={{ marginBottom: 12, fontSize: '0.85rem' }}>
          <strong>By cause:</strong>{' '}
          {(report.by_cause || []).map((r) => `${r.cause}: ${r.count}`).join(' · ') || '—'}
          <br />
          <strong>By collector (assigned, not closed):</strong>{' '}
          {(report.by_collector || []).map((r) => `${r.collector_name}: ${r.count}`).join(' · ') || '—'}
        </div>
      ) : null}

      {!rows.length ? (
        <EmptyState title="No missed Spot Cash pickups" description="Flagged unclosed awaiting pickups appear here after Manila end of day." />
      ) : (
        <div className="corvex-table-wrapper">
          <table className="corvex-table">
            <thead>
              <tr>
                <th>Customer</th>
                <th>Amount</th>
                <th>Sale date</th>
                <th>Days missed</th>
                <th>Flag</th>
                <th>Assigned</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const id = row.sales_invoices_id;
                const form = draft[id] || {};
                const busy = busyId === id;
                return (
                  <tr key={id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{row.customer_name}</div>
                      <div className="muted" style={{ fontSize: '0.78rem' }}>{row.invoice_number}</div>
                    </td>
                    <td>{formatCurrency(row.amount_due)}</td>
                    <td>{String(row.invoices_date || '').slice(0, 10)}</td>
                    <td>{row.days_missed ?? '—'}</td>
                    <td>
                      <span className="status-text status-text-warning">
                        {String(row.spot_cash_missed_kind || '').replace(/_/g, ' ')}
                      </span>
                      {row.spot_cash_escalated_at ? (
                        <div className="muted" style={{ fontSize: '0.75rem' }}>Escalated to OM</div>
                      ) : null}
                    </td>
                    <td>{row.assigned_collector_name || '—'}</td>
                    <td style={{ minWidth: 260 }}>
                      <div className="flex flex-col gap-2">
                        <select
                          className="filter-select"
                          value={form.collector_id || ''}
                          onChange={(e) => updateDraft(id, { collector_id: e.target.value })}
                          disabled={busy}
                        >
                          <option value="">Collector…</option>
                          {collectors.map((c) => (
                            <option key={collectorOptionId(c)} value={collectorOptionId(c)}>
                              {collectorOptionLabel(c)}
                            </option>
                          ))}
                        </select>
                        <select
                          className="filter-select"
                          value={form.late_reason || ''}
                          onChange={(e) => updateDraft(id, { late_reason: e.target.value })}
                          disabled={busy}
                        >
                          <option value="">Late reason…</option>
                          {LATE_REASONS.map((r) => (
                            <option key={r.id} value={r.id}>{r.label}</option>
                          ))}
                        </select>
                        <textarea
                          className="filter-input"
                          rows={2}
                          placeholder="Required note"
                          value={form.note || ''}
                          onChange={(e) => updateDraft(id, { note: e.target.value })}
                          disabled={busy}
                        />
                        <div className="flex flex-wrap gap-2">
                          <button type="button" className="button secondary" disabled={busy} onClick={() => runAction(id, 'reassign')}>
                            Reassign
                          </button>
                          <button type="button" className="button secondary" disabled={busy} onClick={() => runAction(id, 'next')}>
                            Next day
                          </button>
                          <button type="button" className="button ghost" disabled={busy} onClick={() => runAction(id, 'void')}>
                            Void
                          </button>
                        </div>
                      </div>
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
