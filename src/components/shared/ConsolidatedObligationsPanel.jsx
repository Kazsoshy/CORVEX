import { formatCurrency } from '../../utils/formatters.js';
import { StatusBadge } from '../StatusBadge';
import { LoadingState } from './LoadingState';
import { EmptyState } from './EmptyState';

/**
 * Read-only consolidated obligations across linked customer records.
 * Shown on BM/OM credit decision screens only (CONTRA-02).
 */
export function ConsolidatedObligationsPanel({
  loading,
  error,
  data,
  acknowledged,
  onAcknowledgeChange,
  showAcknowledge = false,
}) {
  if (loading) {
    return (
      <section className="panel content-panel consolidated-obligations" aria-label="Consolidated obligations">
        <LoadingState message="Loading consolidated obligations…" />
      </section>
    );
  }

  if (error && !data) {
    return (
      <section className="panel content-panel consolidated-obligations" aria-label="Consolidated obligations">
        <EmptyState title="Consolidated verification unavailable" description={error} />
      </section>
    );
  }

  if (!data) return null;

  const summary = data.summary || {};
  const home = data.home;
  const links = data.cross_branch_links || [];
  const requiresAck = Boolean(summary.requires_acknowledgment);
  const flags = summary.highest_risk_flags || [];
  const rows = [
    home
      ? {
          key: `home-${home.customer_id}`,
          scope: 'This application',
          branch_name: home.branch_name,
          display_name: home.display_name,
          customer_code: home.customer_code,
          match_label: null,
          outstanding_balance: home.outstanding_balance,
          credit_status: home.credit_status,
          open_invoice_count: home.open_invoice_count,
          overdue_count: home.overdue_count,
          unsettled: home.unsettled,
        }
      : null,
    ...links.map((row) => ({
      key: `link-${row.customer_id}`,
      scope: 'Other branch',
      branch_name: row.branch_name,
      display_name: row.display_name,
      customer_code: row.customer_code,
      match_label: [row.match_tier, row.unsettled ? 'unsettled' : null].filter(Boolean).join(' · ') || null,
      outstanding_balance: row.outstanding_balance,
      credit_status: row.credit_status,
      open_invoice_count: row.open_invoice_count,
      overdue_count: row.overdue_count,
      unsettled: row.unsettled,
    })),
  ].filter(Boolean);

  return (
    <section className="panel content-panel consolidated-obligations" aria-label="Consolidated obligations across branches">
      <div className="panel-section-header">
        <div>
          <h3 style={{ margin: 0 }}>Consolidated obligations</h3>
          <p className="muted consolidated-obligations__lede">
            Linked records across branches before you decide. Field staff do not see this.
          </p>
        </div>
      </div>

      <div className="ci-summary-strip consolidated-obligations__summary">
        <div className="ci-summary-item">
          <span className="muted">Total outstanding</span>
          <strong>{formatCurrency(summary.total_outstanding)}</strong>
        </div>
        <div className="ci-summary-item">
          <span className="muted">Branches</span>
          <strong>{summary.branch_count ?? 0}</strong>
        </div>
        <div className="ci-summary-item">
          <span className="muted">Linked records</span>
          <strong>{summary.linked_record_count ?? 0}</strong>
        </div>
        <div className="ci-summary-item">
          <span className="muted">Other-branch unsettled</span>
          <strong>{summary.cross_branch_unsettled_count ?? 0}</strong>
        </div>
      </div>

      {flags.length ? (
        <div className="ci-findings" role="status">
          <ul className="ci-findings-list">
            {flags.map((flag) => (
              <li key={flag.code}>{flag.message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {rows.length ? (
        <div className="corvex-table-wrapper consolidated-obligations__table">
          <table className="corvex-table">
            <thead>
              <tr>
                <th>Scope</th>
                <th>Branch</th>
                <th>Customer</th>
                <th style={{ textAlign: 'right' }}>Outstanding</th>
                <th>Credit</th>
                <th style={{ textAlign: 'right' }}>Open / overdue</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key} className={row.unsettled ? 'consolidated-obligations__row--unsettled' : undefined}>
                  <td>
                    <span className="consolidated-obligations__scope">{row.scope}</span>
                    {row.match_label ? (
                      <div className="muted consolidated-obligations__match">{row.match_label}</div>
                    ) : null}
                  </td>
                  <td>{row.branch_name || '—'}</td>
                  <td>
                    <strong>{row.display_name || '—'}</strong>
                    <div className="muted consolidated-obligations__code">{row.customer_code || '—'}</div>
                  </td>
                  <td style={{ textAlign: 'right', fontWeight: 600 }}>
                    {formatCurrency(row.outstanding_balance)}
                  </td>
                  <td><StatusBadge status={row.credit_status || '—'} /></td>
                  <td style={{ textAlign: 'right' }}>
                    {row.open_invoice_count || 0}
                    {' / '}
                    {row.overdue_count || 0}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted consolidated-obligations__empty">
          {summary.empty_state_message
            || 'No cross-branch linked customer records were found for this identity.'}
        </p>
      )}

      {showAcknowledge && requiresAck ? (
        <label className="consolidated-obligations__ack">
          <input
            type="checkbox"
            checked={Boolean(acknowledged)}
            onChange={(e) => onAcknowledgeChange?.(e.target.checked)}
          />
          <span>
            I reviewed unsettled obligations on linked other-branch records and still want to proceed
            with approval. This does not clear those balances.
          </span>
        </label>
      ) : null}
    </section>
  );
}
