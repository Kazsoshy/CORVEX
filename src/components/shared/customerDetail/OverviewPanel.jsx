import { StatusBadge } from '../../StatusBadge';
import { DetailRowsTable } from '../DetailRowsTable.jsx';
import { formatDisplayDate, formatPhone } from '../../../utils/formatters.js';
import {
  CUSTOMER_DETAIL_ROLES,
  customerCode,
  customerDisplayName,
  customerPaymentStanding,
  customerPrimaryContact,
  customerSecondaryContact,
  isTerritoryExceptionHold,
} from '../../../utils/customerDetailModel.js';

function profileTableRows(rows) {
  return (rows || []).filter((row) => row && row.value != null && row.value !== '');
}

export function OverviewPanel({
  role,
  customer,
  todayVisit = null,
  territoryHoldContent = null,
  portalContent = null,
  flagContent = null,
  eligibilityLabel = null,
}) {
  const name = customerDisplayName(customer);
  const code = customerCode(customer);
  const primary = customerPrimaryContact(customer);
  const secondary = customerSecondaryContact(customer);
  const hold = isTerritoryExceptionHold(customer);
  const showVisit = role === CUSTOMER_DETAIL_ROLES.collector && todayVisit;
  const showPortal = Boolean(portalContent) && (
    role === CUSTOMER_DETAIL_ROLES.sales
    || role === CUSTOMER_DETAIL_ROLES.branch_manager
    || role === CUSTOMER_DETAIL_ROLES.operating_manager
  );
  const showHold = role === CUSTOMER_DETAIL_ROLES.branch_manager && (hold || territoryHoldContent);
  const showFlag = role === CUSTOMER_DETAIL_ROLES.collector && flagContent;
  const isBm = role === CUSTOMER_DETAIL_ROLES.branch_manager;
  const isOm = role === CUSTOMER_DETAIL_ROLES.operating_manager;
  const isSales = role === CUSTOMER_DETAIL_ROLES.sales;
  const isCollector = role === CUSTOMER_DETAIL_ROLES.collector;
  const standing = customerPaymentStanding(customer);

  const phone = customer.contact_phone || customer.phone || '';
  const altContact = primary !== '—'
    ? (isBm || isSales
      ? [primary, customer.contact_person_phone, customer.contact_person_relationship].filter(Boolean).join(' · ')
      : primary)
    : null;
  const secondaryContact = secondary && secondary !== '—'
    ? (isBm || isSales
      ? [secondary, customer.secondary_contact_phone, customer.secondary_contact_relationship].filter(Boolean).join(' · ')
      : secondary)
    : null;

  const profileRows = [
    { label: 'Full name', value: name },
    { label: 'Customer ID', value: <span className="customer-detail-mono">{code}</span> },
    phone ? { label: 'Phone', value: formatPhone(phone) || phone } : null,
    (isBm || isOm) && customer.portal_email ? { label: 'Portal email', value: customer.portal_email } : null,
    (isBm || isOm) && customer.portal_status
      ? { label: 'Portal status', value: <StatusBadge status={customer.portal_status} /> }
      : null,
    altContact ? { label: 'Alternate contact', value: altContact } : null,
    secondaryContact ? { label: 'Secondary contact', value: secondaryContact } : null,
    customer.address ? { label: 'Address', value: customer.address } : null,
    { label: 'Account status', value: <StatusBadge status={customer.status || 'Active'} /> },
    isCollector
      ? { label: 'Payment standing', value: <StatusBadge status={standing} /> }
      : null,
    (isCollector || isOm || isBm) && customer.overdueReason
      ? {
        label: 'Overdue reason',
        value: (
          <span>
            {customer.overdueReason}
            <span className="muted" style={{ display: 'block', fontSize: '0.78rem', marginTop: 2 }}>
              Read-only · from prior visit outcomes
            </span>
            {customer.overdueReasonDetail ? (
              <span className="muted" style={{ display: 'block', fontSize: '0.78rem', marginTop: 2 }}>
                {customer.overdueReasonDetail}
              </span>
            ) : null}
          </span>
        ),
      }
      : null,
    isBm && customer.sawRank
      ? {
        label: 'SAW priority rank',
        value: (
          <span>
            <strong>#{customer.sawRank.rank}</strong>
            {' '}of {customer.sawRank.total}
            <span className="muted" style={{ display: 'block', fontSize: '0.78rem', marginTop: 2 }}>
              Within your branch
              {customer.sawRank.score != null ? ` · score ${Number(customer.sawRank.score).toFixed(3)}` : ''}
              {customer.sawRank.generatedAt ? ` · as of ${formatDisplayDate(customer.sawRank.generatedAt)}` : ''}
            </span>
          </span>
        ),
      }
      : null,
    (isBm || isSales) && customer.id_verification_status
      ? { label: 'ID / KYC', value: <StatusBadge status={customer.id_verification_status || 'Unverified'} /> }
      : null,
    (isBm || isSales) && customer.id_type
      ? { label: 'Government ID', value: `${customer.id_type} · ${customer.id_number || '—'}` }
      : null,
    customer.branch_name ? { label: 'Branch', value: customer.branch_name } : null,
    customer.territory_name ? { label: 'Territory', value: customer.territory_name } : null,
    customer.territory_override_note
      ? {
        label: 'Territory exception',
        value: hold
          ? `${customer.territory_override_note} · awaiting BM decision`
          : customer.territory_override_note,
      }
      : null,
    eligibilityLabel ? { label: 'Eligibility', value: eligibilityLabel } : null,
  ].filter(Boolean);

  const staffRows = [
    customer.assigned_sales_agent_name
      ? { label: 'Sales agent', value: customer.assigned_sales_agent_name }
      : null,
    customer.account_manager_name
      ? { label: 'Collector', value: customer.account_manager_name }
      : null,
  ].filter(Boolean);

  return (
    <div className="customer-detail-stack">
      {showHold && territoryHoldContent ? (
        <section className="panel content-panel customer-detail-section">
          {territoryHoldContent}
        </section>
      ) : null}

      {showVisit ? (
        <section className="panel content-panel customer-detail-section">
          <h3 className="customer-detail-section__title">Today&apos;s visit</h3>
          <DetailRowsTable
            dense
            rows={profileTableRows([
              { label: 'Visit status', value: <StatusBadge status={todayVisit.status || 'Pending'} /> },
              todayVisit.visit_outcome
                ? { label: 'Outcome', value: todayVisit.visit_outcome }
                : null,
              {
                label: 'Scheduled',
                value: todayVisit.scheduled_date
                  ? formatDisplayDate(todayVisit.scheduled_date)
                  : '—',
              },
            ])}
          />
        </section>
      ) : null}

      <section className="panel content-panel customer-detail-section">
        <h3 className="customer-detail-section__title">
          {isCollector ? 'Customer overview' : 'Profile'}
        </h3>
        <DetailRowsTable dense rows={profileTableRows(profileRows)} />
      </section>

      {staffRows.length ? (
        <section className="panel content-panel customer-detail-section">
          <h3 className="customer-detail-section__title">Assigned staff</h3>
          <DetailRowsTable dense rows={profileTableRows(staffRows)} />
        </section>
      ) : null}

      {showPortal ? (
        <section className="panel content-panel customer-detail-section">
          {portalContent}
        </section>
      ) : null}

      {showFlag ? (
        <section className="panel content-panel customer-detail-section">
          {flagContent}
        </section>
      ) : null}
    </div>
  );
}
