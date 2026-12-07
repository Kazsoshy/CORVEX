import { useEffect, useState } from 'react';
import apiClient from '../../api/apiClient';
import { formatDisplayDateTime } from '../../utils/formatters.js';
import {
  OrgPolicyCheckRow,
  OrgPolicyField,
  OrgPolicyGroup,
  OrgPolicyLayout,
  OrgPolicyLoading,
  OrgPolicyModeCards,
  OrgPolicyPreviewList,
  OrgPolicyUnavailable,
} from './OrgPolicyLayout.jsx';

const MODE_OPTIONS = [
  {
    value: 'off',
    label: 'Off',
    detail: 'No inactivity checks. Active/Inactive changes only through recorded operations.',
  },
  {
    value: 'notify',
    label: 'Notify only',
    detail: 'Daily check notifies Operating Managers. Status is not changed automatically.',
  },
  {
    value: 'auto',
    label: 'Automatically set Inactive',
    detail: 'Sets matching operating branches to Inactive and can reactivate when activity resumes.',
  },
];

export function BranchPoliciesPanel({ showToast, navigate }) {
  const [policy, setPolicy] = useState(null);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    apiClient.get('/branches/policies')
      .then((res) => {
        if (cancelled) return;
        setPolicy(res.data?.data?.inactivity || null);
        setMeta(res.data?.meta || null);
      })
      .catch((err) => {
        if (!cancelled) showToast?.(err.response?.data?.message || 'Failed to load branch policies.', 'error');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [showToast]);

  const months = Number(policy?.inactivityMonths);
  const monthsValid = Number.isInteger(months) && months >= 1 && months <= 36;

  useEffect(() => {
    if (!policy || !monthsValid) {
      setPreview(null);
      return undefined;
    }
    let cancelled = false;
    setPreviewLoading(true);
    const t = setTimeout(() => {
      apiClient.get('/branches/policies/inactivity-preview', { params: { months } })
        .then((res) => {
          if (!cancelled) setPreview(res.data?.data?.candidates || []);
        })
        .catch(() => {
          if (!cancelled) setPreview(null);
        })
        .finally(() => {
          if (!cancelled) setPreviewLoading(false);
        });
    }, 300);
    return () => { cancelled = true; clearTimeout(t); };
  }, [policy, months, monthsValid]);

  async function handleSave() {
    if (!policy) return;
    if (policy.mode !== 'off' && !monthsValid) {
      showToast?.('Set an inactivity threshold between 1 and 36 months.', 'error');
      return;
    }
    setSaving(true);
    try {
      const res = await apiClient.put('/branches/policies', {
        inactivity: {
          ...policy,
          inactivityMonths: monthsValid ? months : null,
        },
      });
      setPolicy(res.data?.data?.inactivity || policy);
      setMeta(res.data?.meta || meta);
      showToast?.(res.data?.message || 'Branch policies saved.', 'success');
    } catch (err) {
      showToast?.(err.response?.data?.message || 'Failed to save branch policies.', 'error');
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <OrgPolicyLoading message="Loading branch policies…" />;
  if (!policy) {
    return (
      <OrgPolicyUnavailable
        title="Branch policies unavailable"
        description="Could not load branch inactivity rules. Try again in a moment."
      />
    );
  }

  const set = (patch) => setPolicy((prev) => ({ ...prev, ...patch }));
  const matchCount = preview?.length ?? null;

  return (
    <OrgPolicyLayout
      title="Branch Inactivity"
      description="Qualifying activity includes sales invoices, collections, inventory restocks/transfers, and field reports. Formal suspension stays on Branch Details."
      meta={meta}
      impact={(
        <>
          <p className="org-policy-metric">
            {!monthsValid ? '-' : previewLoading ? '…' : (matchCount ?? 0)}
          </p>
          <p className="org-policy-metric-note">
            {!monthsValid
              ? 'Enter a valid threshold to preview matching branches.'
              : previewLoading
                ? 'Checking branches…'
                : matchCount
                  ? `${matchCount} operating branch${matchCount === 1 ? '' : 'es'} currently exceed this threshold.`
                  : 'No operating branches currently exceed this threshold.'}
          </p>
          {preview?.length ? (
            <OrgPolicyPreviewList>
              {preview.slice(0, 4).map((row) => (
                <li key={row.id}>
                  {row.name} · {row.monthsInactive} mo
                  {row.lastActivityAt ? ` · last ${formatDisplayDateTime(row.lastActivityAt)}` : ''}
                </li>
              ))}
              {preview.length > 4 ? <li>+{preview.length - 4} more</li> : null}
            </OrgPolicyPreviewList>
          ) : null}
        </>
      )}
      links={[
        {
          key: 'branches',
          label: 'Manage Branches →',
          onClick: () => navigate?.('/operating-manager/admin/branches'),
        },
        {
          key: 'approval',
          label: 'Open Approval Center →',
          onClick: () => navigate?.('/operating-manager/operations/approval-center'),
        },
      ]}
      footer={(
        <div className="org-policy-actions">
          <button type="button" className="button" disabled={saving} onClick={handleSave}>
            {saving ? 'Saving…' : 'Save branch policies'}
          </button>
        </div>
      )}
    >
      <OrgPolicyGroup title="Threshold">
        <OrgPolicyField
          id="bp-months"
          label="Months without qualifying activity"
          suffix="months"
          hint="Choose 1–36 months. No default is assumed."
        >
          <input
            id="bp-months"
            type="number"
            min={1}
            max={36}
            className="filter-input"
            placeholder="e.g. 6"
            value={policy.inactivityMonths ?? ''}
            onChange={(e) => set({ inactivityMonths: e.target.value === '' ? null : Number(e.target.value) })}
          />
        </OrgPolicyField>
      </OrgPolicyGroup>

      <OrgPolicyGroup title="Policy mode">
        <OrgPolicyModeCards
          name="branch-policy-mode"
          value={policy.mode}
          options={MODE_OPTIONS}
          onChange={(mode) => set({ mode })}
        />
      </OrgPolicyGroup>

      <OrgPolicyGroup title="Options">
        <div className="org-policy-check-stack">
          <OrgPolicyCheckRow
            id="bp-reactivate"
            label="Reactivate when activity resumes"
            hint="Only for branches set Inactive by this policy, not formal suspension/cessation."
            checked={Boolean(policy.reactivateOnActivity)}
            onChange={(e) => set({ reactivateOnActivity: e.target.checked })}
          />
          <OrgPolicyCheckRow
            id="bp-notify"
            label="Notify Operating Managers"
            hint="In-app notification after each daily check that finds matches."
            checked={Boolean(policy.notifyOperatingManagers)}
            onChange={(e) => set({ notifyOperatingManagers: e.target.checked })}
          />
        </div>
      </OrgPolicyGroup>
    </OrgPolicyLayout>
  );
}
