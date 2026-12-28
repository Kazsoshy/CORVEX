import { Pagination } from '../shared/Pagination';
import { StatsGrid, Stats } from '../shared/StatsGrid';
import { stopsClosedDisplay, STOPS_CLOSED_TOOLTIP } from '../../utils/stopsClosed.js';
import { usePagination, DEFAULT_PAGE_SIZE } from '../../hooks/usePagination';
import { StatusBadge } from '../../components/StatusBadge';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AreaChart, Area, BarChart, Bar, LineChart, Line, RadarChart, Radar, PolarGrid, PolarAngleAxis, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, Cell } from 'recharts';
import { AdminPageBody } from '../admin/AdminPageBody';
import { BranchManagerPageBody } from '../branchManager/BranchManagerPageBody';
import { BranchReportsPage } from '../branchManager/BranchReportsPage.jsx';
import { OrgLeafletPage } from './OrgLeafletPage';
import { OmStaffPerformancePage } from './OmStaffPerformancePage.jsx';
import { SawResultsPage } from './SawResultsPage';
import { fetchNotifications, markNotificationRead, markAllNotificationsRead, mapNotificationRow, countUnreadNotifications, resolveNotificationNavForRole } from '../../api/notificationService.js';
import { useSelectedNotificationFlash } from '../../hooks/useNotificationHighlight.js';
import { navigateWithHighlight } from '../../utils/notificationHighlight.js';
import { AccountProfilePanel } from '../shared/AccountProfilePanel';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime, formatPhone } from '../../utils/formatters.js';
import { getPresetDateRange } from '../../utils/analyticsDateRange.js';
import { formatMiddleNameDisplay } from '../../utils/customerDisplay.js';
import { getExecutiveDashboard, getOperatingManagerAnalytics, getPerformanceHistory, savePerformanceTargets } from '../../api/reportsService';
import apiClient from '../../api/apiClient';
import { fetchCustomers, fetchCustomerById, setCustomerBlacklist } from '../../api/salesService';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { CustomerListShell } from '../shared/CustomerListShell';
import { useOverdueView } from '../shared/OverdueAccountsList';
import { RowActionMenu } from '../shared/RowActionMenu';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import {
  CustomerDetailShell,
  OverviewPanel,
  MoneyPanel,
  ActivityPanel,
  LocationPanel,
  TemporaryPortalPasswordModal,
} from '../shared/customerDetail';
import { CUSTOMER_DETAIL_ROLES } from '../../utils/customerDetailModel.js';
import { ChartDrilldownModal } from '../shared/ChartDrilldownModal.jsx';
import { useChartDrilldown } from '../../hooks/useChartDrilldown.js';
import { NavIcon } from '../../navIcons';
import { getCurrentUser } from '../../api/authService';
import { TerritoriesPage } from '../territories/TerritoriesPage';
import { SalesHistoryPage } from '../sales/SalesPageBody';
import { CreditHistoryListPage } from '../shared/CreditHistoryPages.jsx';
import { OmLedgerPage, OmLedgerLegacyRedirect } from './OmLedgerPage.jsx';
import { OmLegacyRedirect } from './OmLegacyRedirect.jsx';
import { OmDashboardPage } from './OmDashboardPage.jsx';
import { OM_LEDGER_PATH, buildLedgerUrl } from '../../utils/omLedgerRoutes.js';
import { InvoiceDetailsPage } from '../sales/InvoiceDetailsPage';
import { useI18n } from '../../i18n/I18nProvider.jsx';
import { DigitalReceiptsPage } from './DigitalReceiptsPage.jsx';
const COLORS = ['#153450', '#0B2133', '#ef4444', '#f59e0b'];
function actionButtonClass(v) {
  if (v === 'secondary') return 'button secondary';
  if (v === 'ghost') return 'button ghost';
  return 'button';
}
function PageToolbar({
  actions,
  onAction
}) {
  if (!actions?.length) return null;
  return <header className="page-toolbar">
      <div className="page-toolbar-main">
        <div className="page-toolbar-actions">
          {actions.map(action => <button key={action.label} className={actionButtonClass(action.variant)} type="button" onClick={() => onAction(action)}>
              {action.label}
            </button>)}
        </div>
      </div>
    </header>;
}
function ChartCard({
  title,
  subtitle,
  children,
  action,
  onAction
}) {
  return <section className="panel content-panel">
      <div className="panel-section-header">
        <div>
          <h3>{title}</h3>
          {subtitle ? <p className="muted" style={{
          margin: '2px 0 0',
          fontSize: '0.85rem'
        }}>{subtitle}</p> : null}
        </div>
        {action ? <button className="button ghost" type="button" onClick={onAction}>{action}</button> : null}
      </div>
      {children}
    </section>;
}
function DashboardPage({
  navigate
}) {
  const { t } = useI18n();
  const currentUser = getCurrentUser();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [recentNotifications, setRecentNotifications] = useState([]);
  const [targetForm, setTargetForm] = useState({ collectionDaily: '', salesDaily: '' });
  const [targetNote, setTargetNote] = useState('');
  const [savingTargets, setSavingTargets] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [filters, setFilters] = useState(() => {
    const range = getPresetDateRange('this_month');
    return {
      preset: 'this_month',
      startDate: range.startDate,
      endDate: range.endDate,
      branchId: 'all',
    };
  });
  useEffect(() => {
    async function load() {
      setLoading(true);
      const [result, notifRes] = await Promise.all([
        getExecutiveDashboard(buildAnalyticsParams(filters)),
        fetchNotifications(),
      ]);
      if (result.success) {
        setData(result.data);
        setError(null);
        setTargetForm({
          collectionDaily: String(result.data.targets?.collectionDaily ?? ''),
          salesDaily: String(result.data.targets?.salesDaily ?? ''),
        });
      } else {
        setError(t('om.dash.loadError'));
      }
      if (notifRes.success) {
        const mapped = (notifRes.data || []).map((row) => mapNotificationRow(row, {
          opsBase: '/operating-manager/operations',
          orgBase: '/operating-manager',
          roleKey: 'operatingManager',
        }));
        setUnreadCount(countUnreadNotifications(mapped));
        setRecentNotifications(mapped.slice(0, 6));
      }
      setLoading(false);
    }
    load();
  }, [reloadKey, filters.preset, filters.startDate, filters.endDate, filters.branchId]);

  async function saveTargets(event) {
    event.preventDefault();
    setSavingTargets(true);
    setTargetNote('');
    const result = await savePerformanceTargets(Number(targetForm.collectionDaily), Number(targetForm.salesDaily));
    setSavingTargets(false);
    if (!result.success) {
      setTargetNote(result.message || 'Failed to save targets.');
      return;
    }
    setTargetNote('Targets saved.');
    setReloadKey((value) => value + 1);
  }

  if (loading) return <LoadingState message={t('om.dash.loading')} />;
  if (error || !data) {
    return <div className="page">
        <section className="panel content-panel" style={{
        borderColor: '#fca5a5',
        background: 'rgba(220,38,38,0.04)'
      }}>
          <p style={{
          color: '#dc2626'
        }}>{error || t('om.dash.noData')}</p>
        </section>
      </div>;
  }

  const periodLabel = data.filters?.label || t('om.dash.selectedPeriod');
  const compareLabel = data.filters?.compareLabel || t('om.dash.previousPeriod');

  // ── Growth rate badge helper ────────────────────────────────────────────────
  function GrowthBadge({
    rate,
    label
  }) {
    if (rate === null || rate === undefined) return <span className="muted" style={{
      fontSize: '0.8rem'
    }}>{t('om.dash.noPriorData')}</span>;
    const up = rate >= 0;
    return <span style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: 4,
      fontSize: '0.8rem',
      fontWeight: 700,
      color: up ? '#2A9B6A' : '#dc2626',
      padding: '2px 8px'
    }}>
        {up ? '▲' : '▼'} {Math.abs(rate)}% {label}
      </span>;
  }

  // ── Derived values ────────────────────────────────────────────────────────
  const topBranch = data.branchSummary.length ? [...data.branchSummary].sort((a, b) => b.totalCollections - a.totalCollections)[0] : null;
  const bottomBranch = data.branchSummary.length ? [...data.branchSummary].sort((a, b) => a.totalCollections - b.totalCollections)[0] : null;
  const BRANCH_PALETTE = ['#153450', '#0B2133', '#ef4444', '#f59e0b'];
  return <div className="page">
      <AnalyticsFilterBar
        filters={filters}
        setFilters={setFilters}
        branchOptions={data.branches || data.branchSummary || []}
        showInlineCustomDateRange
        note={t('om.dash.filterNote')}
      />
      {/* ── Greeting ── */}
      <section className="panel dashboard-greeting">
        <div className="dashboard-greeting-main">
          <p className="dashboard-eyebrow">{t('om.dash.executiveDashboard')}</p>
          <h2>{currentUser?.fullName || 'Operating Manager'}</h2>
          <p className="muted">{formatDisplayDate(new Date())}</p>
        </div>
      </section>

      {/* ── Operational updates (FR-38) ── */}
      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header">
          <div>
            <h3 style={{ margin: 0 }}>{t('om.dash.operationalUpdates')}</h3>
            <p className="text-ink/70" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
              {t('om.dash.operationalUpdatesSub')}
            </p>
          </div>
          <button className="button secondary" type="button" onClick={() => navigate('/operating-manager/notifications')}>
            {t('om.dash.openInbox')}
          </button>
        </div>
        {recentNotifications.length ? (
          <ul className="notification-list" style={{ margin: 0 }}>
            {recentNotifications.map((n) => (
              <li
                key={n.id}
                className={`notification-item${n.read ? '' : ' unread'}${n.relatedTo ? ' is-clickable' : ''}`}
                role={n.relatedTo ? 'link' : undefined}
                tabIndex={n.relatedTo ? 0 : undefined}
                onClick={() => {
                  if (n.relatedTo) navigate(n.relatedTo);
                }}
                onKeyDown={(event) => {
                  if ((event.key === 'Enter' || event.key === ' ') && n.relatedTo) {
                    event.preventDefault();
                    navigate(n.relatedTo);
                  }
                }}
              >
                <div>
                  <strong>{n.title || n.category}</strong>
                  <p className="muted">{n.message}</p>
                  <span className="notification-time">{formatDisplayDateTime(n.time)}</span>
                </div>
                <div className="notification-actions" onClick={(event) => event.stopPropagation()}>
                  {n.relatedTo ? (
                    <button className="button ghost" type="button" onClick={() => navigate(n.relatedTo)}>{t('om.dash.open')}</button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon="reports" title={t('om.dash.noOperationalUpdates.title')} description={t('om.dash.noOperationalUpdates.desc')} />
        )}
      </section>

      {/* ── KPI Cards (all traceable to DB) ── */}
      {/*
          Total Collections  — SUM(amount)           FROM collection_payment  [Eq.5]
          Total Sales        — SUM(total_amount)      FROM sales_invoices      [Eq.6]
          Total Outstanding  — SUM(outstanding_balance) FROM customer_activity [Eq.9]
          Active Collectors  — COUNT(*) role=collector, status=Active
          Sales Visit Compl. — completed sales visits / total sales visits × 100
          Stock Alerts       — COUNT(*) available_stock <= reorder_level
       */}
      <StatsGrid stats={[{
      label: t('om.dash.kpi.totalCollections'),
      value: formatCurrency(data.totalCollections),
      title: `${periodLabel}. Outstanding balance and credit stay the current snapshot.`
    }, {
      label: t('om.dash.kpi.totalSales'),
      value: formatCurrency(data.totalSales),
      title: `${periodLabel}. Draft and cancelled invoices are left out.`
    }, {
      label: t('om.dash.kpi.totalOutstanding'),
      value: formatCurrency(data.totalOutstandingBalance)
    }, {
      label: t('om.dash.kpi.creditLimit'),
      value: formatCurrency(data.totalCreditLimit),
      title: 'Total credit limit on customer accounts.'
    }, {
      label: t('om.dash.kpi.creditUsed'),
      value: formatCurrency(data.creditUsed),
      title: 'Outstanding balance counted against those limits.'
    }, {
      label: t('om.dash.kpi.creditRemaining'),
      value: formatCurrency(data.creditRemaining),
      title: 'Credit limit minus the outstanding balance.'
    }, {
      label: t('om.dash.kpi.overdueAccounts'),
      value: String(data.overdueCount),
      title: 'Customers with an invoice past its due date.'
    }, {
      label: t('om.dash.kpi.routeCompliance'),
      value: `${data.routeCompliance}%`
    }, {
      label: t('om.dash.kpi.stockAlerts'),
      value: String(data.stockAlerts)
    }]} />

      <section className="panel content-panel">
        <div className="panel-section-header">
          <div>
            <h3>{t('om.dash.dailyTargets')}</h3>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.85rem' }}>
              {t('om.dash.dailyTargetsSub')}
            </p>
          </div>
        </div>
        <form onSubmit={saveTargets} style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'end' }}>
          <label style={{ display: 'grid', gap: 4 }}>
            <span className="muted">Collection target</span>
            <input className="filter-input" type="number" min="0.01" step="0.01" value={targetForm.collectionDaily} onChange={(event) => setTargetForm((current) => ({ ...current, collectionDaily: event.target.value }))} />
          </label>
          <label style={{ display: 'grid', gap: 4 }}>
            <span className="muted">Sales target</span>
            <input className="filter-input" type="number" min="0.01" step="0.01" value={targetForm.salesDaily} onChange={(event) => setTargetForm((current) => ({ ...current, salesDaily: event.target.value }))} />
          </label>
          <button className="button" type="submit" disabled={savingTargets}>{savingTargets ? 'Saving…' : 'Save targets'}</button>
          {targetNote ? <span className="muted">{targetNote}</span> : null}
        </form>
      </section>

      {/* ── Growth indicators ── */}
      <section className="panel content-panel">
        <div className="panel-section-header">
          <div>
            <h3>{t('om.dash.periodOverPeriod')}</h3>
            <p className="muted" style={{
            margin: '2px 0 0',
            fontSize: '0.85rem'
          }}>
              {t('om.dash.periodCompare', { current: periodLabel, previous: compareLabel })}
            </p>
          </div>
        </div>
        <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
        gap: 16,
        padding: '8px 0'
      }}>
          {/* Sales Growth Rate (Equation 7) */}
          <div style={{
          padding: 16,
          background: 'var(--surface-2)',
          borderRadius: 10,
          border: '1px solid var(--border)'
        }}>
            <span style={{
            fontSize: '0.78rem',
            fontWeight: 700,
            color: 'var(--text-secondary)',
            textTransform: 'uppercase',
            letterSpacing: '0.06em'
          }}>
              {t('om.dash.salesGrowthRate')}
            </span>
            <div style={{
            fontSize: '1.6rem',
            fontWeight: 800,
            margin: '6px 0 4px',
            color: 'var(--text)'
          }}>
              {data.salesGrowthRate !== null ? `${data.salesGrowthRate >= 0 ? '+' : ''}${data.salesGrowthRate}%` : '—'}
            </div>
            <GrowthBadge rate={data.salesGrowthRate} label={t('om.dash.vsPreviousPeriod')} />
            <p className="muted" style={{
            fontSize: '0.75rem',
            marginTop: 6
          }}>
              SGR = (₱{(data.totalSales / 1000).toFixed(0)}k − ₱{(data.totalSalesPrevious / 1000).toFixed(0)}k) / ₱{(data.totalSalesPrevious / 1000).toFixed(0)}k × 100
            </p>
          </div>
          {/* Collection Growth */}
          <div style={{
          padding: 16,
          background: 'var(--surface-2)',
          borderRadius: 10,
          border: '1px solid var(--border)'
        }}>
            <span style={{
            fontSize: '0.78rem',
            fontWeight: 700,
            color: 'var(--text-secondary)',
            textTransform: 'uppercase',
            letterSpacing: '0.06em'
          }}>
              {t('om.dash.collectionGrowth')}
            </span>
            <div style={{
            fontSize: '1.6rem',
            fontWeight: 800,
            margin: '6px 0 4px',
            color: 'var(--text)'
          }}>
              {data.collectionGrowthRate !== null ? `${data.collectionGrowthRate >= 0 ? '+' : ''}${data.collectionGrowthRate}%` : '—'}
            </div>
            <GrowthBadge rate={data.collectionGrowthRate} label={t('om.dash.vsPreviousPeriod')} />
            <p className="muted" style={{
            fontSize: '0.75rem',
            marginTop: 6
          }}>
              TC = SUM(Ci) — {data.totalCollectionsCount} transactions
            </p>
          </div>
          {/* Total Customers */}
          <div style={{
          padding: 16,
          background: 'var(--surface-2)',
          borderRadius: 10,
          border: '1px solid var(--border)'
        }}>
            <span style={{
            fontSize: '0.78rem',
            fontWeight: 700,
            color: 'var(--text-secondary)',
            textTransform: 'uppercase',
            letterSpacing: '0.06em'
          }}>
              {t('om.dash.totalCustomers')}
            </span>
            <div style={{
            fontSize: '1.6rem',
            fontWeight: 800,
            margin: '6px 0 4px',
            color: 'var(--text)'
          }}>
              {data.totalCustomers}
            </div>
            <span className="muted" style={{
            fontSize: '0.8rem'
          }}>
              {data.activeCustomers} active · {data.overdueCount} past due
            </span>
            <p className="muted" style={{
            fontSize: '0.75rem',
            marginTop: 6
          }}>
              Source: customers table, grouped by branch_id
            </p>
          </div>
          {/* Inventory Health */}
          <div style={{
          padding: 16,
          background: 'var(--surface-2)',
          borderRadius: 10,
          border: '1px solid var(--border)'
        }}>
            <span style={{
            fontSize: '0.78rem',
            fontWeight: 700,
            color: 'var(--text-secondary)',
            textTransform: 'uppercase',
            letterSpacing: '0.06em'
          }}>
              {t('om.dash.inventoryHealth')}
            </span>
            <div style={{
            fontSize: '1.6rem',
            fontWeight: 800,
            margin: '6px 0 4px',
            color: 'var(--text)'
          }}>
              {data.inventoryHealth}%
            </div>
            <span className="muted" style={{
            fontSize: '0.8rem'
          }}>
              {data.stockAlerts} product{data.stockAlerts !== 1 ? 's' : ''} at or below reorder point
            </span>
            <p className="muted" style={{
            fontSize: '0.75rem',
            marginTop: 6
          }}>
              In-stock items ÷ monitored items × 100
            </p>
          </div>
        </div>
      </section>

      {/* ── Collection trend + Sales trend (daily 7-day) ── */}
      <div className="grid two-up">
        <ChartCard title={t('om.dash.collectionTrend', { period: periodLabel })} subtitle={t('om.dash.collectionTrendSub')}>
          <ResponsiveContainer width="100%" height={220}>
            <AreaChart data={data.collectionTrend}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis dataKey="label" tick={{
              fontSize: 12
            }} />
              <YAxis tick={{
              fontSize: 11
            }} tickFormatter={v => `${(v / 1000).toFixed(0)}k`} />
              <Tooltip formatter={v => formatCurrency(v)} />
              <Legend />
              <Area type="monotone" dataKey="target" name={t('om.dash.chart.target')} stroke="var(--border)" fill="var(--border)" strokeWidth={2} strokeDasharray="5 5" />
              <Area type="monotone" dataKey="amount" name={t('om.dash.chart.collected')} stroke="#153450" fill="#153450" fillOpacity={0.12} strokeWidth={2} />
            </AreaChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard title={t('om.dash.salesTrend', { period: periodLabel })} subtitle={t('om.dash.salesTrendSub')}>
          <ResponsiveContainer width="100%" height={220}>
            <AreaChart data={data.salesTrend}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis dataKey="label" tick={{
              fontSize: 12
            }} />
              <YAxis tick={{
              fontSize: 11
            }} tickFormatter={v => `${(v / 1000).toFixed(0)}k`} />
              <Tooltip formatter={v => formatCurrency(v)} />
              <Legend />
              <Area type="monotone" dataKey="target" name={t('om.dash.chart.target')} stroke="var(--border)" fill="var(--border)" strokeWidth={2} strokeDasharray="5 5" />
              <Area type="monotone" dataKey="amount" name={t('om.dash.chart.sales')} stroke="#0B2133" fill="#0B2133" fillOpacity={0.12} strokeWidth={2} />
            </AreaChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>

      {/* ── Branch comparison bar chart ── */}
      {data.branchSummary.length > 1 && <ChartCard title={t('om.dash.branchComparison')} subtitle={t('om.dash.branchComparisonSub')}>
          <ResponsiveContainer width="100%" height={260}>
            <BarChart data={data.branchSummary.map(b => ({
          name: b.branchName.replace(' Branch', ''),
          Collections: b.totalCollections,
          Sales: b.totalSales,
          Outstanding: b.totalOutstanding
        }))}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis dataKey="name" tick={{
            fontSize: 12
          }} />
              <YAxis tick={{
            fontSize: 11
          }} tickFormatter={v => `${(v / 1000).toFixed(0)}k`} />
              <Tooltip formatter={v => formatCurrency(v)} />
              <Legend />
              <Bar dataKey="Collections" name={t('om.dash.chart.collections')} fill="#153450" radius={[4, 4, 0, 0]} />
              <Bar dataKey="Sales" name={t('om.dash.chart.sales')} fill="#0B2133" radius={[4, 4, 0, 0]} />
              <Bar dataKey="Outstanding" name={t('om.dash.chart.outstanding')} fill="#ef4444" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>}

      {/* ── Branch summary table (Table 14 equivalent) ── */}
      <section className="panel content-panel">
        <div className="panel-section-header">
          <div>
            <h3>{t('om.dash.branchSummary')}</h3>
            <p className="muted" style={{
            margin: '2px 0 0',
            fontSize: '0.85rem'
          }}>
              Table 14 — Real database values · Current month
            </p>
          </div>
        </div>
        <div className="table-shell">
          <table className="corvex-table">
            <thead>
              <tr>
                <th>Branch</th>
                <th>Total Collections</th>
                <th>Total Sales</th>
                <th>Available Inventory</th>
                <th>Outstanding Balance</th>
                <th>Customers</th>
              </tr>
            </thead>
            <tbody>
              {data.branchSummary.length === 0 ? <tr><td colSpan={6}><EmptyState compact icon="branch" title="No branch data available." /></td></tr> : data.branchSummary.map(b => {
              const inv = data.inventoryByBranch.find(i => i.branchId === b.branchId);
              return <tr key={b.branchId}>
                    <td><strong>{b.branchName}</strong></td>
                    <td>{formatCurrency(b.totalCollections)}</td>
                    <td>{formatCurrency(b.totalSales)}</td>
                    <td>{inv ? `${inv.totalAvailable.toLocaleString()} units` : '—'}</td>
                    <td>{formatCurrency(b.totalOutstanding)}</td>
                    <td>{b.customerCount} ({b.activeCustomers} active)</td>
                  </tr>;
            })}
            </tbody>
          </table>
        </div>
      </section>

      {/* ── Top vs Bottom Branch ── */}
      {data.branchSummary.length > 1 && topBranch && bottomBranch && <div className="grid two-up">
          <div className="analytics-card" style={{
        background: 'rgba(16,185,129,0.08)',
        border: '1px solid rgba(16,185,129,0.2)',
        borderRadius: 12,
        padding: 20
      }}>
            <span style={{
          fontSize: '0.72rem',
          fontWeight: 700,
          color: '#2A9B6A',
          textTransform: 'uppercase',
          letterSpacing: '0.08em'
        }}>
              Top Performer (by Collections)
            </span>
            <strong style={{
          display: 'block',
          fontSize: '1.1rem',
          marginTop: 6
        }}>{topBranch.branchName}</strong>
            <span className="muted" style={{
          fontSize: '0.85rem'
        }}>
              Collections: {formatCurrency(topBranch.totalCollections)} · Sales: {formatCurrency(topBranch.totalSales)}
            </span>
            <p className="muted" style={{
          fontSize: '0.75rem',
          marginTop: 6
        }}>
              Measure: SUM(amount) FROM collection_payment WHERE branch_id = {topBranch.branchId}
            </p>
          </div>
          <div className="analytics-card" style={{
        background: 'rgba(239,68,68,0.08)',
        border: '1px solid rgba(239,68,68,0.2)',
        borderRadius: 12,
        padding: 20
      }}>
            <span style={{
          fontSize: '0.72rem',
          fontWeight: 700,
          color: '#dc2626',
          textTransform: 'uppercase',
          letterSpacing: '0.08em'
        }}>
              Lowest Collections
            </span>
            <strong style={{
          display: 'block',
          fontSize: '1.1rem',
          marginTop: 6
        }}>{bottomBranch.branchName}</strong>
            <span className="muted" style={{
          fontSize: '0.85rem'
        }}>
              Collections: {formatCurrency(bottomBranch.totalCollections)} · Outstanding: {formatCurrency(bottomBranch.totalOutstanding)}
            </span>
            <p className="muted" style={{
          fontSize: '0.75rem',
          marginTop: 6
        }}>
              Measure: SUM(amount) FROM collection_payment WHERE branch_id = {bottomBranch.branchId}
            </p>
          </div>
        </div>}

      <PerformanceHistoryPanel />
      {/* ── Staff & Operations metrics ── */}
      <section className="panel content-panel">
        <div className="panel-section-header"><h3>Staff &amp; Operations Metrics</h3></div>
        <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
        gap: 16,
        padding: '8px 0'
      }}>
          {[{
          label: 'Active Collectors',
          value: data.activeCollectors,
          source: 'users, role=collector, status=Active'
        }, {
          label: 'Active Sales Agents',
          value: data.activeSalesAgents,
          source: 'users, role=sales_staff, status=Active'
        }, {
          label: 'Route Compliance',
          value: `${data.routeCompliance}%`,
          source: 'field_visits: Completed/Total × 100'
        }, {
          label: 'Sales Visit Compl.',
          value: `${data.salesVisitCompletion}%`,
          source: 'field_visits: type=Sales Completed/Total × 100'
        }, {
          label: 'Total Customers',
          value: data.totalCustomers,
          source: 'customers table COUNT(*)'
        }, {
          label: 'Overdue Accounts',
          value: data.overdueCount,
          source: 'sales_invoices: due date before today and still unpaid'
        }].map(m => <div key={m.label} style={{
          padding: 14,
          background: 'var(--surface-2)',
          borderRadius: 10,
          border: '1px solid var(--border)'
        }}>
              <span style={{
            fontSize: '0.75rem',
            fontWeight: 700,
            color: 'var(--text-secondary)',
            textTransform: 'uppercase',
            letterSpacing: '0.05em',
            display: 'block'
          }}>{m.label}</span>
              <strong style={{
            fontSize: '1.5rem',
            display: 'block',
            margin: '4px 0'
          }}>{m.value}</strong>
              <span className="muted" style={{
            fontSize: '0.7rem'
          }}>{m.source}</span>
            </div>)}
        </div>
      </section>

      <PageToolbar actions={[{
      label: 'Compare Branches',
      to: '/operating-manager/reports?tab=comparison'
    }, {
      label: 'Network Map',
      to: '/operating-manager/leaflet',
      variant: 'secondary'
    }, {
      label: 'Reports',
      to: '/operating-manager/reports',
      variant: 'secondary'
    }]} onAction={a => navigate(a.to)} />

    </div>;
}

