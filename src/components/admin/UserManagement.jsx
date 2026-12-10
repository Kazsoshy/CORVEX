import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import './UserForm.css';
import apiClient from '../../api/apiClient';
import { Pagination } from '../shared/Pagination';
import { useServerPagination, DEFAULT_PAGE_SIZE } from '../../hooks/usePagination';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { RowActionsMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import { formatDisplayDate, formatDisplayDateTime, formatPhone } from '../../utils/formatters.js';
import { fetchTerritories } from '../../api/territoriesService';
import {
  fetchCollectorTerritories,
  updateCollectorTerritories,
} from '../../api/branchManagerService';

const DEFAULT_USERS_PATH = '/operating-manager/admin/users';
const BM_FIELD_ROLE_SLUGS = ['collector', 'sales_staff', 'inventory_staff'];
const BRANCH_ROLE_SLUGS = new Set(['branch_manager', 'inventory_staff', 'sales_staff', 'collector']);
const NON_ASSIGNABLE_ROLE_SLUGS = new Set(['super_admin', 'operating_manager', 'customer', 'client']);

export const EMAIL_LOCKED_MESSAGE = 'Email cannot be edited.';
export const PASSWORD_LOCKED_MESSAGE = 'Password management is handled through the secure account recovery process.';

function fullName(user) {
  return [user?.first_name, user?.middle_name, user?.last_name].filter(Boolean).join(' ').trim() || 'User';
}

function roleId(role) {
  return role?.id ?? role?.role_id;
}

function roleName(role) {
  const slug = role?.slug;
  // App shell and manuscript UI use Warehouse Staff; older DBs may still say Inventory Staff.
  if (slug === 'inventory_staff') return 'Warehouse Staff';
  return role?.name ?? role?.role_name;
}

function branchId(branch) {
  return branch?.branch_id ?? branch?.id;
}

function branchName(branch) {
  return branch?.branch_name ?? branch?.name;
}

function errorMessage(err, fallback) {
  return err?.response?.data?.message || fallback;
}

function buildUserDetailRows(user) {
  if (!user) return [];
  const rows = [
    { key: 'emp', label: 'Employee ID', value: user.employee_id || '—' },
    { key: 'name', label: 'Full Name', value: fullName(user) },
    { key: 'email', label: 'Email', value: user.email || '—' },
    { key: 'phone', label: 'Contact Number', value: formatPhone(user.contact_number || user.phone) },
    { key: 'role', label: 'Role', value: roleName(user.role) || '—' },
    { key: 'branch', label: 'Branch', value: user.branch?.name || '—' },
    { key: 'status', label: 'Status', value: <StatusBadge status={user.status} /> },
  ];
  if (user.status !== 'Active' && user.status_reason) {
    rows.push({ key: 'reason', label: 'Disable Reason', value: user.status_reason });
  }
  if (user.status_changed_at) {
    rows.push({
      key: 'status-changed',
      label: 'Status Changed',
      value: `${formatDisplayDateTime(user.status_changed_at)}${user.status_changed_by_name ? ` by ${user.status_changed_by_name}` : ' (system)'}`,
    });
  }
  rows.push(
    { key: 'password', label: 'Password', value: user.must_change_password ? 'Temporary — change required at next sign-in' : 'Set by employee' },
    { key: 'login', label: 'Last Sign-in', value: user.last_login ? formatDisplayDateTime(user.last_login) : 'Never signed in' },
    { key: 'created', label: 'Date Created', value: formatDisplayDate(user.created_at) },
  );
  return rows;
}

/** Portals to <body> so the overlay covers the sidebar instead of sitting in the page's stacking context. */
function ModalOverlay({ onDismiss, children }) {
  return createPortal(
    <div className="modal-overlay" onClick={onDismiss}>{children}</div>,
    document.body
  );
}

// ── Open responsibilities panel (shared by Disable and role/branch changes) ───

function DependencyPanel({
  user,
  dependencies,
  candidates,
  reassignTo,
  onReassignTo,
  acknowledged,
  onAcknowledge,
  actionLabel = 'disabling this account',
}) {
  if (!dependencies) return null;
  const items = dependencies.items || [];
  const blocking = items.filter((i) => i.kind === 'blocking');
  const reassign = items.filter((i) => i.kind === 'reassign');
  const handover = items.filter((i) => i.kind === 'handover');
  const branchLabel = user?.branch?.name || 'this branch';

  if (!items.length) {
    return (
      <div className="user-dependency-box ok">
        <strong>No open work.</strong> Nothing needs to be handed over before {actionLabel}. Completed transactions and history stay linked to this employee.
      </div>
    );
  }

  return (
    <div className="user-dependency-stack">
      {blocking.length ? (
        <div className="user-dependency-box blocking">
          <strong>Must be resolved first</strong>
          <ul>
            {blocking.map((item) => (
              <li key={item.key}>
                <span>{item.label}: <strong>{item.count}</strong></span>
                <small>{item.resolution}</small>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {reassign.length ? (
        <div className="user-dependency-box reassign">
          <strong>Will be reassigned</strong>
          <ul>
            {reassign.map((item) => (
              <li key={item.key}>
                <span>{item.label}: <strong>{item.count}</strong></span>
              </li>
            ))}
          </ul>
          {candidates?.length ? (
            <div className="form-group" style={{ marginTop: 8, marginBottom: 0 }}>
              <label htmlFor="reassign-target">Reassign open work to <span className="required">*</span></label>
              <select
                id="reassign-target"
                className="filter-select"
                value={reassignTo}
                onChange={(e) => onReassignTo(e.target.value)}
              >
                <option value="">Select a {roleName(user?.role) || 'replacement'} in {branchLabel}</option>
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}{c.employeeId ? ` (${c.employeeId})` : ''}</option>
                ))}
              </select>
            </div>
          ) : (
            <p className="form-error" style={{ marginBottom: 0 }}>
              No other active {roleName(user?.role) || 'employee'} works in {branchLabel}. Create or enable one first, then come back.
            </p>
          )}
        </div>
      ) : null}

      {handover.length ? (
        <div className="user-dependency-box handover">
          <strong>Stays with the branch</strong>
          <ul>
            {handover.map((item) => (
              <li key={item.key}>
                <span>{item.label}: <strong>{item.count}</strong></span>
                <small>{item.resolution}</small>
              </li>
            ))}
          </ul>
          <label className="user-dependency-ack">
            <input type="checkbox" checked={acknowledged} onChange={(e) => onAcknowledge(e.target.checked)} />
            <span>I understand these items will wait in the {branchLabel} queue until a new Branch Manager is assigned.</span>
          </label>
        </div>
      ) : null}
    </div>
  );
}

function dependencyReady(dependencies, candidates, reassignTo, acknowledged) {
  const items = dependencies?.items || [];
  if (items.some((i) => i.kind === 'blocking')) return false;
  if (items.some((i) => i.kind === 'reassign') && (!candidates?.length || !reassignTo)) return false;
  if (items.some((i) => i.kind === 'handover') && !acknowledged) return false;
  return true;
}

function UserIdentityHeader({ user }) {
  return (
    <div className="user-identity-header">
      <div>
        <strong>{fullName(user)}</strong>
        <span>{user.employee_id || '—'}</span>
      </div>
      <div>
        <span>{roleName(user.role) || '—'}</span>
        <span>{user.branch?.name || 'No branch'}</span>
      </div>
    </div>
  );
}

// ── Disable / Enable / Temporary password modals ─────────────────────────────

function DisableUserModal({ user, onClose, onDone, showToast }) {
  const [loading, setLoading] = useState(true);
  const [dependencies, setDependencies] = useState(null);
  const [candidates, setCandidates] = useState([]);
  const [reason, setReason] = useState('');
  const [reassignTo, setReassignTo] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const loadDependencies = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiClient.get(`/users/${user.user_id}/dependencies`);
      setDependencies(res.data?.data?.dependencies || null);
      setCandidates(res.data?.data?.candidates || []);
    } catch (err) {
      setError(errorMessage(err, 'Could not check this employee\'s open work.'));
    } finally {
      setLoading(false);
    }
  }, [user.user_id]);

  useEffect(() => { loadDependencies(); }, [loadDependencies]);

  const ready = !loading && dependencies && reason.trim().length >= 5
    && dependencyReady(dependencies, candidates, reassignTo, acknowledged);

  const submit = async () => {
    if (!ready || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      await apiClient.post(`/users/${user.user_id}/disable`, {
        reason: reason.trim(),
        reassign_to_user_id: reassignTo ? Number(reassignTo) : undefined,
        acknowledge_handover: acknowledged,
      });
      showToast(`${fullName(user)} disabled. Sign-in is blocked and active sessions were ended.`, 'success');
      onDone();
    } catch (err) {
      const data = err?.response?.data;
      if (data?.dependencies) setDependencies(data.dependencies);
      setError(errorMessage(err, 'Failed to disable this account.'));
    } finally {
      setSubmitting(false);
    }
  };

  const initials = fullName(user).split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?';
  const isActive = user.status === 'Active';

  return (
    <ModalOverlay onDismiss={() => !submitting && onClose()}>
      <div className="modal-content um-action-modal" style={{ maxWidth: 620 }} role="dialog" aria-modal="true" aria-labelledby="disable-user-title" onClick={(e) => e.stopPropagation()}>
        <div className="um-modal-header">
          <div className="um-modal-title-row">
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ color: '#b91c1c' }}>
              <path d="M10 2.2 3.5 5v4.6c0 4.1 2.8 7.6 6.5 8.6 3.7-1 6.5-4.5 6.5-8.6V5L10 2.2Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
              <path d="M10 6.8v3.6M10 13.1h.01" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <h3 id="disable-user-title" className="um-modal-title">Disable Account</h3>
          </div>
          <button type="button" className="um-modal-close" aria-label="Close" disabled={submitting} onClick={onClose}>×</button>
        </div>

        <div className="um-id-card">
          <div className="um-id-left">
            <span className="um-id-avatar" aria-hidden="true">
              {initials}
              <span className={`um-id-dot${isActive ? '' : ' is-inactive'}`} />
            </span>
            <div>
              <p className="um-id-name">{fullName(user)}</p>
              {user.employee_id ? <span className="um-id-emp">{user.employee_id}</span> : null}
            </div>
          </div>
          <div className="um-id-right">
            {roleName(user.role) ? <span className="um-id-pill">{roleName(user.role)}</span> : null}
            <span className="um-id-branch">{user.branch?.name || 'Head Office'}</span>
          </div>
        </div>

        <div className="um-callout um-callout--danger">
          <svg className="um-callout-icon" width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path d="M10 3 2.5 16.5h15L10 3Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
            <path d="M10 8v3.8M10 14.3h.01" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <div>
            <p className="um-callout-title">Disabling blocks sign-in immediately and ends every active session.</p>
            <p style={{ margin: '3px 0 0' }}>
              The email address, sales, collections, approvals, and audit history are kept. The account can be enabled again later.
            </p>
          </div>
        </div>

        {loading ? <LoadingState message="Checking open work..." /> : (
          <DependencyPanel
            user={user}
            dependencies={dependencies}
            candidates={candidates}
            reassignTo={reassignTo}
            onReassignTo={setReassignTo}
            acknowledged={acknowledged}
            onAcknowledge={setAcknowledged}
          />
        )}

        <div className="uf-field" style={{ marginTop: 14 }}>
          <label htmlFor="disable-reason">Reason <span className="required">*</span></label>
          <textarea
            id="disable-reason"
            rows={3}
            maxLength={250}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Resigned effective Nov 30; transferred to another company"
            style={{ width: '100%', padding: '10px 12px', border: '1px solid #d0d5dd', borderRadius: 8, font: 'inherit', fontSize: '0.9rem' }}
          />
          <div className="um-reason-meta">
            <span>Recorded in the audit log and shown in the account details.</span>
            <span>{reason.length} / 250</span>
          </div>
        </div>

        {error ? <p className="form-error">{error}</p> : null}
        <div className="modal-actions" style={{ marginTop: 18 }}>
          <button className="uf-btn-cancel" type="button" disabled={submitting} onClick={onClose}>Cancel</button>
          <button className="um-btn-danger" type="button" disabled={!ready || submitting} onClick={submit}>
            {submitting ? 'Disabling…' : 'Disable Account'}
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}

