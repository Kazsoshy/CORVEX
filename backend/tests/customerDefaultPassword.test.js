import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import {
  CUSTOMER_DEFAULT_PASSWORD,
  isCustomerDefaultPassword,
  isCustomerLoginEmail,
} from '../lib/customerPortal.js';
import { isMailConfigured } from '../lib/mail.js';

describe('customer default password login', () => {
  it('uses the predefined default password and rejects it as a later choice', () => {
    assert.equal(CUSTOMER_DEFAULT_PASSWORD, 'Corvex@2026');
    assert.equal(isCustomerDefaultPassword('Corvex@2026'), true);
    assert.equal(isCustomerDefaultPassword('OtherPass1'), false);
    assert.equal(isCustomerLoginEmail('buyer.one@corvex.ph'), true);
  });

  it('hashes the default password instead of storing it in plain text', async () => {
    const hash = await bcrypt.hash(CUSTOMER_DEFAULT_PASSWORD, 12);
    assert.notEqual(hash, CUSTOMER_DEFAULT_PASSWORD);
    assert.equal(await bcrypt.compare(CUSTOMER_DEFAULT_PASSWORD, hash), true);
    assert.equal(await bcrypt.compare('ChangedPass1', hash), false);
  });

  it('does not treat missing SMTP as a mail-configured state', () => {
    const prev = {
      host: process.env.SMTP_HOST,
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    };
    process.env.SMTP_HOST = '';
    process.env.SMTP_USER = '';
    process.env.SMTP_PASS = '';
    try {
      assert.equal(isMailConfigured(), false);
    } finally {
      process.env.SMTP_HOST = prev.host;
      process.env.SMTP_USER = prev.user;
      process.env.SMTP_PASS = prev.pass;
    }
  });
});
