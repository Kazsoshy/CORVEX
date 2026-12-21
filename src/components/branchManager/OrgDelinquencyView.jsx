import { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime } from '../../utils/formatters.js';
import { formatCustomerDisplayId } from '../../utils/customerDisplay.js';
import {
  branchConcentration,
  buildAgingChartNarrative,
  buildDelinquencyNarrative,
} from '../../utils/descriptiveReportStats.js';
import { InfoTip } from '../shared/InfoTip.jsx';
import { RowActionMenu } from '../shared/RowActionMenu.jsx';
import { Pagination } from '../shared/Pagination.jsx';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { StatusBadge } from '../StatusBadge';
import { getCreditHistory } from '../../api/reportsService.js';
import { getFieldActivityReports } from '../../api/branchManagerService.js';
import {
  ChartEmpty,
  DescriptiveCallout,
  GrowthCell,
  ReportCard,
  SortTh,
  TrendText,
  formatAxisShort,
  sortRows,
} from './ReportsShared.jsx';
import './OrgSalesView.css';

const AGING_FILTERS = [
  { key: 'all', label: 'All overdue' },
  { key: 'long', label: 'Long overdue (61+)' },
  { key: 'severe', label: 'Severe (90+)' },
  { key: '61-90', label: '61–90 days' },
  { key: '90+', label: '90+ days' },
];

function overdueStatusLabel(indicator, daysOverdue) {
  if (indicator === 'severe' || Number(daysOverdue) >= 90) return 'Severe overdue';
  if (indicator === 'long' || Number(daysOverdue) >= 61) return 'Long overdue';
  if (indicator === 'watch' || Number(daysOverdue) >= 31) return 'Needs attention';
  return 'Overdue';
}

/**
 * Field outcomes that explain a payment delay. Same set the report uses to pick the overdue reason
 * (backend loadOverdueExplanations), so the history below lists the records behind that reason.
 */
const DELAY_ACTIVITY_TYPES = new Set([
  'No Payment',
  'Payment Dispute',
  'Customer Refused',
  'Customer Not Available',
  'Customer Unavailable',
  'Promise to Pay',
  'Partial Collection',
  'Partial',
]);

const FOLLOW_UP_STATUS_LABELS = {
  open: 'Open',
  kept: 'Promise kept',
  broken: 'Promise broken',
  resolved: 'Resolved',
};

