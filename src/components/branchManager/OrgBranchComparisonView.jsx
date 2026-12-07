import { useMemo, useState } from 'react';
import { formatCurrency } from '../../utils/formatters.js';
import { buildBranchComparisonNarrative } from '../../utils/descriptiveReportStats.js';
import { stopsClosedDisplay, STOPS_CLOSED_TOOLTIP } from '../../utils/stopsClosed.js';
import { EmptyState } from '../shared/EmptyState';
import { InfoTip } from '../shared/InfoTip.jsx';
import { DescriptiveCallout, ReportCard, SortTh, sortRows } from './ReportsShared.jsx';

const NO_DATA = 'No data';

const TIP = {
  comparison: 'One row per branch using the same loaders as Collections, Sales, and Delinquency. No score or rank. “No data” means that branch has no portfolio and no activity in the range.',
  collected: 'Completed collection payments vs installment expected for the range (same as the Collections report). Can exceed 100% when overdue cash is collected too.',
  overdue: 'Installment overdue amount and account count as of the range end (same as the Delinquency report).',
  par: 'Portfolio at risk: overdue amount ÷ total installment portfolio as of the range end. Shown as “No data” when the branch has no portfolio.',
  accounts: 'Active installment accounts on the branch as of the range end.',
  team: 'Active collectors / active sales agents currently assigned to the branch.',
  stops: STOPS_CLOSED_TOOLTIP,
  sales: 'Confirmed invoice revenue only (same as the Sales report). Pending Review and Draft are not counted.',
};

const GETTERS = {
  name: (r) => r.branchName,
  received: (r) => r.cashReceivedPct,
  overdue: (r) => r.overdueAmount,
  par: (r) => r.parPct,
  accounts: (r) => r.activeAccounts,
  team: (r) => (Number(r.collectors) || 0) + (Number(r.salesAgents) || 0),
  stops: (r) => r.stopsClosedPct,
  sales: (r) => r.confirmedSales,
};

function pctOrNoData(v) {
  return v == null ? NO_DATA : `${v}%`;
}

/**
 * OM / Super Admin Branch Comparison: one sortable table from the shared loaders.
 * No rank, score, or invented thresholds. Empty branches show "No data".
 */
