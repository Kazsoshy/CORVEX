import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import { usePagination } from '../../hooks/usePagination.js';
import { EmptyState } from '../shared/EmptyState.jsx';
import { InfoTip } from '../shared/InfoTip.jsx';
import { Pagination } from '../shared/Pagination.jsx';
import { TrendText } from './ReportsShared.jsx';
import { OverdueAccountInspectDrawer } from './OrgDelinquencyView.jsx';
import './BranchCollectionReportView.css';

const BUCKET_COLORS = {
  '1-30': '#6C8AA6',
  '31-60': '#d97706',
  '61-90': '#dc2626',
  '90+': '#991b1b',
};

function bucketColor(bucket) {
  return BUCKET_COLORS[bucket] || '#153450';
}

function compactPeso(value) {
  const n = Number(value) || 0;
  if (n === 0) return '0';
  if (Math.abs(n) >= 1_000_000) return `₱${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (Math.abs(n) >= 1_000) return `₱${Math.round(n / 1_000)}k`;
  return `₱${Math.round(n)}`;
}

function compactWholePeso(value) {
  const n = Number(value) || 0;
  return `₱${Math.round(n).toLocaleString('en-PH')}`;
}

function formatPct(num, den, decimals = 1) {
  if (!den || den <= 0) return 0;
  return Number(((num / den) * 100).toFixed(decimals));
}

function bucketPillClass(bucket) {
  if (bucket === '90+' || bucket === '61-90') return 'bcr-pill bcr-pill--priority';
  if (bucket === '31-60') return 'bcr-pill bcr-pill--review';
  return 'bcr-pill bcr-pill--later';
}

function buildDelinquencyWhatHappened({ exposure, summary, aging, accounts }) {
  const items = [];
  const overdueAmt = Number(exposure?.overdueAmount) || 0;
  const overdueCount = Number(exposure?.overdueAccounts) || 0;
  const parPct = exposure?.parPct ?? summary?.parPct ?? 0;
  const portfolio = Number(exposure?.portfolio) || 0;

  if (overdueCount > 0) {
    const portText = portfolio > 0 ? ` (${parPct}% PAR of ${formatCurrency(portfolio)} portfolio)` : ` (${parPct}% PAR)`;
    items.push(
      `${formatCurrency(overdueAmt)} overdue across ${overdueCount} ${overdueCount === 1 ? 'account' : 'accounts'}${portText}.`
    );
  } else {
    items.push('No installment accounts are overdue as of this date.');
  }

  const trend = summary?.trend;
  if (trend && trend.direction && trend.label && trend.label !== 'No prior data') {
    items.push(`Delinquency trend: ${trend.label}.`);
  }

  const activeBuckets = aging.filter((b) => (Number(b.amount) || 0) > 0);
  if (activeBuckets.length > 0) {
    const topBucket = [...activeBuckets].sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0))[0];
    items.push(
      `Largest aging bucket: ${topBucket.bucket} days at ${formatCurrency(topBucket.amount)} (${topBucket.sharePct ?? 0}%, ${topBucket.accountCount || 0} ${(topBucket.accountCount || 0) === 1 ? 'account' : 'accounts'}).`
    );
  }

  const severeBuckets = aging.filter((b) => b.bucket === '61-90' || b.bucket === '90+');
  const severeAmt = severeBuckets.reduce((s, b) => s + (Number(b.amount) || 0), 0);
  const severeCount = severeBuckets.reduce((s, b) => s + (Number(b.accountCount) || 0), 0);
  if (severeCount > 0) {
    items.push(
      `${severeCount} ${severeCount === 1 ? 'account is' : 'accounts are'} 61+ days overdue, totaling ${formatCurrency(severeAmt)}.`
    );
  } else if (overdueCount > 0) {
    items.push('No overdue accounts have crossed 60 days past due.');
  }

  if (accounts.length > 0) {
    const largest = [...accounts].sort((a, b) => (Number(b.outstanding) || 0) - (Number(a.outstanding) || 0))[0];
    if (largest) {
      items.push(
        `Largest overdue account: ${largest.customerName} at ${formatCurrency(largest.outstanding)} (${largest.daysOverdue} days overdue${largest.collectorName && largest.collectorName !== '—' ? `, ${largest.collectorName}` : ''}).`
      );
    }
  }

  return items;
}

function buildDelinquencyWhatToDo({ aging, accounts, exposure, asOf }) {
  const actions = [];
  const totalExposure = accounts.reduce((s, a) => s + (Number(a.outstanding) || 0), 0) || Number(exposure?.overdueAmount) || 0;

  const severeBuckets = aging.filter((b) => b.bucket === '61-90' || b.bucket === '90+');
  const severeAmt = severeBuckets.reduce((s, b) => s + (Number(b.amount) || 0), 0);
  const severeCount = severeBuckets.reduce((s, b) => s + (Number(b.accountCount) || 0), 0);
  if (severeCount > 0) {
    actions.push({
      id: 'escalate-severe',
      level: 'priority',
      badge: 'Priority',
      title: `Escalate ${severeCount} severely overdue ${severeCount === 1 ? 'account' : 'accounts'}`,
      desc: `${formatCurrency(severeAmt)} is 61+ days past due. Prioritize supervisor follow-up or payment restructuring.`,
    });
  }

  const unassigned = accounts.filter(
    (a) => !a.collectorName || a.collectorName === '—' || String(a.collectorName).toLowerCase() === 'unassigned'
  );
  if (unassigned.length > 0) {
    actions.push({
      id: 'assign-unassigned',
      level: 'priority',
      badge: 'Priority',
      title: `Assign ${unassigned.length} unassigned overdue ${unassigned.length === 1 ? 'account' : 'accounts'}`,
      desc: "Accounts without an assigned collector won't appear on daily SAW collection routes.",
    });
  }

  if (accounts.length > 0 && totalExposure > 0) {
    const largest = [...accounts].sort((a, b) => (Number(b.outstanding) || 0) - (Number(a.outstanding) || 0))[0];
    const share = formatPct(Number(largest.outstanding) || 0, totalExposure, 1);
    if (share >= 25) {
      actions.push({
        id: 'top-account',
        level: 'priority',
        badge: 'Priority',
        title: `Prioritize ${largest.customerName} (${formatCurrency(largest.outstanding)})`,
        desc: `Represents ${share}% of overdue exposure at ${largest.daysOverdue} days past due.`,
      });
    }
  }

  const early = aging.find((b) => b.bucket === '1-30');
  if (early && (Number(early.accountCount) || 0) > 0) {
    actions.push({
      id: 'early-bucket',
      level: 'review',
      badge: 'Review',
      title: `Prevent ${early.accountCount} early-overdue ${early.accountCount === 1 ? 'account' : 'accounts'} from aging`,
      desc: `${formatCurrency(early.amount)} is 1–30 days past due. Prompt follow-up prevents accounts from rolling into 31–60 days.`,
    });
  }

  const byCollector = new Map();
  for (const a of accounts) {
    const name = a.collectorName && a.collectorName !== '—' ? a.collectorName : null;
    if (!name) continue;
    const prev = byCollector.get(name) || { name, amount: 0, count: 0 };
    prev.amount += Number(a.outstanding) || 0;
    prev.count += 1;
    byCollector.set(name, prev);
  }
  const collectorLoads = [...byCollector.values()].sort((a, b) => b.amount - a.amount);
  if (collectorLoads.length >= 2 && totalExposure > 0) {
    const topCol = collectorLoads[0];
    const share = formatPct(topCol.amount, totalExposure, 1);
    if (share >= 45) {
      actions.push({
        id: 'collector-load',
        level: 'review',
        badge: 'Review',
        title: `Review overdue load on ${topCol.name}`,
        desc: `Carries ${share}% of overdue exposure across ${topCol.count} ${topCol.count === 1 ? 'account' : 'accounts'}. Check route capacity.`,
      });
    }
  }

  const noPayments = accounts.filter((a) => !a.lastPaymentDate);
  if (noPayments.length > 0) {
    actions.push({
      id: 'no-payment-history',
      level: 'later',
      badge: 'Later',
      title: `Check ${noPayments.length} ${noPayments.length === 1 ? 'account' : 'accounts'} with no recorded payment`,
      desc: 'Confirm whether receipts are still pending encoding or if the customer needs a field visit.',
    });
  }

  if (!actions.length) {
    actions.push({
      id: 'portfolio-current',
      level: 'later',
      badge: 'Later',
      title: 'Portfolio is current',
      desc: `No installment accounts are overdue as of ${asOf ? formatDisplayDate(asOf) : 'today'}.`,
    });
  }

  return actions;
}

function AgingBarShape(props) {
  const { x, y, width, height, fill, payload } = props;
  const amount = Number(payload?.amount) || 0;
  if (amount <= 0) {
    const cx = x + width / 2;
    const cy = y - 4;
    return (
      <circle
        cx={cx}
        cy={cy}
        r={3.5}
        fill="#ffffff"
        stroke="#94a3b8"
        strokeWidth={1.6}
      />
    );
  }
  const r = Math.min(4, width / 2, height);
  return (
    <path
      d={`M${x},${y + height} L${x},${y + r} Q${x},${y} ${x + r},${y} L${x + width - r},${y} Q${x + width},${y} ${x + width},${y + r} L${x + width},${y + height} Z`}
      fill={fill}
    />
  );
}

function flagPill(flag) {
  return flag === 'severe'
    ? { className: 'bcr-pill bcr-pill--priority', label: 'Severe' }
    : { className: 'bcr-pill bcr-pill--review', label: 'Delinquent' };
}

/** Credit exposure for the branch plus customers flagged delinquent (61+ days past due). */
function CreditAnalysisCard({ analysis, onViewCustomer, onInspect }) {
  const exposure = analysis?.exposure || {};
  const flagged = analysis?.delinquent || {};
  const customers = flagged.customers || [];
  const delinquentCount = Number(flagged.delinquentAccounts) || 0;
  const severeCount = Number(flagged.severeAccounts) || 0;
  const utilization = exposure.utilizationPct;
  const hasLimit = Number(exposure.totalCreditLimit) > 0;

  return (
    <section className="bcr-card" aria-label="Credit analysis">
      <div className="bcr-card-head">
        <h3 className="bcr-card-title">
          Credit analysis
          <InfoTip
            label="About credit analysis"
            text={`Credit used is the outstanding balance against the credit limits on file. A customer is flagged Delinquent from ${flagged.thresholdDays ?? 61} days past due and Severe from ${flagged.severeDays ?? 90} days. These are the same bands as the overdue accounts list.`}
          />
        </h3>
        <span className="bcr-card-sub">Overdue as of today, installment accounts</span>
      </div>

      <div className="bcr-kpi-grid">
        <div className="bcr-kpi-cell">
          <span className="bcr-kpi-label">Credit limit on file</span>
          <span className="bcr-kpi-value">{formatCurrency(exposure.totalCreditLimit)}</span>
          <span className="bcr-kpi-meta">all customers in this scope</span>
        </div>
        <div className="bcr-kpi-cell">
          <span className="bcr-kpi-label">Credit used</span>
          <span className="bcr-kpi-value">{formatCurrency(exposure.creditUsed)}</span>
          {hasLimit && utilization != null ? (
            <div className="bcr-kpi-bar" title={`${utilization}% of the credit limit is in use`}>
              <div
                className="bcr-kpi-bar-fill"
                style={{
                  width: `${Math.min(100, Math.max(0, Number(utilization) || 0))}%`,
                  background: Number(utilization) > 100 ? '#b91c1c' : '#153450',
                }}
              />
            </div>
          ) : null}
          <span className="bcr-kpi-meta">
            {hasLimit && utilization != null ? `${utilization}% of limit` : 'no credit limit on file'}
          </span>
        </div>
        <div className="bcr-kpi-cell">
          <span className="bcr-kpi-label">Credit remaining</span>
          <span className="bcr-kpi-value">{formatCurrency(exposure.creditRemaining)}</span>
          <span className="bcr-kpi-meta">limit minus credit used</span>
        </div>
        <div className="bcr-kpi-cell">
          <span className="bcr-kpi-label">Flagged delinquent</span>
          <span
            className="bcr-kpi-value"
            style={{ color: severeCount > 0 ? '#b91c1c' : delinquentCount > 0 ? '#b45309' : '#047857' }}
          >
            {delinquentCount}
          </span>
          <span className="bcr-kpi-meta">
            {delinquentCount > 0
              ? `${severeCount} severe · ${formatCurrency(flagged.flaggedAmount)}${flagged.shareOfOverduePct != null ? ` (${flagged.shareOfOverduePct}% of overdue)` : ''}`
              : 'no account is 61+ days overdue'}
          </span>
        </div>
      </div>

      {!customers.length ? (
        <EmptyState
          title="No delinquent customers"
          description={`No installment account is ${flagged.thresholdDays ?? 61}+ days past due as of today.`}
        />
      ) : (
        <>
          <div className="bcr-table-scroll" role="region" aria-label="Flagged delinquent customers" tabIndex={0} style={{ marginTop: 12 }}>
            <table className="bcr-agents-table">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Flag</th>
                  <th>Days overdue</th>
                  <th>Overdue balance</th>
                  <th>Credit used / limit</th>
                  <th>Overdue reason</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {customers.map((c) => {
                  const pill = flagPill(c.flag);
                  return (
                    <tr key={c.customerId}>
                      <td>
                        <strong>{c.customerName}</strong>
                        {c.collectorName && c.collectorName !== '—' ? (
                          <div className="bcr-agent-rev-share">Collector: {c.collectorName}</div>
                        ) : null}
                      </td>
                      <td><span className={pill.className}>{pill.label}</span></td>
                      <td style={{ fontVariantNumeric: 'tabular-nums' }}>{c.daysOverdue}</td>
                      <td>{formatCurrency(c.outstanding)}</td>
                      <td>
                        {Number(c.creditLimit) > 0 ? (
                          <>
                            {formatCurrency(c.creditUsed)} / {formatCurrency(c.creditLimit)}
                            <div className="bcr-agent-rev-share" style={c.overLimit ? { color: '#b91c1c', fontWeight: 600 } : undefined}>
                              {c.overLimit ? `Over limit, ${c.utilizationPct}%` : `${c.utilizationPct}% used`}
                            </div>
                          </>
                        ) : (
                          <span className="muted">No credit limit on file</span>
                        )}
                      </td>
                      <td>{c.overdueReason || 'No recorded explanation'}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button
                          type="button"
                          className="bcr-link-btn"
                          style={{ marginRight: 10 }}
                          aria-label={`Credit profile for ${c.customerName}`}
                          onClick={() => onInspect(c)}
                        >
                          Credit profile
                        </button>
                        <button
                          type="button"
                          className="bcr-link-btn"
                          aria-label={`View customer ${c.customerName}`}
                          onClick={() => onViewCustomer && onViewCustomer(c.customerId)}
                        >
                          View customer
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {delinquentCount > customers.length ? (
            <p className="bcr-chart-footnote">
              Showing the {customers.length} longest overdue of {delinquentCount} flagged customers. The full list is in the overdue accounts table below.
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

export default function BranchDelinquencyReportView({
  data,
  canPickBranch: _canPickBranch = false,
  orgAccountsCard = null,
  onViewCustomer,
}) {
  const exposure = data?.pointInTime || data?.summary || {};
  const summary = data?.summary || {};
  const aging = data?.aging || [];
  const accounts = data?.accounts || data?.overdueAccounts || [];
  const [inspectAccount, setInspectAccount] = useState(null);
  const inspect = (row) => setInspectAccount(
    accounts.find((a) => String(a.customerId) === String(row.customerId)) || row
  );

  const overdueAmt = Number(exposure.overdueAmount) || 0;
  const overdueCount = Number(exposure.overdueAccounts) || 0;
  const parPct = exposure.parPct ?? summary.parPct ?? 0;
  const portfolio = Number(exposure.portfolio) || 0;
  const avgOverdue = overdueCount > 0 ? overdueAmt / overdueCount : 0;

  const whatHappened = useMemo(
    () => buildDelinquencyWhatHappened({ exposure, summary, aging, accounts }),
    [exposure, summary, aging, accounts]
  );

  const whatToDo = useMemo(
    () => buildDelinquencyWhatToDo({ aging, accounts, exposure, asOf: data?.asOf }),
    [aging, accounts, exposure, data?.asOf]
  );

  const agingChartData = useMemo(
    () => aging.map((b) => ({
      ...b,
      _label: (Number(b.amount) || 0) > 0 ? compactWholePeso(b.amount) : '',
    })),
    [aging]
  );

  const nonZeroAging = useMemo(
    () => aging.filter((b) => (Number(b.amount) || 0) > 0),
    [aging]
  );

  const agingTotal = useMemo(
    () => aging.reduce((s, b) => s + (Number(b.amount) || 0), 0),
    [aging]
  );

  const sortedAccounts = useMemo(
    () => [...accounts].sort((a, b) => (Number(b.outstanding) || 0) - (Number(a.outstanding) || 0)),
    [accounts]
  );

  const maxAccountAmt = useMemo(
    () => sortedAccounts.reduce((m, a) => Math.max(m, Number(a.outstanding) || 0), 0),
    [sortedAccounts]
  );

  const pageOverdue = usePagination(sortedAccounts, 10);

  return (
    <div className="bcr-root">
      {/* Top KPI Strip */}
      <section className="bcr-card" aria-label="Delinquency summary">
        <div className="bcr-kpi-grid">
          <div className="bcr-kpi-cell">
            <span className="bcr-kpi-label">
              Overdue exposure
              <InfoTip
                label="About overdue exposure"
                text="Total unpaid balance on overdue installment invoices as of today."
              />
            </span>
            <span className="bcr-kpi-value">{formatCurrency(overdueAmt)}</span>
            {portfolio > 0 ? (
              <div className="bcr-kpi-bar" title={`PAR ${parPct}% of ${formatCurrency(portfolio)} portfolio`}>
                <div
                  className="bcr-kpi-bar-fill"
                  style={{
                    width: `${Math.min(100, Math.max(0, Number(parPct) || 0))}%`,
                    background: Number(parPct) >= 20 ? '#b91c1c' : '#153450',
                  }}
                />
              </div>
            ) : null}
            <span className="bcr-kpi-meta">
              as of {formatDisplayDate(exposure.asOf || data?.asOf)}
            </span>
          </div>

          <div className="bcr-kpi-cell">
            <span className="bcr-kpi-label">
              Overdue accounts
              <InfoTip
                label="About overdue accounts"
                text="Number of distinct customers with at least one overdue installment invoice as of today."
              />
            </span>
            <span className="bcr-kpi-value">{overdueCount}</span>
            <span className="bcr-kpi-meta">
              {overdueCount > 0 ? `avg ${formatCurrency(avgOverdue)} each` : 'installment accounts'}
            </span>
          </div>

          <div className="bcr-kpi-cell">
            <span className="bcr-kpi-label">
              PAR %
              <InfoTip
                label="About Portfolio at Risk"
                text="Portfolio at Risk = (Overdue exposure ÷ Total active installment portfolio) × 100. Shows the share of credit portfolio currently past due."
              />
            </span>
            <span className="bcr-kpi-value">{parPct}%</span>
            <span className="bcr-kpi-meta">
              {portfolio > 0 ? `of ${formatCurrency(portfolio)} portfolio` : 'portfolio at risk'}
            </span>
          </div>

          <div className="bcr-kpi-cell">
            <span className="bcr-kpi-label">
              Avg / max DPD
              <InfoTip
                placement="end"
                label="About Days Past Due"
                text="Average and maximum Days Past Due (DPD) across overdue installment accounts as of the range end. Rising DPD is shown in red; falling is green."
              />
            </span>
            <span className="bcr-kpi-value">
              {summary.avgDpd != null ? `${summary.avgDpd} / ${summary.maxDpd ?? '—'} days` : '—'}
            </span>
            <div className="bcr-kpi-meta">
              <TrendText trend={summary.trend} invert />
            </div>
          </div>
        </div>
        <p className="bcr-chart-footnote" style={{ marginTop: '0.75rem' }}>
          Exposure, accounts, and PAR are as of today ({formatDisplayDate(exposure.asOf || data?.asOf)}).
          Aging and the account list below are as of {formatDisplayDate(data?.asOf)} · installment invoices only.
          Formal credit risk levels for applications remain on Credit Investigations.
        </p>
      </section>

      {/* What happened / What to do */}
      <div className="bcr-two-col">
        <section className="bcr-card" aria-label="What happened">
          <div className="bcr-card-head">
            <h3 className="bcr-card-title">What happened</h3>
          </div>
          <ul className="bcr-bullets">
            {whatHappened.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </section>

        <section className="bcr-card" aria-label="What to do">
          <div className="bcr-card-head">
            <h3 className="bcr-card-title">What to do</h3>
          </div>
          <ul className="bcr-actions">
            {whatToDo.map((act) => (
              <li key={act.id} className="bcr-action-item">
                <span className={`bcr-action-dot bcr-action-dot--${act.level}`} aria-hidden="true" />
                <div className="bcr-action-body">
                  <div className="bcr-action-head">
                    <span className="bcr-action-title">{act.title}</span>
                    <span className={`bcr-pill bcr-pill--${act.level}`}>{act.badge}</span>
                  </div>
                  <p className="bcr-action-desc">{act.desc}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>

      {/* Charts row */}
      <div className="bcr-charts-row">
        <section className="bcr-card" aria-label="Overdue aging">
          <div className="bcr-card-head">
            <h3 className="bcr-card-title">
              Overdue aging
              <InfoTip
                label="About overdue aging"
                text="Overdue installment balances grouped by Days Past Due (1–30, 31–60, 61–90, and 90+ days) as of the range end."
              />
            </h3>
          </div>
          {agingTotal <= 0 ? (
            <EmptyState title="No overdue aging" description="No installment accounts are overdue as of the range end." />
          ) : (
            <div className="bcr-chart-wrap">
              <ResponsiveContainer>
                <BarChart data={agingChartData} margin={{ top: 20, right: 10, left: 0, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                  <XAxis
                    dataKey="bucket"
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    tickLine={false}
                    axisLine={{ stroke: '#e2e8f0' }}
                    tickFormatter={(v) => `${v} days`}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={compactPeso}
                    domain={[0, 'auto']}
                    allowDecimals={false}
                    width={52}
                  />
                  <Tooltip
                    formatter={(v, _n, item) => [
                      `${formatCurrency(v)} (${item?.payload?.accountCount || 0} accounts)`,
                      'Overdue',
                    ]}
                    labelFormatter={(l) => `${l} days overdue`}
                    cursor={{ fill: 'rgba(21, 52, 80, 0.05)' }}
                  />
                  <Bar
                    dataKey="amount"
                    name="Overdue amount"
                    maxBarSize={48}
                    shape={<AgingBarShape />}
                  >
                    {agingChartData.map((entry) => (
                      <Cell key={entry.bucket} fill={bucketColor(entry.bucket)} />
                    ))}
                    <LabelList
                      dataKey="_label"
                      position="top"
                      offset={6}
                      style={{ fontSize: 11, fontWeight: 600, fill: '#0f172a' }}
                    />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        <section className="bcr-card" aria-label="By aging bucket">
          <div className="bcr-card-head">
            <h3 className="bcr-card-title">
              By aging bucket
              <InfoTip
                placement="end"
                label="About aging bucket share"
                text="Percentage share of total overdue exposure in each Days Past Due bucket."
              />
            </h3>
          </div>
          {agingTotal <= 0 ? (
            <EmptyState title="No overdue buckets" description="No overdue exposure in this range." />
          ) : (
            <>
              <div className="bcr-donut-wrap">
                <ResponsiveContainer width="100%" height={175}>
                  <PieChart>
                    <Pie
                      data={nonZeroAging}
                      dataKey="amount"
                      nameKey="bucket"
                      cx="50%"
                      cy="50%"
                      innerRadius={52}
                      outerRadius={72}
                      paddingAngle={nonZeroAging.length > 1 ? 2 : 0}
                      stroke="none"
                    >
                      {nonZeroAging.map((entry) => (
                        <Cell key={entry.bucket} fill={bucketColor(entry.bucket)} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(v) => formatCurrency(v)} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="bcr-donut-center">
                  <span className="bcr-donut-center-label">Total</span>
                  <span className="bcr-donut-center-val">{formatCurrency(agingTotal)}</span>
                </div>
              </div>
              <ul className="bcr-method-list">
                {aging.map((b) => {
                  const amt = Number(b.amount) || 0;
                  const pct = agingTotal > 0 ? Math.round((amt / agingTotal) * 100) : 0;
                  return (
                    <li key={b.bucket} className="bcr-method-row" title={`${b.accountCount || 0} accounts`}>
                      <span className="bcr-method-swatch" style={{ backgroundColor: bucketColor(b.bucket) }} />
                      <span className="bcr-method-name">{b.bucket} days</span>
                      <span className="bcr-method-amt">{formatCurrency(amt)}</span>
                      <span className="bcr-method-pct">{pct}%</span>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </section>
      </div>

      {data?.creditAnalysis ? (
        <CreditAnalysisCard analysis={data.creditAnalysis} onViewCustomer={onViewCustomer} onInspect={inspect} />
      ) : null}

      {/* Long-overdue account monitoring (shared BM / OM desk) */}
      {orgAccountsCard || (
        <section className="bcr-card" aria-label="Overdue accounts">
          <div className="bcr-card-head">
            <h3 className="bcr-card-title">Overdue accounts</h3>
            <span className="bcr-card-sub">Collector and territory are current values</span>
          </div>
          {!sortedAccounts.length ? (
            <EmptyState title="No overdue accounts" description="No installment accounts are overdue as of the range end." />
          ) : (
            <>
              <div className="bcr-table-scroll" role="region" aria-label="Overdue accounts table" tabIndex={0}>
                <table className="bcr-agents-table">
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th>Collector</th>
                      <th>Territory</th>
                      <th>Outstanding</th>
                      <th>Overdue</th>
                      <th>Last payment</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {pageOverdue.paginatedData.map((r) => {
                      const amt = Number(r.outstanding) || 0;
                      const barWidth = maxAccountAmt > 0 ? (amt / maxAccountAmt) * 100 : 0;
                      return (
                        <tr key={r.customerId}>
                          <td><strong>{r.customerName}</strong></td>
                          <td>{r.collectorName || '—'}</td>
                          <td>{r.territory || '—'}</td>
                          <td>
                            <div className="bcr-agent-rev-cell" style={{ minWidth: 140 }}>
                              <span className="bcr-agent-rev-amt">{formatCurrency(amt)}</span>
                              <div className="bcr-collector-track">
                                <div
                                  className="bcr-collector-fill"
                                  style={{ width: `${barWidth}%`, background: bucketColor(r.bucket) }}
                                />
                              </div>
                            </div>
                          </td>
                          <td>
                            <span className={bucketPillClass(r.bucket)}>
                              {r.daysOverdue}d · {r.bucket}
                            </span>
                          </td>
                          <td style={{ color: r.lastPaymentDate ? 'inherit' : 'var(--text-secondary, #64748b)' }}>
                            {r.lastPaymentDate ? formatDisplayDate(r.lastPaymentDate) : 'No payment'}
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <button
                              type="button"
                              className="bcr-link-btn"
                              style={{ marginRight: 10 }}
                              onClick={() => inspect(r)}
                            >
                              Inspect
                            </button>
                            <button
                              type="button"
                              className="bcr-link-btn"
                              onClick={() => onViewCustomer && onViewCustomer(r.customerId)}
                            >
                              View customer
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <Pagination {...pageOverdue} />
            </>
          )}
        </section>
      )}

      {inspectAccount ? (
        <OverdueAccountInspectDrawer
          key={inspectAccount.customerId}
          account={inspectAccount}
          onClose={() => setInspectAccount(null)}
          onViewCustomer={onViewCustomer}
        />
      ) : null}
    </div>
  );
}