// ── PerformanceHistoryPanel — historical data from performance_summary ────────
function PerformanceHistoryPanel() {
  const [perfData, setPerfData] = useState(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    async function load() {
      setLoading(true);
      const result = await getPerformanceHistory();
      if (result.success) setPerfData(result.data);
      setLoading(false);
    }
    load();
  }, []);
  if (loading) return <section className="panel content-panel">
      <div className="panel-section-header"><h3>Historical Branch Performance</h3></div>
      <p className="muted" style={{
      padding: '16px 0'
    }}>Loading performance history...</p>
    </section>;
  if (!perfData || !perfData.byBranch?.length) return null;
  const periodMap = {};
  perfData.byBranch.forEach(branch => {
    branch.data.forEach(pt => {
      if (!periodMap[pt.period]) periodMap[pt.period] = {
        period: pt.period
      };
      periodMap[pt.period][branch.branchName.replace(' Branch', '') + ' Sales'] = pt.totalSales;
      periodMap[pt.period][branch.branchName.replace(' Branch', '') + ' Colltns'] = pt.totalCollections;
    });
  });
  const chartData = Object.values(periodMap);
  const PALETTE = ['#153450', '#0B2133', '#5F7385', '#ef4444', '#f59e0b', '#153450'];
  const lineKeys = [];
  perfData.byBranch.forEach((branch, i) => {
    lineKeys.push({
      key: branch.branchName.replace(' Branch', '') + ' Sales',
      color: PALETTE[i * 2 % PALETTE.length]
    });
    lineKeys.push({
      key: branch.branchName.replace(' Branch', '') + ' Colltns',
      color: PALETTE[(i * 2 + 1) % PALETTE.length]
    });
  });
  return <section className="panel content-panel">
      <div className="panel-section-header">
        <div>
          <h3>Historical Branch Performance</h3>
          <p className="muted" style={{
          margin: '2px 0 0',
          fontSize: '0.85rem'
        }}>
            Source: performance_summary — total_sales, total_collections, inventory_accuracy
          </p>
        </div>
      </div>
      <ResponsiveContainer width="100%" height={260}>
        <LineChart data={chartData}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
          <XAxis dataKey="period" tick={{
          fontSize: 11
        }} />
          <YAxis tick={{
          fontSize: 11
        }} tickFormatter={v => `${(v / 1000).toFixed(0)}k`} />
          <Tooltip formatter={v => formatCurrency(v)} />
          <Legend />
          {lineKeys.map(l => <Line key={l.key} type="monotone" dataKey={l.key} stroke={l.color} strokeWidth={2} dot={false} />)}
        </LineChart>
      </ResponsiveContainer>
      <div className="table-shell" style={{
      marginTop: 16
    }}>
        <table className="corvex-table">
          <thead><tr><th>Branch</th><th>Latest Sales</th><th>Latest Collections</th><th>Inventory Accuracy</th></tr></thead>
          <tbody>
            {perfData.byBranch.map(branch => {
            const latest = branch.data[branch.data.length - 1];
            if (!latest) return null;
            return <tr key={branch.branchName}>
                  <td><strong>{branch.branchName}</strong></td>
                  <td>{formatCurrency(latest.totalSales)}</td>
                  <td>{formatCurrency(latest.totalCollections)}</td>
                  <td>{latest.inventoryAccuracy}%</td>
                </tr>;
          })}
          </tbody>
        </table>
      </div>
    </section>;
}
function BranchDetailPage({
  branchId,
  navigate
}) {
  const [branchMeta, setBranchMeta] = useState(null);
  const [metaLoading, setMetaLoading] = useState(true);
  const [metaError, setMetaError] = useState(null);
  const filters = useMemo(() => ({
    preset: 'this_month',
    startDate: '',
    endDate: '',
    branchId: branchId != null && branchId !== '' ? String(branchId) : 'all',
  }), [branchId]);
  const {
    data,
    loading,
    error
  } = useOperatingManagerAnalytics(filters);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (branchId == null || branchId === '') {
        setMetaLoading(false);
        setMetaError('Branch not found');
        return;
      }
      setMetaLoading(true);
      setMetaError(null);
      try {
        const res = await apiClient.get(`/branches/${branchId}`);
        if (cancelled) return;
        if (res.data?.success) {
          setBranchMeta(res.data.data);
        } else {
          setBranchMeta(null);
          setMetaError(res.data?.message || 'Branch not found');
        }
      } catch (err) {
        if (!cancelled) {
          setBranchMeta(null);
          setMetaError(err.response?.data?.message || 'Failed to load branch.');
        }
      } finally {
        if (!cancelled) setMetaLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [branchId]);

  if (loading || metaLoading) return <LoadingState message="Loading branch details…" />;
  if (metaError || !branchMeta) {
    return <EmptyState
      title="Branch not found"
      description={metaError || 'Select a branch from Branch Comparison.'}
      actionLabel="Back"
      onAction={() => navigate('/operating-manager/reports?tab=comparison')}
    />;
  }
  if (error || !data) {
    return <EmptyState title="Branch analytics unavailable" description={error || 'No analytics data available for this branch.'} />;
  }

  const summary = data.summary || {};
  const row = (data.branchSummary || []).find((b) => String(b.branchId) === String(branchId))
    || (data.branchSummary || [])[0]
    || {};
  const branchName = branchMeta.branch_name || row.branchName || 'Branch';
  const collections = Number(row.totalCollections ?? summary.totalCollections) || 0;
  const sales = Number(row.totalSales ?? summary.totalSales) || 0;
  const outstanding = Number(row.totalOutstanding ?? summary.totalOutstandingBalance) || 0;
  const stops = stopsClosedDisplay(row.stopsAssigned != null ? row : summary);
  const inventoryHealth = Number(row.inventoryHealth ?? summary.inventoryHealth) || 0;
  const salesVisitCompletion = Number(summary.salesVisitCompletion) || 0;
  const performanceScore = Number(summary.performanceScore);
  const overdueCount = Number(summary.overdueCount) || 0;
  const collectionShare = Math.max(0, Math.min(100, Math.round(
    collections > 0 || outstanding > 0
      ? (collections / Math.max(collections + outstanding, 1)) * 100
      : 0
  )));
  const kpiData = [
    { metric: 'Stops closed', value: stops.pct ?? 0 },
    { metric: 'Sales Visits', value: salesVisitCompletion },
    { metric: 'Inventory', value: inventoryHealth },
    { metric: 'Collections', value: collectionShare },
  ];
  const activeStaff = branchMeta.active_staff
    ?? ((Number(summary.activeCollectors) || 0) + (Number(summary.activeSalesAgents) || 0));
  const customerCount = row.customerCount ?? branchMeta.customer_count ?? summary.totalCustomers ?? '—';

  return <div className="page">
      <section className="panel dashboard-greeting">
        <div className="dashboard-greeting-main">
          <p className="dashboard-eyebrow"><StatusBadge status={branchMeta.status} /></p>
          <h2>{branchName}</h2>
          <p className="muted">
            {[branchMeta.address, branchMeta.region].filter(Boolean).join(' · ') || 'No address on file'}
          </p>
          <p className="muted" style={{ marginTop: 4, fontSize: '0.85rem' }}>
            {formatPhone(branchMeta.contact_no || branchMeta.phone)}
            {branchMeta.email ? ` · ${branchMeta.email}` : ''}
            {branchMeta.manager_name ? ` · Manager: ${branchMeta.manager_name}` : ''}
          </p>
        </div>
      </section>

      <StatsGrid stats={[
        Number.isFinite(performanceScore)
          ? { label: 'Performance Score', value: `${performanceScore}/100` }
          : null,
        { label: 'Stops closed', value: stops.value, sub: stops.sub, title: STOPS_CLOSED_TOOLTIP },
        { label: 'Sales Visit Completion', value: `${salesVisitCompletion}%` },
        { label: 'Inventory Health', value: `${inventoryHealth}%` },
        { label: 'Collections (period)', value: formatCurrency(collections) },
        { label: 'Sales (period)', value: formatCurrency(sales) },
        { label: 'Outstanding Balance', value: formatCurrency(outstanding) },
        { label: 'Overdue Accounts', value: String(overdueCount) },
        { label: 'Active Staff', value: String(activeStaff) },
        { label: 'Customers', value: String(customerCount) },
      ].filter(Boolean)} />

      <div className="grid two-up">
        <ChartCard title="KPI Profile" subtitle="Live metrics for the selected period">
          <ResponsiveContainer width="100%" height={240}>
            <RadarChart data={kpiData}>
              <PolarGrid stroke="var(--border)" />
              <PolarAngleAxis dataKey="metric" tick={{ fontSize: 12 }} />
              <Radar name={branchName} dataKey="value" stroke="#153450" fill="#153450" fillOpacity={0.18} />
              <Tooltip formatter={(v) => `${v}%`} />
            </RadarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard title="Financial Overview" subtitle="Recorded amounts for the selected period">
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={[
              { name: 'Collections', amount: collections },
              { name: 'Sales', amount: sales },
              { name: 'Outstanding', amount: outstanding },
            ]}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis dataKey="name" tick={{ fontSize: 12 }} />
              <YAxis tick={{ fontSize: 11 }} tickFormatter={(v) => `${(v / 1000).toFixed(0)}k`} />
              <Tooltip formatter={(v) => formatCurrency(v)} />
              <Bar dataKey="amount" radius={[4, 4, 0, 0]}>
                {[0, 1, 2].map((i) => <Cell key={i} fill={COLORS[i]} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>

      <PageToolbar actions={[{
      label: 'View Network Map',
      to: '/operating-manager/leaflet',
      variant: 'secondary'
    }, {
      label: 'View Alerts',
      to: '/operating-manager/operations/alerts',
      variant: 'secondary'
    }, {
      label: 'Back',
      to: '/operating-manager/reports?tab=comparison',
      variant: 'ghost'
    }]} onAction={(a) => navigate(a.to)} />
    </div>;
}
function NotificationsPage({
  navigate,
  showToast
}) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedNotificationId, setSelectedNotificationId] = useSelectedNotificationFlash(650);
  const opsBase = '/operating-manager/operations';
  const load = async () => {
    setLoading(true);
    const res = await fetchNotifications();
    if (res.success) {
      setItems((res.data || []).map(row => mapNotificationRow(row, {
        opsBase,
        orgBase: '/operating-manager',
        roleKey: 'operatingManager',
      })));
    }
    setLoading(false);
  };
  useEffect(() => {
    load();
  }, []);
  const markRead = async (id) => {
    const res = await markNotificationRead(id);
    if (res.success) load();
  };
  const markAllRead = async () => {
    const res = await markAllNotificationsRead();
    if (res.success) {
      showToast('All marked as read.', 'success');
      load();
    }
  };
  const openItem = async (n) => {
    if (!n) return;
    if (n.id) setSelectedNotificationId(String(n.id));
    if (!n.read) {
      markNotificationRead(n.id);
      setItems((prev) => prev.map((row) => (row.id === n.id ? { ...row, read: true, status: 'Read' } : row)));
    }
    const resolved = resolveNotificationNavForRole(n, 'operatingManager');
    window.setTimeout(() => {
      if (resolved?.path) {
        navigateWithHighlight(navigate, resolved.path, {
          id: resolved.id,
          notificationId: n.id,
        });
      } else {
        showToast?.('No related record is available for this notification.', 'info');
      }
    }, 180);
  };
  if (loading && !items.length) return <LoadingState message="Loading notifications..." />;
  return <div className="page">
      <PageToolbar actions={[{
      label: 'Mark All as Read',
      variant: 'secondary'
    }]} onAction={markAllRead} />
      {items.length === 0 ? <EmptyState title="No notifications" description="You're all caught up." /> : <ul className="notification-list">
          {items.map(n => <li
            key={n.id}
            className={`notification-item${n.read ? '' : ' unread'}${n.relatedTo ? ' is-clickable' : ''}${selectedNotificationId != null && String(selectedNotificationId) === String(n.id) ? ' is-selected' : ''}`}
            role={n.relatedTo ? 'link' : undefined}
            tabIndex={n.relatedTo ? 0 : undefined}
            onClick={() => openItem(n)}
            onKeyDown={(event) => {
              if ((event.key === 'Enter' || event.key === ' ') && n.relatedTo) {
                event.preventDefault();
                openItem(n);
              }
            }}
          >
              <div><strong>{n.title || n.category}</strong><p className="muted">{n.message}</p><span className="notification-time">{formatDisplayDateTime(n.time)}</span></div>
              <div className="notification-actions" onClick={(event) => event.stopPropagation()}>
                {!n.read ? <button className="button ghost" type="button" onClick={() => markRead(n.id)}>Mark Read</button> : null}
                {n.relatedTo ? <button className="button ghost" type="button" onClick={() => openItem(n)}>Open Record</button> : null}
              </div>
            </li>)}
        </ul>}
    </div>;
}

