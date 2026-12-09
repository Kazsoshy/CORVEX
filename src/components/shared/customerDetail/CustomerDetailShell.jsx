import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { StatusBadge } from '../../StatusBadge';
import { EmptyState } from '../EmptyState';
import { LoadingState } from '../LoadingState';
import { formatCurrency, formatDisplayDate, formatPhone } from '../../../utils/formatters.js';
import {
  CUSTOMER_DETAIL_ROLES,
  customerCode,
  customerDaysOverdue,
  customerDeadlineDate,
  customerDisplayName,
  customerOutstanding,
  customerPaymentStanding,
  overdueTone,
} from '../../../utils/customerDetailModel.js';
import { normalizeCustomerDetailTab, tabsForRole } from './customerDetailTabs.js';
import './CustomerDetail.css';

function ActionButtons({ actions, className, stretch = false }) {
  if (!actions.length) return null;
  return (
    <div className={className}>
      {actions.map((action) => (
        <button
          key={action.key || action.label}
          type="button"
          className={
            action.variant === 'secondary' || action.variant === 'ghost'
              ? `button ${action.variant}`
              : 'button'
          }
          style={{ minHeight: 44, ...(stretch ? { flex: 1 } : {}) }}
          disabled={action.disabled}
          title={action.title}
          onClick={action.onClick}
        >
          {action.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Shared customer detail chrome: identity header, URL tabs, role panels.
 */
export function CustomerDetailShell({
  role,
  customer,
  loading = false,
  notFound = false,
  backLabel = 'Back',
  onBack,
  primaryActions = [],
  banner = null,
  footerExtra = null,
  overview,
  money,
  activity,
  location,
  staffing = null,
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const tabs = useMemo(() => tabsForRole(role), [role]);
  const activeTab = normalizeCustomerDetailTab(searchParams.get('tab'), role);

  const selectTab = (tabId) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (!tabId || tabId === 'overview') next.delete('tab');
      else next.set('tab', tabId);
      return next;
    }, { replace: true });
  };

  if (loading) return <LoadingState message="Loading customer details..." />;
  if (notFound || !customer) {
    return (
      <EmptyState
        title="Customer not found"
        actionLabel={backLabel}
        onAction={onBack}
      />
    );
  }

  const name = customerDisplayName(customer);
  const code = customerCode(customer);
  const phone = customer.contact_phone || customer.phone || '';
  const outstanding = customerOutstanding(customer);
  const standing = customerPaymentStanding(customer);
  const days = customerDaysOverdue(customer);
  const tone = overdueTone(days);
  const deadline = customerDeadlineDate(customer);
  // Hide header outstanding for OM (balance is in Money tab) and Sales (SA does not manage credit/balances).
  const showHeaderMoney = role !== CUSTOMER_DETAIL_ROLES.operating_manager
    && role !== CUSTOMER_DETAIL_ROLES.sales;
  const panel = {
    overview,
    money,
    activity,
    location,
    staffing,
  }[activeTab];

  const actions = (primaryActions || []).filter(Boolean).slice(0, 2);

  return (
    <div className={`page account-detail-page customer-detail-shell${actions.length ? ' has-mobile-actions' : ''}`}>
      <div className="customer-detail-shell__chrome">
        {banner ? <div className="customer-detail-shell__banner">{banner}</div> : null}

        <section className="panel content-panel customer-detail-shell__header">
          <div className="customer-detail-shell__identity">
            <div className="customer-detail-shell__identity-main">
              <div className="customer-detail-shell__badges">
                <StatusBadge status={standing} />
                <StatusBadge status={customer.status || 'Active'} />
              </div>
              <h2 className="customer-detail-shell__name">{name}</h2>
              <p className="customer-detail-shell__meta">
                <span className="customer-detail-shell__code">{code}</span>
                {phone ? (
                  <>
                    <span className="customer-detail-shell__dot" aria-hidden="true">·</span>
                    <span>{formatPhone(phone) || phone}</span>
                  </>
                ) : null}
                {customer.branch_name ? (
                  <>
                    <span className="customer-detail-shell__dot" aria-hidden="true">·</span>
                    <span>{customer.branch_name}</span>
                  </>
                ) : null}
              </p>
            </div>
            {showHeaderMoney ? (
              <div className="customer-detail-shell__money">
                <div className="customer-detail-shell__money-label">Outstanding</div>
                <div className="customer-detail-shell__money-value">{formatCurrency(outstanding)}</div>
                {deadline ? (
                  <div className="customer-detail-shell__money-deadline">
                    Deadline {formatDisplayDate(deadline)}
                  </div>
                ) : null}
                <div className="customer-detail-shell__money-tone" style={{ color: tone.color }}>
                  {tone.label}
                </div>
              </div>
            ) : null}
          </div>

          <div className="customer-detail-shell__toolbar">
            <div
              className="segmented-control customer-detail-shell__tabs"
              role="tablist"
              aria-label="Customer detail sections"
            >
              {tabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  className={activeTab === tab.id ? 'segment active' : 'segment'}
                  onClick={() => selectTab(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <ActionButtons
              actions={actions}
              className="customer-detail-shell__actions customer-detail-shell__actions--desktop"
            />
          </div>
        </section>
      </div>

      <div className="customer-detail-shell__panel">
        {panel || (
          <EmptyState title="Nothing to show" description="This section is empty for your role." />
        )}
      </div>

      <div className="customer-detail-shell__footer">
        {footerExtra}
        {onBack ? (
          <button className="button ghost" type="button" onClick={onBack}>
            {backLabel}
          </button>
        ) : null}
      </div>

      <ActionButtons
        actions={actions}
        stretch
        className="customer-detail-shell__actions customer-detail-shell__actions--mobile"
      />
    </div>
  );
}
