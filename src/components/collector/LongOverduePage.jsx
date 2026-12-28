import { useState } from 'react';
import {
  buildNotPresentProofStop,
  ensureLongOverdueNotPresentVisit,
} from '../../api/collectorService.js';
import { OverdueAccountsList } from '../shared/OverdueAccountsList';
import { VisitOutcomeDrawer } from './VisitOutcomeDrawer';

import { LONG_OVERDUE_DAYS } from '../../utils/customerStanding.js';

/**
 * Long-overdue desk for collectors: reasons are read-only.
 * Not-present proof opens the Customer Not Available outcome with a required photo.
 */
export function LongOverduePage({ navigate, showToast }) {
  const [reloadKey, setReloadKey] = useState(0);
  const [proofBusyId, setProofBusyId] = useState(null);
  const [proofStop, setProofStop] = useState(null);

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
      <OverdueAccountsList
        title="Long overdue"
        subtitle="Reasons come from prior visit outcomes and are read-only."
        defaultAging="long"
        showRoute
        reloadKey={reloadKey}
        emptyTitle="No long-overdue accounts in your book"
        emptyDescription="Accounts at 61+ days past due in your permanent book will appear here."
        onOpen={(row) => navigate(`/collector/customers/${row.customer_id}?from=accounts`)}
        rowActions={(row) => [
          Number(row.days_overdue) >= LONG_OVERDUE_DAYS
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
      {proofStop ? (
        <VisitOutcomeDrawer
          stop={proofStop}
          lockOutcome="not_available"
          initialCard="not_available"
          showToast={showToast}
          onClose={() => setProofStop(null)}
          onSaved={({ reportId, visitId } = {}) => {
            setProofStop(null);
            setReloadKey((n) => n + 1);
            if (reportId) navigate(`/collector/field-reports/${reportId}`);
            else if (visitId) navigate(`/collector/field-reports/visit/${visitId}`);
          }}
        />
      ) : null}
    </>
  );
}
