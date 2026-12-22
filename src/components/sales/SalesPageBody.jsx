import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Pagination } from '../shared/Pagination';
import { usePagination, useServerPagination, DEFAULT_PAGE_SIZE } from '../../hooks/usePagination';
import {
  fetchFieldVisits,
  fetchFieldVisitById,
  fetchInvoices,
  fetchSalesAuditLogs,
  fetchSalesDashboard,
  previewSalesVisitsRoute,
  updateFieldVisit,
} from '../../api/salesService';
import { SalesPurchaseRequestsPage } from './SalesPurchaseRequestsPage';
import { openExternalNavigation } from '../../utils/mapsNavigation';
import {
  fetchNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  mapNotificationRow,
  resolveNotificationNavForRole,
} from '../../api/notificationService.js';
import { useSelectedNotificationFlash } from '../../hooks/useNotificationHighlight.js';
import { navigateWithHighlight } from '../../utils/notificationHighlight.js';
import { getCurrentUser } from '../../api/authService.js';
import { listOfflineRecords } from '../../offline/db.js';
import { DeviceQueue, loadWaiting } from '../../offline/DeviceQueue.jsx';
import { flushOfflineQueue } from '../../offline/flushQueue.js';
import { isSalesGpsEnabled } from '../../settings/preferences.js';
import { UserSettingsPanel } from '../shared/UserSettingsPanel';
import { AccountProfilePanel } from '../shared/AccountProfilePanel';
import apiClient from '../../api/apiClient.js';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime } from '../../utils/formatters.js';
import {
  FIELD_VISIT_STATUSES,
  isActiveFieldVisitStatus,
  isClosedFieldVisitStatus,
} from '../../utils/fieldVisitStatuses.js';
import { InvoiceDetailsPage } from './InvoiceDetailsPage';
import { InvoiceModal } from './InvoiceModal';
import { LogSalePage } from './LogSalePage';
import { AreaAssignmentDetailPage, SchedulePage } from './SalesAreaSchedule';
import { FieldActivityReportDetailPage, FieldActivityReportsPage } from './SalesFieldReports';
import { CustomerDetailPage, CustomersPage } from './SalesCustomers';
import { CustomerFormPage } from './CustomerRegistrationForm';
import {
  SalesCreditReviewDetailPage,
  SalesCreditReviewRequestPage,
  SalesCreditReviewsPage,
} from './CreditReviewsPages';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatsGrid } from '../shared/StatsGrid';
import { StatusBadge } from '../StatusBadge';
import LeafletMap from '../common/LeafletMap';
import { CreditHistoryListPage, CreditHistoryDetailPage } from '../shared/CreditHistoryPages';
import { useI18n } from '../../i18n/I18nProvider.jsx';

function OfflineBanner() {
  return null;
}
function manilaTodayIso() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function salesGreetingKey() {
  const hour = Number(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Manila',
    hour: 'numeric',
    hour12: false,
  }).format(new Date()));
  if (hour < 12) return 'sales.greeting.morning';
  if (hour < 18) return 'sales.greeting.afternoon';
  return 'sales.greeting.evening';
}

/** Lightweight CSS ring — no chart library cost on the fold. */
function AreaProgressRing({ completed = 0, total = 0, ariaLabel }) {
  const safeTotal = Number(total) || 0;
  const safeDone = Number(completed) || 0;
  const pct = safeTotal > 0 ? Math.min(100, Math.round((safeDone / safeTotal) * 100)) : 0;
  return (
    <div
      className="sa-area-ring"
      style={{ '--sa-ring-pct': `${pct}` }}
      role="img"
      aria-label={ariaLabel}
    >
      <div className="sa-area-ring-inner">
        <strong>{safeDone}/{safeTotal || 0}</strong>
        <span>{pct}%</span>
      </div>
    </div>
  );
}

