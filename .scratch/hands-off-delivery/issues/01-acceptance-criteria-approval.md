# Acceptance-criteria approval

Status: needs-triage

Depends on v1 21.

## What

The factory drafts acceptance criteria for a new ask via the triage chat. The owner approves with one click, which writes `## Acceptance` into the issue and sets `ready-for-agent`. An ask without approved criteria is never picked.

## Acceptance

- Drafting criteria from an ask produces a proposed `## Acceptance` list.
- Approve writes it to the issue and sets `ready-for-agent`; reject keeps `needs-triage`.
- The picker skips issues without approved criteria.
- `npm run gate` green.
