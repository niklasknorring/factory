# Change an issue's status from the UI

Status: ready-for-agent

Depends on 02. Stories 36, 37.

## What

- Issue detail offers the contract's statuses; choosing one rewrites only the
  status line (same writer as 09 — whichever lands first builds it, the other
  reuses it).
- The change is committed in the target alone, with the contract's backlog
  commit prefix, so the tree stays clean for the next preflight.
- Refused while a run is active on that target, and when the tree is dirty.

## Acceptance

- Writer tests: status line replaced, rest byte-identical; `done` gets
  today's date in the target's format.
- Integration test on a temp repo: one commit touching only that file.
- Board updates after the change (via 04's refresh if present, else refetch).
- `npm run gate` green.