function DashboardPage({
  navigate,
}) {
  const { t, tn, tu } = useI18n();
  const greeting = t(salesGreetingKey());
  const currentUser = getCurrentUser();
  const todayIso = manilaTodayIso();
  const todayLabel = formatDisplayDate(todayIso);
  const [dashboard, setDashboard] = useState(null);
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function load() {
      setLoading(true);
      const [dashRes, notifRes] = await Promise.all([fetchSalesDashboard(), fetchNotifications()]);
      if (dashRes.success) setDashboard(dashRes.data);
      if (notifRes.success) {
        setNotifications((notifRes.data || []).map((row) => mapNotificationRow(row, {
          opsBase: '/sales',
          orgBase: '/sales',
          roleKey: 'sales',
        })));
      }
      setLoading(false);
    }
    load();
  }, []);

  const summary = dashboard?.summary || {};
  const analytics = dashboard?.analytics || {};
  const assignments = dashboard?.todayAssignments || [];
  const creditAttention = dashboard?.creditReviewsNeedingAttention || [];
  const recentSales = (dashboard?.recentSales || []).slice(0, 6);
  const areasAssigned = summary.areasAssignedToday ?? summary.accountsToVisit ?? 0;
  const areasCompleted = summary.areasCompletedToday ?? summary.completedVisits ?? 0;
  const pendingCredits = summary.creditInvestigationsPending ?? 0;
  const salesLogged = summary.salesLogged ?? 0;
  const dailyRevenue = Number(analytics.dailyRevenue || 0);
  const weeklyRevenue = Number(analytics.weeklyRevenue || 0);
  const monthlyRevenue = Number(analytics.monthlyRevenue || 0);
  const agentName = currentUser?.fullName || 'Sales Agent';
  const historyTodayPath = `/sales/history?start_date=${todayIso}&end_date=${todayIso}`;
  const firstCredit = creditAttention[0] || null;
  const unreadNotifications = notifications
    .filter((n) => n.status !== 'Read' && !n.read)
    .slice(0, 5);
  const unreadCount = unreadNotifications.length;

  const transactionLabel = t(
    salesLogged === 1 ? 'sales.kpi.transactionOne' : 'sales.kpi.transactionMany',
    { count: salesLogged },
  );
  const salePeriodLabel = (count) => t(
    count === 1 ? 'sales.period.saleOne' : 'sales.period.saleMany',
    { count },
  );
  const areaProgressAria = t('sales.aria.areaProgress', {
    done: areasCompleted,
    total: areasAssigned,
    percent: areasAssigned > 0 ? Math.min(100, Math.round((areasCompleted / areasAssigned) * 100)) : 0,
  });

  if (loading) return <LoadingState message={tu('Loading dashboard…')} />;

  return (
    <div className="page sa-dashboard">
      <OfflineBanner />

      <section className="panel dashboard-greeting">
        <div className="dashboard-greeting-main">
          <p className="dashboard-eyebrow">{greeting}</p>
          <h2>{agentName}</h2>
          <p className="muted">{todayLabel} · {t('sales.workspaceSubtitle')}</p>
        </div>
      </section>

      {firstCredit ? (
        <button
          type="button"
          className="sa-alert-banner sa-alert-banner--credit"
          onClick={() => navigate(`/sales/credit-investigations/${firstCredit.id}`)}
        >
          <span className="sa-alert-banner-copy">
            <strong>{t('sales.creditBanner.title')}</strong>
            <span className="muted">
              {firstCredit.customerName}
              {firstCredit.reason ? ` · ${firstCredit.reason}` : ''}
              {creditAttention.length > 1 ? ` · ${t('sales.creditBanner.more', { count: creditAttention.length - 1 })}` : ''}
            </span>
          </span>
          <StatusBadge status={firstCredit.status === 'Revision Requested' ? 'Needs BM' : firstCredit.status} />
        </button>
      ) : null}

      <div className="sa-glance-kpis sa-glance-kpis--four">
        <button
          type="button"
          className="sa-kpi-card sa-kpi-card--areas"
          onClick={() => navigate('/sales/schedule')}
          title={t('sales.title.openSchedule')}
        >
          <AreaProgressRing completed={areasCompleted} total={areasAssigned} ariaLabel={areaProgressAria} />
          <div className="sa-kpi-copy">
            <span className="sa-kpi-label">{t('sales.kpi.areasToday')}</span>
            <strong className="sa-kpi-value">
              {t('sales.kpi.areasDoneLeft', {
                done: areasCompleted,
                left: Math.max(0, areasAssigned - areasCompleted),
              })}
            </strong>
          </div>
        </button>

        <button
          type="button"
          className="sa-kpi-card"
          onClick={() => navigate(historyTodayPath)}
          title={t('sales.title.openTodaysHistory')}
        >
          <div className="sa-kpi-copy">
            <span className="sa-kpi-label">{t('sales.kpi.todaysSales')}</span>
            <strong className="sa-kpi-value">{transactionLabel}</strong>
            <span className="sa-kpi-sub">{formatCurrency(dailyRevenue)}</span>
          </div>
        </button>

        <button
          type="button"
          className="sa-kpi-card"
          onClick={() => navigate('/sales/history')}
          title={t('sales.title.openHistory')}
        >
          <div className="sa-kpi-copy">
            <span className="sa-kpi-label">{t('sales.kpi.thisWeek')}</span>
            <strong className="sa-kpi-value kpi-money">{formatCurrency(weeklyRevenue)}</strong>
            <span className="sa-kpi-sub">{t('sales.kpi.monthToDate', { amount: formatCurrency(monthlyRevenue) })}</span>
          </div>
        </button>

        <button
          type="button"
          className="sa-kpi-card"
          onClick={() => navigate('/sales/credit-investigations')}
          title={t('sales.title.creditReviews')}
        >
          <div className="sa-kpi-copy">
            <span className="sa-kpi-label">{t('sales.kpi.creditReviews')}</span>
            <strong className="sa-kpi-value">{pendingCredits}</strong>
            <span className="sa-kpi-sub">
              {creditAttention.length
                ? t('sales.kpi.needAttention', { count: creditAttention.length })
                : t('sales.kpi.pendingBm')}
            </span>
          </div>
        </button>
      </div>

      <section className="panel content-panel sa-period-panel">
        <div className="panel-section-header">
          <div>
            <h3>{t('sales.performance.title')}</h3>
            <p className="list-section-subtitle">{t('sales.performance.subtitle')}</p>
          </div>
        </div>
        <div className="sa-period-grid">
          <button type="button" className="sa-period-card" onClick={() => navigate(historyTodayPath)}>
            <span className="muted">{t('sales.period.today')}</span>
            <strong>{formatCurrency(dailyRevenue)}</strong>
            <span className="sa-kpi-sub">{salePeriodLabel(salesLogged)}</span>
          </button>
          <button type="button" className="sa-period-card" onClick={() => navigate('/sales/history')}>
            <span className="muted">{t('sales.period.last7')}</span>
            <strong>{formatCurrency(weeklyRevenue)}</strong>
            <span className="sa-kpi-sub">{t('sales.period.includingToday')}</span>
          </button>
          <button type="button" className="sa-period-card" onClick={() => navigate('/sales/history')}>
            <span className="muted">{t('sales.period.thisMonth')}</span>
            <strong>{formatCurrency(monthlyRevenue)}</strong>
            <span className="sa-kpi-sub">{t('sales.period.monthToDate')}</span>
          </button>
        </div>
      </section>

      <div className="sa-review-grid sa-review-grid--practical">
        <section className="panel content-panel sa-review-feed">
          <div className="dashboard-panel-heading">
            <div>
              <h3>{t('sales.recent.title')}</h3>
              <p className="list-section-subtitle">{t('sales.recent.subtitle')}</p>
            </div>
            <button className="button secondary" type="button" onClick={() => navigate('/sales/history')}>
              {tn('Sales History')}
            </button>
          </div>
          {recentSales.length ? (
            <ul className="widget-list">
              {recentSales.map((sale) => (
                <li
                  key={sale.id || sale.invoiceNumber}
                  className="clickable-row"
                  style={{ cursor: 'pointer' }}
                  onClick={() => {
                    if (!sale.invoiceNumber) return;
                    navigate(`/sales/invoices/${encodeURIComponent(sale.invoiceNumber)}`);
                  }}
                >
                  <div>
                    <strong>{sale.customerName}</strong>
                    <span className="muted">
                      {sale.invoiceNumber || 'Invoice'} · {formatDisplayDate(sale.date)}
                    </span>
                  </div>
                  <div className="sa-recent-sale-meta">
                    <StatusBadge status={sale.status} />
                    <strong>{formatCurrency(sale.totalAmount)}</strong>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              title={t('sales.empty.noRecentSales')}
              description={t('sales.empty.logSaleHint')}
              actionLabel={tn('Log a Sale')}
              onAction={() => navigate('/sales/log-sale')}
            />
          )}
        </section>

        <section className="panel content-panel sa-act-panel">
          <div className="panel-section-header sa-act-header">
            <div>
              <h3>{t('sales.assignments.title')}</h3>
              <p className="list-section-subtitle">{t('sales.assignments.subtitle')}</p>
            </div>
            <div className="dashboard-actions sa-act-actions">
              <button className="button" type="button" onClick={() => navigate('/sales/log-sale')}>
                {tn('Log a Sale')}
              </button>
              <button className="button secondary" type="button" onClick={() => navigate('/sales/schedule')}>
                {t('sales.cta.schedule')}
              </button>
              <button
                className="button ghost"
                type="button"
                onClick={() => navigate('/sales/customers')}
                title={tn('Customers')}
              >
                {tn('Customers')}
              </button>
            </div>
          </div>

          {assignments.length ? (
            <ul className="widget-list">
              {assignments.slice(0, 5).map((assignment) => (
                <li key={assignment.assignmentId}>
                  <div>
                    <strong>{assignment.areaName || 'Area'}</strong>
                    <span className="muted">
                      {formatDisplayDate(assignment.workDate)}
                      {assignment.coverageNotes ? ` · ${assignment.coverageNotes}` : ''}
                    </span>
                  </div>
                  <div className="sa-assignment-actions">
                    <StatusBadge status={assignment.status} />
                    <button
                      className="button ghost"
                      type="button"
                      onClick={() => navigate(`/sales/schedule/${assignment.assignmentId}`)}
                    >
                      {t('sales.assignments.openArea')}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              title={tu('No area assigned for today')}
              description={tu('Ask your Branch Head to assign today’s schedule.')}
            />
          )}
        </section>
      </div>
    </div>
  );
}
function VisitLogPage({
  visitId,
  parentContext,
  navigate,
  showToast
}) {
  const [visit, setVisit] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [updating, setUpdating] = useState(false);
  const [draftStatus, setDraftStatus] = useState('Pending Visit');
  const [draftRemarks, setDraftRemarks] = useState('');
  const [draftOutcome, setDraftOutcome] = useState('');

  useEffect(() => {
    async function load() {
      if (!visitId) {
        setError('No visit id provided.');
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      const res = await fetchFieldVisitById(visitId);
      if (res.success && res.data) {
        setVisit(res.data);
        setDraftStatus(res.data.status || 'Pending Visit');
        setDraftRemarks(res.data.visit_remarks || '');
        setDraftOutcome(res.data.visit_outcome || '');
      } else {
        setError(res.message || 'Field visit not found.');
        if (showToast) showToast(res.message || 'Field visit not found.', 'error');
      }
      setLoading(false);
    }
    load();
  }, [visitId, showToast]);

  const handleSaveProgress = async () => {
    if (!visit) return;
    if (isClosedFieldVisitStatus(draftStatus) && !String(draftRemarks || '').trim() && !String(draftOutcome || '').trim()) {
      showToast('Add remarks or an outcome before closing this visit.', 'error');
      return;
    }
    setUpdating(true);
    const res = await updateFieldVisit(visitId, {
      status: draftStatus,
      visit_remarks: draftRemarks,
      visit_outcome: draftOutcome || null,
    });
    if (res.success && res.data) {
      setVisit(res.data);
      setDraftStatus(res.data.status || draftStatus);
      setDraftRemarks(res.data.visit_remarks || '');
      setDraftOutcome(res.data.visit_outcome || '');
      showToast('Visit progress saved.', 'success');
    } else {
      showToast(res.message || 'Failed to update visit.', 'error');
    }
    setUpdating(false);
  };

  if (loading) return <LoadingState message="Loading field visit..." />;
  if (error) {
    return <EmptyState title="Visit not found" description={error} actionLabel="Back to Field Visits" onAction={() => navigate('/sales/route-tracking')} />;
  }
  const customerName = visit.customer_name || `${visit.first_name || ''} ${visit.last_name || ''}`.trim() || '—';
  const closed = isClosedFieldVisitStatus(visit.status);
  return <div className="page">
      <section className="panel content-panel">
        <div className="panel-section-header">
          <h3>Field Visit Record</h3>
          <p className="muted">Visit ID: {visit.visit_id}</p>
        </div>
        <StatsGrid stats={[{
        label: 'Visit ID',
        value: String(visit.visit_id)
      }, {
        label: 'Visit Type',
        value: visit.visit_type || '—'
      }, {
        label: 'Scheduled Date',
        value: formatDisplayDate(visit.scheduled_date)
      }, {
        label: 'Status',
        value: <StatusBadge status={visit.status} />
      }, {
        label: 'Customer',
        value: customerName
      }, {
        label: 'Visited At',
        value: visit.visited_at ? formatDisplayDateTime(visit.visited_at) : '—'
      }]} />
      </section>

      <section className="panel content-panel">
        <div className="panel-section-header">
          <h3>Update visit progress</h3>
          <p className="muted">Closed statuses need remarks or an outcome. Visits are not marked done without a recorded result.</p>
        </div>
        <div className="account-detail-grid two-up">
          <label className="field-block">
            <span className="field-label">Visit status</span>
            <select
              className="filter-select"
              value={draftStatus}
              onChange={(e) => setDraftStatus(e.target.value)}
              aria-label="Visit status"
            >
              {FIELD_VISIT_STATUSES.map((status) => (
                <option key={status} value={status}>{status}</option>
              ))}
            </select>
          </label>
          <label className="field-block">
            <span className="field-label">Outcome (optional)</span>
            <input
              className="filter-input"
              type="text"
              value={draftOutcome}
              onChange={(e) => setDraftOutcome(e.target.value)}
              placeholder="e.g. Interested, Not home, Follow-up needed"
              aria-label="Visit outcome"
            />
          </label>
        </div>
        <label className="field-block" style={{ display: 'block', marginTop: 12 }}>
          <span className="field-label">Remarks</span>
          <textarea
            className="filter-input"
            rows={4}
            value={draftRemarks}
            onChange={(e) => setDraftRemarks(e.target.value)}
            placeholder="Record what happened on this visit"
            aria-label="Visit remarks"
            style={{ width: '100%', minHeight: 96 }}
          />
        </label>
      </section>

      <section className="panel content-panel">
        <div className="panel-section-header">
          <h3>Visit Details</h3>
        </div>
        <div className="account-detail-grid two-up">
          <DetailRowsTable rows={[
            { label: 'Visit ID', value: visit.visit_id },
            { label: 'Visit Type', value: visit.visit_type || '—' },
            { label: 'Scheduled Date', value: formatDisplayDate(visit.scheduled_date) },
            { label: 'Status', value: <StatusBadge status={visit.status} /> },
            { label: 'Outcome', value: visit.visit_outcome || '—' },
            { label: 'Remarks', value: visit.visit_remarks || '—' },
            { label: 'Created At', value: formatDisplayDateTime(visit.created_at) },
            { label: 'Updated At', value: formatDisplayDateTime(visit.updated_at) },
          ]} />
          <div>
            <h4 className="subsection-title">Agent</h4>
            <DetailRowsTable rows={[
              { label: 'Agent Name', value: visit.agent_name || '—' },
              { label: 'Agent', value: visit.agent_first_name || visit.agent_last_name ? `${visit.agent_first_name || ''} ${visit.agent_last_name || ''}`.trim() : '—' },
            ]} />
          </div>
        </div>
      </section>

      <section className="panel content-panel">
        <div className="panel-section-header">
          <h3>Customer Information</h3>
        </div>
        <div className="account-detail-grid two-up">
          <DetailRowsTable rows={[
            { label: 'Customer ID', value: visit.customer_id ?? '—' },
            { label: 'Name', value: customerName },
            { label: 'Address', value: visit.address || '—' },
            { label: 'Contact Phone', value: visit.contact_phone || '—' },
            { label: 'Contact Person', value: visit.contact_person_fname ? `${visit.contact_person_fname} ${visit.contact_person_lname || ''}` : '—' },
            { label: 'Contact Person Phone', value: visit.contact_person_phone || '—' },
            { label: 'Customer Status', value: <StatusBadge status={visit.customer_status || '—'} /> },
            { label: 'Latitude', value: visit.latitude ?? '—' },
            { label: 'Longitude', value: visit.longitude ?? '—' },
          ]} />
          <div>
            {visit.latitude && visit.longitude ? <div style={{
            minHeight: 240,
            borderRadius: 8,
            overflow: 'hidden',
          }}>
                <LeafletMap center={[Number(visit.latitude), Number(visit.longitude)]} zoom={15} height={240} markers={[{
              id: visit.visit_id,
              position: [Number(visit.latitude), Number(visit.longitude)],
              popup: `<strong>${customerName}</strong><br/>${visit.address || ''}`,
              label: String(visit.visit_id),
              color: closed ? '#153450' : '#b45309'
            }]} />
              </div> : null}
          </div>
        </div>
      </section>

      <div className="flex justify-end gap-2 mt-4 flex-wrap">
        <button className="button secondary" type="button" onClick={() => navigate('/sales/route-tracking')}>Back to Field Visits</button>
        <button className="button" type="button" onClick={handleSaveProgress} disabled={updating}>
          {updating ? 'Saving…' : 'Save visit progress'}
        </button>
      </div>
    </div>;
}
function availableQty(product) {
  const value = Number(product?.available_stock ?? product?.quantity ?? 0);
  return Number.isFinite(value) ? value : 0;
}

/**
 * Same thresholds as GET /products CASE (and BM branch inventory):
 * qty <= 0 → Out; qty <= reorder → Low (incl. Critical); else Sufficient.
 * SA UI uses short labels: Sufficient / Low / Out.
 */
function stockStatusLabel(product) {
  const qty = availableQty(product);
  if (qty <= 0) return 'Out';
  const reorder = Number(product?.reorder_level || 0);
  if (reorder > 0 && qty <= reorder) return 'Low';
  const raw = String(product?.stock_status || '');
  if (raw === 'Out of Stock') return 'Out';
  if (raw === 'Low Stock' || raw === 'Critical Stock') return 'Low';
  return 'Sufficient';
}

function InventoryPage({
  navigate,
  showToast
}) {
  const location = useLocation();
  const currentUser = getCurrentUser();
  const branchId = currentUser?.branchId ?? currentUser?.branch?.id;
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All');
  const [stockFilter, setStockFilter] = useState('All');
  const [sortBy, setSortBy] = useState('Product Name');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);

  useEffect(() => {
    // Old product-detail URLs had no SA actions; keep bookmarks on the list.
    if (/^\/sales\/inventory\/[^/]+$/.test(location.pathname)) {
      navigate('/sales/inventory', { replace: true });
    }
  }, [location.pathname, navigate]);

  useEffect(() => {
    async function loadProducts() {
      setLoading(true);
      setError(null);
      try {
        const params = { product_status: 'Active', limit: 500 };
        if (branchId != null) params.branch_id = branchId;
        const res = await apiClient.get('/products', { params });
        if (res.data.success) {
          setProducts(res.data.data || []);
          setCategories(res.data.categories || []);
        } else {
          setProducts([]);
          setError(res.data.message || 'Failed to load inventory.');
          showToast?.(res.data.message || 'Failed to load inventory.', 'error');
        }
      } catch (err) {
        console.error('[SalesInventory] load error:', err.message);
        setProducts([]);
        setError(err.message || 'Failed to load inventory.');
        showToast?.(err.message || 'Failed to load inventory.', 'error');
      }
      setLoading(false);
    }
    loadProducts();
  }, [branchId]);

  const filtered = useMemo(() => {
    let results = [...products];
    const query = search.trim().toLowerCase();
    if (query) {
      results = results.filter((p) => (
        String(p.product_name || '').toLowerCase().includes(query)
        || String(p.category_name || '').toLowerCase().includes(query)
        || String(p.sku || '').toLowerCase().includes(query)
      ));
    }
    if (category !== 'All') {
      results = results.filter((p) => Number(p.category_id) === Number(category));
    }
    if (stockFilter !== 'All') {
      results = results.filter((p) => {
        const label = stockStatusLabel(p);
        if (stockFilter === 'In Stock') return label === 'Sufficient';
        if (stockFilter === 'Low') return label === 'Low';
        if (stockFilter === 'Out') return label === 'Out';
        return true;
      });
    }
    if (sortBy === 'Unit Price') {
      results.sort((a, b) => Number(a.unit_price || 0) - Number(b.unit_price || 0));
    } else if (sortBy === 'Available') {
      results.sort((a, b) => availableQty(a) - availableQty(b));
    } else {
      results.sort((a, b) => String(a.product_name || '').localeCompare(String(b.product_name || '')));
    }
    return results;
  }, [products, search, category, stockFilter, sortBy]);

  const pagination = usePagination(filtered, {
    resetKey: `${search}|${category}|${stockFilter}|${sortBy}`,
  });
  const paginated = pagination.paginatedData;

  if (loading) return <LoadingState message="Loading inventory…" />;
  if (error && !products.length) {
    return (
      <EmptyState
        title="Unable to load inventory"
        description={error}
        actionLabel="Retry"
        onAction={() => window.location.reload()}
      />
    );
  }

  return (
    <div className="page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-toolbar suppliers-toolbar audit-logs-toolbar">
          <div className="list-section-controls audit-logs-filters">
            <input
              className="filter-input search"
              type="search"
              placeholder="Search by product name or category"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search inventory"
            />
            <select
              className="filter-select"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              aria-label="Filter by category"
            >
              <option value="All">All Categories</option>
              {categories.map((c) => (
                <option key={c.category_id} value={c.category_id}>{c.category_name}</option>
              ))}
            </select>
            <select
              className="filter-select"
              value={stockFilter}
              onChange={(e) => setStockFilter(e.target.value)}
              aria-label="Filter by stock status"
            >
              <option value="All">All Stock</option>
              <option value="In Stock">In Stock</option>
              <option value="Low">Low</option>
              <option value="Out">Out</option>
            </select>
            <select
              className="filter-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              aria-label="Sort inventory"
            >
              <option value="Product Name">Sort: Product Name</option>
              <option value="Unit Price">Sort: Unit Price</option>
              <option value="Available">Sort: Available</option>
            </select>
          </div>
          </div>

        {filtered.length ? (
          <>
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Category</th>
                    <th>Unit Price</th>
                    <th>Available</th>
                    <th>Stock Status</th>
                  </tr>
                </thead>
              <tbody>
                  {paginated.map((product) => {
                    const qty = availableQty(product);
                    const status = stockStatusLabel(product);
                    return (
                      <tr key={product.product_id}>
                        <td>
                          <strong>{product.product_name}</strong>
                          {product.sku ? (
                            <span className="muted" style={{ display: 'block', fontSize: '0.8rem' }}>{product.sku}</span>
                          ) : null}
                        </td>
                        <td>{product.category_name || '—'}</td>
                        <td>{formatCurrency(product.unit_price)}</td>
                        <td style={{ fontWeight: 600 }}>{qty}</td>
                        <td><StatusBadge status={status} /></td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
          <Pagination {...pagination} />
          </>
        ) : (
          <EmptyState
            title={products.length ? 'No matching products' : 'No products for your branch'}
            description={products.length
              ? 'No products for your branch — adjust your filters.'
              : 'Your branch has no active products in the catalog yet.'}
          />
        )}
      </section>
          </div>
  );
}

export function SalesHistoryPage({
  navigate,
  showToast,
  historyBasePath = '/sales/history',
  getInvoiceDetailPath = (invoiceNumber) => `/sales/invoices/${encodeURIComponent(invoiceNumber)}`,
  // Embedded in a host page (OM Payments & Ledger tab): hide only this page's own title.
  embedded = false,
}) {
  const location = useLocation();
  const initialFilters = useMemo(() => {
    const params = new URLSearchParams(location.search || '');
    const status = params.get('status') || 'All';
    return {
      from: params.get('start_date') || params.get('dateFrom') || '',
      to: params.get('end_date') || params.get('dateTo') || '',
      status: ['All', 'Confirmed', 'Pending Review', 'Draft', 'Cancelled'].includes(status) ? status : 'All',
    };
  }, [location.search]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState(initialFilters.status);
  const [dateFrom, setDateFrom] = useState(initialFilters.from);
  const [dateTo, setDateTo] = useState(initialFilters.to);
  const [invoices, setInvoices] = useState([]);
  const [serverTotal, setServerTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [deviceSales, setDeviceSales] = useState([]);
  const [selectedInvoice, setSelectedInvoice] = useState(null);
  const [invoiceReturnFocus, setInvoiceReturnFocus] = useState(null);
  const filterResetKey = `${statusFilter}|${dateFrom}|${dateTo}`;
  const serverPager = useServerPagination({
    totalRecords: serverTotal,
    pageSize: DEFAULT_PAGE_SIZE,
    resetKey: filterResetKey,
  });

  useEffect(() => {
    setDateFrom(initialFilters.from);
    setDateTo(initialFilters.to);
    setStatusFilter(initialFilters.status);
  }, [initialFilters.from, initialFilters.to, initialFilters.status]);

  useEffect(() => {
    const params = new URLSearchParams(location.search || '');
    const invoiceParam = params.get('invoice');
    if (invoiceParam) {
      setSelectedInvoice((prev) => prev || { number: invoiceParam, row: null });
    }
  }, [location.search]);

  const syncInvoiceQuery = (invoiceNumber) => {
    const params = new URLSearchParams(location.search || '');
    if (invoiceNumber) params.set('invoice', invoiceNumber);
    else params.delete('invoice');
    const next = params.toString();
    navigate(`${location.pathname}${next ? `?${next}` : ''}`, { replace: true });
  };

  const openInvoiceModal = (item, returnFocusEl = null) => {
    const number = item?.invoice_number;
    if (!number) return;
    setInvoiceReturnFocus(returnFocusEl);
    setSelectedInvoice({ number, row: item });
    syncInvoiceQuery(number);
  };

  const closeInvoiceModal = () => {
    setSelectedInvoice(null);
    setInvoiceReturnFocus(null);
    syncInvoiceQuery(null);
  };

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      const params = {
        page: serverPager.currentPage,
        limit: DEFAULT_PAGE_SIZE,
      };
      if (statusFilter && statusFilter !== 'All') params.status = statusFilter;
      if (dateFrom) params.start_date = dateFrom;
      if (dateTo) params.end_date = dateTo;
      const result = await fetchInvoices(params);
      if (!active) return;
      if (result.success) {
        setInvoices(result.data || []);
        setServerTotal(Number(result.pagination?.total) || (result.data || []).length);
      } else {
        setError(result.message || 'Failed to load sales history.');
      }
      if (active) setDeviceSales(await loadWaiting('sales_invoices'));
      setLoading(false);
    }
    load();
    return () => {
      active = false;
    };
  }, [showToast, statusFilter, dateFrom, dateTo, serverPager.currentPage]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return invoices.filter(item => {
      const customerName = item.customer_name || `${item.first_name || ''} ${item.last_name || ''}`.trim();
      return !query
        || customerName.toLowerCase().includes(query)
        || String(item.invoice_number || '').toLowerCase().includes(query);
    });
  }, [search, invoices]);
  const clientPager = usePagination(filtered, { pageSize: DEFAULT_PAGE_SIZE, resetKey: search });
  const useClientSlice = Boolean(search.trim());
  const pager = useClientSlice ? clientPager : serverPager;
  const rows = useClientSlice ? clientPager.paginatedData : invoices;

  if (loading && !invoices.length) return <LoadingState message="Loading sales history..." />;
  if (error && !invoices.length) {
    return <div className="page">
      <DeviceQueue rows={deviceSales} />
      <EmptyState title="Unable to load sales history" description={error} actionLabel="Retry" onAction={() => window.location.reload()} />
    </div>;
  }
  return <div className="page">
      <DeviceQueue rows={deviceSales} />
      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-toolbar suppliers-toolbar audit-logs-toolbar">
          <div className="list-section-controls audit-logs-filters">
            <input
              className="filter-input search"
              type="search"
              placeholder="Search by customer or invoice number"
              value={search}
              onChange={e => setSearch(e.target.value)}
              aria-label="Search sales history"
            />
            <select
              className="filter-select"
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
              aria-label="Filter by status"
            >
              {['All', 'Confirmed', 'Pending Review', 'Draft', 'Cancelled'].map(o => (
                <option key={o} value={o}>{o === 'All' ? 'All Statuses' : o}</option>
              ))}
            </select>
            <input className="filter-input" type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} aria-label="From date" />
            <input className="filter-input" type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} aria-label="To date" />
          </div>
        </div>
        {loading ? <LoadingState message="Refreshing sales history…" /> : null}
        {!loading && rows.length ? <>
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead><tr><th>Invoice Number</th><th>Customer Name</th><th>Total Amount</th><th>Date</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                {rows.map(item => <tr
                  key={item.invoice_number || item.sales_invoices_id}
                  className="clickable-row"
                  onClick={() => openInvoiceModal(item)}
                >
                    <td>{item.invoice_number}</td>
                    <td>{item.customer_name || item.first_name + ' ' + item.last_name}</td>
                    <td>{formatCurrency(item.total_amount)}</td>
                    <td>{formatDisplayDate(item.invoices_date)}</td>
                    <td><StatusBadge status={item.status} /></td>
                    <td className="table-actions" onClick={e => e.stopPropagation()}>
                      <RowActionMenu
                        label={`Actions for ${item.invoice_number}`}
                        items={[
                          {
                            key: 'view',
                            label: 'View Details',
                            onSelect: () => {
                              const trigger = document.querySelector(
                                `button[aria-label="Actions for ${item.invoice_number}"]`
                              );
                              openInvoiceModal(item, trigger);
                            },
                          },
                          item.customer_id ? {
                            key: 'customer',
                            label: 'Open Customer',
                            onSelect: () => navigate(`/sales/customers/${item.customer_id}?from=history`),
                          } : null,
                        ]}
                      />
                    </td>
                  </tr>)}
              </tbody>
            </table>
          </div>
          <Pagination {...pager} />
        </> : !loading ? <EmptyState title="No sales records found" description="Adjust your search or filters." /> : null}
      </section>
      {selectedInvoice?.number ? (
        <InvoiceModal
          invoiceNumber={selectedInvoice.number}
          initialRow={selectedInvoice.row}
          onClose={closeInvoiceModal}
          returnFocus={invoiceReturnFocus}
        />
      ) : null}
    </div>;
}
function manilaToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function NotificationsPage({
  navigate,
  showToast
}) {
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('All');
  const [selectedNotificationId, setSelectedNotificationId] = useSelectedNotificationFlash(650);
  const load = async () => {
    setLoading(true);
    const res = await fetchNotifications();
    if (res.success) {
      setNotifications((res.data || []).map(row => mapNotificationRow(row, {
        opsBase: '/sales',
        orgBase: '/sales',
        roleKey: 'sales',
      })));
    }
    setLoading(false);
  };
  useEffect(() => {
    load();
  }, []);
  const openItem = async (item) => {
    if (!item) return;
    if (item.id) setSelectedNotificationId(String(item.id));
    if (!item.read) {
      markNotificationRead(item.id);
      setNotifications((prev) => prev.map((row) => (row.id === item.id ? { ...row, read: true, status: 'Read' } : row)));
    }
    const resolved = resolveNotificationNavForRole(item, 'sales');
    window.setTimeout(() => {
      if (resolved?.path) {
        navigateWithHighlight(navigate, resolved.path, {
          id: resolved.id,
          notificationId: item.id,
        });
      } else {
        showToast?.('No related record is available for this notification.', 'info');
      }
    }, 180);
  };
  const filtered = useMemo(() => {
    if (filter === 'Unread') return notifications.filter(n => !n.read);
    if (filter === 'Read') return notifications.filter(n => n.read);
    if (filter === 'Stock') return notifications.filter(n => (n.category || '').toLowerCase().includes('stock'));
    if (filter === 'Schedule') return notifications.filter(n => (n.category || '').toLowerCase().includes('schedule'));
    if (filter === 'Sales') return notifications.filter(n => (n.category || '').toLowerCase().includes('sales'));
    if (filter === 'Assignments') return notifications.filter(n => (n.category || '').toLowerCase().includes('assign'));
    if (filter === 'CI') return notifications.filter(n => (n.category || '').toLowerCase().includes('ci'));
    return notifications;
  }, [notifications, filter]);
  if (loading && !notifications.length) return <LoadingState message="Loading notifications..." />;
  return <div className="page">
      <section className="panel content-panel">
        <div className="notifications-toolbar">
          <div className="segmented-control" style={{ flexWrap: 'wrap' }}>
            {['All', 'Unread', 'Read', 'Stock', 'Schedule', 'Sales', 'Assignments', 'CI'].map(item => (
              <button
                key={item}
                className={filter === item ? 'segment active' : 'segment'}
                type="button"
                onClick={() => setFilter(item)}
              >
                {item}
              </button>
            ))}
          </div>
          <button
            className="button secondary whitespace-nowrap"
            type="button"
            onClick={async () => {
              const res = await markAllNotificationsRead();
              if (res.success) {
                showToast('All notifications marked as read.', 'success');
                load();
              }
            }}
          >
            Mark All as Read
          </button>
        </div>
      </section>
      {filtered.length ? <div className="notification-list">
          {filtered.map(item => <article
            key={item.id}
            className={`notification-item${item.read ? '' : ' unread'}${item.relatedTo ? ' is-clickable' : ''}${selectedNotificationId != null && String(selectedNotificationId) === String(item.id) ? ' is-selected' : ''}`}
            role={item.relatedTo ? 'link' : undefined}
            tabIndex={item.relatedTo ? 0 : undefined}
            onClick={() => openItem(item)}
            onKeyDown={(event) => {
              if ((event.key === 'Enter' || event.key === ' ') && item.relatedTo) {
                event.preventDefault();
                openItem(item);
              }
            }}
          >
              <div><h4>{item.title}</h4><p className="muted">{item.message}</p><span className="notification-time">{formatDisplayDateTime(item.time)}</span></div>
              <div className="notification-actions" onClick={(event) => event.stopPropagation()}>
                {!item.read ? <button className="button ghost" type="button" onClick={async () => {
            const res = await markNotificationRead(item.id);
            if (res.success) load();
          }}>Mark as Read</button> : null}
                {item.relatedTo ? <button className="button secondary" type="button" onClick={() => openItem(item)}>Open Related Record</button> : null}
              </div>
            </article>)}
        </div> : <EmptyState title="No notifications" description="You're all caught up." />}
    </div>;
}
function ProfilePage({
  navigate,
  showToast
}) {
  return <>
      <OfflineBanner />
      <AccountProfilePanel
        showToast={showToast}
        title="Sales profile"
        extraActions={<button className="button ghost" type="button" onClick={() => navigate('/sales/audit-log')}>Audit log</button>}
        settings={<SettingsPage embedded showToast={showToast} />}
      />
    </>;
}
function readDeviceStartCoords() {
  return new Promise((resolve) => {
    if (!navigator?.geolocation) {
      resolve({});
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({
        start_lat: pos.coords.latitude,
        start_lng: pos.coords.longitude,
      }),
      () => resolve({}),
      { enableHighAccuracy: true, timeout: 4000, maximumAge: 30000 }
    );
  });
}

function RouteTrackingPage({
  navigate,
  showToast,
}) {
  const today = manilaTodayIso();
  const [visits, setVisits] = useState([]);
  const [loading, setLoading] = useState(true);
  const [routePreview, setRoutePreview] = useState(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [filters, setFilters] = useState({
    status: 'Active',
    schedule: today,
    location: 'All',
    source: 'All',
  });

  useEffect(() => {
    async function load() {
      setLoading(true);
      const params = {};
      if (filters.schedule) params.scheduled_date = filters.schedule;
      if (filters.status !== 'All' && filters.status !== 'Active') params.status = filters.status;
      const res = await fetchFieldVisits(params);
      if (res.success) setVisits(res.data || []);
      else setVisits([]);
      setLoading(false);
    }
    load();
  }, [filters.schedule, filters.status]);

  const filteredVisits = useMemo(() => visits.filter((visit) => {
    if (filters.status === 'Active' && !isActiveFieldVisitStatus(visit.status)) return false;
    if (filters.source !== 'All' && String(visit.referral_source || '') !== filters.source) return false;
    const hasCoords = Number.isFinite(Number(visit.latitude)) && Number.isFinite(Number(visit.longitude))
      && !(Number(visit.latitude) === 0 && Number(visit.longitude) === 0);
    if (filters.location === 'Mapped' && !hasCoords) return false;
    if (filters.location === 'Unmapped' && hasCoords) return false;
    return true;
  }), [visits, filters.status, filters.source, filters.location]);

  const withCoords = filteredVisits.filter((v) => Number.isFinite(Number(v.latitude)) && Number.isFinite(Number(v.longitude))
    && !(Number(v.latitude) === 0 && Number(v.longitude) === 0));
  const completed = filteredVisits.filter((v) => isClosedFieldVisitStatus(v.status));
  const pending = filteredVisits.filter((v) => isActiveFieldVisitStatus(v.status));
  const filteredVisitIds = useMemo(
    () => new Set(filteredVisits.map((v) => Number(v.visit_id))),
    [filteredVisits]
  );

  const routeStatusParam = filters.status === 'Active' || filters.status === 'All'
    ? 'All'
    : filters.status;

  const refreshRoute = async () => {
    setRouteLoading(true);
    const result = await previewSalesVisitsRoute({
      scheduled_date: filters.schedule || today,
      status: routeStatusParam,
      visit_type: 'Sales',
      ...(await readDeviceStartCoords()),
    });
    setRouteLoading(false);
    if (result.success) setRoutePreview(result.data);
    else {
      setRoutePreview(null);
      showToast?.(result.message || 'Could not optimize route.', 'error');
    }
  };

  useEffect(() => {
    if (!isSalesGpsEnabled()) return undefined;
    let cancelled = false;
    (async () => {
      setRouteLoading(true);
      const result = await previewSalesVisitsRoute({
        scheduled_date: filters.schedule || today,
        status: routeStatusParam,
        visit_type: 'Sales',
        ...(await readDeviceStartCoords()),
      });
      if (cancelled) return;
      setRoutePreview(result.success ? result.data : null);
      setRouteLoading(false);
    })();
    return () => { cancelled = true; };
  }, [filters.schedule, routeStatusParam, today]);

  const orderedIds = useMemo(() => {
    const map = new Map();
    (routePreview?.stops || [])
      .filter((stop) => stop.kind === 'customer')
      .forEach((stop) => map.set(Number(stop.visit_id), stop.sequence));
    return map;
  }, [routePreview]);

  const mapStops = useMemo(() => {
    if (routePreview?.stops?.length) {
      return routePreview.stops.filter((stop) => (
        stop.kind === 'origin' || filteredVisitIds.has(Number(stop.visit_id))
      ));
    }
    return withCoords.map((v) => ({
      id: `visit-${v.visit_id}`,
      kind: 'customer',
      visit_id: v.visit_id,
      lat: v.latitude,
      lng: v.longitude,
      label: v.customer_name,
      status: v.status,
      visit_type: v.visit_type,
      address: v.address,
      sequence: orderedIds.get(Number(v.visit_id)),
    }));
  }, [routePreview, filteredVisitIds, withCoords, orderedIds]);

  const markers = mapStops.map((stop) => {
    const isOrigin = stop.kind === 'origin';
    const closed = isClosedFieldVisitStatus(stop.status);
    return {
      id: String(stop.id),
      position: [Number(stop.lat), Number(stop.lng)],
      label: isOrigin ? 'S' : String(stop.sequence || orderedIds.get(Number(stop.visit_id)) || ''),
      color: isOrigin ? '#0F766E' : (closed ? '#153450' : '#b45309'),
      popup: (
        <div>
          <strong>{stop.label || 'Stop'}</strong>
          <div>{isOrigin ? `Origin · ${stop.source || 'start'}` : `${stop.status || 'Visit'} · ${stop.visit_type || 'Sales'}`}</div>
          {!isOrigin && stop.address ? <div className="muted">{stop.address}</div> : null}
        </div>
      ),
    };
  });

  const polyline = routePreview?.polyline?.length && filters.source === 'All' && filters.location === 'All'
    ? [{ id: 'optimized-route', positions: routePreview.polyline, color: 'var(--text)' }]
    : [];
  const mapCenter = markers[0]?.position || [7.0731, 125.6128];
  const coverage = filteredVisits.length ? Math.round((completed.length / filteredVisits.length) * 100) : 0;

  if (loading) return <LoadingState message="Loading assigned visits…" />;

  return (
    <div className="page">
      <StatsGrid stats={[
        { label: 'Assigned visits', value: String(filteredVisits.length) },
        { label: 'Open', value: String(pending.length) },
        { label: 'Closed', value: `${completed.length}/${filteredVisits.length || 0}` },
        { label: 'Coverage', value: `${coverage}%` },
      ]} />

      <section className="panel content-panel">
        <div className="list-section-header">
          <div>
            <h3>Assigned Customer Visits</h3>
            <p className="muted" style={{ marginTop: 4 }}>
              Referred and scheduled customers for field visits, with map and optimized route sequence.
            </p>
          </div>
          <div className="list-section-controls" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <input
              className="filter-input"
              type="date"
              value={filters.schedule}
              onChange={(e) => setFilters((prev) => ({ ...prev, schedule: e.target.value }))}
              aria-label="Visit schedule date"
            />
            <select
              className="filter-select"
              value={filters.status}
              onChange={(e) => setFilters((prev) => ({ ...prev, status: e.target.value }))}
              aria-label="Visit status"
            >
              <option value="Active">Open visits</option>
              <option value="All">All statuses</option>
              {FIELD_VISIT_STATUSES.map((status) => (
                <option key={status} value={status}>{status}</option>
              ))}
            </select>
            <select
              className="filter-select"
              value={filters.source}
              onChange={(e) => setFilters((prev) => ({ ...prev, source: e.target.value }))}
              aria-label="Referral source"
            >
              <option value="All">All sources</option>
              <option value="Customer referral">Customer referral</option>
              <option value="Assigned book">Assigned book</option>
              <option value="Area canvass">Area canvass</option>
              <option value="Scheduled visit">Scheduled visit</option>
            </select>
            <select
              className="filter-select"
              value={filters.location}
              onChange={(e) => setFilters((prev) => ({ ...prev, location: e.target.value }))}
              aria-label="Location filter"
            >
              <option value="All">All locations</option>
              <option value="Mapped">Mapped only</option>
              <option value="Unmapped">Missing map pin</option>
            </select>
            {isSalesGpsEnabled() ? (
              <button className="button secondary" type="button" disabled={routeLoading} onClick={refreshRoute}>
                {routeLoading ? 'Optimizing…' : 'Refresh route'}
              </button>
            ) : null}
          </div>
        </div>

        <LeafletMap
          center={mapCenter}
          zoom={13}
          height={420}
          markers={markers}
          polylines={isSalesGpsEnabled() ? polyline : []}
          fitBounds={markers.map((m) => m.position)}
        />
        <p className="muted" style={{ marginTop: 8 }}>
          {isSalesGpsEnabled()
            ? (routePreview?.note || 'Optimized sequence uses assigned visit locations for this schedule day.')
            : 'Turn on GPS route line in Settings to draw the optimized path between visits.'}
          {routePreview?.distance_km
            ? ` · ${Number(routePreview.distance_km).toFixed(1)} km · ~${Math.round(Number(routePreview.duration_min) || 0)} min`
            : ''}
        </p>
      </section>

      <section className="panel content-panel">
        <div className="panel-section-header"><h3>Visit list</h3></div>
        {!filteredVisits.length ? (
          <EmptyState
            title="No visits match these filters"
            description="Adjust status, schedule date, source, or location filters to see assigned customers."
          />
        ) : (
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Seq</th>
                  <th>Customer</th>
                  <th>Contact / Address</th>
                  <th>Source</th>
                  <th>Schedule</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {[...filteredVisits]
                  .sort((a, b) => (orderedIds.get(Number(a.visit_id)) || 999) - (orderedIds.get(Number(b.visit_id)) || 999))
                  .map((visit) => (
                    <tr key={visit.visit_id}>
                      <td>{orderedIds.get(Number(visit.visit_id)) || '—'}</td>
                      <td>
                        <strong>{visit.customer_name}</strong>
                        <div className="muted">{visit.visit_type || 'Sales'}</div>
                      </td>
                      <td>
                        <div>{visit.contact_phone || '—'}</div>
                        <div className="muted">{visit.address || 'No address on file'}</div>
                      </td>
                      <td>{visit.referral_source || 'Scheduled visit'}</td>
                      <td>{formatDisplayDate(visit.scheduled_date)}</td>
                      <td><StatusBadge status={visit.status} /></td>
                      <td className="table-actions">
                        <RowActionMenu
                          label={`Actions for ${visit.customer_name}`}
                          items={[
                            {
                              key: 'log',
                              label: 'Open visit log',
                              onSelect: () => navigate(`/sales/visit-log/${visit.visit_id}`),
                            },
                            {
                              key: 'customer',
                              label: 'Open customer',
                              onSelect: () => navigate(`/sales/customers/${visit.customer_id}?from=schedule`),
                            },
                            ...(Number.isFinite(Number(visit.latitude)) && Number.isFinite(Number(visit.longitude))
                              ? [{
                                key: 'nav',
                                label: 'Navigate',
                                onSelect: () => openExternalNavigation({
                                  latitude: Number(visit.latitude),
                                  longitude: Number(visit.longitude),
                                  address: visit.address,
                                }),
                              }]
                              : []),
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

      <div className="flex justify-end gap-2 mt-4">
        <button className="button secondary" type="button" onClick={() => navigate('/sales/purchase-requests')}>
          Customer referrals
        </button>
        <button className="button ghost" type="button" onClick={() => navigate('/sales/dashboard')}>
          Back to Dashboard
        </button>
      </div>
    </div>
  );
}
function AuditLogPage({
  navigate
}) {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    async function load() {
      setLoading(true);
      const res = await fetchSalesAuditLogs({ limit: 200 });
      if (res.success) setLogs(res.data || []);
      setLoading(false);
    }
    load();
  }, []);
  return <div className="page">
      <section className="panel content-panel">
        <div className="panel-section-header"><h3>Audit Log</h3><p className="muted">Your recent actions in CORVEX.</p></div>
        {loading ? <LoadingState message="Loading audit log..." /> : <div className="table-shell">
          <table className="corvex-table">
            <thead><tr><th>Action</th><th>Detail</th><th>Timestamp</th></tr></thead>
            <tbody>
              {logs.length ? logs.map(log => <tr key={log.audit_id}><td>{log.action}</td><td>{log.detail || log.status_details || '—'}</td><td>{formatDisplayDateTime(log.created_at)}</td></tr>)
                : <tr><td colSpan={3}><EmptyState title="No audit entries" /></td></tr>}
            </tbody>
          </table>
        </div>}
      </section>
      <div className="flex justify-end mt-4">
        <button className="button ghost" type="button" onClick={() => navigate('/sales/profile')}>Back to Profile</button>
      </div>
    </div>;
}
function SettingsPage({
  showToast,
  embedded = false,
}) {
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const refreshPending = async () => {
    try {
      const rows = await listOfflineRecords();
      setPendingCount(rows.filter((row) => (
        (row.tableName === 'field_activity_reports' || row.tableName === 'sales_invoices')
        && row.status !== 'Synced'
      )).length);
    } catch {
      setPendingCount(0);
    }
  };
  useEffect(() => {
    refreshPending();
  }, []);
  const syncNow = async () => {
    setSyncing(true);
    const result = await flushOfflineQueue({ manual: true });
    await refreshPending();
    setSyncing(false);
    if (result.skipped && result.reason === 'offline') {
      showToast('You are offline. Reports stay on this device.', 'error');
      return;
    }
    if (result.skipped && result.reason === 'signed-out') {
      showToast('Sign in again to sync reports.', 'error');
      return;
    }
    const synced = (result.results || []).filter((row) => row.syncStatus === 'Synced').length;
    const failed = (result.results || []).filter((row) => row.syncStatus === 'Failed').length;
    if (!synced && !failed) {
      showToast('No field reports are waiting on this device.', 'success');
      return;
    }
    showToast(
      failed ? `${synced} synced. ${failed} still need attention.` : `${synced} field report${synced === 1 ? '' : 's'} synced.`,
      failed ? 'error' : 'success'
    );
  };
  return (
    <UserSettingsPanel embedded={embedded} role="sales" showToast={showToast}>
      <p className="muted">{pendingCount} record{pendingCount === 1 ? '' : 's'} waiting on this device.</p>
      <div className="settings-link-row">
        <button className="button" type="button" onClick={syncNow} disabled={syncing}>{syncing ? 'Syncing…' : 'Sync now'}</button>
      </div>
    </UserSettingsPanel>
  );
}
export function SalesPageBody({
  page,
  navigate,
  showToast
}) {
  if (!page) return <EmptyState title="Page not found" description="Use the sidebar to open a supported screen." />;
  const props = {
    assignmentId: page.params?.assignmentId,
    reportId: page.params?.reportId,
    ciId: page.params?.ciId,
    customerId: page.params?.customerId,
    visitId: page.params?.visitId,
    productId: page.params?.productId,
    invoiceId: page.params?.invoiceId,
    parentContext: page.parentContext,
    navigate,
    showToast
  };
  switch (page.pageType) {
    case 'dashboard':
      return <DashboardPage {...props} />;
    case 'settings':
      return <SettingsPage {...props} />;
    case 'scheduleList':
    case 'scheduleMap':
      return <SchedulePage pageType={page.pageType} {...props} />;
    case 'areaAssignmentDetail':
      return <AreaAssignmentDetailPage {...props} />;
    case 'fieldActivityReports':
      return <FieldActivityReportsPage {...props} />;
    case 'fieldActivityReportDetail':
      return <FieldActivityReportDetailPage {...props} />;
    case 'customers':
      return <CustomersPage {...props} />;
    case 'customerForm':
    case 'customerEdit':
      return <CustomerFormPage {...props} />;
    case 'clients':
      return <CustomersPage {...props} />;
    case 'customerDetail':
      return <CustomerDetailPage {...props} />;
    case 'clientDetail':
      return <CustomerDetailPage {...props} />;
    case 'visitLog':
      return <VisitLogPage {...props} />;
    case 'logSale':
      return <LogSalePage {...props} />;
    case 'ciSubmissions':
      return <SalesCreditReviewsPage {...props} />;
    case 'ciSubmissionDetail':
      return <SalesCreditReviewDetailPage {...props} />;
    case 'ciForm':
      return <SalesCreditReviewRequestPage {...props} />;
    case 'inventory':
      return <InventoryPage {...props} />;
    case 'history':
      return <SalesHistoryPage {...props} />;
    case 'invoiceDetails':
      return <InvoiceDetailsPage {...props} historyBasePath="/sales/history" />;
    case 'saleDetails':
      return <InvoiceDetailsPage {...props} historyBasePath="/sales/history" />;
    case 'notifications':
      return <NotificationsPage {...props} />;
    case 'profile':
      return <ProfilePage {...props} />;
    case 'routeTracking':
      return <RouteTrackingPage {...props} />;
    case 'purchaseRequests':
      return <SalesPurchaseRequestsPage {...props} />;
    case 'auditLog':
      return <AuditLogPage {...props} />;
    case 'creditHistory':
      return (
        <CreditHistoryListPage
          navigate={navigate}
          showToast={showToast}
          basePath="/sales/payment-history"
          customerBasePath="/sales/customers"
          variant="sales"
        />
      );
    case 'creditDetail':
      return (
        <CreditHistoryDetailPage
          creditId={page.params?.creditId}
          navigate={navigate}
          showToast={showToast}
          basePath="/sales/payment-history"
          customerBasePath="/sales/customers"
          variant="sales"
        />
      );
    default:
      return <EmptyState title="Page not found" description="This screen is not configured yet." />;
  }
}