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
    detail: 'No catalog inactivity checks. Archive and edit stay manual.',
  },
  {
    value: 'notify',
    label: 'Flag for review',
    detail: 'Marks idle zero-stock products, suppliers, and categories as Review Needed. Nothing is deleted.',
  },
];

export function CatalogPoliciesPanel({ showToast, navigate }) {
  const [policy, setPolicy] = useState(null);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    apiClient.get('/inventory/catalog-policies')
      .then((res) => {
        if (cancelled) return;
        setPolicy(res.data?.data?.inactivity || null);
        setMeta(res.data?.meta || null);
      })
      .catch((err) => {
        if (!cancelled) showToast?.(err.response?.data?.message || 'Failed to load catalog policies.', 'error');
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
    const timer = setTimeout(() => {
      apiClient.get('/inventory/catalog-policies/inactivity-preview', { params: { days } })
        .then((res) => {
          if (!cancelled) setPreview(res.data?.data || null);
        })
        .catch(() => {
          if (!cancelled) setPreview(null);
        })
        .finally(() => {
          if (!cancelled) setPreviewLoading(false);
        });
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [policy, days, daysValid]);

  async function handleSave() {
    if (!policy) return;
    if (policy.mode !== 'off' && !daysValid) {
      showToast?.('Set an inactivity threshold between 14 and 730 days.', 'error');
      return;
    }
    setSaving(true);
    try {
      const res = await apiClient.put('/inventory/catalog-policies', {
        inactivity: {
          ...policy,
          inactivityDays: daysValid ? days : null,
          preserveHistory: true,
        },
      });
      setPolicy(res.data?.data?.inactivity || policy);
      setMeta(res.data?.meta || meta);
      showToast?.(res.data?.message || 'Catalog policies saved.', 'success');
    } catch (err) {
      showToast?.(err.response?.data?.message || 'Failed to save catalog policies.', 'error');
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <OrgPolicyLoading message="Loading catalog policies…" />;
  if (!policy) {
    return (
      <OrgPolicyUnavailable
        title="Catalog policies unavailable"
        description="Could not load catalog inactivity rules. Try again in a moment."
      />
    );
  }

  const set = (patch) => setPolicy((prev) => ({ ...prev, ...patch }));
  const matchCount = preview
    ? (preview.products?.length || 0) + (preview.suppliers?.length || 0) + (preview.categories?.length || 0)
    : null;

  return (
    <OrgPolicyLayout
      title="Catalog Inactivity"
      description="Flags products, suppliers, and categories with zero stock and no activity for the chosen number of days. Historical records stay intact; use Archive only when blockers are clear."
      meta={meta}
      impact={(
        <>
          <p className="org-policy-metric">
            {!daysValid ? '-' : previewLoading ? '…' : (matchCount ?? 0)}
          </p>
          <p className="org-policy-metric-note">
            {!daysValid
              ? 'Enter a valid threshold to preview matching catalog rows.'
              : previewLoading
                ? 'Checking catalog…'
                : matchCount
                  ? `${matchCount} catalog item${matchCount === 1 ? '' : 's'} currently exceed this threshold.`
                  : 'No catalog items currently exceed this threshold.'}
          </p>
          {preview && matchCount ? (
            <OrgPolicyPreviewList>
              {(preview.products || []).slice(0, 2).map((row) => (
                <li key={`p-${row.id}`}>
                  Product {row.name}
                  {row.lastActivityAt ? ` · last ${formatDisplayDateTime(row.lastActivityAt)}` : ''}
                </li>
              ))}
              {(preview.suppliers || []).slice(0, 1).map((row) => (
                <li key={`s-${row.id}`}>Supplier {row.name}</li>
              ))}
              {(preview.categories || []).slice(0, 1).map((row) => (
                <li key={`c-${row.id}`}>Category {row.name}</li>
              ))}
              {matchCount > 4 ? <li>+{matchCount - 4} more</li> : null}
            </OrgPolicyPreviewList>
          ) : null}
        </>
      )}
      links={[
        {
          key: 'products',
          label: 'Open Products →',
          onClick: () => navigate?.('/operating-manager/admin/products'),
        },
        {
          key: 'suppliers',
          label: 'Open Suppliers →',
          onClick: () => navigate?.('/operating-manager/admin/suppliers'),
        },
        {
          key: 'categories',
          label: 'Open Product Categories →',
          onClick: () => navigate?.('/operating-manager/admin/product-categories'),
        },
      ]}
      footer={(
        <div className="org-policy-actions">
          <button type="button" className="button" disabled={saving} onClick={handleSave}>
            {saving ? 'Saving…' : 'Save catalog policies'}
          </button>
        </div>
      )}
    >
      <OrgPolicyGroup title="Threshold">
        <OrgPolicyField
          id="cp-days"
          label="Days without stock or catalog activity"
          suffix="days"
          hint="Choose 14–730 days. Zero-stock idle rows are flagged Review Needed."
        >
          <input
            id="cp-days"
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
          name="catalog-policy-mode"
          value={policy.mode}
          options={MODE_OPTIONS}
          onChange={(mode) => set({ mode })}
        />
      </OrgPolicyGroup>

      <OrgPolicyGroup
        title="Options"
        note="Historical records are always preserved. This policy only flags Review Needed; it never deletes catalog rows."
      >
        <div className="org-policy-check-stack">
          <OrgPolicyCheckRow
            id="cp-notify"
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
