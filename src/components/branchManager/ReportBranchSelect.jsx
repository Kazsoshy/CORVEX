/**
 * Branch selector for Reports & Analytics.
 * Only OM / Super Admin get it. A branch manager is pinned to their own branch (the server
 * enforces that), so for them this renders nothing at all.
 */
export function canPickReportBranch(user) {
  return ['operating_manager', 'super_admin'].includes(user?.role?.slug);
}

export function ReportBranchSelect({ currentUser, value, options, disabled, onChange }) {
  if (!canPickReportBranch(currentUser)) return null;
  return (
    <select
      className="filter-select"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label="Branch"
      disabled={disabled}
    >
      <option value="">All branches</option>
      {(options || []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
    </select>
  );
}