// ── Customer Records ──────────────────────────────────────────────────────────
function CustomerRecordsPage({
  navigate
}) {
  const [search, setSearch] = useState('');
  const [branchFilter, setBranchFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('All');
  const [customers, setCustomers] = useState([]);
  const [branchOptions, setBranchOptions] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    async function load() {
      setLoading(true);
      const [result, branchesRes] = await Promise.all([
        fetchCustomers({ limit: 200, page: 1 }),
        apiClient.get('/branches').catch(() => null),
      ]);
      if (result.success) setCustomers(result.data || []);
      if (branchesRes?.data?.success) {
        setBranchOptions(
          (branchesRes.data.data || [])
            .map((b) => b.branch_name)
            .filter(Boolean)
            .sort((a, b) => a.localeCompare(b))
        );
      } else {
        const fromCustomers = [...new Set((result.data || []).map((r) => r.branch_name).filter(Boolean))];
        fromCustomers.sort((a, b) => a.localeCompare(b));
        setBranchOptions(fromCustomers);
      }
      setLoading(false);
    }
    load();
  }, []);
  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    return customers.filter(r => {
      const matchSearch = !q || `${r.first_name} ${r.last_name}`.toLowerCase().includes(q) || (r.address || '').toLowerCase().includes(q) || (r.contact_phone || '').includes(q);
      const matchBranch = branchFilter === 'All' || r.branch_name === branchFilter;
      const matchStatus = statusFilter === 'All' || r.status === statusFilter;
      return matchSearch && matchBranch && matchStatus;
    });
  }, [search, branchFilter, statusFilter, customers]);
  const pagination = usePagination(filtered, {
    pageSize: DEFAULT_PAGE_SIZE,
    resetKey: `${search}|${branchFilter}|${statusFilter}`,
  });
  const rows = pagination.paginatedData;
  const overdue = useOverdueView({
    branchId: branchFilter === 'All'
      ? null
      : customers.find((r) => r.branch_name === branchFilter)?.branch_id || null,
    showBranch: true,
    showCollector: true,
    onOpen: (row) => navigate(`/operating-manager/customers/${row.customer_id}`),
  });
  if (overdue.view) return overdue.view;
  return (
    <CustomerListShell
      title="Customers"
      count={filtered.length}
      headerActions={overdue.toggle}
      loading={loading}
      loadingMessage="Loading customer records..."
      hasRows={filtered.length > 0}
      pagination={pagination}
      emptyTitle="No records found"
      emptyDescription="Adjust your search or filters."
      onEmptyAction={() => {
        setSearch('');
        setBranchFilter('All');
        setStatusFilter('All');
      }}
      filters={(
        <>
          <input
            className="filter-input search"
            type="search"
            placeholder="Search by customer name, address, or contact phone"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search customers"
          />
          <select
            className="filter-select"
            value={branchFilter}
            onChange={(e) => setBranchFilter(e.target.value)}
            aria-label="Filter by branch"
          >
            <option value="All">All Branches</option>
            {branchOptions.map((name) => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>
          <select
            className="filter-select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
          >
            {['All', 'Active', 'Inactive'].map((s) => (
              <option key={s} value={s}>{s === 'All' ? 'All Statuses' : s}</option>
            ))}
          </select>
        </>
      )}
      tableHead={(
        <tr>
          <th>Name</th>
          <th>Branch</th>
          <th>Address</th>
          <th>Contact Phone</th>
          <th>Status</th>
          <th>Actions</th>
        </tr>
      )}
    >
      {rows.map((r) => {
        const detailPath = `/operating-manager/customers/${r.customer_id}`;
        const displayName = `${r.first_name || ''} ${r.last_name || ''}`.trim() || 'Customer';
        return (
          <tr
            key={r.customer_id}
            className="clickable-row"
            onClick={() => navigate(detailPath)}
          >
            <td><strong>{displayName}</strong></td>
            <td>{r.branch_name}</td>
            <td>{r.address}</td>
            <td>{formatPhone(r.contact_phone)}</td>
            <td><StatusBadge status={r.status} /></td>
            <td className="table-actions" onClick={(e) => e.stopPropagation()}>
              <RowActionMenu
                label={`Actions for ${displayName}`}
                items={[
                  {
                    key: 'view',
                    label: 'View',
                    onSelect: () => navigate(detailPath),
                  },
                ]}
              />
            </td>
          </tr>
        );
      })}
    </CustomerListShell>
  );
}
function CustomerDetailPage({
  customerId,
  navigate,
  showToast,
}) {
  const [customer, setCustomer] = useState(null);
  const [loading, setLoading] = useState(true);
  const [blacklistBusy, setBlacklistBusy] = useState(false);
  const [portalPasswordOpen, setPortalPasswordOpen] = useState(false);
  useEffect(() => {
    async function load() {
      setLoading(true);
      const result = await fetchCustomerById(customerId);
      if (result.success) setCustomer(result.data);
      else setCustomer(null);
      setLoading(false);
    }
    load();
  }, [customerId]);

  const handleBlacklistChange = async ({ blacklisted, reason }) => {
    if (!customer) return;
    setBlacklistBusy(true);
    const res = await setCustomerBlacklist(customer.customer_id, { blacklisted, reason });
    setBlacklistBusy(false);
    if (res.success) {
      showToast?.(res.message || (blacklisted ? 'Account blacklisted.' : 'Blacklist cleared.'), 'success');
      const refreshed = await fetchCustomerById(customerId);
      if (refreshed.success) setCustomer(refreshed.data);
    } else {
      showToast?.(res.message || 'Could not update blacklist.', 'error');
    }
  };

  if (loading || !customer) {
    return (
      <CustomerDetailShell
        role={CUSTOMER_DETAIL_ROLES.operating_manager}
        customer={customer}
        loading={loading}
        notFound={!loading && !customer}
        backLabel="Back to Customer Records"
        onBack={() => navigate('/operating-manager/customers')}
      />
    );
  }

  const portalActive = String(customer.portal_status || '').toLowerCase() === 'active';
  const portalRecoveryContent = portalActive ? (
    <div>
      <h3 className="customer-detail-section__title" style={{ marginTop: 0 }}>Portal password recovery</h3>
      <p className="muted" style={{ marginTop: 4 }}>
        If this customer forgot their portal password, issue a temporary password and hand it over securely
        (phone or in person). They must change it on next sign-in.
      </p>
      <button
        className="button secondary"
        type="button"
        style={{ minHeight: 44, marginTop: 12 }}
        onClick={() => setPortalPasswordOpen(true)}
      >
        Issue temporary portal password
      </button>
    </div>
  ) : null;

  return (
    <>
      <CustomerDetailShell
        role={CUSTOMER_DETAIL_ROLES.operating_manager}
        customer={customer}
        backLabel="Back to Customer Records"
        onBack={() => navigate('/operating-manager/customers')}
        overview={(
          <OverviewPanel
            role={CUSTOMER_DETAIL_ROLES.operating_manager}
            customer={customer}
            portalContent={portalRecoveryContent}
          />
        )}
        money={(
          <MoneyPanel
            role={CUSTOMER_DETAIL_ROLES.operating_manager}
            customer={customer}
            onBlacklistChange={handleBlacklistChange}
            blacklistBusy={blacklistBusy}
          />
        )}
        activity={<ActivityPanel role={CUSTOMER_DETAIL_ROLES.operating_manager} customer={customer} />}
        location={(
          <LocationPanel
            role={CUSTOMER_DETAIL_ROLES.operating_manager}
            customer={customer}
            showToast={showToast}
            onCustomerUpdated={(patch) => {
              setCustomer((prev) => (prev ? { ...prev, ...patch } : prev));
            }}
          />
        )}
      />
      {portalPasswordOpen ? (
        <TemporaryPortalPasswordModal
          customer={customer}
          showToast={showToast}
          onClose={() => setPortalPasswordOpen(false)}
        />
      ) : null}
    </>
  );
}
function ProfilePage({
  showToast
}) {
  return <AccountProfilePanel
    showToast={showToast}
    title="Operating manager profile"
    settingsRole="personal"
  />;
}
const ANALYTIC_RANGE_OPTIONS = [{
  value: 'today',
  label: 'Today'
}, {
  value: 'yesterday',
  label: 'Yesterday'
}, {
  value: 'this_week',
  label: 'This Week'
}, {
  value: 'last_week',
  label: 'Last Week'
}, {
  value: 'this_month',
  label: 'This Month'
}, {
  value: 'last_month',
  label: 'Last Month'
}, {
  value: 'this_quarter',
  label: 'This Quarter'
}, {
  value: 'last_quarter',
  label: 'Last Quarter'
}, {
  value: 'this_year',
  label: 'This Year'
}, {
  value: 'last_year',
  label: 'Last Year'
}, {
  value: 'custom',
  label: 'Custom Range'
}];
function buildAnalyticsParams(filters) {
  const params = {
    preset: filters.preset,
    compare_to_previous: 'true'
  };
  if (filters.preset === 'custom') {
    if (filters.startDate) params.start_date = filters.startDate;
    if (filters.endDate) params.end_date = filters.endDate;
  }
  if (filters.branchId && filters.branchId !== 'all') params.branch_id = filters.branchId;
  return params;
}
function AnalyticsFilterBar({
  filters,
  setFilters,
  branchOptions = [],
  showInlineCustomDateRange = false,
  note,
}) {
  const showPresetCustomDates = !showInlineCustomDateRange && filters.preset === 'custom';
  const showDateFields = showInlineCustomDateRange || showPresetCustomDates;

  function handlePresetChange(preset) {
    if (showInlineCustomDateRange && preset !== 'custom') {
      const range = getPresetDateRange(preset);
      setFilters((current) => ({
        ...current,
        preset,
        startDate: range.startDate,
        endDate: range.endDate,
      }));
      return;
    }
    if (preset === 'custom') {
      const fallback = getPresetDateRange('this_month');
      setFilters((current) => ({
        ...current,
        preset,
        startDate: current.startDate || fallback.startDate,
        endDate: current.endDate || fallback.endDate,
      }));
      return;
    }
    setFilters((current) => ({ ...current, preset }));
  }

  function handleCustomDateChange(field, value) {
    setFilters((current) => ({
      ...current,
      preset: 'custom',
      [field]: value,
    }));
  }

  return <section className="panel content-panel">
      <div className="panel-section-header">
        <div>
          <h3>Analytics Filters</h3>
          <p className="muted" style={{
          margin: '2px 0 0',
          fontSize: '0.82rem'
        }}>
            {note || (showInlineCustomDateRange
              ? 'Choose a preset period or set a custom start and end date. KPIs, trends, and exceptions follow the active range.'
              : 'Date range controls all operational KPIs, trends, and exceptions.')}
          </p>
        </div>
      </div>
      <div className="list-section-controls analytics-filter-controls">
          <label className="table-filter-field">
            <span>Period</span>
            <select className="filter-select" value={filters.preset} onChange={e => handlePresetChange(e.target.value)}>
              {ANALYTIC_RANGE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="table-filter-field">
            <span>Branch</span>
            <select className="filter-select" value={filters.branchId} onChange={e => setFilters(current => ({
            ...current,
            branchId: e.target.value
          }))}>
              <option value="all">All Branches</option>
              {branchOptions.map(branch => <option key={branch.branchId} value={String(branch.branchId)}>{branch.branchName}</option>)}
            </select>
          </label>
          {showDateFields ? <>
              <label className="table-filter-field">
                <span>Start date</span>
                <input
                  className="filter-input"
                  type="date"
                  value={filters.startDate}
                  max={filters.endDate || undefined}
                  onChange={e => (showInlineCustomDateRange
                    ? handleCustomDateChange('startDate', e.target.value)
                    : setFilters(current => ({ ...current, startDate: e.target.value })))}
                />
              </label>
              <label className="table-filter-field">
                <span>End date</span>
                <input
                  className="filter-input"
                  type="date"
                  value={filters.endDate}
                  min={filters.startDate || undefined}
                  onChange={e => (showInlineCustomDateRange
                    ? handleCustomDateChange('endDate', e.target.value)
                    : setFilters(current => ({ ...current, endDate: e.target.value })))}
                />
              </label>
            </> : null}
      </div>
    </section>;
}
function useOperatingManagerAnalytics(filters) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      const result = await getOperatingManagerAnalytics(buildAnalyticsParams(filters));
      if (cancelled) return;
      if (result.success) {
        setData(result.data);
        setError(null);
      } else {
        setError('Failed to load operating manager analytics.');
      }
      setLoading(false);
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [filters.preset, filters.startDate, filters.endDate, filters.branchId]);
  return {
    data,
    loading,
    error
  };
}
function formatPctChangeValue(currentTotal, previousTotal) {
  if (previousTotal === null || previousTotal === undefined || Number(previousTotal) <= 0) return null;
  const change = (Number(currentTotal) - Number(previousTotal)) / Number(previousTotal) * 100;
  if (!Number.isFinite(change)) return null;
  const abs = Math.abs(change);
  const formatted = abs > 999 ? '>999' : abs.toLocaleString('en-US', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1
  });
  return {
    change,
    label: `${change > 0 ? '+' : change < 0 ? '-' : ''}${formatted}%`,
    absLabel: `${formatted}%`
  };
}

