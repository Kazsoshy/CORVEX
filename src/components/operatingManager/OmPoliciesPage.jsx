import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { TerritoryPoliciesPanel } from '../territories/TerritoryPoliciesPanel';
import { UserPoliciesPanel } from './UserPoliciesPanel';
import { BranchPoliciesPanel } from './BranchPoliciesPanel';
import { CreditPoliciesPanel } from './CreditPoliciesPanel';
import { AlertsGovernancePanel } from './AlertsGovernancePanel';
import { CatalogPoliciesPanel } from './CatalogPoliciesPanel';

export const ORG_POLICY_TABS = [
  { id: 'territories', label: 'Territories' },
  { id: 'users', label: 'User Accounts' },
  { id: 'branches', label: 'Branches' },
  { id: 'catalog', label: 'Catalog Inactivity' },
  { id: 'credit', label: 'Credit & Escalations' },
  { id: 'governance', label: 'Alerts & Governance' },
];

const VALID_TABS = new Set(ORG_POLICY_TABS.map((tab) => tab.id));

export function resolveOrgPolicyTab(search = '') {
  const raw = new URLSearchParams(String(search || '')).get('tab');
  const key = String(raw || '').trim().toLowerCase();
  if (key === 'alerts') return 'governance';
  if (VALID_TABS.has(key)) return key;
  return 'territories';
}

/**
 * OM Org Policies — organization governance hub (not Super Admin technical settings).
 */
export function OmPoliciesPage({ showToast, navigate }) {
  const location = useLocation();
  const [activeTab, setActiveTab] = useState(() => resolveOrgPolicyTab(location.search));

  useEffect(() => {
    setActiveTab(resolveOrgPolicyTab(location.search));
  }, [location.search]);

  const selectTab = (next) => {
    setActiveTab(next);
    if (!navigate) return;
    const params = new URLSearchParams(location.search || '');
    params.set('tab', next);
    navigate(`/operating-manager/operations/settings?${params.toString()}`, { replace: true });
  };

  const panel = useMemo(() => {
    if (activeTab === 'users') return <UserPoliciesPanel showToast={showToast} navigate={navigate} />;
    if (activeTab === 'branches') return <BranchPoliciesPanel showToast={showToast} navigate={navigate} />;
    if (activeTab === 'catalog') return <CatalogPoliciesPanel showToast={showToast} navigate={navigate} />;
    if (activeTab === 'credit') return <CreditPoliciesPanel showToast={showToast} navigate={navigate} />;
    if (activeTab === 'governance') return <AlertsGovernancePanel showToast={showToast} navigate={navigate} />;
    return <TerritoryPoliciesPanel showToast={showToast} navigate={navigate} />;
  }, [activeTab, showToast, navigate]);

  return (
    <div className="page settings-system org-policies-page">
      <header className="settings-hero">
        <div>
          <p className="settings-kicker">Operating Manager</p>
          <h2>Org Policies</h2>
          <p className="muted">
            Organization rules for territories, accounts, branches, catalog review, credit escalations, and alert aging.
            Branch Managers cannot edit these policies.
          </p>
        </div>
      </header>

      <div className="settings-tabs" role="tablist" aria-label="Org policy domains">
        {ORG_POLICY_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            className={activeTab === tab.id ? 'settings-tab active' : 'settings-tab'}
            aria-selected={activeTab === tab.id}
            onClick={() => selectTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <section className="panel form-panel content-panel org-policy-panel">
        {panel}
      </section>
    </div>
  );
}
