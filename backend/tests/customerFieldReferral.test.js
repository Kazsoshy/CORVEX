import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  inferRequestType,
  mapPurchaseRequestRow,
  purchaseRequestCustomerNotice,
  splitPersonName,
  validateReferralPayload,
  referralStatusForVisit,
  userCanManagePurchaseRequest,
} from '../lib/purchaseRequests.js';

describe('customer field referral', () => {
  it('requires a first and last name, phone, and address', () => {
    assert.equal(splitPersonName('Liza'), null);
    assert.deepEqual(splitPersonName('Liza Magno'), { first_name: 'Liza', last_name: 'Magno' });
    assert.match(
      validateReferralPayload({ referred_full_name: 'Liza', referred_phone: '09171230001', referred_address: 'Matina, Davao City' }),
      /first and last name/i
    );
    assert.equal(
      validateReferralPayload({
        referred_full_name: 'Liza Magno',
        referred_phone: '09171230001',
        referred_address: 'Purok 3, Matina, Davao City',
      }),
      null
    );
  });

  it('treats stored referral rows as visits to the referred person', () => {
    const mapped = mapPurchaseRequestRow({
      request_type: 'referral',
      customer_name: 'Ana Cruz',
      customer_id: 10,
      referred_full_name: 'Liza Magno',
      referred_phone: '09171230001',
      referred_address: 'Matina',
      referred_customer_id: 44,
      items: [],
    });
    assert.equal(inferRequestType(mapped), 'referral');
    assert.equal(mapped.visit_name, 'Liza Magno');
    assert.equal(mapped.visit_customer_id, 44);
    assert.equal(mapped.referred_by_name, 'Ana Cruz');
  });

  it('does not place an unlocated prospect at the referrer location', () => {
    const mapped = mapPurchaseRequestRow({
      request_type: 'referral',
      referred_full_name: 'Liza Magno',
      latitude: 7.1,
      longitude: 125.6,
      address: 'Referrer address',
      items: [],
    });
    assert.equal(mapped.latitude, null);
    assert.equal(mapped.longitude, null);
    assert.equal(mapped.visit_address, null);
  });

  it('limits a referral to the selected sales agent', () => {
    const row = { request_type: 'referral', sales_agent_id: 5, assigned_sales_agent_id: 6 };
    assert.equal(userCanManagePurchaseRequest({ id: 5 }, row), true);
    assert.equal(userCanManagePurchaseRequest({ id: 6 }, row), false);
  });

  it('derives referral status from the visit outcome', () => {
    assert.equal(referralStatusForVisit({ status: 'Pending Visit' }), null);
    assert.equal(referralStatusForVisit({ status: 'Completed', visit_outcome: 'Interested' }), 'Confirmed');
    assert.equal(referralStatusForVisit({ status: 'Completed', visit_outcome: 'Not interested' }), 'Rejected');
    assert.equal(referralStatusForVisit({ status: 'Completed', visit_outcome: 'Not home' }), 'In Review');
    assert.equal(referralStatusForVisit({ status: 'Unsuccessful Visit' }), 'In Review');
  });

  it('keeps assistance notes classified even when request_type defaulted to purchase', () => {
    assert.equal(
      inferRequestType({ request_type: 'purchase', notes: '[Assistance] Need a visit', items: [] }),
      'assistance'
    );
  });

  it('notifies the referring customer about a referral without invoice wording', () => {
    const notice = purchaseRequestCustomerNotice({
      requestId: 11,
      status: 'Confirmed',
      requestType: 'referral',
    });
    assert.equal(notice.title, 'Referral confirmed');
    assert.match(notice.message, /visit/i);
    assert.doesNotMatch(notice.message, /invoice/i);
  });
});
