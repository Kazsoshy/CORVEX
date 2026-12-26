import { Pagination } from '../shared/Pagination';
import { Stats } from '../shared/StatsGrid';
import { usePagination } from '../../hooks/usePagination';
import { useEffect, useMemo, useRef, useState } from 'react';
import { confirmAction } from '../shared/confirmAction.jsx';
import { Link, useLocation } from 'react-router-dom';
import { AreaChart, Area, BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, PieChart, Pie, Cell } from 'recharts';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime, formatPhone } from '../../utils/formatters.js';
import { ApprovalCenterPage } from './ApprovalCenterPage.jsx';
import {
  fetchOperationalAlerts,
  patchOperationalAlert,
  mapOperationalAlertRow,
  alertDeepLink,
  alertListTitle,
  alertSeverityLabel,
  alertAgeCue,
  alertRemarksTeaser,
  alertLinksToDispatch,
  parseAlertTriageFields,
  formatAlertDisplayText,
  fetchAlertAgingPolicies,
  ALERT_DESK_CATEGORIES,
  ALERT_AGE_AMBER_HOURS,
  ALERT_AGE_RED_HOURS,
  resolveAlertDeskView,
} from '../../api/operationalAlertsService.js';
import { RowActionMenu } from '../shared/RowActionMenu';
import apiClient from '../../api/apiClient.js';
import { fetchNotifications, markNotificationRead, markAllNotificationsRead, mapNotificationRow, resolveNotificationNavForRole } from '../../api/notificationService.js';
import { useSelectedNotificationFlash } from '../../hooks/useNotificationHighlight.js';
import { navigateWithHighlight } from '../../utils/notificationHighlight.js';
import { BranchInventoryViewPage } from '../inventory/BranchInventoryViewPage.jsx';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { AccountProfilePanel } from '../shared/AccountProfilePanel';
import { NavIcon } from '../../navIcons';
import { StatusBadge } from '../StatusBadge';
import { requestLogout, getCurrentUser } from '../../api/authService.js';
import {
  getBranchAnalytics,
  getBranchStaff,
  getBranchCustomers,
  getBranchAlerts,
  getBranchAuditLogs,
} from '../../api/branchManagerService.js';
import { CreditHistoryListPage, CreditHistoryDetailPage } from '../shared/CreditHistoryPages';
import { SalesHistoryPage } from '../sales/SalesPageBody';
import { InvoiceDetailsPage } from '../sales/InvoiceDetailsPage';
import { OmLedgerPage, OmLedgerLegacyRedirect } from '../operatingManager/OmLedgerPage.jsx';
import { DigitalReceiptsPage } from '../operatingManager/DigitalReceiptsPage.jsx';
import { BM_LEDGER_PATH } from '../../utils/omLedgerRoutes.js';
import { TerritoriesPage } from '../territories/TerritoriesPage';
import { OmPoliciesPage } from '../operatingManager/OmPoliciesPage';
import { SawResultsPage } from '../operatingManager/SawResultsPage';
import { UserFormPage, UserListPage } from '../admin/UserManagement';
import { BranchLeafletPage } from './BranchLeafletPage';

const BM_FIELD_ROLE_SLUGS = ['collector', 'sales_staff', 'inventory_staff'];
import {
  FieldActivityReportsPage,
  FieldActivityReportDetailPage,
} from './FieldActivityReportsPages.index.js';
import {
  CollectorsDispatchRoster,
  CollectorDispatchDetailPage,
  CollectorRouteHistoryPage,
} from './CollectorsDispatchPages.jsx';
import {
  SalesAgentsDispatchRoster,
  SalesAgentDispatchDetailPage,
  SalesAssignmentHistoryPage,
} from './SalesAgentsDispatchPages.jsx';
import { BranchCustomersPage, BranchCustomerDetailPage } from './BranchCustomersPages.jsx';
import { OfficeCollectionPage } from './OfficeCollectionPage.jsx';
import { CreditInvestigationQueuePage, CreditInvestigationDetailPage } from './CreditInvestigationPages.jsx';
import { exportRows } from '../../utils/dataExport.js';
import { getPresetDateRange } from '../../utils/analyticsDateRange.js';
import { ConfirmModal } from '../shared/ConfirmModal';
import { UserSettingsPanel } from '../shared/UserSettingsPanel';
import { BranchPaymentSettingsPanel } from './BranchPaymentSettingsPanel.jsx';
import { ChartDrilldownModal } from '../shared/ChartDrilldownModal.jsx';
import { useChartDrilldown } from '../../hooks/useChartDrilldown.js';
import { BranchManagerDashboardPage } from './BranchManagerDashboardPage.jsx';
import { StaffPerformanceListPage } from './StaffPerformanceListPage.jsx';
import { StaffPerformanceScorecardPage } from './StaffPerformanceScorecardPage.jsx';
import { BranchReportsPage } from './BranchReportsPage.jsx';

// Re-export for use in other components
export { getBranchAnalytics, getBranchStaff, getBranchCustomers, getBranchAlerts };
function Severity({ severity }) {
  return <StatusBadge status={severity} />;
}
function Card({
  title,
  sub,
  children
}) {
  return <section className="panel content-panel relative overflow-hidden">
      <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
        <div><h3>{title}</h3>{sub && <p className="text-ink/70" style={{
          margin: '2px 0 0',
          fontSize: '0.85rem'
        }}>{sub}</p>}</div>
      </div>
      {children}
    </section>;
}

// ── Dashboard ─────────────────────────────────────────────────────────────────
function DashboardPage(props) {
  return <BranchManagerDashboardPage {...props} />;
}

