/** Fallback BM ceiling when policies fail to load (matches backend DEFAULT_CREDIT_POLICIES). */
export const DEFAULT_BM_CI_CEILING = 50000;

export const OM_APPROVAL_TABS = [
  { key: 'ci', label: 'Escalated Credit (CI)' },
  { key: 'transfers', label: 'Inventory Transfers' },
  { key: 'restocks', label: 'Central Restocks' },
  { key: 'branch-transfers', label: 'Branch Transfers' },
];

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
      description: 'Central warehouse restock submissions awaiting approval appear here.',
    };
  }
  return {
    title: 'No branch transfers waiting',
    description: 'Customer or staff branch transfers that need an Operating Manager decision (Pending OM) appear here.',
  };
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
