#!/usr/bin/env bash
# Reads the merge breaker (breaker.json on agent-kit's public `breaker` branch, written by the weekly
# ledger) and prints the state a gate should use now: open, tripped, or unreadable. A hand override
# in the file wins until its `until` passes. Unreadable fails closed: the gate treats it as tripped.
# BREAKER_URL overrides the address; BREAKER_FILE reads a local file instead (tests).
set -uo pipefail
url=${BREAKER_URL:-https://raw.githubusercontent.com/Cartooli/agent-kit/breaker/breaker.json}
json=""
if [ -n "${BREAKER_FILE:-}" ]; then
  json=$(cat "$BREAKER_FILE" 2>/dev/null || true)
else
  for i in 1 2 3; do
    json=$(curl -fsSL --max-time 10 "$url" 2>/dev/null) && break
    json=""
    sleep "$i"
  done
fi
now=${BREAKER_NOW:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}
state=$(printf '%s' "$json" | jq -r --arg now "$now" '
  def ok: . == "open" or . == "tripped";
  (.override // null) as $o
  | if ($o != null) and ($o.state | ok) and (($o.until // null) == null or ($o.until > $now)) then $o.state
    elif (.state | ok) then .state
    else "unreadable" end' 2>/dev/null)
case "$state" in open|tripped) echo "$state" ;; *) echo unreadable ;; esac
