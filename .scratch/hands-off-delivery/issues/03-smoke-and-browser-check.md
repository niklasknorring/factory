# Smoke and browser check

Status: needs-triage

Depends on 02.

## What

Optional contract key `smoke: { command }`, run against the preview with `PREVIEW_URL` set. A red check blocks merge and escalates. Screenshots are kept with the run.

## Acceptance

- Command runs with `PREVIEW_URL` in its environment.
- Non-zero exit marks the run blocked and escalates.
- Screenshot artifacts are attached to the run.
- Contract test covers the new key.
- `npm run gate` green.
