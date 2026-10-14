# First real Copilot run

Status: ready-for-human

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

## Comments

2026-10-14 — Everything it depends on is done. Needs you: pick a trivial
issue in a target, set its `issue` loop to `"agent": "copilot"` with
Copilot patterns in `allowedTools` (e.g. `shell(npm run)`, `shell(git add)`,
`shell(git commit)`, `write`), make sure the target's loop skill is in
`.github/skills/` or `.claude/skills/`, and Run it from the UI.
