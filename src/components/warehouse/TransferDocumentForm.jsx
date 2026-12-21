import { useEffect, useMemo, useState } from 'react';
import {
  createBranchVehicle,
  createInventoryTransfer,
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
import { confirmAction } from '../shared/confirmAction.jsx';

function manilaTodayInput() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/**
 * Multi-product transfer request form.
 * Optional prefills: initialProductId from product detail shortcut.
 */
export function TransferDocumentForm({
  navigate,
  showToast,
  initialProductId = '',
  cancelTo = '/warehouse/transfers?tab=requests',
}) {
  const user = getCurrentUser();
  const sourceBranchId = user?.branch?.id;
  const [branchStock, setBranchStock] = useState([]);
  const [branches, setBranches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [destination, setDestination] = useState('');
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

  useEffect(() => {
    async function load() {
      setLoading(true);
      const [invRes, branchRes] = await Promise.all([
        fetchBranchInventory(),
        fetchInventoryBranches(),
      ]);
      if (invRes.success) setBranchStock(invRes.data || []);
      if (branchRes.success) setBranches(branchRes.data || []);
      setLoading(false);
    }
    load();
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function loadVehicles() {
      if (!deliveryDate) {
        setVehicles([]);
        return;
      }
      setLoadingVehicles(true);
      const result = await fetchBranchVehicles({ date: deliveryDate });
      if (cancelled) return;
      setLoadingVehicles(false);
      if (result.success) setVehicles(result.data || []);
      else setVehicles([]);
    }
    loadVehicles();
    return () => { cancelled = true; };
  }, [deliveryDate]);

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

  const validateTransfer = () => {
    const nextErrors = {};
    if (!destination) nextErrors.destination = 'Select destination branch.';
    if (!deliveryDate) nextErrors.deliveryDate = 'Expected delivery date is required.';
    else if (deliveryDate < manilaTodayInput()) {
      nextErrors.deliveryDate = 'Expected delivery date cannot be in the past.';
    }
    if (transportAvailable) {
      if (!vehicleId) {
        nextErrors.vehicle = 'Select an available delivery truck for the expected date.';
      } else if (selectedVehicle?.available === false) {
        nextErrors.vehicle = 'Selected vehicle is already booked on this date.';
      }
    } else if (String(notes || '').trim().length < 8) {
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
    if (submitting) return;

    const destinationName = branches.find((branch) => String(branch.branch_id) === String(destination))?.branch_name
      || 'the selected branch';
    const preview = normalized.slice(0, 4).map((line) => {
      const name = lines.find((item) => Number(item.product_id) === Number(line.product_id))?.product_name || 'Product';
      return `${name} · ${line.quantity}`;
    }).join(', ');
    const confirmed = await confirmAction({
      title: 'Submit transfer request',
      message: `This sends ${normalized.length} product line${normalized.length === 1 ? '' : 's'} from ${user?.branch?.name || 'your branch'} to ${destinationName} for approval.`,
      detail: preview,
      confirmLabel: 'Submit request',
    });
    if (!confirmed) return;

    setSubmitting(true);
    const result = await createInventoryTransfer({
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
    else navigate('/warehouse/transfers?tab=requests');
  };

  const totalUnits = useMemo(
    () => lines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0),
    [lines]
  );

  const destinationName = useMemo(
    () => branches.find((b) => String(b.branch_id) === String(destination))?.branch_name || '—',
    [branches, destination]
  );

  if (loading) return <LoadingState message="Loading branch stock…" />;

  return (
    <div className="page">
      <section className="panel form-panel content-panel">
        <h3 style={{ marginTop: 0 }}>New Transfer</h3>

        <div className="form-group">
          <label>Destination branch<span className="required">*</span></label>
          <select className="filter-select" value={destination} onChange={(e) => setDestination(e.target.value)}>
            <option value="">Select destination</option>
            {branches.filter((b) => Number(b.branch_id) !== Number(sourceBranchId)).map((b) => (
              <option key={b.branch_id} value={b.branch_id}>{b.branch_name}</option>
            ))}
          </select>
          {errors.destination ? <p className="form-error">{errors.destination}</p> : null}
        </div>

        <div className="form-group">
          <label>Products<span className="required">*</span></label>
          <div style={{ marginBottom: 10 }}>
            <ProductSearchSelect
              options={availableOptions}
              onSelect={addProduct}
              placeholder="Search product or SKU…"
              emptyLabel="No matching products"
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
                    <th>On hand</th>
                    <th>Available</th>
                    <th>Qty to send</th>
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
            <EmptyState title="No products yet" description="Search and select a product to add." />
          )}
        </div>

        <div className="form-group">
          <label>Expected delivery date<span className="required">*</span></label>
          <input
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
        </div>

        <div className="form-group">
          <label>
            Notes
            {!transportAvailable ? <span className="required">*</span> : null}
          </label>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={transportAvailable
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
          disabled={submitting || !stockOptions.length || !lines.length}
        >
          {submitting ? 'Submitting…' : 'Submit transfer request'}
        </button>
      </div>
      {!stockOptions.length ? (
        <p className="form-error">No products with stock at your branch. Restock first.</p>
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
              <h3 id="transfer-confirm-title">Submit transfer request</h3>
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
              Are you sure you want to submit this transfer request? Please review the transfer details before proceeding.
            </p>
            <div className="panel" style={{ padding: '10px 12px', marginBottom: 4, boxShadow: 'none' }}>
              <div style={{ fontWeight: 650 }}>
                {lines.length} product{lines.length === 1 ? '' : 's'} · +{totalUnits} total units
              </div>
              <div className="muted" style={{ fontSize: '0.85rem', marginTop: 4 }}>
                Destination: {destinationName}
              </div>
              <div className="muted" style={{ fontSize: '0.85rem', marginTop: 4 }}>
                Expected delivery: {deliveryDate || '—'}
                {selectedVehicle ? ` · ${selectedVehicle.label}` : ''}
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
