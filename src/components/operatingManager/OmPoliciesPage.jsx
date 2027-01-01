import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { TerritoryPoliciesPanel } from '../territories/TerritoryPoliciesPanel';
import { UserPoliciesPanel } from './UserPoliciesPanel';
import { BranchPoliciesPanel } from './BranchPoliciesPanel';
import { CreditPoliciesPanel } from './CreditPoliciesPanel';
import { AlertsGovernancePanel } from './AlertsGovernancePanel';
import { CatalogPoliciesPanel } from './CatalogPoliciesPanel';
import { InfoTip } from '../shared/InfoTip.jsx';

const ORG_POLICIES_TIP =
  'Organization rules for territories, accounts, branches, catalog review, credit escalations, alert aging, and approval deadlines. Branch Managers cannot edit these policies.';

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
 * OM Org Policies: organization governance hub (not Super Admin technical settings).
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
    <div className="page org-policies-page">
      <section className="org-policy-shell">
        <div className="org-policies-tabs-row">
          <div className="org-policy-tabs" role="tablist" aria-label="Org policy domains">
            {ORG_POLICY_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                className={activeTab === tab.id ? 'org-policy-tab is-active' : 'org-policy-tab'}
                aria-selected={activeTab === tab.id}
                onClick={() => selectTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <InfoTip placement="end" label="About Org Policies" text={ORG_POLICIES_TIP} />
        </div>

        <div className="org-policy-panel" role="tabpanel">
          {panel}
        </div>
      </section>
    </div>
  );
}
