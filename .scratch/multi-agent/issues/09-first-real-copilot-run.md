# First real Copilot run

Status: needs-triage

Depends on 05, 06, 07, 08.

## What

Like v1 16: the owner picks a trivial ready-for-agent issue in a target
whose loop is set to `"agent": "copilot"` and runs it from the UI with a
real model, end to end.

## Acceptance

- preflight → agent → verify → done (or a sensible escalation); the commit
  lands on the target's `main`.
- Usage and duration recorded; denials allowed where sensible; surprises
  filed as new issues.