function describePeriodChange({
  metricLabel,
  currentTotal,
  previousTotal,
  comparisonEnabled
}) {
  const current = Number(currentTotal) || 0;
  const previous = Number(previousTotal) || 0;
  if (!comparisonEnabled) {
    return `Recorded ${metricLabel} totaled ${formatCurrency(current)} during the selected period. No previous equivalent period is available for comparison. The daily values show fluctuations across the selected period.`;
  }
  if (previous <= 0 && current <= 0) {
    return `No comparable ${metricLabel} amounts were recorded in the selected period or the previous equivalent period.`;
  }
  if (previous <= 0) {
    return `Recorded ${metricLabel} totaled ${formatCurrency(current)} during the selected period. No comparable amount was recorded in the previous equivalent period, so a percentage change is not calculated. The daily values show fluctuations across the selected period.`;
  }
  const pct = formatPctChangeValue(current, previous);
  if (!pct) {
    return `Recorded ${metricLabel} totaled ${formatCurrency(current)} during the selected period. A percentage change could not be calculated from the previous equivalent period.`;
  }
  if (Math.abs(pct.change) <= 0.05) {
    return `Recorded ${metricLabel} was unchanged compared with the previous equivalent period, remaining at ${formatCurrency(current)}. The daily values show fluctuations across the selected period.`;
  }
  const direction = pct.change > 0 ? 'increased' : 'decreased';
  return `Recorded ${metricLabel} ${direction} by ${pct.absLabel} compared with the previous equivalent period, from ${formatCurrency(previous)} to ${formatCurrency(current)}. The daily values show fluctuations across the selected period.`;
}

