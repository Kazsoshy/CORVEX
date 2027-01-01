import { useEffect, useState } from 'react';
import { fetchOverdueAccounts } from '../../api/customerPortalService.js';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import { formatCustomerDisplayId } from '../../utils/customerDisplay';
import { overdueTone } from '../../utils/customerDetailModel.js';
import { overdueBandLabel } from '../../utils/customerStanding.js';
import { useServerPagination, DEFAULT_PAGE_SIZE } from '../../hooks/usePagination';
import { CustomerListShell } from './CustomerListShell';
import { RowActionMenu } from './RowActionMenu';
import { StatusBadge } from '../StatusBadge';

/** Role-scoped overdue accounts. The API decides which customers each role receives. */
export function OverdueAccountsList({
  title = 'Overdue accounts',
  subtitle,
  defaultAging = 'all',
  ownAccount = false,
  branchId = null,
  showBranch = false,
  showCollector = false,
  showRoute = false,
  onOpen = null,
  rowActions = null,
  headerActions = null,
  emptyTitle = 'No overdue accounts',
  emptyDescription = 'Accounts with unpaid past-due invoices will appear here.',
  reloadKey = 0,
}) {
  const [aging, setAging] = useState(defaultAging);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const pagination = useServerPagination({
    totalRecords: rows.length,
    pageSize: DEFAULT_PAGE_SIZE,
    resetKey: `${aging}-${branchId || ''}`,
  });

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchOverdueAccounts({ aging, branchId, ownAccount }).then((res) => {
      if (!active) return;
      setRows(res.success ? (res.data || []) : []);
      setError(res.success ? '' : (res.message || 'Failed to load overdue accounts.'));
      setLoading(false);
    });
    return () => { active = false; };
  }, [aging, branchId, ownAccount, reloadKey, retry]);

  const pageRows = rows.slice(
    (pagination.currentPage - 1) * DEFAULT_PAGE_SIZE,
    pagination.currentPage * DEFAULT_PAGE_SIZE
  );
  const hasActions = Boolean(onOpen || rowActions);

  return (
    <CustomerListShell
      title={title}
      subtitle={subtitle}
      count={ownAccount ? null : rows.length}
      embedded={ownAccount}
      headerActions={headerActions}
      loading={loading}
      loadingMessage="Loading overdue accounts…"
      hasRows={rows.length > 0}
      pagination={ownAccount ? null : pagination}
      emptyTitle={error ? 'Unable to load overdue accounts' : emptyTitle}
      emptyDescription={error || emptyDescription}
      emptyActionLabel="Retry"
      onEmptyAction={error ? () => setRetry((n) => n + 1) : null}
      filters={ownAccount ? null : (
        <select
          className="filter-select"
          value={aging}
          onChange={(e) => setAging(e.target.value)}
          aria-label="Aging filter"
        >
          <option value="all">All overdue</option>
          <option value="long">Long overdue (61+ days)</option>
          <option value="severe">Severe (90+ days)</option>
        </select>
      )}
      tableHead={(
        <tr>
          {ownAccount ? null : <th>Customer</th>}
          {showBranch ? <th>Branch</th> : null}
          <th>Overdue</th>
          <th>Outstanding</th>
          <th>Reason</th>
          {showCollector ? <th>Collector</th> : null}
          {showRoute ? <th>On route today</th> : null}
          {hasActions ? <th>Actions</th> : null}
        </tr>
      )}
    >
      {pageRows.map((row) => {
        const days = Number(row.days_overdue) || 0;
        const tone = overdueTone(days);
        const code = formatCustomerDisplayId(row);
        const detail = row.overdue_reason_detail ? String(row.overdue_reason_detail) : '';
        return (
          <tr
            key={row.customer_id}
            className={onOpen ? 'clickable-row' : undefined}
            onClick={onOpen ? () => onOpen(row) : undefined}
          >
            {ownAccount ? null : (
              <td>
                <strong>{row.customer_name}</strong>
                {code !== '—' ? (
                  <div className="muted" style={{ fontSize: '0.78rem' }}>{code}</div>
                ) : null}
                {row.earliest_due_date ? (
                  <div className="muted" style={{ fontSize: '0.75rem' }}>
                    Due {formatDisplayDate(row.earliest_due_date)}
                  </div>
                ) : null}
              </td>
            )}
            {showBranch ? <td>{row.branch_name || '—'}</td> : null}
            <td>
              <span style={{ color: tone.color, fontWeight: 600 }}>{days}d</span>
              <div className="muted" style={{ fontSize: '0.75rem' }}>
                {row.overdue_status || overdueBandLabel(days)}
              </div>
              {ownAccount && row.earliest_due_date ? (
                <div className="muted" style={{ fontSize: '0.75rem' }}>
                  Due {formatDisplayDate(row.earliest_due_date)}
                </div>
              ) : null}
            </td>
            <td className="tabular-nums">
              {formatCurrency(row.outstanding_balance)}
              <div className="muted" style={{ fontSize: '0.75rem' }}>
                {formatCurrency(row.overdue_amount)} past due
              </div>
            </td>
            <td>
              <div>{row.overdue_reason || 'No recorded explanation'}</div>
              {detail ? (
                <div className="muted" style={{ fontSize: '0.75rem', marginTop: 2 }} title={detail}>
                  {detail.length > 48 ? `${detail.slice(0, 47)}…` : detail}
                </div>
              ) : null}
              {row.overdue_reason_recorded_at ? (
                <div className="muted" style={{ fontSize: '0.72rem', marginTop: 2 }}>
                  Recorded {formatDisplayDate(row.overdue_reason_recorded_at)}
                </div>
              ) : null}
            </td>
            {showCollector ? <td>{row.collector_name || 'Unassigned'}</td> : null}
            {showRoute ? (
              <td><StatusBadge status={row.on_route_today ? 'On route' : 'Not today'} /></td>
            ) : null}
            {hasActions ? (
              <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                <RowActionMenu
                  label={`Actions for ${row.customer_name}`}
                  items={[
                    onOpen ? { key: 'view', label: 'View details', onSelect: () => onOpen(row) } : null,
                    ...(rowActions ? rowActions(row) : []),
                  ]}
                />
              </td>
            ) : null}
          </tr>
        );
      })}
    </CustomerListShell>
  );
}

export function useOverdueView(props) {
  const [open, setOpen] = useState(false);
  const toggle = (
    <button className="button secondary" type="button" onClick={() => setOpen((v) => !v)}>
      {open ? 'Back to customers' : 'Overdue accounts'}
    </button>
  );
  return {
    toggle,
    view: open ? <OverdueAccountsList {...props} headerActions={toggle} /> : null,
  };
}
