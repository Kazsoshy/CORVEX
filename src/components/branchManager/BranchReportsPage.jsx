import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import apiClient from '../../api/apiClient.js';
import {
  getReportBranchComparison,
  getReportCollection,
  getReportDelinquency,
  getReportInventory,
  getReportInvoices,
  getReportSales,
  logReportExport,
} from '../../api/reportsService.js';
import { usePagination } from '../../hooks/usePagination.js';
import { getPresetDateRange } from '../../utils/analyticsDateRange.js';
import { exportRows } from '../../utils/dataExport.js';
import { orgBranchExportRows, orgExportBranchesText, orgExportHeader } from './orgReportExport.js';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import {
  buildAgingChartNarrative,
  buildCashCreditChartNarrative,
  buildCollectionsNarrative,
  buildDailyCollectionsChartNarrative,
  buildDailySalesChartNarrative,
  buildDelinquencyNarrative,
  buildInventoryCategoryChartNarrative,
  buildInventoryNarrative,
  buildInventoryStatusChartNarrative,
  buildPaymentMethodChartNarrative,
  buildSalesNarrative,
} from '../../utils/descriptiveReportStats.js';
import { DateRangePopover, REPORTS_RANGE_PRESETS } from '../shared/DateRangePopover.jsx';
import { KpiStrip } from '../shared/KpiStrip.jsx';
import { EmptyState } from '../shared/EmptyState';
import { InfoTip } from '../shared/InfoTip.jsx';
import { LoadingState } from '../shared/LoadingState';
import { Pagination } from '../shared/Pagination';
import { RowActionMenu } from '../shared/RowActionMenu';
import { useDialogA11y } from '../../hooks/useDialogA11y';
import { StatusBadge } from '../StatusBadge';
import { InvoiceDetailsPage } from '../sales/InvoiceDetailsPage';
import { SetBranchGoalModal } from './SetBranchGoalModal.jsx';
import { ReportBranchSelect, canPickReportBranch } from './ReportBranchSelect.jsx';
import {
  ChartEmpty,
  CollectionsExpectedSub,
  DescriptiveCallout,
  DonutWithLegend,
  ReportCard,
  ReportTabPlaceholder,
  SortTh,
  TrendText,
  sortRows,
} from './ReportsShared.jsx';
import { OrgCollectionsView } from './OrgCollectionsView.jsx';
import { OrgDelinquencyAccounts, OrgDelinquencyView, parText } from './OrgDelinquencyView.jsx';
import { OrgSalesView } from './OrgSalesView.jsx';
import { OrgInventoryView } from './OrgInventoryView.jsx';
import { OrgBranchComparisonView } from './OrgBranchComparisonView.jsx';

function parseReportsQuery(pageType, { preferComparison = false } = {}) {
  // Legacy /reports/invoices bookmarks land on Sales (drawer covers the list).
  const tabFromPage = pageType === 'reportSales' || pageType === 'reportInvoices' ? 'sales'
    : pageType === 'reportInventory' ? 'inventory'
      : pageType === 'reportDelinquency' ? 'delinquency'
        : 'collection';
  try {
    const q = new URLSearchParams(window.location.search);
    const tabRaw = String(q.get('tab') || '').toLowerCase();
    const branchRawEarly = String(q.get('branch') || '').trim();
    const branchEarly = /^[1-9]\d{0,9}$/.test(branchRawEarly) ? branchRawEarly : '';
    const orgDefault = preferComparison && !branchEarly ? 'comparison' : tabFromPage;
    let tab = ['collection', 'sales', 'inventory', 'delinquency', 'comparison'].includes(tabRaw)
      ? tabRaw
      : (tabRaw === 'invoices' ? 'sales'
        : (tabRaw === 'branch-comparison' || tabRaw === 'branch_comparison' ? 'comparison' : orgDefault));
    // Branch Managers never see Branch Comparison (and must not keep it from a shared URL).
    if (!preferComparison && tab === 'comparison') tab = 'collection';
    let preset = String(q.get('preset') || '').toLowerCase();
    let from = String(q.get('from') || '').slice(0, 10);
    let to = String(q.get('to') || '').slice(0, 10);
    const branchRaw = branchRawEarly;
    const branch = branchEarly;
    if (!preset && !from && !to) preset = 'this_month';
    if (preset && preset !== 'custom' && (!from || !to)) {
      const r = getPresetDateRange(preset);
      from = r.startDate;
      to = r.endDate;
    }
    if (!preset) preset = from && to ? 'custom' : 'this_month';
    if ((!from || !to) && preset !== 'custom') {
      const r = getPresetDateRange(preset === 'custom' ? 'this_month' : preset);
      from = r.startDate;
      to = r.endDate;
      if (preset === 'custom') preset = 'this_month';
    }
    return { tab, preset, from, to, branch };
  } catch {
    const r = getPresetDateRange('this_month');
    return { tab: tabFromPage, preset: 'this_month', from: r.startDate, to: r.endDate, branch: '' };
  }
}

/**
 * Branch Manager: one path per tab under `opsBase`. Operating Manager / Super Admin pass `reportsBase`
 * (the single Reports & Analytics page); the tab then lives only in `?tab=`.
 */
export function reportsPathForTab(opsBase, tab, reportsBase) {
  if (reportsBase) return reportsBase;
  if (tab === 'sales') return `${opsBase}/reports/sales`;
  if (tab === 'inventory') return `${opsBase}/reports/inventory`;
  if (tab === 'delinquency') return `${opsBase}/reports/delinquency`;
  return `${opsBase}/reports/collection`;
}

/** Card layout of each tab, used for the per-card loading skeleton / inline error before the data arrives. */
const REPORT_TAB_LAYOUTS = {
  collection: [
    { title: 'Collections summary', shape: 'kpi' },
    [{ title: 'Collections trend', shape: 'chart' }, { title: 'By payment method', shape: 'chart' }],
    { title: 'Collectors', shape: 'table' },
  ],
  sales: [
    { title: 'Sales summary', shape: 'kpi' },
    [{ title: 'Confirmed sales trend', shape: 'chart' }, { title: 'Cash vs Credit', shape: 'chart' }],
    { title: 'Sales agents', shape: 'table' },
  ],
  delinquency: [
    { title: 'Delinquency summary', shape: 'kpi' },
    { title: 'Overdue aging', shape: 'chart' },
    { title: 'Overdue accounts', shape: 'table' },
  ],
  inventory: [
    { title: 'Inventory summary', shape: 'kpi' },
    [{ title: 'Stock value by category', shape: 'chart' }, { title: 'Stock status', shape: 'chart' }],
    { title: 'Product movement', shape: 'table' },
  ],
  comparison: [
    { title: 'Branch Comparison', shape: 'table' },
  ],
};

function formatAxisCurrency(v) {
  if (!v) return '';
  return formatCurrency(v);
}

function formatCollectionsKpiValue(data) {
  return formatCurrency(Number(data?.summary?.totalCollected) || 0);
}

/** `readOnly` (Operating Manager / Super Admin): the goal is shown but there is no way to set it; only the Branch Manager sets goals. */
function BranchGoalSub({ data, metric, onSetGoal, readOnly = false }) {
  if (!data?.targetsApplicable) {
    return (
      <span className="muted" style={{ fontSize: '0.8rem' }}>
        {readOnly ? 'Targets apply to week and month views' : 'Branch goals apply to week and month views'}
      </span>
    );
  }
  const goal = data.periodTarget ?? data.branchGoal ?? data.summary?.totalTarget;
  const label = data.branchGoalLabel
    || data.summary?.branchGoalLabel
    || (metric === 'cash' ? 'goal' : 'goal');
  const emptyLabel = metric === 'cash' ? 'No branch cash goal' : 'No branch sales goal';
  if (goal == null || !(Number(goal) > 0)) {
    return (
      <span className="muted" style={{ fontSize: '0.8rem' }}>
        {emptyLabel}
        {readOnly ? ' · set by the Branch Manager' : (
          <>
            {' · '}
            <button
              type="button"
              className="button ghost"
              style={{ padding: 0, height: 'auto', fontSize: '0.8rem', textDecoration: 'underline' }}
              onClick={onSetGoal}
            >
              Set branch goal
            </button>
          </>
        )}
      </span>
    );
  }
  const actual = metric === 'cash'
    ? (Number(data.summary?.totalCollected) || 0)
    : (Number(data.summary?.totalActual) || 0);
  const pct = Math.round((actual / Number(goal)) * 1000) / 10;
  return (
    <span className="muted" style={{ fontSize: '0.8rem' }}>
      {formatCurrency(actual)} of {formatCurrency(goal)} {label} · {pct}%
    </span>
  );
}

function ScorecardLink({ onClick, name }) {
  return (
    <button
      type="button"
      className="button ghost"
      aria-label={name ? `View scorecard for ${name}` : 'View scorecard'}
      style={{ padding: 0, height: 'auto', fontSize: '0.85rem', color: 'var(--text-secondary)' }}
      onClick={onClick}
    >
      Scorecard →
    </button>
  );
}

