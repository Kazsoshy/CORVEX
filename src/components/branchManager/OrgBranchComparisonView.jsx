import { useMemo, useState } from 'react';
import { formatCurrency } from '../../utils/formatters.js';
import { buildBranchComparisonNarrative } from '../../utils/descriptiveReportStats.js';
import { stopsClosedDisplay, STOPS_CLOSED_TOOLTIP } from '../../utils/stopsClosed.js';
import { EmptyState } from '../shared/EmptyState';
import { InfoTip } from '../shared/InfoTip.jsx';
import { RowActionMenu } from '../shared/RowActionMenu';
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

function MetricStack({ primary, secondary = null, strong = false, muted = false }) {
  return (
    <div className={`bm-reports-metric${muted ? ' is-empty' : ''}`} title={secondary || undefined}>
      <span className={`bm-reports-metric__primary${strong ? ' is-strong' : ''}${muted ? ' muted' : ''}`}>
        {primary}
      </span>
      {secondary ? <span className="muted bm-reports-metric__sub">{secondary}</span> : null}
    </div>
  );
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
    if (!row.hasData || !ready) {
      return <MetricStack primary={NO_DATA} muted />;
    }
    return readyValue;
  };

  const totalsStops = stopsClosedDisplay(totals);

  const comparisonNarrative = buildBranchComparisonNarrative({ rows, totals });

  return (
    <ReportCard
      title={(
        <span className="bm-reports-section-title">
          Branch Comparison
          <InfoTip label="About Branch Comparison" text={TIP.comparison} />
        </span>
      )}
    >
      <DescriptiveCallout
        text={comparisonNarrative}
        empty={!rows.some((r) => !r.isUnassigned && r.hasData)}
      />
      {!sortedRows.length ? (
        <EmptyState title="No branches" description="No branch rows are available for this range." />
      ) : (
        <div className="corvex-table-wrapper bm-reports-table-wrap" role="region" aria-label="Branch comparison table" tabIndex={0}>
            <table className="corvex-table bm-reports-comparison-table">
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
                  <th className="table-actions" title="Actions" aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {sortedRows.map((r) => {
                  const stops = stopsClosedDisplay(r);
                  const key = r.isUnassigned ? 'unassigned' : r.branchId;
                  return (
                    <tr key={key}>
                      <td className="col-branch">
                        <span className="bm-reports-branch-name">{r.branchName}</span>
                      </td>
                      <td className="is-numeric">
                        {cellMetric(
                          r,
                          r.expected > 0 || r.collected > 0,
                          (
                            <MetricStack
                              primary={pctOrNoData(r.cashReceivedPct)}
                              secondary={`${formatCurrency(r.collected)} of ${formatCurrency(r.expected)} expected`}
                            />
                          ),
                        )}
                      </td>
                      <td className="is-numeric">
                        {cellMetric(
                          r,
                          r.portfolio > 0 || r.overdueAmount > 0,
                          (
                            <MetricStack
                              primary={formatCurrency(r.overdueAmount)}
                              secondary={`${r.overdueAccounts} account${r.overdueAccounts === 1 ? '' : 's'}`}
                            />
                          ),
                        )}
                      </td>
                      <td className="is-numeric">
                        {cellMetric(
                          r,
                          r.portfolio > 0,
                          (
                            <MetricStack
                              primary={pctOrNoData(r.parPct)}
                              secondary={`Portfolio ${formatCurrency(r.portfolio)}`}
                            />
                          ),
                        )}
                      </td>
                      <td className="is-numeric">
                        {cellMetric(r, true, <MetricStack primary={String(r.activeAccounts || 0)} />)}
                      </td>
                      <td className="is-numeric">
                        {cellMetric(
                          r,
                          true,
                          <MetricStack primary={`${r.collectors || 0} / ${r.salesAgents || 0}`} />,
                        )}
                      </td>
                      <td className="is-numeric">
                        {cellMetric(
                          r,
                          r.stopsAssigned > 0,
                          <MetricStack primary={stops.value} secondary={stops.sub} />,
                        )}
                      </td>
                      <td className="is-numeric">
                        {cellMetric(
                          r,
                          r.confirmedSales > 0 || r.hasData,
                          <MetricStack primary={formatCurrency(r.confirmedSales || 0)} />,
                        )}
                      </td>
                      <td className="table-actions">
                        {!r.isUnassigned && r.branchId ? (
                          <RowActionMenu
                            label={`Actions for ${r.branchName}`}
                            items={[
                              {
                                key: 'view',
                                label: 'View branch',
                                onSelect: () => onViewBranch?.(String(r.branchId)),
                              },
                            ]}
                          />
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td className="col-branch">
                    <span className="bm-reports-branch-name is-strong">Total</span>
                  </td>
                  <td className="is-numeric">
                    <MetricStack
                      strong
                      primary={pctOrNoData(totals.cashReceivedPct)}
                      secondary={`${formatCurrency(totals.collected || 0)} of ${formatCurrency(totals.expected || 0)} expected`}
                    />
                  </td>
                  <td className="is-numeric">
                    <MetricStack
                      strong
                      primary={formatCurrency(totals.overdueAmount || 0)}
                      secondary={`${totals.overdueAccounts || 0} accounts`}
                    />
                  </td>
                  <td className="is-numeric">
                    <MetricStack
                      strong
                      primary={pctOrNoData(totals.parPct)}
                      secondary={`Portfolio ${formatCurrency(totals.portfolio || 0)}`}
                    />
                  </td>
                  <td className="is-numeric">
                    <MetricStack strong primary={String(totals.activeAccounts || 0)} />
                  </td>
                  <td className="is-numeric">
                    <MetricStack strong primary={`${totals.collectors || 0} / ${totals.salesAgents || 0}`} />
                  </td>
                  <td className="is-numeric">
                    <MetricStack strong primary={totalsStops.value} secondary={totalsStops.sub} />
                  </td>
                  <td className="is-numeric">
                    <MetricStack strong primary={formatCurrency(totals.confirmedSales || 0)} />
                  </td>
                  <td className="table-actions" />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
    </ReportCard>
  );
}