function EnableUserModal({ user, onClose, onDone, showToast }) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    setSubmitting(true);
    setError('');
    try {
      await apiClient.post(`/users/${user.user_id}/enable`, { reason: reason.trim() || undefined });
      showToast(`${fullName(user)} enabled. They can sign in again with their existing role.`, 'success');
      onDone();
    } catch (err) {
      setError(errorMessage(err, 'Failed to enable this account.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalOverlay onDismiss={() => !submitting && onClose()}>
      <div className="modal-content" style={{ maxWidth: 520 }} role="dialog" aria-modal="true" aria-labelledby="enable-user-title" onClick={(e) => e.stopPropagation()}>
        <h3 id="enable-user-title" style={{ marginTop: 0 }}>Enable Account</h3>
        <UserIdentityHeader user={user} />
        {user.status_reason ? (
          <p className="text-ink/70" style={{ fontSize: '0.88rem' }}>Disabled because: {user.status_reason}</p>
        ) : null}
        <p className="text-ink/70" style={{ fontSize: '0.88rem' }}>
          The employee signs in with their existing password, role, and branch. Previously reassigned work is not moved back automatically.
        </p>
        <div className="form-group">
          <label htmlFor="enable-reason">Reason (optional)</label>
          <input id="enable-reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Returned from leave" />
        </div>
        {error ? <p className="form-error">{error}</p> : null}
        <div className="modal-actions">
          <button className="button secondary" type="button" disabled={submitting} onClick={onClose}>Cancel</button>
          <button className="button" type="button" disabled={submitting} onClick={submit}>
            {submitting ? 'Enabling…' : 'Enable Account'}
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}

function CredentialNotice({ user, credential, title, onClose }) {
  const [copied, setCopied] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const password = credential?.temporaryPassword || '';

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(password);
      setCopied(true);
    } catch {
      setRevealed(true);
    }
  };

  return (
    <ModalOverlay>
      <div className="modal-content" style={{ maxWidth: 520 }} role="dialog" aria-modal="true" aria-labelledby="credential-title">
        <h3 id="credential-title" style={{ marginTop: 0 }}>{title}</h3>
        <UserIdentityHeader user={user} />
        {password ? (
          <>
            <p style={{ fontSize: '0.9rem' }}>
              Give this temporary password to <strong>{fullName(user)}</strong> in person or through a secure channel. It is shown <strong>only once</strong> and is not stored in readable form.
            </p>
            <div className="credential-box">
              <code aria-label="Temporary password">{revealed ? password : '•'.repeat(password.length)}</code>
              <button type="button" className="button ghost" onClick={() => setRevealed((v) => !v)}>{revealed ? 'Hide' : 'Show'}</button>
              <button type="button" className="button secondary" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
            </div>
            <p className="text-ink/70" style={{ fontSize: '0.85rem' }}>
              Sign-in email: <strong>{user.email}</strong>. The employee must set a new password the first time they sign in.
            </p>
          </>
        ) : (
          <p style={{ fontSize: '0.9rem' }}>
            The account was created with the password you set. The employee must change it the first time they sign in.
          </p>
        )}
        <div className="modal-actions">
          <button className="button" type="button" onClick={onClose}>I have handed this over securely</button>
        </div>
      </div>
    </ModalOverlay>
  );
}