function describeBranchCollectionsComparison(branches) {
  const list = Array.isArray(branches) ? branches.filter(Boolean) : [];
  if (!list.length) {
    return 'No branch collection records are available for the selected period.';
  }
  const ranked = [...list].sort((a, b) => Number(b.totalCollections || 0) - Number(a.totalCollections || 0));
  const highest = ranked[0];
  const lowest = ranked[ranked.length - 1];
  const totalCollections = ranked.reduce((sum, b) => sum + Number(b.totalCollections || 0), 0);
  const average = totalCollections / ranked.length;
  const zeroBranches = ranked.filter(b => Number(b.totalCollections || 0) <= 0);
  const parts = [`Branch collections varied during the selected period.`];
  if (ranked.length === 1) {
    parts.push(`${highest.branchName} recorded ${formatCurrency(highest.totalCollections)} in collections.`);
  } else {
    parts.push(`${highest.branchName} recorded the highest collections at ${formatCurrency(highest.totalCollections)}.`);
    if (zeroBranches.length > 1) {
      parts.push(`${zeroBranches.map(b => b.branchName).join(' and ')} recorded ${formatCurrency(0)} in collections.`);
    } else if (Number(lowest.totalCollections || 0) !== Number(highest.totalCollections || 0)) {
      parts.push(`${lowest.branchName} recorded the lowest collections at ${formatCurrency(lowest.totalCollections)}.`);
    }
  }
  parts.push(`The average collections across the ${ranked.length} branch${ranked.length === 1 ? '' : 'es'} were ${formatCurrency(average)}.`);
  parts.push('The displayed values show differences in recorded collections across branches. Sales and outstanding balances are shown separately in the chart and are not combined into an overall performance ranking.');
  return parts.join(' ');
}

