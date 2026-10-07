# Recover after a factory restart

Status: ready-for-agent

Depends on 07. Story 44.

## What

- On startup, runs left in an active phase are marked `interrupted`.
- Each target's tree is checked; a dirty tree after an interrupted run is
  shown on the target with "Stash and clean" (same cleanup as 07).
- The one-run lock is released for interrupted runs.

## Acceptance

- Test: seeded trace store with an active run + dirty temp repo → after
  startup the run is `interrupted`, the target shows the warning, and
  "Stash and clean" leaves a clean tree.
- `npm run gate` green.