function TemporaryPasswordModal({ user, onClose, showToast }) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [credential, setCredential] = useState(null);

  if (credential) {
    return <CredentialNotice user={user} credential={credential} title="Temporary Password Issued" onClose={onClose} />;
  }

  const submit = async () => {
    setSubmitting(true);
    setError('');
    try {
      const res = await apiClient.post(`/users/${user.user_id}/temporary-password`, { reason: reason.trim() });
      showToast('Temporary password issued. The employee\'s active sessions were ended.', 'success');
      setCredential(res.data?.initialCredential || null);
    } catch (err) {
      setError(errorMessage(err, 'Failed to issue a temporary password.'));
    } finally {
      setSubmitting(false);
    }
  };

  const initials = fullName(user).split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?';
  const isActive = user.status === 'Active';

  return (
    <ModalOverlay onDismiss={() => !submitting && onClose()}>
      <div className="modal-content um-action-modal" style={{ maxWidth: 560 }} role="dialog" aria-modal="true" aria-labelledby="temp-pw-title" onClick={(e) => e.stopPropagation()}>
        <div className="um-modal-header">
          <div className="um-modal-title-row">
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ color: '#0f2238' }}>
              <circle cx="12.5" cy="7.5" r="3.5" stroke="currentColor" strokeWidth="1.6" />
              <path d="M9.8 10.2 3.5 16.5M6 14l2 2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <h3 id="temp-pw-title" className="um-modal-title">Issue Temporary Password</h3>
          </div>
          <button type="button" className="um-modal-close" aria-label="Close" disabled={submitting} onClick={onClose}>×</button>
        </div>

        <div className="um-id-card">
          <div className="um-id-left">
            <span className="um-id-avatar" aria-hidden="true">
              {initials}
              <span className={`um-id-dot${isActive ? '' : ' is-inactive'}`} />
            </span>
            <div>
              <p className="um-id-name">{fullName(user)}</p>
              {user.employee_id ? <span className="um-id-emp">{user.employee_id}</span> : null}
            </div>
          </div>
          <div className="um-id-right">
            {roleName(user.role) ? <span className="um-id-pill">{roleName(user.role)}</span> : null}
            <span className="um-id-branch">{user.branch?.name || 'Head Office'}</span>
            <span className="um-id-pill">Status: {isActive ? 'Active' : 'Inactive'}</span>
          </div>
        </div>

        <div className="um-callout um-callout--info">
          <svg className="um-callout-icon" width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <circle cx="10" cy="10" r="7.5" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10 9v4.2M10 6.5h.01" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <div>
            <p className="um-callout-title">Use this only when the employee cannot sign in (forgotten password or lost initial credentials).</p>
            <ul className="um-callout-list">
              <li>Current password stops working immediately</li>
              <li>All active sessions will be terminated</li>
              <li>Employee must set a new password at next sign-in</li>
              <li>This action is audited and logged</li>
            </ul>
          </div>
        </div>

        <div className="uf-field">
          <label htmlFor="temp-pw-reason">Reason <span className="required">*</span></label>
          <input
            id="temp-pw-reason"
            maxLength={250}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Employee forgot password; identity verified in person"
          />
          <div className="um-reason-meta">
            <span>Recorded in the audit log and visible in account details.</span>
            <span>{reason.length} / 250</span>
          </div>
        </div>

        {error ? <p className="form-error">{error}</p> : null}
        <div className="modal-actions" style={{ marginTop: 18 }}>
          <button className="uf-btn-cancel" type="button" disabled={submitting} onClick={onClose}>Cancel</button>
          <button
            className="uf-btn-submit"
            type="button"
            disabled={submitting || reason.trim().length < 5}
            onClick={submit}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}
          >
            <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <circle cx="12.5" cy="7.5" r="3.5" stroke="currentColor" strokeWidth="1.7" />
              <path d="M9.8 10.2 3.5 16.5M6 14l2 2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
            {submitting ? 'Issuing…' : 'Issue Temporary Password'}
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}

// ── User list ────────────────────────────────────────────────────────────────

const SORTABLE = [
  { key: 'employee_id', label: 'Employee ID', className: 'cell-emp' },
  { key: 'name', label: 'Name', className: 'cell-name' },
  { key: 'role', label: 'Role', className: 'cell-role' },
  { key: 'branch', label: 'Branch', className: 'cell-branch' },
];

