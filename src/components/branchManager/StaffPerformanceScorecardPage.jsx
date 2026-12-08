import { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { getStaffPerformanceScorecard } from '../../api/branchManagerService.js';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import { buildCollectorDailyCashChartSentences } from '../../utils/staffPerformanceSummary.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { RowActionMenu } from '../shared/RowActionMenu';
import { DescriptiveCallout } from './ReportsShared.jsx';

function parseScorecardQuery() {
  try {
    const q = new URLSearchParams(window.location.search);
    const tab = String(q.get('tab') || '').toLowerCase() === 'sales' ? 'sales' : 'collectors';
    const from = String(q.get('from') || '').slice(0, 10);
    const to = String(q.get('to') || '').slice(0, 10);
    let preset = String(q.get('preset') || '').toLowerCase();
    const legacyPeriod = String(q.get('period') || '').toLowerCase();
    if (!preset && !from && !to) {
      preset = legacyPeriod === 'month' ? 'this_month' : 'this_week';
    }
    const branchId = String(q.get('branch_id') || '').trim();
    return { tab, from, to, branchId, preset: preset || (from && to ? 'custom' : 'this_week') };
  } catch {
    return { tab: 'collectors', from: '', to: '', branchId: '', preset: 'this_week' };
  }
}

export function StaffPerformanceScorecardPage({
  navigate,
  opsBase,
  showToast,
  scorecardRole,
  staffId,
  page,
}) {
  const role = (scorecardRole || page?.params?.scorecardRole || 'collector') === 'sales'
    ? 'sales'
    : 'collector';
  const id = staffId || page?.params?.staffId;
  const query = parseScorecardQuery();
  const returnTab = query.tab || (role === 'sales' ? 'sales' : 'collectors');

  const [payload, setPayload] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!id) {
        setError('Missing staff id.');
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      const params = { preset: query.preset };
      if (query.from) params.from = query.from;
      if (query.to) params.to = query.to;
      if (query.branchId) params.branch_id = query.branchId; // OM / Super Admin: the branch they came from
      const res = await getStaffPerformanceScorecard(role, id, params);
      if (cancelled) return;
      if (res.success && res.data) {
        setPayload(res.data);
      } else {
        setPayload(null);
        setError(res.message || 'Failed to load staff scorecard.');
        showToast?.(res.message || 'Failed to load staff scorecard.', 'error');
      }
      setLoading(false);
    }
    load();
    return () => { cancelled = true; };
  }, [role, id, query.preset, query.from, query.to, query.branchId, showToast]);

  const backToList = () => {
    const params = new URLSearchParams();
    params.set('tab', returnTab);
    params.set('preset', query.preset || 'this_week');
    if (query.from) params.set('from', query.from);
    if (query.to) params.set('to', query.to);
    navigate(`${opsBase}/staff-performance?${params.toString()}`);
  };

  const openCustomer = (customerId) => {
    if (!customerId) return;
    navigate(`${opsBase}/customers/${customerId}`);
  };

  const openReceipt = (paymentId) => {
    if (!paymentId) return;
    navigate(`${opsBase}/payment-history/${paymentId}`);
  };

  const openDispatch = () => {
    if (role === 'sales') navigate(`${opsBase}/field-operations/sales/${id}`);
    else navigate(`${opsBase}/field-operations/collectors/${id}`);
  };

  const chartRows = useMemo(() => (
    (payload?.cashSeries || []).map((p) => ({
      key: p.day,
      label: formatDisplayDate(p.day),
      amount: Number(p.amount) || 0,
    }))
  ), [payload]);

  const dailyCashCallout = useMemo(() => {
    const series = payload?.cashSeries || [];
    const total = series.reduce((s, row) => s + (Number(row.amount) || 0), 0);
    return buildCollectorDailyCashChartSentences({ cashSeries: series, total }).join(' ');
  }, [payload?.cashSeries]);

  if (loading && !payload) {
    return <LoadingState message="Loading scorecard…" />;
  }

  if (error && !payload) {
    return (
      <div className="page">
        <button className="button ghost" type="button" onClick={backToList} style={{ marginBottom: 12 }}>
          ← Back to Staff Performance
        </button>
        <EmptyState title="Could not load scorecard" description={error} actionLabel="Back" onAction={backToList} />
      </div>
    );
  }

  const rangeLabel = payload?.dateFrom && payload?.dateTo
    ? `${formatDisplayDate(payload.dateFrom)} – ${formatDisplayDate(payload.dateTo)}`
    : '—';
  const visits = payload?.visits || [];
  const payments = payload?.payments || [];
  const promises = payload?.promises || [];
  const leaveDays = payload?.availability?.leaveDays || [];
  const coverDays = payload?.availability?.coverDays || [];
  const isCollector = payload?.role === 'collector';

  return (
    <div className="page">
      <button className="button ghost" type="button" onClick={backToList} style={{ marginBottom: 8 }}>
        ← Back to Staff Performance
      </button>

      <section className="panel content-panel" style={{ marginBottom: 12 }}>
        <div className="flex flex-col md:flex-row justify-between gap-3 items-start">
          <div>
            <h3 style={{ margin: 0 }}>{payload?.staff?.name || 'Staff'}</h3>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              {payload?.periodLabel || payload?.rangeLabel || rangeLabel}
            </p>
            <p style={{ margin: '8px 0 0', fontSize: '0.95rem' }}>{payload?.verdict}</p>
          </div>
          <RowActionMenu
            label={`Actions for ${payload?.staff?.name || 'staff'}`}
            items={[
              { key: 'dispatch', label: 'Open dispatch', onSelect: openDispatch },
              { key: 'back', label: 'Back to list', onSelect: backToList },
            ]}
          />
        </div>
      </section>

      {isCollector ? (
        <section className="panel content-panel" style={{ marginBottom: 12 }}>
          <div className="list-section-header">
            <h3 style={{ margin: 0 }}>Collected per day</h3>
            <p className="list-section-subtitle">Completed payments by this collector</p>
          </div>
          {chartRows.length ? (
            <div style={{ width: '100%', height: 220 }}>
              <ResponsiveContainer>
                <BarChart data={chartRows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" />
                  <YAxis
                    tick={{ fontSize: 11 }}
                    tickFormatter={(v) => `₱${Number(v || 0).toLocaleString('en-PH', { maximumFractionDigits: 0 })}`}
                    width={72}
                  />
                  <Tooltip
                    formatter={(v) => [formatCurrency(v), 'Collected']}
                    labelFormatter={(label) => label}
                  />
                  <Bar dataKey="amount" name="Collected" fill="#0B2133" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="muted" style={{ margin: 0 }}>No collections in this period.</p>
          )}
          <DescriptiveCallout
            text={dailyCashCallout}
            empty={!chartRows.some((r) => (Number(r.amount) || 0) > 0)}
          />
        </section>
      ) : null}

      <section className="panel content-panel relative overflow-hidden" style={{ marginBottom: 12 }}>
        <div className="list-section-header">
          <h3 style={{ margin: 0 }}>Visits</h3>
        </div>
        {!visits.length ? (
          <EmptyState title="No visits" description="No assigned visits in this period." />
        ) : (
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Date</th>
                  <th>Result</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visits.map((v) => (
                  <tr key={v.visitId}>
                    <td><strong>{v.customerName}</strong></td>
                    <td>{formatDisplayDate(v.scheduledDate)}</td>
                    <td>{v.result}</td>
                    <td className="table-actions">
                      <RowActionMenu
                        label={`Actions for ${v.customerName}`}
                        items={[
                          v.customerId
                            ? {
                              key: 'customer',
                              label: 'Open customer',
                              onSelect: () => openCustomer(v.customerId),
                            }
                            : null,
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {isCollector ? (
        <section className="panel content-panel relative overflow-hidden" style={{ marginBottom: 12 }}>
          <div className="list-section-header">
            <h3 style={{ margin: 0 }}>Payments</h3>
          </div>
          {!payments.length ? (
            <EmptyState title="No payments" description="No completed payments in this period." />
          ) : (
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th>Receipt</th>
                    <th>Amount</th>
                    <th>Method</th>
                    <th>Date</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.map((pay) => (
                    <tr key={pay.paymentId}>
                      <td><strong>{pay.customerName}</strong></td>
                      <td>{pay.receiptNumber}</td>
                      <td style={{ fontWeight: 600 }}>{formatCurrency(pay.amount)}</td>
                      <td>{pay.method}</td>
                      <td>{formatDisplayDate(pay.paymentDate)}</td>
                      <td className="table-actions">
                        <RowActionMenu
                          label={`Actions for receipt ${pay.receiptNumber}`}
                          items={[
                            pay.customerId
                              ? {
                                key: 'customer',
                                label: 'Open customer',
                                onSelect: () => openCustomer(pay.customerId),
                              }
                              : null,
                            pay.paymentId
                              ? {
                                key: 'receipt',
                                label: 'Open receipt',
                                onSelect: () => openReceipt(pay.paymentId),
                              }
                              : null,
                          ]}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {isCollector ? (
        <section className="panel content-panel relative overflow-hidden" style={{ marginBottom: 12 }}>
          <div className="list-section-header">
            <h3 style={{ margin: 0 }}>Promises</h3>
          </div>
          {!promises.length ? (
            <EmptyState title="No promises" description="No promise-to-pay follow-ups due in this period." />
          ) : (
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th>Promise date</th>
                    <th>Result</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {promises.map((pr) => (
                    <tr key={pr.reportId}>
                      <td><strong>{pr.customerName}</strong></td>
                      <td>{formatDisplayDate(pr.promiseDate)}</td>
                      <td>{pr.result}</td>
                      <td className="table-actions">
                        <RowActionMenu
                          label={`Actions for ${pr.customerName}`}
                          items={[
                            pr.customerId
                              ? {
                                key: 'customer',
                                label: 'Open customer',
                                onSelect: () => openCustomer(pr.customerId),
                              }
                              : null,
                          ]}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {isCollector ? (
        <section className="panel content-panel relative overflow-hidden">
          <div className="list-section-header">
            <h3 style={{ margin: 0 }}>Leave and cover</h3>
            <p className="list-section-subtitle">
              Approved leave days excluded from missed visits, and days when another collector covered this book.
            </p>
          </div>
          {!leaveDays.length && !coverDays.length ? (
            <EmptyState title="No leave or cover days" description="Nothing to exclude in this period." />
          ) : (
            <div style={{ display: 'grid', gap: 16 }}>
              <div>
                <h4 style={{ margin: '0 0 8px' }}>
                  Approved leave (
                  {leaveDays.length}
                  )
                </h4>
                {!leaveDays.length ? (
                  <p className="muted" style={{ margin: 0 }}>None</p>
                ) : (
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {leaveDays.map((d) => (
                      <li key={`leave-${d.day}`}>
                        {formatDisplayDate(d.day)}
                        {d.reason ? ` — ${d.reason}` : ''}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <h4 style={{ margin: '0 0 8px' }}>
                  Cover handoffs (
                  {coverDays.length}
                  )
                </h4>
                {!coverDays.length ? (
                  <p className="muted" style={{ margin: 0 }}>None</p>
                ) : (
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {coverDays.map((d) => (
                      <li key={`cover-${d.day}-${d.coveringCollectorName}`}>
                        {formatDisplayDate(d.day)}
                        {' '}
                        — covered by
                        {' '}
                        {d.coveringCollectorName}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