function OverdueAccountInspectDrawer({ account, onClose, onViewCustomer }) {
  const [payments, setPayments] = useState(null);
  const [error, setError] = useState('');
  const [delays, setDelays] = useState(null);
  const [delaysError, setDelaysError] = useState('');

  useEffect(() => {
    if (!account?.customerId) return undefined;
    let active = true;
    getFieldActivityReports({ customer_id: account.customerId, scope: 'all', limit: 100 })
      .then((res) => {
        if (!active) return;
        if (res.success) {
          const rows = (Array.isArray(res.data) ? res.data : [])
            .filter((r) => DELAY_ACTIVITY_TYPES.has(String(r.activity_type || '').trim()))
            .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
          setDelays(rows);
          setDelaysError('');
        } else {
          setDelays([]);
          setDelaysError(res.message || 'Could not load the delay history.');
        }
      })
      .catch(() => {
        if (!active) return;
        setDelays([]);
        setDelaysError('Could not load the delay history.');
      });
    return () => { active = false; };
  }, [account?.customerId]);

  useEffect(() => {
    if (!account?.customerId) return undefined;
    let active = true;
    getCreditHistory({ customer_id: account.customerId, limit: 12 })
      .then((res) => {
        if (!active) return;
        if (res.success) {
          setPayments(Array.isArray(res.data) ? res.data : []);
          setError('');
        } else {
          setPayments([]);
          setError(res.message || 'Could not load payment history.');
        }
      })
      .catch(() => {
        if (!active) return;
        setPayments([]);
        setError('Could not load payment history.');
      });
    return () => { active = false; };
  }, [account?.customerId]);

  if (!account) return null;
  const loading = payments == null;

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="overdue-inspect-title" onClick={onClose}>
      <div
        className="modal-content"
        style={{ maxWidth: 720, maxHeight: 'calc(100vh - 48px)', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-col md:flex-row justify-between gap-3 items-start md:items-center mb-3">
          <div>
            <h3 id="overdue-inspect-title" style={{ margin: 0 }}>{account.customerName}</h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
              {account.branchName || '—'} · {account.territory || '—'}
            </p>
          </div>
          <StatusBadge status={overdueStatusLabel(account.statusIndicator, account.daysOverdue)} />
        </div>

        <dl className="account-detail-grid two-up" style={{ marginBottom: 16 }}>
          <div>
            <dt className="muted">Customer ID</dt>
            <dd style={{ margin: 0 }} className="customer-detail-mono">
              {formatCustomerDisplayId({ customer_code: account.customerCode })}
            </dd>
          </div>
          <div>
            <dt className="muted">Payment due</dt>
            <dd style={{ margin: 0 }}>
              {account.earliestDue ? formatDisplayDate(account.earliestDue) : '—'}
            </dd>
          </div>
          <div>
            <dt className="muted">Outstanding</dt>
            <dd style={{ margin: 0 }}>{formatCurrency(account.outstanding)}</dd>
          </div>
          <div>
            <dt className="muted">Overdue duration</dt>
            <dd style={{ margin: 0 }}>{account.daysOverdue}d · {account.bucket}</dd>
          </div>
          <div>
            <dt className="muted">Sales Agent</dt>
            <dd style={{ margin: 0 }}>{account.salesAgentName || '—'}</dd>
          </div>
          <div>
            <dt className="muted">Collector</dt>
            <dd style={{ margin: 0 }}>{account.collectorName || '—'}</dd>
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <dt className="muted">Overdue reason</dt>
            <dd style={{ margin: 0 }}>
              {account.overdueReason || 'No recorded explanation'}
              {account.overdueReasonDetail ? (
                <div className="muted" style={{ fontSize: '0.8rem', marginTop: 4 }}>{account.overdueReasonDetail}</div>
              ) : null}
              {account.overdueReasonRecordedAt ? (
                <div className="muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
                  Recorded {formatDisplayDateTime(account.overdueReasonRecordedAt)}
                </div>
              ) : null}
            </dd>
          </div>
          <div>
            <dt className="muted">Last payment</dt>
            <dd style={{ margin: 0 }}>
              {account.lastPaymentDate ? formatDisplayDate(account.lastPaymentDate) : 'No payment'}
            </dd>
          </div>
        </dl>

        <h4 style={{ margin: '0 0 8px', fontSize: '0.95rem' }}>Delay history</h4>
        <p className="muted" style={{ margin: '0 0 8px', fontSize: '0.8rem' }}>
          Field reports on this customer that explain missed or late payments, newest first.
        </p>
        {delays == null ? (
          <LoadingState message="Loading delay history…" />
        ) : delaysError ? (
          <p className="muted">{delaysError}</p>
        ) : !delays.length ? (
          <EmptyState compact title="No delay reports" description="No collector has reported a reason for this account yet." />
        ) : (
          <div className="corvex-table-wrapper" style={{ marginBottom: 16 }}>
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Reported</th>
                  <th>Outcome</th>
                  <th>Promise</th>
                  <th>Follow-up</th>
                  <th>Reported by</th>
                </tr>
              </thead>
              <tbody>
                {delays.map((d) => (
                  <tr key={d.report_id}>
                    <td>{d.created_at ? formatDisplayDate(d.created_at) : '-'}</td>
                    <td>
                      {d.activity_type}
                      {d.remarks ? (
                        <div className="muted" style={{ fontSize: '0.75rem', maxWidth: 260 }}>{d.remarks}</div>
                      ) : null}
                    </td>
                    <td>
                      {d.promise_date ? formatDisplayDate(d.promise_date) : '-'}
                      {d.promised_amount != null ? (
                        <div className="muted" style={{ fontSize: '0.75rem' }}>{formatCurrency(d.promised_amount)}</div>
                      ) : null}
                    </td>
                    <td>{FOLLOW_UP_STATUS_LABELS[d.follow_up_status] || '-'}</td>
                    <td>{d.collector_name || d.staff_name || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <h4 style={{ margin: '0 0 8px', fontSize: '0.95rem' }}>Payment history</h4>
        {loading ? (
          <LoadingState message="Loading payments…" />
        ) : error ? (
          <p className="muted">{error}</p>
        ) : !payments.length ? (
          <EmptyState title="No payments on file" description="No credit history rows for this customer yet." />
        ) : (
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Amount</th>
                  <th>Method</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {payments.map((p) => (
                  <tr key={p.credit_history_id || p.id || `${p.transaction_date}-${p.payment_amount}`}>
                    <td>{formatDisplayDate(p.transaction_date || p.payment_date)}</td>
                    <td>{formatCurrency(p.payment_amount ?? p.amount)}</td>
                    <td>{p.payment_method || p.method || '—'}</td>
                    <td>{p.status || p.payment_status || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex justify-end gap-2" style={{ marginTop: 16 }}>
          <button type="button" className="button secondary" onClick={onClose}>Close</button>
          <button
            type="button"
            className="button"
            onClick={() => {
              onViewCustomer?.(account.customerId);
              onClose();
            }}
          >
            Open customer record
          </button>
        </div>
      </div>
    </div>
  );
}

const NO_DATA = 'No data';
const NAVY = '#153450';
const RED = '#dc2626';
const AMBER = '#f59e0b';
const SLATE = '#6C8AA6';
const UNASSIGNED = '#cbd5e1';
const BRANCH_COLORS = [RED, AMBER, SLATE, '#94a3b8', '#b91c1c', '#0f766e'];

const GETTERS = {
  name: (r) => r.branchName,
  overdue: (r) => r.overdueAmount,
  accounts: (r) => r.overdueAccounts,
  portfolio: (r) => r.portfolio,
  par: (r) => r.parPct,
  growth: (r) => r.trend?.pct ?? null,
};

function pctText(value, digits = 1) {
  return `${Number(value).toFixed(digits)}%`;
}

function OsvCallout({ title, text, tone = 'blue' }) {
  return (
    <div className={`osv-callout analysis-box analysis-box-${tone}`} role="note">
      <strong>{title}</strong>
      <p>{text}</p>
    </div>
  );
}

function ShareBar({ segments, label }) {
  const total = segments.reduce((s, seg) => s + seg.value, 0);
  if (total <= 0) return null;
  return (
    <div className="osv-stack" role="img" aria-label={label}>
      {segments.filter((seg) => seg.value > 0).map((seg) => (
        <div
          key={seg.key}
          className="osv-stack__seg"
          title={`${seg.name}: ${pctText((seg.value / total) * 100)}`}
          style={{ width: `${(seg.value / total) * 100}%`, background: seg.color }}
        />
      ))}
    </div>
  );
}

function RelativeBar({ pct }) {
  if (pct == null) return <span className="muted">—</span>;
  return (
    <div className="osv-relbar">
      <div className="osv-relbar__track">
        <div className="osv-relbar__fill" style={{ width: `${Math.min(100, Math.max(0, pct))}%`, background: RED }} />
      </div>
      <span className="osv-relbar__value">{Math.round(pct)}%</span>
    </div>
  );
}

/** PAR is shown only when there is a portfolio; otherwise "No data", never 0%. */
export function parText(parPct, portfolio) {
  return parPct != null && Number(portfolio) > 0 ? `${parPct}%` : NO_DATA;
}

/**
 * Operating Manager, "All branches" Delinquency: org KPIs, aging and by-branch charts, and one row per branch.
 * Installment invoices only, as of the range end. Branch rows add up to the org total.
 */
export function OrgDelinquencyView({ data, onViewBranch }) {
  const [sortKey, setSortKey] = useState('overdue');
  const [sortDir, setSortDir] = useState('desc');
  const byBranchRows = data?.byBranch?.rows;
  const rows = useMemo(() => byBranchRows || [], [byBranchRows]);
  const totals = data?.byBranch?.totals || {};
  const summary = data?.summary || {};
  // KPI strip: current overdue exposure (as of today); falls back to the org totals of the range end
  const exposure = data?.pointInTime || { ...totals, asOf: data?.asOf };
  const aging = useMemo(() => data?.aging || [], [data?.aging]);
  const agingAllZero = aging.every((a) => !a.amount);

  const toggleSort = (key) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(key); setSortDir(key === 'name' ? 'asc' : 'desc'); }
  };

  const sortedRows = useMemo(() => {
    const named = rows.filter((r) => !r.isUnassigned);
    return [...sortRows(named, sortKey, sortDir, GETTERS), ...rows.filter((r) => r.isUnassigned)];
  }, [rows, sortKey, sortDir]);

  const colorByBranch = useMemo(() => {
    const map = new Map();
    let i = 0;
    for (const r of rows) {
      if (r.isUnassigned) continue;
      map.set(String(r.branchId), BRANCH_COLORS[i % BRANCH_COLORS.length]);
      i += 1;
    }
    return map;
  }, [rows]);

  const totalOverdue = Number(totals.overdueAmount) || 0;
  const leaderOverdue = rows
    .filter((r) => !r.isUnassigned)
    .reduce((m, r) => Math.max(m, Number(r.overdueAmount) || 0), 0);

  const exposureAmount = Number(exposure.overdueAmount) || 0;
  const exposureAccounts = Number(exposure.overdueAccounts) || 0;
  const exposurePortfolio = Number(exposure.portfolio) || 0;
  const exposurePar = exposure.parPct != null && exposurePortfolio > 0 ? Number(exposure.parPct) : null;
  const avgPerOverdue = exposureAccounts > 0 ? exposureAmount / exposureAccounts : null;

  const agingTotal = aging.reduce((s, a) => s + (Number(a.amount) || 0), 0);
  const largestBucket = useMemo(() => {
    const active = aging.filter((a) => (Number(a.amount) || 0) > 0);
    if (!active.length) return null;
    return active.reduce((best, cur) => ((Number(cur.amount) || 0) > (Number(best.amount) || 0) ? cur : best), active[0]);
  }, [aging]);
  const severeAmount = aging
    .filter((a) => ['61-90', '90+'].includes(String(a.bucket || '').trim()))
    .reduce((s, a) => s + (Number(a.amount) || 0), 0);
  const severeShare = agingTotal > 0 ? (severeAmount / agingTotal) * 100 : 0;

  const concentration = branchConcentration(rows, { valueKey: 'overdueAmount' });
  const parBranches = useMemo(
    () => rows
      .filter((r) => !r.isUnassigned && Number(r.portfolio) > 0 && r.parPct != null)
      .sort((a, b) => Number(b.parPct) - Number(a.parPct)),
    [rows],
  );
  const highestPar = parBranches[0] || null;
  const lowestPar = parBranches.length > 1 ? parBranches[parBranches.length - 1] : null;

  const narrative = buildDelinquencyNarrative({
    summary,
    pointInTime: exposure,
    byBranchRows: rows,
    aging,
    isOrg: true,
  });

  return (
    <div className="osv-root">
      <ReportCard>
        <div className="osv-kpis">
          <div className="osv-kpi">
            <span className="osv-kpi__label">Overdue exposure</span>
            <strong className="osv-kpi__value">{formatCurrency(exposureAmount)}</strong>
            {exposurePar != null ? (
              <div
                className="osv-bar"
                role="progressbar"
                aria-label="Portfolio at risk percentage"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(Math.min(100, Math.max(0, exposurePar)))}
              >
                <div className="osv-bar__fill" style={{ width: `${Math.min(100, Math.max(0, exposurePar))}%`, background: RED }} />
              </div>
            ) : null}
            <span className="osv-kpi__sub">as of today</span>
            {avgPerOverdue != null ? (
              <span className="osv-kpi__sub">
                Avg per account <strong className="osv-kpi__inline">{formatCurrency(avgPerOverdue)}</strong>
              </span>
            ) : null}
          </div>

          <div className="osv-kpi">
            <span className="osv-kpi__label">Overdue accounts</span>
            <strong className="osv-kpi__value">{String(exposureAccounts)}</strong>
            <span className="osv-kpi__sub">
              {exposureAccounts === 0 ? 'No overdue accounts' : 'Installment accounts past due'}
            </span>
          </div>

          <div className="osv-kpi">
            <span className="osv-kpi__label">
              PAR %
              <InfoTip
                label="About PAR %"
                text="Portfolio at risk: total overdue balance divided by the active installment portfolio."
              />
            </span>
            <strong className="osv-kpi__value">{parText(exposure.parPct, exposure.portfolio)}</strong>
            <span className="osv-kpi__sub">overdue ÷ portfolio of {formatCurrency(exposurePortfolio)}</span>
          </div>

          <div className="osv-kpi">
            <span className="osv-kpi__label">
              Avg / max DPD
              <InfoTip
                placement="end"
                label="About days past due"
                text="Average and maximum days past due across overdue installment accounts as of the range end."
              />
            </span>
            <strong className="osv-kpi__value">
              {summary.avgDpd != null
                ? `${summary.avgDpd} / ${summary.maxDpd ?? '—'} days`
                : NO_DATA}
            </strong>
            <span className="osv-kpi__sub"><TrendText trend={summary.trend} invert /></span>
          </div>
        </div>

        <p className="muted osv-footnote">
          Exposure, accounts and PAR are as of today ({formatDisplayDate(exposure.asOf || data?.asOf)}).
          Trend, aging and the by-branch table are as of {formatDisplayDate(data?.asOf)} · installment invoices only · Spot Cash and cancelled excluded
        </p>
        <DescriptiveCallout text={narrative} />
      </ReportCard>

      <div className="osv-callouts">
        {exposurePar != null ? (
          <OsvCallout
            title={exposurePar >= 25 ? 'High portfolio at risk' : exposurePar >= 10 ? 'Moderate portfolio at risk' : 'Low portfolio at risk'}
            text={`${pctText(exposurePar)} of the ${formatCurrency(exposurePortfolio)} installment portfolio is overdue (${formatCurrency(exposureAmount)} across ${exposureAccounts} ${exposureAccounts === 1 ? 'account' : 'accounts'}).`}
            tone={exposurePar >= 10 ? 'amber' : 'blue'}
          />
        ) : null}
        {agingTotal > 0 ? (
          <OsvCallout
            title={severeAmount > 0 ? 'Severe aging (61+ days)' : 'Early-stage delinquency'}
            text={severeAmount > 0
              ? `${formatCurrency(severeAmount)} (${pctText(severeShare)}) sits in 61+ day buckets, where recovery risk is highest.`
              : `No overdue balance is past 60 days. All ${formatCurrency(agingTotal)} is in early aging buckets.`}
            tone={severeAmount > 0 ? 'amber' : 'blue'}
          />
        ) : null}
      </div>

      <div className="osv-row">
        <ReportCard title="Overdue aging">
          {agingAllZero ? (
            <ChartEmpty />
          ) : (
            <>
              <div style={{ width: '100%', height: 250 }}>
                <ResponsiveContainer>
                  <BarChart data={aging} margin={{ top: 22, left: 4, right: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(21, 52, 80, 0.12)" />
                    <XAxis dataKey="bucket" tick={{ fontSize: 12 }} tickLine={false} />
                    <YAxis
                      tick={{ fontSize: 11 }}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={formatAxisShort}
                      domain={[0, 'auto']}
                      allowDecimals={false}
                      width={56}
                    />
                    <Tooltip
                      formatter={(v, _n, props) => {
                        const share = props?.payload?.sharePct;
                        const count = props?.payload?.accountCount;
                        return [
                          `${formatCurrency(v)}${share != null ? ` (${share}%)` : ''}${count != null ? ` · ${count} acct` : ''}`,
                          'Overdue',
                        ];
                      }}
                    />
                    <Bar dataKey="amount" name="Overdue amount" maxBarSize={56} radius={[4, 4, 0, 0]}>
                      {aging.map((a, i) => (
                        <Cell
                          key={a.bucket || i}
                          fill={largestBucket && a.bucket === largestBucket.bucket ? RED : NAVY}
                        />
                      ))}
                      <LabelList
                        dataKey="amount"
                        position="top"
                        offset={6}
                        formatter={(v) => (Number(v) > 0 ? formatAxisShort(v) : '–')}
                        style={{ fontSize: 11, fill: '#334155' }}
                      />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <p className="muted osv-footnote">
                Red marks the largest overdue bucket. A dash marks a bucket with ₱0 overdue.
              </p>
            </>
          )}
          <DescriptiveCallout
            text={buildAgingChartNarrative({ aging })}
            empty={agingAllZero}
          />
        </ReportCard>

        <ReportCard title="Aging breakdown">
          <dl className="osv-dl">
            <dt>Total overdue (as of range end)</dt>
            <dd>{formatCurrency(agingTotal)}</dd>
            <dt>Largest bucket</dt>
            <dd>
              {largestBucket
                ? `${largestBucket.bucket} · ${pctText(agingTotal > 0 ? ((Number(largestBucket.amount) || 0) / agingTotal) * 100 : 0)}`
                : NO_DATA}
            </dd>
            {aging.map((a) => {
              const amt = Number(a.amount) || 0;
              const share = agingTotal > 0 ? (amt / agingTotal) * 100 : 0;
              return (
                <div key={a.bucket} style={{ display: 'contents' }}>
                  <dt>{a.bucket} days</dt>
                  <dd>{amt > 0 ? `${formatCurrency(amt)} (${pctText(share)})` : '₱0.00'}</dd>
                </div>
              );
            })}
            <dt>61+ days share</dt>
            <dd>{agingTotal > 0 ? pctText(severeShare) : NO_DATA}</dd>
          </dl>
        </ReportCard>
      </div>

      <ReportCard title="Overdue by branch">
        {rows.length ? (
          <ShareBar
            label={`Share of overdue balance by branch: ${sortedRows
              .filter((r) => Number(r.overdueAmount) > 0)
              .map((r) => `${r.branchName} ${pctText(totalOverdue > 0 ? ((Number(r.overdueAmount) || 0) / totalOverdue) * 100 : 0)}`)
              .join(', ')}`}
            segments={sortedRows.map((r) => ({
              key: r.isUnassigned ? 'unassigned' : String(r.branchId),
              name: r.branchName,
              value: Number(r.overdueAmount) || 0,
              color: r.isUnassigned ? UNASSIGNED : colorByBranch.get(String(r.branchId)) || SLATE,
            }))}
          />
        ) : null}
        <div className="corvex-table-wrapper osv-table-wrap">
          <table className="corvex-table">
            <thead>
              <tr>
                <SortTh label="Branch" active={sortKey === 'name'} dir={sortDir} onClick={() => toggleSort('name')} />
                <SortTh label="Overdue amount" align="right" active={sortKey === 'overdue'} dir={sortDir} onClick={() => toggleSort('overdue')} />
                <SortTh label="Accounts" align="right" active={sortKey === 'accounts'} dir={sortDir} onClick={() => toggleSort('accounts')} />
                <SortTh label="Portfolio" align="right" active={sortKey === 'portfolio'} dir={sortDir} onClick={() => toggleSort('portfolio')} />
                <SortTh label="PAR %" align="right" active={sortKey === 'par'} dir={sortDir} onClick={() => toggleSort('par')} />
                <SortTh
                  label="Overdue vs previous"
                  align="right"
                  active={sortKey === 'growth'}
                  dir={sortDir}
                  onClick={() => toggleSort('growth')}
                  info={<InfoTip placement="end" label="About overdue vs previous" text="Compares each branch's overdue balance against its own previous period; a rise is shown in red." />}
                />
                <th style={{ textAlign: 'right' }}>
                  Share
                  <InfoTip placement="end" label="About overdue share" text="Each branch's percentage of total overdue balance." />
                </th>
                <th>
                  Relative to leader
                  <InfoTip placement="end" label="About relative to leader" text="Compares each branch's overdue balance against the highest-overdue branch." />
                </th>
                <th style={{ textAlign: 'right' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {sortedRows.map((r) => {
                const amt = Number(r.overdueAmount) || 0;
                const share = totalOverdue > 0 && r.portfolio > 0 ? (amt / totalOverdue) * 100 : null;
                const relative = leaderOverdue > 0 && r.portfolio > 0 && !r.isUnassigned ? (amt / leaderOverdue) * 100 : null;
                const swatch = r.isUnassigned ? UNASSIGNED : colorByBranch.get(String(r.branchId)) || SLATE;
                return (
                  <tr key={r.isUnassigned ? 'unassigned' : r.branchId}>
                    <td>
                      <span className="osv-swatch" style={{ background: swatch }} aria-hidden="true" />
                      <strong>{r.branchName}</strong>
                      {r.status && r.status !== 'Active' ? <span className="muted"> (deactivated)</span> : null}
                    </td>
                    {r.portfolio > 0 ? (
                      <>
                        <td style={{ textAlign: 'right' }}>{formatCurrency(r.overdueAmount)}</td>
                        <td style={{ textAlign: 'right' }}>{r.overdueAccounts}</td>
                        <td style={{ textAlign: 'right' }}>{formatCurrency(r.portfolio)}</td>
                        <td style={{ textAlign: 'right' }}>{parText(r.parPct, r.portfolio)}</td>
                        <GrowthCell trend={r.trend} invert />
                        <td style={{ textAlign: 'right' }}>{share != null ? pctText(share) : '—'}</td>
                        <td><RelativeBar pct={relative} /></td>
                      </>
                    ) : (
                      <>
                        <td colSpan={5} className="muted" style={{ textAlign: 'right' }}>{NO_DATA}</td>
                        <td className="muted" style={{ textAlign: 'right' }}>—</td>
                        <td className="muted">—</td>
                      </>
                    )}
                    <td className="table-actions" style={{ textAlign: 'right' }}>
                      {r.isUnassigned ? null : (
                        <button
                          type="button"
                          className="button ghost"
                          style={{ padding: 0, height: 'auto', fontSize: '0.85rem', textDecoration: 'underline' }}
                          aria-label={`View branch ${r.branchName}`}
                          onClick={() => onViewBranch?.(String(r.branchId))}
                          disabled={r.status !== 'Active'}
                          title={r.status !== 'Active' ? 'Deactivated branches cannot be selected' : undefined}
                        >
                          View branch →
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td><strong>Total</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{formatCurrency(totals.overdueAmount || 0)}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{totals.overdueAccounts || 0}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{formatCurrency(totals.portfolio || 0)}</strong></td>
                <td style={{ textAlign: 'right' }}><strong>{parText(totals.parPct, totals.portfolio)}</strong></td>
                <GrowthCell trend={totals.trend} invert total />
                <td style={{ textAlign: 'right' }}><strong>{totalOverdue > 0 ? '100.0%' : NO_DATA}</strong></td>
                <td />
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="muted osv-footnote">
          Branch rows add up to the total. PAR is shown next to the portfolio it is measured against. Overdue vs
          previous compares each branch with its own previous period; a rise is shown in red. Long-overdue accounts
          for monitoring appear in the list below (filter by aging bucket as needed).
        </p>
      </ReportCard>

      <div className="osv-row osv-row--even">
        <ReportCard title="Branch concentration">
          {concentration ? (
            <>
              <dl className="osv-dl">
                <dt>Highest overdue branch</dt>
                <dd>{concentration.top.branchName} · {pctText(concentration.topShare * 100)}</dd>
                <dt>Gap to second branch</dt>
                <dd>{concentration.gap != null ? formatCurrency(concentration.gap) : 'No second branch'}</dd>
                <dt>
                  Concentration index
                  <InfoTip
                    label="About the concentration index"
                    text="Sum of each branch's squared share of overdue balance. It is 1 when one branch holds all overdue balance and falls toward 1 divided by the number of branches when overdue is even."
                  />
                </dt>
                <dd>{concentration.hhi.toFixed(2)}</dd>
                <dt>Even-split index</dt>
                <dd>{concentration.evenHhi.toFixed(2)}</dd>
              </dl>
              <DescriptiveCallout
                text={concentration.count === 1
                  ? `All overdue balance sits in one branch, ${concentration.top.branchName}.`
                  : `${concentration.top.branchName} holds ${pctText(concentration.topShare * 100)} of overdue balance, ${formatCurrency(concentration.gap)} more than ${concentration.second.branchName}. Concentration index ${concentration.hhi.toFixed(2)} (${concentration.evenHhi.toFixed(2)} would be perfectly even for ${concentration.count} branches).`}
              />
            </>
          ) : (
            <p className="muted osv-footnote">No overdue balance across branches in this period.</p>
          )}
        </ReportCard>

        <ReportCard title="PAR spread across branches">
          {highestPar ? (
            <>
              <dl className="osv-dl">
                <dt>Highest PAR</dt>
                <dd>{highestPar.branchName} · {highestPar.parPct}%</dd>
                <dt>Lowest PAR</dt>
                <dd>{lowestPar ? `${lowestPar.branchName} · ${lowestPar.parPct}%` : 'Only one branch with portfolio'}</dd>
                <dt>Spread</dt>
                <dd>{lowestPar ? `${(Number(highestPar.parPct) - Number(lowestPar.parPct)).toFixed(1)} pts` : '—'}</dd>
                <dt>Network PAR</dt>
                <dd>{parText(totals.parPct, totals.portfolio)}</dd>
              </dl>
              <DescriptiveCallout
                text={lowestPar
                  ? `${highestPar.branchName} (${highestPar.parPct}% PAR) is ${(Number(highestPar.parPct) - Number(lowestPar.parPct)).toFixed(1)} percentage points higher than ${lowestPar.branchName} (${lowestPar.parPct}% PAR).`
                  : `${highestPar.branchName} is the only branch with an active installment portfolio (${highestPar.parPct}% PAR).`}
                empty={Number(highestPar.parPct) >= 25}
              />
            </>
          ) : (
            <p className="muted osv-footnote">No active installment portfolio across branches.</p>
          )}
        </ReportCard>
      </div>
    </div>
  );
}

/**
 * Overdue accounts (customers) for the OM: server-paged (fixed page size) and server-sorted so every page
 * follows the same order, Branch column, one three-dot menu per row. Works for one branch or all branches;
 * the page-level Export downloads this same list in the same order.
 */
export function OrgDelinquencyAccounts({
  accounts,
  pagination,
  branchName,
  loading,
  sort = { key: 'days', dir: 'desc' },
  agingFilter = 'all',
  onAgingFilter,
  staffFilters = { collectorId: '', salesAgentId: '', reasonCode: '' },
  filterOptions = { collectors: [], agents: [], reasons: [] },
  onStaffFilter,
  onSort,
  onPage,
  onViewCustomer,
  onOpenDispatch,
  showBranchColumn = true,
}) {
  const [inspectAccount, setInspectAccount] = useState(null);
  const p = pagination || { page: 1, pageSize: 20, total: accounts?.length || 0, totalPages: 1 };
  const startRecord = p.total === 0 ? 0 : (p.page - 1) * p.pageSize + 1;
  const endRecord = Math.min(p.page * p.pageSize, p.total);
  const hasStaffFilters = Boolean(
    staffFilters?.collectorId || staffFilters?.salesAgentId || staffFilters?.reasonCode
  );
  const sortColumns = [
    ['name', 'Customer'],
    ...(showBranchColumn ? [['branch', 'Branch']] : []),
    ['sales_agent', 'Sales Agent'],
    ['collector', 'Collector'],
    ['outstanding', 'Outstanding', 'right'],
    ['days', 'Days overdue', 'right'],
  ];
  return (
    <ReportCard title="Long-overdue account monitoring">
      <p className="muted" style={{ margin: '0 0 8px', fontSize: '0.85rem' }}>
        Sales agent, collector, territory and overdue reason use current field records. Filter by aging or staff, then inspect an account for payment history. Status uses existing Days Past Due bands (long = 61+, severe = 90+).
      </p>
      <div className="segmented-control" role="group" aria-label="Overdue aging filter" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
        {AGING_FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={agingFilter === f.key ? 'segment active' : 'segment'}
            onClick={() => onAgingFilter?.(f.key)}
          >
            {f.label}
          </button>
        ))}
      </div>
      {onStaffFilter ? (
        <div
          className="form-grid form-grid--pair"
          style={{ marginBottom: 12, gap: 8 }}
          aria-label="Staff and reason filters"
        >
          <label className="field" style={{ margin: 0 }}>
            <span className="muted" style={{ fontSize: '0.78rem' }}>Sales Agent</span>
            <select
              value={staffFilters?.salesAgentId || ''}
              onChange={(e) => onStaffFilter?.({ salesAgentId: e.target.value })}
              aria-label="Filter by sales agent"
            >
              <option value="">All sales agents</option>
              {(filterOptions?.agents || []).map((opt) => (
                <option key={opt.id} value={opt.id}>{opt.name}</option>
              ))}
            </select>
          </label>
          <label className="field" style={{ margin: 0 }}>
            <span className="muted" style={{ fontSize: '0.78rem' }}>Collector</span>
            <select
              value={staffFilters?.collectorId || ''}
              onChange={(e) => onStaffFilter?.({ collectorId: e.target.value })}
              aria-label="Filter by collector"
            >
              <option value="">All collectors</option>
              {(filterOptions?.collectors || []).map((opt) => (
                <option key={opt.id} value={opt.id}>{opt.name}</option>
              ))}
            </select>
          </label>
          <label className="field" style={{ margin: 0 }}>
            <span className="muted" style={{ fontSize: '0.78rem' }}>Overdue reason</span>
            <select
              value={staffFilters?.reasonCode || ''}
              onChange={(e) => onStaffFilter?.({ reasonCode: e.target.value })}
              aria-label="Filter by overdue reason"
            >
              <option value="">All reasons</option>
              {(filterOptions?.reasons || []).map((opt) => (
                <option key={opt.code} value={opt.code}>{opt.label}</option>
              ))}
            </select>
          </label>
        </div>
      ) : null}
      {!accounts?.length ? (
        <EmptyState
          title="No overdue accounts"
          description={agingFilter !== 'all' || hasStaffFilters
            ? 'No accounts match these filters as of the range end.'
            : 'No installment accounts are overdue as of the range end.'}
        />
      ) : (
        <>
          <div
            className="corvex-table-wrapper"
            role="region"
            aria-label="Overdue accounts table"
            tabIndex={0}
            style={loading ? { opacity: 0.6 } : undefined}
            aria-busy={loading ? 'true' : undefined}
          >
            <table className="corvex-table">
              <thead>
                <tr>
                  {sortColumns.map(([key, label, align]) => (
                    <SortTh key={key} label={label} align={align} active={sort.key === key} dir={sort.dir} onClick={() => onSort?.(key)} />
                  ))}
                  <th>Due date</th>
                  <th>Status</th>
                  <SortTh label="Reason" active={sort.key === 'reason'} dir={sort.dir} onClick={() => onSort?.('reason')} />
                  <SortTh label="Last payment" active={sort.key === 'last_payment'} dir={sort.dir} onClick={() => onSort?.('last_payment')} />
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((r) => (
                  <tr key={r.customerId}>
                    <td>
                      <strong>{r.customerName}</strong>
                      <div className="muted customer-detail-mono" style={{ fontSize: '0.75rem' }}>
                        {formatCustomerDisplayId({ customer_code: r.customerCode })}
                      </div>
                    </td>
                    {showBranchColumn ? <td>{r.branchName || branchName || '—'}</td> : null}
                    <td>{r.salesAgentName || '—'}</td>
                    <td>{r.collectorName}</td>
                    <td style={{ textAlign: 'right' }}>{formatCurrency(r.outstanding)}</td>
                    <td style={{ textAlign: 'right' }}>{r.daysOverdue}</td>
                    <td>{r.earliestDue ? formatDisplayDate(r.earliestDue) : '—'}</td>
                    <td>
                      <StatusBadge status={overdueStatusLabel(r.statusIndicator, r.daysOverdue)} />
                      <div className="muted" style={{ fontSize: '0.75rem' }}>{r.bucket}</div>
                    </td>
                    <td>
                      <div>{r.overdueReason || 'No recorded explanation'}</div>
                      {r.overdueReasonDetail ? (
                        <div className="muted" style={{ fontSize: '0.75rem' }}>{r.overdueReasonDetail}</div>
                      ) : null}
                    </td>
                    <td>{r.lastPaymentDate ? formatDisplayDate(r.lastPaymentDate) : '—'}</td>
                    <td className="table-actions" style={{ textAlign: 'right' }}>
                      <RowActionMenu
                        label={`Actions for ${r.customerName}`}
                        items={[
                          { key: 'inspect', label: 'Inspect account', onSelect: () => setInspectAccount(r) },
                          { key: 'customer', label: 'View customer', onSelect: () => onViewCustomer?.(r.customerId) },
                          {
                            key: 'dispatch',
                            label: 'Open dispatch',
                            disabled: !r.collectorId,
                            title: r.collectorId ? undefined : 'No collector assigned',
                            onSelect: () => onOpenDispatch?.(r.collectorId),
                          },
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination
            currentPage={p.page}
            totalPages={p.totalPages}
            totalRecords={p.total}
            pageSize={p.pageSize}
            startRecord={startRecord}
            endRecord={endRecord}
            nextPage={() => onPage?.(Math.min(p.page + 1, p.totalPages))}
            prevPage={() => onPage?.(Math.max(p.page - 1, 1))}
            goToPage={(n) => onPage?.(Math.min(Math.max(1, Number(n) || 1), p.totalPages))}
          />
        </>
      )}
      <p className="muted osv-footnote" style={{ marginTop: 8 }}>
        Collector, territory and status are current values. Showing {startRecord}–{endRecord} of {p.total} records
        {agingFilter !== 'all' ? ` · filter ${AGING_FILTERS.find((f) => f.key === agingFilter)?.label || agingFilter}` : ''}.
      </p>
      {inspectAccount ? (
        <OverdueAccountInspectDrawer
          key={inspectAccount.customerId}
          account={inspectAccount}
          onClose={() => setInspectAccount(null)}
          onViewCustomer={onViewCustomer}
        />
      ) : null}
    </ReportCard>
  );
}
