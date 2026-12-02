# Merge breaker state

`breaker.json` is the merge breaker: `open` (the merge rule as written) or `tripped` (every PR
needs the owner's go-ahead). The weekly ledger in Master writes it; the merge gates read it from
`https://raw.githubusercontent.com/Cartooli/agent-kit/breaker/breaker.json`. Counts and dates only.

Override by hand: edit `breaker.json` here and add
`"override": { "state": "tripped" | "open", "until": "2026-12-20T00:00:00Z", "why": "..." }`.
`until` is optional; the override wins until it passes. Details: Master's `docs/breaker.md`.

This branch holds only this state. Don't merge it into main.
