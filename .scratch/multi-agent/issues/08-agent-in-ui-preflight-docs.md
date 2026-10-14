# Agent shown in the UI, preflight, docs

Status: needs-triage

Depends on 04.

## What

- Board, run page and history show which agent ran (and model when known).
- Features an adapter lacks are hidden, not shown empty (Stop-hook phase,
  budget, denials).
- Preflight: the loop's agent binary exists and answers `--version`; a
  missing or logged-out agent refuses the run with how to fix it.
- README: "Running agents" written agent-neutral, with a Claude and a
  Copilot section (flags passed, what is supported, cost units).
- UI copy: no "Claude" where the agent may be another.

## Acceptance

- Preflight test with a missing binary.
- `npm run shots`-style browser check of a Copilot run page (fake agent).
