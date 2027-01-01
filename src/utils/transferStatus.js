/** Map inventory transfer + delivery fields to the operational request status. */
export function transferWorkflowStatus(transfer) {
  const status = String(transfer?.status || '');
  const delivery = String(transfer?.delivery_status || '');
  if (status === 'Cancelled' || delivery === 'Cancelled') return 'Cancelled';
  if (status === 'Rejected' || delivery === 'Rejected') return 'Rejected';
  if (status === 'Received' || status === 'Completed' || delivery === 'Delivered') return 'Delivered';
  if (status === 'Shipped' || delivery === 'In Transit') return 'In Transit';
  if (delivery === 'Scheduled') return 'Scheduled';
  if (status === 'Approved') return 'Approved';
  return 'Pending';
}

export function isInboundInventoryRequest(transfer) {
  return String(transfer?.initiation_kind || '') === 'request';
}
