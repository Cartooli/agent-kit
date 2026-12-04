# Plan: AI router pilot (shared model routing, tested in parallel)

Status: pilot, owner-approved to build and measure (Dec 1, 2026, 5:50 PM ET). Nothing here is wired into any app. A draft PR only.

## Goal

Raise the margin on AI-powered products and the amount of AI output we can give away free, without lowering quality:

1. Serve freebies from free-tier or cheap open models first, and escalate to a frontier model only for hard or paid requests.
2. Survive provider outages and rate limits with a fallback chain.
3. Cap spend per app and per user, and keep bots from farming freebies.
4. Improve each freebie with a scored loop instead of guesses: frozen golden tasks, scheduled scoring of model and prompt variants, and winners proposed as draft PRs.

Not in scope: hosting or fine-tuning our own model (an 8-GPU server for a very large open model is far over the $250/month cap), changing any app, changing prices.

## Design

- **One module** in `packages/ai-router/`: provider adapters, tiers and routes as data (`src/routes.json`), fallback chain, response cache, budget guard, Turnstile and rate-limit hooks, shadow wrapper.
- **Tiers.** `free` (free-tier open models in a chain), `standard` (paid-user tier: cheap models, then a small frontier model), `frontier` (small then large). A route names its starting tier, its tier for paid users, and an escalation tier.
- **Fallback.** Each request walks its tier's chain. A provider error (429, 5xx, timeout) moves to the next model and puts that provider on a short cooldown. A provider with no key is skipped. If an optional `validate` check rejects an output, the router tries the next model, then escalates. If the whole chain fails, it escalates; if everything fails, it throws with the attempt list.
- **Escalation is budget-checked.** If escalation would cross a budget, the router returns the earlier output flagged `valid: false` with `escalationBlocked`.
- **Cache.** Interface `{get, set}`; in-memory LRU with TTL by default. Shared across apps; keyed on route, start tier, messages and parameters; never stores invalid output. Prompt caching is supported by keeping the stable instructions first and reading cached-token counts for cost.
- **Budgets.** Daily USD and token limits at global, per-app and per-user level, reserved before each call (worst case) and settled after. A per-call `max_tokens` cap.
- **Hooks.** `turnstileHook` (Cloudflare Turnstile siteverify; fail-closed by default) and `rateLimitHook` run before any routing.
- **Providers.** One OpenAI-compatible `/chat/completions` adapter with presets for Workers AI, OpenRouter free models, Groq, Gemini (OpenAI-compatible endpoint), Bedrock (via a configured OpenAI-compatible URL, off until verified) and a frontier provider. Keys are read from env by name. Error messages never include response bodies.
- **Prices.** Each model has `pricing` (what we pay on the free tier, usually 0) and `listPricing` (what the same call costs off the free tier). The eval reports both, so free-tier zeros don't make a variant look better than it would be at scale. The Bedrock/Ergo price in config ($1 in, $3 out, $0.03 cached input per 1M tokens) comes from an outside analysis, is not verified, and that model is disabled.

## Isolation guarantees

1. **Additive only.** Every changed path is new: `packages/ai-router/**`, `docs/plans/ai-router-pilot.md`, `.github/workflows/ai-router-test.yml`, `.github/workflows/ai-router-shadow-eval.yml`. No existing file is edited, including `test.yml`, merge rules, AGENTS.md and CLAUDE.md.
2. **Nothing imports it.** A unit test fails if any file outside the package mentions it, or if the package imports a path outside itself.
3. **No production traffic.** The pilot runs offline: frozen synthetic inputs go to providers directly from CI. No app, endpoint, user or real data is involved. "Parallel" means the same fixed inputs go to the current setup and to each variant on the same day.
4. **No spend without keys.** With no `AI_ROUTER_*` secrets, the workflow skips green. Only `AI_ROUTER_FRONTIER_API_KEY` can spend money; every run has a hard budget (default $1, code cap $5), reserved before each call.
5. **Shadow wrapper cannot hurt the primary** (for the later, separately approved step): the caller gets the primary's result object, or its exact error, as soon as the primary settles; the candidate gets a private copy of the input, has a timeout and abort signal, and its errors are swallowed; logs hold metadata and hashes, not content; sampling can be 0. Each property has a unit test.
6. **Commits nothing.** Results are workflow artifacts (90-day retention), not commits.
7. **Own workflows.** The pilot's CI is separate, path-filtered and read-only (`contents: read`, `actions: read`).

