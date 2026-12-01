import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorName } from '../src/author.js';

test('authorName joins first and last', () => {
  assert.equal(authorName({ author: { first: 'Sam', last: 'Rivera' } }), 'Sam Rivera');
});
test('authorName falls back to Anonymous', () => {
  assert.equal(authorName({}), 'Anonymous');
  assert.equal(authorName({ author: {} }), 'Anonymous');
});
