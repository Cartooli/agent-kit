#!/usr/bin/env bash
# merge-gate core: decides whether a PR is clear to merge.
# Pure function of its inputs (no network), so tests/test_merge_gate.sh can run it.
#
# Inputs (env):
#   PR_TITLE     PR title
#   PR_BODY      PR body (markdown)
#   PR_LABELS    JSON array of label names, e.g. ["hold","docs"]
#   PR_FILES     changed paths, one per line (optional; the action always passes them)
#   BREAKER      merge breaker state: open | tripped | unreadable (the action reads it with
#                read-breaker.sh; unset = open)
#   PR_COMMENTS  JSON array of the PR's conversation comments from non-bot accounts,
#                [{"body": "...", "created_at": "2026-12-03T13:40:00Z"}] (unset = none)
#   PR_BODY_EDITED_AT  when the PR body was last edited (ISO 8601 UTC; the PR's creation time
#                if never edited). A ticked owner box only counts if the body was edited at or
#                after the owner-quote comment, i.e. the box was ticked after the quote.
#   REPO_PAUSED  "true" when this repo is a paused app (the caller passes it; unset = false)
# Exit 0 = clear, 1 = blocked (reason on stderr as a GitHub ::error::), 3 = bad input.
#
# Blocks when:
#   1. the PR has the `hold` label;
#   2. the title or body contains "do not merge", "needs owner yes", "owner-gated" or "gate:";
#   3. the title contains the word HOLD;
#   4. a "## Before merge" section has an unchecked "- [ ]" box;
#   5. a "## Needed from the owner" section has anything other than ticked boxes ("- [x]")
#      or a none-marker ("None", "Nothing", "N/A"). Fail closed: a plain bullet or a
#      sentence there is an open owner item. Post-merge steps belong under "## After merge".
#   6. a changed path is sensitive (migrations, SQL, env files, auth, payments/billing/Stripe,
#      webhooks, COPPA, legal, terms/privacy; the same list as live-check) and "## Needed from
#      the owner" has no ticked "- [x] Owner go-ahead to merge" box. The PR body alone can't
#      clear a risky PR: an agent that forgets the box no longer slips past.
#   7. the merge breaker is tripped (auto-merge reverts climbed; the weekly ledger in Master decides
#      and publishes breaker.json on this repo's `breaker` branch) or its state can't be read, and
#      "## Needed from the owner" has no ticked "- [x] Owner go-ahead to merge" box. Every PR then
#      needs the owner, until two clean weeks reset it.
#   8. the repo is paused (REPO_PAUSED=true) and the PR has none of the labels security, legal,
#      deps (or Dependabot's default `dependencies`). Paused apps take only those fixes
#      (owner, Dec 3, 2026, 8:20 AM ET, Main Hub card t739s7294, batch item 4).
#   9. the PR is red-tier or owner-gated and no PR comment quotes the owner's dated words, or a
#      ticked owner box predates that quote (owner, Dec 3, 2026, 8:20 AM ET, Main Hub card
#      t739s7294, batch item 3). Red-tier or owner-gated means any of: a sensitive path (6), a
#      red-tier path (merge rules: AGENTS.md, CLAUDE.md, merge-gate.yml; pricing), a red-tier
#      label (red, red-tier, tier:red, legal, owner-gated), a tripped or unreadable breaker (7), or
#      any ticked box under "## Needed from the owner". Red-tier paths and labels also need the
#      ticked "Owner go-ahead to merge" box, like sensitive paths.
#      An owner-quote comment is one comment, from a non-bot account, that says "owner", carries a
#      date ("Dec 3, 2026" or "2026-12-03") and quotes words in "straight" or "curly" quotes or a
#      "> " blockquote line. A ticked box releases the block only when the body was last edited at
#      or after that comment was posted: tick (or untick and re-tick) the box after the quote.
# The quote never clears the gate on its own: agents post from the same GitHub account as the
# owner, so a comment can't prove who cleared the gate. It is an extra requirement on top of
# the owner's ticked box, never a substitute. The owner clears the rest by ticking boxes,
# removing the label or editing the text.
set -u

command -v jq >/dev/null 2>&1 || { echo "::error::merge-gate needs jq" >&2; exit 3; }

title=${PR_TITLE-}
body=${PR_BODY-}
labels=${PR_LABELS:-[]}

printf '%s' "$labels" | jq -e 'type == "array"' >/dev/null 2>&1 || { echo "::error::PR_LABELS is not a JSON array" >&2; exit 3; }

comments=${PR_COMMENTS:-[]}
printf '%s' "$comments" | jq -e 'type == "array"' >/dev/null 2>&1 || { echo "::error::PR_COMMENTS is not a JSON array" >&2; exit 3; }

