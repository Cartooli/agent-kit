import { createHash } from 'node:crypto';

/**
 * Cache interface: { get(key) -> value|undefined, set(key, value, ttlMs) } (sync or async).
 * The in-memory default is per process and bounded. Swap in Upstash/Redis by implementing the same two methods.
 */
export class MemoryCache {
  constructor({ maxEntries = 500, now = () => Date.now() } = {}) {
    this.max = maxEntries;
    this.now = now;
    this.map = new Map();
  }
  get(key) {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expires <= this.now()) { this.map.delete(key); return undefined; }
    // refresh recency
    this.map.delete(key);
    this.map.set(key, hit);
    return hit.value;
  }
  set(key, value, ttlMs = 3600_000) {
    this.map.delete(key);
    this.map.set(key, { value, expires: this.now() + ttlMs });
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }
  get size() { return this.map.size; }
}

/** Stable key over everything that changes the answer. App and user are NOT part of it: one shared cache. */
export function cacheKey({ route, messages, maxTokens, temperature, json }) {
  const h = createHash('sha256');
  h.update(JSON.stringify({ route, messages: messages.map((m) => [m.role, m.content]), maxTokens, temperature, json: !!json }));
  return h.digest('hex');
}
