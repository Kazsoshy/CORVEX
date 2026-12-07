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
  const [searchFilter, setSearchFilter] = useState('');
  const [userFilter, setUserFilter] = useState('all');
  const [roleFilter, setRoleFilter] = useState('all');
  const [moduleFilter, setModuleFilter] = useState('all');
  const [activityFilter, setActivityFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [dateFilter, setDateFilter] = useState('');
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

  const userOptions = useMemo(() => uniqueSortedLabels(auditLogs.map((l) => l.user_name || (l.user_id ? `User #${l.user_id}` : ''))), [auditLogs]);
  const roleOptions = useMemo(() => uniqueSortedLabels(auditLogs.map((l) => l.role_name)), [auditLogs]);
  const moduleOptions = useMemo(() => uniqueSortedLabels(auditLogs.map((l) => l.module)), [auditLogs]);
  const activityOptions = useMemo(() => uniqueSortedLabels(auditLogs.map((l) => auditActivityLabel(l))), [auditLogs]);
  const statusOptions = useMemo(() => uniqueSortedLabels(auditLogs.map((l) => auditStatusLabel(l))), [auditLogs]);

  const filtered = useMemo(() => auditLogs.filter((log) => {
    const userName = String(log.user_name || (log.user_id ? `User #${log.user_id}` : 'System'));
    const activity = auditActivityLabel(log);
    const status = auditStatusLabel(log);
    const q = searchFilter.trim().toLowerCase();

    if (userFilter !== 'all' && userName !== userFilter) return false;
    if (roleFilter !== 'all' && String(log.role_name || '') !== roleFilter) return false;
    if (moduleFilter !== 'all' && String(log.module || '') !== moduleFilter) return false;
    if (activityFilter !== 'all' && activity !== activityFilter) return false;
    if (statusFilter !== 'all' && status !== statusFilter) return false;
    if (dateFilter) {
      const created = new Date(log.created_at);
      if (!Number.isFinite(created.getTime())) return false;
      const day = [
        created.getFullYear(),
        String(created.getMonth() + 1).padStart(2, '0'),
        String(created.getDate()).padStart(2, '0'),
      ].join('-');
      if (day !== dateFilter) return false;
    }
    if (q) {
      const haystack = [
        userName, log.role_name, log.module, activity, log.action, status,
        log.description, log.status_details, log.ip_address, log.affected_record,
      ].join(' ').toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  }), [auditLogs, searchFilter, userFilter, roleFilter, moduleFilter, activityFilter, statusFilter, dateFilter]);

  const pagination_filtered = usePagination(filtered, {
    resetKey: `${searchFilter}|${userFilter}|${roleFilter}|${moduleFilter}|${activityFilter}|${statusFilter}|${dateFilter}`,
  });
  const paginated_filtered = pagination_filtered.paginatedData;

  const exportPdf = () => {
    const rows = filtered.map((l) => ({
      timestamp: formatDisplayDateTime(l.created_at),
      user: l.user_name || (l.user_id ? `User #${l.user_id}` : 'System'),
      role: l.role_name || '—',
      module: l.module || '—',
      activity: auditActivityLabel(l),
      status: auditStatusLabel(l),
      description: l.description || l.status_details || '—',
      ip_address: l.ip_address || '—',
    }));
    if (exportRows(rows, { format: 'pdf', filename: 'admin-audit-logs.pdf', title: 'Audit Logs' })) {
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
          <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4"><h3>Audit Logs</h3></div>
          <div style={{
          padding: '40px',
          textAlign: 'center',
          color: '#dc2626'
        }}>{error}</div>
        </section>
      </div>;
  }
  return <div className="page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header">
          <h3>Audit Log <span className="text-ink/70" style={{
            fontWeight: 400,
            fontSize: '0.88rem'
          }}>({filtered.length} entries)</span></h3>
        </div>
        <div className="list-section-toolbar suppliers-toolbar audit-logs-toolbar">
          <div className="list-section-controls audit-logs-filters" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <input
              className="filter-input search"
              type="search"
              placeholder="Search user, module, activity, status…"
              value={searchFilter}
              onChange={(e) => setSearchFilter(e.target.value)}
              aria-label="Search audit logs"
            />
            <select className="filter-select" value={userFilter} onChange={(e) => setUserFilter(e.target.value)} aria-label="Filter by user">
              <option value="all">All Users</option>
              {userOptions.map((user) => <option key={user} value={user}>{user}</option>)}
            </select>
            <select className="filter-select" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} aria-label="Filter by role">
              <option value="all">All Roles</option>
              {roleOptions.map((role) => <option key={role} value={role}>{role}</option>)}
            </select>
            <select className="filter-select" value={moduleFilter} onChange={(e) => setModuleFilter(e.target.value)} aria-label="Filter by module">
              <option value="all">All Modules</option>
              {moduleOptions.map((mod) => <option key={mod} value={mod}>{mod}</option>)}
            </select>
            <select className="filter-select" value={activityFilter} onChange={(e) => setActivityFilter(e.target.value)} aria-label="Filter by activity">
              <option value="all">All Activities</option>
              {activityOptions.map((activity) => <option key={activity} value={activity}>{activity}</option>)}
            </select>
            <select className="filter-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status">
              <option value="all">All Statuses</option>
              {statusOptions.map((status) => <option key={status} value={status}>{status}</option>)}
            </select>
            <input className="filter-input" type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} aria-label="Filter by date" />
            <button className="button" type="button" onClick={exportPdf}>Export PDF</button>
          </div>
        </div>
        <><div className="corvex-table-wrapper">
          <table className="corvex-table">
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>User</th>
                <th>Role</th>
                <th>Module</th>
                <th>Activity</th>
                <th>IP Address</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? <tr><td colSpan="7" style={{
                  textAlign: 'center',
                  padding: '40px',
                  color: '#5F7385'
                }}>No audit logs found</td></tr> : paginated_filtered.map((l) => (
                  <tr key={l.log_id}>
                    <td>{formatDisplayDateTime(l.created_at)}</td>
                    <td>{l.user_name || (l.user_id ? `User #${l.user_id}` : 'System')}</td>
                    <td>{l.role_name || '—'}</td>
                    <td>{l.module || '—'}</td>
                    <td>{auditActivityLabel(l)}</td>
                    <td>{l.ip_address || '—'}</td>
                    <td>
                      <button
                        className="icon-action-button"
                        type="button"
                        title="View"
                        aria-label={`View audit log ${l.log_id}`}
                        onClick={() => setViewingLog(l)}
                      >
                        <NavIcon name="view" />
                      </button>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div><Pagination {...pagination_filtered} /></>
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
              <thead><tr><th>Code</th><th>Category Name</th><th>Status</th><th># Products</th><th>Updated At</th><th>Actions</th></tr></thead>
              <tbody>
                {paginated_categories.map(c => <tr key={c.category_id}>
                    <td>{formatCategoryCode(c.category_id)}</td>
                    <td>
                      {c.category_name}
                      {c.catalog_review_needed ? (
                        <div className="muted" style={{ fontSize: '0.75rem' }}>Review Needed</div>
                      ) : null}
                    </td>
                    <td><StatusPill status={c.status} /></td>
                    <td>{Number(c.product_count) || 0}</td>
                    <td>{formatDisplayDateTime(c.updated_at || c.created_at)}</td>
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
                            : { key: 'archive', label: 'Archive', danger: true, onSelect: () => handleArchive(c) },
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
  const [form, setForm] = useState({
    supplier_name: '',
    contact: '',
    email: '',
    address: '',
    status: 'Active'
  });
  const emptyForm = {
    supplier_name: '',
    contact: '',
    email: '',
    address: '',
    status: 'Active'
  };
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
      setEditingSupplierId(supplier.suppliers_id ?? supplier.supplier_id);
      setForm({
        supplier_name: supplier.supplier_name || '',
        contact: supplier.contact || supplier.contact_number || '',
        email: supplier.email || '',
        address: supplier.address || '',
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
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }
    try {
      setSubmitting(true);
      const payload = {
        supplier_name: form.supplier_name.trim(),
        contact: form.contact.trim(),
        email: form.email.trim(),
        address: form.address.trim(),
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
                            : { key: 'archive', label: 'Archive', danger: true, onSelect: () => setConfirmArchive(s) },
                        ]}
                      />
                    </td>
                  </tr>)}
              </tbody>
            </table>
          </div><Pagination {...pagination_suppliers} /></>}
      </section>
      {showForm && <div className="modal-overlay" onClick={closeForm}>
          <div className="modal-content" role="dialog" aria-modal="true" aria-labelledby="add-supplier-title" onClick={e => e.stopPropagation()} style={{
        maxWidth: 500
      }}>
            <h3 id="add-supplier-title">{editingSupplierId ? 'Edit Supplier' : 'Add Supplier'}</h3>
            <form onSubmit={handleSubmit} noValidate>
              <div className="form-group">
                <label htmlFor="supplier-name">Supplier Name <span aria-hidden="true">*</span></label>
                <input id="supplier-name" type="text" value={form.supplier_name} onChange={e => updateFormField('supplier_name', e.target.value)} placeholder="Company Name" aria-invalid={Boolean(errors.supplier_name)} aria-describedby={errors.supplier_name ? 'supplier-name-error' : undefined} autoFocus />
                {errors.supplier_name && <p id="supplier-name-error" className="form-error">{errors.supplier_name}</p>}
              </div>
              <div className="form-group">
                <label htmlFor="supplier-contact">Contact Number</label>
                <input id="supplier-contact" type="text" value={form.contact} onChange={e => updateFormField('contact', e.target.value)} placeholder="+63..." />
              </div>
              <div className="form-group">
                <label htmlFor="supplier-email">Email Address</label>
                <input id="supplier-email" type="email" value={form.email} onChange={e => updateFormField('email', e.target.value)} placeholder="email@company.com" aria-invalid={Boolean(errors.email)} aria-describedby={errors.email ? 'supplier-email-error' : undefined} />
                {errors.email && <p id="supplier-email-error" className="form-error">{errors.email}</p>}
              </div>
              <div className="form-group">
                <label htmlFor="supplier-address">Address</label>
                <textarea id="supplier-address" value={form.address} onChange={e => updateFormField('address', e.target.value)} placeholder="Supplier address" rows={3} />
              </div>
              <div className="form-group">
                <label htmlFor="supplier-status">Status</label>
                <select id="supplier-status" className="filter-select" value={form.status} onChange={e => updateFormField('status', e.target.value)}>
                  <option value="Active">Active</option>
                  <option value="Inactive">Inactive</option>
                </select>
              </div>
              {errors.submit && <p className="form-error" role="alert">{errors.submit}</p>}
              <div className="modal-actions">
                <button type="button" className="button secondary" onClick={closeForm} disabled={submitting}>Cancel</button>
                <button type="submit" className="button" disabled={submitting}>{submitting ? 'Saving…' : editingSupplierId ? 'Save Changes' : 'Add Supplier'}</button>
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
