import { useEffect, useState } from 'react';
import { fetchCreditSuggestionPolicies, saveCreditSuggestionPolicies } from '../../api/creditPoliciesService.js';
import { formatCurrency } from '../../utils/formatters.js';
import {
  OrgPolicyCheckRow,
  OrgPolicyField,
  OrgPolicyFieldGrid,
  OrgPolicyGroup,
  OrgPolicyLayout,
  OrgPolicyLoading,
  OrgPolicyUnavailable,
} from './OrgPolicyLayout.jsx';

export function CreditPoliciesPanel({ showToast, navigate }) {
  const [policy, setPolicy] = useState(null);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchCreditSuggestionPolicies()
      .then((res) => {
        if (!cancelled && res.success) {
          setPolicy(res.data);
          setMeta(res.meta || null);
        } else if (!cancelled) {
          showToast?.(res.message || 'Failed to load credit policies.', 'error');
        }
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [showToast]);

  const set = (patch) => setPolicy((prev) => ({ ...prev, ...patch }));

  const save = async () => {
    if (!policy) return;
    setSaving(true);
    const res = await saveCreditSuggestionPolicies(policy);
    setSaving(false);
    if (res.success) {
      setPolicy(res.data);
      setMeta(res.meta || meta);
      showToast?.(res.message || 'Credit policies saved.', 'success');
    } else {
      showToast?.(res.message || 'Failed to save.', 'error');
    }
  };

  if (loading) return <OrgPolicyLoading message="Loading credit policies…" />;
  if (!policy) {
    return (
      <OrgPolicyUnavailable
        title="Credit policies unavailable"
        description="Could not load credit and escalation rules. Try again in a moment."
      />
    );
  }

  const ceiling = Number(policy.max_first_limit) || 0;

  return (
    <OrgPolicyLayout
      title="Credit & Escalations"
      description="First-credit suggestion formula plus the Branch Manager approval ceiling that drives OM escalations."
      meta={meta}
      impactTitle="Escalation ceiling"
      impact={(
        <>
          <p className="org-policy-metric">{formatCurrency(ceiling)}</p>
          <p className="org-policy-metric-note">
            Any credit investigation requesting more than this amount escalates to OM Approval Center (Escalated Credit).
            Routine applications at or below the ceiling stay with Branch Managers.
          </p>
        </>
      )}
      links={[
        {
          key: 'approval',
          label: 'Open Approval Center →',
          onClick: () => navigate?.('/operating-manager/operations/approval-center?tab=ci'),
        },
        {
          key: 'customers',
          label: 'Customer Records →',
          onClick: () => navigate?.('/operating-manager/customers'),
        },
      ]}
      footer={(
        <div className="org-policy-actions">
          <button className="button" type="button" disabled={saving} onClick={save}>
            {saving ? 'Saving…' : 'Save credit policies'}
          </button>
        </div>
      )}
    >
      <OrgPolicyGroup title="Branch Manager ceiling">
        <OrgPolicyField
          id="cp-ceiling"
          label="Credit approval ceiling"
          prefix="₱"
          hint="Applications above this ceiling automatically escalate to the Operating Manager Approval Center."
        >
          <input
            id="cp-ceiling"
            type="number"
            min={1}
            className="filter-input"
            value={policy.max_first_limit}
            onChange={(e) => set({ max_first_limit: Number(e.target.value) })}
          />
        </OrgPolicyField>
      </OrgPolicyGroup>

      <OrgPolicyGroup title="First-credit suggestion">
        <OrgPolicyFieldGrid>
          <OrgPolicyField
            id="cp-min"
            label="Min first limit"
            prefix="₱"
          >
            <input
              id="cp-min"
              type="number"
              min={0}
              className="filter-input"
              value={policy.min_first_limit}
              onChange={(e) => set({ min_first_limit: Number(e.target.value) })}
            />
          </OrgPolicyField>
          <OrgPolicyField
            id="cp-rev"
            label="Revenue fraction"
            hint="Business Owner first-credit: fraction × monthly revenue − obligations."
          >
            <input
              id="cp-rev"
              type="number"
              step="0.01"
              min="0.01"
              max="1"
              className="filter-input"
              value={policy.revenue_fraction}
              onChange={(e) => set({ revenue_fraction: Number(e.target.value) })}
            />
          </OrgPolicyField>
          <OrgPolicyField
            id="cp-inc"
            label="Income fraction"
            hint="Employed Individual first-credit: fraction × monthly income − obligations."
          >
            <input
              id="cp-inc"
              type="number"
              step="0.01"
              min="0.01"
              max="1"
              className="filter-input"
              value={policy.income_fraction ?? policy.revenue_fraction}
              onChange={(e) => set({ income_fraction: Number(e.target.value) })}
            />
          </OrgPolicyField>
          <OrgPolicyField
            id="cp-buffer"
            label="Territory buffer"
            suffix="m"
          >
            <input
              id="cp-buffer"
              type="number"
              min={0}
              max={5000}
              className="filter-input"
              value={policy.territory_buffer_meters}
              onChange={(e) => set({ territory_buffer_meters: Number(e.target.value) })}
            />
          </OrgPolicyField>
          <OrgPolicyField
            id="cp-offline"
            label="Offline credit cache max age"
            suffix="hours"
          >
            <input
              id="cp-offline"
              type="number"
              min={1}
              max={168}
              className="filter-input"
              value={policy.offline_credit_max_age_hours}
              onChange={(e) => set({ offline_credit_max_age_hours: Number(e.target.value) })}
            />
          </OrgPolicyField>
        </OrgPolicyFieldGrid>
      </OrgPolicyGroup>

      <OrgPolicyGroup title="Evidence">
        <div className="org-policy-check-stack">
          <OrgPolicyCheckRow
            id="cp-evidence"
            label="Require supporting evidence before numeric suggestion"
            checked={Boolean(policy.require_evidence_for_suggestion)}
            onChange={(e) => set({ require_evidence_for_suggestion: e.target.checked })}
          />
        </div>
      </OrgPolicyGroup>
    </OrgPolicyLayout>
  );
}
