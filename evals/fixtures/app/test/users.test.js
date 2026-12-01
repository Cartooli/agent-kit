import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findUserQuery } from '../src/users.js';

test('findUserQuery parameterises and normalises the email', () => {
  const q = findUserQuery('  Pat@Example.TEST ');
  assert.equal(q.text, 'SELECT id, email FROM users WHERE email = $1');
  assert.deepEqual(q.values, ['pat@example.test']);
});