export function UserListPage({
  navigate,
  showToast,
  basePath = DEFAULT_USERS_PATH,
  lockedBranchId = null,
  allowedRoleSlugs = null,
}) {
  const branchLocked = lockedBranchId != null && lockedBranchId !== '';
  const roleAllow = Array.isArray(allowedRoleSlugs) && allowedRoleSlugs.length
    ? new Set(allowedRoleSlugs)
    : null;
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('All');
  const [branchFilter, setBranchFilter] = useState(branchLocked ? String(lockedBranchId) : 'All');
  const [statusFilter, setStatusFilter] = useState('All');
  const [sort, setSort] = useState({ key: 'created_at', order: 'desc' });
  const [users, setUsers] = useState([]);
  const [roles, setRoles] = useState([]);
  const [branches, setBranches] = useState([]);
  const [totalRecords, setTotalRecords] = useState(0);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [showAddUserModal, setShowAddUserModal] = useState(false);
  const [editingUserId, setEditingUserId] = useState(null);
  const [viewingUser, setViewingUser] = useState(null);
  const [viewLoading, setViewLoading] = useState(false);
  const [disableTarget, setDisableTarget] = useState(null);
  const [enableTarget, setEnableTarget] = useState(null);
  const [tempPasswordTarget, setTempPasswordTarget] = useState(null);
  const [credentialNotice, setCredentialNotice] = useState(null);

  useEffect(() => {
    if (branchLocked) setBranchFilter(String(lockedBranchId));
  }, [branchLocked, lockedBranchId]);

  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const filterResetKey = `${search}|${roleFilter}|${branchFilter}|${statusFilter}|${sort.key}|${sort.order}`;
  const pagination = useServerPagination({ totalRecords, pageSize: DEFAULT_PAGE_SIZE, resetKey: filterResetKey });
  const { currentPage } = pagination;

  useEffect(() => {
    let active = true;
    Promise.allSettled([apiClient.get('/roles'), apiClient.get('/branches')]).then(([rolesRes, branchesRes]) => {
      if (!active) return;
      if (rolesRes.status === 'fulfilled' && rolesRes.value.data?.success) {
        const list = (rolesRes.value.data.data?.roles || []).filter((r) => !NON_ASSIGNABLE_ROLE_SLUGS.has(r.slug));
        setRoles(roleAllow ? list.filter((r) => roleAllow.has(r.slug)) : list);
      }
      if (branchesRes.status === 'fulfilled' && branchesRes.value.data?.success) {
        setBranches(branchesRes.value.data.data || []);
      }
    });
    return () => { active = false; };
  // roleAllow identity is stable enough via allowedRoleSlugs prop for BM/OM shells
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowedRoleSlugs]);

  useEffect(() => {
    let active = true;
    const params = { page: currentPage, limit: DEFAULT_PAGE_SIZE, sort: sort.key, order: sort.order };
    if (search) params.search = search;
    if (roleFilter !== 'All') params.role = roleFilter;
    if (branchLocked) params.branch_id = lockedBranchId;
    else if (branchFilter !== 'All') params.branch_id = branchFilter;
    if (statusFilter !== 'All') params.status = statusFilter;
    setLoading(true);
    apiClient.get('/users', { params })
      .then((res) => {
        if (!active) return;
        // Defense in depth: never render org-admin / portal accounts on OM User Management
        // even if an older API build still returns them.
        const raw = res.data?.data || [];
        const rows = raw.filter((u) => !NON_ASSIGNABLE_ROLE_SLUGS.has(u?.role?.slug));
        const apiTotal = Number(res.data?.pagination?.total) || 0;
        setUsers(rows);
        setTotalRecords(Math.max(0, apiTotal - (raw.length - rows.length)));
      })
      .catch((err) => {
        if (!active) return;
        setUsers([]);
        setTotalRecords(0);
        showToast(errorMessage(err, 'Failed to load users.'), 'error');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [currentPage, search, roleFilter, branchFilter, statusFilter, sort, reloadKey, showToast, branchLocked, lockedBranchId]);

  const refresh = () => setReloadKey((k) => k + 1);
  const formScopeProps = {
    basePath,
    lockedBranchId: branchLocked ? lockedBranchId : null,
    allowedRoleSlugs: roleAllow ? [...roleAllow] : null,
  };

  const toggleSort = (key) => {
    setSort((prev) => (prev.key === key
      ? { key, order: prev.order === 'asc' ? 'desc' : 'asc' }
      : { key, order: 'asc' }));
  };

  const sortHeader = (key, label) => {
    const active = sort.key === key;
    return (
      <button
        type="button"
        className={`user-sort-button${active ? ' active' : ''}`}
        onClick={() => toggleSort(key)}
        aria-label={`Sort by ${label}${active ? ` (${sort.order === 'asc' ? 'ascending' : 'descending'})` : ''}`}
      >
        {label}
        <span aria-hidden="true">{active ? (sort.order === 'asc' ? '▲' : '▼') : '↕'}</span>
      </button>
    );
  };

  const openViewUser = async (user) => {
    setViewingUser(user);
    setViewLoading(true);
    try {
      const res = await apiClient.get(`/users/${user.user_id}`);
      if (res.data?.success) setViewingUser(res.data.data);
    } catch (err) {
      showToast(errorMessage(err, 'Failed to load user details.'), 'error');
      setViewingUser(null);
    } finally {
      setViewLoading(false);
    }
  };

  const hasFilters = search || roleFilter !== 'All' || branchFilter !== 'All' || statusFilter !== 'All';

  return (
    <div className="page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header">
          <div>
            <h3 style={{ margin: 0 }}>
              Employees <span className="text-ink/70" style={{ fontWeight: 400, fontSize: '0.88rem' }}>({totalRecords})</span>
            </h3>
          </div>
        </div>

        <div className="list-section-toolbar suppliers-toolbar" style={{ marginBottom: 16 }}>
          <div className="list-section-controls" style={{ flexWrap: 'wrap' }}>
            <input
              className="filter-input search"
              type="search"
              placeholder="Search name, email, or Employee ID…"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              aria-label="Search employees"
            />
            <select className="filter-select" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} aria-label="Role filter">
              <option value="All">All Roles</option>
              {roles.map((r) => <option key={roleId(r)} value={r.slug}>{roleName(r)}</option>)}
            </select>
            {!branchLocked ? (
              <select className="filter-select" value={branchFilter} onChange={(e) => setBranchFilter(e.target.value)} aria-label="Branch filter">
                <option value="All">All Branches</option>
                {branches.map((b) => <option key={branchId(b)} value={branchId(b)}>{branchName(b)}</option>)}
              </select>
            ) : null}
            <select className="filter-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Status filter">
              <option value="All">All Statuses</option>
              <option value="Active">Active</option>
              <option value="Inactive">Disabled</option>
            </select>
          </div>
          <div className="suppliers-toolbar-actions">
            <button
              className="button"
              style={{ height: 38, minHeight: 38 }}
              type="button"
              onClick={() => setShowAddUserModal(true)}
            >
              + Add User
            </button>
          </div>
        </div>

        {loading && !users.length ? <LoadingState message="Loading users..." /> : totalRecords ? (
          <>
            <div className="corvex-table-wrapper" style={{ opacity: loading ? 0.6 : 1 }}>
              <table className="corvex-table corvex-table-users corvex-table-employees">
                <thead>
                  <tr>
                    {SORTABLE.map((col) => <th key={col.key} className={col.className}>{sortHeader(col.key, col.label)}</th>)}
                    <th className="cell-status">Status</th>
                    <th className="cell-created">{sortHeader('created_at', 'Date Created')}</th>
                    <th className="cell-actions" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => {
                    const name = fullName(u);
                    const isActive = u.status === 'Active';
                    return (
                      <tr key={u.user_id} className="clickable-row" onClick={() => openViewUser(u)}>
                        <td className="cell-emp"><code>{u.employee_id || '—'}</code></td>
                        <td className="cell-name">
                          <strong>{name}</strong>
                          <span className="user-meta-id" title={u.email}>{u.email}</span>
                        </td>
                        <td className="cell-role">{roleName(u.role) || '—'}</td>
                        <td className="cell-branch">{u.branch?.name || '—'}</td>
                        <td className="cell-status">
                          <StatusBadge status={isActive ? 'Active' : 'Inactive'} />
                          {isActive && u.must_change_password ? <span className="user-meta-id">Awaiting first sign-in</span> : null}
                        </td>
                        <td className="cell-created">{formatDisplayDate(u.created_at)}</td>
                        <td className="cell-actions" onClick={(e) => e.stopPropagation()}>
                          <RowActionsMenu
                            label={`Actions for ${name}`}
                            items={[
                              { key: 'view', label: 'View Details', onSelect: () => openViewUser(u) },
                              { key: 'edit', label: 'Edit User', onSelect: () => setEditingUserId(u.user_id) },
                              isActive
                                ? { key: 'temp', label: 'Issue Temporary Password', onSelect: () => setTempPasswordTarget(u) }
                                : null,
                              isActive
                                ? { key: 'disable', label: 'Disable Account', danger: true, onSelect: () => setDisableTarget(u) }
                                : { key: 'enable', label: 'Enable Account', onSelect: () => setEnableTarget(u) },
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
            title="No employees found"
            description={hasFilters ? 'Adjust your search or filters.' : 'Add the first employee account.'}
          />
        )}
      </section>

      {viewingUser ? (() => {
        const viewName = fullName(viewingUser);
        const viewInitials = viewName.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?';
        const viewActive = viewingUser.status === 'Active';
        const viewPhone = formatPhone(viewingUser.contact_number || viewingUser.phone);
        const viewRole = roleName(viewingUser.role) || 'Staff';
        const viewBranch = viewingUser.branch?.name || 'Head Office';
        return (
          <ModalOverlay onDismiss={() => !viewLoading && setViewingUser(null)}>
            <div className="modal-content um-action-modal" style={{ maxWidth: 640 }} role="dialog" aria-modal="true" aria-labelledby="user-view-title" onClick={(e) => e.stopPropagation()}>
              <div className="um-modal-header">
                <h3 id="user-view-title" className="um-modal-title">Employee Details</h3>
                <button type="button" className="um-modal-close" aria-label="Close" disabled={viewLoading} onClick={() => setViewingUser(null)}>×</button>
              </div>

              {viewLoading ? <LoadingState message="Loading user details..." /> : (
                <>
                  <div className="um-id-card">
                    <div className="um-id-left">
                      <span className="um-id-avatar" style={{ width: 52, height: 52, fontSize: '1.05rem' }} aria-hidden="true">
                        {viewInitials}
                        <span className={`um-id-dot${viewActive ? '' : ' is-inactive'}`} />
                      </span>
                      <div>
                        <p className="um-id-name" style={{ fontSize: '1.08rem' }}>{viewName}</p>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                          {viewingUser.employee_id ? <span className="um-id-emp" style={{ marginTop: 0 }}>{viewingUser.employee_id}</span> : null}
                          <span className="um-id-pill" style={{ background: '#e0f2fe', color: '#0369a1' }}>{viewRole}</span>
                        </div>
                        <span className="um-id-branch" style={{ marginTop: 5 }}>{viewBranch}</span>
                      </div>
                    </div>
                    <span className={`uf-status-pill${viewActive ? '' : ' is-inactive'}`}>
                      <span className="uf-status-dot" aria-hidden="true" />
                      {viewActive ? 'Active' : 'Inactive'}
                    </span>
                  </div>

                  <div className="um-detail-sections">
                    <fieldset className="uf-section">
                      <legend>Personal &amp; Contact</legend>
                      <div className="um-detail-grid-2">
                        <div>
                          <span className="um-detail-label">Employee ID</span>
                          <span className="um-detail-val">
                            {viewingUser.employee_id || 'Unassigned'}
                            {viewingUser.employee_id ? (
                              <button
                                type="button"
                                className="um-copy-btn"
                                title="Copy Employee ID"
                                aria-label="Copy Employee ID"
                                onClick={() => {
                                  navigator.clipboard?.writeText(viewingUser.employee_id);
                                  showToast('Employee ID copied.', 'success');
                                }}
                              >
                                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                                  <rect x="5" y="5" width="8" height="9" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
                                  <path d="M3 10.5V3.5A1.5 1.5 0 0 1 4.5 2H10" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                                </svg>
                              </button>
                            ) : null}
                          </span>
                        </div>
                        <div>
                          <span className="um-detail-label">Full Name</span>
                          <span className="um-detail-val">{viewName}</span>
                        </div>
                        <div>
                          <span className="um-detail-label">Email</span>
                          <span className="um-detail-val">{viewingUser.email || 'None'}</span>
                        </div>
                        <div>
                          <span className="um-detail-label">Contact Number</span>
                          <span className="um-detail-val">{viewPhone !== '—' ? viewPhone : 'None'}</span>
                        </div>
                      </div>
                    </fieldset>

                    <fieldset className="uf-section">
                      <legend>Organizational Assignment</legend>
                      <div className="um-detail-grid-2">
                        <div>
                          <span className="um-detail-label">Role</span>
                          <span className="um-id-pill">{viewRole}</span>
                        </div>
                        <div>
                          <span className="um-detail-label">Branch</span>
                          <span className="um-detail-val">{viewBranch}</span>
                        </div>
                      </div>
                    </fieldset>

                    <fieldset className="uf-section">
                      <legend>Account &amp; Security</legend>
                      <div className="um-detail-grid-3">
                        <div>
                          <span className="um-detail-label">Password</span>
                          <span className="um-detail-val">
                            {viewingUser.must_change_password ? 'Temporary (change at sign-in)' : 'Set by employee'}
                          </span>
                        </div>
                        <div>
                          <span className="um-detail-label">Last Sign-in</span>
                          <span className={`um-detail-val${viewingUser.last_login ? '' : ' is-muted'}`}>
                            {viewingUser.last_login ? formatDisplayDateTime(viewingUser.last_login) : 'Never signed in'}
                          </span>
                        </div>
                        <div>
                          <span className="um-detail-label">Date Created</span>
                          <span className="um-detail-val">{formatDisplayDate(viewingUser.created_at)}</span>
                        </div>
                      </div>
                      {!viewActive && viewingUser.status_reason ? (
                        <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid #e4e7ec' }}>
                          <span className="um-detail-label">Disable Reason</span>
                          <span className="um-detail-val" style={{ fontWeight: 500 }}>{viewingUser.status_reason}</span>
                        </div>
                      ) : null}
                    </fieldset>
                  </div>
                </>
              )}

              <div className="modal-actions" style={{ marginTop: 18 }}>
                <button className="uf-btn-cancel" type="button" disabled={viewLoading} onClick={() => setViewingUser(null)}>Close</button>
                <button
                  className="uf-btn-submit"
                  type="button"
                  disabled={viewLoading}
                  onClick={() => { const id = viewingUser.user_id; setViewingUser(null); setEditingUserId(id); }}
                >
                  Edit User
                </button>
              </div>
            </div>
          </ModalOverlay>
        );
      })() : null}

      {showAddUserModal ? (
        <ModalOverlay>
          <div className="modal-content modal-content--wide uf-modal-content">
            <UserFormPage
              navigate={navigate}
              showToast={showToast}
              isModal
              {...formScopeProps}
              onCancel={() => setShowAddUserModal(false)}
              onSuccess={({ user, credential }) => {
                setShowAddUserModal(false);
                setCredentialNotice({ user, credential });
                refresh();
              }}
            />
          </div>
        </ModalOverlay>
      ) : null}

      {editingUserId ? (
        <ModalOverlay>
          <div className="modal-content modal-content--wide uf-modal-content">
            <UserFormPage
              userId={editingUserId}
              navigate={navigate}
              showToast={showToast}
              isModal
              {...formScopeProps}
              onCancel={() => setEditingUserId(null)}
              onSuccess={() => { setEditingUserId(null); refresh(); }}
            />
          </div>
        </ModalOverlay>
      ) : null}

      {disableTarget ? (
        <DisableUserModal
          user={disableTarget}
          showToast={showToast}
          onClose={() => setDisableTarget(null)}
          onDone={() => { setDisableTarget(null); refresh(); }}
        />
      ) : null}
      {enableTarget ? (
        <EnableUserModal
          user={enableTarget}
          showToast={showToast}
          onClose={() => setEnableTarget(null)}
          onDone={() => { setEnableTarget(null); refresh(); }}
        />
      ) : null}
      {tempPasswordTarget ? (
        <TemporaryPasswordModal
          user={tempPasswordTarget}
          showToast={showToast}
          onClose={() => { setTempPasswordTarget(null); refresh(); }}
        />
      ) : null}
      {credentialNotice ? (
        <CredentialNotice
          user={credentialNotice.user}
          credential={credentialNotice.credential}
          title="Account Created"
          onClose={() => setCredentialNotice(null)}
        />
      ) : null}
    </div>
  );
}

// ── Add / Edit form ──────────────────────────────────────────────────────────

const EMPTY_FORM = {
  first_name: '',
  middle_name: '',
  last_name: '',
  email: '',
  contact_number: '',
  role_id: '',
  branch_id: '',
  territory_ids: [],
};

export function UserFormPage({
  userId,
  navigate,
  showToast,
  isModal = false,
  onCancel,
  onSuccess,
  basePath = DEFAULT_USERS_PATH,
  lockedBranchId = null,
  allowedRoleSlugs = null,
}) {
  const usersPath = basePath || DEFAULT_USERS_PATH;
  const branchLocked = lockedBranchId != null && lockedBranchId !== '';
  const roleAllow = Array.isArray(allowedRoleSlugs) && allowedRoleSlugs.length
    ? new Set(allowedRoleSlugs)
    : null;
  const isEdit = Boolean(userId);
  const [loading, setLoading] = useState(true);
  const [branches, setBranches] = useState([]);
  const [roles, setRoles] = useState([]);
  const [slots, setSlots] = useState([]);
  const [original, setOriginal] = useState(null);
  const [form, setForm] = useState(() => (
    branchLocked
      ? { ...EMPTY_FORM, branch_id: String(lockedBranchId) }
      : EMPTY_FORM
  ));
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState('');
  const [dependencies, setDependencies] = useState(null);
  const [candidates, setCandidates] = useState([]);
  const [depsLoading, setDepsLoading] = useState(false);
  const [reassignTo, setReassignTo] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [createdNotice, setCreatedNotice] = useState(null);
  const [branchTerritories, setBranchTerritories] = useState([]);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      try {
        const requests = [
          apiClient.get('/branches'),
          apiClient.get('/roles'),
          apiClient.get('/users/branch-manager-slots'),
        ];
        if (isEdit) requests.push(apiClient.get(`/users/${userId}`));
        // allSettled so a slots/branches hiccup does not blank the Role dropdown
        const [branchesRes, rolesRes, slotsRes, userRes] = await Promise.allSettled(requests);
        if (!active) return;

        if (branchesRes.status === 'fulfilled' && branchesRes.value.data?.success) {
          setBranches(branchesRes.value.data.data || []);
        }
        if (rolesRes.status === 'fulfilled' && rolesRes.value.data?.success) {
          const list = rolesRes.value.data.data?.roles || rolesRes.value.data.roles || [];
          const filtered = list.filter((r) => r?.slug && !NON_ASSIGNABLE_ROLE_SLUGS.has(r.slug));
          setRoles(roleAllow ? filtered.filter((r) => roleAllow.has(r.slug)) : filtered);
        } else {
          setRoles([]);
          showToast(errorMessage(rolesRes.reason, 'Failed to load roles for assignment.'), 'error');
        }
        if (slotsRes.status === 'fulfilled' && slotsRes.value.data?.success) {
          setSlots(slotsRes.value.data.data || []);
        }
        if (isEdit) {
          if (userRes?.status === 'fulfilled' && userRes.value.data?.success) {
            const u = userRes.value.data.data;
            setOriginal(u);
            let territoryIds = [];
            if (u.role?.slug === 'collector' || String(u.role_slug || '') === 'collector') {
              const terrRes = await fetchCollectorTerritories(userId);
              if (terrRes.success) {
                territoryIds = (terrRes.data || []).map((t) => Number(t.territory_id)).filter(Boolean);
              }
            }
            setForm({
              first_name: u.first_name || '',
              middle_name: u.middle_name || '',
              last_name: u.last_name || '',
              email: u.email || '',
              contact_number: u.contact_number || u.phone || '',
              role_id: u.role_id != null ? String(u.role_id) : (u.role?.id != null ? String(u.role.id) : ''),
              branch_id: branchLocked
                ? String(lockedBranchId)
                : (u.branch_id != null ? String(u.branch_id) : ''),
              territory_ids: territoryIds,
            });
          } else {
            showToast(errorMessage(userRes?.reason, 'Failed to load this employee.'), 'error');
          }
        } else if (branchLocked) {
          setForm((prev) => ({ ...prev, branch_id: String(lockedBranchId) }));
        }
      } catch (err) {
        showToast(errorMessage(err, 'Failed to load the user form.'), 'error');
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => { active = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEdit, userId, showToast, branchLocked, lockedBranchId]);

  const assignableRoles = useMemo(() => {
    const byId = new Map(roles.map((r) => [String(roleId(r)), r]));
    // Keep the employee's current role visible on edit even if the catalog briefly omitted it
    if (original?.role && original.role_id != null && !byId.has(String(original.role_id))) {
      if (!roleAllow || roleAllow.has(original.role.slug)) {
        byId.set(String(original.role_id), {
          id: original.role_id,
          name: original.role.name,
          slug: original.role.slug,
        });
      }
    }
    return [...byId.values()].filter((r) => !roleAllow || roleAllow.has(r.slug));
  }, [roles, original, roleAllow]);

  const selectedRole = useMemo(
    () => assignableRoles.find((r) => String(roleId(r)) === String(form.role_id)) || null,
    [assignableRoles, form.role_id]
  );
  const roleSlug = selectedRole?.slug || original?.role?.slug || '';
  const needsBranch = BRANCH_ROLE_SLUGS.has(roleSlug);
  const isCollectorRole = roleSlug === 'collector';

  useEffect(() => {
    let cancelled = false;
    async function loadTerritoriesForBranch() {
      if (!isCollectorRole || !form.branch_id) {
        setBranchTerritories([]);
        return;
      }
      const res = await fetchTerritories({
        branch_id: form.branch_id,
        status: 'Active',
      });
      if (cancelled) return;
      if (res.success) setBranchTerritories(res.data || []);
      else setBranchTerritories([]);
    }
    loadTerritoriesForBranch();
    return () => { cancelled = true; };
  }, [isCollectorRole, form.branch_id]);
  const isBranchManagerRole = roleSlug === 'branch_manager';
  const slotByBranch = useMemo(() => new Map(slots.map((s) => [String(s.branchId), s])), [slots]);

  const branchOccupant = (id) => {
    const slot = slotByBranch.get(String(id));
    if (!slot?.manager) return null;
    if (original && Number(slot.manager.id) === Number(original.user_id)) return null;
    return slot.manager;
  };

  const assignmentChanged = isEdit && original && (
    String(form.role_id) !== String(original.role_id || '')
    || (needsBranch && String(form.branch_id) !== String(original.branch_id || ''))
  );

  useEffect(() => {
    if (!assignmentChanged || original?.status !== 'Active') {
      setDependencies(null);
      setCandidates([]);
      return undefined;
    }
    let active = true;
    setDepsLoading(true);
    apiClient.get(`/users/${original.user_id}/dependencies`)
      .then((res) => {
        if (!active) return;
        setDependencies(res.data?.data?.dependencies || null);
        setCandidates(res.data?.data?.candidates || []);
      })
      .catch(() => { if (active) setDependencies(null); })
      .finally(() => { if (active) setDepsLoading(false); });
    return () => { active = false; };
  }, [assignmentChanged, original]);

  const update = (key, value) => {
    setForm((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'role_id') {
        const nextSlug = assignableRoles.find((r) => String(roleId(r)) === String(value))?.slug;
        if (!BRANCH_ROLE_SLUGS.has(nextSlug)) next.branch_id = '';
        if (nextSlug !== 'collector') next.territory_ids = [];
        if (name === 'branch_id') next.territory_ids = [];
      }
      return next;
    });
    setErrors((prev) => ({ ...prev, [key]: undefined }));
    setServerError('');
  };

  const validate = () => {
    const next = {};
    if (!form.first_name.trim()) next.first_name = 'First name is required.';
    if (!form.last_name.trim()) next.last_name = 'Last name is required.';
    if (!isEdit) {
      if (!form.email.trim()) next.email = 'Email is required.';
      else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) next.email = 'Enter a valid email address.';
    }
    if (form.contact_number.trim()) {
      const digits = form.contact_number.replace(/\D/g, '');
      if (digits.length < 7 || digits.length > 15) next.contact_number = 'Enter a valid contact number (7–15 digits).';
    }
    if (!form.role_id) next.role_id = 'Select a role.';
    if (needsBranch && !form.branch_id) next.branch_id = 'Select the branch this employee works in.';
    if (isBranchManagerRole && form.branch_id && branchOccupant(form.branch_id)) {
      next.branch_id = 'This branch already has an active Branch Manager.';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const depsBlocking = assignmentChanged && original?.status === 'Active'
    && (depsLoading || (dependencies && !dependencyReady(dependencies, candidates, reassignTo, acknowledged)));

  const handleSubmit = async () => {
    if (!validate() || depsBlocking) return;
    setSubmitting(true);
    setServerError('');
    const payload = {
      first_name: form.first_name.trim(),
      middle_name: form.middle_name.trim() || null,
      last_name: form.last_name.trim(),
      contact_number: form.contact_number.trim() || null,
      role_id: Number(form.role_id),
      branch_id: branchLocked
        ? Number(lockedBranchId)
        : (needsBranch ? Number(form.branch_id) : null),
    };
    try {
      if (isEdit) {
        if (assignmentChanged) {
          if (reassignTo) payload.reassign_to_user_id = Number(reassignTo);
          payload.acknowledge_handover = acknowledged;
        }
        await apiClient.put(`/users/${userId}`, payload);
        if (isCollectorRole && form.branch_id) {
          const terrRes = await updateCollectorTerritories(userId, form.territory_ids || []);
          if (!terrRes.success) {
            showToast(terrRes.message || 'User saved, but territory zones failed to update.', 'error');
          }
        }
        showToast(assignmentChanged
          ? 'User updated. Their sessions were ended so the new role or branch takes effect at next sign-in.'
          : 'User updated successfully.', 'success');
        if (onSuccess) onSuccess();
        else navigate(usersPath);
      } else {
        const res = await apiClient.post('/users', { ...payload, email: form.email.trim().toLowerCase() });
        const result = { user: res.data?.data, credential: res.data?.initialCredential };
        const newId = result.user?.id || result.user?.user_id;
        if (isCollectorRole && form.branch_id && newId) {
          const terrRes = await updateCollectorTerritories(newId, form.territory_ids || []);
          if (!terrRes.success) {
            showToast(terrRes.message || 'User created, but territory zones failed to save.', 'error');
          }
        }
        showToast('User created. Status: Active.', 'success');
        if (onSuccess) onSuccess(result);
        else setCreatedNotice(result);
      }
    } catch (err) {
      const data = err?.response?.data;
      if (data?.dependencies) setDependencies(data.dependencies);
      if (data?.code === 'BRANCH_MANAGER_EXISTS') setErrors((prev) => ({ ...prev, branch_id: data.message }));
      if (data?.code === 'EMAIL_IN_USE') setErrors((prev) => ({ ...prev, email: data.message }));
      setServerError(errorMessage(err, 'Failed to save user.'));
    } finally {
      setSubmitting(false);
    }
  };

  const [territorySearch, setTerritorySearch] = useState('');
  const cancel = () => (onCancel ? onCancel() : navigate(usersPath));

  if (createdNotice) {
    return (
      <CredentialNotice
        user={createdNotice.user}
        credential={createdNotice.credential}
        title="Account Created"
        onClose={() => navigate(usersPath)}
      />
    );
  }

  if (loading) {
    return isModal ? <LoadingState message="Loading user form..." /> : <div className="page"><LoadingState message="Loading..." /></div>;
  }

  const title = isEdit ? 'Edit User' : 'Add New User';
  const statusText = isEdit && original ? (original.status === 'Active' ? 'Active' : 'Inactive') : 'Active';
  const filteredTerritories = branchTerritories.filter((t) => {
    const q = territorySearch.trim().toLowerCase();
    return !q || String(t.territory_name || '').toLowerCase().includes(q);
  });

  return (
    <div className={isModal ? 'uf-shell' : 'page'}>
      <div className={isModal ? 'uf-shell' : 'uf-shell uf-shell--page'}>
        <header className="uf-header">
          <div className="uf-header-top">
            <h3 className="uf-title">{title}</h3>
            <span className={`uf-status-pill${statusText !== 'Active' ? ' is-inactive' : ''}`}>
              <span className="uf-status-label">Status:</span>
              <span className="uf-status-dot" aria-hidden="true" />
              {statusText}
            </span>
          </div>
          <p className="uf-info-banner">
            <svg className="uf-info-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.4" />
              <path d="M8 7.2v3.6M8 5.2h.01" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <span>
              {isEdit && original
                ? 'Change account status with Disable or Enable from the actions menu.'
                : 'New accounts start as Active. A temporary password is generated and shown once after saving; the employee must change it at first sign-in.'}
            </span>
          </p>
        </header>

        <div className="uf-body">
          <fieldset className="uf-section">
            <legend>Personal &amp; Contact</legend>
            <div className="uf-grid">
              <div className="uf-field">
                <label htmlFor="uf-emp">Employee ID</label>
                <input id="uf-emp" value={original?.employee_id || ''} readOnly disabled placeholder="Assigned automatically when saved" />
                <small className="uf-hint">System-generated and permanent.</small>
              </div>
              <div className="uf-field">
                <label htmlFor="uf-email">Email {isEdit ? null : <span className="required">*</span>}</label>
                <input
                  id="uf-email"
                  type="email"
                  value={form.email}
                  readOnly={isEdit}
                  disabled={isEdit}
                  onChange={(e) => update('email', e.target.value)}
                  placeholder="name@corvex.ph"
                  autoComplete="off"
                />
                {isEdit ? <small className="uf-hint">{EMAIL_LOCKED_MESSAGE}</small> : <small className="uf-hint">Used to sign in. Must be unique.</small>}
                {errors.email ? <p className="form-error">{errors.email}</p> : null}
              </div>
              <div className="uf-field">
                <label htmlFor="uf-first">First Name <span className="required">*</span></label>
                <input id="uf-first" maxLength={50} value={form.first_name} onChange={(e) => update('first_name', e.target.value)} placeholder="Enter first name" />
                {errors.first_name ? <p className="form-error">{errors.first_name}</p> : null}
              </div>
              <div className="uf-field">
                <label htmlFor="uf-middle">Middle Name</label>
                <input id="uf-middle" maxLength={50} value={form.middle_name} onChange={(e) => update('middle_name', e.target.value)} placeholder="Optional" />
              </div>
              <div className="uf-field">
                <label htmlFor="uf-last">Last Name <span className="required">*</span></label>
                <input id="uf-last" maxLength={50} value={form.last_name} onChange={(e) => update('last_name', e.target.value)} placeholder="Enter last name" />
                {errors.last_name ? <p className="form-error">{errors.last_name}</p> : null}
              </div>
              <div className="uf-field">
                <label htmlFor="uf-contact">Contact Number</label>
                <input id="uf-contact" inputMode="tel" maxLength={20} value={form.contact_number} onChange={(e) => update('contact_number', e.target.value)} placeholder="09XX XXX XXXX" />
                {errors.contact_number ? <p className="form-error">{errors.contact_number}</p> : null}
              </div>
            </div>
          </fieldset>

          <fieldset className="uf-section">
            <legend>Organizational Assignment</legend>
            <div className="uf-grid">
              <div className="uf-field">
                <label htmlFor="uf-role">Role <span className="required">*</span></label>
                <select
                  id="uf-role"
                  value={form.role_id}
                  onChange={(e) => update('role_id', e.target.value)}
                  disabled={!assignableRoles.length}
                >
                  <option value="">{assignableRoles.length ? 'Select role' : 'No roles available'}</option>
                  {assignableRoles.map((r) => (
                    <option key={String(roleId(r))} value={String(roleId(r))}>{roleName(r)}</option>
                  ))}
                </select>
                {!assignableRoles.length ? (
                  <p className="form-error">Roles could not be loaded. Close and reopen this form, or refresh the page.</p>
                ) : null}
                {errors.role_id ? <p className="form-error">{errors.role_id}</p> : null}
              </div>
              <div className="uf-field">
                <label htmlFor="uf-branch">Branch {needsBranch ? <span className="required">*</span> : null}</label>
                {branchLocked ? (
                  <input
                    id="uf-branch"
                    value={branches.find((b) => String(branchId(b)) === String(lockedBranchId))
                      ? branchName(branches.find((b) => String(branchId(b)) === String(lockedBranchId)))
                      : `Branch #${lockedBranchId}`}
                    disabled
                    readOnly
                  />
                ) : (
                  <select
                    id="uf-branch"
                    value={needsBranch ? form.branch_id : ''}
                    onChange={(e) => update('branch_id', e.target.value)}
                    disabled={!needsBranch}
                  >
                    <option value="">{needsBranch ? 'Select branch' : 'Select a role first'}</option>
                    {needsBranch ? branches.map((b) => {
                      const occupant = isBranchManagerRole ? branchOccupant(branchId(b)) : null;
                      const inactive = b.status && b.status !== 'Active';
                      return (
                        <option key={String(branchId(b))} value={String(branchId(b))} disabled={Boolean(occupant) || inactive}>
                          {branchName(b)}
                          {occupant ? ` (managed by ${occupant.name}${occupant.employeeId ? `, ${occupant.employeeId}` : ''})` : ''}
                          {inactive ? ' (inactive)' : ''}
                        </option>
                      );
                    }) : null}
                  </select>
                )}
                {isBranchManagerRole ? (
                  <small className="uf-hint">Each branch has one active Branch Manager. Branches that already have one are unavailable.</small>
                ) : !needsBranch && form.role_id ? (
                  <small className="uf-hint">This role is not tied to a single branch.</small>
                ) : (
                  <small className="uf-hint">Branch staff roles require a home branch.</small>
                )}
                {errors.branch_id ? <p className="form-error">{errors.branch_id}</p> : null}
              </div>
            </div>

            {assignmentChanged && original?.status === 'Active' ? (
              <div style={{ marginTop: 12 }}>
                <p style={{ margin: '0 0 8px', fontSize: '0.88rem' }}>
                  <strong>Role or branch change.</strong> Open work tied to the current assignment is checked first, and the employee is signed out so the new access applies at their next sign-in.
                </p>
                {depsLoading ? <LoadingState message="Checking open work..." /> : (
                  <DependencyPanel
                    user={original}
                    dependencies={dependencies}
                    candidates={candidates}
                    reassignTo={reassignTo}
                    onReassignTo={setReassignTo}
                    acknowledged={acknowledged}
                    onAcknowledge={setAcknowledged}
                    actionLabel="changing this assignment"
                  />
                )}
              </div>
            ) : null}
          </fieldset>

          {isCollectorRole && form.branch_id ? (
            <fieldset className="uf-section">
              <legend>Collection Territories (Zones)</legend>
              <p className="uf-zones-desc">
                Select one or more territories this collector covers. Primary customer ownership is still set per customer.
              </p>
              {!branchTerritories.length ? (
                <p className="uf-hint" style={{ margin: 0 }}>
                  No Active territories in this branch yet. Create territories first, or assign zones later from Territories.
                </p>
              ) : (
                <div className="uf-zones-box">
                  <div className="uf-zones-toolbar">
                    <div className="uf-zones-search">
                      <svg className="uf-zones-search-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                        <circle cx="7" cy="7" r="5" stroke="currentColor" strokeWidth="1.5" />
                        <path d="M11 11l3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                      </svg>
                      <input
                        type="search"
                        aria-label="Search territories"
                        placeholder="Search territories..."
                        value={territorySearch}
                        onChange={(e) => setTerritorySearch(e.target.value)}
                      />
                    </div>
                    <div className="uf-zones-bulk">
                      <button
                        type="button"
                        className="uf-zones-bulk-btn"
                        onClick={() => {
                          setForm((prev) => {
                            const set = new Set(prev.territory_ids || []);
                            filteredTerritories.forEach((t) => set.add(Number(t.territory_id)));
                            return { ...prev, territory_ids: [...set] };
                          });
                        }}
                      >
                        Select All
                      </button>
                      <span className="uf-zones-bulk-sep" aria-hidden="true">|</span>
                      <button
                        type="button"
                        className="uf-zones-bulk-btn"
                        onClick={() => setForm((prev) => ({ ...prev, territory_ids: [] }))}
                      >
                        Clear
                      </button>
                    </div>
                  </div>
                  {filteredTerritories.length ? (
                    <div className="uf-zones-grid">
                      {filteredTerritories.map((t) => {
                        const tid = Number(t.territory_id);
                        const checked = (form.territory_ids || []).includes(tid);
                        return (
                          <label key={tid} className="uf-zone-item">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                setForm((prev) => {
                                  const set = new Set(prev.territory_ids || []);
                                  if (set.has(tid)) set.delete(tid);
                                  else set.add(tid);
                                  return { ...prev, territory_ids: [...set] };
                                });
                              }}
                            />
                            <span>{t.territory_name}</span>
                          </label>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="uf-hint" style={{ margin: '4px 0' }}>No territories match your search.</p>
                  )}
                </div>
              )}
            </fieldset>
          ) : null}

          {isEdit ? (
            <fieldset className="uf-section">
              <legend>Account Security</legend>
              <p className="uf-zones-desc" style={{ marginBottom: 4 }}>{PASSWORD_LOCKED_MESSAGE}</p>
              <p className="uf-hint" style={{ margin: 0 }}>
                If the employee cannot sign in, use <strong>Issue Temporary Password</strong> from the actions menu.
              </p>
            </fieldset>
          ) : null}

          {serverError ? <p className="form-error" role="alert">{serverError}</p> : null}
        </div>

        <footer className="uf-footer">
          <button className="uf-btn-cancel" type="button" disabled={submitting} onClick={cancel}>Cancel</button>
          <button className="uf-btn-submit" type="button" disabled={submitting || depsBlocking} onClick={handleSubmit}>
            {submitting ? 'Saving…' : isEdit ? 'Save Changes' : 'Create Account'}
          </button>
        </footer>
      </div>
    </div>
  );
}
