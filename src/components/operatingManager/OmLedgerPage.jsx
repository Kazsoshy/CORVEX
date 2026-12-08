import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { LoadingState } from '../shared/LoadingState';
import {
  LEDGER_TABS,
  buildLedgerUrl,
  ledgerQueryWithoutTab,
  normalizeLedgerTab,
  OM_LEDGER_PATH,
} from '../../utils/omLedgerRoutes.js';

/**
 * Payments & Ledger tab shell (Operating Manager).
 * Hosts the EXISTING Payment History, Digital Receipts and Sales History pages in embedded mode.
 * - Active tab lives in the URL (?tab=payments|receipts|sales); invalid/missing -> payments.
 * - Tab content mounts lazily on first visit.
 * - Payments keeps its filters in the URL, so it is mounted only while active and its last
 *   query is restored on return; Receipts / Sales keep their local filters while hidden.
 * - All filters reset when the user leaves this page (the shell unmounts).
 */
export function OmLedgerPage({ navigate, panels, ledgerPath = OM_LEDGER_PATH }) {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const rawTab = params.get('tab');
  const tab = normalizeLedgerTab(rawTab);

  const [visited, setVisited] = useState(() => [tab]);
  if (!visited.includes(tab)) setVisited([...visited, tab]);

  const paymentsQueryRef = useRef('');

  useEffect(() => {
    if (rawTab !== tab) {
      navigate(buildLedgerUrl(tab, location.search, ledgerPath), { replace: true });
    }
  }, [rawTab, tab, location.search, navigate, ledgerPath]);

  const selectTab = (next) => {
    if (next === tab) return;
    if (tab === 'payments') paymentsQueryRef.current = ledgerQueryWithoutTab(location.search);
    navigate(buildLedgerUrl(next, next === 'payments' ? paymentsQueryRef.current : '', ledgerPath));
  };

  return (
    <div className="om-ledger">
      <div className="om-ledger-topbar">
        <div
          className="segmented-control om-ledger-tabs"
          role="tablist"
          aria-label="Payments and ledger"
        >
          {LEDGER_TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              id={`om-ledger-tab-${item.key}`}
              aria-selected={tab === item.key}
              aria-controls={`om-ledger-panel-${item.key}`}
              className={tab === item.key ? 'segment active' : 'segment'}
              onClick={() => selectTab(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div
          id="om-ledger-tab-actions"
          className="om-ledger-tab-actions"
          hidden={tab !== 'payments'}
        />
      </div>

      {tab === 'payments' ? (
        <div role="tabpanel" id="om-ledger-panel-payments" aria-labelledby="om-ledger-tab-payments">
          {panels.payments()}
        </div>
      ) : null}
      {['receipts', 'sales'].map((key) => (visited.includes(key) ? (
        <div
          key={key}
          role="tabpanel"
          id={`om-ledger-panel-${key}`}
          aria-labelledby={`om-ledger-tab-${key}`}
          hidden={tab !== key}
        >
          {panels[key]()}
        </div>
      ) : null))}
    </div>
  );
}

/** Old list URL -> ledger tab, query params preserved. Renders nothing heavy; never mounts the old page. */
export function OmLedgerLegacyRedirect({ navigate, tab, ledgerPath = OM_LEDGER_PATH }) {
  const location = useLocation();
  useEffect(() => {
    navigate(buildLedgerUrl(tab, location.search, ledgerPath), { replace: true });
  }, [navigate, tab, location.search, ledgerPath]);
  return <LoadingState compact message="Redirecting…" />;
}
