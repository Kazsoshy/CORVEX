import { useEffect, useState } from 'react';
import { fetchCustomerCreditProfile } from '../../../api/approvalsService.js';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime } from '../../../utils/formatters.js';
import { overdueBandLabel } from '../../../utils/customerStanding.js';
import { LoadingState } from '../LoadingState';
import { StatusBadge } from '../../StatusBadge';

const MONITORING_ACTIONS = {
  opened: 'Monitoring opened',
  reason_recorded: 'Reason recorded',
  closed: 'Monitoring closed',
};

export function useCustomerCreditProfile(customerId) {
  const [state, setState] = useState({ id: null, data: null, error: '' });
  useEffect(() => {
    if (!customerId) return undefined;
    let active = true;
    fetchCustomerCreditProfile(customerId).then((res) => {
      if (!active) return;
      setState({
        id: customerId,
        data: res.success ? res.data : null,
        error: res.success ? '' : res.message,
      });
    });
    return () => { active = false; };
  }, [customerId]);
  const ready = state.id === customerId;
  return { profile: ready ? state.data : null, error: ready ? state.error : '', loading: Boolean(customerId) && !ready };
}

export function creditProfileRows(financial = {}) {
  const days = Number(financial.days_overdue) || 0;
  const limit = Number(financial.credit_limit) || 0;
  return [
    { label: 'Outstanding balance', value: formatCurrency(financial.outstanding_balance) },
    { label: 'Days overdue', value: days > 0 ? `${days} days` : 'None' },
    { label: 'Delinquency status', value: <StatusBadge status={financial.delinquency_status || overdueBandLabel(days)} /> },
    { label: 'Overdue amount', value: formatCurrency(financial.overdue_amount) },
    { label: 'Credit exposure', value: formatCurrency(financial.credit_exposure ?? financial.outstanding_balance) },
    {
      label: 'Credit limit used',
      value: limit > 0 ? `${financial.utilization_pct}% of ${formatCurrency(limit)}` : 'No credit limit on file',
    },
  ];
}

export function CreditProfileSummary({ profile, error = '', loading = false, showPayments = true, showFollowUps = false }) {
  if (loading) return <LoadingState message="Loading credit profile…" />;
  if (error) return <p className="muted">{error}</p>;
  if (!profile) return null;
  const payments = profile.financial?.payment_history || [];
  const monitoring = profile.monitoring;
  const eventAt = (event) => event.meta?.recorded_at || event.at;
  const history = Array.isArray(monitoring?.monitoring_history)
    ? [...monitoring.monitoring_history].sort((a, b) => new Date(eventAt(b)) - new Date(eventAt(a)))
    : [];
  const followUps = profile.follow_ups || [];

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <dl className="account-detail-grid two-up" style={{ margin: 0 }}>
        {creditProfileRows(profile.financial).map((row) => (
          <div key={row.label}>
            <dt className="muted">{row.label}</dt>
            <dd style={{ margin: 0 }}>{row.value}</dd>
          </div>
        ))}
        {monitoring ? (
          <div style={{ gridColumn: '1 / -1' }}>
            <dt className="muted">Overdue monitoring</dt>
            <dd style={{ margin: 0 }}>
              {monitoring.monitoring_status === 'open'
                ? `Open since ${formatDisplayDate(monitoring.monitoring_started_at)}`
                : `Closed ${formatDisplayDate(monitoring.monitoring_closed_at)}`}
              {' · '}
              {monitoring.overdue_reason || 'No recorded reason'}
              {monitoring.reason_recorded_by_name ? (
                <div className="muted" style={{ fontSize: '0.8rem' }}>
                  Recorded by {monitoring.reason_recorded_by_name}
                  {monitoring.reason_recorded_at ? ` on ${formatDisplayDateTime(monitoring.reason_recorded_at)}` : ''}
                </div>
              ) : null}
              {history.length ? (
                <ul className="muted" style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: '0.8rem' }}>
                  {history.slice(0, 6).map((event, i) => (
                    <li key={`${event.at}-${i}`}>
                      {formatDisplayDate(event.meta?.recorded_at || event.at)}: {MONITORING_ACTIONS[event.action] || event.action}
                      {event.note ? ` (${event.note})` : ''}
                    </li>
                  ))}
                </ul>
              ) : null}
            </dd>
          </div>
        ) : null}
      </dl>

      {showFollowUps && followUps.length ? (
        <div className="corvex-table-wrapper" style={{ marginBottom: 0 }}>
          <table className="corvex-table">
            <thead>
              <tr><th>Follow-up date</th><th>Outcome</th><th>Status</th><th>Recorded by</th></tr>
            </thead>
            <tbody>
              {followUps.map((row) => (
                <tr key={row.report_id}>
                  <td>{formatDisplayDate(row.created_at)}</td>
                  <td>{row.activity_type}</td>
                  <td>{row.follow_up_status === 'open' ? (row.case_status_chip || 'Open') : (row.follow_up_status || '—')}</td>
                  <td>{row.collector_name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {showPayments ? (
        payments.length ? (
          <div className="corvex-table-wrapper" style={{ marginBottom: 0 }}>
            <table className="corvex-table">
              <thead>
                <tr><th>Payment date</th><th>Amount</th><th>Method</th><th>Remaining</th><th>Status</th></tr>
              </thead>
              <tbody>
                {payments.map((p) => (
                  <tr key={p.credit_id}>
                    <td>{formatDisplayDate(p.payment_date)}</td>
                    <td>{formatCurrency(p.amount)}</td>
                    <td>{p.payment_method || '—'}</td>
                    <td>{formatCurrency(p.remaining_balance)}</td>
                    <td><StatusBadge status={p.payment_status || '—'} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="muted" style={{ margin: 0 }}>No payments on file for this customer.</p>
      ) : null}
    </div>
  );
}