function describeBranchSummary(branches, complianceThreshold = 70, inventoryThreshold = 70) {
  const list = Array.isArray(branches) ? branches.filter(Boolean) : [];
  if (!list.length) {
    return 'No branch data recorded for the selected period.';
  }
  const count = list.length;
  const withStops = list.filter(b => b.stopsClosedPct != null);
  const stopsCount = withStops.length;
  const avgCompliance = stopsCount ? withStops.reduce((sum, b) => sum + Number(b.stopsClosedPct), 0) / stopsCount : 0;
  const avgInventory = list.reduce((sum, b) => sum + Number(b.inventoryHealth || 0), 0) / count;
  const lowCompliance = withStops.filter(b => Number(b.stopsClosedPct) < complianceThreshold).length;
  const lowInventory = list.filter(b => Number(b.inventoryHealth || 0) < inventoryThreshold).length;
  const allInventoryAt100 = list.every(b => Number(b.inventoryHealth || 0) === 100);
  const parts = [];
  const stopsBranches = `${stopsCount} branch${stopsCount === 1 ? '' : 'es'} with assigned stops`;
  if (stopsCount === 0) {
    parts.push('No branch had assigned collection stops in the selected period.');
  } else if (lowCompliance === 0) {
    parts.push(`None of the ${stopsBranches} closed fewer than ${complianceThreshold}% of them, with an average stops closed rate of ${avgCompliance.toFixed(1)}%.`);
  } else if (lowCompliance === stopsCount) {
    parts.push(`All ${stopsBranches} closed fewer than ${complianceThreshold}% of them, with an average stops closed rate of ${avgCompliance.toFixed(1)}%.`);
  } else {
    parts.push(`${lowCompliance} of the ${stopsBranches} closed fewer than ${complianceThreshold}% of them, with an average stops closed rate of ${avgCompliance.toFixed(1)}%.`);
  }
  if (allInventoryAt100) {
    parts.push(`All ${count} branch${count === 1 ? '' : 'es'} recorded 100% inventory health based on the displayed metric.`);
  } else if (lowInventory === 0) {
    parts.push(`None of the ${count} branch${count === 1 ? '' : 'es'} recorded inventory health below ${inventoryThreshold}%, with an average inventory health of ${avgInventory.toFixed(1)}%.`);
  } else if (lowInventory === count) {
    parts.push(`All ${count} branch${count === 1 ? '' : 'es'} recorded inventory health below ${inventoryThreshold}%, with an average inventory health of ${avgInventory.toFixed(1)}%.`);
  } else {
    parts.push(`${lowInventory} of the ${count} branch${count === 1 ? '' : 'es'} recorded inventory health below ${inventoryThreshold}%, with an average inventory health of ${avgInventory.toFixed(1)}%.`);
  }
  parts.push('The summary presents branch-level differences in stops closed and inventory health during the selected period.');
  return parts.join(' ');
}

