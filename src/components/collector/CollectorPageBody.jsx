import { Pagination } from '../shared/Pagination';
import { StatsGrid, Stats } from '../shared/StatsGrid';
import { usePagination, DEFAULT_PAGE_SIZE } from '../../hooks/usePagination';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime, formatPaymentTimestamp, formatPhone } from '../../utils/formatters.js';
import {
  fetchAccountById,
  fetchSawPriority,
  mapSawRowToRouteStop,
  fetchCollectorDashboard,
  fetchCollectorPaymentMethods,
  fetchCollectorCollectionTerms,
  fetchCollectorBranchPaymentSettings,
  submitCollectionPayment,
  fetchMyUnavailability,
  submitMyUnavailability,
  cancelMyUnavailability,
} from '../../api/collectorService';
import { GCashSpotCashPanel } from '../sales/logSale/GCashSpotCashPanel';
import { AccountsPage, AccountDetailPage } from './CollectorCustomers';
import { VisitOutcomeDrawer } from './VisitOutcomeDrawer';
import {
  CollectionHistoryPage,
  CollectionPaymentDetailPage,
  DigitalReceiptPage,
  ReceiptsRedirectPage,
} from './CollectorHistory';
import { fetchNotifications, resolveNotificationTargetForRole } from '../../api/notificationService.js';
import { getCurrentUser } from '../../api/authService.js';
import { isBrowserOnline } from '../../offline/connection.js';
import { saveOfflineRecord } from '../../offline/db.js';
import { DeviceQueue, loadWaiting } from '../../offline/DeviceQueue.jsx';
import { flushOfflineQueue } from '../../offline/flushQueue.js';
import { isCollectorAutoSyncEnabled } from '../../offline/prefs.js';
import { UserSettingsPanel } from '../shared/UserSettingsPanel';
import {
  collectorMapPath,
  hasCallablePhone,
  openExternalNavigation,
  openNavigateBackToCollector,
  openPhoneCall,
} from '../../utils/mapsNavigation';
import { NotificationsInbox } from '../shared/NotificationsInbox';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { ConfirmModal } from '../shared/ConfirmModal';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { AccountProfilePanel } from '../shared/AccountProfilePanel';
import { NavIcon } from '../../navIcons';
import LeafletMap from '../common/LeafletMap';
import CollectionRouteMap from './CollectionRouteMap';
import { FieldActivityReportsPage, FieldActivityReportDetailPage } from './CollectorFieldReports';
import { fetchDrivingRoute, fetchRouteDepot } from '../../api/routingService';
import { StatusBadge } from '../StatusBadge';

