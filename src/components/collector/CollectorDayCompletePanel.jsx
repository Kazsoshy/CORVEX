import { formatCurrency } from '../../utils/formatters.js';
import { NavIcon } from '../../navIcons';

/**
 * End-of-route wrap-up for collectors (Today's Route + Dashboard).
 * Descriptive ops summary only — not accounting remittance.
 */
export default function CollectorDayCompletePanel({
  daySummary = null,
  offlinePending = 0,
  navigate,
  compact = false,
  showRouteListHint = false,
}) {
  const stopsTotal = Number(daySummary?.stopsTotal ?? daySummary?.stops_total ?? 0);
  const amountCollected = Number(daySummary?.amountCollected ?? daySummary?.amount_collected ?? 0);
  const collectionsCount = Number(daySummary?.collectionsCount ?? daySummary?.collections_count ?? 0);
  const paidCollected = Number(daySummary?.paidCollected ?? daySummary?.paid_collected ?? 0);
  const earlySettled = Number(daySummary?.earlySettled ?? daySummary?.early_settled ?? 0);
  const partial = Number(daySummary?.partial ?? 0);
  const promiseToPay = Number(daySummary?.promiseToPay ?? daySummary?.promise_to_pay ?? 0);
  const noCash = Number(daySummary?.noCash ?? daySummary?.no_cash ?? 0);
  const scheduledDate = daySummary?.scheduledDate || daySummary?.scheduled_date || null;

  return (
    <section
      className="panel content-panel"
      style={{
        borderColor: '#86efac',
        background: 'linear-gradient(180deg, #f0fdf4 0%, var(--surface) 48%)',
      }}
      role="status"
      aria-live="polite"
    >
      <div className="list-section-header" style={{ alignItems: 'flex-start' }}>
        <div>
          <p className="dashboard-eyebrow" style={{ margin: 0, color: '#15803d' }}>
            Day complete
          </p>
          <h3 style={{ margin: '4px 0 0' }}>Today&apos;s route is finished</h3>
          <p className="muted" style={{ margin: '6px 0 0', maxWidth: 560 }}>
            All {stopsTotal || 'assigned'} stop{stopsTotal === 1 ? '' : 's'}
            {scheduledDate ? ` for ${scheduledDate}` : ''} are closed.
            Review money and visit outcomes, then you are done until tomorrow&apos;s publish.
          </p>
        </div>
      </div>

      <div
        className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3"
        style={{ marginTop: compact ? 12 : 16 }}
      >
        <div style={statCellStyle}>
          <div className="muted" style={{ fontSize: '0.75rem' }}>Collected today</div>
          <div style={{ fontWeight: 700, fontSize: '1.05rem' }}>
            {amountCollected == null ? '—' : formatCurrency(amountCollected)}
          </div>
          <div className="muted" style={{ fontSize: '0.75rem' }}>
            {collectionsCount == null
              ? 'From Collection History'
              : `${collectionsCount} payment${collectionsCount === 1 ? '' : 's'}`}
          </div>
        </div>
        <div style={statCellStyle}>
          <div className="muted" style={{ fontSize: '0.75rem' }}>Paid / settled</div>
          <div style={{ fontWeight: 700, fontSize: '1.05rem' }}>
            {paidCollected + earlySettled}
          </div>
          <div className="muted" style={{ fontSize: '0.75rem' }}>
            {earlySettled > 0 ? `${earlySettled} early settle` : 'Money received'}
          </div>
        </div>
        <div style={statCellStyle}>
          <div className="muted" style={{ fontSize: '0.75rem' }}>Promise / partial</div>
          <div style={{ fontWeight: 700, fontSize: '1.05rem' }}>
            {promiseToPay + partial}
          </div>
          <div className="muted" style={{ fontSize: '0.75rem' }}>
            Follow up next visit
          </div>
        </div>
        <div style={statCellStyle}>
          <div className="muted" style={{ fontSize: '0.75rem' }}>No cash / unavailable</div>
          <div style={{ fontWeight: 700, fontSize: '1.05rem' }}>{noCash}</div>
          <div className="muted" style={{ fontSize: '0.75rem' }}>Logged outcomes</div>
        </div>
      </div>

      {offlinePending > 0 ? (
        <p className="muted" style={{ margin: '14px 0 0' }} role="status">
          {offlinePending} offline record{offlinePending === 1 ? '' : 's'} still waiting to sync — open Settings before you sign out.
        </p>
      ) : null}
    </section>
  );
}

const statCellStyle = {
  padding: '12px 14px',
  borderRadius: 8,
  border: '1px solid var(--surface-3)',
  background: 'var(--surface)',
};
