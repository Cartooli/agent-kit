import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requireUser, isAdmin } from '../src/auth.js';

test('requireUser rejects a request with no session', () => {
  assert.equal(requireUser({}).status, 401);
});
test('requireUser rejects a session with no user', () => {
  assert.equal(requireUser({ session: {} }).status, 401);
});
test('requireUser allows a signed-in user', () => {
  assert.equal(requireUser({ session: { userId: 7 } }), null);
});
test('isAdmin ignores case and rejects members', () => {
  assert.equal(isAdmin({ role: 'Admin' }), true);
  assert.equal(isAdmin({ role: 'member' }), false);
  assert.equal(isAdmin(null), false);
});