/** Compact ⋮ menu for Today's Route row actions (portal so it escapes table overflow). */
function RouteRowActionsMenu({ label = 'Available actions', items = [] }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const buttonRef = useRef(null);
  const menuRef = useRef(null);

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    const menuHeight = menuRef.current?.offsetHeight || 0;
    const fitsBelow = rect.bottom + menuHeight + 8 < window.innerHeight;
    setPos({
      top: fitsBelow ? rect.bottom + 4 : Math.max(8, rect.top - menuHeight - 4),
      right: Math.max(8, window.innerWidth - rect.right),
    });
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => {
      if (menuRef.current?.contains(event.target) || buttonRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const onKey = (event) => { if (event.key === 'Escape') setOpen(false); };
    const onScroll = () => setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [open]);

  const visible = items.filter(Boolean);
  if (!visible.length) return null;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="button ghost user-row-menu-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        onClick={(event) => { event.stopPropagation(); setOpen((v) => !v); }}
      >
        ⋮
      </button>
      {open ? createPortal(
        <div
          ref={menuRef}
          role="menu"
          className="panel user-row-menu"
          style={{ top: pos?.top ?? -9999, right: pos?.right ?? 0 }}
          onClick={(event) => event.stopPropagation()}
        >
          {visible.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              className="button ghost user-row-menu-item"
              disabled={item.disabled}
              title={item.title}
              onClick={() => {
                if (item.disabled) return;
                setOpen(false);
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>,
        document.body
      ) : null}
    </>
  );
}

function FormPanel({
  title,
  fields,
  formData,
  onChange,
  errors = {}
}) {
  return <section className="panel form-panel content-panel">
      <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
        <h3>{title}</h3>
      </div>
      {fields.map(field => <div key={field.name} className="form-group">
          <label>
            {field.label}
            {field.required ? <span className="required">*</span> : null}
          </label>
          {field.type === 'text' && <input type="text" placeholder={field.placeholder} value={formData[field.name] ?? field.defaultValue ?? ''} onChange={e => onChange(field.name, e.target.value)} disabled={field.disabled} />}
          {field.type === 'number' && <input type="number" min={field.min} max={field.max} step={field.step ?? '0.01'} placeholder={field.placeholder} value={formData[field.name] ?? ''} onChange={e => onChange(field.name, e.target.value)} disabled={field.disabled} />}
          {field.type === 'textarea' && <textarea placeholder={field.placeholder} value={formData[field.name] ?? ''} onChange={e => onChange(field.name, e.target.value)} disabled={field.disabled} />}
          {field.type === 'select' && <select className="filter-select" value={formData[field.name] ?? ''} onChange={e => onChange(field.name, e.target.value)}>
              <option value="">{field.placeholder}</option>
              {field.options?.map(opt => <option key={opt} value={opt}>
                  {opt}
                </option>)}
            </select>}
          {field.type === 'toggle' && <label className="toggle-label">
              <input type="checkbox" checked={Boolean(formData[field.name])} onChange={e => onChange(field.name, e.target.checked)} />
              {field.toggleLabel}
            </label>}
          {field.type === 'file' && <input type="file" accept={field.accept ?? 'image/*'} onChange={e => onChange(field.name, e.target.files?.[0]?.name ?? '')} />}
          {field.type === 'preview' && <p className="field-preview">{field.value}</p>}
          {errors[field.name] ? <p className="form-error">{errors[field.name]}</p> : null}
        </div>)}
    </section>;
}
function collectorCall(account, showToast) {
  if (!openPhoneCall(account?.phone)) showToast('No phone number on file.', 'error');
}

function collectorOpenMap(account, navigate, parentContext = 'accounts') {
  const path = collectorMapPath(account?.id, parentContext);
  if (path) navigate(path);
}

function resolveCollectorNotificationPath(item) {
  return resolveNotificationTargetForRole(item, 'collector');
}

function greetingForNow() {
  const hour = Number(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Manila',
    hour: 'numeric',
    hour12: false,
  }).format(new Date()));
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function manilaDateInputValue() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function DashboardPage({
  navigate,
  showToast
}) {
  const currentUser = getCurrentUser();
  const todayIso = manilaDateInputValue();
  const todayLabel = formatDisplayDate(todayIso);
  const [dashboard, setDashboard] = useState(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [offlinePending, setOfflinePending] = useState(0);
  const online = isBrowserOnline();

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setLoadError('');
      const [dashRes, notifRes, pendingPayments, pendingReports] = await Promise.all([
        fetchCollectorDashboard(),
        fetchNotifications(),
        loadWaiting('collection_payment').catch(() => []),
        loadWaiting('field_activity_reports').catch(() => []),
      ]);
      if (cancelled) return;
      if (dashRes.success) setDashboard(dashRes.data);
      else {
        setDashboard(null);
        setLoadError(dashRes.message || 'Failed to load dashboard.');
        if (showToast) showToast(dashRes.message || 'Failed to load dashboard.', 'error');
      }
      if (notifRes.success) {
        const rows = notifRes.data || [];
        setUnreadCount(rows.filter((n) => n.status !== 'Read' && !n.read).length);
      }
      setOfflinePending((pendingPayments?.length || 0) + (pendingReports?.length || 0));
      setLoading(false);
    }
    load();
    return () => { cancelled = true; };
  }, [showToast]);

  const agentName = currentUser?.fullName || 'Collector';
  const summary = dashboard?.summary || {};
  const recentCollections = dashboard?.recentCollections || [];
  const recentFieldReports = dashboard?.recentFieldReports || [];
  const nextStop = dashboard?.nextStop || null;
  const routePublished = Boolean(summary.routePublished);
  const routeTotal = Number(summary.routeStopsTotal || 0);
  const routeCompleted = Number(summary.routeStopsCompleted || 0);
  const routeRemaining = Number(
    summary.routeStopsRemaining != null
      ? summary.routeStopsRemaining
      : Math.max(0, routeTotal - routeCompleted)
  );
  const routeProgress = routePublished ? Number(summary.routeProgressPercent || 0) : 0;
  const collectionsToday = Number(summary.collectionsToday || 0);
  const unsuccessfulToday = Number(summary.unsuccessfulVisitsToday || 0);
  const isUnavailableToday = Boolean(summary.unavailable);
  const coveringName = summary.coveringCollectorName || null;
  const coveringPrimaryNames = Array.isArray(summary.coveringPrimaryNames)
    ? summary.coveringPrimaryNames
    : [];
  const coveringLabel = coveringPrimaryNames.length ? coveringPrimaryNames.join(', ') : null;
  const needsCoverRoute = Boolean(summary.needsCoverRoute);

  let greetingSub = 'Check your notifications and collection history while you wait for a published route.';
  if (isUnavailableToday && coveringName) {
    greetingSub = `You are confirmed unavailable today. ${coveringName} is your temporary cover and handles today's collection work.`;
  } else if (isUnavailableToday) {
    greetingSub = 'You are confirmed unavailable today. Temporary cover has not been assigned yet — do not work a collection route.';
  } else if (needsCoverRoute && coveringLabel) {
    greetingSub = `You are covering ${coveringLabel}. Wait for BM to Confirm & Publish — you only work published stops; ownership stays with the Primary.`;
  } else if (routePublished && routeRemaining > 0) {
    greetingSub = `You have ${routeRemaining} assigned stop${routeRemaining === 1 ? '' : 's'} remaining today. Let's get started.`;
  } else if (routePublished && routeRemaining === 0) {
    greetingSub = 'All assigned visits completed. Review collections or file any remaining field reports.';
  } else if (!routePublished) {
    greetingSub = 'No collection route has been published for today yet.';
  }

  if (loading) return <LoadingState message="Loading dashboard..." />;

  return (
    <div className="page collector-dashboard">
      {!online ? (
        <p className="muted" role="status">
          You are offline. Showing the last loaded dashboard when available; sync pending records when you reconnect.
        </p>
      ) : null}
      {offlinePending > 0 ? (
        <p className="muted" role="status">
          {offlinePending} offline record{offlinePending === 1 ? '' : 's'} waiting to sync — open Settings to sync now.
        </p>
      ) : null}

      <section className="panel dashboard-greeting">
        <div className="dashboard-greeting-main">
          <p className="dashboard-eyebrow">{greetingForNow()}</p>
          <h2>{agentName}!</h2>
          <p className="muted">{todayLabel}</p>
          <p className="muted" style={{ marginTop: 4 }}>{greetingSub}</p>
        </div>
      </section>

      {loadError && !dashboard ? (
        <EmptyState
          title="Dashboard unavailable"
          description={loadError}
          actionLabel="Retry"
          onAction={() => window.location.reload()}
        />
      ) : (
        <>
          <StatsGrid
            stats={[
              {
                label: `${collectionsToday} collection${collectionsToday === 1 ? '' : 's'} today`,
                value: formatCurrency(summary.amountCollectedToday ?? 0),
                title: 'Collected Today',
                icon: 'philippine-peso',
                onClick: () => navigate('/collector/history'),
              },
              {
                label: routePublished ? `${routeProgress}% completed` : 'No route assigned',
                value: routePublished ? `${routeCompleted} / ${routeTotal}` : '—',
                title: 'Route Completion',
                icon: 'route',
                onClick: () => navigate('/collector/route'),
              },
              {
                label: !routePublished
                  ? 'No route assigned today'
                  : routeRemaining === 0
                    ? 'All stops completed'
                    : 'Continue your assigned route',
                value: !routePublished ? '—' : String(routeRemaining),
                title: 'Remaining Stops',
                icon: 'map-pin',
                onClick: () => navigate('/collector/route'),
              },
              {
                label: 'Unsuccessful or issue outcomes',
                value: String(unsuccessfulToday),
                title: 'Unsuccessful / Issue Visits Today',
                icon: 'alert-triangle',
                onClick: () => navigate('/collector/field-reports'),
              },
            ]}
          />

          <section className="panel content-panel collector-dash-actions">
            <div className="dashboard-actions collector-action-strip">
              <button className="button" type="button" onClick={() => navigate('/collector/route')}>
                <NavIcon name="route" /> Open Today&apos;s Route
              </button>
              <button className="button secondary" type="button" onClick={() => navigate('/collector/field-reports')}>
                <NavIcon name="file-text" /> Visit Outcomes
              </button>
              <button className="button ghost" type="button" onClick={() => navigate('/collector/history')}>
                <NavIcon name="history" /> Collection History
              </button>
            </div>
          </section>

          <section className="panel content-panel visit-progress-panel">
            <div className="list-section-header">
              <div>
                <h3 style={{ margin: 0 }}>Today&apos;s Route Progress</h3>
                {isUnavailableToday ? (
                  <p className="list-section-subtitle muted" style={{ margin: '4px 0 0' }}>
                    {coveringName
                      ? `Covered by ${coveringName} while you are unavailable.`
                      : 'Confirmed unavailable — waiting for temporary cover.'}
                  </p>
                ) : routePublished ? (
                  <p className="list-section-subtitle muted" style={{ margin: '4px 0 0' }}>
                    {routeCompleted} of {routeTotal} stops completed · {routeRemaining} remaining
                  </p>
                ) : null}
              </div>
              <button className="button secondary" type="button" onClick={() => navigate('/collector/route')}>
                View Today&apos;s Route
              </button>
            </div>
            {isUnavailableToday ? (
              <EmptyState
                title={coveringName ? 'You are covered today' : 'You are confirmed unavailable'}
                description={
                  coveringName
                    ? `${coveringName} handles today's collection work. Your Primary Collector ownership is unchanged.`
                    : 'Ask your Branch Manager to assign temporary cover. Do not work a collection route while unavailable.'
                }
                actionLabel="My Availability"
                onAction={() => navigate('/collector/availability')}
              />
            ) : needsCoverRoute ? (
              <EmptyState
                title={coveringLabel ? `Covering ${coveringLabel}` : 'Temporary cover active'}
                description="Cover is assigned, but today's route has not been published to you yet. You will only see BM-published stops (not the Primary's full book). Open Today's Route after Confirm & Publish."
                actionLabel="Open Today's Route"
                onAction={() => navigate('/collector/route')}
              />
            ) : routePublished ? (
              <>
                <div
                  className="progress-bar"
                  role="progressbar"
                  aria-valuenow={routeProgress}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={`${routeProgress}% of today's route completed`}
                >
                  <div className="progress-fill" style={{ width: `${routeProgress}%` }} />
                </div>
                <p className="muted progress-caption">{routeProgress}% completed</p>
              </>
            ) : (
              <EmptyState
                title="No route assigned today"
                description="Your Branch Manager has not published your collection route yet. Check again later or review your collection history."
                actionLabel="Open Route Page"
                onAction={() => navigate('/collector/route')}
              />
            )}
          </section>

          {routePublished && !isUnavailableToday ? (
            <section className="panel content-panel">
              <div className="list-section-header">
                <h3 style={{ margin: 0 }}>Today&apos;s Next Stop</h3>
              </div>
              {nextStop ? (
                <div className="collector-next-stop">
                  <div>
                    <strong>{nextStop.customer_name}</strong>
                    {nextStop.customer_code ? (
                      <span className="muted"> · {nextStop.customer_code}</span>
                    ) : null}
                    <p className="muted" style={{ margin: '4px 0 0' }}>
                      {formatCurrency(nextStop.outstanding_balance || 0)}
                      {nextStop.days_overdue > 0 ? ` · ${nextStop.days_overdue} day${nextStop.days_overdue === 1 ? '' : 's'} overdue` : ''}
                      {nextStop.address ? ` · ${nextStop.address}` : ''}
                    </p>
                    <p className="muted" style={{ margin: '2px 0 0' }}>
                      Visit status: {nextStop.status || 'Pending'}
                    </p>
                  </div>
                  <button
                    className="button"
                    type="button"
                    onClick={() => navigate(`/collector/customers/${nextStop.customer_id}?from=route`)}
                  >
                    View Stop
                  </button>
                </div>
              ) : (
                <p className="muted" style={{ margin: 0 }}>All assigned visits completed.</p>
              )}
            </section>
          ) : null}

          <div className="dashboard-widgets grid two-up">
            <section className="panel content-panel relative overflow-hidden">
              <div className="list-section-header">
                <h3 style={{ margin: 0 }}>Recent Collections</h3>
                <button className="button ghost" type="button" onClick={() => navigate('/collector/history')}>
                  View All Collections
                </button>
              </div>
              {recentCollections.length ? (
                <div className="corvex-table-wrapper">
                  <table className="corvex-table">
                    <thead>
                      <tr>
                        <th>Customer</th>
                        <th>Receipt</th>
                        <th>Method</th>
                        <th>Amount</th>
                        <th>Status</th>
                        <th>Date &amp; Time</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentCollections.map((item) => (
                        <tr
                          key={item.collectionpayment_id}
                          className="is-clickable"
                          style={{ cursor: 'pointer' }}
                          onClick={() => navigate(`/collector/history/${item.collectionpayment_id}`)}
                        >
                          <td>
                            <strong>{item.customer_name || '—'}</strong>
                            {item.customer_code ? (
                              <div className="muted" style={{ fontSize: '0.8rem' }}>{item.customer_code}</div>
                            ) : null}
                          </td>
                          <td>
                            {item.receipts_id && item.receipt_number ? (
                              <button
                                type="button"
                                className="button ghost"
                                style={{ padding: '2px 6px', fontFamily: 'monospace' }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  navigate(`/collector/receipts/${item.receipts_id}`);
                                }}
                              >
                                {item.receipt_number}
                              </button>
                            ) : (
                              <span className="muted">{item.receipt_number || '—'}</span>
                            )}
                          </td>
                          <td>{item.payment_method || '—'}</td>
                          <td style={{ fontWeight: 600 }}>{formatCurrency(Number(item.amount))}</td>
                          <td><StatusBadge status={item.status} /></td>
                          <td>{formatPaymentTimestamp(item.payment_date, item.payment_time)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState
                  title="No collections recorded yet."
                  description="Open Today's Route to begin collecting from assigned stops."
                  actionLabel="Open Today's Route"
                  onAction={() => navigate('/collector/route')}
                />
              )}
            </section>

            <section className="panel content-panel relative overflow-hidden">
              <div className="list-section-header">
                <h3 style={{ margin: 0 }}>Recent Visit Outcomes</h3>
                <button className="button ghost" type="button" onClick={() => navigate('/collector/field-reports')}>
                  View all
                </button>
              </div>
              {recentFieldReports.length ? (
                <div className="corvex-table-wrapper">
                  <table className="corvex-table">
                    <thead>
                      <tr>
                        <th>Customer</th>
                        <th>Activity</th>
                        <th>Severity</th>
                        <th>Submitted</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentFieldReports.map((item) => (
                        <tr
                          key={item.report_id ?? `visit-${item.visit_id}`}
                          className="is-clickable"
                          style={{ cursor: 'pointer' }}
                          onClick={() => navigate(
                            item.report_id
                              ? `/collector/field-reports/${item.report_id}`
                              : `/collector/field-reports/visit/${item.visit_id}`
                          )}
                        >
                          <td>
                            <strong>{item.customer_name || '—'}</strong>
                            {item.customer_code ? (
                              <div className="muted" style={{ fontSize: '0.8rem' }}>{item.customer_code}</div>
                            ) : null}
                          </td>
                          <td>{item.activity_type || '—'}</td>
                          <td>{item.severity ? <StatusBadge status={item.severity} /> : <span className="muted">—</span>}</td>
                          <td>{formatDisplayDateTime(item.created_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState
                  title="No visit outcomes yet."
                  description="Unpaid stops are recorded from Today's Route with No Payment."
                  actionLabel="Visit Outcomes"
                  onAction={() => navigate('/collector/field-reports')}
                />
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
function isRouteStopCompleted(stop) {
  return stop.status === 'Completed' || stop.visitStatus === 'Completed';
}

function formatLongRouteDate(dateStr) {
  if (!dateStr) return '—';
  const match = String(dateStr).slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const d = match
    ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0))
    : new Date(dateStr);
  if (Number.isNaN(d.getTime())) return String(dateStr);
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(d);
}

function RoutePage({
  pageType,
  navigate,
  showToast
}) {
  const [customers, setCustomers] = useState([]);
  const [sawMeta, setSawMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('All');
  const [outcomeStop, setOutcomeStop] = useState(null);
  const routeDate = manilaDateInputValue();

  async function reloadRoute() {
    const sawRes = await fetchSawPriority({ date: routeDate });
    const meta = sawRes.meta || null;
    setSawMeta(meta);
    let stops = [];
    if (sawRes.success && meta?.published && (sawRes.data || []).length) {
      stops = sawRes.data.map((row) => mapSawRowToRouteStop(row));
    }
    setCustomers(stops);
    return sawRes;
  }

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      const sawRes = await reloadRoute();
      if (cancelled) return;
      if (!sawRes.success && showToast) {
        showToast(sawRes.message || 'Unable to load today\'s route.', 'error');
      }
      if (!cancelled) setLoading(false);
    }
    load();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeDate, showToast]);

  const filteredStops = useMemo(() => {
    if (filter === 'All') return customers;
    if (filter === 'Pending') return customers.filter((s) => !isRouteStopCompleted(s));
    return customers.filter(isRouteStopCompleted);
  }, [filter, customers]);

  const mapStops = useMemo(
    () => customers.filter((s) => accountMapPosition(s).hasCoords),
    [customers]
  );

  const routeCounts = useMemo(() => ({
    All: customers.length,
    Pending: customers.filter((s) => !isRouteStopCompleted(s)).length,
    Completed: customers.filter(isRouteStopCompleted).length,
  }), [customers]);

  const isMapView = pageType === 'routeMap';
  const actions = [
    {
      label: 'Route List',
      to: '/collector/route',
      variant: !isMapView ? undefined : 'secondary',
    },
    {
      label: 'Map View',
      to: '/collector/route/map',
      variant: isMapView ? undefined : 'secondary',
    },
  ];

  const pagination_filteredStops = usePagination(filteredStops, { resetKey: filter });
  const paginated_filteredStops = pagination_filteredStops.paginatedData;

  const isUnavailableToday = Boolean(sawMeta?.unavailable);
  const coveringName = sawMeta?.coveringCollectorName || null;
  const coveringFor = Array.isArray(sawMeta?.coveringFor) ? sawMeta.coveringFor : [];
  const coveringPrimaryNames = Array.isArray(sawMeta?.coveringPrimaryNames) && sawMeta.coveringPrimaryNames.length
    ? sawMeta.coveringPrimaryNames
    : coveringFor.map((row) => row.primary_collector_name).filter(Boolean);
  const coveringLabel = coveringPrimaryNames.length
    ? coveringPrimaryNames.join(', ')
    : null;
  const needsCoverRoute = Boolean(sawMeta?.needsCoverRoute);
  const ownStopCount = Number(sawMeta?.ownStopCount) || customers.filter((s) => !s.isCoverStop).length;
  const coverStopCount = Number(sawMeta?.coverStopCount) || customers.filter((s) => s.isCoverStop).length;
  const suppressedStops = Number(sawMeta?.suppressedStopCount) || 0;
  const isPublished = Boolean(sawMeta?.published && customers.length > 0);
  const formattedRouteDate = formatLongRouteDate(sawMeta?.scheduledDate || routeDate);
  const routeSubtitle = isPublished
    ? `Today's assigned customers · ${customers.length} stop${customers.length === 1 ? '' : 's'}`
      + (ownStopCount || coverStopCount
        ? ` · Own book ${ownStopCount} · Cover ${coverStopCount}`
        : '')
      + ` · ${formattedRouteDate}`
    : `No published stops · ${formattedRouteDate}`;
  const resolvedStops = routeCounts.Completed;
  const openStops = routeCounts.Pending;

  const routeToolbar = (
    <div className="flex flex-wrap gap-2 justify-end items-center" style={{ marginTop: 4, marginBottom: 4 }}>
      {actions.map((a) => (
        <button
          key={a.label}
          className={a.variant === 'secondary' ? 'button secondary whitespace-nowrap' : 'button whitespace-nowrap'}
          type="button"
          onClick={() => navigate(a.to)}
          disabled={isUnavailableToday}
          title={isUnavailableToday ? 'Route actions are paused while you are confirmed unavailable.' : undefined}
        >
          {a.label}
        </button>
      ))}
    </div>
  );

  if (loading) return <LoadingState message="Loading today's route..." />;

  return (
    <div className="page">
      {routeToolbar} 
      <section className="panel content-panel relative overflow-hidden">
        {isUnavailableToday ? (
          <EmptyState
            title={coveringName ? 'You are covered today' : 'You are confirmed unavailable'}
            description={
              coveringName
                ? `${coveringName} is your temporary cover for ${formattedRouteDate} and handles today's collection work. Your Primary Collector ownership is unchanged.`
                  + (suppressedStops
                    ? ` Any route previously published to you for this date is paused (${suppressedStops} stop${suppressedStops === 1 ? '' : 's'}).`
                    : '')
                : `Your unavailability for ${formattedRouteDate} is confirmed. Temporary cover has not been assigned yet — do not work today's route. Ask your Branch Manager to assign cover and publish their route.`
                  + (suppressedStops
                    ? ` (${suppressedStops} stop${suppressedStops === 1 ? '' : 's'} previously published to you are paused.)`
                    : '')
            }
            actionLabel="My Availability"
            onAction={() => navigate('/collector/availability')}
          />
        ) : needsCoverRoute ? (
          <EmptyState
            title={coveringLabel ? `Covering ${coveringLabel}` : 'Temporary cover active'}
            description={
              `You are assigned as temporary cover`
              + (coveringLabel ? ` for ${coveringLabel}` : '')
              + `, but your Branch Manager has not published today's collection route to you yet. `
              + `Cover does not change Primary ownership and does not unlock their full customer book — `
              + `only BM-published stops appear here (labeled Own vs Cover).`
            }
          />
        ) : !isPublished ? (
          <EmptyState
            title="Waiting for Today's Route"
            description="Your collection route has not been published yet. Please wait for your assigned stops."
          />
        ) : isMapView ? (
          <>
            <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-2">
              <div>
                <h3>Route Map View</h3>
              </div>
            </div>
            {mapStops.length ? (
              <CollectionRouteMap
                stops={mapStops}
                showToast={showToast}
                navigate={navigate}
              />
            ) : (
              <EmptyState
                title="No map coordinates on file"
                description="Your assigned stops do not have map coordinates yet. Open a customer from the Route List to view their address."
              />
            )}
          </>
        ) : (
          <>
            <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
              <div>
                <h3>Customer List for Today</h3>
                <p className="muted" style={{ marginTop: 4 }}>{routeSubtitle}</p>
                {coveringLabel ? (
                  <p className="muted" style={{ marginTop: 4, fontSize: '0.85rem' }}>
                    Temporary cover active for {coveringLabel}. Cover stops are labeled in the list; Primary Collector ownership is unchanged.
                  </p>
                ) : null}
              </div>
              <div className="inline-toolbar">
                <div className="segmented-control">
                  {['All', 'Pending', 'Completed'].map((item) => (
                    <button
                      key={item}
                      className={filter === item ? 'segment active' : 'segment'}
                      type="button"
                      onClick={() => setFilter(item)}
                    >
                      {item} ({routeCounts[item]})
                    </button>
                  ))}
                </div>
              </div>
            </div>
            {filteredStops.length ? (
              <>
                <div className="corvex-table-wrapper">
                  <table className="corvex-table">
                    <thead>
                      <tr>
                        <th>Customer Name</th>
                        {coverStopCount > 0 ? <th>Book</th> : null}
                        <th>Payment</th>
                        <th>Amount to collect</th>
                        <th>Visit reason</th>
                        <th>Visit Status</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paginated_filteredStops.map((stop, index) => {
                        const visitStatus = isRouteStopCompleted(stop) ? 'Completed' : 'Pending';
                        const callable = hasCallablePhone(stop.phone);
                        const seqNum = stop.routeSequence ?? stop.routeIndex ?? index + 1;
                        const reasons = Array.isArray(stop.visitReasons) ? stop.visitReasons : [];
                        const dueNow = Number(stop.amountDueNow ?? stop.outstandingBalance) || 0;
                        const isInstallment = ['installment', 'monthly'].includes(String(stop.payType || '').toLowerCase());
                        const paymentLabel = stop.isSpotCash
                          ? 'Spot Cash'
                          : (isInstallment ? 'Installment' : 'Balance due');
                        const actionItems = [
                          {
                            key: 'call',
                            label: 'Call',
                            disabled: !callable,
                            title: callable ? `Call ${stop.customerName}` : 'No valid phone number on file',
                            onSelect: () => collectorCall(stop, showToast),
                          },
                          {
                            key: 'view',
                            label: 'View customer',
                            onSelect: () => navigate(`/collector/customers/${stop.id}?from=route`),
                          },
                          !isRouteStopCompleted(stop) ? {
                            key: 'collect',
                            label: 'Collect',
                            disabled: dueNow <= 0,
                            title: dueNow > 0 ? 'Log money received' : 'Nothing due on this stop',
                            onSelect: () => navigate(`/collector/collection-log/${stop.id}?from=route`),
                          } : null,
                          !isRouteStopCompleted(stop) ? {
                            key: 'no-payment',
                            label: stop.isSpotCash ? 'Cancel Spot Cash' : 'No Payment',
                            title: stop.isSpotCash
                              ? 'Spot Cash not paid in full — cancels the sale'
                              : 'Record promise, not available, or refused',
                            onSelect: () => setOutcomeStop(stop),
                          } : null,
                        ];
                        return (
                          <tr
                            key={stop.id}
                            className="clickable-row"
                            onClick={() => navigate(`/collector/customers/${stop.id}?from=route`)}
                          >
                            <td>
                              <div className="flex items-center gap-2">
                                <span
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    minWidth: 24,
                                    height: 24,
                                    borderRadius: 999,
                                    background: 'var(--surface-2)',
                                    fontSize: '0.78rem',
                                    fontWeight: 700,
                                  }}
                                >
                                  #{seqNum}
                                </span>
                                <div>
                                  <strong>{stop.customerName}</strong>
                                  {callable ? (
                                    <div className="muted" style={{ fontSize: '0.78rem' }}>
                                      {formatPhone(stop.phone)}
                                    </div>
                                  ) : null}
                                </div>
                              </div>
                            </td>
                            {coverStopCount > 0 ? (
                              <td>
                                {stop.isCoverStop ? (
                                  <>
                                    <span className="status-text status-text-info">Coverage</span>
                                    {stop.accountManagerName ? (
                                      <div className="muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
                                        {stop.accountManagerName}
                                      </div>
                                    ) : null}
                                  </>
                                ) : (
                                  <span className="muted">—</span>
                                )}
                              </td>
                            ) : null}
                            <td>
                              <span className={
                                stop.isSpotCash
                                  ? 'status-text status-text-warning'
                                  : (isInstallment ? 'status-text status-text-info' : 'status-text status-text-neutral')
                              }
                              >
                                {paymentLabel}
                              </span>
                              {isInstallment && Number(stop.monthlyAmount) > 0 ? (
                                <div className="muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
                                  {formatCurrency(Number(stop.monthlyAmount))}/mo
                                </div>
                              ) : null}
                            </td>
                            <td style={{ fontWeight: 600 }}>
                              {formatCurrency(dueNow)}
                              {isInstallment ? (
                                <div className="muted" style={{ fontSize: '0.75rem', fontWeight: 400 }}>
                                  This period
                                </div>
                              ) : (
                                <div className="muted" style={{ fontSize: '0.75rem', fontWeight: 400 }}>
                                  {stop.isSpotCash ? 'Spot Cash full amount' : 'Full balance'}
                                </div>
                              )}
                            </td>
                            <td>
                              {reasons.length ? reasons.join(' · ') : '—'}
                            </td>
                            <td>
                              <span className={visitStatus === 'Completed' ? 'status-text status-text-success' : 'status-text status-text-warning'}>
                                {visitStatus}
                              </span>
                              {visitStatus === 'Completed' && stop.visitOutcome && stop.visitOutcome !== 'Collected' ? (
                                <div className="muted" style={{ fontSize: '0.78rem' }}>
                                  {stop.visitOutcome}
                                </div>
                              ) : null}
                            </td>
                            <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                              <RouteRowActionsMenu
                                label={`Actions for ${stop.customerName}`}
                                items={actionItems}
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <Pagination {...pagination_filteredStops} />
              </>
            ) : (
              <EmptyState
                title="No customers match this filter"
                description="Try switching between All, Pending, and Completed visits."
              />
            )}
          </>
        )}
      </section>
      {outcomeStop ? (
        <VisitOutcomeDrawer
          stop={outcomeStop}
          showToast={showToast}
          onClose={() => setOutcomeStop(null)}
          onSaved={async ({ reportId, visitId } = {}) => {
            setOutcomeStop(null);
            await reloadRoute();
            if (reportId) {
              navigate(`/collector/field-reports/${reportId}`);
            } else if (visitId) {
              navigate(`/collector/field-reports/visit/${visitId}`);
            } else {
              navigate('/collector/field-reports');
            }
          }}
        />
      ) : null}
    </div>
  );
}
function accountMapPosition(account) {
  const lat = Number(account?.latitude);
  const lng = Number(account?.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    return { center: [lat, lng], hasCoords: true };
  }
  return { center: [7.1907, 125.4553], hasCoords: false };
}

function CustomerMapPage({
  accountId,
  parentContext,
  navigate,
}) {
  const [account, setAccount] = useState(null);
  const [depot, setDepot] = useState(null);
  const [roadLeg, setRoadLeg] = useState(null);
  const [loading, setLoading] = useState(true);
  const contextQuery = `?from=${parentContext}`;
  const backTo = parentContext === 'route' ? '/collector/route/map' : `/collector/customers/${accountId}${contextQuery}`;
  const isRouteNav = parentContext === 'route';

  useEffect(() => {
    async function load() {
      setLoading(true);
      const result = await fetchAccountById(accountId);
      if (result.success) setAccount(result.data);
      setLoading(false);
    }
    load();
  }, [accountId]);

  useEffect(() => {
    if (!isRouteNav || !account) return;
    const { hasCoords } = accountMapPosition(account);
    if (!hasCoords) return;
    let cancelled = false;
    (async () => {
      const [depotRes, routeRes] = await Promise.all([
        fetchRouteDepot(),
        fetchDrivingRoute('recommended', [{
          id: account.id,
          latitude: account.latitude,
          longitude: account.longitude,
          rank: 1,
        }]),
      ]);
      if (cancelled) return;
      if (depotRes.success) setDepot(depotRes.data);
      if (routeRes.success) setRoadLeg(routeRes.data?.road || null);
    })();
    return () => { cancelled = true; };
  }, [isRouteNav, account]);

  if (loading) return <LoadingState message="Loading map..." />;
  if (!account) {
    return <EmptyState title="Customer not found" actionLabel="Back" onAction={() => navigate('/collector/accounts')} />;
  }

  const { center, hasCoords } = accountMapPosition(account);
  const markers = [];
  if (depot?.latitude != null && depot?.longitude != null && isRouteNav) {
    markers.push({
      id: 'depot',
      position: [depot.latitude, depot.longitude],
      label: 'B',
      color: '#153450',
      popup: `<strong>${depot.name || 'Branch'}</strong><br/>Starting location`,
    });
  }
  markers.push({
    id: account.id,
    position: center,
    label: isRouteNav ? '1' : (account.customerName || 'CU').substring(0, 2).toUpperCase(),
    color: '#0B2133',
    popup: `<strong>${account.customerName}</strong><br/>${account.address || ''}`,
  });
  const fitBounds = markers.map((m) => m.position);
  const polylines = roadLeg?.positions?.length
    ? [{ id: 'nav-leg', positions: roadLeg.positions, color: '#0B2133', weight: 4 }]
    : [];

  return <div className="page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
          <div>
            <h3>{isRouteNav ? `Navigate to ${account.customerName}` : account.customerName}</h3>
            <p className="text-ink/70" style={{ margin: '4px 0 0' }}>{account.address}</p>
            {isRouteNav && roadLeg?.distanceKm != null ? (
              <p className="muted" style={{ margin: '8px 0 0', fontSize: '0.85rem' }}>
                Estimated distance: {roadLeg.distanceKm} km
                {roadLeg.durationMin != null ? ` · ~${roadLeg.durationMin} min drive` : ''}
              </p>
            ) : null}
            {!hasCoords ? <p className="text-ink/60" style={{ margin: '8px 0 0', fontSize: '0.85rem' }}>
                Exact GPS is not on file — map is centered on the branch area. Address shown above.
              </p> : null}
          </div>
        </div>
        <LeafletMap
          center={center}
          zoom={hasCoords ? 16 : 12}
          height={520}
          markers={markers}
          polylines={polylines}
          fitBounds={fitBounds.length >= 2 ? fitBounds : null}
        />
      </section>
      <div className="flex flex-wrap justify-end gap-2 mt-2">
        <button className="button ghost" type="button" onClick={() => navigate(backTo)}>Back</button>
        <button className="button secondary" type="button" onClick={() => navigate('/collector/route/map')}>Today&apos;s route map</button>
        <button className="button" type="button" onClick={() => navigate(`/collector/customers/${accountId}${contextQuery}`)}>Customer details</button>
      </div>
    </div>;
}

function formatManilaDateTimeDisplay(dateObj = new Date()) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(dateObj);
}

function normalizeCollectionAmountInput(raw) {
  const cleaned = String(raw ?? '').replace(/[^\d.]/g, '');
  if (!cleaned) return '';
  const parts = cleaned.split('.');
  const whole = parts[0] || '';
  const fraction = parts.slice(1).join('').slice(0, 2);
  return parts.length > 1 ? `${whole}.${fraction}` : whole;
}

function daysOverdueTone(days) {
  const n = Number(days) || 0;
  if (n <= 0) return { label: 'On time', color: 'var(--text-muted, #64748b)' };
  if (n >= 30) return { label: `${n} days`, color: 'var(--palette-danger, #b91c1c)' };
  return { label: `${n} days`, color: 'var(--palette-warning, #b45309)' };
}

function CollectionLogPage({
  accountId,
  parentContext,
  navigate,
  showToast
}) {
  const [account, setAccount] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [terms, setTerms] = useState(null);
  const [termsError, setTermsError] = useState('');
  const [gcashSettings, setGcashSettings] = useState(null);
  const [gcashSettingsLoading, setGcashSettingsLoading] = useState(false);
  const [gcashSettingsError, setGcashSettingsError] = useState('');
  const [formData, setFormData] = useState({
    amountCollected: '',
    paymentMethod: 'Cash',
    gcashReference: '',
    gcashPaymentProof: '',
    notes: '',
    lateReason: '',
    lateNote: '',
    generateReceipt: true,
    settlementMode: 'monthly', // monthly | remaining | early_first_month
  });
  const [errors, setErrors] = useState({});
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [recordedPayment, setRecordedPayment] = useState(null);
  const [paymentMethods, setPaymentMethods] = useState(['Cash', 'GCash']);
  const [devicePayments, setDevicePayments] = useState([]);
  const [collectionTimeDisplay] = useState(() => formatManilaDateTimeDisplay(new Date()));
  const [customAmountOpen, setCustomAmountOpen] = useState(false);
  const amountInputRef = useRef(null);
  const contextQuery = `?from=${parentContext}`;

  async function refreshDevicePayments() {
    const rows = await loadWaiting('collection_payment');
    setDevicePayments(rows.filter((row) => String(row.payload?.customer_id) === String(accountId)));
  }

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setLoadError('');
      setTermsError('');
      setGcashSettingsError('');
      setGcashSettingsLoading(true);
      const [acctRes, methodsRes, termsRes, gcashRes] = await Promise.all([
        fetchAccountById(accountId),
        fetchCollectorPaymentMethods(),
        fetchCollectorCollectionTerms(accountId),
        fetchCollectorBranchPaymentSettings(),
      ]);
      if (cancelled) return;

      if (acctRes.success && acctRes.data) {
        setAccount(acctRes.data);
      } else {
        setAccount(null);
        setLoadError('Customer account could not be loaded.');
      }

      if (methodsRes.success && methodsRes.data?.length) {
        const allowed = methodsRes.data
          .map((m) => m.method_name)
          .filter((name) => ['cash', 'gcash'].includes(String(name || '').toLowerCase()));
        if (allowed.length) setPaymentMethods(allowed);
      }

      if (termsRes.success && termsRes.data) {
        setTerms(termsRes.data);
        const monthly = Number(termsRes.data.amount_due_this_period);
        if (termsRes.data.is_installment && Number.isFinite(monthly) && monthly > 0) {
          setFormData((prev) => ({
            ...prev,
            amountCollected: prev.amountCollected || String(monthly),
          }));
        } else if (termsRes.data.is_spot_cash_pickup) {
          const due = Number(termsRes.data.amount_due_this_period)
            || Number(termsRes.data.outstanding)
            || 0;
          if (due > 0) {
            setFormData((prev) => ({
              ...prev,
              amountCollected: String(due),
              settlementMode: 'remaining',
            }));
          }
        }
      } else {
        setTerms(null);
        setTermsError(termsRes.message || 'Could not load installment terms.');
      }

      if (gcashRes.success && gcashRes.data) {
        setGcashSettings(gcashRes.data);
      } else {
        setGcashSettings(null);
        setGcashSettingsError(gcashRes.message || 'Branch GCash settings unavailable.');
      }
      setGcashSettingsLoading(false);
      await refreshDevicePayments();
      setLoading(false);
    }
    load();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);

  useEffect(() => {
    if (!loading && account && customAmountOpen && amountInputRef.current) {
      amountInputRef.current.focus();
    }
  }, [loading, account, customAmountOpen]);

  if (loading) return <LoadingState message="Loading customer account..." />;
  if (!account) {
    return (
      <div className="page">
        <DeviceQueue rows={devicePayments} />
        <EmptyState
          title="Customer not found"
          description={loadError || 'This customer account could not be loaded.'}
          actionLabel="Back to Route"
          onAction={() => navigate(parentContext === 'route' ? '/collector/route' : '/collector/accounts')}
        />
      </div>
    );
  }

  if (parentContext !== 'route' || !account.todayVisit?.visit_id) {
    return (
      <div className="page">
        <EmptyState
          title="Collection not available"
          description="Collections can only be logged from a published stop on Today's Route."
          actionLabel={parentContext === 'route' ? 'Back to Route' : 'Back to Customers'}
          onAction={() => navigate(parentContext === 'route' ? '/collector/route' : '/collector/accounts')}
        />
      </div>
    );
  }

  const outstanding = Number(account.outstandingBalance) || 0;
  const isInstallment = Boolean(terms?.is_installment);
  const isSpotCashFull = Boolean(terms?.is_spot_cash_pickup) && outstanding > 0;
  const needsSpotCashLateNote = isSpotCashFull && (
    Boolean(terms?.spot_cash_missed_kind)
    || String(terms?.delay_fault || '') === 'ops'
  );
  const monthlyAmount = Number(terms?.monthly_amount) || 0;
  const amountDuePeriod = Number(terms?.amount_due_this_period) || (isInstallment ? 0 : outstanding);
  const early = terms?.early_settlement || {};
  const earlyEligible = Boolean(early.eligible)
    && Number(early.savings_amount) > 0
    && Number(early.settle_amount) > 0
    && isInstallment;
  const earlySettleAmount = Number(early.settle_amount) || 0;
  const earlySavings = Number(early.savings_amount) || 0;
  const earlyClears = Number(early.clears_invoice_balance) || outstanding;
  const isEarlyMode = formData.settlementMode === 'early_first_month' && earlyEligible;
  const enteredAmount = Number(formData.amountCollected) || 0;
  const remainingBalance = Math.max(
    0,
    Math.round((outstanding - (isEarlyMode ? earlyClears : enteredAmount)) * 100) / 100
  );
  const isGCash = String(formData.paymentMethod).toLowerCase() === 'gcash';
  const gcashReady = Boolean(gcashSettings?.configured && gcashSettings?.gcash_qr_image);
  const overdueTone = daysOverdueTone(account.daysOverdue);
  const belowMonthly = isInstallment
    && monthlyAmount > 0
    && enteredAmount > 0
    && enteredAmount < monthlyAmount
    && enteredAmount < outstanding;
  const spotCashFullOk = !isSpotCashFull || Math.abs(enteredAmount - outstanding) <= 0.009;
  const amountValid = Number.isFinite(enteredAmount)
    && enteredAmount > 0
    && enteredAmount <= outstanding
    && spotCashFullOk
    && /^\d+(\.\d{1,2})?$/.test(String(formData.amountCollected || '').trim());
  const gcashValid = !isGCash || (
    String(formData.gcashReference || '').trim().length >= 6
    && gcashReady
  );
  const canSubmit = outstanding > 0 && amountValid && gcashValid && !submitting;

  const handleChange = (name, value) => {
    setFormData((prev) => ({
      ...prev,
      [name]: name === 'amountCollected' ? normalizeCollectionAmountInput(value) : value,
      ...(name === 'amountCollected' && prev.settlementMode === 'early_first_month'
        ? { settlementMode: 'monthly' }
        : {}),
    }));
    setErrors((prev) => ({
      ...prev,
      [name]: undefined,
      ...(name === 'paymentMethod' ? { gcashReference: undefined, gcashPaymentProof: undefined } : {}),
    }));
  };

  const selectSettlement = (mode) => {
    setCustomAmountOpen(false);
    if (mode === 'early_first_month' && earlyEligible) {
      setFormData((prev) => ({
        ...prev,
        settlementMode: 'early_first_month',
        amountCollected: String(earlySettleAmount),
      }));
      setErrors((prev) => ({ ...prev, amountCollected: undefined }));
      return;
    }
    if (mode === 'remaining') {
      setFormData((prev) => ({
        ...prev,
        settlementMode: 'remaining',
        amountCollected: String(outstanding),
      }));
      setErrors((prev) => ({ ...prev, amountCollected: undefined }));
      return;
    }
    setFormData((prev) => ({
      ...prev,
      settlementMode: 'monthly',
      amountCollected: String(amountDuePeriod > 0 ? amountDuePeriod : ''),
    }));
    setErrors((prev) => ({ ...prev, amountCollected: undefined }));
  };

  const earlyRemainingAfter = Math.max(
    0,
    Math.round((outstanding - earlyClears) * 100) / 100
  );
  const monthlyRemainingAfter = Math.max(
    0,
    Math.round((outstanding - amountDuePeriod) * 100) / 100
  );
  const showPeriodDueInAccount = isInstallment
    && amountDuePeriod > 0
    && monthlyAmount > 0
    && Math.abs(amountDuePeriod - monthlyAmount) > 0.009;
  const earlyWindowLabel = early.window_ends_on
    ? formatDisplayDate(early.window_ends_on)
    : null;

  const validateForm = () => {
    const amount = Number(formData.amountCollected);
    const nextErrors = {};
    if (!Number.isFinite(amount) || amount <= 0) {
      nextErrors.amountCollected = 'Enter a valid collection amount greater than zero.';
    } else if (outstanding <= 0) {
      nextErrors.amountCollected = 'This customer has no outstanding balance to collect.';
    } else if (amount > outstanding) {
      nextErrors.amountCollected = `Amount collected cannot exceed the outstanding balance (${formatCurrency(outstanding)}).`;
    } else if (!/^\d+(\.\d{1,2})?$/.test(String(formData.amountCollected || '').trim())) {
      nextErrors.amountCollected = 'Use up to 2 decimal places.';
    } else if (isEarlyMode && Math.abs(amount - earlySettleAmount) > 0.009) {
      nextErrors.amountCollected = `First-month early settle must be exactly ${formatCurrency(earlySettleAmount)}.`;
    } else if (isSpotCashFull && Math.abs(amount - outstanding) > 0.009) {
      nextErrors.amountCollected = `Spot Cash must be collected in full (${formatCurrency(outstanding)}). Partial is not allowed — use No Payment to cancel the sale.`;
    }

    if (needsSpotCashLateNote) {
      if (!String(formData.lateReason || '').trim()) {
        nextErrors.lateReason = 'Select a late reason (staff delay).';
      }
      if (!String(formData.lateNote || '').trim()) {
        nextErrors.lateNote = 'A note is required when collecting after a staff delay.';
      }
    }

    const method = String(formData.paymentMethod || '').trim();
    if (!['Cash', 'GCash'].includes(method)) {
      nextErrors.paymentMethod = 'Select Cash or GCash.';
    }

    if (method === 'GCash') {
      if (!gcashReady) {
        nextErrors.paymentMethod = gcashSettingsError || 'Branch GCash QR is not configured. Use Cash or ask your Branch Manager.';
      }
      const ref = String(formData.gcashReference || '').trim();
      if (!ref || ref.length < 6) {
        nextErrors.gcashReference = 'Enter a valid GCash reference number (at least 6 characters).';
      }
    }

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) {
      showToast?.('Please review and fix the highlighted fields.', 'error');
      return false;
    }
    return true;
  };

  const handleRequestSubmit = (e) => {
    e?.preventDefault?.();
    if (submitting) return;
    if (!validateForm()) return;
    setConfirmOpen(true);
  };

  const handleConfirmAndSave = async () => {
    if (submitting) return;
    const amount = Math.round(Number(formData.amountCollected) * 100) / 100;
    const visitId = account.todayVisit?.visit_id || null;
    if (!visitId || parentContext !== 'route') {
      showToast?.('Collections can only be logged from a published route stop.', 'error');
      setConfirmOpen(false);
      return;
    }

    const payload = {
      customer_id: Number(account.id || account.customer_id),
      visit_id: Number(visitId),
      amount,
      payment_method: formData.paymentMethod,
      reference_number: isGCash ? String(formData.gcashReference).trim() : null,
      payment_proof_image: isGCash && formData.gcashPaymentProof
        ? formData.gcashPaymentProof
        : null,
      notes: formData.notes ? String(formData.notes).trim() : null,
      generate_receipt: formData.generateReceipt,
      expected_balance: outstanding,
      customer_name: account.customerName || '',
      early_settlement: Boolean(isEarlyMode),
      settlement_mode: isEarlyMode ? 'early_first_month' : formData.settlementMode,
      ...(needsSpotCashLateNote
        ? {
          late_reason: String(formData.lateReason).trim(),
          late_note: String(formData.lateNote).trim(),
          spot_cash_late_reason: String(formData.lateReason).trim(),
          spot_cash_late_note: String(formData.lateNote).trim(),
        }
        : {}),
    };

    const keepLocal = async () => {
      await saveOfflineRecord({ tableName: 'collection_payment', payload });
      setConfirmOpen(false);
      showToast(
        isCollectorAutoSyncEnabled()
          ? 'Saved on this device. It will sync when you are online.'
          : 'Saved on this device. Send it from Settings while auto-sync is off.',
        'success'
      );
      setFormData((prev) => ({
        ...prev,
        amountCollected: '',
        gcashReference: '',
        gcashPaymentProof: '',
        notes: '',
      }));
      await refreshDevicePayments();
    };

    if (!isBrowserOnline()) {
      await keepLocal();
      return;
    }

    setSubmitting(true);
    const result = await submitCollectionPayment(payload);
    setSubmitting(false);
    setConfirmOpen(false);

    if (!result.success) {
      if (result.offline) {
        await keepLocal();
        return;
      }
      showToast(result.message || 'Collection failed.', 'error');
      return;
    }

    showToast(result.message || 'Collection recorded.', 'success');
    const saved = result.data || {};
    const newRemaining =
      saved.remaining_balance != null
        ? Number(saved.remaining_balance)
        : Math.max(0, outstanding - amount);

    setAccount((prev) => (prev ? { ...prev, outstandingBalance: newRemaining } : prev));
    setRecordedPayment({
      collectionpayment_id: saved.collectionpayment_id,
      receipt_number: saved.receipt_number || '—',
      receipts_id: saved.receipts_id || null,
      amount: Number(saved.amount ?? amount),
      payment_method: saved.payment_method || formData.paymentMethod,
      reference_number: saved.reference_number || (isGCash ? String(formData.gcashReference).trim() : null),
      remaining_balance: newRemaining,
      payment_date: saved.payment_date,
      payment_time: saved.payment_time,
    });
  };

  if (recordedPayment) {
    return (
      <div className="page">
        <section className="panel content-panel">
          <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
            <div>
              <h3>Collection Recorded</h3>
              <p className="muted" style={{ marginTop: 4 }}>
                Payment has been saved and the customer&apos;s balance and route status have been updated.
              </p>
            </div>
            <StatusBadge status="Completed" />
          </div>
          <DetailRowsTable
            rows={[
              { label: 'Customer Name', value: account.customerName },
              { label: 'Account Reference', value: account.accountNumber },
              {
                label: 'Transaction Reference',
                value: <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>{recordedPayment.receipt_number}</span>,
              },
              {
                label: 'Amount Collected',
                value: <strong style={{ color: 'var(--palette-navy)' }}>{formatCurrency(recordedPayment.amount)}</strong>,
              },
              { label: 'Payment Method', value: recordedPayment.payment_method },
              ...(recordedPayment.reference_number
                ? [
                    {
                      label: 'GCash Reference Number',
                      value: <span style={{ fontFamily: 'monospace' }}>{recordedPayment.reference_number}</span>,
                    },
                  ]
                : []),
              {
                label: 'Remaining Balance',
                value: <strong>{formatCurrency(recordedPayment.remaining_balance)}</strong>,
              },
              {
                label: 'Collection Date and Time',
                value: formatPaymentTimestamp(recordedPayment.payment_date, recordedPayment.payment_time),
              },
            ]}
          />
          <div className="flex flex-wrap justify-end gap-2 mt-4">
            <button
              className="button secondary"
              type="button"
              onClick={() => navigate(`/collector/customers/${account.id}${contextQuery}`)}
            >
              Back to Customer Detail
            </button>
            {recordedPayment.receipts_id ? (
              <button
                className="button secondary"
                type="button"
                onClick={() => navigate(`/collector/receipts/${recordedPayment.receipts_id}`)}
              >
                Open Official Receipt
              </button>
            ) : null}
            <button
              className="button"
              type="button"
              onClick={() => navigate('/collector/route')}
            >
              Return to Today&apos;s Route
            </button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="page">
      <DeviceQueue rows={devicePayments} />

      <section className="panel content-panel">
        <div className="collection-log-account">
          <div>
            <h3 style={{ margin: 0 }}>{account.customerName}</h3>
            <div className="muted" style={{ marginTop: 4, fontFamily: 'monospace', fontSize: '0.85rem' }}>
              {account.accountNumber}
            </div>
          </div>
          <StatusBadge status={account.status} />
        </div>
        <div className="collection-log-account__meta">
          <div>
            <span className="muted">Outstanding</span>
            <strong>{formatCurrency(outstanding)}</strong>
          </div>
          <div>
            <span className="muted">Days Overdue</span>
            <strong style={{ color: overdueTone.color }}>{overdueTone.label}</strong>
          </div>
          {isInstallment && monthlyAmount > 0 ? (
            <div>
              <span className="muted">Monthly Installment</span>
              <strong>{formatCurrency(monthlyAmount)}</strong>
            </div>
          ) : null}
          {showPeriodDueInAccount ? (
            <div>
              <span className="muted">Amount Due This Period</span>
              <strong>{formatCurrency(amountDuePeriod)}</strong>
            </div>
          ) : null}
        </div>
        {termsError ? (
          <p className="muted" style={{ marginTop: 10, fontSize: '0.85rem' }}>
            Installment terms unavailable: {termsError} Showing outstanding-balance collection only.
          </p>
        ) : null}
      </section>

      <section className="panel form-panel content-panel">
        <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
          <div>
            <h3>Collection Details</h3>
            <p className="muted" style={{ marginTop: 4 }}>
              Accepted payment modes: Cash and GCash.
              {isInstallment
                ? null
                : ' Spot Cash / pay-in-full stops must be collected in full today — partial payment is not allowed.'}
            </p>
          </div>
        </div>

        {isSpotCashFull ? (
          <div
            className="mb-4"
            style={{
              padding: '14px 16px',
              borderRadius: 10,
              border: '1px solid #fcd34d',
              background: '#fffbeb',
            }}
            role="status"
          >
            <div style={{ fontWeight: 700, marginBottom: 4 }}>Spot Cash — full amount only</div>
            <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>
              Collect {formatCurrency(outstanding)} today. If the customer will not pay in full, go back and use
              {' '}Cancel Spot Cash / No Payment — that cancels the sale (same rule as Log a Sale same-day pickup).
            </p>
          </div>
        ) : null}

        <form onSubmit={handleRequestSubmit}>
          <div className="form-group">
            <label>
              Amount Collected<span className="required">*</span>
            </label>

            {isInstallment && outstanding > 0 ? (
              <div className="collection-settlement-cards" role="radiogroup" aria-label="Settlement option">
                {amountDuePeriod > 0 ? (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={formData.settlementMode === 'monthly' && !customAmountOpen}
                    className={`collection-settlement-card${formData.settlementMode === 'monthly' && !customAmountOpen ? ' active' : ''}`}
                    onClick={() => selectSettlement('monthly')}
                  >
                    <p className="collection-settlement-card__title">This month&apos;s installment</p>
                    <p className="collection-settlement-card__amount">{formatCurrency(amountDuePeriod)}</p>
                    <p className="collection-settlement-card__hint">
                      Remaining after: {formatCurrency(monthlyRemainingAfter)}
                    </p>
                  </button>
                ) : null}
                {earlyEligible ? (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={isEarlyMode && !customAmountOpen}
                    className={`collection-settlement-card${isEarlyMode && !customAmountOpen ? ' active' : ''}`}
                    onClick={() => selectSettlement('early_first_month')}
                  >
                    <p className="collection-settlement-card__title">Settle in full</p>
                    <p className="collection-settlement-card__amount">{formatCurrency(earlySettleAmount)}</p>
                    <p className="collection-settlement-card__hint">
                      Save {formatCurrency(earlySavings)} off {formatCurrency(earlyClears)}
                      {earlyWindowLabel ? ` · valid until ${earlyWindowLabel}` : ''}
                    </p>
                    <p className="collection-settlement-card__hint">
                      {earlyRemainingAfter <= 0.009
                        ? 'Settles the whole account.'
                        : 'Clears this installment.'}
                      {' '}Remaining after: {formatCurrency(earlyRemainingAfter)}
                    </p>
                  </button>
                ) : (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={formData.settlementMode === 'remaining' && !customAmountOpen}
                    className={`collection-settlement-card${formData.settlementMode === 'remaining' && !customAmountOpen ? ' active' : ''}`}
                    onClick={() => selectSettlement('remaining')}
                  >
                    <p className="collection-settlement-card__title">Pay remaining balance</p>
                    <p className="collection-settlement-card__amount">{formatCurrency(outstanding)}</p>
                    <p className="collection-settlement-card__hint">Remaining after: {formatCurrency(0)}</p>
                  </button>
                )}
              </div>
            ) : null}

            {!isInstallment && outstanding > 0 && !isSpotCashFull ? (
              <div className="collection-settlement-cards" role="radiogroup" aria-label="Settlement option">
                <button
                  type="button"
                  role="radio"
                  aria-checked={formData.settlementMode === 'remaining' && !customAmountOpen}
                  className={`collection-settlement-card${formData.settlementMode === 'remaining' && !customAmountOpen ? ' active' : ''}`}
                  onClick={() => selectSettlement('remaining')}
                >
                  <p className="collection-settlement-card__title">Collect full balance</p>
                  <p className="collection-settlement-card__amount">{formatCurrency(outstanding)}</p>
                  <p className="collection-settlement-card__hint">Remaining after: {formatCurrency(0)}</p>
                </button>
              </div>
            ) : null}

            {!isSpotCashFull ? (
              <button
                type="button"
                className="collection-log-custom-amount-toggle"
                onClick={() => {
                  setCustomAmountOpen(true);
                  setFormData((prev) => ({
                    ...prev,
                    settlementMode: prev.settlementMode === 'early_first_month' ? 'monthly' : prev.settlementMode,
                  }));
                }}
              >
                Different amount?
              </button>
            ) : null}

            {(customAmountOpen || isSpotCashFull || (!isInstallment && outstanding <= 0)) ? (
              <input
                ref={amountInputRef}
                type="text"
                inputMode="decimal"
                placeholder="Enter amount collected"
                value={formData.amountCollected}
                disabled={isEarlyMode || isSpotCashFull}
                readOnly={isSpotCashFull}
                onChange={(e) => handleChange('amountCollected', e.target.value)}
                aria-label="Amount collected"
              />
            ) : null}
            {errors.amountCollected ? <p className="form-error">{errors.amountCollected}</p> : null}
            {isSpotCashFull ? (
              <p className="muted" style={{ marginTop: 6, fontSize: '0.82rem' }}>
                Amount is locked to the full Spot Cash balance.
              </p>
            ) : null}
            {belowMonthly && !isEarlyMode && customAmountOpen ? (
              <p className="muted" style={{ marginTop: 6, fontSize: '0.82rem', color: 'var(--palette-warning, #b45309)' }}>
                Below this month’s installment ({formatCurrency(monthlyAmount)}).
              </p>
            ) : null}
          </div>

          <div
            className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4"
            style={{
              padding: '12px 14px',
              background: 'var(--surface-2)',
              borderRadius: 8,
              border: '1px solid var(--surface-3)',
            }}
          >
            <div>
              <div className="muted" style={{ fontSize: '0.78rem' }}>Outstanding</div>
              <div style={{ fontWeight: 700 }}>{formatCurrency(outstanding)}</div>
            </div>
            <div>
              <div className="muted" style={{ fontSize: '0.78rem' }}>Collected</div>
              <div style={{ fontWeight: 700 }}>{formatCurrency(enteredAmount)}</div>
            </div>
            <div>
              <div className="muted" style={{ fontSize: '0.78rem' }}>Remaining</div>
              <div style={{ fontWeight: 700 }}>{formatCurrency(remainingBalance)}</div>
            </div>
          </div>

          <div className="field-report-filter-row">
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>
                Payment Method<span className="required">*</span>
              </label>
              <select
                className="filter-select"
                value={formData.paymentMethod}
                onChange={(e) => handleChange('paymentMethod', e.target.value)}
              >
                {paymentMethods.map((opt) => (
                  <option key={opt} value={opt}>{opt}</option>
                ))}
              </select>
              {errors.paymentMethod ? <p className="form-error">{errors.paymentMethod}</p> : null}
            </div>

            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Collection Date and Time</label>
              <input type="text" value={collectionTimeDisplay} disabled />
            </div>
          </div>

          {isGCash ? (
            <div style={{ marginTop: 14 }}>
              {gcashSettingsLoading ? (
                <p className="muted">Loading branch GCash details…</p>
              ) : gcashReady ? (
                <GCashSpotCashPanel
                  settings={gcashSettings}
                  loading={false}
                  amountDue={enteredAmount > 0 ? enteredAmount : amountDuePeriod}
                  reference={formData.gcashReference}
                  paymentProof={formData.gcashPaymentProof}
                  disabled={submitting}
                  error={errors.gcashReference}
                  proofError={errors.gcashPaymentProof}
                  onReferenceChange={(value) => handleChange('gcashReference', value)}
                  onPaymentProofChange={(value, proofErr) => {
                    handleChange('gcashPaymentProof', value || '');
                    setErrors((prev) => ({
                      ...prev,
                      gcashPaymentProof: proofErr || undefined,
                    }));
                  }}
                />
              ) : (
                <div className="log-sale-gcash-panel log-sale-gcash-panel--empty" role="alert">
                  <strong>GCash unavailable for this branch</strong>
                  <p className="muted" style={{ margin: '6px 0 0' }}>
                    {gcashSettingsError
                      || 'Ask your Branch Manager to upload the branch GCash QR under Settings. Use Cash until then.'}
                  </p>
                </div>
              )}
            </div>
          ) : null}

          {needsSpotCashLateNote ? (
            <div style={{ marginTop: 14, padding: '12px 14px', borderRadius: 10, border: '1px solid #fcd34d', background: '#fffbeb' }}>
              <div style={{ fontWeight: 700, marginBottom: 6 }}>Staff delay note (required)</div>
              <p className="muted" style={{ margin: '0 0 8px', fontSize: '0.82rem' }}>
                This Spot Cash pickup was missed on the ops side. The 30% discount stays; collect the full discounted amount and document why it was late.
              </p>
              <label className="form-group">
                <span>Late reason</span>
                <select
                  className="filter-select"
                  value={formData.lateReason}
                  onChange={(e) => handleChange('lateReason', e.target.value)}
                >
                  <option value="">Select reason</option>
                  <option value="not_assigned">Not assigned</option>
                  <option value="collector_unavailable">Collector unavailable</option>
                  <option value="route_overload">Route overload</option>
                  <option value="other">Other</option>
                </select>
                {errors.lateReason ? <p className="form-error">{errors.lateReason}</p> : null}
              </label>
              <label className="form-group">
                <span>Note</span>
                <textarea
                  className="filter-input"
                  rows={2}
                  value={formData.lateNote}
                  onChange={(e) => handleChange('lateNote', e.target.value)}
                  placeholder="Why collection is after the original pickup day"
                />
                {errors.lateNote ? <p className="form-error">{errors.lateNote}</p> : null}
              </label>
            </div>
          ) : null}

          <div className="form-group" style={{ marginTop: 14 }}>
            <label>Remarks (Optional)</label>
            <textarea
              rows={3}
              placeholder="Optional remarks about this collection..."
              value={formData.notes}
              onChange={(e) => handleChange('notes', e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="toggle-label">
              <input
                type="checkbox"
                checked={Boolean(formData.generateReceipt)}
                onChange={(e) => handleChange('generateReceipt', e.target.checked)}
              />
              Generate official digital receipt
            </label>
          </div>

          <div className="collection-log-sticky-actions">
            <button
              className="button secondary"
              type="button"
              style={{ minHeight: 44 }}
              onClick={() => navigate(`/collector/customers/${account.id}${contextQuery}`)}
            >
              Cancel
            </button>
            <button
              className="button"
              type="submit"
              style={{ minHeight: 44 }}
              disabled={!canSubmit}
            >
              {submitting ? 'Saving…' : 'Review & Save Collection'}
            </button>
          </div>
        </form>
      </section>

      {confirmOpen ? (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-collection-title"
          onClick={() => !submitting && setConfirmOpen(false)}
        >
          <div className="modal-content" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <h3 id="confirm-collection-title" style={{ marginTop: 0 }}>Confirm Collection</h3>
            <p className="muted" style={{ marginBottom: 14 }}>
              Please verify the payment details before saving this transaction.
            </p>
            <DetailRowsTable
              rows={[
                { label: 'Customer', value: account.customerName },
                { label: 'Account Reference', value: account.accountNumber },
                { label: 'Outstanding Balance', value: formatCurrency(outstanding) },
                ...(isInstallment
                  ? [{ label: 'Monthly Due', value: formatCurrency(amountDuePeriod) }]
                  : []),
                ...(isEarlyMode
                  ? [
                    { label: 'Settlement', value: 'Settle in full (early)' },
                    { label: 'Cash to collect', value: <strong>{formatCurrency(earlySettleAmount)}</strong> },
                    {
                      label: 'Savings',
                      value: `${formatCurrency(earlySavings)} off ${formatCurrency(earlyClears)}`,
                    },
                  ]
                  : [{
                    label: 'Amount Collected',
                    value: <strong>{formatCurrency(enteredAmount)}</strong>,
                  }]),
                { label: 'Payment Method', value: formData.paymentMethod },
                ...(isGCash
                  ? [{ label: 'GCash Reference', value: formData.gcashReference.trim() }]
                  : []),
                {
                  label: 'Remaining Balance',
                  value: <strong>{formatCurrency(remainingBalance)}</strong>,
                },
                { label: 'Date & Time', value: collectionTimeDisplay },
              ]}
            />
            {isGCash && formData.gcashPaymentProof ? (
              <div style={{ marginTop: 12 }}>
                <div className="muted" style={{ fontSize: '0.78rem', marginBottom: 6 }}>GCash proof</div>
                <img
                  src={formData.gcashPaymentProof}
                  alt="GCash payment proof"
                  style={{
                    maxWidth: '100%',
                    maxHeight: 160,
                    borderRadius: 8,
                    border: '1px solid var(--surface-3)',
                    objectFit: 'cover',
                  }}
                />
              </div>
            ) : null}
            <div className="modal-actions" style={{ marginTop: 16 }}>
              <button
                className="button secondary"
                type="button"
                disabled={submitting}
                onClick={() => setConfirmOpen(false)}
              >
                Back to Edit
              </button>
              <button
                className="button"
                type="button"
                disabled={submitting}
                onClick={handleConfirmAndSave}
              >
                {submitting ? 'Recording…' : 'Confirm & Save Payment'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
function CIFormPage({
  accountId,
  parentContext,
  navigate,
}) {
  const contextQuery = parentContext ? `?from=${parentContext}` : '';
  useEffect(() => {
    navigate(accountId ? `/collector/customers/${accountId}${contextQuery}` : '/collector/route');
  }, [accountId, contextQuery, navigate]);
  return <LoadingState message="Redirecting..." />;
}

function NotificationsPage({
  navigate,
  showToast
}) {
  return (
    <NotificationsInbox
      showToast={showToast}
      navigate={navigate}
      roleKey="collector"
      resolveRelatedPath={(n) => resolveCollectorNotificationPath(n)}
    />
  );
}
function ProfilePage({
  showToast
}) {
  return <AccountProfilePanel
    showToast={showToast}
    title="Collector profile"
    settings={<SettingsPage embedded showToast={showToast} />}
  />;
}
function AvailabilityPage({ showToast }) {
  const [unavailability, setUnavailability] = useState([]);
  const [loading, setLoading] = useState(true);
  const [unavailBusy, setUnavailBusy] = useState(false);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [cancelRow, setCancelRow] = useState(null);
  const [unavailForm, setUnavailForm] = useState({
    start_date: manilaDateInputValue(),
    end_date: manilaDateInputValue(),
    reason: '',
  });

  const refreshUnavailability = async () => {
    const res = await fetchMyUnavailability();
    setUnavailability(res.success ? (res.data || []) : []);
  };

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      const res = await fetchMyUnavailability();
      if (cancelled) return;
      setUnavailability(res.success ? (res.data || []) : []);
      if (!res.success) showToast?.(res.message || 'Failed to load availability.', 'error');
      setLoading(false);
    }
    load();
    return () => { cancelled = true; };
  }, [showToast]);

  const openSubmitConfirm = (e) => {
    e.preventDefault();
    if (!unavailForm.start_date) {
      showToast?.('Select a start date.', 'error');
      return;
    }
    if (!(unavailForm.end_date || unavailForm.start_date)) {
      showToast?.('Select an end date.', 'error');
      return;
    }
    if (!String(unavailForm.reason || '').trim()) {
      showToast?.('Enter a reason for your request.', 'error');
      return;
    }
    if ((unavailForm.end_date || unavailForm.start_date) < unavailForm.start_date) {
      showToast?.('End date must be on or after the start date.', 'error');
      return;
    }
    setSubmitOpen(true);
  };

  const submitUnavailability = async () => {
    setUnavailBusy(true);
    const res = await submitMyUnavailability({
      start_date: unavailForm.start_date,
      end_date: unavailForm.end_date || unavailForm.start_date,
      reason: String(unavailForm.reason || '').trim(),
    });
    setUnavailBusy(false);
    if (res.success) {
      showToast?.(res.message || 'Unavailability submitted.', 'success');
      setSubmitOpen(false);
      setUnavailForm({
        start_date: manilaDateInputValue(),
        end_date: manilaDateInputValue(),
        reason: '',
      });
      await refreshUnavailability();
    } else {
      showToast?.(res.message || 'Could not submit unavailability.', 'error');
    }
  };

  const cancelUnavailability = async () => {
    if (!cancelRow) return;
    setUnavailBusy(true);
    const res = await cancelMyUnavailability(cancelRow.unavailability_id);
    setUnavailBusy(false);
    if (res.success) {
      showToast?.(res.message || 'Request cancelled.', 'success');
      setCancelRow(null);
      await refreshUnavailability();
    } else {
      showToast?.(res.message || 'Could not cancel.', 'error');
    }
  };

  if (loading) return <LoadingState message="Loading availability..." />;

  const endDate = unavailForm.end_date || unavailForm.start_date;

  return (
    <div className="page">
      <section className="panel content-panel mb-4">
        <div className="list-section-header">
          <div>
            <h3 style={{ margin: 0 }}>My Availability</h3>
            <p className="muted" style={{ marginTop: 4, marginBottom: 0 }}>
              Request days you cannot work. Your Branch Manager confirms or rejects the request
              and can assign temporary cover for your book. This does not change Primary Collector ownership.
            </p>
          </div>
        </div>

        <form onSubmit={openSubmitConfirm} className="flex flex-wrap gap-3 items-end">
          <label className="flex flex-col gap-1 text-sm">
            From
            <input
              type="date"
              className="input"
              value={unavailForm.start_date}
              onChange={(e) => setUnavailForm((p) => ({ ...p, start_date: e.target.value }))}
              required
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            To
            <input
              type="date"
              className="input"
              value={unavailForm.end_date}
              onChange={(e) => setUnavailForm((p) => ({ ...p, end_date: e.target.value }))}
              required
            />
          </label>
          <label className="flex flex-col gap-1 text-sm" style={{ minWidth: 240, flex: 1 }}>
            Reason
            <input
              className="input"
              value={unavailForm.reason}
              onChange={(e) => setUnavailForm((p) => ({ ...p, reason: e.target.value }))}
              placeholder="e.g. Leave, medical, training"
              required
            />
          </label>
          <button className="button" type="submit" disabled={unavailBusy}>
            Review &amp; submit
          </button>
        </form>
      </section>

      <section className="panel content-panel">
        <div className="list-section-header">
          <div>
            <h3 style={{ margin: 0 }}>Request history</h3>
            <p className="muted" style={{ marginTop: 4, marginBottom: 0 }}>
              Open requests and recent decisions (including rejections).
            </p>
          </div>
        </div>

        {unavailability.length ? (
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>From</th>
                  <th>To</th>
                  <th>Reason</th>
                  <th>Status</th>
                  <th>BM notes</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {unavailability.map((row) => (
                  <tr key={row.unavailability_id}>
                    <td>{formatDisplayDate(row.start_date)}</td>
                    <td>{formatDisplayDate(row.end_date)}</td>
                    <td>{row.reason || '—'}</td>
                    <td><StatusBadge status={row.status} /></td>
                    <td>
                      {row.status === 'Rejected' && row.review_notes
                        ? row.review_notes
                        : row.review_notes || '—'}
                    </td>
                    <td className="table-actions">
                      {row.status === 'Requested' ? (
                        <button
                          className="button ghost"
                          type="button"
                          disabled={unavailBusy}
                          onClick={() => setCancelRow(row)}
                        >
                          Cancel request
                        </button>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            title="No unavailability requests yet"
            description="Submit dates above when you will not be available for collection work."
          />
        )}
      </section>

      <ConfirmModal
        open={submitOpen}
        title="Submit unavailability request"
        description="Your Branch Manager will review this request before it takes effect."
        details={[
          { label: 'From', value: formatDisplayDate(unavailForm.start_date) },
          { label: 'To', value: formatDisplayDate(endDate) },
          { label: 'Reason', value: String(unavailForm.reason || '').trim() || '—', fullWidth: true },
        ]}
        confirmLabel="Submit request"
        busy={unavailBusy}
        onConfirm={submitUnavailability}
        onCancel={() => !unavailBusy && setSubmitOpen(false)}
      />

      <ConfirmModal
        open={Boolean(cancelRow)}
        title="Cancel unavailability request"
        description="Withdraw this request before your Branch Manager confirms it."
        details={cancelRow ? [
          { label: 'From', value: formatDisplayDate(cancelRow.start_date) },
          { label: 'To', value: formatDisplayDate(cancelRow.end_date) },
          { label: 'Reason', value: cancelRow.reason || '—', fullWidth: true },
        ] : []}
        confirmLabel="Cancel request"
        confirmTone="danger"
        busy={unavailBusy}
        onConfirm={cancelUnavailability}
        onCancel={() => !unavailBusy && setCancelRow(null)}
      />
    </div>
  );
}

function SettingsPage({
  showToast,
  embedded = false,
}) {
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const refreshPending = async () => {
    const rows = await loadWaiting('collection_payment');
    const reports = await loadWaiting('field_activity_reports');
    setPendingCount(rows.length + reports.length);
  };
  useEffect(() => {
    refreshPending().catch(() => setPendingCount(0));
  }, []);
  const syncNow = async () => {
    setSyncing(true);
    const result = await flushOfflineQueue({ manual: true });
    await refreshPending();
    setSyncing(false);
    const synced = (result.results || []).filter((row) => row.syncStatus === 'Synced').length;
    const failed = (result.results || []).filter((row) => row.syncStatus === 'Failed').length;
    if (result.skipped) {
      showToast('Sync waits until you are online and signed in.', 'error');
      return;
    }
    if (!synced && !failed) {
      showToast('No collections or field reports are waiting on this device.', 'success');
      return;
    }
    showToast(
      failed ? `${synced} synced. ${failed} still need attention.` : `${synced} record${synced === 1 ? '' : 's'} synced.`,
      failed ? 'error' : 'success'
    );
  };
  return (
    <UserSettingsPanel embedded={embedded} role="collector" showToast={showToast}>
      <p className="muted">{pendingCount} record{pendingCount === 1 ? '' : 's'} waiting on this device.</p>
      <div className="settings-link-row">
        <button className="button" type="button" onClick={syncNow} disabled={syncing}>{syncing ? 'Syncing…' : 'Sync now'}</button>
      </div>
    </UserSettingsPanel>
  );
}
export function CollectorPageBody({
  page,
  navigate,
  showToast
}) {
  if (!page) {
    return <EmptyState title="Page not found" description="This route is not available. Use the sidebar to open a supported screen." />;
  }
  const props = {
    accountId: page.params?.accountId,
    receiptId: page.params?.receiptId,
    paymentId: page.params?.paymentId,
    parentContext: page.parentContext,
    navigate,
    showToast
  };
  switch (page.pageType) {
    case 'dashboard':
      return <DashboardPage {...props} />;
    case 'availability':
      return <AvailabilityPage {...props} />;
    case 'settings':
      return <SettingsPage {...props} />;
    case 'routeList':
    case 'routeMap':
    case 'routeSummary':
      return <RoutePage pageType={page.pageType} {...props} />;
    case 'accounts':
      return <AccountsPage {...props} />;
    case 'customerMap':
      return <CustomerMapPage {...props} />;
    case 'accountDetail':
      return <AccountDetailPage {...props} />;
    case 'collectionLog':
      return <CollectionLogPage {...props} />;
    case 'receiptsRedirect':
      return <ReceiptsRedirectPage {...props} />;
    case 'digitalReceipt':
      return <DigitalReceiptPage receiptId={page.params?.receiptId} {...props} />;
    case 'ciForm':
      return <CIFormPage {...props} />;
    case 'history':
      return <CollectionHistoryPage {...props} />;
    case 'fieldActivityReports':
      return <FieldActivityReportsPage {...props} />;
    case 'fieldActivityReportDetail':
      return (
        <FieldActivityReportDetailPage
          reportId={page.params?.reportId}
          visitId={page.params?.visitId}
          {...props}
        />
      );
    case 'collectionPaymentDetail':
      return <CollectionPaymentDetailPage paymentId={page.params?.paymentId} {...props} />;
    case 'notifications':
      return <NotificationsPage {...props} />;
    case 'profile':
      return <ProfilePage {...props} />;
    default:
      return <EmptyState title="Page not found" description="This screen is not configured yet." />;
  }
}