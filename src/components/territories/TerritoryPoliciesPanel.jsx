import { useEffect, useState } from 'react';
import { fetchTerritoryPolicies, saveTerritoryPolicies } from '../../api/territoriesService';
import {
  OrgPolicyCheckRow,
  OrgPolicyField,
  OrgPolicyGroup,
  OrgPolicyLayout,
  OrgPolicyLoading,
  OrgPolicyModeCards,
  OrgPolicyUnavailable,
} from '../operatingManager/OrgPolicyLayout.jsx';

const MODE_OPTIONS = [
  { value: 'off', label: 'Off', detail: 'No automatic flagging or deactivation (recommended until a runner is approved).' },
  { value: 'flag_for_review', label: 'Flag for review', detail: 'Eligible territories are listed for BM/OM review only.' },
  {
    value: 'auto_deactivate',
    label: 'Auto-deactivate',
    detail: 'Reserved: no scheduled job runs in this release.',
    disabled: true,
    badge: 'Future Release',
  },
];

const USAGE_SIGNALS = [
  ['assignments', 'Field assignments'],
  ['sales', 'Sales activity'],
  ['collections', 'Collections'],
  ['customerActivity', 'Customer activity'],
];

const BLOCKERS = [
  ['activeCustomers', 'Active customers linked'],
  ['overdueBalances', 'Overdue balances'],
  ['openAssignments', 'Open assignments'],
];

export function TerritoryPoliciesPanel({ showToast, navigate }) {
  const [policy, setPolicy] = useState(null);
  const [meta, setMeta] = useState(null);
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      try {
        const res = await fetchTerritoryPolicies();
        if (!cancelled && res.success) {
          const next = res.data || {};
          setPolicy({
            ...next,
            // Auto-deactivate has no runner yet; never leave it selected in the UI.
            mode: next.mode === 'auto_deactivate' ? 'off' : next.mode,
          });
          setMeta(res.meta || null);
          setPreview(res.preview || null);
        } else if (!cancelled) {
          showToast?.(res.message || 'Failed to load territory policies.', 'error');
        }
      } catch (err) {
        if (!cancelled) showToast?.(err.response?.data?.message || 'Failed to load territory policies.', 'error');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, [showToast]);

  async function handleSave() {
    if (!policy) return;
    if (policy.mode === 'auto_deactivate') {
      showToast?.('Auto-deactivate is not available in this release.', 'error');
      return;
    }
    setSaving(true);
    try {
      const res = await saveTerritoryPolicies(policy);
      if (!res.success) {
        showToast?.(res.message || 'Failed to save territory policies.', 'error');
        return;
      }
      setPolicy(res.data);
      setMeta(res.meta || meta);
      setPreview(res.preview || preview);
      showToast?.(res.message || 'Territory policy saved.', 'success');
    } catch (err) {
      showToast?.(err.response?.data?.message || 'Failed to save territory policies.', 'error');
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <OrgPolicyLoading message="Loading territory policies…" />;
  if (!policy) {
    return (
      <OrgPolicyUnavailable
        title="Territory policies unavailable"
        description="Could not load territory rules. Try again in a moment."
      />
    );
  }

  return (
    <OrgPolicyLayout
      title="Territory Policies"
      description="Only Operating Manager sets when territories may be flagged. Branch Managers soft-deactivate manually until mode leaves Off."
      meta={meta}
      impact={(
        <>
          <p className="org-policy-metric">{preview?.activeTerritories ?? '-'}</p>
          <p className="org-policy-metric-note">
            Active territories in the network. Flagging uses the inactivity threshold and usage signals below.
          </p>
        </>
      )}
      links={[
        {
          key: 'territories',
          label: 'Manage Territories →',
          onClick: () => navigate?.('/operating-manager/territories'),
        },
        {
          key: 'map',
          label: 'Open Network Map →',
          onClick: () => navigate?.('/operating-manager/leaflet'),
        },
      ]}
      footer={(
        <div className="org-policy-actions">
          <button className="button" type="button" disabled={saving} onClick={handleSave}>
            {saving ? 'Saving…' : 'Save territory policies'}
          </button>
        </div>
      )}
    >
      <OrgPolicyGroup title="Threshold">
        <OrgPolicyField
          id="tp-inactivity"
          label="Inactivity threshold"
          suffix="days"
          hint="Days without qualifying usage before a territory becomes eligible."
        >
          <input
            id="tp-inactivity"
            type="number"
            min={1}
            max={3650}
            className="filter-input"
            value={policy.inactivityDays}
            onChange={(e) => setPolicy((prev) => ({ ...prev, inactivityDays: Number(e.target.value) }))}
          />
        </OrgPolicyField>
      </OrgPolicyGroup>

      <OrgPolicyGroup title="Policy mode">
        <OrgPolicyModeCards
          name="territory-policy-mode"
          value={policy.mode === 'auto_deactivate' ? 'off' : policy.mode}
          options={MODE_OPTIONS}
          onChange={(mode) => setPolicy((prev) => ({ ...prev, mode }))}
        />
      </OrgPolicyGroup>

      <OrgPolicyGroup title="What counts as usage">
        <div className="org-policy-check-stack">
          {USAGE_SIGNALS.map(([key, label]) => (
            <OrgPolicyCheckRow
              key={key}
              id={`tp-usage-${key}`}
              label={label}
              checked={Boolean(policy.usageSignals?.[key])}
              onChange={(e) => setPolicy((prev) => ({
                ...prev,
                usageSignals: { ...prev.usageSignals, [key]: e.target.checked },
              }))}
            />
          ))}
        </div>
      </OrgPolicyGroup>

      <OrgPolicyGroup title="Deactivate blockers">
        <div className="org-policy-check-stack">
          {BLOCKERS.map(([key, label]) => (
            <OrgPolicyCheckRow
              key={key}
              id={`tp-block-${key}`}
              label={label}
              checked={Boolean(policy.blockers?.[key])}
              onChange={(e) => setPolicy((prev) => ({
                ...prev,
                blockers: { ...prev.blockers, [key]: e.target.checked },
              }))}
            />
          ))}
        </div>
      </OrgPolicyGroup>

      <OrgPolicyGroup title="Notifications">
        <div className="org-policy-check-stack">
          <OrgPolicyCheckRow
            id="tp-notify-bm"
            label="Notify Branch Manager"
            hint="When mode leaves Off, BMs can be notified of eligible territories."
            checked={Boolean(policy.notifyBranchManager)}
            onChange={(e) => setPolicy((prev) => ({ ...prev, notifyBranchManager: e.target.checked }))}
          />
        </div>
      </OrgPolicyGroup>
    </OrgPolicyLayout>
  );
}
