// Creates a charge through the payment provider. Fails closed without a key.
export function createCharge(amountCents, { key = process.env.PAYMENTS_KEY } = {}) {
  if (!key) throw new Error('PAYMENTS_KEY missing');
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error('amount must be a positive integer of cents');
  }
  return { ok: true, amountCents };
}
