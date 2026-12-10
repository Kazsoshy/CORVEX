import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * Mirror of backend/lib/turnstile.js enablement rules for Node tests.
 */
function isTurnstileEnabled(env = process.env) {
  return Boolean(String(env.TURNSTILE_SITE_KEY || '').trim() && String(env.TURNSTILE_SECRET_KEY || '').trim());
}

test('turnstile disabled when either key is missing', () => {
  assert.equal(isTurnstileEnabled({}), false);
  assert.equal(isTurnstileEnabled({ TURNSTILE_SITE_KEY: 'site' }), false);
  assert.equal(isTurnstileEnabled({ TURNSTILE_SECRET_KEY: 'secret' }), false);
});

test('turnstile enabled when both keys are set', () => {
  assert.equal(
    isTurnstileEnabled({ TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret' }),
    true,
  );
});