export function OrgBranchComparisonView({ data, onViewBranch, loading, error, onRetry }) {
  const [sortKey, setSortKey] = useState('received');
  const [sortDir, setSortDir] = useState('desc');
  const rows = data?.rows || [];
  const totals = data?.totals || {};
  const issues = data?.issues || [];

  const toggleSort = (key) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(key); setSortDir(key === 'name' ? 'asc' : 'desc'); }
  };

  const sortedRows = useMemo(() => {
    const named = rows.filter((r) => !r.isUnassigned);
    const unassigned = rows.filter((r) => r.isUnassigned);
    return [...sortRows(named, sortKey, sortDir, GETTERS), ...unassigned];
  }, [rows, sortKey, sortDir]);

  if (error) {
    return (
      <EmptyState
        title="Branch comparison unavailable"
        description="The comparison table could not be loaded."
        actionLabel="Retry"
        onAction={onRetry}
      />
    );
  }

  if (loading && !data) {
    return <ReportCard title="Branch Comparison"><p className="muted">Loading branch comparison…</p></ReportCard>;
  }

  const cellMetric = (row, ready, readyValue) => {
    if (!row.hasData) return NO_DATA;
    return ready ? readyValue : NO_DATA;
  };

  const narrative = buildBranchComparisonNarrative({ rows, totals });

  return (
    <>
      {issues.length ? (
        <ReportCard title="Branches with no data">
          <ul style={{ margin: 0, paddingLeft: '1.1rem' }}>
            {issues.map((i) => (
              <li key={i.branchId || i.branchName}>{i.branchName}</li>
            ))}
          </ul>
        </ReportCard>
      ) : null}
      <ReportCard>
        <DescriptiveCallout text={narrative} />
      </ReportCard>
      <ReportCard
        title={(
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            Branch Comparison
            <InfoTip label="About Branch Comparison" text={TIP.comparison} />
          </span>
        )}
      >
        {!sortedRows.length ? (
          <EmptyState title="No branches" description="No branch rows are available for this range." />
        ) : (
          <div className="corvex-table-wrapper" role="region" aria-label="Branch comparison table" tabIndex={0}>
            <table className="corvex-table">
              <thead>
                <tr>
                  <SortTh label="Branch" active={sortKey === 'name'} dir={sortDir} onClick={() => toggleSort('name')} />
                  <SortTh
                    label="Collected vs expected"
                    align="right"
                    active={sortKey === 'received'}
                    dir={sortDir}
                    onClick={() => toggleSort('received')}
                    info={<InfoTip placement="end" label="About collected vs expected" text={TIP.collected} />}
                  />
                  <SortTh
                    label="Overdue"
                    align="right"
                    active={sortKey === 'overdue'}
                    dir={sortDir}
                    onClick={() => toggleSort('overdue')}
                    info={<InfoTip placement="end" label="About overdue" text={TIP.overdue} />}
                  />
                  <SortTh
                    label="PAR %"
                    align="right"
                    active={sortKey === 'par'}
                    dir={sortDir}
                    onClick={() => toggleSort('par')}
                    info={<InfoTip placement="end" label="About PAR %" text={TIP.par} />}
                  />
                  <SortTh
                    label="Active accounts"
                    align="right"
                    active={sortKey === 'accounts'}
                    dir={sortDir}
                    onClick={() => toggleSort('accounts')}
                    info={<InfoTip placement="end" label="About active accounts" text={TIP.accounts} />}
                  />
                  <SortTh
                    label="Team"
                    align="right"
                    active={sortKey === 'team'}
                    dir={sortDir}
                    onClick={() => toggleSort('team')}
                    info={<InfoTip placement="end" label="About team" text={TIP.team} />}
                  />
                  <SortTh
                    label="Stops closed"
                    align="right"
                    active={sortKey === 'stops'}
                    dir={sortDir}
                    onClick={() => toggleSort('stops')}
                    info={<InfoTip placement="end" label="About stops closed" text={TIP.stops} />}
                  />
                  <SortTh
                    label="Confirmed sales"
                    align="right"
                    active={sortKey === 'sales'}
                    dir={sortDir}
                    onClick={() => toggleSort('sales')}
                    info={<InfoTip placement="end" label="About confirmed sales" text={TIP.sales} />}
                  />
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {sortedRows.map((r) => {
                  const stops = stopsClosedDisplay(r);
                  const key = r.isUnassigned ? 'unassigned' : r.branchId;
                  return (
                    <tr key={key}>
                      <td><strong>{r.branchName}</strong></td>
                      <td style={{ textAlign: 'right' }}>
                        {cellMetric(
                          r,
                          r.expected > 0 || r.collected > 0,
                          (
                            <>
                              <div>{pctOrNoData(r.cashReceivedPct)}</div>
                              <div className="muted" style={{ fontSize: '0.75rem' }}>
                                {formatCurrency(r.collected)} of {formatCurrency(r.expected)} expected
                              </div>
                            </>
                          ),
                        )}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {cellMetric(
                          r,
                          r.portfolio > 0 || r.overdueAmount > 0,
                          (
                            <>
                              <div>{formatCurrency(r.overdueAmount)}</div>
                              <div className="muted" style={{ fontSize: '0.75rem' }}>
                                {r.overdueAccounts} account{r.overdueAccounts === 1 ? '' : 's'}
                              </div>
                            </>
                          ),
                        )}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {cellMetric(
                          r,
                          r.portfolio > 0,
                          (
                            <>
                              <div>{pctOrNoData(r.parPct)}</div>
                              <div className="muted" style={{ fontSize: '0.75rem' }}>
                                Portfolio {formatCurrency(r.portfolio)}
                              </div>
                            </>
                          ),
                        )}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {cellMetric(r, true, String(r.activeAccounts || 0))}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {cellMetric(
                          r,
                          true,
                          `${r.collectors || 0} / ${r.salesAgents || 0}`,
                        )}
                      </td>
                      <td style={{ textAlign: 'right' }} title={r.stopsAssigned > 0 ? stops.sub : undefined}>
                        {cellMetric(
                          r,
                          r.stopsAssigned > 0,
                          (
                            <>
                              <div>{stops.value}</div>
                              <div className="muted" style={{ fontSize: '0.75rem' }}>{stops.sub}</div>
                            </>
                          ),
                        )}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {cellMetric(r, r.confirmedSales > 0 || r.hasData, formatCurrency(r.confirmedSales || 0))}
                      </td>
                      <td>
                        {!r.isUnassigned && r.branchId ? (
                          <button
                            type="button"
                            className="button ghost"
                            style={{ padding: 0, height: 'auto', fontSize: '0.85rem' }}
                            onClick={() => onViewBranch?.(String(r.branchId))}
                          >
                            View branch →
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td><strong>Total</strong></td>
                  <td style={{ textAlign: 'right' }}>
                    <div><strong>{pctOrNoData(totals.cashReceivedPct)}</strong></div>
                    <div className="muted" style={{ fontSize: '0.75rem' }}>
                      {formatCurrency(totals.collected || 0)} of {formatCurrency(totals.expected || 0)} expected
                    </div>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div><strong>{formatCurrency(totals.overdueAmount || 0)}</strong></div>
                    <div className="muted" style={{ fontSize: '0.75rem' }}>
                      {totals.overdueAccounts || 0} accounts
                    </div>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div><strong>{pctOrNoData(totals.parPct)}</strong></div>
                    <div className="muted" style={{ fontSize: '0.75rem' }}>
                      Portfolio {formatCurrency(totals.portfolio || 0)}
                    </div>
                  </td>
                  <td style={{ textAlign: 'right' }}><strong>{totals.activeAccounts || 0}</strong></td>
                  <td style={{ textAlign: 'right' }}>
                    <strong>{totals.collectors || 0} / {totals.salesAgents || 0}</strong>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div><strong>{stopsClosedDisplay(totals).value}</strong></div>
                    <div className="muted" style={{ fontSize: '0.75rem' }}>{stopsClosedDisplay(totals).sub}</div>
                  </td>
                  <td style={{ textAlign: 'right' }}><strong>{formatCurrency(totals.confirmedSales || 0)}</strong></td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </ReportCard>
    </>
  );
}