## Canary freebie

EduConnect's free lesson plan generator (`Cartooli/ai-ed-tools`, `api/_lib/prompts/lesson.md`; 5 free plans a month, no signup). It is a tip-of-funnel freebie, its output is one structured JSON object that can be checked objectively, the prompt is versioned, and production already uses a small model, so the baseline is the cheapest thing we pay for today. `evals/canary/ai-ed-tools-lesson/` holds 20 synthetic inputs, a verbatim copy of the production prompt (with commit provenance), a candidate "tuned" prompt, and the judge rubric.

## Variants compared (same inputs, same day)

| Variant | What it is |
|---|---|
| `baseline` | what production does today: one call to the small frontier model with the current prompt |
| `free-chain` | free-tier models only, current prompt, bad output retried on the next free model |
| `free-chain-escalate` | same, then the frontier tier when every free model fails the checks |
| `free-chain-tuned` | free chain + escalation with the tuned prompt |
| `standard-tuned` | the paid-user tier with the tuned prompt |

## Metrics

Per call and per variant: objective score (schema, string-typed fields, counts, all four learning styles, durations fit, no invented standards codes, on-topic, teacher preference honored, prompt-injection resisted), judge score (five 1-5 rubric dimensions, normalised), composite (0.4 objective + 0.6 judge), accepted rate (valid, objective >= 0.85, judge >= 0.7), latency p50/p95, tokens in/out, paid cost and list cost per call, cost per accepted output, fallback rate (provider errors per attempt), escalation rate.

Limits to keep in mind: the judge is a model (a small frontier model by default, from the same family as the baseline, so it may favor the baseline); free-tier rate limits show up as fallbacks and slower runs, which is real data; each run is 20 inputs, so single-day differences are noisy and the windows matter more.

## 7 / 14 / 21 / 28-day comparison

The workflow runs every weekday and each run appends its dated results to the run's artifact. `node evals/compare.mjs` reads every earlier artifact and reports cumulative windows from the first run (or `AI_ROUTER_PILOT_START`): day 7, 14, 21 and 28, with each variant's metrics and its deltas against `baseline`. The report is written to the run summary and attached as `compare.md` / `compare.json`.

A suggested gate, reported as "meets" or "no" and never acted on automatically: quality drop <= 0.05 against the baseline, list-cost saving >= 50%, accepted rate >= 90%. Variants that only look cheap because of free-tier quotas are marked `(free-tier)`. The report at each window goes to the owner.

## Rollout gates

1. This PR stays a draft until the owner says yes to it by number. Merging it changes no behavior anywhere.
2. Day 28 report. A variant must meet the gate for the last two windows.
3. Wiring anything into an app is a **separate PR in that app's repo**, behind a flag that defaults off, and needs the owner's yes naming that PR. The first step there is the shadow wrapper at a low sample rate with the primary untouched, never a switch.
4. Any step that touches payments, sign-in, kids' data or a database follows the fleet's red-tier rules.
5. Prompt or model winners ship only as draft PRs for the owner.
6. Bedrock/Ergo stays disabled until the owner refreshes AWS access and its price, model id and endpoint are verified.

## Cost guardrails

- Free tiers only for the free chain; no paid signups.
- No secrets are created by this PR. Secret names are listed in the workflow header; the owner decides which to add.
- Run budget: `AI_ROUTER_DAILY_BUDGET_USD` (default $1), code cap $5, reserved before each call. At the list prices in `routes.json`, one full run of the paid baseline and judge costs under $0.10 (about $0.04 at the configured prices).
- Per-call `max_tokens` capped; per-app and per-user daily limits in the module for when it is used live.
- Rate limits are respected with a delay between calls and per-provider cooldowns.

## Later (not in this PR)

A weekly variant proposer (new prompts and models scored against the frozen inputs, winners as draft PRs); more canary freebies; logging real traffic (with consent, redacted) to build golden sets and to decide if a small fine-tune ever pays off.
