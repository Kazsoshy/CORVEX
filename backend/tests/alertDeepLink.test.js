import test from 'node:test';
import assert from 'node:assert/strict';

// Frontend helper — exercise via dynamic import of the ESM module path used by Vite.
// Mirror key rules here for backend CI without pulling React.

function alertDeepLink(alert, opsBase = '/branch-manager') {
  const raw = String(alert?.linkPath || '').trim();
  if (raw) {
    if (
      raw.startsWith('/operating-manager')
      || raw.startsWith('/branch-manager')
      || raw.startsWith('/sales')
      || raw.startsWith('/collector')
    ) {
      return raw;
    }
    const path = raw.replace(/^\//, '');
    return `${opsBase}/${path}`;
  }
  if (alert?.entityType === 'field_report' && alert.entityId) {
    const tip = `${alert.title || ''} ${alert.type || ''}`.toLowerCase();
    if (tip.includes('refused') || tip.includes('dispute')) {
      return `${opsBase}/field-operations/collectors?desk=needs_decision`;
    }
    return `${opsBase}/field-activity-reports/${alert.entityId}`;
  }
  if (alert?.entityType === 'product') return `${opsBase}/branch-inventory`;
  return `${opsBase}/alerts`;
}

test('refused FAR deep-links to Collector Dispatch Needs decision', () => {
  assert.equal(
    alertDeepLink({
      entityType: 'field_report',
      entityId: 23,
      title: 'Customer Refused: Kevin Navarro',
    }),
    '/branch-manager/field-operations/collectors?desk=needs_decision'
  );
});

test('stockout deep-links to branch inventory via linkPath', () => {
  assert.equal(
    alertDeepLink({ linkPath: 'branch-inventory', entityType: 'product' }),
    '/branch-manager/branch-inventory'
  );
});

test('absolute linkPath is preserved', () => {
  assert.equal(
    alertDeepLink({ linkPath: '/operating-manager/operations/approval-center' }),
    '/operating-manager/operations/approval-center'
  );
});