function describeExceptionMonitoring(lowStockItems, pendingVisits) {
  const lowStockCount = Array.isArray(lowStockItems) ? lowStockItems.length : 0;
  const pendingVisitsCount = Array.isArray(pendingVisits) ? pendingVisits.length : 0;
  const totalExceptions = lowStockCount + pendingVisitsCount;
  if (totalExceptions === 0) {
    return 'No operational exceptions recorded for the selected period.';
  }
  return `The system recorded ${totalExceptions} exception${totalExceptions === 1 ? '' : 's'} during the selected period, consisting of ${lowStockCount} low-stock item${lowStockCount === 1 ? '' : 's'} and ${pendingVisitsCount} pending field visit${pendingVisitsCount === 1 ? '' : 's'}. The table provides branch-level details for the recorded exceptions.`;
}

function hasCollectionHistory(customer) {
  return Boolean(customer?.lastCollectionDate);
}

function formatDaysSinceCollection(customer) {
  if (!hasCollectionHistory(customer)) return 'No collection recorded';
  const days = Number(customer.daysSinceCollection);
  if (!Number.isFinite(days)) return 'No collection recorded';
  return String(days);
}

function describeTopCustomers(customers, daysThreshold = 30) {
  const list = Array.isArray(customers) ? customers.filter(Boolean) : [];
  if (!list.length) {
    return 'No customer balances available for the selected period.';
  }
  const count = list.length;
  const totalOutstanding = list.reduce((sum, c) => sum + Number(c.outstandingBalance || 0), 0);
  const withHistory = list.filter(hasCollectionHistory);
  const overThreshold = withHistory.filter(c => Number(c.daysSinceCollection || 0) > daysThreshold).length;
  const parts = [`The displayed top ${count} customer${count === 1 ? '' : 's'} ${count === 1 ? 'has' : 'have'} a combined outstanding balance of ${formatCurrency(totalOutstanding)} as of the reporting date.`];
  if (!withHistory.length) {
    parts.push('None of the displayed customers has a recorded collection date.');
  } else {
    const avgDays = withHistory.reduce((sum, c) => sum + Number(c.daysSinceCollection || 0), 0) / withHistory.length;
    parts.push(`Among customers with a recorded collection date, the average is ${avgDays.toFixed(0)} day${Math.round(avgDays) === 1 ? '' : 's'} since the last collection.`);
    if (overThreshold === 0) {
      parts.push(`None of the displayed customers with a recorded collection date has more than ${daysThreshold} days since collection based on the shown records.`);
    } else {
      parts.push(`${overThreshold} of the displayed customers with a recorded collection date ${overThreshold === 1 ? 'has' : 'have'} more than ${daysThreshold} days since collection based on the shown records.`);
    }
  }
  return parts.join(' ');
}

