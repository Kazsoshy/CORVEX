import { Pagination } from '../shared/Pagination';
import { usePagination } from '../../hooks/usePagination';
import { useEffect, useMemo, useState, useCallback } from 'react';
import apiClient from '../../api/apiClient';
import { fetchAuditLogs } from '../../api/adminService';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { NavIcon } from '../../navIcons';
import { formatDisplayDate, formatDisplayDateTime, formatPhone } from '../../utils/formatters.js';
import { exportRows } from '../../utils/dataExport.js';
import { NotificationsInbox } from '../shared/NotificationsInbox';
import { AccountProfilePanel } from '../shared/AccountProfilePanel';
import { StatusBadge } from '../StatusBadge';
import { CentralInventoryPanel } from '../inventory/CentralInventoryPanel';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { RowActionMenu } from '../shared/RowActionMenu';
import { formatCategoryCode, formatSupplierCode } from '../../utils/catalogCodes.js';
import { UserFormPage, UserListPage } from './UserManagement';
import { BranchListPage, BranchDetailPage } from './BranchManagement';
import { ProductsAdminPage } from './ProductsAdminPage';
import './SupplierForm.css';

function btn(v) {
  if (v === 'secondary') return 'button secondary';
  if (v === 'ghost') return 'button ghost';
  return 'button';
}
function Toolbar({
  actions,
  onAction,
  children
}) {
  if (!actions?.length && !children) return null;
  return <section className="panel content-panel filter-panel">
      <div className="filter-panel-header">
        <div className="filter-panel-search" style={{
        display: 'flex',
        gap: 10,
        flexWrap: 'wrap',
        alignItems: 'center'
      }}>
          {children}
        </div>
        {actions?.length > 0 && <div className="filter-panel-actions">
            {actions.map(a => <button key={a.label} className={btn(a.variant)} type="button" onClick={() => onAction(a)}>{a.label}</button>)}
          </div>}
      </div>
    </section>;
}
function StatusPill({
  status
}) {
  return <StatusBadge status={status} />;
}

const DEFAULT_ADMIN_BASE = '/operating-manager/admin';

function getAdminBase(page) {
  if (page?.breadcrumbs?.some((c) => c.to?.startsWith('/operating-manager/admin'))) {
    return '/operating-manager/admin';
  }
  if (typeof window !== 'undefined' && window.location.pathname.startsWith('/operating-manager/admin')) {
    return '/operating-manager/admin';
  }
  return '/admin';
}

// ── Inventory Overview (stock matrix; Products live on their own route) ───────
function InventoryPage({ showToast }) {
  return <CentralInventoryPanel title="Inventory Overview" onToast={showToast} />;
}

function auditStatusLabel(log) {
  return String(log?.status || log?.status_details || log?.action || '—').trim() || '—';
}

function auditActivityLabel(log) {
  return String(log?.activity || log?.action || '—').trim() || '—';
}