// ── Field Operations (combined hub + tab navigation) ─────────────────────────
function FieldOperationsHub({
  navigate,
  showToast,
  pageType,
  opsBase,
  branchName,
}) {
  const { drilldown, closeDrilldown, openLocalDrilldown } = useChartDrilldown({ showToast });
  const initialTab = pageType === 'routePerformance' ? 'performance' : 'overview';
  const [tab, setTab] = useState(initialTab);
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);
  const [staff, setStaff] = useState({
    collectors: [],
    salesAgents: [],
    dispatchDate: null,
  });
  const [loading, setLoading] = useState(true);
  const tabs = [{
    key: 'overview',
    label: 'Overview',
    path: `${opsBase}/field-operations`,
  }, {
    key: 'performance',
    label: 'Today\'s Routes',
    path: `${opsBase}/field-operations/performance`,
  }];
  useEffect(() => {
    async function fetchData() {
      setLoading(true);
      const staffData = await getBranchStaff();
      if (staffData.success) setStaff(staffData.data || { collectors: [], salesAgents: [] });
      else {
        setStaff({ collectors: [], salesAgents: [] });
        showToast?.(staffData.message || 'Failed to load field staff.', 'error');
      }
      setLoading(false);
    }
    fetchData();
  }, [showToast]);

  const activeCollectors = (staff.collectors || []).filter((c) => c.status !== 'Inactive');
  const activeAgents = (staff.salesAgents || []).filter((a) => a.status !== 'Inactive');
  const collectorsOnRoute = activeCollectors.filter((c) => (c.todayStops || 0) > 0).length;
  const agentsAssigned = activeAgents.filter((a) => (a.areasAssignedToday || 0) > 0).length;

  const collectorDispatchChart = activeCollectors.map((c) => ({
    name: c.name.split(' ')[0],
    stops: c.todayStops || 0,
    completed: c.todayCompleted || 0,
  }));
  const salesChart = activeAgents.map((a) => ({
    name: a.name.split(' ')[0],
    areas: a.areasAssignedToday || 0,
    salesToday: a.salesTodayCount || 0,
  }));

  const routePerformanceRows = useMemo(() => [
    ...activeCollectors.map((c) => ({
      id: `collector-${c.id}`,
      staffId: c.id,
      name: c.name,
      type: 'Collector',
      detailPath: `${opsBase}/field-operations/collectors/${c.id}`,
      status: c.todayRouteStatus || 'No Route',
      progress: `${c.todayCompleted || 0}/${c.todayStops || 0} stops`,
      remaining: c.todayRemaining ?? 0,
    })),
    ...activeAgents.map((a) => ({
      id: `sales-${a.id}`,
      staffId: a.id,
      name: a.name,
      type: 'Sales',
      detailPath: `${opsBase}/field-operations/sales/${a.id}`,
      status: a.workStatus || 'No Assignment',
      progress: `${a.areasDoneToday || 0}/${a.areasAssignedToday || 0} areas`,
      remaining: Math.max(0, (a.areasAssignedToday || 0) - (a.areasDoneToday || 0)),
    })),
  ], [activeCollectors, activeAgents, opsBase]);
  const pagination_route_performance = usePagination(routePerformanceRows);
  const paginated_route_performance = pagination_route_performance.paginatedData;
  if (loading) return <LoadingState variant="dashboard" message="Loading routes and schedules..." />;
  return <div className="page">
      <section className="panel content-panel" style={{ marginBottom: 12 }}>
        <h3 style={{ margin: 0 }}>Field Operations</h3>
        <p className="muted" style={{ margin: '4px 0 0' }}>
          Assign, dispatch, and monitor today’s field work for {branchName || 'your branch'}.
          {staff.dispatchDate ? ` · Dispatch date ${formatDisplayDate(staff.dispatchDate)}` : ''}
        </p>
      </section>
      <div className="segmented-control">
        {tabs.map(t => <button key={t.key} className={tab === t.key ? 'segment active' : 'segment'} type="button" onClick={() => { setTab(t.key); navigate(t.path); }}>{t.label}</button>)}
      </div>
      <div className="flex flex-wrap gap-2 mb-4">
        <button className="button secondary" type="button" onClick={() => navigate(`${opsBase}/field-operations/collectors`)}>
          Open Collector Dispatch
        </button>
        <button className="button secondary" type="button" onClick={() => navigate(`${opsBase}/field-operations/sales`)}>
          Open Sales Agent Dispatch
        </button>
        <button className="button ghost" type="button" onClick={() => navigate(`${opsBase}/staff-performance?period=week&tab=collectors`)}>
          Staff Performance
        </button>
      </div>

      {tab === 'overview' && <>
        <Stats stats={[{
        label: 'Active Collectors',
        value: String(activeCollectors.length)
      }, {
        label: 'Active Sales Agents',
        value: String(activeAgents.length)
      }, {
        label: 'Collectors On Route Today',
        value: String(collectorsOnRoute)
      }, {
        label: 'Agents With Areas Today',
        value: String(agentsAssigned)
      }]} />
        <div className="grid two-up">
          <Card title="Collector Routes Today" sub="Stops assigned vs completed today">
            <ResponsiveContainer width="100%" height={220}>
              <BarChart
                data={collectorDispatchChart}
                style={{ cursor: 'pointer' }}
                onClick={(state) => {
                  const label = state?.activeLabel;
                  if (!label) return;
                  const match = activeCollectors.filter((c) => String(c.name || '').split(' ')[0] === label);
                  openLocalDrilldown({
                    title: 'Collector route today',
                    category: label,
                    columnSet: 'staff',
                    rows: match.map((c) => ({
                      name: c.name,
                      todayStops: c.todayStops,
                      todayCompleted: c.todayCompleted,
                      status: c.todayRouteStatus || 'No Route',
                    })),
                    totals: [{ label: 'Collectors', value: match.length }],
                    filenameBase: `collector-route-${label}`,
                  });
                }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis dataKey="name" tick={{ fontSize: 12 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                <Tooltip /><Legend />
                <Bar dataKey="stops" name="Stops Assigned" fill="#153450" radius={[4, 4, 0, 0]} />
                <Bar dataKey="completed" name="Stops Completed" fill="#0B2133" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </Card>
          <Card title="Sales Agent Areas Today" sub="Assigned areas & sales logged today">
            <ResponsiveContainer width="100%" height={220}>
              <BarChart
                data={salesChart}
                style={{ cursor: 'pointer' }}
                onClick={(state) => {
                  const label = state?.activeLabel;
                  if (!label) return;
                  const match = activeAgents.filter((a) => String(a.name || '').split(' ')[0] === label);
                  openLocalDrilldown({
                    title: 'Sales agent dispatch',
                    category: label,
                    columnSet: 'staff',
                    rows: match.map((a) => ({
                      name: a.name,
                      areasAssignedToday: a.areasAssignedToday,
                      salesTodayCount: a.salesTodayCount,
                      status: a.workStatus || a.status || 'Active',
                    })),
                    totals: [{ label: 'Agents', value: match.length }],
                    filenameBase: `agent-${label}`,
                  });
                }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis dataKey="name" tick={{ fontSize: 12 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                <Tooltip /><Legend />
                <Bar dataKey="areas" name="Areas Assigned" fill="#153450" radius={[4, 4, 0, 0]} />
                <Bar dataKey="salesToday" name="Sales Today" fill="#0B2133" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </Card>
        </div>
        <Card title="Dispatch shortcuts" sub="Planning happens on the dedicated dispatch pages">
          <p className="muted">Collectors get collection routes. Sales Agents get canvassing areas. Period rankings live under Staff Performance.</p>
          <div className="flex flex-wrap gap-2">
            <button className="button" type="button" onClick={() => navigate(`${opsBase}/field-operations/collectors`)}>
              Collector Dispatch
            </button>
            <button className="button secondary" type="button" onClick={() => navigate(`${opsBase}/field-operations/sales`)}>
              Sales Agent Dispatch
            </button>
          </div>
        </Card>
      </>}

      {tab === 'performance' && <section className="panel content-panel relative overflow-hidden">
          <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
            <div>
              <h3 style={{ margin: 0 }}>Today&apos;s operational snapshot</h3>
              <p className="muted" style={{ margin: '4px 0 0' }}>
                Live dispatch status only. Open Staff Performance for period rankings.
              </p>
            </div>
          </div>
          {!routePerformanceRows.length ? (
            <EmptyState title="No operational data" description="Collectors and sales agents assigned to this branch will appear here." />
          ) : <>
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Staff</th>
                    <th>Type</th>
                    <th>Today Status</th>
                    <th>Progress</th>
                    <th>Remaining</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {paginated_route_performance.map((row) => (
                    <tr key={row.id} className="clickable-row" onClick={() => navigate(row.detailPath)}>
                      <td><strong>{row.name}</strong></td>
                      <td>{row.type}</td>
                      <td><StatusBadge status={row.status} /></td>
                      <td>{row.progress}</td>
                      <td>{row.remaining}</td>
                      <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                        <button className="button ghost" type="button" onClick={() => navigate(row.detailPath)}>
                          Open
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination {...pagination_route_performance} />
          </>}
        </section>}
      <ChartDrilldownModal {...drilldown} onClose={closeDrilldown} showToast={showToast} />
    </div>;
}

// Staff performance list/scorecard: StaffPerformanceListPage.jsx + StaffPerformanceScorecardPage.jsx

// ── Alerts & Exceptions (BM exception desk + OM org monitoring) ───────────────
function AlertsPage({
  navigate,
  showToast,
  currentUser: _currentUser,
  opsBase,
  branchName,
  isOperatingManager = false,
}) {
  const location = useLocation();
  const [view, setView] = useState(() => resolveAlertDeskView(location.search, { isOperatingManager }));
  const [category, setCategory] = useState('All');
  const [severityFilter, setSeverityFilter] = useState('All');
  const [branchFilter, setBranchFilter] = useState('all');
  const [branchOptions, setBranchOptions] = useState([]);
  const [search, setSearch] = useState('');
  const [alerts, setAlerts] = useState([]);
  const [kpiCounts, setKpiCounts] = useState({ open: 0, critical: 0, escalated: 0, resolved7d: 0 });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [detailAlert, setDetailAlert] = useState(null);
  const [resolveTarget, setResolveTarget] = useState(null);
  const [resolveNote, setResolveNote] = useState('');
  const [escalateTarget, setEscalateTarget] = useState(null);
  const [escalateReason, setEscalateReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [agingThresholds, setAgingThresholds] = useState({
    amberHours: ALERT_AGE_AMBER_HOURS,
    redHours: ALERT_AGE_RED_HOURS,
  });

  useEffect(() => {
    setView(resolveAlertDeskView(location.search, { isOperatingManager }));
  }, [location.search, isOperatingManager]);

  useEffect(() => {
    let active = true;
    fetchAlertAgingPolicies().then((res) => {
      if (!active || !res?.success || !res.data) return;
      setAgingThresholds({
        amberHours: Number(res.data.amberHours) || ALERT_AGE_AMBER_HOURS,
        redHours: Number(res.data.redHours) || ALERT_AGE_RED_HOURS,
      });
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!isOperatingManager) return undefined;
    let active = true;
    (async () => {
      const res = await apiClient.get('/branches').catch(() => null);
      const rows = res?.data?.data || res?.data || [];
      if (!active || !Array.isArray(rows)) return;
      setBranchOptions(rows.map((b) => ({
        id: b.id ?? b.branch_id,
        name: b.branch_name || b.name,
      })).filter((b) => b.id != null));
    })();
    return () => { active = false; };
  }, [isOperatingManager]);

  const selectView = (next) => {
    const params = new URLSearchParams(location.search);
    params.set('status', next);
    navigate(`${opsBase}/alerts?${params.toString()}`, { replace: true });
  };

  const loadKpis = async () => {
    if (!isOperatingManager) return;
    const branchParams = branchFilter !== 'all' ? { branch_id: branchFilter } : {};
    const [openRes, escRes, resolvedRes] = await Promise.all([
      fetchOperationalAlerts({ status: 'Open', limit: 200, ...branchParams }),
      fetchOperationalAlerts({ status: 'Escalated', limit: 200, ...branchParams }),
      fetchOperationalAlerts({ status: 'Resolved', limit: 200, ...branchParams }),
    ]);
    const openRows = (openRes.success ? openRes.data || [] : []).map(mapOperationalAlertRow);
    const escRows = (escRes.success ? escRes.data || [] : []).map(mapOperationalAlertRow);
    const resolvedRows = (resolvedRes.success ? resolvedRes.data || [] : []).map(mapOperationalAlertRow);
    const weekAgo = Date.now() - (7 * 24 * 3600000);
    setKpiCounts({
      open: openRows.length,
      critical: [...openRows, ...escRows].filter((a) => alertSeverityLabel(a.severity) === 'Critical').length,
      escalated: escRows.length,
      resolved7d: resolvedRows.filter((a) => {
        const ts = a.resolvedAt ? new Date(a.resolvedAt).getTime() : 0;
        return Number.isFinite(ts) && ts >= weekAgo;
      }).length,
    });
  };

  const load = async () => {
    setLoading(true);
    setLoadError('');
    const params = { limit: 200 };
    if (view === 'open') params.status = 'Open';
    else if (view === 'escalated') params.status = 'Escalated';
    else if (view === 'resolved') params.status = 'Resolved';
    if (category !== 'All') params.category = category;
    if (severityFilter !== 'All') params.severity = severityFilter;
    if (isOperatingManager && branchFilter !== 'all') params.branch_id = branchFilter;
    if (search.trim()) params.search = search.trim();

    const res = await fetchOperationalAlerts(params);
    if (res.success) {
      setAlerts((res.data || []).map(mapOperationalAlertRow));
    } else {
      setAlerts([]);
      setLoadError(res.message || 'Failed to load alerts.');
    }
    await loadKpis();
    setLoading(false);
  };

  useEffect(() => {
    load();
  }, [view, category, severityFilter, branchFilter]);

  const categoryOptions = useMemo(() => {
    const hasOther = alerts.some((a) => String(a.category || '') === 'Other');
    const base = ['All', ...ALERT_DESK_CATEGORIES.filter((c) => c !== 'Other' || hasOther || category === 'Other')];
    return base;
  }, [alerts, category]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return alerts;
    return alerts.filter((a) => (
      String(a.title || '').toLowerCase().includes(q)
      || String(a.message || '').toLowerCase().includes(q)
      || String(a.category || '').toLowerCase().includes(q)
      || String(a.escalationReason || '').toLowerCase().includes(q)
    ));
  }, [alerts, search]);

  const pagination = usePagination(filtered, {
    resetKey: `${view}-${category}-${severityFilter}-${branchFilter}-${search}`,
  });
  const rows = pagination.paginatedData;
  const alertLock = useRef(false);

  const assignAlert = async (alertId) => {
    if (alertLock.current) return;
    alertLock.current = true;
    const alert = alerts.find((item) => item.id === alertId);
    const confirmed = await confirmAction({
      title: 'Assign alert',
      message: 'This assigns the follow-up to you.',
      detail: alert?.title || alert?.message || `Alert ${alertId}`,
      confirmLabel: 'Assign to me',
    });
    if (!confirmed) {
      alertLock.current = false;
      return;
    }
    const result = await patchOperationalAlert(alertId, { assigned_to: currentUser?.id });
    alertLock.current = false;
    if (result.success) {
      showToast('Assigned to you.', 'success');
      load();
    } else showToast(result.message || 'Assign failed.', 'error');
  };
  const submitResolve = async () => {
    if (!resolveTarget) return;
    const note = resolveNote.trim();
    if (!note) {
      showToast('Resolution note is required.', 'error');
      return;
    }
    setSaving(true);
    const result = await patchOperationalAlert(resolveTarget.id, {
      status: 'Resolved',
      resolution_note: note,
    });
    setSaving(false);
    if (result.success) {
      showToast('Exception resolved.', 'success');
      setResolveTarget(null);
      setResolveNote('');
      setDetailAlert(null);
      load();
    } else showToast(result.message || 'Resolve failed.', 'error');
  };

  const submitEscalate = async () => {
    if (!escalateTarget) return;
    const reason = escalateReason.trim();
    if (!reason) {
      showToast('Escalation reason is required.', 'error');
      return;
    }
    setSaving(true);
    const result = await patchOperationalAlert(escalateTarget.id, {
      escalate: true,
      escalation_reason: reason,
    });
    setSaving(false);
    if (result.success) {
      showToast('Escalated to organization review.', 'success');
      setEscalateTarget(null);
      setEscalateReason('');
      load();
    } else showToast(result.message || 'Escalate failed.', 'error');
  };

  if (loading && !alerts.length && !loadError) return <LoadingState message="Loading alerts..." />;

  const emptyTitle = view === 'resolved'
    ? 'No resolved exceptions yet'
    : view === 'escalated'
      ? 'No escalated exceptions'
      : 'No open alerts';
  const emptyDesc = loadError
    ? loadError
    : view === 'resolved'
      ? 'Resolved exceptions will appear here with their resolution notes.'
      : view === 'escalated'
        ? (isOperatingManager
          ? 'Branch-escalated exceptions appear here for organization review.'
          : 'Escalated items from this branch appear here for organization review.')
        : category !== 'All' || severityFilter !== 'All' || search.trim() || branchFilter !== 'all'
          ? 'No alerts match the selected filters.'
          : (isOperatingManager
            ? 'No open organization exceptions. Critical field, inventory, and escalated incidents appear here across branches.'
            : 'No urgent items. Refused and dispute follow-ups are decided on Collector Dispatch.');

  return (
    <div className={`page${isOperatingManager ? ' om-alerts-page' : ''}`}>
      <section className="panel content-panel" style={{ marginBottom: 12 }}>
        <div className="list-section-header flex flex-col md:flex-row justify-between gap-3 items-start md:items-center">
          <div style={{ minWidth: 0, flex: '1 1 240px' }}>
            <h3 style={{ margin: 0 }}>Alerts & Exceptions</h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
              {isOperatingManager
                ? (branchFilter === 'all' ? 'All Branches' : (branchOptions.find((b) => String(b.id) === String(branchFilter))?.name || 'Branch'))
                : (branchName === 'All Branches' ? 'Organization-wide view' : (branchName || 'Branch'))}
              {` · ${filtered.length} shown`}
            </p>
          </div>
        </div>
        {isOperatingManager ? (
          <div className="om-alerts-kpi-strip" aria-label="Alert KPIs">
            <div className="om-alerts-kpi">
              <span>Open Alerts</span>
              <strong>{kpiCounts.open}</strong>
            </div>
            <div className="om-alerts-kpi">
              <span>Critical</span>
              <strong>{kpiCounts.critical}</strong>
            </div>
            <div className="om-alerts-kpi">
              <span>Escalated</span>
              <strong>{kpiCounts.escalated}</strong>
            </div>
            <div className="om-alerts-kpi">
              <span>Resolved (7d)</span>
              <strong>{kpiCounts.resolved7d}</strong>
            </div>
          </div>
        ) : null}
      </section>

      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-toolbar" style={{ marginBottom: 12, gap: 12, flexWrap: 'wrap' }}>
          <div className="segmented-control" role="group" aria-label="Status">
            {[
              { key: 'open', label: 'Open' },
              { key: 'escalated', label: 'Escalated' },
              { key: 'resolved', label: 'Resolved' },
            ].map((v) => (
              <button
                key={v.key}
                className={view === v.key ? 'segment active' : 'segment'}
                type="button"
                onClick={() => selectView(v.key)}
              >
                {v.label}
              </button>
            ))}
          </div>
          <div className="segmented-control" role="group" aria-label="Category">
            {categoryOptions.map((f) => (
              <button
                key={f}
                className={category === f ? 'segment active' : 'segment'}
                type="button"
                onClick={() => setCategory(f)}
              >
                {f}
              </button>
            ))}
          </div>
          <div className="alerts-filter-row" role="group" aria-label="Alert filters">
            {isOperatingManager ? (
              <select
                className="filter-select"
                value={branchFilter}
                onChange={(e) => setBranchFilter(e.target.value)}
                aria-label="Branch filter"
              >
                <option value="all">All Branches</option>
                {branchOptions.map((branch) => (
                  <option key={branch.id} value={branch.id}>{branch.name}</option>
                ))}
              </select>
            ) : null}
            <select
              className="filter-select"
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value)}
              aria-label="Severity filter"
            >
              {['All', 'Critical', 'High', 'Medium'].map((level) => (
                <option key={level} value={level}>{level === 'All' ? 'All Severities' : level}</option>
              ))}
            </select>
            <input
              className="filter-input search"
              type="search"
              placeholder="Search title, message…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search alerts"
            />
          </div>
        </div>

        {loadError && !filtered.length ? (
          <EmptyState title="Alerts unavailable" description={loadError} />
        ) : filtered.length ? (
          <>
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Title</th>
                    {isOperatingManager ? <th>Branch</th> : null}
                    <th>Category</th>
                    <th>Severity</th>
                    <th>Created</th>
                    <th>Age</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((a) => {
                    const cue = alertAgeCue(a, agingThresholds);
                    const teaser = alertRemarksTeaser(a);
                    const onDispatch = alertLinksToDispatch(a);
                    const ageStyle = !a.resolved && cue === 'red'
                      ? { color: '#b91c1c', fontWeight: 700 }
                      : !a.resolved && cue === 'amber'
                        ? { color: '#b45309', fontWeight: 600 }
                        : undefined;
                  return (
                    <tr key={a.id}>
                      <td>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'baseline' }}>
                            <strong>{alertListTitle(a)}</strong>
                            {onDispatch ? (
                              <span className="muted" style={{ fontSize: '0.75rem', fontWeight: 600 }}>
                                Also on Dispatch
                              </span>
                            ) : null}
                        </div>
                          {teaser ? (
                            <div className="muted" style={{ fontSize: '0.78rem', marginTop: 2, maxWidth: 420 }}>
                              {teaser}
                            </div>
                        ) : null}
                          {a.escalated ? (
                            <div className="muted" style={{ fontSize: '0.78rem', marginTop: 2, maxWidth: 360 }}>
                              Escalated to OM
                              {a.escalationReason ? `: ${a.escalationReason}` : ''}
                            </div>
                          ) : null}
                      </td>
                      {isOperatingManager ? <td>{a.branch || '—'}</td> : null}
                      <td>{formatAlertDisplayText(a.category || a.type)}</td>
                      <td><Severity severity={alertSeverityLabel(a.severity)} /></td>
                      <td>{formatDisplayDateTime(a.time || a.date)}</td>
                      <td style={ageStyle}>{a.resolved ? '—' : a.ageLabel}</td>
                      <td>
                        <StatusBadge status={a.resolved ? 'Resolved' : (a.escalated ? 'Escalated' : (a.status || 'Open'))} />
                      </td>
                      <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                        <RowActionMenu
                          label="Alert actions"
                          items={[
                            {
                              key: 'view',
                              label: 'View',
                              onSelect: () => setDetailAlert(a),
                            },
                            !a.resolved ? {
                              key: 'resolve',
                              label: 'Resolve',
                              onSelect: () => { setResolveTarget(a); setResolveNote(''); },
                            } : null,
                            !a.resolved && !a.escalated ? {
                              key: 'escalate',
                              label: 'Escalate',
                              onSelect: () => { setEscalateTarget(a); setEscalateReason(''); },
                            } : null,
                          ]}
                        />
                      </td>
                    </tr>
                  );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination {...pagination} />
          </>
        ) : (
          <EmptyState title={emptyTitle} description={emptyDesc} />
        )}
      </section>

      {detailAlert ? (() => {
        const triage = parseAlertTriageFields(detailAlert.message);
        const onDispatch = alertLinksToDispatch(detailAlert);
        const customerValue = [
          triage.customerCode ? `Code ${triage.customerCode}` : null,
          triage.customerId ? `ID ${triage.customerId}` : null,
        ].filter(Boolean).join(' · ') || null;
        return (
          <div
            className="modal-overlay"
            role="dialog"
            aria-modal="true"
            aria-label="Alert details"
            onClick={() => setDetailAlert(null)}
          >
            <div className="modal-content" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
              <h3 style={{ marginTop: 0 }}>{alertListTitle(detailAlert)}</h3>
              {onDispatch ? (
                <p className="muted" style={{ marginTop: 0, fontSize: '0.85rem' }}>
                  Also linked on Collector Dispatch (Needs decision).
                </p>
              ) : null}
              <DetailRowsTable rows={[
                { label: 'Category', value: formatAlertDisplayText(detailAlert.category || detailAlert.type) },
                { label: 'Severity', value: <Severity severity={alertSeverityLabel(detailAlert.severity)} /> },
                { label: 'Status', value: detailAlert.resolved ? 'Resolved' : (detailAlert.escalated ? 'Escalated' : detailAlert.status) },
                isOperatingManager ? { label: 'Branch', value: detailAlert.branch || '—' } : null,
                detailAlert.escalated ? {
                  label: 'Escalation',
                  value: detailAlert.escalationReason
                    ? `Escalated to OM — ${detailAlert.escalationReason}`
                    : 'Escalated to OM',
                } : null,
                triage.collector ? { label: 'Reporter', value: triage.collector } : null,
                customerValue ? { label: 'Customer', value: customerValue } : null,
                triage.workDate ? { label: 'Work date', value: formatDisplayDate(triage.workDate) } : null,
                triage.photo ? { label: 'Photo', value: triage.photo } : null,
                triage.location ? { label: 'Location', value: triage.location } : null,
                triage.reportId ? { label: 'Report #', value: triage.reportId } : null,
                { label: 'Created', value: formatDisplayDateTime(detailAlert.time || detailAlert.date) },
                { label: 'Age', value: detailAlert.ageLabel },
                {
                  label: 'Remarks',
                  value: triage.remarks || (detailAlert.message && !triage.collector ? detailAlert.message : '—'),
                },
                detailAlert.resolutionNote ? { label: 'Resolution', value: detailAlert.resolutionNote } : null,
              ].filter(Boolean)}
              />
              <div className="flex flex-wrap gap-2 justify-end" style={{ marginTop: 12 }}>
                {isOperatingManager && detailAlert.branchId ? (
                  <button
                    className="button secondary"
                    type="button"
                    onClick={() => {
                      setDetailAlert(null);
                      navigate(`/operating-manager/branch-performance/branch/${detailAlert.branchId}`);
                    }}
                  >
                    View branch
                  </button>
                ) : null}
                {alertDeepLink(detailAlert, opsBase) ? (
                  <button
                    className="button secondary"
                    type="button"
                    onClick={() => {
                      const deep = alertDeepLink(detailAlert, opsBase);
                      setDetailAlert(null);
                      navigate(deep);
                    }}
                  >
                    {onDispatch ? 'Open Collector Dispatch' : 'Open decision page'}
                  </button>
                ) : null}
                {!detailAlert.resolved && !detailAlert.escalated && !isOperatingManager ? (
                  <button
                    className="button secondary"
                    type="button"
                    onClick={() => { setEscalateTarget(detailAlert); setEscalateReason(''); }}
                  >
                    Escalate
                  </button>
                ) : null}
                {!detailAlert.resolved ? (
                  <button
                    className="button"
                    type="button"
                    onClick={() => { setResolveTarget(detailAlert); setResolveNote(''); }}
                  >
                    Resolve
                  </button>
                ) : null}
                <button className="button ghost" type="button" onClick={() => setDetailAlert(null)}>Close</button>
              </div>
            </div>
          </div>
        );
      })() : null}

      {resolveTarget ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Resolve exception" onClick={() => !saving && setResolveTarget(null)}>
          <div className="modal-content" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Resolve exception</h3>
            <p className="muted">{alertListTitle(resolveTarget)}</p>
            <label className="field-label" htmlFor="resolve-note">Resolution note</label>
            <textarea
              id="resolve-note"
              className="input"
              rows={4}
              value={resolveNote}
              onChange={(e) => setResolveNote(e.target.value)}
              placeholder="Describe the follow-up completed…"
            />
            <div className="flex gap-2 justify-end" style={{ marginTop: 12 }}>
              <button className="button ghost" type="button" disabled={saving} onClick={() => setResolveTarget(null)}>Cancel</button>
              <button className="button" type="button" disabled={saving} onClick={submitResolve}>
                {saving ? 'Saving…' : 'Resolve'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {escalateTarget ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Escalate exception" onClick={() => !saving && setEscalateTarget(null)}>
          <div className="modal-content" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Escalate to organization</h3>
            <p className="muted">{alertListTitle(escalateTarget)}</p>
            <label className="field-label" htmlFor="escalate-reason">Reason</label>
            <textarea
              id="escalate-reason"
              className="input"
              rows={4}
              value={escalateReason}
              onChange={(e) => setEscalateReason(e.target.value)}
              placeholder="Why does this need OM / org-level intervention?"
            />
            <div className="flex gap-2 justify-end" style={{ marginTop: 12 }}>
              <button className="button ghost" type="button" disabled={saving} onClick={() => setEscalateTarget(null)}>Cancel</button>
              <button className="button" type="button" disabled={saving} onClick={submitEscalate}>
                {saving ? 'Saving…' : 'Escalate'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
function NotificationsPage({
  navigate,
  showToast,
  opsBase
}) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('All');
  const [selectedNotificationId, setSelectedNotificationId] = useSelectedNotificationFlash(650);
  const load = async () => {
    setLoading(true);
    const res = await fetchNotifications();
    if (res.success) {
      setItems((res.data || []).map(row => mapNotificationRow(row, {
        opsBase,
        orgBase: '/operating-manager',
        roleKey: 'branchManager',
      })));
    }
    setLoading(false);
  };
  useEffect(() => {
    load();
  }, [opsBase]);
  const openItem = async (item) => {
    if (!item) return;
    if (item.id) setSelectedNotificationId(String(item.id));
    if (!item.read) {
      markNotificationRead(item.id);
      setItems((prev) => prev.map((row) => (row.id === item.id ? { ...row, read: true, status: 'Read' } : row)));
    }
    const resolved = resolveNotificationNavForRole(item, 'branchManager');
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
    if (filter === 'Unread') return items.filter(n => !n.read);
    if (filter === 'All') return items;
    return items.filter(n => (n.category || n.type || '').toLowerCase().includes(filter.toLowerCase()));
  }, [items, filter]);
  return <div className="page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center">
          <div className="segmented-control">{['All', 'Unread', 'CI', 'Route', 'Delinquency', 'Inventory', 'Staff'].map(f => <button key={f} className={filter === f ? 'segment active' : 'segment'} type="button" onClick={() => setFilter(f)}>{f}</button>)}</div>
          <button className="button" type="button" onClick={async () => {
          const res = await markAllNotificationsRead();
          if (res.success) {
            showToast('All marked read.', 'success');
            load();
          }
        }}>Mark All as Read</button>
        </div>
      </section>
      {loading && !items.length ? <LoadingState message="Loading notifications..." /> : filtered.length ? <div className="notification-list">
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
              <div><h4>{item.title}</h4><p className="text-ink/70">{item.message}</p><span className="notification-time">{formatDisplayDateTime(item.time)}</span></div>
              <div className="notification-actions" onClick={(event) => event.stopPropagation()}>
                {!item.read && <button className="button ghost" type="button" onClick={async () => {
            const res = await markNotificationRead(item.id);
            if (res.success) load();
          }}>Mark Read</button>}
                {item.relatedTo ? <button className="button secondary" type="button" onClick={() => openItem(item)}>Open</button> : null}
              </div>
            </article>)}
        </div> : <EmptyState title="No notifications" description="You're all caught up." />}
    </div>;
}
function ProfilePage({
  navigate,
  showToast,
  opsBase,
  currentUser,
}) {
  return <AccountProfilePanel
    showToast={showToast}
    title="Branch profile"
    extraActions={<>
      <button className="button ghost" type="button" onClick={() => navigate(`${opsBase}/audit-log`)}>Audit log</button>
      <button className="button ghost" type="button" onClick={() => navigate(`${opsBase}/approval-center`)}>Approval center</button>
    </>}
    settings={<SettingsPage embedded navigate={navigate} opsBase={opsBase} showToast={showToast} currentUser={currentUser} />}
  />;
}
function branchActivitySentence(log) {
  return String(log?.what_happened || log?.activity_label || log?.activity || 'Branch activity').trim();
}

function branchActivityDetailRows(log) {
  if (!log) return [];
  return [
    { key: 'when', label: 'When', value: formatDisplayDateTime(log.created_at) },
    {
      key: 'who',
      label: 'Who',
      value: [log.user_name || 'Staff', log.role_name].filter(Boolean).join(' · '),
    },
    { key: 'what', label: 'What happened', value: branchActivitySentence(log) },
    { key: 'category', label: 'Category', value: log.category || '—' },
    log.amount != null ? {
      key: 'amount',
      label: 'Amount',
      value: formatCurrency(log.amount),
    } : null,
    log.customer_name ? { key: 'customer', label: 'Customer', value: log.customer_name } : null,
    log.receipt_number || log.friendly_reference ? {
      key: 'reference',
      label: 'Reference',
      value: log.receipt_number || log.friendly_reference,
    } : null,
    log.notes ? { key: 'notes', label: 'Notes', value: log.notes } : null,
  ].filter(Boolean);
}

function receiptDeepLink(log, opsBase) {
  const receipt = String(log?.receipt_number || '').trim();
  if (!receipt) return null;
  return `${opsBase}/payment-history?search=${encodeURIComponent(receipt)}`;
}

function customerDeepLink(log, opsBase) {
  if (log?.customer_id) return `${opsBase}/customers/${log.customer_id}`;
  const ref = String(log?.affected_record || '');
  const match = ref.match(/^customer:(\d+)/i);
  if (match) return `${opsBase}/customers/${match[1]}`;
  return null;
}

function downloadBranchActivityCsv(rows, filename = 'branch-activity.csv') {
  if (!rows.length) return false;
  const headers = Object.keys(rows[0]);
  const escape = (value) => {
    const text = String(value ?? '');
    if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
    return text;
  };
  const lines = [
    headers.join(','),
    ...rows.map((row) => headers.map((key) => escape(row[key])).join(',')),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
  return true;
}

const AUDIT_CATEGORY_TABS = [
  { key: 'all', label: 'All' },
  { key: 'collections', label: 'Collections' },
  { key: 'credit', label: 'Credit' },
  { key: 'inventory', label: 'Inventory' },
  { key: 'field_operations', label: 'Field Operations' },
  { key: 'users', label: 'Users' },
];

const AUDIT_DATE_PRESETS = [
  { key: 'all', label: 'All dates' },
  { key: 'today', label: 'Today' },
  { key: 'this_week', label: 'This week' },
  { key: 'this_month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
];

function AuditLogPage({
  navigate,
  showToast,
  opsBase,
  branchName,
}) {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [moduleGroup, setModuleGroup] = useState('all');
  const [search, setSearch] = useState('');
  const [staff, setStaff] = useState('');
  const [datePreset, setDatePreset] = useState('all');
  const [viewingLog, setViewingLog] = useState(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState('csv');
  const [exportBusy, setExportBusy] = useState(false);

  const dateRange = useMemo(() => {
    if (datePreset === 'all') return { dateFrom: '', dateTo: '' };
    const range = getPresetDateRange(datePreset);
    return { dateFrom: range.startDate, dateTo: range.endDate };
  }, [datePreset]);

  const load = async () => {
    setLoading(true);
    setError('');
    const result = await getBranchAuditLogs({
      limit: 300,
      module: moduleGroup,
      search: search.trim() || undefined,
      actor: staff.trim() || undefined,
      date_from: dateRange.dateFrom || undefined,
      date_to: dateRange.dateTo || undefined,
    });
    if (result.success) setLogs(result.data || []);
    else {
      setLogs([]);
      setError(result.message || 'Failed to load branch activity.');
    }
    setLoading(false);
  };

  useEffect(() => {
    load();
  }, [moduleGroup, datePreset]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const staffQ = staff.trim().toLowerCase();
    return logs.filter((l) => {
      if (staffQ && !String(l.user_name || '').toLowerCase().includes(staffQ)) return false;
      if (!q) return true;
      return (
        String(l.user_name || '').toLowerCase().includes(q)
        || String(l.category || '').toLowerCase().includes(q)
        || String(branchActivitySentence(l)).toLowerCase().includes(q)
        || String(l.customer_name || '').toLowerCase().includes(q)
        || String(l.receipt_number || l.friendly_reference || '').toLowerCase().includes(q)
        || String(l.notes || '').toLowerCase().includes(q)
      );
    });
  }, [logs, search, staff]);

  const pagination = usePagination(filtered, {
    resetKey: `${moduleGroup}-${datePreset}-${search}-${staff}`,
  });
  const rows = pagination.paginatedData;

  const clearFilters = () => {
    setModuleGroup('all');
    setSearch('');
    setStaff('');
    setDatePreset('all');
  };

  const runExport = () => {
    setExportBusy(true);
    try {
    const exportRowsData = filtered.map((l) => ({
        date_time: formatDisplayDateTime(l.created_at),
        who: [l.user_name || 'Staff', l.role_name].filter(Boolean).join(' · '),
        what_happened: branchActivitySentence(l),
        category: l.category || '—',
        reference: l.receipt_number || l.friendly_reference || '—',
        customer: l.customer_name || '—',
      branch: l.branch_name || branchName || '—',
    }));
      if (!exportRowsData.length) {
        showToast?.('Nothing to export.', 'error');
        return;
      }
      if (exportFormat === 'pdf') {
    const ok = exportRows(exportRowsData, {
          format: 'pdf',
      filename: 'branch-activity',
      title: `Branch Activity — ${branchName || 'Branch'}`,
    });
        if (ok) showToast?.('Branch activity exported as PDF.', 'success');
    else showToast?.('Nothing to export.', 'error');
      } else {
        downloadBranchActivityCsv(exportRowsData);
        showToast?.(`Exported ${exportRowsData.length} filtered row(s) as CSV.`, 'success');
      }
      setExportOpen(false);
    } finally {
      setExportBusy(false);
    }
  };

  if (loading && !logs.length && !error) return <LoadingState message="Loading branch activity…" />;

  const filtersActive = moduleGroup !== 'all' || search || staff || datePreset !== 'all';

  return (
    <div className="page">
      <section className="panel content-panel" style={{ marginBottom: 12 }}>
        <div className="flex flex-col md:flex-row justify-between gap-3 items-start md:items-center">
          <div>
            <h3 style={{ margin: 0 }}>Branch Activity</h3>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Human actions and business events for this branch. Read-only history.
            </p>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
              {branchName === 'All Branches' ? 'Organization-wide view' : (branchName || 'Branch')}
              {` · ${filtered.length} shown`}
            </p>
          </div>
          <button
            className="button secondary"
            type="button"
            disabled={!filtered.length}
            onClick={() => {
              setExportFormat('csv');
              setExportOpen(true);
            }}
          >
            Export File
          </button>
        </div>
      </section>

      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-toolbar suppliers-toolbar audit-logs-toolbar">
          <div className="list-section-controls audit-logs-filters">
            <select
              className="filter-select"
              value={moduleGroup}
              onChange={(e) => setModuleGroup(e.target.value)}
              aria-label="Category"
            >
              {AUDIT_CATEGORY_TABS.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.key === 'all' ? 'All categories' : m.label}
                </option>
              ))}
            </select>
          <input
              className="filter-input search"
              type="search"
              placeholder="Search what happened, staff, customer…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') load(); }}
              aria-label="Search activity"
            />
            <select
              className="filter-select"
              value={datePreset}
              onChange={(e) => setDatePreset(e.target.value)}
              aria-label="Date range"
            >
              {AUDIT_DATE_PRESETS.map((p) => (
                <option key={p.key} value={p.key}>{p.label}</option>
              ))}
            </select>
          <input
              className="filter-input"
              type="search"
              placeholder="Staff name"
              value={staff}
              onChange={(e) => setStaff(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') load(); }}
              aria-label="Staff"
          />
            <button className="button ghost" type="button" onClick={clearFilters}>Clear</button>
          </div>
        </div>

        {error && !filtered.length ? (
          <EmptyState title="Branch activity unavailable" description={error} />
        ) : filtered.length ? (
          <>
          <div className="corvex-table-wrapper">
              <table className="corvex-table" style={{ tableLayout: 'fixed', width: '100%' }}>
              <thead>
                <tr>
                    <th style={{ width: '18%' }}>Date &amp; time</th>
                    <th style={{ width: '18%' }}>Who</th>
                    <th style={{ width: '40%' }}>What happened</th>
                    <th style={{ width: '14%' }}>Category</th>
                    <th style={{ width: '10%' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((l) => {
                    const receiptLink = receiptDeepLink(l, opsBase);
                    const customerLink = customerDeepLink(l, opsBase);
                  return (
                    <tr key={l.audit_id ?? l.log_id}>
                        <td style={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>
                          {formatDisplayDateTime(l.created_at)}
                      </td>
                        <td style={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>
                          <strong>{l.user_name || 'Staff'}</strong>
                          {l.role_name ? (
                            <div className="muted" style={{ fontSize: '0.78rem' }}>{l.role_name}</div>
                        ) : null}
                    </td>
                        <td style={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>
                          {branchActivitySentence(l)}
                        </td>
                        <td style={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>
                          {l.category || '—'}
                        </td>
                        <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                          <RowActionMenu
                            label="Activity actions"
                            items={[
                              {
                                key: 'view',
                                label: 'View details',
                                onSelect: () => setViewingLog(l),
                              },
                              receiptLink ? {
                                key: 'receipt',
                                label: 'Open receipt',
                                onSelect: () => navigate(receiptLink),
                              } : null,
                              customerLink ? {
                                key: 'customer',
                                label: 'Open customer',
                                onSelect: () => navigate(customerLink),
                              } : null,
                            ]}
                          />
                      </td>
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
            title="No branch activity"
            description={filtersActive
              ? 'No records match the selected filters.'
              : 'Collections, credit, approvals, and field actions for this branch will appear here.'}
          />
        )}
      </section>

      <ConfirmModal
        open={exportOpen}
        title="Export File"
        description="Choose a format for the currently filtered activity rows."
        confirmLabel="Export"
        cancelLabel="Cancel"
        busy={exportBusy}
        busyLabel="Exporting…"
        onCancel={() => { if (!exportBusy) setExportOpen(false); }}
        onConfirm={runExport}
      >
        <div className="form-group" style={{ marginTop: 8 }}>
          <label className="muted" htmlFor="branch-activity-export-format">Format</label>
          <select
            id="branch-activity-export-format"
            className="filter-select"
            value={exportFormat}
            disabled={exportBusy}
            onChange={(e) => setExportFormat(e.target.value)}
          >
            <option value="csv">CSV</option>
            <option value="pdf">PDF</option>
          </select>
        </div>
      </ConfirmModal>

      {viewingLog ? (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Branch activity details"
          onClick={() => setViewingLog(null)}
        >
          <div className="modal-content" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between gap-3 items-start">
              <div>
                <h3 style={{ margin: 0 }}>Activity details</h3>
                <p className="muted" style={{ margin: '4px 0 0' }}>{viewingLog.category || 'Branch Activity'}</p>
              </div>
              <button className="button ghost" type="button" onClick={() => setViewingLog(null)}>Close</button>
            </div>
            <div style={{ marginTop: 16 }}>
              <DetailRowsTable rows={branchActivityDetailRows(viewingLog)} />
            </div>
            <div className="flex flex-wrap gap-2 justify-end" style={{ marginTop: 12 }}>
              {receiptDeepLink(viewingLog, opsBase) ? (
                <button
                  className="button secondary"
                  type="button"
                  onClick={() => {
                    const to = receiptDeepLink(viewingLog, opsBase);
                    setViewingLog(null);
                    if (to) navigate(to);
                  }}
                >
                  Open receipt
                </button>
              ) : null}
              {customerDeepLink(viewingLog, opsBase) ? (
                <button
                  className="button secondary"
                  type="button"
                  onClick={() => {
                    const to = customerDeepLink(viewingLog, opsBase);
                    setViewingLog(null);
                    if (to) navigate(to);
                  }}
                >
                  Open customer
                </button>
            ) : null}
          </div>
                </div>
        </div>
      ) : null}
          </div>
  );
}

function SettingsPage({
  navigate,
  opsBase,
  showToast,
  embedded = false,
  currentUser,
}) {
  const isOmPoliciesOwner = currentUser?.role?.slug === 'operating_manager'
    || currentUser?.role?.slug === 'super_admin';
  // OM Org Policies hub — not personal device prefs / Super Admin technical settings.
  if (!embedded && isOmPoliciesOwner) {
    return <OmPoliciesPage showToast={showToast} navigate={navigate} />;
  }
  const canConfigureBranchPayment = currentUser?.role?.slug === 'branch_manager'
    || Boolean(currentUser?.branch);

  return (
    <UserSettingsPanel
      embedded={embedded}
      role="branch"
      paymentOption={canConfigureBranchPayment
        ? <BranchPaymentSettingsPanel showToast={showToast} />
        : null}
    >
      <p className="muted">Profile, approvals, audit history, and notifications for this branch.</p>
      <div className="settings-link-row">
        <button className="button" type="button" onClick={() => navigate(`${opsBase}/profile`)}>Profile</button>
        <button className="button secondary" type="button" onClick={() => navigate(`${opsBase}/approval-center`)}>Approval Center</button>
        <button className="button secondary" type="button" onClick={() => navigate(`${opsBase}/audit-log`)}>Audit Log</button>
        <button className="button ghost" type="button" onClick={() => navigate(`${opsBase}/notifications`)}>Notifications</button>
      </div>
    </UserSettingsPanel>
  );
}

// ── Main export ───────────────────────────────────────────────────────────────
export function BranchManagerPageBody({
  page,
  navigate,
  showToast,
  currentUser
}) {
  const isOperatingManager = currentUser?.role?.slug === 'operating_manager';
  if (!isOperatingManager && !currentUser?.branch) {
    return <section className="panel empty-state">
        <h3>Branch not assigned</h3>
        <p className="text-ink/70">Your account is not linked to a branch. Please contact an administrator.</p>
      </section>;
  }
  const branchName = currentUser?.branch?.name || (isOperatingManager ? 'All Branches' : 'Unassigned Branch');
  const opsBase = isOperatingManager ? '/operating-manager/operations' : '/branch-manager';
  if (!page) return <EmptyState title="Page not found" description="Use the sidebar to open a supported screen." />;
  const p = {
    collectorId: page.params?.collectorId,
    agentId: page.params?.agentId,
    ciId: page.params?.ciId,
    customerId: page.params?.customerId || page.params?.accountId,
    reportId: page.params?.reportId,
    scorecardRole: page.params?.scorecardRole,
    staffId: page.params?.staffId,
    page,
    pageType: page.pageType,
    navigate,
    showToast,
    branchName,
    opsBase,
    currentUser,
  };
  switch (page.pageType) {
    case 'settings':
      return <SettingsPage {...p} />;
    case 'dashboard':
      return <DashboardPage {...p} />;
    case 'customers':
      return <BranchCustomersPage {...p} />;
    case 'officeCollection':
      return <OfficeCollectionPage {...p} />;
    case 'customerDetail':
      return <BranchCustomerDetailPage {...p} />;
    case 'territories':
      return <TerritoriesPage {...p} />;
    case 'userList':
      return (
        <UserListPage
          navigate={navigate}
          showToast={showToast}
          basePath={`${opsBase}/users`}
          lockedBranchId={isOperatingManager ? null : (currentUser?.branch?.id ?? null)}
          allowedRoleSlugs={isOperatingManager ? null : BM_FIELD_ROLE_SLUGS}
        />
      );
    case 'userForm':
      return (
        <UserFormPage
          userId={page.params?.userId}
          navigate={navigate}
          showToast={showToast}
          basePath={`${opsBase}/users`}
          lockedBranchId={isOperatingManager ? null : (currentUser?.branch?.id ?? null)}
          allowedRoleSlugs={isOperatingManager ? null : BM_FIELD_ROLE_SLUGS}
        />
      );
    case 'sawResults':
      return (
        <SawResultsPage
          navigate={navigate}
          showToast={showToast}
          lockedBranchId={isOperatingManager ? null : (currentUser?.branch?.id ?? null)}
          allowRecompute={isOperatingManager}
          customersBasePath={`${opsBase}/customers`}
          mapPath={`${opsBase}/leaflet`}
        />
      );
    case 'fieldActivityReports':
      return <FieldActivityReportsPage {...p} />;
    case 'fieldActivityReportDetail':
      return <FieldActivityReportDetailPage {...p} />;
    case 'branchInventory':
      return (
        <BranchInventoryViewPage
          showToast={showToast}
          branchName={branchName}
          navigate={navigate}
          opsBase={opsBase}
          mode="readonly"
        />
      );
    case 'fieldOperations':
    case 'routePerformance':
      return <FieldOperationsHub {...p} />;
    case 'collectorRoutes':
      return <CollectorsDispatchRoster {...p} />;
    case 'collectorRouteHistory':
      return <CollectorRouteHistoryPage {...p} />;
    case 'collectorAgentRouteHistory':
      return <CollectorRouteHistoryPage {...p} collectorId={p.collectorId} />;
    case 'collectorDetail':
      return <CollectorDispatchDetailPage {...p} />;
    case 'salesSchedules':
      return <SalesAgentsDispatchRoster {...p} />;
    case 'salesAssignmentHistory':
      return <SalesAssignmentHistoryPage {...p} />;
    case 'salesAgentAssignmentHistory':
      return <SalesAssignmentHistoryPage {...p} agentId={p.agentId} />;
    case 'salesAgentDetail':
      return <SalesAgentDispatchDetailPage {...p} />;
    case 'ciQueue':
      return <CreditInvestigationQueuePage {...p} isOperatingManager={isOperatingManager} />;
    case 'ciDetail':
      return <CreditInvestigationDetailPage {...p} />;
    case 'leafletMap':
    case 'leafletTerritory':
    case 'leafletDelinquency':
    case 'leafletProfitability':
      return <BranchLeafletPage pageType={page.pageType} {...p} />;
    case 'reports':
    case 'reportCollection':
    case 'reportSales':
    case 'reportInventory':
    case 'reportDelinquency':
    case 'reportInvoices':
      return <BranchReportsPage {...p} />;
    case 'staffPerformanceScorecard':
      return <StaffPerformanceScorecardPage {...p} />;
    case 'staffPerformance':
    case 'staffCollectors':
    case 'staffSales':
    case 'staffScorecards':
      return <StaffPerformanceListPage {...p} />;
    case 'alerts':
      return <AlertsPage {...p} isOperatingManager={isOperatingManager} />;
    case 'ledger':
      return (
        <OmLedgerPage
          navigate={navigate}
          ledgerPath={BM_LEDGER_PATH}
          panels={{
            payments: () => (
              <CreditHistoryListPage
                navigate={navigate}
                showToast={showToast}
                basePath={`${opsBase}/payment-history`}
                customerBasePath={`${opsBase}/customers`}
                variant="operations"
                embedded
                syncPath={BM_LEDGER_PATH}
                syncParams="tab=payments"
              />
            ),
            receipts: () => (
              <DigitalReceiptsPage
                showToast={showToast}
                embedded
                lockedBranchId={currentUser?.branchId ?? currentUser?.branch?.id}
                navigate={navigate}
                ledgerPath={BM_LEDGER_PATH}
                customerBasePath={`${opsBase}/customers`}
                approvalCenterPath={isOperatingManager ? `${opsBase}/approval-center` : `${opsBase}/approval-center?tab=collections`}
              />
            ),
            sales: () => (
              <SalesHistoryPage
                navigate={navigate}
                showToast={showToast}
                historyBasePath={`${BM_LEDGER_PATH}?tab=sales`}
                getInvoiceDetailPath={(invoiceNumber) => `${opsBase}/sales-history/${encodeURIComponent(invoiceNumber)}`}
                embedded
              />
            ),
          }}
        />
      );
    case 'ledgerRedirect':
      return <OmLedgerLegacyRedirect navigate={navigate} tab="payments" ledgerPath={BM_LEDGER_PATH} />;
    case 'salesInvoice':
      return (
        <InvoiceDetailsPage
          invoiceId={page.params?.invoiceId}
          navigate={navigate}
          showToast={showToast}
          historyBasePath={`${BM_LEDGER_PATH}?tab=sales`}
        />
      );
    case 'creditHistory':
      return (
        <CreditHistoryListPage
          navigate={navigate}
          showToast={showToast}
          basePath={`${opsBase}/payment-history`}
          customerBasePath={`${opsBase}/customers`}
          variant="operations"
        />
      );
    case 'creditDetail':
      return (
        <CreditHistoryDetailPage
          creditId={page.params?.creditId}
          navigate={navigate}
          showToast={showToast}
          basePath={`${opsBase}/payment-history`}
          customerBasePath={`${opsBase}/customers`}
          variant="operations"
        />
      );
    case 'notifications':
      return <NotificationsPage {...p} />;
    case 'approvalCenter':
      return <ApprovalCenterPage {...p} />;
    case 'profile':
      return <ProfilePage {...p} />;
    case 'auditLog':
      return <AuditLogPage {...p} />;
    default:
      return <EmptyState title="Page not found" description="This screen is not configured yet." />;
  }
}