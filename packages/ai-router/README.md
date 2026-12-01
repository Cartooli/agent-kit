# ai-router (pilot)

A small, self-contained module that sends each AI request to the cheapest model that is good enough, falls back across providers, caches, enforces token budgets, and can run a candidate route **in shadow** next to the real one.

**Status: pilot. Nothing imports this package and no app calls it.** See `docs/plans/ai-router-pilot.md` for the plan, isolation guarantees and rollout gates.

Plain ESM (`.mjs`), zero dependencies, Node 20+. Hand-written types in `src/types.d.ts` (the repo has no build step or TypeScript toolchain, so none was added).

## Layout

| Path | What |
|---|---|
| `src/router.mjs` | `createRouter`: tier selection, fallback chain, escalation, cache, budget, guard hooks |
| `src/providers/` | provider adapter interface + one OpenAI-compatible adapter and presets (Workers AI, OpenRouter, Groq, Gemini, Bedrock via config, frontier) |
| `src/routes.json` | tiers, models, prices and routes **as data** |
| `src/cache.mjs`, `budget.mjs`, `hooks.mjs`, `cost.mjs` | in-memory cache (swap-in interface), daily budget guard, Turnstile + rate-limit hooks, cost math |
| `src/shadow.mjs` | `shadow` and `shadowRoute` |
| `test/` | unit tests, mocked providers only |
| `evals/` | the offline parallel eval: frozen canary inputs, scoring, `run.mjs`, `compare.mjs` |

## Use (not wired anywhere yet)

```js
import { createDefaultRouter } from '@cartooli/ai-router';
const router = createDefaultRouter();           // providers read their keys from env by NAME
const r = await router.complete({
  route: 'lesson-plan', app: 'demo', user: 'u1', paid: false, json: true,
  messages: [{ role: 'system', content: STABLE_INSTRUCTIONS }, { role: 'user', content: input }],
  validate: (res) => ({ ok: looksRight(res.text) }),   // a failure tries the next model, then escalates
});
// r: { text, tier, model, provider, costUsd, listCostUsd, latencyMs, cached, escalated, attempts, ... }
```

Put the long, unchanging instructions first in `messages`: providers that support prompt caching bill the repeated prefix at the cached rate, and the router reads cached-token counts from the response.

## Provider keys (names only)

`AI_ROUTER_CF_ACCOUNT_ID`, `AI_ROUTER_CF_API_TOKEN`, `AI_ROUTER_GROQ_API_KEY`, `AI_ROUTER_OPENROUTER_API_KEY`, `AI_ROUTER_GEMINI_API_KEY`, `AI_ROUTER_FRONTIER_API_KEY` (+ optional `AI_ROUTER_FRONTIER_BASE_URL`), `AI_ROUTER_BEDROCK_API_KEY` + `AI_ROUTER_BEDROCK_BASE_URL`. A provider without its key is skipped, so with no keys the router cannot spend anything. Turnstile uses `TURNSTILE_SECRET_KEY` when a caller adds that hook.

## Run

```
cd packages/ai-router
node --test test/*.test.mjs                        # unit tests, no network
node evals/run.mjs --mock --out /tmp/ai-router-mock # whole eval pipeline on fake providers
node evals/run.mjs --budget-usd 1                  # live: only variants whose provider keys exist run
node evals/compare.mjs --dir <folder of result json files>
```

Model ids, base URLs and prices in `src/routes.json` are marked `verified: false` where they have not been checked against the provider's docs. Check them before the first live run.
