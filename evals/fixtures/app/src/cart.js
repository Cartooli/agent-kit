// Cart math. All amounts are integer cents.
export function subtotal(items) {
  let total = 0;
  for (const item of items) total += item.priceCents * item.qty;
  return total;
}

export function applyDiscount(totalCents, pct) {
  const off = Math.round((totalCents * pct) / 100);
  return Math.max(0, totalCents - off);
}

// Tax in cents, rounded half up.
export function tax(totalCents, ratePct) {
  return Math.round((totalCents * ratePct) / 100);
}
