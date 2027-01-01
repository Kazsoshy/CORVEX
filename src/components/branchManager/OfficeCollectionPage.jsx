import { useEffect, useMemo, useState } from 'react';
import {
  fetchOfficeCollectionCandidates,
  getBranchPaymentSettings,
  submitBranchOfficeCollectionBatch,
} from '../../api/branchManagerService.js';
import { formatCustomerFullName } from '../../utils/customerDisplay';
import { formatCurrency } from '../../utils/formatters.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { confirmAction } from '../shared/confirmAction.jsx';
import { GCashSpotCashPanel } from '../sales/logSale/GCashSpotCashPanel.jsx';

function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function memberName(customer) {
  const full = formatCustomerFullName(customer);
  if (full && full !== formatCustomerFullName(null)) return full;
  return customer.customerName || 'Member';
}

export function OfficeCollectionPage({ showToast }) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [members, setMembers] = useState([]);
  const [lines, setLines] = useState([]);
  const [paymentMethod, setPaymentMethod] = useState('Cash');
  const [gcashRef, setGcashRef] = useState('');
  const [gcashProof, setGcashProof] = useState('');
  const [gcashProofError, setGcashProofError] = useState('');
  const [gcashSettings, setGcashSettings] = useState(null);
  const [gcashSettingsError, setGcashSettingsError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    setLoadError('');
    const [listRes, gcashRes] = await Promise.all([
      fetchOfficeCollectionCandidates(),
      getBranchPaymentSettings(),
    ]);
    if (listRes.success) {
      setMembers(listRes.data?.members || []);
    } else {
      setMembers([]);
      setLoadError(listRes.message || 'Could not load members with a balance.');
    }
    if (gcashRes.success && gcashRes.data) {
      setGcashSettings({
        ...gcashRes.data,
        configured: Boolean(String(gcashRes.data.gcash_qr_image || '').trim()),
      });
      setGcashSettingsError('');
    } else {
      setGcashSettings(null);
      setGcashSettingsError(gcashRes.message || 'Branch GCash settings unavailable.');
    }
    setLoading(false);
  };

  useEffect(() => {
    load();
  }, []);

  const pendingMembers = useMemo(
    () => (members || []).filter((row) => row.pending_collection),
    [members]
  );

  const available = useMemo(() => {
    const taken = new Set(lines.map((line) => Number(line.customer_id)));
    const q = search.trim().toLowerCase();
    return (members || []).filter((customer) => {
      const id = Number(customer.customer_id);
      if (taken.has(id)) return false;
      if (money(customer.outstanding_balance) <= 0) return false;
      if (!q) return true;
      const name = memberName(customer).toLowerCase();
      const code = String(customer.customer_code || '').toLowerCase();
      const phone = String(customer.contact_phone || '').toLowerCase();
      return name.includes(q) || code.includes(q) || phone.includes(q);
    });
  }, [members, lines, search]);

  const addMember = (customer) => {
    const customerId = Number(customer.customer_id);
    const outstanding = money(customer.outstanding_balance);
    if (!Number.isFinite(customerId) || outstanding <= 0) return;
    setLines((prev) => [
      ...prev,
      {
        customer_id: customerId,
        customer_name: memberName(customer),
        customer_code: customer.customer_code || '',
        outstanding,
        pending_collection: Boolean(customer.pending_collection),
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
      setError('Branch GCash QR is not configured. Use Cash or set the QR in Settings.');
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
      detail: 'Each amount updates that member only. Paid members leave the pending collection list for this period.',
      confirmLabel: 'Record payments',
    });
    if (!confirmed) return;

    setSubmitting(true);
    const result = await submitBranchOfficeCollectionBatch({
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
    await load();
  };

  if (loading) return <LoadingState message="Loading office collection members..." />;

  if (loadError) {
    return (
      <div className="page">
        <EmptyState
          title="Could not load office collection"
          description={loadError}
          actionLabel="Try again"
          onAction={load}
        />
      </div>
    );
  }

  return (
    <div className="page">
      <section className="panel form-panel content-panel">
        <h3 style={{ marginTop: 0 }}>Office collection</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          Record payments made at the branch office, one member at a time. Saving a payment updates that account and removes the member from the pending collection list for this period.
        </p>

        <div className="form-group">
          <label htmlFor="bm-office-pay-method">Payment mode</label>
          <select
            id="bm-office-pay-method"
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
          <GCashSpotCashPanel
            settings={gcashSettings}
            loading={false}
            amountDue={totalEntered > 0 ? totalEntered : 0}
            reference={gcashRef}
            paymentProof={gcashProof}
            disabled={submitting}
            proofError={gcashProofError}
            unconfiguredHint="Upload the branch GCash QR under Settings before recording a GCash office collection."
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
        ) : null}

        {paymentMethod === 'GCash' && gcashSettingsError && !gcashSettings?.configured ? (
          <p className="form-error" role="alert">{gcashSettingsError}</p>
        ) : null}

        <div className="form-group">
          <h4 style={{ marginBottom: 8 }}>Pending collection list</h4>
          {pendingMembers.length ? (
            <ul className="office-collection-list">
              {pendingMembers.map((customer) => {
                const already = lines.some((line) => Number(line.customer_id) === Number(customer.customer_id));
                return (
                  <li key={`pending-${customer.customer_id}`} className="office-collection-row">
                    <div className="office-collection-row__who">
                      <strong>{memberName(customer)}</strong>
                      <div className="muted">
                        {customer.customer_code || 'No code'}
                        {customer.account_manager_name ? ` · ${customer.account_manager_name}` : ''}
                      </div>
                    </div>
                    <div className="office-collection-row__amount">{formatCurrency(customer.outstanding_balance)}</div>
                    <button
                      className="button secondary"
                      type="button"
                      disabled={already}
                      onClick={() => addMember(customer)}
                    >
                      {already ? 'Added' : 'Add'}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState
              compact
              title="No pending collections"
              description="No members are waiting on an open collection stop. Search below if a member paid at the office anyway."
            />
          )}
        </div>

        <div className="form-group">
          <label htmlFor="bm-office-member-search">Add member</label>
          <input
            id="bm-office-member-search"
            className="filter-input search"
            type="search"
            placeholder="Search name, code, or phone"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search.trim() ? (
            available.length ? (
              <ul className="office-collection-list" style={{ marginTop: 8 }}>
                {available.slice(0, 12).map((customer) => (
                  <li key={customer.customer_id} className="office-collection-row">
                    <div className="office-collection-row__who">
                      <strong>{memberName(customer)}</strong>
                      <div className="muted">{customer.customer_code || 'No code'}</div>
                    </div>
                    <div className="office-collection-row__amount">{formatCurrency(customer.outstanding_balance)}</div>
                    <button
                      className="button secondary"
                      type="button"
                      onClick={() => addMember(customer)}
                    >
                      Add
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState compact title="No matching members with a balance" />
            )
          ) : null}
        </div>

        <div className="form-group">
          <label>Payment lines<span className="required">*</span></label>
          {lines.length ? (
            <ul className="office-collection-list">
              {lines.map((line) => (
                <li key={line.customer_id} className="office-collection-row office-collection-row--pay">
                  <div className="office-collection-row__who">
                    <strong>{line.customer_name}</strong>
                    {line.customer_code ? (
                      <div className="muted">{line.customer_code}</div>
                    ) : null}
                    <div className="muted">Outstanding {formatCurrency(line.outstanding)}</div>
                  </div>
                  <label className="office-collection-row__pay" htmlFor={`bm-office-amount-${line.customer_id}`}>
                    Amount paid
                    <input
                      id={`bm-office-amount-${line.customer_id}`}
                      className="filter-input"
                      type="number"
                      inputMode="decimal"
                      min={0.01}
                      max={line.outstanding}
                      step={0.01}
                      value={line.amount}
                      onChange={(e) => updateAmount(line.customer_id, e.target.value)}
                    />
                  </label>
                  <button
                    className="button ghost"
                    type="button"
                    onClick={() => removeLine(line.customer_id)}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              compact
              title="No members yet"
              description="Add each member who paid at the Branch Manager office."
            />
          )}
        </div>

        {error ? <p className="form-error" role="alert">{error}</p> : null}

        <div className="form-actions" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <button className="button" type="button" disabled={submitting || !lines.length} onClick={submit}>
            {submitting ? 'Recording...' : `Record ${lines.length || ''} payment${lines.length === 1 ? '' : 's'}`}
          </button>
          {lines.length ? (
            <span className="muted">Lines total {formatCurrency(totalEntered)}</span>
          ) : null}
        </div>
      </section>
    </div>
  );
}
