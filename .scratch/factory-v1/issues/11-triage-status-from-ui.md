# Change an issue's status from the UI

Status: done (2026-10-07)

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

## Comments

2026-10-07 — Built.

- `POST /api/targets/:name/triage` `{issue, status?, note?}`: a status, a note
  or both in one commit with the contract's backlog prefix (`set <path> to
  <status>` / `note on <path>`). Reuses `editIssue` from 12. Statuses come from
  `knownStatuses(contract)`; the issue detail now carries them.
- Issue page: a Triage section with the status picker and an optional note.
  Disabled while a run is active.
- Deviation: refused when the *issue file* has uncommitted edits, not when any
  file in the tree is dirty. Only that file is committed, so the tree stays as
  clean as it was; refusing on unrelated edits would block triage for nothing.
- Tests: `test/triage-api.test.ts`. Checked in the browser on the sandbox
  (desktop and 390 px).
