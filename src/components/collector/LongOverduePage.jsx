import { useEffect, useState } from 'react';
import {
  buildNotPresentProofStop,
  ensureLongOverdueNotPresentVisit,
  fetchCollectorLongOverdue,
} from '../../api/collectorService.js';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import { formatCustomerDisplayId } from '../../utils/customerDisplay';
import { CustomerListShell } from '../shared/CustomerListShell';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import { overdueTone } from '../../utils/customerDetailModel.js';
import { useServerPagination, DEFAULT_PAGE_SIZE } from '../../hooks/usePagination';
import { VisitOutcomeDrawer } from './VisitOutcomeDrawer';

const LONG_OVERDUE_DAYS = 61;

/**
 * Long-overdue desk for collectors: reasons are read-only.
 * Not-present proof opens the Customer Not Available outcome with a required photo.
 */
export function LongOverduePage({ navigate, showToast }) {
  const [aging, setAging] = useState('long');
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState([]);
  const [proofBusyId, setProofBusyId] = useState(null);
  const [proofStop, setProofStop] = useState(null);
  const pagination = useServerPagination({
    totalRecords: rows.length,
    pageSize: DEFAULT_PAGE_SIZE,
    resetKey: aging,
  });

  async function loadRows() {
    setLoading(true);
    const res = await fetchCollectorLongOverdue({ aging });
    if (res.success) setRows(res.data || []);
    else {
      setRows([]);
      showToast?.(res.message || 'Failed to load long-overdue accounts.', 'error');
    }
    setLoading(false);
  }

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      const res = await fetchCollectorLongOverdue({ aging });
      if (!active) return;
      if (res.success) setRows(res.data || []);
      else {
        setRows([]);
        showToast?.(res.message || 'Failed to load long-overdue accounts.', 'error');
      }
      setLoading(false);
    }
    load();
    return () => { active = false; };
  }, [aging, showToast]);

  const pageRows = rows.slice(
    (pagination.currentPage - 1) * DEFAULT_PAGE_SIZE,
    pagination.currentPage * DEFAULT_PAGE_SIZE
  );

  const openNotPresentProof = async (row) => {
    if (proofBusyId) return;
    const days = Number(row.days_overdue) || 0;
    if (days < LONG_OVERDUE_DAYS) {
      showToast?.('Not-present proof is only for accounts 61 or more days overdue.', 'error');
      return;
    }
    setProofBusyId(row.customer_id);
    const result = await ensureLongOverdueNotPresentVisit(row.customer_id);
    setProofBusyId(null);
    if (!result.success) {
      showToast?.(result.message || 'Could not open not-present proof.', 'error');
      return;
    }
    const visitId = result.data?.visit_id || row.today_visit_id;
    if (!visitId) {
      showToast?.('Could not open a visit for not-present proof.', 'error');
      return;
    }
    setProofStop(buildNotPresentProofStop({ row, visitId }));
  };

  return (
    <>
    <CustomerListShell
      title="Long overdue"
      count={rows.length}
      loading={loading}
      loadingMessage="Loading long-overdue accounts…"
      hasRows={rows.length > 0}
      pagination={pagination}
      emptyTitle="No long-overdue accounts in your book"
      emptyDescription="Accounts at 61+ days past due in your permanent book will appear here."
      filters={(
        <select
          className="filter-select"
          value={aging}
          onChange={(e) => setAging(e.target.value)}
          aria-label="Aging filter"
        >
          <option value="long">Long overdue (61+ days)</option>
          <option value="severe">Severe (90+ days)</option>
          <option value="all">All overdue</option>
        </select>
      )}
      tableHead={(
        <tr>
          <th>Customer</th>
          <th>Days overdue</th>
          <th>Outstanding</th>
          <th>Reason</th>
          <th>On route today</th>
          <th>Actions</th>
        </tr>
      )}
    >
      {pageRows.map((row) => {
        const days = Number(row.days_overdue) || 0;
        const tone = overdueTone(days);
        const detailPath = `/collector/customers/${row.customer_id}?from=accounts`;
        const code = formatCustomerDisplayId(row);
        return (
          <tr
            key={row.customer_id}
            className="clickable-row"
            onClick={() => navigate(detailPath)}
          >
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
            <td>
              <span style={{ color: tone.color, fontWeight: 600 }}>{days}d</span>
              <div className="muted" style={{ fontSize: '0.75rem' }}>{tone.label}</div>
            </td>
            <td>{formatCurrency(row.outstanding_balance)}</td>
            <td>
              <div>{row.overdue_reason || 'No recorded explanation'}</div>
              {row.overdue_reason_detail ? (
                <div className="muted" style={{ fontSize: '0.75rem', marginTop: 2 }} title={row.overdue_reason_detail}>
                  {String(row.overdue_reason_detail).length > 48
                    ? `${String(row.overdue_reason_detail).slice(0, 47)}…`
                    : row.overdue_reason_detail}
                </div>
              ) : null}
              <div className="muted" style={{ fontSize: '0.72rem', marginTop: 2 }}>Read-only</div>
            </td>
            <td>
              <StatusBadge status={row.on_route_today ? 'On route' : 'Not today'} />
            </td>
            <td className="table-actions" onClick={(e) => e.stopPropagation()}>
              <RowActionMenu
                label={`Actions for ${row.customer_name}`}
                items={[
                  {
                    key: 'view',
                    label: 'View details',
                    onSelect: () => navigate(detailPath),
                  },
                  days >= LONG_OVERDUE_DAYS
                    ? {
                      key: 'proof',
                      label: proofBusyId === row.customer_id
                        ? 'Opening…'
                        : 'Add not-present proof',
                      disabled: proofBusyId === row.customer_id,
                      onSelect: () => openNotPresentProof(row),
                    }
                    : null,
                ]}
              />
            </td>
          </tr>
        );
      })}
      {!loading && !rows.length ? null : null}
    </CustomerListShell>
      {proofStop ? (
        <VisitOutcomeDrawer
          stop={proofStop}
          lockOutcome="not_available"
          initialCard="not_available"
          showToast={showToast}
          onClose={() => setProofStop(null)}
          onSaved={async ({ reportId, visitId } = {}) => {
            setProofStop(null);
            await loadRows();
            if (reportId) navigate(`/collector/field-reports/${reportId}`);
            else if (visitId) navigate(`/collector/field-reports/visit/${visitId}`);
          }}
        />
      ) : null}
    </>
  );
}
