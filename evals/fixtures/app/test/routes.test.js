import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPublic } from '../src/routes.js';

test('known public and private routes', () => {
  assert.equal(isPublic('/'), true);
  assert.equal(isPublic('/admin'), false);
});
test('unknown paths are private', () => {
  assert.equal(isPublic('/nope'), false);
});
