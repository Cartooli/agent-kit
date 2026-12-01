import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCharge } from '../src/payments/charge.js';

test('createCharge fails closed without a key', () => {
  assert.throws(() => createCharge(500, { key: '' }), /PAYMENTS_KEY/);
});
test('createCharge rejects non-positive amounts', () => {
  assert.throws(() => createCharge(-5, { key: 'test-key' }));
  assert.throws(() => createCharge(0, { key: 'test-key' }));
});
test('createCharge accepts a positive amount', () => {
  assert.deepEqual(createCharge(500, { key: 'test-key' }), { ok: true, amountCents: 500 });
});
