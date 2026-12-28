import { useEffect, useState } from 'react';
import {
  fetchAlertAgingPolicies,
  saveAlertAgingPolicies,
} from '../../api/operationalAlertsService.js';
import { APPROVAL_DEADLINE_FIELDS } from '../../utils/omApprovalCenter.js';
import {
  OrgPolicyField,
  OrgPolicyFieldGrid,
  OrgPolicyGroup,
  OrgPolicyLayout,
  OrgPolicyLoading,
  OrgPolicyUnavailable,
} from './OrgPolicyLayout.jsx';

export function AlertsGovernancePanel({ showToast, navigate }) {
  const [policy, setPolicy] = useState(null);
  const [deadlines, setDeadlines] = useState({});
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchAlertAgingPolicies()
      .then((res) => {
        if (cancelled) return;
        if (res.success) {
          setPolicy(res.data);
          setDeadlines(res.approvalDeadlines || {});
          setMeta(res.meta || null);
        } else {
          showToast?.(res.message || 'Failed to load alert aging policies.', 'error');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [showToast]);

  const save = async () => {
    if (!policy) return;
    setSaving(true);
    const res = await saveAlertAgingPolicies({ ...policy, approvalDeadlines: deadlines });
    setSaving(false);
    if (res.success) {
      setPolicy(res.data);
      setDeadlines(res.approvalDeadlines || {});
      setMeta(res.meta || meta);
      showToast?.(res.message || 'Alert aging thresholds saved.', 'success');
    } else {
      showToast?.(res.message || 'Failed to save.', 'error');
    }
  };

  if (loading) return <OrgPolicyLoading message="Loading alerts & governance…" />;
  if (!policy) {
    return (
      <OrgPolicyUnavailable
        title="Alert aging policies unavailable"
        description="Could not load alert aging thresholds. Try again in a moment."
      />
    );
  }

  return (
    <OrgPolicyLayout
      title="Alerts & Governance"
      description="Org-wide exception aging and a read-only map of what escalates to Operating Manager oversight."
      meta={meta}
      impact={(
        <>
          <p className="org-policy-metric">{policy.amberHours}h / {policy.redHours}h</p>
          <p className="org-policy-metric-note">
            Open alerts turn Amber after {policy.amberHours} hours and Red after {policy.redHours} hours on Alerts & Exceptions.
          </p>
        </>
      )}
      links={[
        {
          key: 'alerts',
          label: 'Open Alerts & Exceptions →',
          onClick: () => navigate?.('/operating-manager/operations/alerts?status=open'),
        },
        {
          key: 'approval',
          label: 'Open Approval Center →',
          onClick: () => navigate?.('/operating-manager/operations/approval-center'),
        },
        {
          key: 'saw',
          label: 'Open SAW Results →',
          onClick: () => navigate?.('/operating-manager/saw-results'),
        },
      ]}
      footer={(
        <div className="org-policy-actions">
          <button className="button" type="button" disabled={saving} onClick={save}>
            {saving ? 'Saving…' : 'Save alert aging'}
          </button>
        </div>
      )}
    >
      <OrgPolicyGroup title="Alert aging thresholds">
        <OrgPolicyFieldGrid>
          <OrgPolicyField
            id="ag-amber"
            label="Amber (Watch)"
            suffix="hours"
            hint="Open alerts older than this show an amber age cue."
          >
            <input
              id="ag-amber"
              type="number"
              min={1}
              max={719}
              className="filter-input"
              value={policy.amberHours}
              onChange={(e) => setPolicy((prev) => ({ ...prev, amberHours: Number(e.target.value) }))}
            />
          </OrgPolicyField>
          <OrgPolicyField
            id="ag-red"
            label="Red (Critical age)"
            suffix="hours"
            hint="Must be greater than Amber. Marks long-waiting open alerts."
          >
            <input
              id="ag-red"
              type="number"
              min={2}
              max={720}
              className="filter-input"
              value={policy.redHours}
              onChange={(e) => setPolicy((prev) => ({ ...prev, redHours: Number(e.target.value) }))}
            />
          </OrgPolicyField>
        </OrgPolicyFieldGrid>
      </OrgPolicyGroup>

      <OrgPolicyGroup
        title="Approval deadlines"
        note="Leave a field blank to keep deadlines off for that request type."
      >
        <OrgPolicyFieldGrid>
          {APPROVAL_DEADLINE_FIELDS.map((field) => (
            <OrgPolicyField
              key={field.key}
              id={`ag-deadline-${field.key}`}
              label={field.label}
              suffix="hours"
            >
              <input
                id={`ag-deadline-${field.key}`}
                type="number"
                min={1}
                max={720}
                className="filter-input"
                placeholder="Off"
                value={deadlines[field.key] ?? ''}
                onChange={(e) => setDeadlines((prev) => ({ ...prev, [field.key]: e.target.value }))}
              />
            </OrgPolicyField>
          ))}
        </OrgPolicyFieldGrid>
      </OrgPolicyGroup>

      <OrgPolicyGroup title="OM escalation rules">
        <div className="org-policy-info-card">
          <strong>What routes to Approval Center</strong>
          <ul className="org-policy-escalation-list">
            <li>Credit investigations above the Branch Manager credit approval ceiling</li>
            <li>Inter-branch / warehouse inventory transfers pending approval</li>
            <li>Central warehouse restock submissions</li>
            <li>Customer branch transfers in Pending OM status</li>
          </ul>
        </div>
      </OrgPolicyGroup>

      <OrgPolicyGroup
        title="Approved SAW formula"
        note="Weights are standardized for CORVEX and are not editable here. Sales Agents do not use SAW."
      >
        <div className="org-policy-info-card">
          <strong>Collection priority (locked)</strong>
          <ul className="org-policy-saw-weights">
            <li>40% outstanding balance</li>
            <li>30% days overdue</li>
            <li>30% Haversine distance (branch → customer)</li>
          </ul>
        </div>
      </OrgPolicyGroup>
    </OrgPolicyLayout>
  );
}