function describeTopProducts(products) {
  const list = Array.isArray(products) ? products.filter(Boolean) : [];
  if (!list.length) {
    return 'No product sales recorded for the selected period.';
  }
  const count = list.length;
  const totalRevenue = list.reduce((sum, p) => sum + Number(p.revenue || 0), 0);
  const totalQty = list.reduce((sum, p) => sum + Number(p.quantitySold || 0), 0);
  const categories = [...new Set(list.map(p => p.categoryName).filter(Boolean))];
  const topByRevenue = [...list].sort((a, b) => Number(b.revenue || 0) - Number(a.revenue || 0))[0];
  const categoryPhrase = categories.length ? ` across the listed product categor${categories.length === 1 ? 'y' : 'ies'}` : '';
  return `The displayed top ${count} product${count === 1 ? '' : 's'}, ranked by recorded sales revenue, generated ${formatCurrency(totalRevenue)} in recorded revenue from ${totalQty} unit${totalQty === 1 ? '' : 's'} sold${categoryPhrase}. ${topByRevenue.productName} recorded the highest revenue among the displayed products, with ${formatCurrency(topByRevenue.revenue)}.`;
}

function LiveOperationsDashboardPage({
  navigate,
  showToast
}) {
  return <OmDashboardPage navigate={navigate} showToast={showToast} />;
}

function LiveHistoricalTrendsPage() {
  const [filters, setFilters] = useState({
    preset: 'this_year',
    startDate: '',
    endDate: '',
    branchId: 'all'
  });
  const {
    data,
    loading,
    error
  } = useOperatingManagerAnalytics(filters);
  const [history, setHistory] = useState(null);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      const result = await getPerformanceHistory(buildAnalyticsParams(filters));
      if (!cancelled && result.success) setHistory(result.data);
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [filters.preset, filters.startDate, filters.endDate, filters.branchId]);
  if (loading) return <LoadingState message="Loading historical trends…" />;
  if (error || !data) return <EmptyState title="Historical trends unavailable" description={error || 'No trend data available.'} />;
  return <div className="page">
      <AnalyticsFilterBar filters={filters} setFilters={setFilters} branchOptions={data.branchSummary || []} />
      <div className="grid two-up">
        <ChartCard title="Collections Trend" subtitle="Current vs previous period">
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={data.trends.collections.map((point, index) => ({
            ...point,
            previous: data.trends.collectionsPrevious[index]?.amount ?? 0
          }))}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis dataKey="label" tick={{
              fontSize: 12
            }} />
              <YAxis tick={{
              fontSize: 11
            }} tickFormatter={v => `${(v / 1000).toFixed(0)}k`} />
              <Tooltip formatter={v => formatCurrency(v)} />
              <Legend />
              <Line type="monotone" dataKey="amount" name="Current" stroke="#153450" strokeWidth={2} dot={false} />
              <Line type="monotone" dataKey="previous" name="Previous" stroke="#5F7385" strokeWidth={2} strokeDasharray="5 5" dot={false} />
            </LineChart>
          </ResponsiveContainer>
        </ChartCard>
        <ChartCard title="Sales Trend" subtitle="Current vs previous period">
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={data.trends.sales.map((point, index) => ({
            ...point,
            previous: data.trends.salesPrevious[index]?.amount ?? 0
          }))}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis dataKey="label" tick={{
              fontSize: 12
            }} />
              <YAxis tick={{
              fontSize: 11
            }} tickFormatter={v => `${(v / 1000).toFixed(0)}k`} />
              <Tooltip formatter={v => formatCurrency(v)} />
              <Legend />
              <Line type="monotone" dataKey="amount" name="Current" stroke="#153450" strokeWidth={2} dot={false} />
              <Line type="monotone" dataKey="previous" name="Previous" stroke="#5F7385" strokeWidth={2} strokeDasharray="5 5" dot={false} />
            </LineChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>

      {history?.byBranch?.length ? <section className="panel content-panel">
          <div className="panel-section-header"><h3>Historical Performance Summary</h3></div>
          <div className="table-shell">
            <table className="corvex-table">
              <thead><tr><th>Branch</th><th>Latest Sales</th><th>Latest Collections</th><th>Inventory Accuracy</th></tr></thead>
              <tbody>
                {history.byBranch.map(branch => {
              const latest = branch.data[branch.data.length - 1];
              if (!latest) return null;
              return <tr key={branch.branchName}>
                      <td>{branch.branchName}</td>
                      <td>{formatCurrency(latest.totalSales)}</td>
                      <td>{formatCurrency(latest.totalCollections)}</td>
                      <td>{latest.inventoryAccuracy}%</td>
                    </tr>;
            })}
              </tbody>
            </table>
          </div>
        </section> : null}
    </div>;
}

function HiddenPageRedirect({ navigate, to }) {
  useEffect(() => {
    navigate(to, { replace: true });
  }, [navigate, to]);
  return <LoadingState compact message="Redirecting…" />;
}

export function OperatingManagerPageBody({
  page,
  navigate,
  showToast
}) {
  if (!page) return <EmptyState title="Page not found" description="Use the sidebar to open a supported screen." />;
  if (page.module === 'admin') return <AdminPageBody page={page} navigate={navigate} showToast={showToast} />;
  if (page.module === 'operations') {
    // OM Staff Performance is a read-only oversight page (no dispatch). Scorecards stay on the BM body.
    if (['staffPerformance', 'staffCollectors', 'staffSales', 'staffScorecards'].includes(page.pageType)) {
      return <OmStaffPerformancePage navigate={navigate} showToast={showToast} />;
    }
    return <BranchManagerPageBody page={page} navigate={navigate} showToast={showToast} currentUser={getCurrentUser()} />;
  }
  const props = {
    branchId: page.params?.branchId,
    customerId: page.params?.customerId,
    navigate,
    showToast
  };
  switch (page.pageType) {
    case 'dashboard':
      return <LiveOperationsDashboardPage {...props} />;
    case 'inventoryCentralization':
    case 'inventoryCentralizationRedirect':
      return <HiddenPageRedirect navigate={navigate} to="/operating-manager/admin/inventory" />;
    case 'branchDetail':
      return <BranchDetailPage {...props} />;
    case 'historicalTrends':
      return <LiveHistoricalTrendsPage {...props} />;
    case 'leafletMap':
      return <OrgLeafletPage pageType="leafletMap" navigate={props.navigate} showToast={props.showToast} />;
    case 'leafletDelinquency':
      return <OrgLeafletPage pageType="leafletDelinquency" navigate={props.navigate} showToast={props.showToast} />;
    case 'leafletProfitability':
      return <OrgLeafletPage pageType="leafletProfitability" navigate={props.navigate} showToast={props.showToast} />;
    case 'leafletTerritory':
      return <OrgLeafletPage pageType="leafletTerritory" navigate={props.navigate} showToast={props.showToast} />;
    case 'reports':
      // The one Reports & Analytics page (same component the Branch Manager uses), branch-aware for the OM.
      return (
        <BranchReportsPage
          navigate={navigate}
          showToast={showToast}
          pageType="reports"
          opsBase="/operating-manager/operations"
          reportsBase="/operating-manager/reports"
          currentUser={getCurrentUser()}
        />
      );
    case 'legacyRedirect':
      return <OmLegacyRedirect navigate={navigate} />;
    case 'notifications':
      return <NotificationsPage {...props} />;
    case 'profile':
      return <ProfilePage {...props} />;
    case 'customers':
      return <CustomerRecordsPage {...props} />;
    case 'customerDetail':
      return <CustomerDetailPage {...props} />;
    case 'ledger':
      return (
        <OmLedgerPage
          navigate={navigate}
          panels={{
            payments: () => (
              <CreditHistoryListPage
                navigate={navigate}
                showToast={showToast}
                basePath="/operating-manager/operations/payment-history"
                customerBasePath="/operating-manager/operations/customers"
                variant="operations"
                embedded
                syncPath={OM_LEDGER_PATH}
                syncParams="tab=payments"
              />
            ),
            receipts: () => (
              <DigitalReceiptsPage
                showToast={showToast}
                embedded
                navigate={navigate}
                ledgerPath={OM_LEDGER_PATH}
                customerBasePath="/operating-manager/operations/customers"
                approvalCenterPath="/operating-manager/operations/approval-center?tab=ci"
              />
            ),
            sales: () => (
              <SalesHistoryPage
                navigate={navigate}
                showToast={showToast}
                historyBasePath="/operating-manager/sales-history"
                getInvoiceDetailPath={(invoiceNumber) => `/operating-manager/sales-history/${encodeURIComponent(invoiceNumber)}`}
                embedded
              />
            ),
          }}
        />
      );
    case 'ledgerRedirect':
      return <OmLedgerLegacyRedirect navigate={navigate} tab={page.params?.tab} />;
    case 'salesHistoryInvoice':
      return (
        <InvoiceDetailsPage
          invoiceId={page.params?.invoiceId}
          navigate={navigate}
          showToast={showToast}
          historyBasePath={buildLedgerUrl('sales')}
        />
      );
    case 'territories':
      return <TerritoriesPage {...props} opsBase="/operating-manager/operations" />;
    case 'sawResults':
      return <SawResultsPage {...props} />;
    default:
      return <EmptyState title="Page not found" description="This screen is not configured yet." />;
  }
}
