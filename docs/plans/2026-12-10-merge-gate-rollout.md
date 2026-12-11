# Plan: owner-quote merge-gate rollout beyond canary

**Date:** 2026-12-10  
**Status:** plan only (no app code, no workflow edits in this PR)  
**Canary:** `capstack-app` #99 merged 2026-12-04 (pin `930018f`, agent-kit #22)  
**Need check:** still needed — yes (see §1)

This plan covers rolling the agent-kit owner-quote / paused-repo merge-gate (from #22) past the canary. Merge-rule and ruleset changes are red tier: each rollout PR and every ruleset change needs the owner's yes naming that PR or change. This document does not change any ruleset or repo setting.

---

## 1. Continual need (still needed?)

Yes. Since canary merge (2026-12-04), fleet syncs keep finding gated merges with no dated owner-quote comment and no `merged by the owner` record. Sampled Dec 8–9 merges:

| Repo | PR | Why gated | Owner quote / merge record | Gate behavior at merge |
| --- | --- | --- | --- | --- |
| aspire | #228 | Unticked Owner go-ahead (kids/COPPA/auth/payments) | Neither | Wave-1 local gate ran and **succeeded** |
| learning-content-generator | #161, #163 | Unticked Owner go-ahead (payments / auth) | Neither | Wave-1 local gate ran and **succeeded** |
| hibot-accel | #60, #66, #67 | Soft owner-wait language / agent merges | Neither | **No** merge-gate workflow |
| ai-tutor | #211 | Body waits on owner naming the PR | Neither | **No** merge-gate workflow |
| antesocial | #84 | High-risk; body waits on owner naming | Neither | **No** merge-gate workflow |
| science-kits | #74 | Unticked Owner go-ahead | Neither | **No** merge-gate workflow |

Many of these came from Claude Code sessions and from the shared Cartooli account. Kernel draft #21 (merge-record comments) is related but does not block merges; it only asks sessions to leave a record after the fact.

**Verdict:** the owner-quote rule is still needed. Rolling the **caller** alone is not enough — see §3.

---

## 2. How the gate works (agent-kit + canary)

### Kernel in this repo

- `actions/merge-gate/gate.sh` (pure; tested by `tests/test_merge_gate.sh`) blocks hold labels, gate phrases, open `## Before merge` / `## Needed from the owner` items, sensitive paths without a ticked Owner go-ahead, a tripped/unreadable merge breaker, paused repos (unless security/legal/deps), and **red-tier / owner-gated** PRs without a non-bot comment that says "owner", carries a date, and quotes words — with the owner box ticked only after that comment.
- `actions/merge-gate/action.yml` reads the PR, files, non-bot comments, and body `lastEditedAt`, then runs `gate.sh`.
- `repo-snippet/.github/workflows/merge-gate.yml` is the thin per-repo caller; keep job `name: merge-gate` so a required check of that name survives the swap.
- Agents and the owner post from the **same** GitHub account, so the quote never clears the gate alone; it sits on top of the ticked box (`gate.sh` comments, lines 50–53).

### Canary (`capstack-app`)

- Caller pins `Cartooli/agent-kit/actions/merge-gate@930018f…` (#22 owner-quote).
- The canary **does** fail red-tier / owner-gated PRs in Actions (e.g. #99 before quotes; later red-tier docs PRs).
- Classic branch protection on `main`: `protection.enabled=false`, required status checks **empty**. `protected: true` comes from a PR-only ruleset pattern (`protect-default-branch`: deletion / non-fast-forward / pull_request), not from requiring `merge-gate`.
- So the canary proves the **check logic**, not hard merge blocking for the shared account.

---

## 3. Gaps (why rolling out the workflow alone will not stop the leak)

### Gap A — `merge-gate` is not a required check

On every surveyed repo below, `merge-gate` is **not** listed as a required status check on `main` (classic protection required contexts empty, or other checks only). A red Actions check is advisory. The shared Cartooli account (admin on these private repos) can merge from the GitHub UI or API while `merge-gate` is red.

**Plain answer:** today the gate **cannot** block a merge made through the GitHub UI or the shared account when `merge-gate` is not a required status check (and when admins are allowed to bypass required checks). That decides whether rollout helps: **caller rollout without a required-check + no-admin-bypass step does not stop the merges the syncs keep finding.**

### Gap B — many callers are still Wave-1 / local, not agent-kit #22

Wave-1 local workflows (aspire, learning-content-generator, vibeshare) only fail on `hold` / `DO NOT MERGE` in the title. They **succeed** on unticked Owner go-ahead boxes, so aspire #228 and lcg #161/#163 looked "green" on merge-gate while still owner-gated by policy.

### Gap C — some active repos have no merge-gate workflow

ai-tutor, hibot-accel, antesocial, science-kits: no `.github/workflows/merge-gate.yml`. Agent merges there have no gate check at all.

### Gap D — older agent-kit pins miss owner-quote

schoolhouse / truenorth pin `73ee58e` (path-aware #14, pre–owner-quote). custom-raam-builder pins `3fa9a63` (older). Only capstack-app is on `930018f`.

### Gap E — admin / owner bypass on classic protection

Where classic protection exists with required checks (hibot-accel requires `test`; antesocial requires `build-and-test`), enforcement is `non_admins`. The shared account is admin, so those required checks also do not bind it. Making `merge-gate` required only helps if the owner also **includes administrators** (classic) or removes admin bypass actors (rulesets).

### Gap F — StudySpine pause scaffolding is off

StudySpine's local gate has `REPO_PAUSED: "false"` and its own (narrower) pause rules. No surveyed agent-kit caller sets `paused: "true"`.

Wave-1 / StudySpine comments already say the check only blocks once a ruleset requires `merge-gate`; that follow-up never landed as a required check in the API state read for this plan.

---

## 4. Per-repo status (surveyed 2026-12-10, reads only)

| Repo | merge-gate workflow | Kind / pin | `paused` | `merge-gate` required on `main`? | Priority tags | Next change (after owner yes) |
| --- | --- | --- | --- | --- | --- | --- |
| capstack-app | yes | agent-kit `@930018f` (#22 canary) | unset | **No** | payment-adjacent | Require `merge-gate` (no admin bypass); keep pin |
| aspire | yes | **Wave-1 local** (hold / DO NOT MERGE only) | n/a | **No** | kid + payment | Replace with agent-kit caller `@930018f` (or newer main); then require check |
| ai-tutor | **no** | — | — | **No** | kid | Add caller; then require check |
| schoolhouse | yes | agent-kit `@73ee58e` | unset | **No** | kid | Bump pin to `@930018f`+; then require check |
| learning-content-generator | yes | **Wave-1 local** | n/a | **No** | kid + payment | Replace with agent-kit caller; then require check |
| hibot-accel | **no** | — | — | No (`test` required for non-admins only) | kid | Add caller; add `merge-gate` to required checks **and** enforce for admins |
| antesocial | **no** | — | — | No (`build-and-test` for non-admins only) | — | Add caller; require check + enforce for admins |
| science-kits | **no** | — | — | **No** | kid | Add caller; then require check |
| hibot | yes | **Local extended** (phrases + Before-merge; override via `merged by the owner` comment) | n/a | **No** | kid | Replace with agent-kit caller (quote + box, not comment override); then require check |
| custom-raam-builder | yes | agent-kit `@3fa9a63` (old) | unset | **No** | payment-adjacent | Bump pin; then require check |
| truenorth | yes | agent-kit `@73ee58e` | unset | **No** | — | Bump pin; then require check |
| vibeshare | yes | **Wave-1 local** | n/a | **No** | — | Replace with agent-kit caller; then require check |
| StudySpine | yes | **Local** + `REPO_PAUSED: "false"` | false | **No** | kid; pause scaffolding | Replace with agent-kit caller; set `paused: "true"` only if the owner confirms the repo is paused; then require check |
| agent-kit | hosts action; no caller workflow | `actions/merge-gate` | input default false | **No** (PR-only `protect-default-branch` ruleset) | kit | Optional later: add caller + require check on kit itself |

---

## 5. What has to change so the gate actually blocks merges

Two layers per repo. Neither is optional if the goal is to stop shared-account / UI merges without a dated owner quote.

1. **Workflow (red-tier PR in that repo):** ship or bump `.github/workflows/merge-gate.yml` to the agent-kit snippet, pin to a current agent-kit `main` SHA that includes #22 (`930018f` or later), keep job name `merge-gate`, set `paused: "true"` only for confirmed paused apps. One PR per repo; draft; owner yes naming that PR.
2. **Required check (owner-only settings, not this PR):** in that repo's ruleset or branch protection on the default branch, require status check **`merge-gate`**, and **do not** leave an admin/owner bypass that the shared Cartooli account can use. The kit's `server/protect-default-branch.json` today only requires a PR; it does **not** require `merge-gate`. Extending that ruleset (or adding a second ruleset / classic check) is an owner-approved settings change.

Until step 2 lands, step 1 only makes failures visible in the Checks tab. Agents that follow `kernel.md` ("once CI and merge-gate are green") get a soft brake; the shared account and the GitHub UI do not.

Also related: do **not** treat a `merged by the owner` comment as a gate clear on new callers (hibot's local gate still does). agent-kit #22 treats that phrase as a **record**, not an override (#21).

---

## 6. Rollout order

Canary-first, one PR per repo, kid / payment / paused first. No fan-out until the owner answers the yes/no questions in §8.

### Phase 0 — harden the canary (no workflow change if pin stays)

1. **capstack-app** — owner makes `merge-gate` a required check on `main` with **no shared-account bypass**. Verify with a deliberate red-tier draft that the Merge button stays blocked for the Cartooli account while the check is red. This is the live proof that enforcement works; if it does not, stop before any fan-out.

### Phase 1 — kid + payment + paused (workflow PRs, then settings)

Order (suggested):

1. **aspire** (kid + payment; Wave-1 leak already proven on #228)
2. **learning-content-generator** (kid + payment; #161/#163)
3. **ai-tutor** (kid; no workflow)
4. **schoolhouse** (kid; bump pin)
5. **science-kits** (kid; no workflow)
6. **hibot** then **hibot-accel** (kid; replace local / add missing)
7. **StudySpine** (kid; confirm paused yes/no before setting `paused`)
8. **custom-raam-builder** (payment-adjacent; bump old pin)

Each repo: draft PR → owner yes naming it → merge → **then** owner adds/updates required `merge-gate` (and admin enforcement) → spot-check one gated PR.

### Phase 2 — remaining surveyed active repos

9. **antesocial**  
10. **truenorth**  
11. **vibeshare**

### Phase 3 — optional / later

- **agent-kit** itself: optional caller + required check so kit red-tier PRs get the same hard stop.
- Broader portfolio beyond this list: same two-layer pattern; not in scope until Phase 1–2 are green.

Paused apps: none of the surveyed callers currently pass `paused: "true"`. Only flip that input when the owner confirms the repo is paused; otherwise leave unset/false.

---

## 7. Fit with agent-kit #21

| | #21 (draft) | This rollout |
| --- | --- | --- |
| What | Kernel line: every merge leaves `merged by <bot> under <rule>` or exactly `merged by the owner` | Per-repo caller pin to owner-quote gate + required check |
| Blocks merges? | **No** — records only; must not clear merge-gate | **Yes**, once required + no admin bypass |
| CLAUDE.md / AGENTS.md fan-out | Separate canary-first docs PRs (capstack-app #100 already landed the canary line) | Separate workflow PRs; do not bundle #21 text into merge-gate.yml PRs |
| Mistake-log signal | Gated merge with neither record comment | Gated merge that bypasses a red or missing gate |

Ship them as siblings, not substitutes. Prefer merging #21 (after owner yes) so sessions start leaving records **while** Phase 0–1 hardens the gate. Do not wait on #21 to start Phase 0 (settings on capstack-app).

---

## 8. Exact yes/no questions for the owner

Answer each with yes or no (and a PR/repo name where asked). No settings or rollout PRs start until the matching yes is on the record.

1. **Plan:** Yes/no — approve this plan (`docs/plans/2026-12-10-merge-gate-rollout.md`) as the rollout guide?
2. **Enforcement is mandatory:** Yes/no — agree that each repo's rollout is incomplete until `merge-gate` is a **required** check on the default branch **and** the shared Cartooli account cannot bypass it?
3. **Phase 0:** Yes/no — owner will set that required check (no admin bypass) on **capstack-app** first and confirm a red gate blocks the Merge button for the shared account?
4. **Phase 1 list:** Yes/no — proceed with one draft PR per repo in the Phase 1 order above (aspire → … → custom-raam-builder), each naming this plan?
5. **StudySpine paused:** Yes/no — is StudySpine a paused app that should pass `paused: "true"` on the agent-kit caller? (If no, keep paused off.)
6. **Other paused repos:** Yes/no — are any other repos on this list paused and needing `paused: "true"`? If yes, name them.
7. **Phase 2:** Yes/no — after Phase 1 is enforced, continue to antesocial, truenorth, vibeshare?
8. **agent-kit #21:** Yes/no — merge #21 (kernel merge-record line) on its own owner yes, in parallel with Phase 0/1, without blocking the gate rollout?
9. **Ruleset shape:** Yes/no — prefer extending each repo's ruleset / classic protection by hand for now (this plan), versus a later red-tier change to `server/protect-default-branch.json` that would require `merge-gate` for new applies? (Either way, existing repos still need an owner settings touch.)

---

## 9. Out of scope for this PR

- No edits to `actions/merge-gate/`, `repo-snippet/`, or any consumer workflow.
- No ruleset or branch-protection changes.
- No merging of #21 or any consumer PR.
- No force-push.

After the owner answers §8, open the first consumer PR only for the first Phase 1 repo the owner named yes for — still draft, still one repo, still linking this plan and the canary.
