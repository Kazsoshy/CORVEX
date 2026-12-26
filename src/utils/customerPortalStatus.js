export function customerPortalAccountStatus(customer) {
  if (customer?.portal_account_status) return customer.portal_account_status;
  const status = String(customer?.portal_status || 'none').toLowerCase();
  if (status === 'active') return 'Active';
  if (status === 'invite_failed') return 'Invitation Failed';
  if (status === 'invited' || status === 'pending' || customer?.user_id) {
    const expiresAt = customer?.portal_invite_expires_at;
    const expired = expiresAt && new Date(expiresAt).getTime() < Date.now();
    if (expired && !customer?.portal_invite_activated_at) return 'Pending Activation';
    return 'Invitation Sent';
  }
  return 'Not Yet Created';
}

export function customerPortalCanInvite(customer) {
  return customerPortalAccountStatus(customer) !== 'Active';
}
