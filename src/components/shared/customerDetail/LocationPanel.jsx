import LeafletMap from '../../common/LeafletMap';
import { EmptyState } from '../EmptyState';
import {
  customerDisplayName,
  hasValidCoords,
} from '../../../utils/customerDetailModel.js';

function customerDisplayLabel(customer) {
  return customerDisplayName(customer);
}

export function LocationPanel({
  role: _role,
  customer,
  onNavigate,
  fieldMapAction = null,
}) {
  const pinOk = hasValidCoords(customer);
  const canNavigate = pinOk || Boolean(String(customer?.address || '').trim());

  return (
    <section className="panel content-panel customer-detail-section">
      <div className="flex flex-wrap items-center justify-between gap-2" style={{ marginBottom: 12 }}>
        <h3 className="customer-detail-section__title" style={{ marginBottom: 0 }}>Location</h3>
        <div className="flex flex-wrap gap-2">
          {fieldMapAction}
          {onNavigate ? (
            <button
              className="button secondary"
              type="button"
              style={{ minHeight: 44 }}
              disabled={!canNavigate}
              title={canNavigate ? 'Open navigation' : 'No pin or address'}
              onClick={onNavigate}
            >
              Navigate
            </button>
          ) : null}
        </div>
      </div>

      <p className="muted" style={{ marginTop: 0 }}>{customer.address || 'No address on file'}</p>

      {pinOk ? (
        <LeafletMap
          center={[Number(customer.latitude), Number(customer.longitude)]}
          zoom={15}
          height={260}
          markers={[{
            id: customer.customer_id || customer.id,
            position: [Number(customer.latitude), Number(customer.longitude)],
            popup: customer.address || customerDisplayLabel(customer),
            color: '#153450',
          }]}
        />
      ) : (
        <EmptyState
          title="No map pin"
          description="This customer does not have valid map coordinates yet."
        />
      )}
    </section>
  );
}
