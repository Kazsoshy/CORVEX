import { useEffect, useState } from 'react';
import apiClient from '../../api/apiClient';
import { formatDisplayDate } from '../../utils/formatters.js';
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
  { value: 'off', label: 'Off', detail: 'No inactivity checks. Accounts are disabled manually only.' },
  { value: 'notify', label: 'Notify only', detail: 'Daily check notifies Operating Managers. Nothing is disabled.' },
  { value: 'auto', label: 'Automatically disable', detail: 'Disables inactive accounts with no open work, then notifies OMs.' },
];

export function UserPoliciesPanel({ showToast, navigate }) {
  const [policy, setPolicy] = useState(null);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    apiClient.get('/users/policies')
      .then((res) => {
        if (cancelled) return;
        setPolicy(res.data?.data?.inactivity || null);
        setMeta(res.data?.meta || null);
      })
      .catch((err) => {
        if (!cancelled) showToast?.(err.response?.data?.message || 'Failed to load user policies.', 'error');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [showToast]);

  const days = Number(policy?.inactivityDays);
  const daysValid = Number.isInteger(days) && days >= 14 && days <= 730;

  useEffect(() => {
    if (!policy || !daysValid) {
      setPreview(null);
      return undefined;
    }
    let cancelled = false;
    setPreviewLoading(true);
    const t = setTimeout(() => {
      apiClient.get('/users/policies/inactivity-preview', {
        params: { days, include_never_signed_in: Boolean(policy.includeNeverSignedIn) },
      })
        .then((res) => { if (!cancelled) setPreview(res.data?.data?.candidates || []); })
        .catch(() => { if (!cancelled) setPreview(null); })
        .finally(() => { if (!cancelled) setPreviewLoading(false); });
    }, 300);
    return () => { cancelled = true; clearTimeout(t); };
  }, [policy, days, daysValid]);

  async function handleSave() {
    if (!policy) return;
    if (policy.mode !== 'off' && !daysValid) {
      showToast?.('Set an inactivity threshold between 14 and 730 days.', 'error');
      return;
    }
    setSaving(true);
    try {
      const res = await apiClient.put('/users/policies', {
        inactivity: { ...policy, inactivityDays: daysValid ? days : null },
      });
      setPolicy(res.data?.data?.inactivity || policy);
      setMeta(res.data?.meta || meta);
      showToast?.(res.data?.message || 'User policies saved.', 'success');
    } catch (err) {
      showToast?.(err.response?.data?.message || 'Failed to save user policies.', 'error');
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <OrgPolicyLoading message="Loading user policies…" />;
  if (!policy) {
    return (
      <OrgPolicyUnavailable
        title="User policies unavailable"
        description="Could not load account inactivity rules. Try again in a moment."
      />
    );
  }

  const set = (patch) => setPolicy((prev) => ({ ...prev, ...patch }));
  const matchCount = preview?.length ?? null;

  return (
    <OrgPolicyLayout
      title="Account Inactivity"
      description="No successful sign-in for the days below. Applies to branch staff only. Accounts with open work are never auto-disabled."
      meta={meta}
      impact={(
        <>
          <p className="org-policy-metric">
            {!daysValid ? '-' : previewLoading ? '…' : (matchCount ?? 0)}
          </p>
          <p className="org-policy-metric-note">
            {!daysValid
              ? 'Enter a valid threshold to preview matching staff accounts.'
              : previewLoading
                ? 'Checking accounts…'
                : matchCount
                  ? `${matchCount} branch staff account${matchCount === 1 ? '' : 's'} match this threshold today.`
                  : 'No branch staff account has been inactive that long.'}
          </p>
          {preview?.length ? (
            <OrgPolicyPreviewList>
              {preview.slice(0, 4).map((row) => (
                <li key={row.id}>
                  {row.name} · {row.daysInactive}d
                  {row.lastLogin ? ` · last ${formatDisplayDate(row.lastLogin)}` : ' · never signed in'}
                </li>
              ))}
              {preview.length > 4 ? <li>+{preview.length - 4} more</li> : null}
            </OrgPolicyPreviewList>
          ) : null}
        </>
      )}
      links={[
        {
          key: 'users',
          label: 'Manage Users →',
          onClick: () => navigate?.('/operating-manager/admin/users'),
        },
        {
          key: 'audit',
          label: 'Open Audit Logs →',
          onClick: () => navigate?.('/operating-manager/admin/audit-logs'),
        },
      ]}
      footer={(
        <div className="org-policy-actions">
          <button className="button" type="button" disabled={saving} onClick={handleSave}>
            {saving ? 'Saving…' : 'Save user policies'}
          </button>
        </div>
      )}
    >
      <OrgPolicyGroup title="Threshold">
        <OrgPolicyField
          id="up-days"
          label="Days without sign-in"
          suffix="days"
          hint="Choose 14–730 days. No default is assumed."
        >
          <input
            id="up-days"
            type="number"
            min={14}
            max={730}
            className="filter-input"
            placeholder="e.g. 90"
            value={policy.inactivityDays ?? ''}
            onChange={(e) => set({ inactivityDays: e.target.value === '' ? null : Number(e.target.value) })}
          />
        </OrgPolicyField>
      </OrgPolicyGroup>

      <OrgPolicyGroup title="Policy mode">
        <OrgPolicyModeCards
          name="user-policy-mode"
          value={policy.mode}
          options={MODE_OPTIONS}
          onChange={(mode) => set({ mode })}
        />
      </OrgPolicyGroup>

      <OrgPolicyGroup title="Options">
        <div className="org-policy-check-stack">
          <OrgPolicyCheckRow
            id="up-never"
            label="Include accounts that never signed in"
            hint="Counts days from account creation when there is no sign-in yet."
            checked={Boolean(policy.includeNeverSignedIn)}
            onChange={(e) => set({ includeNeverSignedIn: e.target.checked })}
          />
          <OrgPolicyCheckRow
            id="up-notify"
            label="Notify Operating Managers"
            hint="In-app notification after each daily check that finds inactive accounts."
            checked={Boolean(policy.notifyOperatingManagers)}
            onChange={(e) => set({ notifyOperatingManagers: e.target.checked })}
          />
        </div>
      </OrgPolicyGroup>
    </OrgPolicyLayout>
  );
}