fail() { echo "::error::$1" >&2; exit 1; }

paused=$(printf '%s' "${REPO_PAUSED:-false}" | tr '[:upper:]' '[:lower:]')
if [ "$paused" = "true" ] || [ "$paused" = "1" ] || [ "$paused" = "yes" ]; then
  if ! printf '%s' "$labels" | jq -e 'map(ascii_downcase) | any(. == "security" or . == "legal" or . == "deps" or . == "dependencies")' >/dev/null; then
    fail "This repo is paused: only security, legal and dependency fixes may merge. Label the PR security, legal or deps if it is one; otherwise it waits until the owner unpauses the repo."
  fi
fi

if printf '%s' "$labels" | jq -e 'map(ascii_downcase) | index("hold") != null' >/dev/null; then
  fail "This PR has the 'hold' label. Remove the label once the owner says yes."
fi

title_body=$(printf '%s\n%s' "$title" "$body")
for phrase in 'do not merge' 'needs owner yes' 'owner-gated'; do
  if printf '%s' "$title_body" | grep -qiF -- "$phrase"; then
    fail "The PR title or body contains '$phrase'. Clear that text once the owner says yes."
  fi
done
# "gate:" only as its own word, so "merge-gate:" or "Shared merge-gate: ..." doesn't trip it.
if printf '%s' "$title_body" | grep -qiE '(^|[^[:alnum:]_-])gate:'; then
  fail "The PR title or body contains 'gate:'. Clear that text once the owner says yes."
fi

if printf '%s' "$title" | grep -qiE '(^|[^[:alnum:]_])hold([^[:alnum:]_]|$)'; then
  fail "The PR title contains 'HOLD'. Edit the title once the owner says yes."
fi

# Scan gated sections. HTML comments (template hints) are ignored.
open_items=$(printf '%s\n' "$body" | tr -d '\r' | awk '
  BEGIN { sec = ""; incomment = 0 }
  {
    line = $0
    # strip HTML comments, including ones spanning lines
    out = ""
    while (length(line) > 0) {
      if (incomment) {
        e = index(line, "-->")
        if (e == 0) { line = ""; break }
        line = substr(line, e + 3); incomment = 0
      } else {
        s = index(line, "<!--")
        if (s == 0) { out = out line; line = ""; break }
        out = out substr(line, 1, s - 1); line = substr(line, s + 4); incomment = 1
      }
    }
    l = tolower(out)
    if (l ~ /^[ \t]*##?#?[ \t]/) {
      h = l; sub(/^[ \t]*#+[ \t]+/, "", h); sub(/[ \t:]+$/, "", h)
      if (h ~ /^before merge/) sec = "before"
      else if (h ~ /^needed from the owner/) sec = "needed"
      else sec = ""
      next
    }
    if (sec == "") next
    t = l; gsub(/^[ \t]+|[ \t]+$/, "", t)
    if (t == "") next
    if (sec == "before") {
      if (t ~ /^[-*+][ \t]+\[ \]/) print "before: " t
      next
    }
    # sec == needed: fail closed
    if (t ~ /^[-*+][ \t]+\[[x]\][ \t]+owner go-ahead/) { print "goahead"; print "ticked"; next }
    if (t ~ /^[-*+][ \t]+\[[x]\]/) { print "ticked"; next }
    n = t; sub(/^[-*+][ \t]+/, "", n); gsub(/[.!_*]/, "", n); gsub(/^[ \t]+|[ \t]+$/, "", n)
    if (n == "none" || n == "nothing" || n == "n/a" || n == "na" || n == "nothing needed" || n == "none needed") next
    print "needed: " t
  }
')

goahead=$(printf '%s\n' "$open_items" | grep -c '^goahead$' || true)
ticked=$(printf '%s\n' "$open_items" | grep -c '^ticked$' || true)
open_items=$(printf '%s\n' "$open_items" | grep -vE '^(goahead|ticked)$' | sed '/^$/d' || true)

if [ -n "$open_items" ]; then
  first=$(printf '%s\n' "$open_items" | head -1)
  count=$(printf '%s\n' "$open_items" | wc -l | tr -d ' ')
  case "$first" in
    before:*) fail "An unchecked box sits under 'Before merge' ($count open). Tick each box when it is done." ;;
    *) fail "'Needed from the owner' has $count open item(s), e.g. \"${first#needed: }\". Tick each one as '- [x]' when done, write 'None' if nothing is needed, and move post-merge steps under '## After merge'." ;;
  esac
fi