export function BranchReportsPage({
  navigate,
  showToast,
  pageType,
  opsBase,
  reportsBase,
  branchName,
  currentUser,
}) {
  // With a `reportsBase` (OM / Super Admin) every tab shares one path, so a Back / Forward step only changes the query.
  const urlSearch = useLocation().search;
  const searchKey = reportsBase ? urlSearch : '';
  // Only OM / Super Admin choose a branch. A branch manager is always pinned to their own branch
  // (the server enforces this too), so for them the selector and the `branch` URL parameter do not exist.
  const canPickBranch = canPickReportBranch(currentUser);
  const initialQuery = parseReportsQuery(pageType, { preferComparison: canPickBranch });
  const [branchId, setBranchId] = useState(canPickBranch ? initialQuery.branch : '');
  const [branchOptions, setBranchOptions] = useState([]);
  const [branchesReady, setBranchesReady] = useState(!canPickBranch);
  const [tab, setTab] = useState(initialQuery.tab);
  const [preset, setPreset] = useState(initialQuery.preset);
  const [from, setFrom] = useState(initialQuery.from);
  const [to, setTo] = useState(initialQuery.to);
  const [rangeOpen, setRangeOpen] = useState(false);
  const [collectionData, setCollectionData] = useState(null);
  const [salesData, setSalesData] = useState(null);
  const [inventoryData, setInventoryData] = useState(null);
  const [delinquencyData, setDelinquencyData] = useState(null);
  const [comparisonData, setComparisonData] = useState(null);
  const [delinqPage, setDelinqPage] = useState(1); // OM / Super Admin only: server-paged overdue accounts
  const [delinqPageLoading, setDelinqPageLoading] = useState(false);
  // OM / Super Admin: the overdue accounts list is sorted on the server (all pages, and the export, share one order)
  const [delinqSort, setDelinqSort] = useState({ key: 'days', dir: 'desc' });
  const delinqSortRef = useRef({ key: 'days', dir: 'desc' });
  const delinqLoadedPage = useRef(1);
  // Each report loads on its own: 'loading' | 'ready' | 'error'. A slow or failed report never blocks the others.
  const [status, setStatus] = useState({
    collection: 'loading', sales: 'loading', inventory: 'loading', delinquency: 'loading', comparison: 'loading',
  });
  const loadRequest = useRef({ collection: 0, sales: 0, inventory: 0, delinquency: 0, comparison: 0 });
  const loadErrors = {
    collection: status.collection === 'error',
    sales: status.sales === 'error',
    inventory: status.inventory === 'error',
    delinquency: status.delinquency === 'error',
    comparison: status.comparison === 'error',
  };
  const [viewingInvoiceId, setViewingInvoiceId] = useState(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportingInvoices, setExportingInvoices] = useState(false);
  const [sortKey, setSortKey] = useState(initialQuery.tab === 'inventory' ? 'unitsSold' : 'primary');
  const [sortDir, setSortDir] = useState('desc');
  const [invoiceDrawer, setInvoiceDrawer] = useState(null); // { day?, from?, to?, salesAgentId?, title? }
  const [drawerInvoices, setDrawerInvoices] = useState([]);
  const [drawerSummary, setDrawerSummary] = useState(null);
  const [drawerPagination, setDrawerPagination] = useState({ page: 1, limit: 50, total: 0, totalPages: 1 });
  const [drawerPage, setDrawerPage] = useState(1);
  const [drawerSearch, setDrawerSearch] = useState('');
  const [drawerSearchInput, setDrawerSearchInput] = useState('');
  const [drawerStatus, setDrawerStatus] = useState('All');
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerError, setDrawerError] = useState('');
  const [goalsOpen, setGoalsOpen] = useState(false);

  const syncReportsUrl = ({
    nextTab = tab,
    nextPreset = preset,
    nextFrom = from,
    nextTo = to,
    nextBranch = branchId,
    replace = false,
  } = {}) => {
    const params = new URLSearchParams();
    params.set('tab', nextTab);
    params.set('preset', nextPreset);
    if (nextFrom) params.set('from', nextFrom);
    if (nextTo) params.set('to', nextTo);
    if (canPickBranch && nextBranch) params.set('branch', nextBranch);
    navigate(`${reportsPathForTab(opsBase, nextTab, reportsBase)}?${params.toString()}`, { replace });
  };

  useEffect(() => {
    const q = parseReportsQuery(pageType, { preferComparison: canPickBranch });
    setTab(q.tab);
    setPreset(q.preset);
    setFrom(q.from);
    setTo(q.to);
    const urlBranch = canPickBranch ? q.branch : '';
    setBranchId(urlBranch);
    if (pageType === 'reports') {
      syncReportsUrl({
        nextTab: reportsBase ? q.tab : 'collection',
        nextPreset: q.preset,
        nextFrom: q.from,
        nextTo: q.to,
        nextBranch: urlBranch,
        replace: true,
      });
    } else if (pageType === 'reportInvoices') {
      syncReportsUrl({
        nextTab: 'sales',
        nextPreset: q.preset,
        nextFrom: q.from,
        nextTo: q.to,
        nextBranch: urlBranch,
        replace: true,
      });
    }
  }, [pageType, opsBase, searchKey]);

  // Active branches for the selector. A `branch` in the URL that is not an active branch falls back
  // to All branches instead of showing an error.
  useEffect(() => {
    if (!canPickBranch) return undefined;
    let cancelled = false;
    apiClient.get('/branches')
      .then((res) => {
        if (cancelled) return;
        // /branches returns branch_name (and id / branch_id); never rely on a bare `name` field.
        const active = (res.data?.data || [])
          .filter((b) => String(b.status) === 'Active')
          .map((b) => ({
            id: String(b.branch_id ?? b.id),
            name: b.branch_name || b.name || `Branch ${b.branch_id ?? b.id}`,
          }))
          .filter((b) => b.id && b.id !== 'undefined' && b.id !== 'null')
          .sort((a, b) => String(a.name).localeCompare(String(b.name)));
        setBranchOptions(active);
        // Runs once on mount, so `branchId` here is the one that came from the URL.
        if (branchId && !active.some((b) => b.id === branchId)) {
          setBranchId('');
          syncReportsUrl({ nextBranch: '', replace: true });
        }
      })
      .catch(() => { if (!cancelled) setBranchOptions([]); })
      .finally(() => { if (!cancelled) setBranchesReady(true); });
    return () => { cancelled = true; };
  }, [canPickBranch]);

  useEffect(() => {
    setSortKey(tab === 'inventory' ? 'unitsSold' : 'primary');
    setSortDir('desc');
  }, [tab]);

  const toggleSort = (key) => {
    setSortKey(key);
    setSortDir((d) => (sortKey === key && d === 'asc' ? 'desc' : 'asc'));
  };

  const tabs = [
    ...(canPickBranch ? [{ key: 'comparison', label: 'Branch Comparison' }] : []),
    { key: 'collection', label: 'Collections' },
    { key: 'sales', label: 'Sales' },
    { key: 'delinquency', label: 'Delinquency' },
    { key: 'inventory', label: 'Inventory' },
  ];

  const rangeParams = useMemo(
    () => ({ from, to, preset, ...(canPickBranch && branchId ? { branch_id: branchId } : {}) }),
    [from, to, preset, branchId, canPickBranch],
  );
  // Branch Comparison is always org-wide (shared loaders); branch_id is not sent.
  const comparisonParams = useMemo(
    () => ({ from, to, preset }),
    [from, to, preset],
  );
  const selectedBranch = canPickBranch ? branchOptions.find((b) => b.id === branchId) : null;
  const scopeLabel = canPickBranch ? (selectedBranch?.name || 'All branches') : branchName;

  // One loader per report. A newer request for the same report replaces an older one (its answer is dropped).
  const loaders = {
    collection: { fetch: getReportCollection, apply: setCollectionData },
    sales: { fetch: getReportSales, apply: setSalesData },
    inventory: { fetch: getReportInventory, apply: setInventoryData },
    delinquency: {
      fetch: (range) => getReportDelinquency(canPickBranch
        ? { ...range, page: 1, sort: delinqSortRef.current.key, dir: delinqSortRef.current.dir }
        : range),
      apply: (data) => {
        delinqLoadedPage.current = 1;
        setDelinqPage(1);
        setDelinquencyData(data);
      },
    },
    ...(canPickBranch ? {
      comparison: {
        fetch: (range) => getReportBranchComparison({ from: range.from, to: range.to, preset: range.preset }),
        apply: setComparisonData,
      },
    } : {}),
  };

  const loadReport = async (key, range = rangeParams) => {
    loadRequest.current[key] += 1;
    const requestId = loadRequest.current[key];
    setStatus((s) => ({ ...s, [key]: 'loading' }));
    const result = await loaders[key].fetch(range);
    if (requestId !== loadRequest.current[key]) return;
    if (result.success) {
      loaders[key].apply(result.data);
      setStatus((s) => ({ ...s, [key]: 'ready' }));
    } else {
      loaders[key].apply(null);
      setStatus((s) => ({ ...s, [key]: 'error' }));
    }
  };

  /** Reload every report (range / branch change, the Refresh button, a saved goal). */
  const reloadCore = (range = rangeParams) => Promise.all(Object.keys(loaders).map((key) => loadReport(key, range)));

  const drawerRange = useMemo(() => {
    if (!invoiceDrawer) return { from, to };
    if (invoiceDrawer.day) return { from: invoiceDrawer.day, to: invoiceDrawer.day };
    return {
      from: invoiceDrawer.from || from,
      to: invoiceDrawer.to || to,
    };
  }, [invoiceDrawer, from, to]);

  const loadDrawerInvoices = async ({
    page = drawerPage,
    search = drawerSearch,
    status = drawerStatus,
    filter = invoiceDrawer,
  } = {}) => {
    if (!filter) return;
    setDrawerLoading(true);
    setDrawerError('');
    const rangeFrom = filter.day || filter.from || from;
    const rangeTo = filter.day || filter.to || to;
    const params = {
      page,
      limit: 50,
      from: rangeFrom,
      to: rangeTo,
    };
    if (canPickBranch && branchId) params.branch_id = branchId;
    if (filter.day) params.day = filter.day;
    if (filter.salesAgentId) params.sales_agent_id = filter.salesAgentId;
    if (status && status !== 'All') params.status = status;
    if (search.trim()) params.search = search.trim();
    const res = await getReportInvoices(params);
    if (res.success) {
      setDrawerInvoices(res.data || []);
      setDrawerSummary(res.summary || null);
      setDrawerPagination(res.pagination || {
        page, limit: 50, total: (res.data || []).length, totalPages: 1,
      });
    } else {
      setDrawerInvoices([]);
      setDrawerSummary(null);
      setDrawerError(res.message || 'Failed to load invoices.');
    }
    setDrawerLoading(false);
  };

  const openInvoiceDrawer = (opts = {}) => {
    setDrawerPage(1);
    setDrawerSearch('');
    setDrawerSearchInput('');
    setDrawerStatus('All');
    setInvoiceDrawer({
      day: opts.day || null,
      from: opts.from || null,
      to: opts.to || null,
      salesAgentId: opts.salesAgentId || null,
      title: opts.title || 'Invoices',
    });
  };

  const closeInvoiceDrawer = () => {
    setInvoiceDrawer(null);
    setDrawerInvoices([]);
    setDrawerSummary(null);
    setDrawerError('');
  };

  // Keyboard: Esc closes, Tab stays inside, focus returns to the opener. The invoice modal sits on top of the drawer, so the drawer yields while the modal is open.
  const drawerPanelRef = useRef(null);
  const invoiceModalRef = useRef(null);
  useDialogA11y({ active: Boolean(invoiceDrawer), containerRef: drawerPanelRef, onClose: () => { if (!viewingInvoiceId) closeInvoiceDrawer(); } });
  useDialogA11y({ active: Boolean(viewingInvoiceId), containerRef: invoiceModalRef, onClose: () => setViewingInvoiceId(null) });

  const applyDrawerSearch = () => {
    setDrawerPage(1);
    setDrawerSearch(drawerSearchInput.trim());
  };

  useEffect(() => {
    if (!branchesReady) return;
    reloadCore(rangeParams);
  }, [from, to, preset, branchId, branchesReady]);

  // OM / Super Admin: move through the overdue accounts without reloading the other reports.
  const goToDelinqPage = async (nextPage) => {
    if (!canPickBranch || nextPage === delinqLoadedPage.current) return;
    setDelinqPage(nextPage);
    setDelinqPageLoading(true);
    const res = await getReportDelinquency({
      ...rangeParams, page: nextPage, sort: delinqSortRef.current.key, dir: delinqSortRef.current.dir,
    });
    if (res.success) {
      delinqLoadedPage.current = res.data?.accountsPagination?.page || nextPage;
      setDelinqPage(delinqLoadedPage.current);
      setDelinquencyData(res.data);
    } else {
      setDelinqPage(delinqLoadedPage.current);
      showToast(res.message || 'Failed to load that page.', 'error');
    }
    setDelinqPageLoading(false);
  };

  // Click a column heading: same column flips direction, a new column starts ascending (amounts / days: descending).
  const sortDelinqAccounts = async (key) => {
    if (!canPickBranch) return;
    const dir = delinqSortRef.current.key === key
      ? (delinqSortRef.current.dir === 'asc' ? 'desc' : 'asc')
      : (key === 'outstanding' || key === 'days' || key === 'last_payment' ? 'desc' : 'asc');
    const next = { key, dir };
    const previous = delinqSortRef.current;
    delinqSortRef.current = next;
    setDelinqSort(next);
    setDelinqPageLoading(true);
    const res = await getReportDelinquency({ ...rangeParams, page: 1, sort: key, dir });
    if (res.success) {
      delinqLoadedPage.current = 1;
      setDelinqPage(1);
      setDelinquencyData(res.data);
    } else {
      delinqSortRef.current = previous;
      setDelinqSort(previous);
      showToast(res.message || 'Failed to sort the overdue accounts.', 'error');
    }
    setDelinqPageLoading(false);
  };

  useEffect(() => {
    if (!invoiceDrawer) return undefined;
    loadDrawerInvoices({ page: drawerPage, search: drawerSearch, status: drawerStatus, filter: invoiceDrawer });
    return undefined;
  }, [drawerPage, drawerStatus, drawerSearch, invoiceDrawer]);

  const periodHint = collectionData?.periodLabel || salesData?.periodLabel || 'This Month';
  const rangeHint = collectionData?.displayRange
    || (from && to ? `${formatDisplayDate(from)} – ${formatDisplayDate(to)}` : null);
  const rangeButtonLabel = rangeHint || periodHint;

  const selectTab = (nextTab) => {
    setViewingInvoiceId(null);
    setTab(nextTab);
    syncReportsUrl({ nextTab });
  };

  // Tabs: Left/Right (and Home/End) move between sections, as in a standard tab list.
  const onTabKeyDown = (event) => {
    const keys = tabs.map((t) => t.key);
    const at = keys.indexOf(tab);
    let next = -1;
    if (event.key === 'ArrowRight') next = (at + 1) % keys.length;
    else if (event.key === 'ArrowLeft') next = (at - 1 + keys.length) % keys.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = keys.length - 1;
    if (next < 0) return;
    event.preventDefault();
    selectTab(keys[next]);
    document.getElementById(`reports-tab-${keys[next]}`)?.focus();
  };

  const applyReportsRange = ({ preset: nextPreset, from: nextFrom, to: nextTo }) => {
    setPreset(nextPreset);
    setFrom(nextFrom);
    setTo(nextTo);
    syncReportsUrl({ nextPreset, nextFrom, nextTo });
  };

  const applyBranch = (nextBranch, { nextTab } = {}) => {
    setBranchId(nextBranch);
    if (nextTab) setTab(nextTab);
    syncReportsUrl({ nextBranch, ...(nextTab ? { nextTab } : {}) });
  };

  const viewBranchFromComparison = (nextBranch) => {
    applyBranch(nextBranch, { nextTab: 'collection' });
  };

  const collectors = collectionData?.collectors || [];
  const agents = salesData?.agents || [];
  const overdueAccounts = delinquencyData?.accounts || [];
  // KPI strip: current overdue exposure (as of today); falls back to the range-end summary if not provided
  const exposure = delinquencyData?.pointInTime || { ...(delinquencyData?.summary || {}), asOf: delinquencyData?.asOf };
  // OM / Super Admin: the overdue accounts list at the bottom of the Delinquency tab (one branch or all branches)
  const orgAccountsCard = canPickBranch ? (
    <OrgDelinquencyAccounts
      accounts={overdueAccounts}
      pagination={delinquencyData?.accountsPagination}
      branchName={selectedBranch?.name || delinquencyData?.scope?.branchName}
      loading={delinqPageLoading}
      sort={delinqSort}
      onSort={sortDelinqAccounts}
      onPage={goToDelinqPage}
      onViewCustomer={(customerId) => navigate(`${opsBase}/customers/${customerId}`)}
      onOpenDispatch={(collectorId) => navigate(`${opsBase}/field-operations/collectors/${collectorId}`)}
    />
  ) : null;
  const inventoryItems = inventoryData?.items || inventoryData?.lowStockItems || [];

  const sortedCollectors = useMemo(
    () => sortRows(collectors, sortKey === 'name' ? 'name' : sortKey === 'payments' ? 'payments' : sortKey === 'last' ? 'last' : 'primary', sortDir, {
      primary: (r) => r.collected,
      name: (r) => r.name,
      payments: (r) => r.paymentCount,
      last: (r) => r.lastPaymentDate || '',
    }),
    [collectors, sortKey, sortDir],
  );
  const sortedAgents = useMemo(
    () => sortRows(agents, sortKey === 'name' ? 'name' : sortKey === 'invoices' ? 'invoices' : sortKey === 'last' ? 'last' : 'primary', sortDir, {
      primary: (r) => r.revenue,
      name: (r) => r.name,
      invoices: (r) => r.invoiceCount,
      last: (r) => r.lastInvoiceDate || '',
    }),
    [agents, sortKey, sortDir],
  );
  const sortedOverdue = useMemo(
    () => sortRows(
      overdueAccounts,
      sortKey === 'name' ? 'name'
        : sortKey === 'outstanding' ? 'outstanding'
          : sortKey === 'bucket' ? 'bucket'
            : 'primary',
      sortDir,
      {
        primary: (r) => r.daysOverdue,
        name: (r) => r.customerName,
        outstanding: (r) => r.outstanding,
        bucket: (r) => r.bucket,
      },
    ),
    [overdueAccounts, sortKey, sortDir],
  );
  const sortedInventory = useMemo(
    () => sortRows(
      inventoryItems,
      ['name', 'category', 'unitsSold', 'revenue', 'qty'].includes(sortKey) ? sortKey : 'primary',
      sortDir,
      {
        primary: (r) => ({ 'Out of Stock': 0, 'Critical Stock': 1, 'Low Stock': 2, Sufficient: 3 }[r.status] ?? 9),
        name: (r) => r.product_name,
        category: (r) => r.category || '',
        unitsSold: (r) => Number(r.unitsSold) || 0,
        revenue: (r) => Number(r.revenue) || 0,
        qty: (r) => r.available_stock,
      },
    ),
    [inventoryItems, sortKey, sortDir],
  );

  const pageCollectors = usePagination(sortedCollectors, { resetKey: `${from}-${to}-c-${sortKey}-${sortDir}` });
  const pageAgents = usePagination(sortedAgents, { resetKey: `${from}-${to}-a-${sortKey}-${sortDir}` });
  const pageOverdue = usePagination(sortedOverdue, { resetKey: `${from}-${to}-d-${sortKey}-${sortDir}` });
  const pageInventory = usePagination(sortedInventory, { resetKey: `inv-${from}-${to}-${sortKey}-${sortDir}` });

  const collectionSeries = collectionData?.series || collectionData?.daily || [];
  const collectionAllZero = collectionSeries.length > 0 && collectionSeries.every((r) => !r.amount);
  const salesSeries = salesData?.series || salesData?.weekly || [];
  const salesAllZero = salesSeries.length > 0 && salesSeries.every((r) => !(r.amount ?? r.actual));
  const methodSeries = collectionData?.byMethod || [];
  const cashCredit = salesData?.cashVsCredit || [];
  const aging = delinquencyData?.aging || [];
  const agingAllZero = aging.every((a) => !a.amount);
  const inventoryStatusDonut = [
    { name: 'Sufficient', value: inventoryData?.statusDonut?.sufficient || 0 },
    { name: 'Low', value: inventoryData?.statusDonut?.low || 0 },
    { name: 'Out of stock', value: inventoryData?.statusDonut?.outOfStock || 0 },
  ];
  const inventorySellThrough = inventoryData?.sellThroughPct;

  const exportBranchReport = async (format) => {
    setExportBusy(true);
    try {
      if (status[tab] === 'loading') {
        showToast('This report is still loading. Try again in a moment.', 'error');
        return;
      }
      let rows = [];
      let title = `Branch ${tab} Report`;
      let filename = `branch-${tab}-report`;
      // OM / Super Admin "All branches": the file is the by-branch table as it is on screen.
      const orgAll = canPickBranch && !branchId;
      let auditDetail;
      let headerRange = rangeHint || periodHint;
      if (orgAll) filename = `all-branches-${tab}-report`;
      if (tab === 'comparison') {
        if (!canPickBranch || loadErrors.comparison || !comparisonData) {
          showToast('Branch comparison is unavailable. Retry before exporting.', 'error');
          return;
        }
        filename = 'branch-comparison-report';
        auditDetail = 'Branch Comparison';
        rows = (comparisonData.rows || []).map((r) => ({
          branch: r.branchName,
          collected: r.collected,
          expected: r.expected,
          collected_vs_expected_pct: r.cashReceivedPct,
          overdue_amount: r.overdueAmount,
          overdue_accounts: r.overdueAccounts,
          par_pct: r.parPct,
          portfolio: r.portfolio,
          active_accounts: r.activeAccounts,
          collectors: r.collectors,
          sales_agents: r.salesAgents,
          stops_closed: r.stopsClosed,
          stops_assigned: r.stopsAssigned,
          confirmed_sales: r.confirmedSales,
        }));
        title = `Branch Comparison (${rangeHint || periodHint}) — All branches`;
      } else if (tab === 'collection') {
        if (loadErrors.collection || !collectionData) {
          showToast('Collections report is unavailable. Retry before exporting.', 'error');
          return;
        }
        if (orgAll) {
          rows = orgBranchExportRows('collection', collectionData);
          auditDetail = 'By branch';
        } else {
          rows = sortedCollectors.map((r) => ({
            collector: r.name,
            collected: r.collected,
            payments: r.paymentCount,
            last_payment: r.lastPaymentDate || '',
          }));
        }
        title = `Collections (${rangeHint || periodHint}) — ${scopeLabel || 'Branch'}`;
      } else if (tab === 'sales') {
        if (loadErrors.sales || !salesData) {
          showToast('Sales report is unavailable. Retry before exporting.', 'error');
          return;
        }
        if (orgAll) {
          rows = orgBranchExportRows('sales', salesData);
          auditDetail = 'By branch';
        } else {
          rows = sortedAgents.map((r) => ({
            sales_agent: r.name,
            revenue: r.revenue,
            invoices: r.invoiceCount,
            last_invoice: r.lastInvoiceDate || '',
          }));
        }
        title = `Sales (${rangeHint || periodHint}) — ${scopeLabel || 'Branch'}`;
      } else if (tab === 'inventory') {
        if (loadErrors.inventory || !inventoryData) {
          showToast('Inventory report is unavailable. Retry before exporting.', 'error');
          return;
        }
        if (orgAll) {
          rows = orgBranchExportRows('inventory', inventoryData);
          auditDetail = 'By branch';
        } else {
          rows = sortedInventory.map((r) => ({
            product: r.product_name,
            sku: r.sku,
            category: r.category || '',
            units_sold: r.unitsSold || 0,
            revenue: r.revenue || 0,
            on_hand: r.available_stock,
            status: r.status,
          }));
        }
        title = `Inventory (${rangeHint || periodHint}) — ${scopeLabel || 'Branch'}`;
      } else if (tab === 'delinquency') {
        if (loadErrors.delinquency || !delinquencyData) {
          showToast('Delinquency report is unavailable. Retry before exporting.', 'error');
          return;
        }
        let exportAccounts = sortedOverdue;
        if (canPickBranch) {
          // the screen only holds one server page; export the whole list
          const full = await getReportDelinquency({ ...rangeParams, sort: delinqSortRef.current.key, dir: delinqSortRef.current.dir });
          if (!full.success) {
            showToast('Could not load the full overdue list for export.', 'error');
            return;
          }
          exportAccounts = full.data?.accounts || [];
        }
        if (canPickBranch) {
          auditDetail = 'Overdue accounts';
          headerRange = `${rangeHint || periodHint} (overdue as of ${formatDisplayDate(delinquencyData.asOf)})`;
        }
        rows = exportAccounts.map((r) => ({
          ...(canPickBranch ? { branch: r.branchName || '' } : {}),
          customer: r.customerName,
          collector: r.collectorName,
          territory: r.territory,
          outstanding: r.outstanding,
          days_overdue: r.daysOverdue,
          bucket: r.bucket,
          last_payment: r.lastPaymentDate || '',
        }));
        title = `Delinquency as of ${formatDisplayDate(delinquencyData.asOf)} — ${scopeLabel || 'Branch'}`;
      } else {
        showToast('Nothing to export for this tab.', 'error');
        return;
      }
      let fileOptions = { format, filename, title };
      // Every export (Branch Manager, OM, Super Admin) is written to the audit log BEFORE the file is produced,
      // so no export goes unrecorded. The server decides the branch from the caller's role.
      if (!rows.length) {
        showToast('Nothing to export.', 'error');
        return;
      }
      if (canPickBranch) {
        // OM / Super Admin: the file header names the branches, the tab and the date range.
        const tabLabel = tabs.find((t) => t.key === tab)?.label || tab;
        const branchesText = orgAll
          ? orgExportBranchesText(tab === 'collection' ? collectionData : tab === 'sales' ? salesData : tab === 'inventory' ? inventoryData : delinquencyData)
          : (selectedBranch?.name || scopeLabel);
        fileOptions = {
          ...fileOptions,
          ...orgExportHeader({ tabLabel, branchesText, rangeText: headerRange }),
        };
      }
      const audit = await logReportExport({
        tab,
        format,
        from,
        to,
        preset,
        ...(canPickBranch && branchId ? { branch_id: branchId } : {}),
        rows: rows.length,
        ...(auditDetail ? { detail: auditDetail } : {}),
      });
      if (!audit?.success) {
        showToast(audit?.message || 'Could not record the export. Nothing was downloaded.', 'error');
        return;
      }
      const ok = exportRows(rows, fileOptions);
      if (ok) showToast(format === 'pdf' ? 'Report exported as PDF.' : 'Excel file downloaded.', 'success');
      else showToast('Nothing to export.', 'error');
    } finally {
      setExportBusy(false);
    }
  };

  const exportDrawerInvoices = async (format) => {
    if (!invoiceDrawer) return;
    setExportingInvoices(true);
    try {
      const all = [];
      let page = 1;
      let totalPages = 1;
      const paramsBase = {
        from: drawerRange.from,
        to: drawerRange.to,
        search: drawerSearch.trim() || undefined,
        status: drawerStatus !== 'All' ? drawerStatus : undefined,
        sales_agent_id: invoiceDrawer.salesAgentId || undefined,
      };
      if (canPickBranch && branchId) paramsBase.branch_id = branchId;
      if (invoiceDrawer.day) paramsBase.day = invoiceDrawer.day;
      do {
        const res = await getReportInvoices({
          page,
          limit: 200,
          ...paramsBase,
        });
        if (!res.success) {
          showToast(res.message || 'Failed to load invoices for export.', 'error');
          return;
        }
        all.push(...(res.data || []));
        totalPages = Number(res.pagination?.totalPages) || 1;
        page += 1;
      } while (page <= totalPages);
      const rows = all.map((row) => ({
        invoice: row.invoice_number,
        customer: row.customer_name,
        amount: row.total_amount,
        date: row.invoices_date,
        status: row.status,
        sales_agent: row.sales_agent_name || '',
      }));
      let invoiceOptions = {
        format,
        filename: 'branch-invoices-report',
        title: `Sales Invoices (${formatDisplayDate(drawerRange.from)} – ${formatDisplayDate(drawerRange.to)}) — ${scopeLabel || 'Branch'}`,
      };
      // Same rules as the page export: audit-logged (with the drawer's active filters) before the file exists.
      if (!rows.length) {
        showToast('Nothing to export.', 'error');
        return;
      }
      const drawerFilters = [
        drawerStatus !== 'All' ? `Status ${drawerStatus}` : '',
        invoiceDrawer.salesAgentId ? 'Sales agent filter' : '',
        invoiceDrawer.day ? `Day ${invoiceDrawer.day}` : '',
        drawerSearch.trim() ? `Search ${drawerSearch.trim()}` : '',
      ].filter(Boolean).join('; ');
      const audit = await logReportExport({
        tab: 'sales',
        format,
        from: drawerRange.from,
        to: drawerRange.to,
        ...(canPickBranch && branchId ? { branch_id: branchId } : {}),
        rows: rows.length,
        detail: 'Sales invoices',
        ...(drawerFilters ? { filters: drawerFilters } : {}),
      });
      if (!audit?.success) {
        showToast(audit?.message || 'Could not record the export. Nothing was downloaded.', 'error');
        return;
      }
      if (canPickBranch) {
        // OM / Super Admin: header names branches, tab and dates.
        invoiceOptions = {
          ...invoiceOptions,
          ...orgExportHeader({
            tabLabel: 'Sales invoices',
            branchesText: branchId ? (selectedBranch?.name || scopeLabel) : 'All branches',
            rangeText: `${formatDisplayDate(drawerRange.from)} – ${formatDisplayDate(drawerRange.to)}`,
          }),
        };
      }
      const ok = exportRows(rows, invoiceOptions);
      if (ok) showToast(format === 'pdf' ? 'Invoices exported as PDF.' : 'Invoices Excel downloaded.', 'success');
      else showToast('Nothing to export.', 'error');
    } finally {
      setExportingInvoices(false);
    }
  };

  const openScorecard = (role, id) => {
    const params = new URLSearchParams();
    params.set('from', from);
    params.set('to', to);
    params.set('preset', preset);
    params.set('tab', role === 'sales' ? 'sales' : 'collectors');
    // the OM / Super Admin carry the branch they are looking at; the Branch Manager's own branch is implicit
    if (canPickBranch && branchId) params.set('branch_id', branchId);
    navigate(`${opsBase}/staff-performance/${role}/${id}?${params.toString()}`);
  };

  return (
    <div className="page bm-reports-page">
      <ReportCard className="bm-reports-card--header">
        <div className="bm-reports-header">
          {!canPickBranch ? (
            <p className="bm-reports-card__subtitle">
              {branchName === 'All Branches' ? 'Organization-wide view' : (branchName || 'Branch')}
            </p>
          ) : null}
          <div className="bm-reports-header__bar">
            <div className="bm-reports-header-tabs">
              <div className="segmented-control bm-reports-tabs" role="tablist" aria-label="Report sections" onKeyDown={onTabKeyDown}>
                {tabs.map((t) => (
                  <button
                    key={t.key}
                    id={`reports-tab-${t.key}`}
                    role="tab"
                    aria-selected={tab === t.key}
                    tabIndex={tab === t.key ? 0 : -1}
                    className={tab === t.key ? 'segment active' : 'segment'}
                    type="button"
                    onClick={() => selectTab(t.key)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="bm-reports-toolbar__actions">
              <ReportBranchSelect
                currentUser={currentUser}
                value={branchId}
                options={branchOptions}
                disabled={!branchesReady}
                onChange={applyBranch}
              />
              <DateRangePopover
                buttonLabel={rangeButtonLabel}
                preset={preset}
                from={from}
                to={to}
                presets={REPORTS_RANGE_PRESETS}
                open={rangeOpen}
                onOpenChange={setRangeOpen}
                onApply={applyReportsRange}
              />
              {tab === 'inventory' ? (
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => navigate(canPickBranch ? '/operating-manager/admin/inventory' : `${opsBase}/branch-inventory`)}
                >
                  Open Inventory Overview →
                </button>
              ) : null}
              <button
                type="button"
                className="button secondary"
                disabled={exportBusy}
                onClick={() => exportBranchReport('pdf')}
              >
                {exportBusy ? 'Preparing…' : 'Export PDF'}
              </button>
            </div>
          </div>
        </div>
      </ReportCard>

      {tab === 'comparison' && canPickBranch ? (
        status.comparison !== 'ready' ? (
          <ReportTabPlaceholder
            state={status.comparison === 'error' ? 'error' : 'loading'}
            layout={REPORT_TAB_LAYOUTS.comparison}
            what="branch comparison"
            onRetry={() => loadReport('comparison', comparisonParams)}
          />
        ) : (
          <OrgBranchComparisonView
            data={comparisonData}
            onViewBranch={viewBranchFromComparison}
            error={false}
            onRetry={() => loadReport('comparison', comparisonParams)}
          />
        )
      ) : null}

      {tab === 'collection' && (
        status.collection !== 'ready' ? (
          <ReportTabPlaceholder state={status.collection === 'error' ? 'error' : 'loading'} layout={REPORT_TAB_LAYOUTS.collection} what="collection report" onRetry={() => loadReport('collection')} />
        ) : canPickBranch && !branchId && collectionData?.byBranch ? (
          <OrgCollectionsView data={collectionData} onViewBranch={applyBranch} />
        ) : (
          <>
            <ReportCard>
              <KpiStrip items={[
                {
                  label: 'Collections',
                  value: formatCollectionsKpiValue(collectionData),
                  sub: (
                    <span className="bm-reports-kpi-sub" style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '0 0.35rem', alignItems: 'baseline' }}>
                      <BranchGoalSub data={collectionData} metric="cash" readOnly={canPickBranch} onSetGoal={() => setGoalsOpen(true)} />
                      <CollectionsExpectedSub data={collectionData} />
                      {canPickBranch ? (
                        <InfoTip label="About collected vs expected">
                          After a customer is transferred to another branch, cash already received stays with the
                          branch that recorded it, while expected collection follows the customer&apos;s current branch.
                        </InfoTip>
                      ) : null}
                    </span>
                  ),
                },
                {
                  label: 'Avg payment',
                  value: formatCurrency(collectionData?.summary?.avgPayment || 0),
                  sub: <span className="muted" style={{ fontSize: '0.8rem' }}>{collectionData?.summary?.paymentCount || 0} receipts</span>,
                },
                {
                  label: 'Avg daily',
                  value: formatCurrency(collectionData?.summary?.avgDaily || 0),
                  sub: <TrendText trend={collectionData?.summary?.trend} />,
                },
                {
                  label: 'Peak vs low day',
                  value: collectionData?.summary?.peakDayAmount != null
                    ? `${formatCurrency(collectionData.summary.peakDayAmount)} / ${formatCurrency(collectionData.summary.lowestDayAmount || 0)}`
                    : '—',
                },
              ]}
              />
              <DescriptiveCallout
                text={buildCollectionsNarrative({
                  summary: collectionData?.summary,
                  series: collectionSeries,
                  collectors,
                  isOrg: false,
                })}
              />
            </ReportCard>
            <div className="bm-reports-chart-row">
              <ReportCard title={collectionData?.chartGroupBy === 'week' ? 'Collections per week' : 'Collections per day'}>
                {!collectionSeries.length || collectionAllZero ? (
                  <ChartEmpty />
                ) : (
                  <div style={{ width: '100%', height: 240, flex: 1 }}>
                    <ResponsiveContainer>
                      <BarChart data={collectionSeries}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} />
                        <XAxis dataKey={collectionData?.chartGroupBy === 'week' ? 'weekStart' : 'day'} tick={{ fontSize: 11 }} tickFormatter={(v) => formatDisplayDate(v)} />
                        <YAxis tick={{ fontSize: 11 }} tickFormatter={formatAxisCurrency} domain={[0, 'auto']} allowDecimals={false} width={72} />
                        <Tooltip formatter={(v) => formatCurrency(v)} labelFormatter={(l) => formatDisplayDate(l)} />
                        {collectionData?.summary?.targetSet ? (
                          <ReferenceLine y={collectionData.summary.totalTarget} stroke="#94A3B8" strokeDasharray="5 5" />
                        ) : null}
                        <Bar dataKey="amount" name="Collected" fill="#153450" maxBarSize={48} radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
                <DescriptiveCallout
                  text={buildDailyCollectionsChartNarrative({
                    series: collectionSeries,
                    chartGroupBy: collectionData?.chartGroupBy,
                    total: collectionData?.summary?.totalCollected,
                  })}
                  empty={!collectionSeries.length || collectionAllZero}
                />
              </ReportCard>
              <ReportCard title="By payment method">
                <DonutWithLegend data={methodSeries} valueKey="amount" nameKey="method" valueFormatter={formatCurrency} />
                <DescriptiveCallout
                  text={buildPaymentMethodChartNarrative({ methodSeries })}
                  empty={!methodSeries.some((r) => (Number(r.amount) || 0) > 0)}
                />
              </ReportCard>
            </div>
            <ReportCard title="Collectors">
              {!collectors.length ? (
                <EmptyState title="No collectors" description="No active collectors for this branch." />
              ) : (
                <>
                  <div className="corvex-table-wrapper" role="region" aria-label="Collectors table" tabIndex={0}>
                    <table className="corvex-table">
                      <thead>
                        <tr>
                          <SortTh label="Collector" active={sortKey === 'name'} dir={sortDir} onClick={() => toggleSort('name')} />
                          {canPickBranch ? <th>Branch</th> : null}
                          <SortTh label="Collected" align="right" active={sortKey === 'primary'} dir={sortDir} onClick={() => toggleSort('primary')} />
                          <th style={{ textAlign: 'right' }}>Expected</th>
                          <SortTh label="Payments" align="right" active={sortKey === 'payments'} dir={sortDir} onClick={() => toggleSort('payments')} />
                          <SortTh label="Last payment" align="right" active={sortKey === 'last'} dir={sortDir} onClick={() => toggleSort('last')} />
                          <th style={{ textAlign: 'right' }}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pageCollectors.paginatedData.map((c) => (
                          <tr key={c.id}>
                            <td><strong>{c.name}</strong></td>
                            {canPickBranch ? <td>{c.branchName || selectedBranch?.name || '—'}</td> : null}
                            <td style={{ textAlign: 'right' }}>{formatCurrency(c.collected)}</td>
                            <td style={{ textAlign: 'right' }} title={[
                              `Current due: ${formatCurrency(c.expectedCurrentDue || 0)}`,
                              `Overdue carried in: ${formatCurrency(c.expectedOverdueCarriedIn || 0)}`,
                              c.cashReceivedPct != null ? `Cash received: ${c.cashReceivedPct}%` : null,
                            ].filter(Boolean).join('\n')}>
                              {formatCurrency(c.expected || 0)}
                            </td>
                            <td style={{ textAlign: 'right' }}>{c.paymentCount}</td>
                            <td style={{ textAlign: 'right' }}>{c.lastPaymentDate ? formatDisplayDate(c.lastPaymentDate) : '—'}</td>
                            <td className="table-actions" style={{ textAlign: 'right' }}>
                              <ScorecardLink name={c.name} onClick={() => openScorecard('collector', c.id)} />
                            </td>
                          </tr>
                        ))}
                        {collectionData?.expectedCollection?.unassigned
                          && (Number(collectionData.expectedCollection.unassigned.expected) || 0) > 0 ? (
                          <tr>
                            <td><strong>Unassigned</strong></td>
                            {canPickBranch ? <td>—</td> : null}
                            <td style={{ textAlign: 'right' }} className="muted">—</td>
                            <td style={{ textAlign: 'right' }} title={[
                              `Current due: ${formatCurrency(collectionData.expectedCollection.unassigned.currentDue || 0)}`,
                              `Overdue carried in: ${formatCurrency(collectionData.expectedCollection.unassigned.overdueCarriedIn || 0)}`,
                            ].join('\n')}>
                              {formatCurrency(collectionData.expectedCollection.unassigned.expected || 0)}
                            </td>
                            <td style={{ textAlign: 'right' }} className="muted">—</td>
                            <td style={{ textAlign: 'right' }} className="muted">—</td>
                            <td />
                          </tr>
                        ) : null}
                      </tbody>
                    </table>
                  </div>
                  <Pagination {...pageCollectors} />
                </>
              )}
            </ReportCard>
          </>
        )
      )}

      {tab === 'sales' && (
        status.sales !== 'ready' ? (
          <ReportTabPlaceholder state={status.sales === 'error' ? 'error' : 'loading'} layout={REPORT_TAB_LAYOUTS.sales} what="sales report" onRetry={() => loadReport('sales')} />
        ) : canPickBranch && !branchId && salesData?.byBranch ? (
          <OrgSalesView
            data={salesData}
            onViewBranch={applyBranch}
            onViewInvoices={() => openInvoiceDrawer({ title: 'Sales invoices' })}
          />
        ) : (
          <>
            <ReportCard>
              <KpiStrip items={[
                {
                  label: 'Confirmed sales',
                  value: formatCurrency(salesData?.summary?.totalActual || 0),
                  sub: <BranchGoalSub data={salesData} metric="sales" readOnly={canPickBranch} onSetGoal={() => setGoalsOpen(true)} />,
                },
                {
                  label: 'Invoices',
                  value: String(salesData?.summary?.totalInvoices || 0),
                  sub: <TrendText trend={salesData?.summary?.trend} />,
                },
                { label: 'Avg invoice (AOV)', value: formatCurrency(salesData?.summary?.avgInvoice || 0) },
                {
                  label: 'Invoice range',
                  value: salesData?.summary?.largestInvoice != null
                    ? `${formatCurrency(salesData.summary.smallestInvoice || 0)} – ${formatCurrency(salesData.summary.largestInvoice)}`
                    : '—',
                },
              ]}
              />
              <DescriptiveCallout
                text={buildSalesNarrative({
                  summary: salesData?.summary,
                  series: salesSeries,
                  agents: salesData?.agents || [],
                  isOrg: false,
                })}
              />
            </ReportCard>
            <div className="bm-reports-chart-row">
              <ReportCard
                title={salesData?.chartGroupBy === 'week' ? 'Confirmed sales per week' : 'Confirmed sales per day'}
                headerRight={(
                  <button type="button" className="button ghost" style={{ textDecoration: 'underline' }} onClick={() => openInvoiceDrawer({ title: 'Sales invoices' })}>
                    View invoices
                  </button>
                )}
              >
                {!salesSeries.length || salesAllZero ? (
                  <ChartEmpty />
                ) : (
                  <div style={{ width: '100%', height: 240, flex: 1 }}>
                    <ResponsiveContainer>
                      <BarChart
                        data={salesSeries}
                        style={{ cursor: 'pointer' }}
                        onClick={(state) => {
                          const label = state?.activeLabel;
                          if (!label) return;
                          if (salesData?.chartGroupBy === 'week') {
                            const weekStart = String(label).slice(0, 10);
                            const weekEndRaw = new Date(`${weekStart}T12:00:00Z`);
                            weekEndRaw.setUTCDate(weekEndRaw.getUTCDate() + 6);
                            const weekEnd = weekEndRaw.toISOString().slice(0, 10);
                            const clippedEnd = to && weekEnd > to ? to : weekEnd;
                            const clippedStart = from && weekStart < from ? from : weekStart;
                            openInvoiceDrawer({
                              from: clippedStart,
                              to: clippedEnd,
                              title: `Invoices · week of ${formatDisplayDate(weekStart)}`,
                            });
                            return;
                          }
                          const day = String(label).slice(0, 10);
                          openInvoiceDrawer({
                            day,
                            title: `Invoices · ${formatDisplayDate(day)}`,
                          });
                        }}
                      >
                        <CartesianGrid strokeDasharray="3 3" vertical={false} />
                        <XAxis dataKey={salesData?.chartGroupBy === 'week' ? 'weekStart' : 'day'} tick={{ fontSize: 11 }} tickFormatter={(v) => formatDisplayDate(v)} />
                        <YAxis tick={{ fontSize: 11 }} tickFormatter={formatAxisCurrency} domain={[0, 'auto']} allowDecimals={false} width={72} />
                        <Tooltip formatter={(v) => formatCurrency(v)} labelFormatter={(l) => formatDisplayDate(l)} />
                        {salesData?.summary?.targetSet ? (
                          <ReferenceLine y={salesData.summary.totalTarget} stroke="#94A3B8" strokeDasharray="5 5" />
                        ) : null}
                        <Bar dataKey="amount" name="Sales" fill="#153450" maxBarSize={48} radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
                <DescriptiveCallout
                  text={buildDailySalesChartNarrative({
                    series: salesSeries,
                    chartGroupBy: salesData?.chartGroupBy,
                    total: salesData?.summary?.totalActual,
                  })}
                  empty={!salesSeries.length || salesAllZero}
                />
              </ReportCard>
              <ReportCard title="Cash vs Credit">
                <DonutWithLegend data={cashCredit} valueKey="amount" nameKey="name" valueFormatter={formatCurrency} />
                <DescriptiveCallout
                  text={buildCashCreditChartNarrative({ cashCredit })}
                  empty={!cashCredit.some((r) => (Number(r.amount) || 0) > 0)}
                />
              </ReportCard>
            </div>
            <ReportCard title="Sales agents">
              {!agents.length ? (
                <EmptyState title="No sales agents" description="No active sales agents for this branch." />
              ) : (
                <>
                  <div className="corvex-table-wrapper" role="region" aria-label="Sales agents table" tabIndex={0}>
                    <table className="corvex-table">
                      <thead>
                        <tr>
                          <SortTh label="Sales agent" active={sortKey === 'name'} dir={sortDir} onClick={() => toggleSort('name')} />
                          {canPickBranch ? <th>Branch</th> : null}
                          <SortTh label="Confirmed revenue" align="right" active={sortKey === 'primary'} dir={sortDir} onClick={() => toggleSort('primary')} />
                          <SortTh label="Invoices" align="right" active={sortKey === 'invoices'} dir={sortDir} onClick={() => toggleSort('invoices')} />
                          <SortTh label="Last invoice" align="right" active={sortKey === 'last'} dir={sortDir} onClick={() => toggleSort('last')} />
                          <th style={{ textAlign: 'right' }}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pageAgents.paginatedData.map((a) => (
                          <tr key={a.id}>
                            <td><strong>{a.name}</strong></td>
                            {canPickBranch ? <td>{selectedBranch?.name || '—'}</td> : null}
                            <td style={{ textAlign: 'right' }}>{formatCurrency(a.revenue)}</td>
                            <td style={{ textAlign: 'right' }}>{a.invoiceCount}</td>
                            <td style={{ textAlign: 'right' }}>{a.lastInvoiceDate ? formatDisplayDate(a.lastInvoiceDate) : '—'}</td>
                            <td className="table-actions" style={{ textAlign: 'right' }}>
                              <ScorecardLink name={a.name} onClick={() => openScorecard('sales', a.id)} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <Pagination {...pageAgents} />
                </>
              )}
            </ReportCard>
          </>
        )
      )}

      {tab === 'delinquency' && (
        status.delinquency !== 'ready' ? (
          <ReportTabPlaceholder state={status.delinquency === 'error' ? 'error' : 'loading'} layout={REPORT_TAB_LAYOUTS.delinquency} what="delinquency report" onRetry={() => loadReport('delinquency')} />
        ) : canPickBranch && !branchId && delinquencyData?.byBranch ? (
          <>
            <OrgDelinquencyView data={delinquencyData} onViewBranch={applyBranch} />
            {orgAccountsCard}
          </>
        ) : (
          <>
            <ReportCard>
              <KpiStrip items={[
                { label: 'Overdue exposure', value: formatCurrency(exposure.overdueAmount || 0), sub: <span className="muted" style={{ fontSize: '0.8rem' }}>as of today</span> },
                { label: 'Overdue accounts', value: String(exposure.overdueAccounts || 0) },
                {
                  label: 'PAR %',
                  value: canPickBranch
                    ? parText(exposure.parPct, exposure.portfolio)
                    : `${exposure.parPct ?? 0}%`,
                },
                {
                  label: 'Avg / max DPD',
                  value: delinquencyData?.summary?.avgDpd != null
                    ? `${delinquencyData.summary.avgDpd} / ${delinquencyData.summary.maxDpd ?? '—'} days`
                    : '—',
                  sub: <TrendText trend={delinquencyData?.summary?.trend} invert />,
                },
              ]}
              />
              <p className="muted" style={{ margin: '8px 0 0', fontSize: '0.85rem' }}>
                Exposure, accounts and PAR are as of today ({formatDisplayDate(exposure.asOf || delinquencyData?.asOf)}).
                Trend, aging and the list below are as of {formatDisplayDate(delinquencyData?.asOf)} · installment invoices only
              </p>
              <DescriptiveCallout
                text={buildDelinquencyNarrative({
                  summary: delinquencyData?.summary,
                  pointInTime: exposure,
                  accounts: overdueAccounts,
                  aging,
                  isOrg: false,
                })}
              />
            </ReportCard>
            <div className="bm-reports-chart-row bm-reports-chart-row--single">
              <ReportCard title="Overdue aging">
                {agingAllZero ? (
                  <ChartEmpty />
                ) : (
                  <div style={{ width: '100%', height: 240, flex: 1 }}>
                    <ResponsiveContainer>
                      <BarChart data={aging}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} />
                        <XAxis dataKey="bucket" tick={{ fontSize: 12 }} />
                        <YAxis tick={{ fontSize: 11 }} tickFormatter={formatAxisCurrency} domain={[0, 'auto']} allowDecimals={false} width={72} />
                        <Tooltip formatter={(v) => formatCurrency(v)} />
                        <Bar dataKey="amount" name="Overdue amount" fill="#ef4444" maxBarSize={56} radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
                <DescriptiveCallout
                  text={buildAgingChartNarrative({ aging })}
                  empty={agingAllZero}
                />
              </ReportCard>
            </div>
            {canPickBranch ? orgAccountsCard : (
            <ReportCard title="Overdue accounts">
              <p className="muted" style={{ margin: '0 0 8px', fontSize: '0.85rem' }}>
                Collector, territory and status are current values.
              </p>
              {!overdueAccounts.length ? (
                <EmptyState title="No overdue accounts" description="No installment accounts are overdue as of the range end." />
              ) : (
                <>
                  <div className="corvex-table-wrapper" role="region" aria-label="Overdue accounts table" tabIndex={0}>
                    <table className="corvex-table">
                      <thead>
                        <tr>
                          <SortTh label="Customer" active={sortKey === 'name'} dir={sortDir} onClick={() => toggleSort('name')} />
                          <th>Collector</th>
                          <th>Territory</th>
                          <SortTh label="Outstanding" align="right" active={sortKey === 'outstanding'} dir={sortDir} onClick={() => toggleSort('outstanding')} />
                          <SortTh label="Days overdue" align="right" active={sortKey === 'primary'} dir={sortDir} onClick={() => toggleSort('primary')} />
                          <SortTh label="Bucket" active={sortKey === 'bucket'} dir={sortDir} onClick={() => toggleSort('bucket')} />
                          <th>Last payment</th>
                          <th style={{ textAlign: 'right' }}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pageOverdue.paginatedData.map((r) => (
                          <tr key={r.customerId}>
                            <td><strong>{r.customerName}</strong></td>
                            <td>{r.collectorName}</td>
                            <td>{r.territory}</td>
                            <td style={{ textAlign: 'right' }}>{formatCurrency(r.outstanding)}</td>
                            <td style={{ textAlign: 'right' }}>{r.daysOverdue}</td>
                            <td>{r.bucket}</td>
                            <td>{r.lastPaymentDate ? formatDisplayDate(r.lastPaymentDate) : '—'}</td>
                            <td className="table-actions" style={{ textAlign: 'right' }}>
                              <button
                                type="button"
                                className="button ghost"
                                style={{ padding: 0, height: 'auto', fontSize: '0.85rem' }}
                                onClick={() => navigate(`${opsBase}/customers/${r.customerId}`)}
                              >
                                View customer →
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <Pagination {...pageOverdue} />
                </>
              )}
            </ReportCard>
            )}
          </>
        )
      )}

      {tab === 'inventory' && (
        status.inventory !== 'ready' ? (
          <ReportTabPlaceholder
            state={status.inventory === 'error' ? 'error' : 'loading'}
            layout={canPickBranch
              ? REPORT_TAB_LAYOUTS.inventory.filter((block) => !(block && !Array.isArray(block) && block.title === 'Product movement'))
              : REPORT_TAB_LAYOUTS.inventory}
            what="inventory report"
            onRetry={() => loadReport('inventory')}
          />
        ) : canPickBranch && !branchId && inventoryData?.byBranch ? (
          <OrgInventoryView data={inventoryData} onViewBranch={applyBranch} />
        ) : (
          <>
            <ReportCard title="Inventory movement and valuation">
              <KpiStrip items={[
                { label: 'Total stock value', value: formatCurrency(inventoryData?.stockValue || 0) },
                { label: 'Units sold', value: String(inventoryData?.unitsSold || 0) },
                {
                  label: 'Avg stock / SKU',
                  value: formatCurrency(inventoryData?.avgStockValuePerSku || 0),
                },
                {
                  label: 'Sell-through rate',
                  info: <InfoTip label="Sell-through formula" text="units sold ÷ (units sold + units on hand)" />,
                  value: inventorySellThrough == null ? '—' : `${inventorySellThrough}%`,
                },
                { label: 'Out of stock', value: String(inventoryData?.outOfStock ?? inventoryData?.summary?.outOfStock ?? 0) },
              ]}
              />
              {inventoryData?.rangeNote ? (
                <p className="muted" style={{ margin: '8px 0 0', fontSize: '0.85rem' }}>
                  {inventoryData.rangeNote}
                </p>
              ) : null}
              <DescriptiveCallout
                text={buildInventoryNarrative({
                  stockValue: inventoryData?.stockValue,
                  unitsSold: inventoryData?.unitsSold,
                  sellThroughPct: inventorySellThrough,
                  outOfStock: inventoryData?.outOfStock ?? inventoryData?.summary?.outOfStock,
                  avgStockValuePerSku: inventoryData?.avgStockValuePerSku,
                  byCategory: inventoryData?.stockValueByCategory,
                  isOrg: false,
                })}
              />
            </ReportCard>
            <div className="bm-reports-chart-row">
              <ReportCard title="Stock value by category">
                <DonutWithLegend
                  data={inventoryData?.stockValueByCategory || []}
                  valueKey="amount"
                  nameKey="name"
                  valueFormatter={formatCurrency}
                />
                <DescriptiveCallout
                  text={buildInventoryCategoryChartNarrative({
                    byCategory: inventoryData?.stockValueByCategory || [],
                  })}
                  empty={!(inventoryData?.stockValueByCategory || []).some((r) => (Number(r.amount) || 0) > 0)}
                />
              </ReportCard>
              <ReportCard title="Stock status">
                <DonutWithLegend
                  data={inventoryStatusDonut}
                  valueKey="value"
                  nameKey="name"
                  valueFormatter={(v) => String(v)}
                  centerLabel="Products"
                />
                <p className="muted" style={{ margin: '8px 0 0', fontSize: '0.8rem' }}>Low includes Critical</p>
                <DescriptiveCallout
                  text={buildInventoryStatusChartNarrative({ statusRows: inventoryStatusDonut })}
                  empty={!inventoryStatusDonut.some((r) => (Number(r.value) || 0) > 0)}
                />
              </ReportCard>
            </div>
            {canPickBranch ? null : (
            <ReportCard title="Product movement">
              {!inventoryItems.length ? (
                <EmptyState title="No inventory" description="No monitored stock products for this branch." />
              ) : (
                <>
                  <div className="corvex-table-wrapper" role="region" aria-label="Product movement table" tabIndex={0}>
                    <table className="corvex-table">
                      <thead>
                        <tr>
                          <SortTh label="Product" active={sortKey === 'name'} dir={sortDir} onClick={() => toggleSort('name')} />
                          <SortTh label="Category" active={sortKey === 'category'} dir={sortDir} onClick={() => toggleSort('category')} />
                          <SortTh label="Units sold" align="right" active={sortKey === 'unitsSold'} dir={sortDir} onClick={() => toggleSort('unitsSold')} />
                          <SortTh label="Revenue" align="right" active={sortKey === 'revenue'} dir={sortDir} onClick={() => toggleSort('revenue')} />
                          <SortTh label="On hand" align="right" active={sortKey === 'qty'} dir={sortDir} onClick={() => toggleSort('qty')} />
                          <SortTh label="Status" active={sortKey === 'primary'} dir={sortDir} onClick={() => toggleSort('primary')} />
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pageInventory.paginatedData.map((item) => (
                          <tr key={`${item.sku}-${item.productId || item.product_name}`}>
                            <td>
                              <strong>{item.product_name}</strong>
                              <div className="muted" style={{ fontSize: '0.75rem' }}>{item.sku}</div>
                            </td>
                            <td>{item.category || '—'}</td>
                            <td style={{ textAlign: 'right' }}>{item.unitsSold || 0}</td>
                            <td style={{ textAlign: 'right' }}>{formatCurrency(item.revenue || 0)}</td>
                            <td style={{ textAlign: 'right' }}>{item.available_stock}</td>
                            <td><StatusBadge status={item.status} /></td>
                            <td className="table-actions" style={{ textAlign: 'right' }}>
                              <button
                                type="button"
                                className="button ghost"
                                style={{ padding: 0, height: 'auto', fontSize: '0.85rem' }}
                                onClick={() => navigate(`${opsBase}/branch-inventory`)}
                              >
                                Open inventory →
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <Pagination {...pageInventory} />
                </>
              )}
            </ReportCard>
            )}
          </>
        )
      )}

      {invoiceDrawer ? (
        <div className="drawer-overlay" role="presentation" onClick={closeInvoiceDrawer}>
          <aside
            ref={drawerPanelRef}
            tabIndex={-1}
            className="invoice-review-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reports-invoice-drawer-title"
            style={{ width: 'min(860px, 100vw)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="invoice-review-drawer__header">
              <div>
                <h3 id="reports-invoice-drawer-title" style={{ margin: 0 }}>{invoiceDrawer.title || 'Invoices'}</h3>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
                  {formatDisplayDate(drawerRange.from)}
                  {drawerRange.from !== drawerRange.to ? ` – ${formatDisplayDate(drawerRange.to)}` : ''}
                  {invoiceDrawer.salesAgentId ? ' · filtered by sales agent' : ''}
                </p>
              </div>
              <div className="flex gap-2" style={{ alignItems: 'center' }}>
                <button
                  type="button"
                  className="button ghost"
                  disabled={exportingInvoices || drawerLoading}
                  onClick={() => exportDrawerInvoices('excel')}
                >
                  {exportingInvoices ? 'Exporting…' : 'Export'}
                </button>
                <button type="button" className="button ghost" onClick={closeInvoiceDrawer}>Close</button>
              </div>
            </div>

            <div className="invoice-review-drawer__body">
              <div className="flex flex-wrap gap-2" style={{ marginBottom: 12, alignItems: 'center' }}>
                <input
                  type="search"
                  className="input"
                  placeholder="Search invoice #, customer, agent"
                  value={drawerSearchInput}
                  onChange={(e) => setDrawerSearchInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applyDrawerSearch();
                  }}
                  style={{ flex: '1 1 220px', minWidth: 180 }}
                  aria-label="Search invoices"
                />
                <select
                  className="input"
                  value={drawerStatus}
                  onChange={(e) => {
                    setDrawerPage(1);
                    setDrawerStatus(e.target.value);
                  }}
                  aria-label="Filter by status"
                  style={{ flex: '0 0 auto' }}
                >
                  <option value="All">All statuses</option>
                  <option value="Confirmed">Confirmed</option>
                  <option value="Pending Review">Pending Review</option>
                  <option value="Draft">Draft</option>
                  <option value="Cancelled">Cancelled</option>
                </select>
                <button type="button" className="button secondary" onClick={applyDrawerSearch}>Search</button>
              </div>

              <div style={{ marginBottom: 12 }}>
                <KpiStrip items={[
                  { label: 'Total', value: String(drawerSummary?.total ?? drawerPagination.total ?? 0) },
                  { label: 'Confirmed', value: String(drawerSummary?.confirmed ?? 0) },
                  { label: 'Pending Review', value: String(drawerSummary?.pendingReview ?? 0) },
                  { label: 'Total value', value: formatCurrency(drawerSummary?.totalValue ?? 0) },
                ]}
                />
              </div>

              {drawerLoading ? (
                <LoadingState message="Loading invoices…" />
              ) : drawerError ? (
                <EmptyState
                  title="Invoice list unavailable"
                  description={drawerError}
                  actionLabel="Retry"
                  onAction={() => loadDrawerInvoices()}
                />
              ) : !drawerInvoices.length ? (
                <EmptyState title="No invoices found" description="No sales invoices match this filter and date range." />
              ) : (
                <>
                  <div className="corvex-table-wrapper" role="region" aria-label="Invoices table" tabIndex={0}>
                    <table className="corvex-table">
                      <thead>
                        <tr>
                          <th>Invoice #</th>
                          <th>Customer</th>
                          <th>Sales agent</th>
                          <th>Invoice Date</th>
                          <th style={{ textAlign: 'right' }}>Total Amount</th>
                          <th>Status</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {drawerInvoices.map((inv) => {
                          const invoiceKey = inv.invoice_number || inv.sales_invoices_id;
                          return (
                            <tr key={inv.sales_invoices_id}>
                              <td style={{ fontFamily: 'monospace', fontSize: '0.82rem' }}>{inv.invoice_number}</td>
                              <td>{inv.customer_name || '—'}</td>
                              <td>{inv.sales_agent_name || '—'}</td>
                              <td>{formatDisplayDate(inv.invoices_date)}</td>
                              <td style={{ textAlign: 'right', fontWeight: 600 }}>{formatCurrency(Number(inv.total_amount))}</td>
                              <td><StatusBadge status={inv.status} /></td>
                              <td className="table-actions">
                                <RowActionMenu
                                  label={`Actions for ${inv.invoice_number}`}
                                  items={[
                                    { key: 'view', label: 'View invoice', onSelect: () => setViewingInvoiceId(invoiceKey) },
                                  ]}
                                />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <Pagination
                    currentPage={drawerPagination.page || drawerPage}
                    totalPages={drawerPagination.totalPages || 1}
                    totalRecords={drawerPagination.total || 0}
                    pageSize={drawerPagination.limit || 50}
                    startRecord={((drawerPagination.page || drawerPage) - 1) * (drawerPagination.limit || 50) + 1}
                    endRecord={Math.min((drawerPagination.page || drawerPage) * (drawerPagination.limit || 50), drawerPagination.total || 0)}
                    nextPage={() => setDrawerPage((p) => Math.min((drawerPagination.totalPages || 1), p + 1))}
                    prevPage={() => setDrawerPage((p) => Math.max(1, p - 1))}
                    goToPage={(page) => setDrawerPage(page)}
                  />
                </>
              )}
            </div>
          </aside>
        </div>
      ) : null}

      {viewingInvoiceId ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Sales invoice details" onClick={() => setViewingInvoiceId(null)}>
          <div ref={invoiceModalRef} tabIndex={-1} className="modal-content" style={{ maxWidth: 880, width: 'min(880px, 100%)', maxHeight: 'calc(100vh - 48px)', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <InvoiceDetailsPage invoiceId={viewingInvoiceId} onClose={() => setViewingInvoiceId(null)} />
          </div>
        </div>
      ) : null}

      {/* Only the Branch Manager sets goals; the OM / Super Admin view is read-only (the API rejects their edits too). */}
      {canPickBranch ? null : (
        <SetBranchGoalModal
          open={goalsOpen}
          onClose={() => setGoalsOpen(false)}
          showToast={showToast}
          initialPeriod={preset === 'this_month' || preset === 'last_month' || preset === 'month' ? 'month' : 'week'}
          onSaved={() => { void reloadCore(rangeParams); }}
        />
      )}
    </div>
  );
}
