import { useEffect, useMemo, useState } from 'react';
import {
  createBranchVehicle,
  fetchBranchVehicles,
  patchInventoryTransfer,
} from '../../api/inventoryService.js';
import { formatDisplayDate, formatDisplayDateTime } from '../../utils/formatters.js';
import { StatusBadge } from '../StatusBadge';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { LoadingState } from '../shared/LoadingState';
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
 * Shared delivery date + transportation panel for transfer detail (source and destination).
 */
export function TransferDeliveryPanel({
  transfer,
  isSourceBranch,
  isDestinationBranch,
  showToast,
  onUpdated,
}) {
  const [vehicles, setVehicles] = useState([]);
  const [loadingVehicles, setLoadingVehicles] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deliveryDate, setDeliveryDate] = useState(
    String(transfer.confirmed_delivery_date || transfer.requested_delivery_date || '').slice(0, 10)
  );
  const [vehicleId, setVehicleId] = useState(
    transfer.vehicle_id != null ? String(transfer.vehicle_id) : ''
  );
  const [notes, setNotes] = useState(transfer.delivery_schedule_notes || '');
  const [newLabel, setNewLabel] = useState('');
  const [newPlate, setNewPlate] = useState('');
  const [addingVehicle, setAddingVehicle] = useState(false);

  const locked = ['Shipped', 'Received', 'Completed', 'Rejected'].includes(transfer.status);
  const minDate = manilaTodayInput();

  const loadVehicles = async (dateValue) => {
    if (!isSourceBranch) return;
    setLoadingVehicles(true);
    const result = await fetchBranchVehicles({
      date: dateValue || undefined,
      exclude_transfer_id: transfer.transfer_id,
    });
    setLoadingVehicles(false);
    if (result.success) setVehicles(result.data || []);
    else setVehicles([]);
  };

  useEffect(() => {
    setDeliveryDate(
      String(transfer.confirmed_delivery_date || transfer.requested_delivery_date || '').slice(0, 10)
    );
    setVehicleId(transfer.vehicle_id != null ? String(transfer.vehicle_id) : '');
    setNotes(transfer.delivery_schedule_notes || '');
  }, [
    transfer.transfer_id,
    transfer.confirmed_delivery_date,
    transfer.requested_delivery_date,
    transfer.vehicle_id,
    transfer.delivery_schedule_notes,
  ]);

  useEffect(() => {
    if (!isSourceBranch) return undefined;
    loadVehicles(deliveryDate);
    return undefined;
  }, [transfer.transfer_id, deliveryDate, isSourceBranch]);

  const selectedVehicle = useMemo(
    () => vehicles.find((v) => String(v.vehicle_id) === String(vehicleId)),
    [vehicles, vehicleId]
  );

  const canSourceEdit = isSourceBranch && !locked && transfer.status !== 'Pending Approval'
    && transfer.status !== 'Submitted';
  const canSourceProposeWhilePending = isSourceBranch && !locked
    && (transfer.status === 'Pending Approval' || transfer.status === 'Submitted');
  const canDestinationConfirm = isDestinationBranch && !locked
    && Boolean(transfer.source_schedule_confirmed_at)
    && !transfer.destination_schedule_confirmed_at;

  const saveSchedule = async ({ confirmSource = false, reschedule = false } = {}) => {
    if (saving) return;
    if (!deliveryDate) {
      showToast('Select a delivery date.', 'error');
      return;
    }
    if ((confirmSource || reschedule) && !vehicleId) {
      showToast('Assign an available vehicle before confirming.', 'error');
      return;
    }
    if (selectedVehicle && selectedVehicle.available === false && confirmSource) {
      showToast('That vehicle is already booked on this date. Pick another or change the date.', 'error');
      return;
    }
    if (confirmSource) {
      const ok = await confirmAction({
        title: 'Confirm delivery schedule',
        message: 'This locks the proposed date and vehicle for destination review.',
        detail: `${deliveryDate} · ${selectedVehicle?.label || 'Vehicle'}`,
        confirmLabel: 'Confirm schedule',
      });
      if (!ok) return;
    }
    setSaving(true);
    const body = {
      requested_delivery_date: deliveryDate,
      confirmed_delivery_date: deliveryDate,
      vehicle_id: vehicleId ? Number(vehicleId) : null,
      delivery_schedule_notes: notes.trim(),
      reschedule: reschedule || undefined,
      confirm_as: confirmSource ? 'source' : undefined,
    };
    const result = await patchInventoryTransfer(transfer.transfer_id, body);
    setSaving(false);
    if (!result.success) {
      showToast(result.message || 'Could not update schedule.', 'error');
      return;
    }
    showToast(result.message || 'Schedule saved.', 'success');
    onUpdated?.();
  };

  const confirmDestination = async () => {
    if (saving) return;
    const ok = await confirmAction({
      title: 'Confirm delivery arrangement',
      message: 'Confirm that the delivery date and transportation from the supplying branch work for your branch.',
      detail: `${formatDisplayDate(transfer.confirmed_delivery_date || transfer.requested_delivery_date)} · ${transfer.vehicle_label || 'Vehicle'}`,
      confirmLabel: 'Confirm arrangement',
    });
    if (!ok) return;
    setSaving(true);
    const result = await patchInventoryTransfer(transfer.transfer_id, {
      confirm_as: 'destination',
    });
    setSaving(false);
    if (!result.success) {
      showToast(result.message || 'Could not confirm schedule.', 'error');
      return;
    }
    showToast(result.message || 'Delivery schedule confirmed.', 'success');
    onUpdated?.();
  };

  const addVehicle = async () => {
    if (addingVehicle) return;
    const label = newLabel.trim();
    if (!label) {
      showToast('Enter a vehicle label.', 'error');
      return;
    }
    setAddingVehicle(true);
    const result = await createBranchVehicle({
      label,
      plate_number: newPlate.trim() || undefined,
    });
    setAddingVehicle(false);
    if (!result.success) {
      showToast(result.message || 'Could not add vehicle.', 'error');
      return;
    }
    setNewLabel('');
    setNewPlate('');
    showToast('Vehicle added.', 'success');
    setVehicleId(String(result.data.vehicle_id));
    await loadVehicles(deliveryDate);
  };

  return (
    <section className="panel content-panel">
      <div className="list-section-header" style={{ marginBottom: 8 }}>
        <h3 style={{ margin: 0 }}>Delivery schedule</h3>
        <StatusBadge status={transfer.delivery_status || 'Pending'} />
      </div>
      <p className="muted" style={{ margin: '0 0 12px', fontSize: '0.88rem' }}>
        Both branches see the same date and vehicle. Shipping waits until delivery status is Scheduled.
      </p>

      <DetailRowsTable rows={[
        {
          label: 'Requested date',
          value: formatDisplayDate(transfer.requested_delivery_date) || '—',
        },
        {
          label: 'Expected arrival',
          value: formatDisplayDate(transfer.confirmed_delivery_date || transfer.requested_delivery_date) || '—',
        },
        {
          label: 'Vehicle',
          value: transfer.vehicle_label
            ? `${transfer.vehicle_label}${transfer.vehicle_plate ? ` (${transfer.vehicle_plate})` : ''}`
            : 'Not assigned',
        },
        {
          label: 'Supplying branch confirmed',
          value: transfer.source_schedule_confirmed_at
            ? `${formatDisplayDateTime(transfer.source_schedule_confirmed_at)}${transfer.source_schedule_confirmed_by_name ? ` · ${transfer.source_schedule_confirmed_by_name}` : ''}`
            : 'Pending',
        },
        {
          label: 'Receiving branch confirmed',
          value: transfer.destination_schedule_confirmed_at
            ? `${formatDisplayDateTime(transfer.destination_schedule_confirmed_at)}${transfer.destination_schedule_confirmed_by_name ? ` · ${transfer.destination_schedule_confirmed_by_name}` : ''}`
            : 'Pending',
        },
        ...(transfer.delivery_schedule_notes
          ? [{ label: 'Coordination notes', value: transfer.delivery_schedule_notes }]
          : []),
      ]} />

      {(canSourceEdit || canSourceProposeWhilePending) && !locked ? (
        <div style={{ marginTop: 16 }}>
          <div className="form-group">
            <label htmlFor={`delivery-date-${transfer.transfer_id}`}>
              Delivery date<span className="required">*</span>
            </label>
            <input
              id={`delivery-date-${transfer.transfer_id}`}
              type="date"
              className="filter-select"
              min={minDate}
              value={deliveryDate}
              onChange={(e) => setDeliveryDate(e.target.value)}
              disabled={saving}
            />
          </div>

          <div className="form-group">
            <label htmlFor={`delivery-vehicle-${transfer.transfer_id}`}>
              Transportation
            </label>
            {loadingVehicles ? (
              <LoadingState message="Checking vehicle availability…" />
            ) : (
              <select
                id={`delivery-vehicle-${transfer.transfer_id}`}
                className="filter-select"
                value={vehicleId}
                onChange={(e) => setVehicleId(e.target.value)}
                disabled={saving}
              >
                <option value="">Select vehicle</option>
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
            {selectedVehicle?.available === false ? (
              <p className="form-error">
                This vehicle is already assigned on this date. Reschedule or choose another vehicle.
              </p>
            ) : null}
          </div>

          {isSourceBranch ? (
            <div className="form-group">
              <label>Add vehicle (this branch)</label>
              <div className="flex flex-wrap gap-2" style={{ alignItems: 'center' }}>
                <input
                  className="filter-select"
                  style={{ minWidth: 160, flex: 1 }}
                  placeholder="Label (e.g. Truck 2)"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  disabled={addingVehicle || saving}
                />
                <input
                  className="filter-select"
                  style={{ minWidth: 120, flex: 1 }}
                  placeholder="Plate (optional)"
                  value={newPlate}
                  onChange={(e) => setNewPlate(e.target.value)}
                  disabled={addingVehicle || saving}
                />
                <button
                  className="button secondary"
                  type="button"
                  disabled={addingVehicle || saving}
                  onClick={addVehicle}
                >
                  {addingVehicle ? 'Adding…' : 'Add'}
                </button>
              </div>
            </div>
          ) : null}

          <div className="form-group">
            <label htmlFor={`delivery-notes-${transfer.transfer_id}`}>Coordination notes</label>
            <textarea
              id={`delivery-notes-${transfer.transfer_id}`}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Reschedule reason or handoff notes"
              disabled={saving}
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2">
            <button
              className="button secondary"
              type="button"
              disabled={saving}
              onClick={() => saveSchedule({ reschedule: Boolean(transfer.source_schedule_confirmed_at) })}
            >
              {saving ? 'Saving…' : transfer.source_schedule_confirmed_at ? 'Reschedule' : 'Save draft'}
            </button>
            {canSourceEdit ? (
              <button
                className="button"
                type="button"
                disabled={saving || !vehicleId || !deliveryDate}
                onClick={() => saveSchedule({ confirmSource: true })}
              >
                Confirm date and vehicle
              </button>
            ) : (
              <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>
                Manager approval is required before you can finalize the delivery schedule.
              </p>
            )}
          </div>
        </div>
      ) : null}

      {canDestinationConfirm ? (
        <div className="flex flex-wrap justify-end gap-2" style={{ marginTop: 16 }}>
          <button
            className="button"
            type="button"
            disabled={saving}
            onClick={confirmDestination}
          >
            {saving ? 'Confirming…' : 'Confirm delivery arrangement'}
          </button>
        </div>
      ) : null}

      {isDestinationBranch && !transfer.source_schedule_confirmed_at && !locked ? (
        <p className="muted" style={{ margin: '12px 0 0', fontSize: '0.88rem' }}>
          Waiting for {transfer.source_branch} to confirm the delivery date and vehicle.
        </p>
      ) : null}
    </section>
  );
}