# Keep this list identical to actions/live-check/decide.sh (tests/test_merge_gate.sh checks it).
sensitive='(^|/)(migrations?|drizzle|prisma)/|\.sql$|(^|/)\.env|(^|/)(auth|stripe|billing|payments?|webhooks?|coppa|legal)([/._-]|$)|(^|/)(auth|middleware|proxy)\.(ts|js|mjs)$|(^|/)(terms|privacy)([/._-]|$)'
hits=$(printf '%s\n' "${PR_FILES-}" | grep -iE "$sensitive" | head -3 | paste -sd, - || true)
if [ -n "$hits" ] && [ "${goahead:-0}" -eq 0 ]; then
  fail "This PR touches sensitive paths ($hits). Add '- [ ] Owner go-ahead to merge (touches <kind>)' under '## Needed from the owner'; it clears once the owner ticks it."
fi

breaker=${BREAKER:-open}
if [ "${goahead:-0}" -eq 0 ]; then
  case "$breaker" in
    tripped) fail "The merge breaker is tripped (reverts of auto-merged PRs climbed), so every PR needs the owner: add '- [ ] Owner go-ahead to merge (merge breaker tripped)' under '## Needed from the owner'; it clears once the owner ticks it." ;;
    unreadable) fail "The merge breaker's state couldn't be read, so the gate fails closed. Re-run this check; if it keeps failing, the owner ticks '- [x] Owner go-ahead to merge' under '## Needed from the owner'." ;;
  esac
fi

# Red tier: merge-rule files and pricing by path, and red-tier labels.
redtier_paths='(^|/)(AGENTS|CLAUDE)\.md$|(^|/)\.github/workflows/merge-gate\.ya?ml$|(^|/)pricing([/._-]|$)'
red_hits=$(printf '%s\n' "${PR_FILES-}" | grep -iE "$redtier_paths" | head -3 | paste -sd, - || true)
red_label=$(printf '%s' "$labels" | jq -r 'map(ascii_downcase) | map(select(. == "red" or . == "red-tier" or . == "tier:red" or . == "legal" or . == "owner-gated")) | first // empty')
if { [ -n "$red_hits" ] || [ -n "$red_label" ]; } && [ "${goahead:-0}" -eq 0 ]; then
  why=${red_hits:-label $red_label}
  fail "This PR is red tier ($why). Add '- [ ] Owner go-ahead to merge (red tier)' under '## Needed from the owner'; it clears only after a PR comment quotes the owner's dated yes and the owner ticks the box."
fi

# Owner quote: red-tier and owner-gated PRs need a comment quoting the owner's dated words,
# posted before the owner box was ticked.
gated=""
[ -n "$hits" ] && gated="sensitive paths"
[ -n "$red_hits" ] || [ -n "$red_label" ] && gated="red tier"
case "$breaker" in tripped|unreadable) [ -z "$gated" ] && gated="merge breaker $breaker" ;; esac
[ -z "$gated" ] && [ "${ticked:-0}" -gt 0 ] && gated="ticked owner box"
if [ -n "$gated" ]; then
  quote_times=$(printf '%s' "$comments" | jq -r '
    .[] | select((.body // "") as $b
      | ($b | test("\\bowner\\b"; "i"))
      and ($b | test("\\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.? +[0-9]{1,2},? +20[0-9]{2}\\b|\\b20[0-9]{2}-[0-9]{2}-[0-9]{2}\\b"; "i"))
      and ($b | test("\"[^\"\\n]{2,}\"|\u201c[^\u201d\\n]{2,}\u201d|(^|\\n) {0,3}> *[^ \\n]"))
    ) | .created_at // ""' 2>/dev/null | sort)
  if [ -z "$quote_times" ]; then
    fail "This PR is owner-gated ($gated): it stays blocked until a PR comment quotes the owner's dated words, e.g. 'owner, Dec 3, 2026, 8:20 AM ET, <source>: \"yes, merge #N\"'. A ticked box does not clear it on its own; tick it after the quote is posted."
  fi
  if [ "${ticked:-0}" -gt 0 ]; then
    edited=${PR_BODY_EDITED_AT:-}
    first_quote=$(printf '%s\n' "$quote_times" | sed '/^$/d' | head -1)
    if [ -z "$edited" ] || [ -z "$first_quote" ] || [[ "$edited" < "$first_quote" ]]; then
      fail "The owner box under '## Needed from the owner' was ticked before the owner-quote comment was posted ($gated). Untick and re-tick it now that the quote is on the PR; a ticked box only releases the block after the quote."
    fi
  fi
fi

echo "merge-gate: clear (no hold label, no gate phrases, no open owner items, no unapproved sensitive or red-tier paths, owner quote present where needed)"
exit 0
