/** Fallback BM ceiling when policies fail to load (matches backend DEFAULT_CREDIT_POLICIES). */
export const DEFAULT_BM_CI_CEILING = 50000;

export const OM_APPROVAL_TABS = [
  { key: 'ci', label: 'Escalated Credit (CI)' },
  { key: 'transfers', label: 'Inventory Transfers' },
  { key: 'restocks', label: 'Central Restocks' },
  { key: 'branch-transfers', label: 'Branch Transfers' },
];

const OM_APPROVAL_TAB_KEYS = new Set(OM_APPROVAL_TABS.map((tab) => tab.key));

/** BM-only Approval Center tabs that must not stick on the OM desk. */
const BM_ONLY_APPROVAL_TABS = new Set([
  'collections',
  'invoices',
  'stock-counts',
  'customer-changes',
  'identity',
]);

/**
 * Map a URL tab onto a valid OM Approval Center tab.
 * Unknown or BM-only tabs fall back to escalated credit.
 */
export function normalizeOmApprovalTab(tab, fallback = 'ci') {
  const key = String(tab || '').trim();
  if (OM_APPROVAL_TAB_KEYS.has(key)) return key;
  if (BM_ONLY_APPROVAL_TABS.has(key)) return fallback;
  return fallback;
}

export function bmCiApprovalCeiling(policies) {
  const n = Number(policies?.max_first_limit ?? policies?.maxFirstLimit);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_BM_CI_CEILING;
}

/**
 * High-limit escalations: open CI applications above the BM first-limit ceiling.
 */
export function isEscalatedCreditInvestigation(row, ceiling = DEFAULT_BM_CI_CEILING) {
  const status = String(row?.status || row?.displayStatus || '');
  const open = status === 'Pending'
    || status === 'Revision Requested'
    || status === 'Needs Decision'
    || status === 'Needs BM';
  if (!open) return false;
  const requested = Number(
    row?.requested_limit
    ?? row?.requestedLimit
    ?? row?.requested_credit_limit
    ?? 0
  );
  return Number.isFinite(requested) && requested > Number(ceiling);
}

export function filterEscalatedCreditInvestigations(rows, ceiling) {
  return (rows || []).filter((row) => isEscalatedCreditInvestigation(row, ceiling));
}

export function omApprovalEmptyCopy(tab) {
  if (tab === 'ci') {
    return {
      title: 'No escalated credit applications',
      description:
        'Escalations appear when a credit investigation requests a limit above the Branch Manager ceiling (Org Policies → Credit & Escalations). Routine applications stay on the Branch Manager Credit Investigations desk.',
    };
  }
  if (tab === 'transfers') {
    return {
      title: 'No inventory transfers waiting',
      description: 'Inter-branch and warehouse inventory transfers pending approval appear here for organization review.',
    };
  }
  if (tab === 'restocks') {
    return {
      title: 'No central restocks waiting',
      description: 'Central warehouse restock submissions awaiting Branch Manager or Operating Manager approval appear here.',
    };
  }
  return {
    title: 'No branch transfers waiting',
    description: 'Customer or staff branch transfers that need an Operating Manager decision (Pending OM) appear here.',
  };
}

/** Open CI applications at or below the BM ceiling. Branch Managers decide these; the OM only monitors. */
export function filterBmQueueCreditInvestigations(rows, ceiling = DEFAULT_BM_CI_CEILING) {
  return (rows || []).filter((row) => {
    const status = String(row?.status || row?.displayStatus || '');
    const open = status === 'Pending'
      || status === 'Revision Requested'
      || status === 'Needs Decision'
      || status === 'Needs BM';
    if (!open) return false;
    const requested = Number(
      row?.requested_limit
      ?? row?.requestedLimit
      ?? row?.requested_credit_limit
      ?? 0
    );
    return Number.isFinite(requested) && requested <= Number(ceiling);
  });
}

/** One-line rule for when the OM can decide a request on each Approval Center tab. */
export function omApprovalRuleCopy(tab, ceiling = DEFAULT_BM_CI_CEILING) {
  if (tab === 'ci') {
    const limit = Number(ceiling).toLocaleString('en-PH');
    return `You can approve credit applications that request a limit above ₱${limit}. Branch Managers approve limits at or below it.`;
  }
  if (tab === 'transfers') {
    return 'You can decide inventory transfers in Pending Approval or Submitted status. Branch Managers can decide them too. After approval, warehouse staff ship and receive.';
  }
  if (tab === 'restocks') {
    return 'You can decide central restocks in Pending Approval status, except ones you submitted yourself. Branch Managers can decide them too.';
  }
  return 'You can decide a branch transfer once it reaches Pending OM, which happens after the source Branch Manager releases ownership.';
}

export const APPROVAL_DEADLINE_FIELDS = [
  { key: 'credit', label: 'Escalated credit limit' },
  { key: 'transfer', label: 'Stock transfer' },
  { key: 'restock', label: 'Restock' },
  { key: 'branch_transfer', label: 'Customer branch transfer' },
];

export function approvalDeadlineStatus(deadline, now = Date.now()) {
  const due = new Date(deadline?.deadline_at || NaN).getTime();
  if (!Number.isFinite(due)) return null;
  const diff = due - now;
  const minutes = Math.max(1, Math.floor(Math.abs(diff) / 60000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const span = days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
  return diff < 0
    ? { overdue: true, label: `Overdue by ${span}` }
    : { overdue: false, label: `${span} left` };
}

export function formatWaitingAge(fromIso) {
  if (!fromIso) return '—';
  const ms = Date.now() - new Date(fromIso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const hours = Math.floor(ms / 3600000);
  if (hours < 24) return `${Math.max(1, hours)}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

/** Toast copy after an OM approve/reject — status + decision timestamp. */
export function omDecisionRecordedMessage(verb, { ref = '', atIso = null } = {}) {
  const when = atIso || new Date().toISOString();
  const stamp = (() => {
    try {
      return new Date(when).toLocaleString('en-PH', {
        dateStyle: 'medium',
        timeStyle: 'short',
      });
    } catch {
      return when;
    }
  })();
  const subject = ref ? ` ${ref}` : '';
  return `${verb}${subject}. Status recorded ${stamp}.`;
}
