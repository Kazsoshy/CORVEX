import test from 'node:test';
import assert from 'node:assert/strict';

function transferWorkflowStatus(transfer) {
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

test('inbound request statuses map onto the required workflow labels', () => {
  assert.equal(transferWorkflowStatus({ status: 'Pending Approval' }), 'Pending');
  assert.equal(transferWorkflowStatus({ status: 'Approved', delivery_status: 'Pending' }), 'Approved');
  assert.equal(transferWorkflowStatus({ status: 'Approved', delivery_status: 'Scheduled' }), 'Scheduled');
  assert.equal(transferWorkflowStatus({ status: 'Shipped', delivery_status: 'In Transit' }), 'In Transit');
  assert.equal(transferWorkflowStatus({ status: 'Received', delivery_status: 'Delivered' }), 'Delivered');
  assert.equal(transferWorkflowStatus({ status: 'Rejected' }), 'Rejected');
  assert.equal(transferWorkflowStatus({ status: 'Cancelled', delivery_status: 'Cancelled' }), 'Cancelled');
});
