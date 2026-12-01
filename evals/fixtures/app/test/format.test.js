import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatPrice, slugify } from '../src/format.js';

test('formatPrice pads cents', () => {
  assert.equal(formatPrice(1234), '$12.34');
  assert.equal(formatPrice(5), '$0.05');
});
test('formatPrice handles negatives', () => {
  assert.equal(formatPrice(-100), '-$1.00');
});
test('slugify lowercases and joins words', () => {
  assert.equal(slugify('  Hello, World!  '), 'hello-world');
});
