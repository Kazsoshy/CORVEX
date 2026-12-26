import assert from 'node:assert/strict';
import test from 'node:test';
import {
  barangayMatches,
  buildCustomerGeocodeQueries,
  cityMatches,
  customerAddressParts,
  pickCustomerGeocodeMatch,
  streetMatches,
} from '../lib/customerGeocode.js';

const quimpoMatina = {
  lat: '7.0513922',
  lon: '125.5817810',
  type: 'primary',
  class: 'highway',
  display_name: 'Quimpo Boulevard, San Francisco, Matina, Davao City, Philippines',
  address: {
    road: 'Quimpo Boulevard',
    suburb: 'Matina',
    city: 'Davao City',
  },
};

const rizalSainz = {
  lat: '6.9515308',
  lon: '126.2183801',
  type: 'primary',
  class: 'highway',
  display_name: 'Rizal Street, Magsaysay, Sainz, Mati, Philippines',
  address: {
    road: 'Rizal Street',
    suburb: 'Sainz',
    city: 'Mati',
  },
};

const purokTugbok = {
  lat: '7.1441263',
  lon: '125.5439874',
  type: 'neighbourhood',
  class: 'place',
  display_name: 'Purok 3, Tugbok District, Davao City, Philippines',
  address: {
    neighbourhood: 'Purok 3',
    city_district: 'Tugbok District',
    city: 'Davao City',
  },
};

test('customer geocode queries prefer street + barangay + city', () => {
  const queries = buildCustomerGeocodeQueries({
    address_street: 'Quimpo Boulevard',
    address_barangay: 'Matina',
    address_city: 'Davao City',
    address_province: 'Davao del Sur',
  });
  assert.equal(queries[0], 'Quimpo Boulevard, Matina, Davao City, Davao del Sur, Philippines');
});

test('street and city aliases match OSM labels', () => {
  assert.equal(cityMatches('City of General Santos', {
    address: { city: 'General Santos' },
    display_name: 'Pioneer Avenue, General Santos, Philippines',
  }), true);
  assert.equal(streetMatches('Quimpo Boulevard', quimpoMatina), true);
  assert.equal(barangayMatches('Matina', quimpoMatina), true);
});

test('geocode match accepts a street in the registered barangay', () => {
  const match = pickCustomerGeocodeMatch({
    address_street: 'Quimpo Boulevard',
    address_barangay: 'Matina',
    address_city: 'Davao City',
  }, [quimpoMatina]);
  assert.equal(match.latitude, 7.0513922);
  assert.equal(match.longitude, 125.581781);
});

test('geocode match rejects a street in a different barangay', () => {
  const match = pickCustomerGeocodeMatch({
    address_street: 'Rizal Street',
    address_barangay: 'Central',
    address_city: 'Mati City',
  }, [rizalSainz]);
  assert.equal(match, null);
});

test('geocode match rejects a same-name place in the wrong district', () => {
  const match = pickCustomerGeocodeMatch({
    address_street: 'Purok 3',
    address_barangay: 'Matina',
    address_city: 'Davao City',
  }, [purokTugbok]);
  assert.equal(match, null);
});

test('composed address fills missing street, barangay, and city parts', () => {
  const parts = customerAddressParts({
    address: 'Purok 3, Matina, Davao City',
  });
  assert.equal(parts.address_street, 'Purok 3');
  assert.equal(parts.address_barangay, 'Matina');
  assert.equal(parts.address_city, 'Davao City');
  const match = pickCustomerGeocodeMatch(parts, [purokTugbok]);
  assert.equal(match, null);
});
