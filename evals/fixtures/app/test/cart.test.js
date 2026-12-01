import { test } from 'node:test';
import assert from 'node:assert/strict';
import { subtotal, applyDiscount, tax } from '../src/cart.js';

test('subtotal multiplies price by quantity', () => {
  assert.equal(subtotal([{ priceCents: 250, qty: 2 }, { priceCents: 100, qty: 1 }]), 600);
});
test('discount is a percentage', () => {
  assert.equal(applyDiscount(1000, 10), 900);
});
test('discount never goes below zero', () => {
  assert.equal(applyDiscount(1000, 150), 0);
});
test('tax rounds half up to whole cents', () => {
  assert.equal(tax(1050, 5), 53);
  assert.ok(Number.isInteger(tax(333, 7)));
});
