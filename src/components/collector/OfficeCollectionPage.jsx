import { useEffect, useMemo, useState } from 'react';
import {
  fetchAccounts,
  fetchCollectorBranchPaymentSettings,
  submitOfficeCollectionBatch,
} from '../../api/collectorService.js';
import {
  formatCustomerDisplayId,
  formatCustomerFullName,
} from '../../utils/customerDisplay';
import { formatCurrency } from '../../utils/formatters.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { confirmAction } from '../shared/confirmAction.jsx';
import { GCashSpotCashPanel } from '../sales/logSale/GCashSpotCashPanel.jsx';

function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

/**
 * Office / walk-in collections: one amount line per member.
 * Each line posts to that member's account (never a lump book total).
 */
export function OfficeCollectionPage({ navigate, showToast }) {
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [candidates, setCandidates] = useState([]);
  const [lines, setLines] = useState([]);
  const [paymentMethod, setPaymentMethod] = useState('Cash');
  const [gcashRef, setGcashRef] = useState('');
  const [gcashProof, setGcashProof] = useState('');
  const [gcashProofError, setGcashProofError] = useState('');
  const [gcashSettings, setGcashSettings] = useState(null);
  const [gcashSettingsLoading, setGcashSettingsLoading] = useState(false);
  const [gcashSettingsError, setGcashSettingsError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setGcashSettingsLoading(true);
      const [res, gcashRes] = await Promise.all([
        fetchAccounts({
          standing: 'with_balance',
          status: 'Active',
          limit: 100,
          page: 1,
        }),
        fetchCollectorBranchPaymentSettings(),
      ]);
      if (!active) return;
      if (res.success) setCandidates(res.data || []);
      else {
        setCandidates([]);
        showToast?.(res.message || 'Failed to load book customers.', 'error');
      }
      if (gcashRes.success && gcashRes.data) {
        setGcashSettings(gcashRes.data);
        setGcashSettingsError('');
      } else {
        setGcashSettings(null);
        setGcashSettingsError(gcashRes.message || 'Branch GCash settings unavailable.');
      }
      setGcashSettingsLoading(false);
      setLoading(false);
    }
    load();
    return () => { active = false; };
  }, [showToast]);

  const available = useMemo(() => {
    const taken = new Set(lines.map((l) => Number(l.customer_id)));
    const q = search.trim().toLowerCase();
    return (candidates || []).filter((c) => {
      const id = Number(c.customer_id || c.id);
      if (taken.has(id)) return false;
      if (money(c.outstandingBalance ?? c.activity?.outstanding_balance) <= 0) return false;
      if (!q) return true;
      const name = formatCustomerFullName(c).toLowerCase();
      const code = String(c.customer_code || '').toLowerCase();
      const phone = String(c.contact_phone || c.phone || '').toLowerCase();
      return name.includes(q) || code.includes(q) || phone.includes(q);
    });
  }, [candidates, lines, search]);

  const addMember = (customer) => {
    const customerId = Number(customer.customer_id || customer.id);
    const outstanding = money(customer.outstandingBalance ?? customer.activity?.outstanding_balance);
    if (!Number.isFinite(customerId) || outstanding <= 0) return;
    setLines((prev) => [
      ...prev,
      {
        customer_id: customerId,
        customer_name: formatCustomerFullName(customer) !== '—'
          ? formatCustomerFullName(customer)
          : customer.customerName,
        customer_code: formatCustomerDisplayId(customer),
        outstanding,
        amount: String(outstanding),
      },
    ]);
    setSearch('');
    setError('');
  };

  const updateAmount = (customerId, amount) => {
    setLines((prev) => prev.map((line) => (
      Number(line.customer_id) === Number(customerId) ? { ...line, amount } : line
    )));
  };

  const removeLine = (customerId) => {
    setLines((prev) => prev.filter((line) => Number(line.customer_id) !== Number(customerId)));
  };

  const totalEntered = useMemo(
    () => lines.reduce((sum, line) => sum + (Number(line.amount) || 0), 0),
    [lines]
  );

  const validate = () => {
    if (!lines.length) {
      setError('Add at least one member who paid in office.');
      return null;
    }
    const payloadLines = [];
    for (const line of lines) {
      const amount = money(line.amount);
      if (!amount || amount <= 0) {
        setError(`Enter an amount for ${line.customer_name}.`);
        return null;
      }
      if (amount > money(line.outstanding) + 0.009) {
        setError(`${line.customer_name}: amount exceeds outstanding (${formatCurrency(line.outstanding)}).`);
        return null;
      }
      payloadLines.push({
        customer_id: line.customer_id,
        amount,
        payment_method: paymentMethod,
        reference_number: paymentMethod === 'GCash' ? gcashRef.trim() : undefined,
        payment_proof_image: paymentMethod === 'GCash' ? gcashProof : undefined,
      });
    }
    if (paymentMethod === 'GCash' && lines.length > 1) {
      setError('GCash is limited to one member per submit. Use Cash for multiple members.');
      return null;
    }
    if (paymentMethod === 'GCash' && gcashRef.trim().length < 6) {
      setError('GCash reference must be at least 6 characters.');
      return null;
    }
    if (paymentMethod === 'GCash' && !gcashProof) {
      setError('Attach a GCash payment proof image.');
      return null;
    }
    if (paymentMethod === 'GCash' && gcashProofError) {
      setError(gcashProofError);
      return null;
    }
    if (paymentMethod === 'GCash' && (!gcashSettings?.configured || !gcashSettings?.gcash_qr_image)) {
      setError('Branch GCash QR is not configured. Use Cash or ask your Branch Manager.');
      return null;
    }
    setError('');
    return payloadLines;
  };

  const submit = async () => {
    if (submitting) return;
    const payloadLines = validate();
    if (!payloadLines) return;

    const confirmed = await confirmAction({
      title: 'Record office collections',
      message: `Post ${payloadLines.length} payment${payloadLines.length === 1 ? '' : 's'} to individual member accounts (${formatCurrency(totalEntered)} total).`,
      detail: 'Each amount updates that member only — not a book lump sum.',
      confirmLabel: 'Record payments',
    });
    if (!confirmed) return;

    setSubmitting(true);
    const result = await submitOfficeCollectionBatch({
      payment_method: paymentMethod,
      lines: payloadLines,
    });
    setSubmitting(false);
    if (!result.success) {
      showToast?.(result.message || 'Failed to record office collections.', 'error');
      return;
    }
    showToast?.(result.message || 'Office collections recorded.', 'success');
    setLines([]);
    setGcashRef('');
    setGcashProof('');
    setGcashProofError('');
    navigate('/collector/history');
  };

  if (loading) return <LoadingState message="Loading your book…" />;

  return (
    <div className="page">
      <section className="panel form-panel content-panel">
        <h3 style={{ marginTop: 0 }}>Office collection</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          Record walk-in payments one member at a time. Each amount posts to that member&apos;s account.
        </p>

        <div className="form-group">
          <label htmlFor="office-pay-method">Payment mode</label>
          <select
            id="office-pay-method"
            className="filter-select"
            value={paymentMethod}
            onChange={(e) => {
              setPaymentMethod(e.target.value);
              setGcashProof('');
              setGcashProofError('');
              setError('');
            }}
          >
            <option value="Cash">Cash</option>
            <option value="GCash">GCash</option>
          </select>
        </div>

        {paymentMethod === 'GCash' ? (
          gcashSettingsLoading ? (
            <p className="muted">Loading branch GCash details…</p>
          ) : (
            <GCashSpotCashPanel
              settings={gcashSettings}
              loading={false}
              amountDue={totalEntered > 0 ? totalEntered : 0}
              reference={gcashRef}
              paymentProof={gcashProof}
              disabled={submitting}
              error={error && !gcashProof ? undefined : undefined}
              proofError={gcashProofError}
              onReferenceChange={(value) => {
                setGcashRef(value);
                setError('');
              }}
              onPaymentProofChange={(value, proofErr) => {
                setGcashProof(value || '');
                setGcashProofError(proofErr || '');
                setError('');
              }}
            />
          )
        ) : null}

        {paymentMethod === 'GCash' && gcashSettingsError && !gcashSettings?.configured ? (
          <p className="form-error" role="alert">{gcashSettingsError}</p>
        ) : null}

        <div className="form-group">
          <label htmlFor="office-member-search">Add member</label>
          <input
            id="office-member-search"
            className="filter-input search"
            type="search"
            placeholder="Search name, code, or phone"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search.trim() ? (
            <div className="corvex-table-wrapper" style={{ marginTop: 8, maxHeight: 220, overflow: 'auto' }}>
              <table className="corvex-table">
                <tbody>
                  {available.slice(0, 12).map((customer) => {
                    const name = formatCustomerFullName(customer) !== '—'
                      ? formatCustomerFullName(customer)
                      : customer.customerName;
                    const outstanding = money(
                      customer.outstandingBalance ?? customer.activity?.outstanding_balance
                    );
                    return (
                      <tr key={customer.customer_id || customer.id}>
                        <td>
                          <strong>{name}</strong>
                          <div className="muted" style={{ fontSize: '0.78rem' }}>
                            {formatCustomerDisplayId(customer)}
                          </div>
                        </td>
                        <td>{formatCurrency(outstanding)}</td>
                        <td>
                          <button
                            className="button secondary"
                            type="button"
                            onClick={() => addMember(customer)}
                          >
                            Add
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {!available.length ? (
                    <tr>
                      <td colSpan={3}>
                        <EmptyState compact title="No matching members with balance" />
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>

        <div className="form-group">
          <label>Payment lines<span className="required">*</span></label>
          {lines.length ? (
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Member</th>
                    <th>Outstanding</th>
                    <th>Amount paid</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line) => (
                    <tr key={line.customer_id}>
                      <td>
                        <strong>{line.customer_name}</strong>
                        {line.customer_code && line.customer_code !== '—' ? (
                          <div className="muted" style={{ fontSize: '0.78rem' }}>{line.customer_code}</div>
                        ) : null}
                      </td>
                      <td>{formatCurrency(line.outstanding)}</td>
                      <td style={{ minWidth: 140 }}>
                        <input
                          className="filter-input"
                          type="number"
                          inputMode="decimal"
                          min={0.01}
                          max={line.outstanding}
                          step={0.01}
                          value={line.amount}
                          onChange={(e) => updateAmount(line.customer_id, e.target.value)}
                          aria-label={`Amount for ${line.customer_name}`}
                          style={{ maxWidth: 120 }}
                        />
                      </td>
                      <td>
                        <button
                          className="button ghost"
                          type="button"
                          onClick={() => removeLine(line.customer_id)}
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              compact
              title="No members yet"
              description="Search and add each member who paid at the office."
            />
          )}
        </div>

        {error ? <p className="form-error">{error}</p> : null}

        <div className="form-actions" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <button className="button" type="button" disabled={submitting || !lines.length} onClick={submit}>
            {submitting ? 'Recording…' : `Record ${lines.length || ''} payment${lines.length === 1 ? '' : 's'}`}
          </button>
          <button className="button secondary" type="button" disabled={submitting} onClick={() => navigate('/collector/accounts')}>
            Cancel
          </button>
          {lines.length ? (
            <span className="muted">Lines total {formatCurrency(totalEntered)}</span>
          ) : null}
        </div>
      </section>
    </div>
  );
}
