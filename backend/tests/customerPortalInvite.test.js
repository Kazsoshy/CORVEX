import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  portalAccountStatusLabel,
  buildCustomerLoginUrl,
  hashPortalToken,
  isCustomerLoginEmail,
  normalizeCustomerLoginEmail,
  CUSTOMER_DEFAULT_PASSWORD,
  buildCustomerLoginEmail,
  slugCustomerLoginPart,
} from '../lib/customerPortal.js';
import { NON_EMPLOYEE_ROLE_SLUGS } from '../lib/userDependencies.js';
import { buildPortalActivationEmailContent } from '../lib/customerPortalEmail.js';

describe('customer portal invitation helpers', () => {
  it('maps stored portal fields to Sales Agent account statuses', () => {
    assert.equal(portalAccountStatusLabel({ portalStatus: 'none' }), 'Not Yet Created');
    assert.equal(portalAccountStatusLabel({ portalStatus: 'invite_failed', userId: 9 }), 'Invitation Failed');
    assert.equal(portalAccountStatusLabel({ portalStatus: 'active', userId: 9 }), 'Active');
    assert.equal(
      portalAccountStatusLabel({
        portalStatus: 'invited',
        userId: 9,
        inviteExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
      'Invitation Sent'
    );
    assert.equal(
      portalAccountStatusLabel({
        portalStatus: 'invited',
        userId: 9,
        inviteExpiresAt: new Date(Date.now() - 60_000).toISOString(),
      }),
      'Pending Activation'
    );
  });

  it('builds an invitation email with login and activation links and no password', () => {
    const content = buildPortalActivationEmailContent({
      customerFirstName: 'Juan',
      salesAgentName: 'Dela Cruz',
      activationUrl: 'http://localhost:5173/activate-account?token=abc',
      loginUrl: 'http://localhost:5173/customer/login',
      expiresHours: 24,
      companyName: 'Corvex',
    });
    assert.match(content.subject, /activate your Corvex customer account/);
    assert.match(content.text, /Welcome to Corvex/);
    assert.match(content.text, /does not send passwords by email/);
    assert.match(content.text, /http:\/\/localhost:5173\/activate-account\?token=abc/);
    assert.match(content.text, /http:\/\/localhost:5173\/customer\/login/);
    assert.match(content.text, /Customer Dashboard/);
    assert.doesNotMatch(content.text, /temporary password/i);
    assert.doesNotMatch(content.html, /—/);
    assert.equal(buildCustomerLoginUrl().endsWith('/customer/login'), true);
    assert.equal(hashPortalToken('abc').length, 64);
  });

  it('accepts only unique-style Customer login emails ending in @corvex.ph', () => {
    assert.equal(normalizeCustomerLoginEmail('  Name@Corvex.PH '), 'name@corvex.ph');
    assert.equal(isCustomerLoginEmail('name@corvex.ph'), true);
    assert.equal(isCustomerLoginEmail('name@gmail.com'), false);
    assert.equal(isCustomerLoginEmail('name@corvex.ph.example'), false);
    assert.equal(isCustomerLoginEmail(''), false);
  });

  it('keeps the customer default password as the assigned first-login secret', () => {
    assert.equal(CUSTOMER_DEFAULT_PASSWORD, 'Corvex@2026');
  });

  it('builds a mandatory @corvex.ph login identifier from the customer name', () => {
    assert.equal(slugCustomerLoginPart('Dela Cruz'), 'delacruz');
    assert.equal(buildCustomerLoginEmail('Juan', 'Dela Cruz'), 'juan.delacruz@corvex.ph');
    assert.equal(buildCustomerLoginEmail('José', "O'Neil"), 'jose.oneil@corvex.ph');
    assert.equal(isCustomerLoginEmail(buildCustomerLoginEmail('', '')), true);
  });

  it('keeps User Management employee-only for Customer roles', () => {
    assert.equal(NON_EMPLOYEE_ROLE_SLUGS.has('customer'), true);
    assert.equal(NON_EMPLOYEE_ROLE_SLUGS.has('client'), true);
    assert.equal(NON_EMPLOYEE_ROLE_SLUGS.has('sales_staff'), false);
  });
});