function uniqueSortedLabels(values) {
  return [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

function buildAuditDetailRows(log) {
  if (!log) return [];
  const status = auditStatusLabel(log);
  const description = String(log.description || log.status_details || '').trim() || '—';
  return [
    { key: 'log_id', label: 'Log ID', value: log.log_id ?? '—' },
    { key: 'date', label: 'Date', value: formatDisplayDate(log.activity_date || log.created_at) },
    { key: 'timestamp', label: 'Timestamp', value: formatDisplayDateTime(log.created_at) },
    { key: 'user', label: 'User', value: log.user_name || (log.user_id ? `User #${log.user_id}` : 'System') },
    { key: 'role', label: 'Role', value: log.role_name || '—' },
    { key: 'module', label: 'Module', value: log.module || '—' },
    { key: 'activity', label: 'Activity', value: auditActivityLabel(log) },
    { key: 'status', label: 'Status', value: <StatusBadge status={status} /> },
    { key: 'reference', label: 'Reference', value: log.affected_record || '—' },
    { key: 'branch', label: 'Affected Branch', value: log.branch_name || log.branch_id || '—' },
    { key: 'description', label: 'Description', value: description },
    { key: 'ip', label: 'IP Address', value: log.ip_address || '—' },
  ];
}

// ── Audit Logs ────────────────────────────────────────────────────────────────
function AuditLogsPage({
  showToast
}) {
  const [auditLogs, setAuditLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [branchFilter, setBranchFilter] = useState('all');
  const [moduleFilter, setModuleFilter] = useState('all');
  const [searchFilter, setSearchFilter] = useState('');
  const [datePreset, setDatePreset] = useState('all');
  const [roleFilter, setRoleFilter] = useState('all');
  const [viewingLog, setViewingLog] = useState(null);

  useEffect(() => {
    async function loadAuditLogs() {
      setLoading(true);
      const result = await fetchAuditLogs();
      if (result.success) {
        setAuditLogs(result.data || []);
      } else {
        setError(result.message || 'Failed to load audit logs');
      }
      setLoading(false);
    }
    loadAuditLogs();
  }, []);

  const branchOptions = useMemo(() => uniqueSortedLabels(auditLogs.map((l) => l.branch_name || 'Head Office')), [auditLogs]);
  const roleOptions = useMemo(() => uniqueSortedLabels(auditLogs.map((l) => l.role_name)), [auditLogs]);
  const moduleOptions = useMemo(() => uniqueSortedLabels(auditLogs.map((l) => l.module)), [auditLogs]);

  const filtered = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return auditLogs.filter((log) => {
      const userName = String(log.user_name || (log.user_id ? `User #${log.user_id}` : 'System'));
      const branchLabel = String(log.branch_name || 'Head Office');
      const activity = auditActivityLabel(log);
      const description = String(log.description || log.status_details || activity || '');
      const q = searchFilter.trim().toLowerCase();

      if (branchFilter !== 'all' && branchLabel !== branchFilter) return false;
      if (roleFilter !== 'all' && String(log.role_name || '') !== roleFilter) return false;
      if (moduleFilter !== 'all' && String(log.module || '') !== moduleFilter) return false;
      if (datePreset !== 'all') {
        const created = new Date(log.created_at);
        if (!Number.isFinite(created.getTime())) return false;
        if (datePreset === 'today' && created < startOfToday) return false;
        if (datePreset === 'week' && (now - created) > 7 * 86400000) return false;
        if (datePreset === 'month' && (now - created) > 30 * 86400000) return false;
      }
      if (q) {
        const haystack = [
          userName, log.role_name, branchLabel, log.module, activity, log.action,
          description, log.ip_address, log.affected_record,
        ].join(' ').toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [auditLogs, branchFilter, moduleFilter, searchFilter, datePreset, roleFilter]);

  const pagination_filtered = usePagination(filtered, {
    resetKey: `${branchFilter}|${moduleFilter}|${searchFilter}|${datePreset}|${roleFilter}`,
  });
  const paginated_filtered = pagination_filtered.paginatedData;

  const clearFilters = () => {
    setBranchFilter('all');
    setModuleFilter('all');
    setSearchFilter('');
    setDatePreset('all');
    setRoleFilter('all');
  };

  const exportPdf = () => {
    const rows = filtered.map((l) => ({
      timestamp: formatDisplayDateTime(l.created_at),
      who: l.user_name || (l.user_id ? `User #${l.user_id}` : 'System'),
      role: l.role_name || '',
      branch: l.branch_name || 'Head Office',
      what_happened: l.description || l.status_details || auditActivityLabel(l),
      category: l.module || 'System',
    }));
    if (exportRows(rows, { format: 'pdf', filename: 'organization-audit-log.pdf', title: 'Organization Audit Log' })) {
      showToast('Logs exported as PDF.', 'success');
    } else {
      showToast('Nothing to export.', 'error');
    }
  };

  if (loading) {
    return <div className="page"><LoadingState message="Loading audit logs..." /></div>;
  }
  if (error) {
    return <div className="page">
        <section className="panel content-panel relative overflow-hidden">
          <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4"><h3>Organization Audit Log</h3></div>
          <div style={{
          padding: '40px',
          textAlign: 'center',
          color: '#dc2626'
        }}>{error}</div>
        </section>
      </div>;
  }
  return <div className="page">
      <section className="panel content-panel relative overflow-hidden" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 700, color: '#0f2238' }}>Organization Audit Log</h3>
            <p className="muted" style={{ margin: '6px 0 0', fontSize: '0.88rem' }}>
              Human actions, administrative changes, and system events across the entire organization. Read-only history.
            </p>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.8rem' }}>
              {branchFilter === 'all' ? 'All Branches' : branchFilter} · {filtered.length} records shown
            </p>
          </div>
          <button
            className="button secondary"
            type="button"
            onClick={exportPdf}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 2.5v7.5m0 0L5 7m3 3 3-3M2.5 11.5v1a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Export File
          </button>
        </div>
      </section>

      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-toolbar suppliers-toolbar audit-logs-toolbar" style={{ marginBottom: 14 }}>
          <div className="list-section-controls audit-logs-filters" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', width: '100%' }}>
            <select className="filter-select" value={branchFilter} onChange={(e) => setBranchFilter(e.target.value)} aria-label="Filter by branch">
              <option value="all">All branches</option>
              {branchOptions.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
            <select className="filter-select" value={moduleFilter} onChange={(e) => setModuleFilter(e.target.value)} aria-label="Filter by category">
              <option value="all">All categories</option>
              {moduleOptions.map((mod) => <option key={mod} value={mod}>{mod}</option>)}
            </select>
            <input
              className="filter-input search"
              type="search"
              placeholder="Search user, activity, module, or branch..."
              value={searchFilter}
              onChange={(e) => setSearchFilter(e.target.value)}
              aria-label="Search audit logs"
              style={{ flex: '1 1 240px', minWidth: 180 }}
            />
            <select className="filter-select" value={datePreset} onChange={(e) => setDatePreset(e.target.value)} aria-label="Filter by date">
              <option value="all">All dates</option>
              <option value="today">Today</option>
              <option value="week">Last 7 days</option>
              <option value="month">Last 30 days</option>
            </select>
            <select className="filter-select" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} aria-label="Filter by role">
              <option value="all">All roles</option>
              {roleOptions.map((role) => <option key={role} value={role}>{role}</option>)}
            </select>
            <button
              type="button"
              className="button ghost"
              onClick={clearFilters}
              style={{ fontWeight: 600, color: '#0f2238' }}
            >
              Clear
            </button>
          </div>
        </div>
        <div className="corvex-table-wrapper">
          <table className="corvex-table">
            <thead>
              <tr>
                <th style={{ width: '14%', whiteSpace: 'nowrap' }}>DATE &amp; TIME</th>
                <th style={{ width: '16%' }}>WHO</th>
                <th style={{ width: '13%' }}>BRANCH</th>
                <th style={{ width: '38%' }}>WHAT HAPPENED</th>
                <th style={{ width: '13%' }}>CATEGORY</th>
                <th style={{ width: '6%', textAlign: 'right' }}>ACTIONS</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? <tr><td colSpan="6" style={{
                  textAlign: 'center',
                  padding: '40px',
                  color: '#5F7385'
                }}>No audit logs found</td></tr> : paginated_filtered.map((l) => {
                  const who = l.user_name || (l.user_id ? `User #${l.user_id}` : 'System');
                  const branchLabel = l.branch_name || 'Head Office';
                  const whatHappened = l.description || l.status_details || auditActivityLabel(l);
                  return (
                    <tr key={l.log_id}>
                      <td style={{ whiteSpace: 'nowrap', fontSize: '0.84rem' }}>{formatDisplayDateTime(l.created_at)}</td>
                      <td>
                        <strong style={{ display: 'block', fontSize: '0.86rem', color: '#0f2238' }}>{who}</strong>
                        {l.role_name ? <span className="user-meta-id">{l.role_name}</span> : null}
                      </td>
                      <td>
                        <span style={{
                          display: 'inline-block',
                          padding: '3px 10px',
                          borderRadius: 6,
                          background: '#f1f5f9',
                          color: '#334155',
                          fontSize: '0.78rem',
                          fontWeight: 500,
                          whiteSpace: 'nowrap',
                        }}>
                          {branchLabel}
                        </span>
                      </td>
                      <td style={{ fontSize: '0.86rem', color: '#1e293b', lineHeight: 1.45 }}>{whatHappened}</td>
                      <td style={{ fontSize: '0.84rem', color: '#334155', whiteSpace: 'nowrap' }}>{l.module || 'System'}</td>
                      <td style={{ textAlign: 'right' }}>
                        <RowActionMenu
                          label={`Actions for log ${l.log_id}`}
                          items={[
                            { key: 'view', label: 'View Details', onSelect: () => setViewingLog(l) },
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
        <Pagination {...pagination_filtered} />
      </section>
      {viewingLog ? <div className="modal-overlay" onClick={() => setViewingLog(null)}>
          <div
            className="modal-content"
            style={{ maxWidth: 560 }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="audit-log-view-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="audit-log-view-title" style={{ marginTop: 0 }}>Audit Log Details</h3>
            <p className="text-ink/70" style={{ margin: '0 0 16px', fontSize: '0.88rem' }}>
              Full record of the selected system activity.
            </p>
            <DetailRowsTable rows={buildAuditDetailRows(viewingLog)} />
            <div className="modal-actions" style={{ marginTop: 16 }}>
              <button className="button secondary" type="button" onClick={() => setViewingLog(null)}>
                Close
              </button>
            </div>
          </div>
        </div> : null}
    </div>;
}

// ── Notifications & Profile ───────────────────────────────────────────────────
function NotificationsPage({
  navigate,
  showToast
}) {
  return <NotificationsInbox navigate={navigate} showToast={showToast} roleKey="admin" />;
}
function ProfilePage({
  showToast
}) {
  return <AccountProfilePanel
    showToast={showToast}
    title="Admin profile"
  />;
}

// ── Product Categories (Admin) ────────────────────────────────────────────────
function ProductCategoriesPage({
  navigate: _navigate,
  showToast
}) {
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const [formName, setFormName] = useState('');
  const [archiveBlocked, setArchiveBlocked] = useState(null);
  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (statusFilter !== 'all') params.set('status', statusFilter);
      const query = params.toString();
      const res = await apiClient.get(`/product-categories${query ? `?${query}` : ''}`);
      if (res.data.success) setCategories(res.data.data || []);
    } catch (err) {
      showToast('Failed to load product categories.', 'error');
    }
    setLoading(false);
  }, [search, statusFilter, showToast]);
  useEffect(() => {
    const t = setTimeout(loadData, 300);
    return () => clearTimeout(t);
  }, [search, statusFilter, loadData]);
  const handleAdd = () => {
    setEditing(null);
    setFormName('');
    setShowForm(true);
  };
  const handleEdit = c => {
    setEditing(c);
    setFormName(c.category_name);
    setShowForm(true);
  };
  const handleArchive = async c => {
    if (!window.confirm(`Archive category "${c.category_name}"?`)) return;
    try {
      const res = await apiClient.delete(`/product-categories/${c.category_id}`);
      showToast(res.data?.message || 'Category archived.', 'success');
      loadData();
    } catch (err) {
      const message = err.response?.data?.message || 'Failed to archive.';
      if (err.response?.status === 409) {
        setArchiveBlocked({ name: c.category_name, message });
        return;
      }
      showToast(message, 'error');
    }
  };
  const handleSubmit = async e => {
    e.preventDefault();
    if (!formName.trim()) return showToast('Category name is required.', 'error');
    try {
      if (editing) {
        await apiClient.put(`/product-categories/${editing.category_id}`, {
          category_name: formName.trim()
        });
        showToast('Category updated.', 'success');
      } else {
        await apiClient.post('/product-categories', {
          category_name: formName.trim()
        });
        showToast('Category created.', 'success');
      }
      setShowForm(false);
      loadData();
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to save.', 'error');
    }
  };
  const pagination_categories = usePagination(categories, {
    resetKey: `${search}|${statusFilter}`,
  });
  const paginated_categories = pagination_categories.paginatedData;
  return <div className="page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header">
          <h3>Product Categories <span className="text-ink/70" style={{
            fontWeight: 400,
            fontSize: '0.88rem'
          }}>({categories.length})</span></h3>
        </div>
        <div className="list-section-toolbar suppliers-toolbar audit-logs-toolbar">
          <div className="list-section-controls audit-logs-filters">
            <input
              className="filter-input search"
              type="search"
              placeholder="Search categories…"
              value={search}
              onChange={e => setSearch(e.target.value)}
              aria-label="Search categories"
            />
            <select
              className="filter-select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by status"
            >
              <option value="all">All Statuses</option>
              <option value="Active">Active</option>
              <option value="Inactive">Archived</option>
            </select>
          </div>
          <div className="list-section-actions suppliers-toolbar-actions">
            <button className="button" type="button" onClick={handleAdd}>+ Add Category</button>
          </div>
        </div>
        {loading ? <LoadingState message="Loading categories..." /> : categories.length === 0 ? <EmptyState title="No categories found" /> : <><div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead><tr><th>Code</th><th>Category Name</th><th># Products</th><th>Updated At</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                {paginated_categories.map(c => <tr key={c.category_id}>
                    <td>{formatCategoryCode(c.category_id)}</td>
                    <td>
                      {c.category_name}
                      {c.catalog_review_needed ? (
                        <div className="muted" style={{ fontSize: '0.75rem' }}>Review Needed</div>
                      ) : null}
                    </td>
                    <td>{Number(c.product_count) || 0}</td>
                    <td>{formatDisplayDateTime(c.updated_at || c.created_at)}</td>
                    <td><StatusPill status={c.status} /></td>
                    <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                      <RowActionMenu
                        label={`Actions for ${c.category_name}`}
                        items={[
                          { key: 'edit', label: 'Edit', onSelect: () => handleEdit(c) },
                          String(c.status || '').toLowerCase() === 'inactive'
                            ? {
                              key: 'restore',
                              label: 'Restore',
                              onSelect: async () => {
                                try {
                                  await apiClient.put(`/product-categories/${c.category_id}`, { status: 'Active' });
                                  showToast('Category restored.', 'success');
                                  loadData();
                                } catch (err) {
                                  showToast(err.response?.data?.message || 'Failed to restore.', 'error');
                                }
                              },
                            }
                            : (Number(c.product_count || 0) === 0 && c.can_archive !== false
                              ? { key: 'archive', label: 'Archive', danger: true, onSelect: () => handleArchive(c) }
                              : null),
                        ]}
                      />
                    </td>
                  </tr>)}
              </tbody>
            </table>
          </div><Pagination {...pagination_categories} /></>}
      </section>
      {archiveBlocked ? (
        <div className="modal-overlay" onClick={() => setArchiveBlocked(null)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 460 }}>
            <h3>Cannot archive category</h3>
            <p className="text-ink/70">{archiveBlocked.message}</p>
            <div className="modal-actions">
              <button type="button" className="button" onClick={() => setArchiveBlocked(null)}>Understood</button>
            </div>
          </div>
        </div>
      ) : null}
      {showForm && <div className="modal-overlay" onClick={() => setShowForm(false)}>
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{
        maxWidth: 500
      }}>
            <h3>{editing ? 'Edit Category' : 'Add Category'}</h3>
            <form onSubmit={handleSubmit}>
              <div className="form-group">
                <label>Category Name</label>
                <input type="text" value={formName} onChange={e => setFormName(e.target.value)} placeholder="e.g. Living Room" />
              </div>
              <div className="modal-actions">
                <button type="button" className="button secondary" onClick={() => setShowForm(false)}>Cancel</button>
                <button type="submit" className="button">{editing ? 'Save Changes' : 'Create Category'}</button>
              </div>
            </form>
          </div>
        </div>}
    </div>;
}

// ── Suppliers (Admin) ─────────────────────────────────────────────────────────
const PH_REGIONS = [
  'NCR — National Capital Region',
  'CAR — Cordillera Administrative Region',
  'Region I — Ilocos Region',
  'Region II — Cagayan Valley',
  'Region III — Central Luzon',
  'Region IV-A — CALABARZON',
  'MIMAROPA',
  'Region V — Bicol Region',
  'Region VI — Western Visayas',
  'Region VII — Central Visayas',
  'Region VIII — Eastern Visayas',
  'Region IX — Zamboanga Peninsula',
  'Region X — Northern Mindanao',
  'Region XI — Davao Region',
  'Region XII — SOCCSKSARGEN',
  'Region XIII — Caraga',
  'BARMM — Bangsamoro',
];

function stripPhPrefix(raw) {
  const s = String(raw || '').trim();
  if (s.startsWith('+63')) return s.slice(3).trim();
  return s;
}

function parseSupplierAddress(raw) {
  const parts = String(raw || '').split(',').map(p => p.trim()).filter(Boolean);
  if (parts.length === 0) return { street: '', city: '', province: '', region: '', postal_code: '' };
  if (parts.length === 1) return { street: parts[0], city: '', province: '', region: '', postal_code: '' };
  let postal_code = '';
  let region = '';
  const rest = [...parts];
  if (rest.length > 0 && /^\d{4}$/.test(rest[rest.length - 1])) {
    postal_code = rest.pop();
  }
  if (rest.length > 0 && PH_REGIONS.includes(rest[rest.length - 1])) {
    region = rest.pop();
  }
  const province = rest.length >= 2 ? rest.pop() : '';
  const city = rest.length >= 1 ? rest.pop() : '';
  const street = rest.join(', ');
  return { street, city, province, region, postal_code };
}

function formatSupplierAddress({ street, city, province, region, postal_code }) {
  return [street, city, province, region, postal_code]
    .map(v => String(v || '').trim())
    .filter(Boolean)
    .join(', ');
}

function SuppliersAdminPage({
  navigate: _navigate,
  showToast
}) {
  const [suppliers, setSuppliers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showForm, setShowForm] = useState(false);
  const [editingSupplierId, setEditingSupplierId] = useState(null);
  const [confirmArchive, setConfirmArchive] = useState(null);
  const [archiveBlocked, setArchiveBlocked] = useState(null);
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const emptyForm = {
    supplier_name: '',
    contact_person: '',
    contact: '',
    email: '',
    street: '',
    city: '',
    province: '',
    region: '',
    postal_code: '',
    status: 'Active'
  };
  const [form, setForm] = useState(emptyForm);
  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (statusFilter !== 'all') params.set('status', statusFilter);
      const query = params.toString();
      const res = await apiClient.get(`/suppliers${query ? `?${query}` : ''}`);
      if (res.data.success) setSuppliers(res.data.data || []);
    } catch (err) {
      showToast('Failed to load suppliers.', 'error');
    }
    setLoading(false);
  }, [search, statusFilter, showToast]);
  useEffect(() => {
    const t = setTimeout(loadData, 300);
    return () => clearTimeout(t);
  }, [search, statusFilter, loadData]);
  const openForm = (supplier = null) => {
    if (supplier) {
      const parsedAddr = parseSupplierAddress(supplier.address);
      setEditingSupplierId(supplier.suppliers_id ?? supplier.supplier_id);
      setForm({
        supplier_name: supplier.supplier_name || '',
        contact_person: supplier.contact_person || '',
        contact: stripPhPrefix(supplier.contact || supplier.contact_number || ''),
        email: supplier.email || '',
        street: parsedAddr.street,
        city: parsedAddr.city,
        province: parsedAddr.province,
        region: parsedAddr.region,
        postal_code: parsedAddr.postal_code,
        status: supplier.status || 'Active',
      });
    } else {
      setEditingSupplierId(null);
      setForm(emptyForm);
    }
    setErrors({});
    setShowForm(true);
  };
  const closeForm = () => {
    if (submitting) return;
    setShowForm(false);
    setForm(emptyForm);
    setErrors({});
  };
  const updateFormField = (field, value) => {
    setForm(current => ({
      ...current,
      [field]: value
    }));
    setErrors(current => {
      if (!current[field] && !current.submit) return current;
      const next = {
        ...current
      };
      delete next[field];
      delete next.submit;
      return next;
    });
  };
  const handleSubmit = async e => {
    e.preventDefault();
    const nextErrors = {};
    if (!form.supplier_name.trim()) nextErrors.supplier_name = 'Supplier name is required.';
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      nextErrors.email = 'Enter a valid email address.';
    }
    if (!editingSupplierId) {
      if (!form.city.trim()) nextErrors.city = 'City / Municipality is required.';
      if (!form.province.trim()) nextErrors.province = 'Province is required.';
    }
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }
    try {
      setSubmitting(true);
      const rawContact = form.contact.trim();
      const normalizedContact = rawContact
        ? (rawContact.startsWith('+') ? rawContact : `+63 ${rawContact}`)
        : '';
      const payload = {
        supplier_name: form.supplier_name.trim(),
        contact: normalizedContact,
        email: form.email.trim(),
        address: formatSupplierAddress(form),
        status: form.status
      };
      if (editingSupplierId) {
        await apiClient.put(`/suppliers/${editingSupplierId}`, payload);
        showToast('Supplier updated.', 'success');
      } else {
        await apiClient.post('/suppliers', payload);
        showToast('Supplier created.', 'success');
      }
      setShowForm(false);
      setEditingSupplierId(null);
      setForm(emptyForm);
      setErrors({});
      loadData();
    } catch (err) {
      const message = err.response?.data?.message || 'Failed to create supplier.';
      setErrors({
        submit: message
      });
      showToast(message, 'error');
    } finally {
      setSubmitting(false);
    }
  };
  const pagination_suppliers = usePagination(suppliers, {
    resetKey: `${search}|${statusFilter}`,
  });
  const paginated_suppliers = pagination_suppliers.paginatedData;
  return <div className="page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header">
          <h3>Suppliers <span className="text-ink/70" style={{
            fontWeight: 400,
            fontSize: '0.88rem'
          }}>({suppliers.length})</span></h3>
        </div>
        <div className="list-section-toolbar suppliers-toolbar audit-logs-toolbar">
          <div className="list-section-controls audit-logs-filters">
            <input
              className="filter-input search"
              type="search"
              placeholder="Search suppliers…"
              value={search}
              onChange={e => setSearch(e.target.value)}
              aria-label="Search suppliers"
            />
            <select
              className="filter-select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by status"
            >
              <option value="all">All Statuses</option>
              <option value="Active">Active</option>
              <option value="Inactive">Archived</option>
            </select>
          </div>
          <div className="list-section-actions suppliers-toolbar-actions">
            <button className="button" type="button" onClick={openForm}>+ Add Supplier</button>
          </div>
        </div>
        {loading ? <LoadingState message="Loading suppliers..." /> : suppliers.length === 0 ? <EmptyState title="No suppliers found" /> : <><div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead><tr><th>Code</th><th>Supplier Name</th><th>Products</th><th>Contact Number</th><th>Email</th><th>Address</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                {paginated_suppliers.map(s => <tr key={s.suppliers_id ?? s.supplier_id}>
                    <td>{formatSupplierCode(s.suppliers_id ?? s.supplier_id)}</td>
                    <td>
                      {s.supplier_name}
                      {s.catalog_review_needed ? (
                        <div className="muted" style={{ fontSize: '0.75rem' }}>Review Needed</div>
                      ) : null}
                    </td>
                    <td>{Number(s.product_count) || 0}</td>
                    <td>{formatPhone(s.contact_number || s.contact)}</td>
                    <td>{s.email || '—'}</td>
                    <td>{s.address?.trim() ? s.address : '—'}</td>
                    <td><StatusPill status={s.status || 'Active'} /></td>
                    <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                      <RowActionMenu
                        label={`Actions for ${s.supplier_name}`}
                        items={[
                          { key: 'edit', label: 'Edit', onSelect: () => openForm(s) },
                          String(s.status || 'Active').toLowerCase() === 'inactive'
                            ? {
                              key: 'restore',
                              label: 'Restore',
                              onSelect: async () => {
                                try {
                                  await apiClient.put(`/suppliers/${s.suppliers_id ?? s.supplier_id}`, { status: 'Active' });
                                  showToast('Supplier restored.', 'success');
                                  loadData();
                                } catch (err) {
                                  showToast(err.response?.data?.message || 'Failed to restore supplier.', 'error');
                                }
                              },
                            }
                            : (Number(s.product_count || 0) === 0 && s.can_archive !== false
                              ? { key: 'archive', label: 'Archive', danger: true, onSelect: () => setConfirmArchive(s) }
                              : null),
                        ]}
                      />
                    </td>
                  </tr>)}
              </tbody>
            </table>
          </div><Pagination {...pagination_suppliers} /></>}
      </section>
      {showForm && <div className="modal-overlay" onClick={closeForm}>
          <div className="sf-modal-content" role="dialog" aria-modal="true" aria-labelledby="add-supplier-title" onClick={e => e.stopPropagation()}>
            <div className="sf-header">
              <div>
                <h3 id="add-supplier-title" className="sf-title">{editingSupplierId ? 'Edit Supplier' : 'Add Supplier'}</h3>
                <p className="sf-subtitle">
                  {editingSupplierId
                    ? 'Update company details, contact information, and address.'
                    : 'Register a new company to supply warehouse inventory and materials.'}
                </p>
              </div>
              <button type="button" className="sf-close" onClick={closeForm} aria-label="Close modal" disabled={submitting}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>

            <form className="sf-form" onSubmit={handleSubmit} noValidate>
              <div className="sf-body">
                <fieldset className="sf-section">
                  <legend className="sf-section-legend">Supplier Details</legend>
                  <div className="sf-stack">
                    <div className="sf-field">
                      <label className="sf-label" htmlFor="supplier-name">
                        Supplier Name<span className="sf-req" aria-hidden="true">*</span>
                      </label>
                      <input
                        id="supplier-name"
                        type="text"
                        className={`sf-input${errors.supplier_name ? ' sf-input--error' : ''}`}
                        value={form.supplier_name}
                        onChange={e => updateFormField('supplier_name', e.target.value)}
                        placeholder="e.g. Davao Furnishings Inc."
                        aria-invalid={Boolean(errors.supplier_name)}
                        aria-describedby={errors.supplier_name ? 'supplier-name-error' : undefined}
                        autoFocus
                      />
                      {errors.supplier_name && <p id="supplier-name-error" className="sf-error">{errors.supplier_name}</p>}
                    </div>

                    <div className="sf-grid-2">
                      <div className="sf-field">
                        <label className="sf-label" htmlFor="supplier-code">Supplier Code</label>
                        <input
                          id="supplier-code"
                          type="text"
                          className="sf-input sf-input--readonly"
                          value={editingSupplierId ? formatSupplierCode(editingSupplierId) : ''}
                          placeholder="Auto-assigned upon saving (e.g. SUP-00129)"
                          readOnly
                          disabled
                        />
                      </div>
                      <div className="sf-field">
                        <label className="sf-label" htmlFor="supplier-contact-person">Contact Person / Representative</label>
                        <input
                          id="supplier-contact-person"
                          type="text"
                          className="sf-input"
                          value={form.contact_person}
                          onChange={e => updateFormField('contact_person', e.target.value)}
                          placeholder="e.g. Elena Ramos"
                        />
                      </div>
                    </div>
                  </div>
                </fieldset>

                <fieldset className="sf-section">
                  <legend className="sf-section-legend">Contact Information</legend>
                  <div className="sf-grid-2">
                    <div className="sf-field">
                      <label className="sf-label" htmlFor="supplier-contact">Contact Number</label>
                      <div className="sf-phone-wrap">
                        <span className="sf-phone-prefix" aria-hidden="true">+63</span>
                        <div className="sf-phone-input-wrap">
                          <span className="sf-input-icon" aria-hidden="true">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
                            </svg>
                          </span>
                          <input
                            id="supplier-contact"
                            type="tel"
                            className="sf-phone-input"
                            value={form.contact}
                            onChange={e => updateFormField('contact', e.target.value)}
                            placeholder="09XX XXX XXXX"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="sf-field">
                      <label className="sf-label" htmlFor="supplier-email">Email Address</label>
                      <div className="sf-icon-input-wrap">
                        <span className="sf-input-icon" aria-hidden="true">
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <rect width="20" height="16" x="2" y="4" rx="2" />
                            <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                          </svg>
                        </span>
                        <input
                          id="supplier-email"
                          type="email"
                          className={`sf-input${errors.email ? ' sf-input--error' : ''}`}
                          value={form.email}
                          onChange={e => updateFormField('email', e.target.value)}
                          placeholder="contact@company.com"
                          aria-invalid={Boolean(errors.email)}
                          aria-describedby={errors.email ? 'supplier-email-error' : undefined}
                        />
                      </div>
                      {errors.email && <p id="supplier-email-error" className="sf-error">{errors.email}</p>}
                    </div>
                  </div>
                </fieldset>

                <fieldset className="sf-section">
                  <legend className="sf-section-legend">Address</legend>
                  <div className="sf-stack">
                    <div className="sf-field">
                      <label className="sf-label" htmlFor="supplier-street">Street / Building / Landmark</label>
                      <input
                        id="supplier-street"
                        type="text"
                        className="sf-input"
                        value={form.street}
                        onChange={e => updateFormField('street', e.target.value)}
                        placeholder="Building, street, or landmark"
                      />
                    </div>

                    <div className="sf-grid-2">
                      <div className="sf-field">
                        <label className="sf-label" htmlFor="supplier-city">
                          City / Municipality{!editingSupplierId && <span className="sf-req" aria-hidden="true">*</span>}
                        </label>
                        <input
                          id="supplier-city"
                          type="text"
                          className={`sf-input${errors.city ? ' sf-input--error' : ''}`}
                          value={form.city}
                          onChange={e => updateFormField('city', e.target.value)}
                          placeholder="e.g. Davao City"
                          aria-invalid={Boolean(errors.city)}
                          aria-describedby={errors.city ? 'supplier-city-error' : undefined}
                        />
                        {errors.city && <p id="supplier-city-error" className="sf-error">{errors.city}</p>}
                      </div>

                      <div className="sf-field">
                        <label className="sf-label" htmlFor="supplier-province">
                          Province{!editingSupplierId && <span className="sf-req" aria-hidden="true">*</span>}
                        </label>
                        <input
                          id="supplier-province"
                          type="text"
                          className={`sf-input${errors.province ? ' sf-input--error' : ''}`}
                          value={form.province}
                          onChange={e => updateFormField('province', e.target.value)}
                          placeholder="e.g. Davao del Sur"
                          aria-invalid={Boolean(errors.province)}
                          aria-describedby={errors.province ? 'supplier-province-error' : undefined}
                        />
                        {errors.province && <p id="supplier-province-error" className="sf-error">{errors.province}</p>}
                      </div>
                    </div>

                    <div className="sf-grid-2">
                      <div className="sf-field">
                        <label className="sf-label" htmlFor="supplier-region">Region</label>
                        <select
                          id="supplier-region"
                          className="sf-select"
                          value={form.region}
                          onChange={e => updateFormField('region', e.target.value)}
                        >
                          <option value="">Select region</option>
                          {PH_REGIONS.map(r => (
                            <option key={r} value={r}>{r}</option>
                          ))}
                        </select>
                      </div>

                      <div className="sf-field">
                        <label className="sf-label" htmlFor="supplier-postal">Postal / ZIP Code</label>
                        <input
                          id="supplier-postal"
                          type="text"
                          className="sf-input"
                          value={form.postal_code}
                          onChange={e => updateFormField('postal_code', e.target.value)}
                          placeholder="Optional"
                        />
                      </div>
                    </div>
                  </div>
                </fieldset>

                {errors.submit && <p className="sf-error" role="alert">{errors.submit}</p>}
              </div>

              <div className="sf-footer">
                <button type="button" className="sf-btn-cancel" onClick={closeForm} disabled={submitting}>Cancel</button>
                <button type="submit" className="sf-btn-submit" disabled={submitting}>
                  {submitting ? 'Saving…' : editingSupplierId ? 'Save Changes' : 'Add Supplier'}
                </button>
              </div>
            </form>
          </div>
        </div>}
      {confirmArchive ? (
        <div className="modal-overlay" onClick={() => setConfirmArchive(null)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 460 }}>
            <h3>Archive supplier</h3>
            <p className="text-ink/70">
              Archive <strong>{confirmArchive.supplier_name}</strong>? The record is preserved and can be restored later.
              Archive is blocked while active products or open restocks remain linked.
            </p>
            <div className="modal-actions">
              <button className="button secondary" type="button" onClick={() => setConfirmArchive(null)}>Cancel</button>
              <button
                className="button"
                type="button"
                onClick={async () => {
                  try {
                    await apiClient.delete(`/suppliers/${confirmArchive.suppliers_id ?? confirmArchive.supplier_id}`);
                    showToast('Supplier archived.', 'success');
                    setConfirmArchive(null);
                    loadData();
                  } catch (err) {
                    const message = err.response?.data?.message || 'Failed to archive supplier.';
                    if (err.response?.status === 409) {
                      setConfirmArchive(null);
                      setArchiveBlocked({ name: confirmArchive.supplier_name, message });
                      return;
                    }
                    showToast(message, 'error');
                  }
                }}
              >
                Confirm Archive
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {archiveBlocked ? (
        <div className="modal-overlay" onClick={() => setArchiveBlocked(null)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 460 }}>
            <h3>Cannot archive supplier</h3>
            <p className="text-ink/70">{archiveBlocked.message}</p>
            <div className="modal-actions">
              <button type="button" className="button" onClick={() => setArchiveBlocked(null)}>Understood</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>;
}

// ── Export ────────────────────────────────────────────────────────────────────
export function AdminPageBody({
  page,
  navigate,
  showToast
}) {
  if (!page) return <EmptyState title="Page not found" description="Use the sidebar to navigate." />;
  const adminBase = getAdminBase(page);
  const p = {
    userId: page.params?.userId,
    branchId: page.params?.branchId,
    navigate,
    showToast,
    adminBase
  };
  switch (page.pageType) {
    case 'userList':
      return <UserListPage {...p} />;
    case 'userForm':
      return <UserFormPage {...p} />;
    case 'branchList':
      return <BranchListPage {...p} />;
    case 'branchDetail':
      return <BranchDetailPage {...p} />;
    case 'inventory':
      return <InventoryPage {...p} />;
    case 'products':
      return <ProductsAdminPage {...p} />;
    case 'auditLogs':
      return <AuditLogsPage {...p} />;
    case 'notifications':
      return <NotificationsPage {...p} />;
    case 'profile':
      return <ProfilePage {...p} />;
    case 'productCategories':
      return <ProductCategoriesPage {...p} />;
    case 'suppliers':
      return <SuppliersAdminPage {...p} />;
    default:
      return <EmptyState title="Page not found" />;
  }
}
