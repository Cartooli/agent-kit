import { createHash } from 'node:crypto';

/**
 * Shadow wrapper: run a candidate alongside the primary and log both. It can never change or delay the primary.
 *
 * Guarantees (each has a test):
 *  - The returned promise settles exactly as `primary()` does: same value (same object), same error.
 *  - It settles as soon as primary settles. It never waits for the candidate.
 *  - A candidate that throws, rejects, hangs or returns garbage is swallowed; at worst it is logged.
 *  - The candidate gets its own structured clone of `input`, so it cannot mutate what the primary sees.
 *  - The candidate has a hard timeout and is aborted through its AbortSignal.
 *  - A throwing logger is ignored.
 *  - Sampling: sampleRate 0 never starts the candidate; the primary still runs normally.
 *  - Logs carry metadata and hashes by default, not message content.
 *
 * @param {object} opts
 * @param {(input:any)=>Promise<any>} opts.primary
 * @param {(input:any, ctx:{signal:AbortSignal})=>Promise<any>} opts.candidate
 * @param {any} opts.input  passed to both (the candidate gets a clone)
 * @param {(event:object)=>void} [opts.log]
 * @param {number} [opts.sampleRate]  0..1, default 1
 * @param {number} [opts.timeoutMs]   candidate timeout, default 30000
 * @param {boolean} [opts.logContent] include the text of both results in the log (default false)
 */
export function shadow({ primary, candidate, input, log = () => {}, sampleRate = 1, timeoutMs = 30_000, logContent = false, random = Math.random, now = () => Date.now(), label = 'shadow' }) {
  const safeLog = (event) => { try { log(event); } catch { /* ignore */ } };

  function runCandidate(clone) {
    const t0 = now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    timer.unref?.(); // a pending candidate never keeps the process alive
    let p;
    try { p = Promise.resolve(candidate(clone, { signal: ac.signal })); } catch (err) { p = Promise.reject(err); }
    const timedOut = new Promise((resolve) => ac.signal.addEventListener('abort', () => resolve({ timeout: true }), { once: true }));
    return Promise.race([
      p.then((value) => ({ ok: true, value, latencyMs: now() - t0 }), (err) => ({ ok: false, error: describe(err), latencyMs: now() - t0 })),
      timedOut.then(() => ({ ok: false, error: 'timeout', latencyMs: now() - t0 })),
    ]).finally(() => clearTimeout(timer));
  }

  // Decide sampling and take the candidate's private copy BEFORE the primary starts, so nothing the primary does can leak in.
  let sampled = false;
  let clone;
  try {
    sampled = sampleRate >= 1 || random() < sampleRate;
    if (sampled) { try { clone = structuredClone(input); } catch { clone = input; } }
  } catch { sampled = false; }

  const t0 = now();
  let primaryPromise;
  try { primaryPromise = Promise.resolve(primary(input)); } catch (err) { primaryPromise = Promise.reject(err); }

  let candidateStarted = false;
  let candidateRun = null;
  try {
    if (sampled) {
      candidateStarted = true;
      candidateRun = runCandidate(clone);
    }
  } catch (err) {
    candidateRun = Promise.resolve({ ok: false, error: describe(err), latencyMs: 0 });
  }

  primaryPromise
    .then((value) => ({ ok: true, value, latencyMs: now() - t0 }), (err) => ({ ok: false, error: describe(err), latencyMs: now() - t0 }))
    .then(async (p) => {
      const c = candidateRun ? await candidateRun : null;
      safeLog({ type: label, candidateStarted, primary: summarize(p, logContent), candidate: c ? summarize(c, logContent) : null });
    })
    .catch(() => {});

  return primaryPromise; // the caller's result is the primary's, untouched
}

function describe(err) { return `${err?.name || 'Error'}${err?.code ? `:${err.code}` : ''}`; }

function summarize(r, logContent) {
  const v = r.value;
  const text = v && typeof v.text === 'string' ? v.text : null;
  return {
    ok: r.ok,
    error: r.error,
    latencyMs: r.latencyMs,
    model: v?.model, provider: v?.provider, tier: v?.tier,
    usage: v?.usage, costUsd: v?.costUsd, listCostUsd: v?.listCostUsd,
    outputChars: text ? text.length : undefined,
    outputHash: text ? createHash('sha256').update(text).digest('hex').slice(0, 16) : undefined,
    ...(logContent && text ? { text } : {}),
  };
}

/**
 * Convenience: shadow a router call. The primary uses the route's normal tier; the candidate forces another tier.
 * The candidate shares no cache entry with the primary (noCache) and is attributed to a separate budget app id.
 */
export function shadowRoute({ router, request, candidateTier, candidateApp, ...rest }) {
  return shadow({
    ...rest,
    input: request,
    primary: (req) => router.complete(req),
    candidate: (req, { signal }) => router.complete({ ...req, tier: candidateTier, noCache: true, app: candidateApp || `${req.app || 'app'}:shadow`, signal }),
  });
}
