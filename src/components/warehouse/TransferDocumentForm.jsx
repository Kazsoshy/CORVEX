import { useEffect, useMemo, useState } from 'react';
import {
  createBranchVehicle,
  createInventoryTransfer,
  fetchBranchAvailability,
  fetchBranchInventory,
  fetchBranchVehicles,
  fetchInventoryBranches,
} from '../../api/inventoryService.js';
import { getCurrentUser } from '../../api/authService.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { QuantityStepper } from '../shared/QuantityStepper.jsx';
import { NavIcon } from '../../navIcons';
import { ProductSearchSelect } from './ProductSearchSelect.jsx';

function manilaTodayInput() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/**
 * Multi-product transfer form.
 * intent=request: requesting branch pulls stock from a supplying branch.
 * intent=outbound: source branch sends stock to a destination branch.
 */
export function TransferDocumentForm({
  navigate,
  showToast,
  initialProductId = '',
  cancelTo = '/warehouse/transfers?tab=requests',
  intent = 'outbound',
}) {
  const isRequest = intent === 'request';
  const user = getCurrentUser();
  const ownBranchId = user?.branch?.id;
  const [branchStock, setBranchStock] = useState([]);
  const [branches, setBranches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [destination, setDestination] = useState('');
  const [sourceBranch, setSourceBranch] = useState('');
  const [notes, setNotes] = useState('');
  const [deliveryDate, setDeliveryDate] = useState(manilaTodayInput());
  const [transportAvailable, setTransportAvailable] = useState(true);
  const [vehicleId, setVehicleId] = useState('');
  const [vehicles, setVehicles] = useState([]);
  const [loadingVehicles, setLoadingVehicles] = useState(false);
  const [newVehicleLabel, setNewVehicleLabel] = useState('');
  const [newVehiclePlate, setNewVehiclePlate] = useState('');
  const [addingVehicle, setAddingVehicle] = useState(false);
  const [lines, setLines] = useState([]);
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [stockError, setStockError] = useState('');

  useEffect(() => {
    async function load() {
      setLoading(true);
      const branchRes = await fetchInventoryBranches();
      if (branchRes.success) setBranches(branchRes.data || []);
      if (!isRequest) {
        const invRes = await fetchBranchInventory();
        if (invRes.success) setBranchStock(invRes.data || []);
      }
      setLoading(false);
    }
    load();
  }, [isRequest]);

  useEffect(() => {
    if (!isRequest) return undefined;
    let cancelled = false;
    async function loadSupplyingStock() {
      if (!sourceBranch) {
        setBranchStock([]);
        setStockError('');
        return;
      }
      setLoading(true);
      const result = await fetchBranchAvailability({ for_branch_id: sourceBranch });
      if (cancelled) return;
      setLoading(false);
      if (!result.success) {
        setBranchStock([]);
        setStockError(result.message || 'Could not load supplying branch stock.');
        return;
      }
      setStockError('');
      setBranchStock(result.data || []);
      setLines([]);
    }
    loadSupplyingStock();
    return () => { cancelled = true; };
  }, [isRequest, sourceBranch]);

  useEffect(() => {
    let cancelled = false;
    async function loadVehicles() {
      if (!deliveryDate) {
        setVehicles([]);
        return;
      }
      if (isRequest && !sourceBranch) {
        setVehicles([]);
        return;
      }
      setLoadingVehicles(true);
      const result = await fetchBranchVehicles({
        date: deliveryDate,
        ...(isRequest ? { for_branch_id: sourceBranch } : {}),
      });
      if (cancelled) return;
      setLoadingVehicles(false);
      if (result.success) setVehicles(result.data || []);
      else setVehicles([]);
    }
    loadVehicles();
    return () => { cancelled = true; };
  }, [deliveryDate, isRequest, sourceBranch]);

  const availOf = (row) => Number(
    row.available_to_transfer ?? Math.max(0, Number(row.available_stock ?? 0) - Number(row.pending_outbound ?? 0))
  );

  useEffect(() => {
    if (!initialProductId || !branchStock.length) return;
    const row = branchStock.find((r) => String(r.product_id) === String(initialProductId));
    if (!row || availOf(row) <= 0) return;
    setLines((prev) => {
      if (prev.some((line) => String(line.product_id) === String(initialProductId))) return prev;
      return [{
        product_id: Number(row.product_id),
        product_name: row.product_name,
        sku: row.sku,
        on_hand: Number(row.available_stock ?? 0),
        available: availOf(row),
        quantity: '1',
      }];
    });
  }, [initialProductId, branchStock]);

  const stockOptions = useMemo(
    () => branchStock.filter((r) => availOf(r) > 0),
    [branchStock]
  );

  const availableOptions = useMemo(
    () => stockOptions.filter((r) => !lines.some((line) => Number(line.product_id) === Number(r.product_id))),
    [stockOptions, lines]
  );

  const addProduct = (row) => {
    if (!row) return;
    if (lines.some((line) => Number(line.product_id) === Number(row.product_id))) {
      showToast('That product is already on this transfer.', 'error');
      return;
    }
    setLines((prev) => [...prev, {
      product_id: Number(row.product_id),
      product_name: row.product_name,
      sku: row.sku,
      on_hand: Number(row.available_stock ?? 0),
      available: availOf(row),
      quantity: '1',
    }]);
  };

  const updateQty = (productId, quantity) => {
    setLines((prev) => prev.map((line) => (
      Number(line.product_id) === Number(productId) ? { ...line, quantity } : line
    )));
  };

  const removeLine = (productId) => {
    setLines((prev) => prev.filter((line) => Number(line.product_id) !== Number(productId)));
  };

  const selectedVehicle = useMemo(
    () => vehicles.find((v) => String(v.vehicle_id) === String(vehicleId)),
    [vehicles, vehicleId]
  );

  const availableVehicleCount = useMemo(
    () => vehicles.filter((v) => v.available !== false).length,
    [vehicles]
  );

  const validateTransfer = () => {
    const nextErrors = {};
    if (isRequest) {
      if (!sourceBranch) nextErrors.source = 'Select the supplying branch.';
      if (String(notes || '').trim().length < 8) {
        nextErrors.notes = 'Enter a reason or purpose (at least 8 characters).';
      }
    } else if (!destination) {
      nextErrors.destination = 'Select destination branch.';
    }
    if (!deliveryDate) nextErrors.deliveryDate = 'Expected delivery date is required.';
    else if (deliveryDate < manilaTodayInput()) {
      nextErrors.deliveryDate = 'Expected delivery date cannot be in the past.';
    }
    if (!isRequest && transportAvailable) {
      if (!vehicleId) {
        nextErrors.vehicle = 'Select an available delivery truck for the expected date.';
      } else if (selectedVehicle?.available === false) {
        nextErrors.vehicle = 'Selected vehicle is already booked on this date.';
      }
    } else if (!isRequest && String(notes || '').trim().length < 8) {
      nextErrors.notes = 'Describe alternative delivery arrangements (at least 8 characters).';
    }
    if (!lines.length) nextErrors.lines = 'Add at least one product.';
    const normalized = [];
    for (const line of lines) {
      const qty = Number(line.quantity);
      if (!qty || qty <= 0) {
        nextErrors.lines = `Enter a positive quantity for ${line.product_name}.`;
        break;
      }
      const maxAvail = Number(line.available ?? line.on_hand);
      if (qty > maxAvail) {
        nextErrors.lines = `${line.product_name}: available to transfer is ${maxAvail} (on hand ${line.on_hand}).`;
        break;
      }
      normalized.push({ product_id: line.product_id, quantity: qty });
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) {
      showToast('Please fix the errors.', 'error');
      return null;
    }
    return normalized;
  };

  const addVehicle = async () => {
    if (addingVehicle) return;
    const label = newVehicleLabel.trim();
    if (!label) {
      showToast('Enter a vehicle label.', 'error');
      return;
    }
    setAddingVehicle(true);
    const result = await createBranchVehicle({
      label,
      plate_number: newVehiclePlate.trim() || undefined,
    });
    setAddingVehicle(false);
    if (!result.success) {
      showToast(result.message || 'Could not add vehicle.', 'error');
      return;
    }
    setNewVehicleLabel('');
    setNewVehiclePlate('');
    setVehicleId(String(result.data.vehicle_id));
    showToast('Vehicle added.', 'success');
    const refreshed = await fetchBranchVehicles({ date: deliveryDate });
    if (refreshed.success) setVehicles(refreshed.data || []);
  };

  const openConfirm = () => {
    if (submitting) return;
    if (!validateTransfer()) return;
    setConfirmOpen(true);
  };

  const closeConfirm = () => {
    if (submitting) return;
    setConfirmOpen(false);
  };

  const confirmSubmit = async () => {
    if (submitting) return;
    const normalized = validateTransfer();
    if (!normalized) {
      setConfirmOpen(false);
      return;
    }

    setSubmitting(true);
    const result = await createInventoryTransfer(isRequest
      ? {
        initiation_kind: 'request',
        source_branch_id: Number(sourceBranch),
        notes: notes.trim(),
        requested_delivery_date: deliveryDate,
        lines: normalized,
      }
      : {
        destination_branch_id: Number(destination),
        notes: notes.trim(),
        requested_delivery_date: deliveryDate,
        transport_available: transportAvailable,
        vehicle_id: transportAvailable && vehicleId ? Number(vehicleId) : null,
        lines: normalized,
      });
    setSubmitting(false);
    if (!result.success) {
      showToast(result.message || 'Request failed.', 'error');
      return;
    }
    setConfirmOpen(false);
    showToast(result.message || 'Submitted for manager approval.', 'success');
    const id = result.data?.transfer_id;
    if (id) navigate(`/warehouse/transfers/${id}?from=requests`);
    else navigate('/warehouse/transfers?tab=requests&segment=All');
  };

  const totalUnits = useMemo(
    () => lines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0),
    [lines]
  );

  const partnerName = useMemo(() => {
    const id = isRequest ? sourceBranch : destination;
    return branches.find((b) => String(b.branch_id) === String(id))?.branch_name || '—';
  }, [branches, destination, isRequest, sourceBranch]);

  if (loading && !isRequest) return <LoadingState message="Loading branch stock…" />;
  if (loading && isRequest && !branches.length) return <LoadingState message="Loading branches…" />;

  const requestBlocked = isRequest && sourceBranch && !loading && !stockOptions.length;

  return (
    <div className="page">
      <section className="panel form-panel content-panel">
        <h3 style={{ marginTop: 0 }}>{isRequest ? 'Request inventory' : 'New Transfer'}</h3>
        <p className="muted" style={{ marginTop: 0, fontSize: '0.88rem' }}>
          {isRequest
            ? 'Ask another branch to supply stock. Quantities stay unchanged until the supplying branch ships and your branch confirms receipt.'
            : 'Send stock from your branch to another branch. Quantities stay unchanged until shipment.'}
        </p>

        {isRequest ? (
          <div className="form-group">
            <label htmlFor="supplying-branch">Supplying branch<span className="required">*</span></label>
            <select
              id="supplying-branch"
              className="filter-select"
              value={sourceBranch}
              onChange={(e) => setSourceBranch(e.target.value)}
            >
              <option value="">Select supplying branch</option>
              {branches.filter((b) => Number(b.branch_id) !== Number(ownBranchId)).map((b) => (
                <option key={b.branch_id} value={b.branch_id}>{b.branch_name}</option>
              ))}
            </select>
            {errors.source ? <p className="form-error">{errors.source}</p> : null}
            {stockError ? <p className="form-error">{stockError}</p> : null}
          </div>
        ) : (
          <div className="form-group">
            <label htmlFor="destination-branch">Destination branch<span className="required">*</span></label>
            <select
              id="destination-branch"
              className="filter-select"
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
            >
              <option value="">Select destination</option>
              {branches.filter((b) => Number(b.branch_id) !== Number(ownBranchId)).map((b) => (
                <option key={b.branch_id} value={b.branch_id}>{b.branch_name}</option>
              ))}
            </select>
            {errors.destination ? <p className="form-error">{errors.destination}</p> : null}
          </div>
        )}

        <div className="form-group">
          <label>Products<span className="required">*</span></label>
          <div style={{ marginBottom: 10 }}>
            <ProductSearchSelect
              options={availableOptions}
              onSelect={addProduct}
              placeholder="Search product or SKU…"
              emptyLabel={isRequest && !sourceBranch ? 'Select a supplying branch first' : 'No matching products'}
              disabled={!stockOptions.length}
            />
          </div>
          {errors.lines ? <p className="form-error">{errors.lines}</p> : null}

          {lines.length ? (
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>SKU</th>
                    <th>{isRequest ? 'On hand at supplier' : 'On hand'}</th>
                    <th>Available</th>
                    <th>{isRequest ? 'Qty requested' : 'Qty to send'}</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line) => (
                    <tr key={line.product_id}>
                      <td><strong>{line.product_name}</strong></td>
                      <td><span className="mono-cell">{line.sku || '—'}</span></td>
                      <td>{line.on_hand}</td>
                      <td>{line.available ?? line.on_hand}</td>
                      <td style={{ minWidth: 140 }}>
                        <QuantityStepper
                          value={line.quantity}
                          min={1}
                          max={(line.available ?? line.on_hand) || undefined}
                          onChange={(next) => updateQty(line.product_id, next)}
                          aria-label={`Quantity for ${line.product_name}`}
                        />
                      </td>
                      <td>
                        <button className="icon-action-button danger" type="button" title="Remove" onClick={() => removeLine(line.product_id)}>
                          <NavIcon name="close" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              title="No products yet"
              description={isRequest
                ? 'Select a supplying branch, then add products from that branch’s available stock.'
                : 'Search and select a product to add.'}
            />
          )}
        </div>

        <div className="form-group">
          <label htmlFor="expected-delivery-date">Expected delivery date<span className="required">*</span></label>
          <input
            id="expected-delivery-date"
            type="date"
            className="filter-select"
            min={manilaTodayInput()}
            value={deliveryDate}
            onChange={(e) => setDeliveryDate(e.target.value)}
          />
          {errors.deliveryDate ? <p className="form-error">{errors.deliveryDate}</p> : null}
        </div>

        <div className="form-group">
          <label>Transportation availability<span className="required">*</span></label>
          {isRequest ? (
            <>
              {loadingVehicles ? (
                <LoadingState message="Checking supplying branch vehicles…" />
              ) : (
                <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }} role="status">
                  {!sourceBranch
                    ? 'Select a supplying branch to check delivery trucks for this date.'
                    : availableVehicleCount
                      ? `${availableVehicleCount} delivery vehicle${availableVehicleCount === 1 ? '' : 's'} free at the supplying branch on ${deliveryDate}. The supplying branch assigns the vehicle after approval.`
                      : 'No free delivery vehicle at the supplying branch on this date. You can still submit; the supplying branch can reschedule or assign another arrangement.'}
                </p>
              )}
              {vehicles.length ? (
                <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: '0.85rem' }}>
                  {vehicles.map((v) => (
                    <li key={v.vehicle_id}>
                      {v.label}
                      {v.plate_number ? ` · ${v.plate_number}` : ''}
                      {v.available === false
                        ? ` (booked: ${v.conflict?.transfer_ref || 'another transfer'})`
                        : ' (available)'}
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : (
            <>
              <div className="flex flex-wrap gap-3" style={{ marginBottom: 8 }}>
                <label className="flex items-center gap-2" style={{ minHeight: 44 }}>
                  <input
                    type="radio"
                    name="transport-available"
                    checked={transportAvailable}
                    onChange={() => {
                      setTransportAvailable(true);
                      setErrors((prev) => ({ ...prev, vehicle: undefined, notes: undefined }));
                    }}
                  />
                  Truck available
                </label>
                <label className="flex items-center gap-2" style={{ minHeight: 44 }}>
                  <input
                    type="radio"
                    name="transport-available"
                    checked={!transportAvailable}
                    onChange={() => {
                      setTransportAvailable(false);
                      setVehicleId('');
                      setErrors((prev) => ({ ...prev, vehicle: undefined }));
                    }}
                  />
                  No truck available
                </label>
              </div>
              {transportAvailable ? (
                <>
                  <p className="muted" style={{ margin: '0 0 8px', fontSize: '0.85rem' }}>
                    Pick a delivery truck that is free on the expected date. Add a vehicle below if none are listed.
                  </p>
                  {loadingVehicles ? (
                    <LoadingState message="Checking vehicles…" />
                  ) : (
                    <select
                      className="filter-select"
                      value={vehicleId}
                      onChange={(e) => setVehicleId(e.target.value)}
                      aria-label="Delivery vehicle"
                    >
                      <option value="">Select available vehicle</option>
                      {vehicles.map((v) => (
                        <option
                          key={v.vehicle_id}
                          value={v.vehicle_id}
                          disabled={v.available === false}
                        >
                          {v.label}
                          {v.plate_number ? ` · ${v.plate_number}` : ''}
                          {v.available === false
                            ? ` (booked: ${v.conflict?.transfer_ref || 'another transfer'})`
                            : ' (available)'}
                        </option>
                      ))}
                    </select>
                  )}
                  {errors.vehicle ? <p className="form-error">{errors.vehicle}</p> : null}
                  {!vehicles.length && !loadingVehicles ? (
                    <p className="muted" style={{ marginTop: 8, fontSize: '0.85rem' }}>
                      No vehicles registered for your branch yet. Add one below before submitting.
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-2" style={{ marginTop: 10, alignItems: 'center' }}>
                    <input
                      className="filter-select"
                      style={{ minWidth: 160, flex: 1 }}
                      placeholder="New vehicle label"
                      value={newVehicleLabel}
                      onChange={(e) => setNewVehicleLabel(e.target.value)}
                      disabled={addingVehicle || submitting}
                    />
                    <input
                      className="filter-select"
                      style={{ minWidth: 120, flex: 1 }}
                      placeholder="Plate (optional)"
                      value={newVehiclePlate}
                      onChange={(e) => setNewVehiclePlate(e.target.value)}
                      disabled={addingVehicle || submitting}
                    />
                    <button
                      className="button secondary"
                      type="button"
                      disabled={addingVehicle || submitting}
                      onClick={addVehicle}
                    >
                      {addingVehicle ? 'Adding…' : 'Add vehicle'}
                    </button>
                  </div>
                </>
              ) : (
                <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }} role="status">
                  Managers will see that transportation is unavailable and must arrange an alternative
                  before this transfer can be scheduled for shipping. Stock will not move until approved
                  and shipped.
                </p>
              )}
            </>
          )}
        </div>

        <div className="form-group">
          <label htmlFor="transfer-reason">
            {isRequest ? 'Reason or purpose' : 'Notes'}
            {isRequest || !transportAvailable ? <span className="required">*</span> : null}
          </label>
          <textarea
            id="transfer-reason"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={isRequest
              ? 'Why this branch needs the stock (low stock, customer demand, replacement, etc.)'
              : transportAvailable
                ? 'Reason for transfer (recommended for Branch Head / OM review)'
                : 'Describe alternative arrangements (courier, pickup, later truck date, etc.)'}
          />
          {errors.notes ? <p className="form-error">{errors.notes}</p> : null}
        </div>
      </section>

      <div className="flex justify-end gap-2 mt-4">
        <button className="button secondary" type="button" onClick={() => navigate(cancelTo)} disabled={submitting}>
          Cancel
        </button>
        <button
          className="button"
          type="button"
          onClick={openConfirm}
          disabled={submitting || !lines.length || (isRequest ? !sourceBranch : !stockOptions.length)}
        >
          {submitting ? 'Submitting…' : (isRequest ? 'Submit inventory request' : 'Submit transfer request')}
        </button>
      </div>
      {!isRequest && !stockOptions.length ? (
        <p className="form-error">No products with stock at your branch. Request inventory from another branch, or restock first.</p>
      ) : null}
      {requestBlocked ? (
        <p className="form-error">The supplying branch has no products available to transfer.</p>
      ) : null}

      {confirmOpen ? (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="transfer-confirm-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeConfirm();
          }}
        >
          <div
            className="modal-content"
            style={{ maxWidth: 480 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h3 id="transfer-confirm-title">{isRequest ? 'Submit inventory request' : 'Submit transfer request'}</h3>
              <button
                className="icon-action-button"
                type="button"
                title="Close"
                disabled={submitting}
                onClick={closeConfirm}
              >
                <NavIcon name="close" />
              </button>
            </div>
            <p className="muted" style={{ margin: '0 0 12px', fontSize: '0.88rem' }}>
              {isRequest
                ? 'Submit this inventory request? Stock is not deducted until the supplying branch ships after approval.'
                : 'Are you sure you want to submit this transfer request? Please review the transfer details before proceeding.'}
            </p>
            <div className="panel" style={{ padding: '10px 12px', marginBottom: 4, boxShadow: 'none' }}>
              <div style={{ fontWeight: 650 }}>
                {lines.length} product{lines.length === 1 ? '' : 's'} · {totalUnits} total units
              </div>
              <div className="muted" style={{ fontSize: '0.85rem', marginTop: 4 }}>
                {isRequest ? `Supplying branch: ${partnerName}` : `Destination: ${partnerName}`}
              </div>
              <div className="muted" style={{ fontSize: '0.85rem', marginTop: 4 }}>
                Expected delivery: {deliveryDate || '—'}
                {!isRequest && selectedVehicle ? ` · ${selectedVehicle.label}` : ''}
              </div>
            </div>
            <div className="modal-actions">
              <button
                className="button secondary"
                type="button"
                disabled={submitting}
                onClick={closeConfirm}
              >
                Cancel
              </button>
              <button
                className="button"
                type="button"
                disabled={submitting}
                onClick={confirmSubmit}
              >
                {submitting ? 'Submitting…' : 'Confirm submission'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
