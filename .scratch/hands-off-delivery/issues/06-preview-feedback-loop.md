# Preview feedback loop

Status: needs-triage

Depends on 02 and 01.

## What

A comment box on the run page creates a linked `needs-triage` issue carrying its parent and the preview URL. "Looks good" approves the merge.

## Acceptance

- Submitting a comment creates a `needs-triage` issue linked to the parent run, with the preview URL.
- "Looks good" approves the pending merge.
- `npm run gate` green.
